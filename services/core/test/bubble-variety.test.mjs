import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyMetaAngle, currentKpOf, metaAngles, textSimilarity, createBubble } from '../src/bubble.mjs';

function factsOf(over = {}) {
  return {
    intent: 'progress',
    course: { id: 1, title: '算法课' },
    session: { elapsedMin: 30 },
    progress: { currentSec: 300, durationSec: 1800, percent: 17 },
    kps: { total: 2, lastTitle: null, lastAt: null },
    artifacts: {
      notes: { exists: false, updatedAt: null, stale: false },
      plan: { exists: false, updatedAt: null, stale: false },
      review: { status: 'missing', anchorSource: 'artifact-missing' },
      deck: { exists: false, updatedAt: null, stale: false }
    },
    clock: { hour: 21, weekday: 1 },
    ...over
  };
}

test('classifyMetaAngle：休息类文案识别为 rest，优先级高于时长数字', () => {
  assert.equal(classifyMetaAngle('已经学了 40 分钟，起来走两步'), 'rest');
  assert.equal(classifyMetaAngle('喝口水，眼睛看看远处'), 'rest');
  assert.equal(classifyMetaAngle('复习计划已生成，明晚再看'), 'review_plan');
  assert.equal(classifyMetaAngle('进度到一半了'), 'progress');
});

test('textSimilarity：同义重复高、无关文案低', () => {
  assert.equal(textSimilarity('已经学了四十分钟，该休息了', '已经学了四十分钟，该休息了'), 1);
  assert.ok(textSimilarity('已经学了四十分钟，该休息了', '学了四十分钟啦，起来歇会儿') >= 0.2);
  assert.ok(textSimilarity('进度到 17% 了', '先喝口水再继续') < 0.2);
});

test('metaAngles：学满 20 分钟且无历史时给 rest；rest 冷却期内不再给', () => {
  const now = 1000 * 60 * 1000;
  const fresh = metaAngles(factsOf(), [], now);
  assert.ok(fresh.includes('rest'));
  assert.ok(fresh.includes('progress'));

  const cooled = metaAngles(factsOf(), [{ angle: 'rest', at: now - 10 * 60 * 1000 }], now);
  assert.ok(!cooled.includes('rest'), '10 分钟前刚提醒过休息，45 分钟内不应再出现');
});

test('metaAngles：idle 不出现进度/知识点/复习类角度', () => {
  const now = 1000 * 60 * 1000;
  const list = metaAngles(
    factsOf({
      intent: 'idle',
      kps: { total: 2, lastTitle: '递归求阶乘', lastAt: 1000 },
      artifacts: {
        notes: { exists: true },
        plan: { exists: true },
        review: { status: 'due' },
        deck: { exists: false }
      }
    }),
    [],
    now
  );
  assert.deepEqual(list.slice().sort(), ['encourage', 'idle', 'time']);
});

test('generateMeta：同一句「该休息」第二次直接不再生成', async () => {
  const now = Date.now();
  const store = {
    getCourseById: () => ({ id: 1, title: '算法课', totalDurationMs: 1800000 }),
    listKnowledgePoints: () => []
  };
  const pack = { status: () => ({ items: {} }) };
  const llm = {
    async jsonChat() {
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'rest',
          text: '已经学了半个多小时，起来活动一下手腕',
          factsUsed: ['session.elapsedMin']
        })
      };
    }
  };
  const bubble = createBubble({ store, pack, llm, log: () => {} });
  const params = {
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 300,
    durationSec: 1800,
    sessionStartedAt: now - 31 * 60 * 1000
  };

  const first = await bubble.generate(params);
  assert.equal(first.ok, true);
  assert.equal(first.angle, 'rest');

  const second = await bubble.generate(params);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'ANGLE_NOT_ALLOWED', 'rest 冷却后模型再报 rest 角度会被拒');
});

test('generateMeta：与最近气泡高度相似时重试后丢弃', async () => {
  const now = Date.now();
  const store = {
    getCourseById: () => ({ id: 1, title: '算法课', totalDurationMs: 1800000 }),
    listKnowledgePoints: () => [{ id: 1, state: 'active', title: '递归求阶乘', startMs: 0, endMs: 1000 }]
  };
  const pack = { status: () => ({ items: {} }) };
  let calls = 0;
  const llm = {
    async jsonChat() {
      calls += 1;
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'kp',
          text: '进度到 17% 了，接着往下看',
          factsUsed: ['progress.percent']
        })
      };
    }
  };
  const bubble = createBubble({ store, pack, llm, log: () => {} });
  const params = {
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 300,
    durationSec: 1800,
    sessionStartedAt: now - 5 * 60 * 1000
  };

  const first = await bubble.generate(params);
  assert.equal(first.ok, true);

  const second = await bubble.generate(params);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'DUPLICATE_TEXT');
  assert.equal(calls, 3, '首条 1 次 + 重复后重试 1 次 = 3 次调用');
  assert.equal(bubble.stats().duplicates, 1);
});

