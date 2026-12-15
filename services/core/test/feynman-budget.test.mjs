/** 费曼问答的额度与收尾：最多问 3 次、答不上就停、收尾后不再追问。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';

const TS = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);

function seed(db, id) {
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?)`
  ).run(id, `fp-${id}`, `课程 ${id}`, `https://example.com/${id}`, TS, TS);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (?, 'notes', ?, 0, 1024, 'sha', ?, 'ready')`
  ).run(id, `C:/courses/${id}/notes.docx`, TS);
  const insert = db.prepare(
    `INSERT INTO knowledge_point
       (course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (let i = 1; i <= 5; i += 1) {
    insert.run(id, i, `知识点 ${i}`, `第 ${i} 个知识点的摘要`, JSON.stringify([`要点 ${i}-A`]), i * 1000, i * 1000 + 900, `h-${id}-${i}`, TS, TS);
  }
}

function setup(courseId, llm = null) {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm });
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(TS - 60),
    TS
  );
  seed(db, courseId);
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId, today: '2026-12-06' });
  assert.equal(started.ok, true, started.message);
  const task = started.round.tasks.find((item) => item.kind === 'feynman');
  assert.ok(task, '第 1 轮应该有费曼任务');
  return { db, review, task };
}

test('问满 3 次必须收尾，且收尾语里不再有问号', async () => {
  const { review, task } = setup(101);
  const start = await review.feynmanStart({ taskId: task.id });
  assert.equal(start.ok, true);
  assert.equal(start.maxTurns, 3);
  assert.equal(start.messages.length, 1, '开场只有一条学生提问');

  const first = await review.feynmanMessage({ taskId: task.id, message: '这个算法的核心是把状态压缩成一层一层往前推。' });
  assert.equal(first.ok, true);
  assert.equal(first.wrap, false, '第 1 次讲解后还应继续追问');
  assert.equal(first.turns, 1);

  const second = await review.feynmanMessage({ taskId: task.id, message: '因为它只依赖前一层，所以空间能压到一维。' });
  assert.equal(second.ok, true);
  assert.equal(second.wrap, false, '第 2 次讲解后还可以问最后一次');
  assert.equal(second.turns, 2);

  const third = await review.feynmanMessage({ taskId: task.id, message: '时间上每一层扫一遍，整体是线性的。' });
  assert.equal(third.turns, 3);
  assert.equal(third.wrap, true, '第 3 次讲解后必须收尾');
  const last = third.messages[third.messages.length - 1];
  assert.equal(last.refs?.wrap, true);
  assert.equal(/[?？]/.test(last.content), false, `收尾语不能带问号：${last.content}`);
});

test('老师说“不会”就当场收尾，不再逼问', async () => {
  const { review, task } = setup(102);
  await review.feynmanStart({ taskId: task.id });
  const res = await review.feynmanMessage({ taskId: task.id, message: '这块我不会' });
  assert.equal(res.ok, true);
  assert.equal(res.wrap, true, '明确说不会时应直接收尾');
  const last = res.messages[res.messages.length - 1];
  assert.equal(/[?？]/.test(last.content), false);
});

test('收尾之后再补充，只点头不发问，也不再调模型', async () => {
  const { review, task } = setup(103);
  await review.feynmanStart({ taskId: task.id });
  await review.feynmanMessage({ taskId: task.id, message: '不知道' });
  const more = await review.feynmanMessage({ taskId: task.id, message: '不过我想起来了，它其实是按层递推。' });
  assert.equal(more.ok, true);
  assert.equal(more.wrap, true);
  const last = more.messages[more.messages.length - 1];
  assert.equal(/[?？]/.test(last.content), false);
  assert.match(last.content, /讲完了/, '收尾后应引导用户结束本轮');
});

test('提示词里带着额度和已问角度；模型硬要追问也会被改成收尾', async () => {
  const prompts = [];
  const stubborn = {
    keyInfo: () => ({ ready: true }),
    chat: async ({ messages }) => {
      prompts.push(messages[0].content);
      return {
        content: JSON.stringify({ reply: '那这一步是为什么呢？', gapType: 'logic', gap: '因果没接上', wrap: false }),
        usage: {},
        ms: 1
      };
    },
    jsonChat: async ({ messages }) => {
      prompts.push(messages[0].content);
      return {
        content: JSON.stringify({ reply: '那这一步是为什么呢？', gapType: 'logic', gap: '因果没接上', wrap: false }),
        usage: {},
        ms: 1
      };
    }
  };
  const { review, task } = setup(104, stubborn);
  await review.feynmanStart({ taskId: task.id });
  const first = await review.feynmanMessage({ taskId: task.id, message: '它把状态压成一层。' });
  assert.equal(first.wrap, false);
  const firstPrompt = prompts[prompts.length - 1];
  assert.match(firstPrompt, /最多问 3 次/);
  assert.match(firstPrompt, /已经问过的角度/);

  await review.feynmanMessage({ taskId: task.id, message: '只依赖前一层。' });
  const third = await review.feynmanMessage({ taskId: task.id, message: '每层扫一遍。' });
  const wrapPrompt = prompts[prompts.length - 1];
  assert.match(wrapPrompt, /本次必须收尾/, '第三次追问时提示词必须给出收尾指令');
  assert.equal(third.wrap, true);
  const last = third.messages[third.messages.length - 1];
  assert.equal(/[?？]/.test(last.content), false, `模型硬要追问时也要被改成收尾：${last.content}`);
});