test('classifyMetaAngle：重要度 / 回顾 / 扩展各有独立关键词', () => {
  assert.equal(classifyMetaAngle('这个知识点是重点，最好吃透'), 'importance');
  assert.equal(classifyMetaAngle('上次那个递归求阶乘还记得吗'), 'recall');
  assert.equal(classifyMetaAngle('还能往外延伸一点，想想它和栈的关系'), 'enrich');
});

test('currentKpOf：优先当前播放窗口，超出窗口取最近已讲点', () => {
  const kps = [
    { id: 1, state: 'active', startMs: 0, endMs: 60000 },
    { id: 2, state: 'active', startMs: 120000, endMs: 180000 }
  ];
  assert.equal(currentKpOf(kps, 30)?.id, 1);
  assert.equal(currentKpOf(kps, 150)?.id, 2);
  assert.equal(currentKpOf(kps, 90)?.id, 1, '空档期回落到最近一个已讲点');
  assert.equal(currentKpOf([], 10), null);
});

test('metaAngles：配额允许时才注入 joke / enrich / importance / recall', () => {
  const now = 1000 * 60 * 1000;
  const base = factsOf({
    kps: {
      total: 2,
      lastTitle: '递归求阶乘',
      lastAt: 1000,
      current: { id: 1, title: '递归求阶乘', talkMin: 9, pointsCount: 5 }
    },
    slots: { joke: true, enrich: true, importance: true, recall: false }
  });
  const progress = metaAngles(base, [], now);
  for (const angle of ['joke', 'enrich', 'importance']) assert.ok(progress.includes(angle), angle);

  const idleFacts = factsOf({
    intent: 'idle',
    recall: { kpId: 7, kpTitle: '二叉树遍历', ageDays: 3 },
    slots: { joke: true, recall: true, enrich: false, importance: false }
  });
  const idle = metaAngles(idleFacts, [], now);
  assert.ok(idle.includes('recall'));
  assert.ok(idle.includes('joke'));

  const noSlots = metaAngles(factsOf({ kps: { total: 1, lastTitle: 'x', lastAt: 1, current: { id: 1 } } }), [], now);
  assert.ok(!noSlots.includes('enrich'));
  assert.ok(!noSlots.includes('joke'));
});

test('joke：直接用笑话库原文，且跨实例遵守每日 3 条配额', async () => {
  const realNow = Date.now;
  let now = new Date('2026-12-02T09:00:00+08:00').getTime();
  Date.now = () => now;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bubble-'));
  const statePath = path.join(dir, 'bubble-state.json');
  const store = {
    getCourseById: () => ({ id: 1, title: '算法课', totalDurationMs: 1800000 }),
    listKnowledgePoints: () => []
  };
  const pack = { status: () => ({ items: {} }) };
  const llm = {
    async jsonChat({ messages }) {
      const payload = JSON.parse(messages[1].content);
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'joke',
          jokeId: payload.jokes?.[0]?.id || 'j01',
          text: '模型现场编的笑话'
        })
      };
    }
  };
  const params = {
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 300,
    durationSec: 1800,
    sessionStartedAt: now - 5 * 60 * 1000
  };

  try {
    const first = createBubble({ store, pack, llm, statePath, log: () => {} });
    const outputs = [];
    for (let i = 0; i < 3; i += 1) {
      now += 2 * 60 * 60 * 1000;
      const out = await first.generate(params);
      assert.equal(out.ok, true, `第 ${i + 1} 条应放行`);
      assert.equal(out.angle, 'joke');
      assert.notEqual(out.text, '模型现场编的笑话', '展示的必须是笑话库原文');
      outputs.push(out.text);
    }
    assert.equal(new Set(outputs).size, 3, '三条笑话不应重复');
    assert.equal(first.stats().angles.joke, 3);

    // 模拟进程重启：配额从 statePath 恢复，第 4 条当天不能再出
    now += 2 * 60 * 60 * 1000;
    const second = createBubble({ store, pack, llm, statePath, log: () => {} });
    const blocked = await second.generate(params);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'ANGLE_NOT_ALLOWED');
    assert.equal(second.state().counts.joke, 3);
  } finally {
    Date.now = realNow;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const ENRICH_STORE = {
  getCourseById: () => ({ id: 1, title: '算法课', totalDurationMs: 1800000 }),
  listKnowledgePoints: () => [
    {
      id: 11,
      state: 'active',
      title: '递归求阶乘',
      summary: '用递归计算阶乘，注意终止条件',
      points: ['边界条件', '递归栈'],
      startMs: 0,
      endMs: 300000,
      updatedAt: Date.now() - 2 * 86400000
    }
  ],
  listTranscript: () => [
    { startMs: 0, endMs: 60000, text: '递归必须有终止条件，否则会一直压栈' },
    { startMs: 60000, endMs: 120000, text: '这里用递归求阶乘来演示' }
  ]
};

test('enrich：必须提到当前知识点并围绕材料，放行后计入统计', async () => {
  const store = ENRICH_STORE;
  const pack = { status: () => ({ items: {} }) };
  const llm = {
    async jsonChat() {
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'enrich',
          text: '「递归求阶乘」还能往外延伸，想想递归和栈的关系。',
          factsUsed: ['kps.current.title']
        })
      };
    }
  };
  const bubble = createBubble({ store, pack, llm, log: () => {} });
  const out = await bubble.generate({
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 60,
    durationSec: 1800,
    sessionStartedAt: Date.now() - 5 * 60 * 1000
  });
  assert.equal(out.ok, true);
  assert.equal(out.angle, 'enrich');
  assert.equal(bubble.stats().angles.enrich, 1);
});

test('enrich / recall：没有提到知识点关键词时按接地失败丢弃', async () => {
  const pack = { status: () => ({ items: {} }) };
  const llm = {
    async jsonChat() {
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'enrich',
          text: '这块还能往外延伸，想想它和别的概念的关系。'
        })
      };
    }
  };
  const bubble = createBubble({ store: ENRICH_STORE, pack, llm, log: () => {} });
  const out = await bubble.generate({
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 60,
    durationSec: 1800,
    sessionStartedAt: Date.now() - 5 * 60 * 1000
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'GROUNDING_WEAK');
});

test('importance：level 必须是枚举，非法值直接丢弃', async () => {
  const pack = { status: () => ({ items: {} }) };
  const bad = {
    async jsonChat() {
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'importance',
          text: '「递归求阶乘」是重点，值得多花点时间。',
          level: 'critical'
        })
      };
    }
  };
  const bubble = createBubble({ store: ENRICH_STORE, pack, llm: bad, log: () => {} });
  const out = await bubble.generate({
    kind: 'meta',
    intent: 'progress',
    courseId: 1,
    currentSec: 60,
    durationSec: 1800,
    sessionStartedAt: Date.now() - 5 * 60 * 1000
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'LEVEL_INVALID');
});

test('recall：idle 时跨课程回顾旧知识点，3 天内同一知识点不重复', async () => {
  const now = Date.now();
  const store = {
    getCourseById: () => null,
    recentDesktopCourses: () => [{ id: 2, title: '数据结构', lastSeenAt: now - 3 * 86400000 }],
    listKnowledgePoints: (courseId) =>
      Number(courseId) === 2
        ? [
            {
              id: 7,
              state: 'active',
              title: '二叉树遍历',
              summary: '前序中序后序遍历的区别',
              updatedAt: now - 3 * 86400000
            }
          ]
        : []
  };
  const pack = { status: () => ({ items: {} }) };
  const llm = {
    async jsonChat() {
      return {
        content: JSON.stringify({
          kind: 'meta',
          angle: 'recall',
          text: '上次那个「二叉树遍历」还记得吗，可以翻回去看看。',
          factsUsed: ['recall.kpTitle']
        })
      };
    }
  };
  const bubble = createBubble({ store, pack, llm, log: () => {} });
  const params = { kind: 'meta', intent: 'idle', courseId: 0 };

  const first = await bubble.generate(params);
  assert.equal(first.ok, true);
  assert.equal(first.angle, 'recall');
  assert.equal(bubble.stats().angles.recall, 1);

  const second = await bubble.generate(params);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'ANGLE_NOT_ALLOWED', '同一知识点 3 天内不再回顾');
});
