/** 复习系统：进入集合、串行轮次、打卡/补卡、第 4 轮清理。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';

function seed(db, id, title, notesAt) {
  const ts = notesAt;
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?)`
  ).run(id, `fp-${id}`, title, `https://example.com/${id}`, ts, ts);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (?, 'notes', ?, 0, 1024, 'sha', ?, 'ready')`
  ).run(id, `C:/courses/${id}/artifacts/notes.docx`, notesAt);
  const insert = db.prepare(
    `INSERT INTO knowledge_point
       (course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (let i = 1; i <= 5; i += 1) {
    insert.run(
      id,
      i,
      `知识点 ${i}`,
      `第 ${i} 个知识点的摘要`,
      JSON.stringify([`要点 ${i}-A`, `要点 ${i}-B`]),
      i * 1000,
      i * 1000 + 900,
      `hash-${id}-${i}`,
      ts,
      ts
    );
  }
}

function fresh() {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  return { db, review };
}

function completeRound(review, courseId, today) {
  const started = review.startRound({ courseId, today });
  assert.equal(started.ok, true, started.message);
  for (const task of started.round.tasks) {
    const res = review.taskComplete({ taskId: task.id, today });
    assert.equal(res.ok, true, res.message);
  }
  return started.round;
}

function checkinCount(db, day) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM review_checkin WHERE day = ?').get(day).n || 0);
}

test('D8：存量只进 19/38/45，新笔记课程自动进入，旧笔记课程 1 不进入', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 1, '旧笔记课程', cutoff - 3600);
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 7200);
  seed(db, 38, '算法讲解066 一维动态规划', cutoff - 7200);
  seed(db, 45, '算法讲解067 二维动态规划', cutoff - 7200);
  seed(db, 61, '迁移后新生成笔记', cutoff + 60);

  const data = review.bootstrap({ today: '2026-12-05' });
  assert.equal(data.ok, true);
  assert.deepEqual(
    data.fullPlan.map((plan) => plan.courseId).sort((a, b) => a - b),
    [19, 38, 45, 61]
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_plan WHERE course_id = 1').get().n, 0);
  db.close();
});

test('打卡：当天全部课程任务完成才打卡；部分完成不打卡', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  for (const id of [19, 38, 45]) seed(db, id, `课程 ${id}`, cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  const day2 = review.bootstrap({ today: '2026-12-06' });
  assert.equal(day2.todayPlan.length, 3);

  completeRound(review, 19, '2026-12-06');
  assert.equal(checkinCount(db, '2026-12-06'), 0, '只完成一门课不应打卡');
  completeRound(review, 38, '2026-12-06');
  assert.equal(checkinCount(db, '2026-12-06'), 0, '还剩一门课时仍不打卡');
  completeRound(review, 45, '2026-12-06');
  assert.equal(checkinCount(db, '2026-12-06'), 1, '全部课程完成才打卡');
  assert.equal(
    Number(db.prepare("SELECT backfilled FROM review_checkin WHERE day = '2026-12-06'").get().backfilled),
    0
  );
  db.close();
});

test('打卡不依赖轮次状态是否已刷新：同一天其他课程未完成仍不打卡', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  for (const id of [19, 38]) seed(db, id, `课程 ${id}`, cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  // 不先 bootstrap 12-06，课程 38 的轮次状态仍是 locked
  completeRound(review, 19, '2026-12-06');
  assert.equal(checkinCount(db, '2026-12-06'), 0, '另一门课到期但未完成时不能打卡');
  db.close();
});

test('串行轮次 + 同月补卡：前一轮未完不排下一轮，逾期完成补原日期', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const round1 = completeRound(review, 19, '2026-12-06');
  assert.equal(checkinCount(db, '2026-12-06'), 1);
  const replay = review.startRound({ roundId: round1.id, today: '2026-12-06' });
  assert.equal(replay.completed, true, '已完成的轮次不能重新开始');
  assert.equal(
    db.prepare('SELECT status FROM review_round WHERE id = ?').get(round1.id).status,
    'completed',
    '已完成的轮次状态不能被改回进行中'
  );

  // 第 2 轮原定 12-08；只完成部分任务
  const day4 = review.bootstrap({ today: '2026-12-08' });
  assert.equal(day4.todayPlan[0]?.roundNo, 2);
  const started = review.startRound({ courseId: 19, today: '2026-12-08' });
  const first = started.round.tasks[0];
  review.taskComplete({ taskId: first.id, today: '2026-12-08' });
  assert.equal(checkinCount(db, '2026-12-08'), 0, '部分完成不打卡');

  // 次日完成剩余任务：补 12-08，不补今天
  const day5 = review.bootstrap({ today: '2026-12-09' });
  assert.equal(day5.todayPlan[0]?.roundNo, 2);
  assert.equal(day5.todayPlan[0]?.overdueDays, 1);
  const rest = db.prepare("SELECT id FROM review_task WHERE round_id = ? AND status <> 'done'").all(started.round.id);
  for (const row of rest) review.taskComplete({ taskId: row.id, today: '2026-12-09' });
  assert.equal(checkinCount(db, '2026-12-08'), 1);
  assert.equal(
    Number(db.prepare("SELECT backfilled FROM review_checkin WHERE day = '2026-12-08'").get().backfilled),
    1,
    '同月历史日期应标记为补卡'
  );
  assert.equal(checkinCount(db, '2026-12-09'), 0, '完成旧任务不自动补今天');

  // 此时第 3 轮才按 12-12 排期；12-09 不能出现第 3 轮
  const full = review.bootstrap({ today: '2026-12-09' }).fullPlan[0];
  assert.equal(full.rounds.find((round) => round.roundNo === 3)?.status, 'locked');
  db.close();
});

test('跨月：完成上一月轮次不回补打卡', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-01-30T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '跨月课程', cutoff - 100);
  review.bootstrap({ today: '2026-01-30' });
  review.bootstrap({ today: '2026-02-01' });
  completeRound(review, 19, '2026-02-01');
  assert.equal(checkinCount(db, '2026-01-31'), 0, '上一月日期不回补');
  assert.equal(checkinCount(db, '2026-02-01'), 0, '今天没有到期任务也不打卡');
  db.close();
});

test('第 4 轮完成：清理复习数据，保留笔记、打卡与完成记录', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  for (const day of ['2026-12-06', '2026-12-08', '2026-12-12']) {
    review.bootstrap({ today: day });
    completeRound(review, 19, day);
  }
  review.bootstrap({ today: '2026-12-20' });
  completeRound(review, 19, '2026-12-20');

  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_plan').get().n), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_task').get().n), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_completion WHERE course_id = 19').get().n), 1);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM artifact WHERE course_id = 19 AND kind = 'notes'").get().n), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_checkin').get().n), 4);
  const after = review.bootstrap({ today: '2026-12-21' });
  assert.equal(after.fullPlan.length, 0);
  assert.equal(after.completions.length, 1);
  assert.equal(after.completions[0].courseId, 19);
  db.close();
});

test('台面不可用时的经典回退：线索接口不泄露成立与否；点错只给温和提示，逐轮点对才完成任务', async () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId: 19, today: '2026-12-06' });
  const inference = started.round.tasks.find((task) => task.kind === 'inference');
  // 造一个「合成台生成不出来」的老任务：预置两轮经典线索，再清空知识点。
  const insertClue = db.prepare(
    `INSERT INTO review_clue
       (task_id, course_id, kp_id, seq, chain_index, text, is_valid, reason, source_model, created_at, round_index)
     VALUES (?, 19, NULL, ?, ?, ?, ?, ?, 'local', ?, ?)`
  );
  const ts = Math.floor(Date.now() / 1000);
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < 5; i += 1) {
      insertClue.run(
        inference.id,
        round * 100 + i + 1,
        i < 4 ? i + 1 : null,
        `第 ${round + 1} 轮线索 ${i + 1}`,
        i < 4 ? 1 : 0,
        i < 4 ? '本节要点' : '来自别的知识点',
        ts,
        round
      );
    }
  }
  db.prepare('DELETE FROM knowledge_point WHERE course_id = 19').run();
  const data = await review.taskGet({ taskId: inference.id });
  assert.equal(data.ok, true);
  assert.equal(data.inferMode, 'classic', '合成台生成不出来时回退经典');
  assert.ok(data.clues.length >= 4);
  assert.equal(data.roundIndex, 0);
  assert.ok(data.roundTotal >= 2, '线索应按知识点量拆成多轮');
  assert.ok(data.roundValid >= 4);
  const first = data.clues[0];
  assert.equal('is_valid' in first, false, '接口不能返回线索真假');
  assert.equal('valid' in first, false, '接口不能返回线索真假');
  assert.equal('reason' in first, false, '接口不能返回线索理由');

  const firstRound = db
    .prepare('SELECT id, is_valid FROM review_clue WHERE task_id = ? AND round_index = 0 ORDER BY seq')
    .all(inference.id);
  assert.ok(firstRound.some((row) => Number(row.is_valid) === 1), '必须有成立线索');
  assert.ok(firstRound.some((row) => Number(row.is_valid) === 0), '必须有合理干扰线索');
  const wrong = firstRound.find((row) => Number(row.is_valid) === 0);
  const wrongRes = review.clueSubmit({ clueId: wrong.id, today: '2026-12-06' });
  assert.equal(wrongRes.isCorrect, false);
  assert.ok(wrongRes.hint && !wrongRes.hint.includes('答案错误'), '提示不能是“答案错误”');
  assert.equal(
    db.prepare("SELECT status FROM review_task WHERE id = ?").get(inference.id).status,
    'in_progress',
    '点错不能完成任务'
  );

  let last = null;
  for (let guard = 0; guard < 6; guard += 1) {
    const state = await review.taskGet({ taskId: inference.id });
    const rows = db
      .prepare('SELECT id, is_valid FROM review_clue WHERE task_id = ? AND round_index = ? ORDER BY seq')
      .all(inference.id, state.roundIndex);
    assert.ok(rows.some((row) => Number(row.is_valid) === 1), '每一轮都必须有成立线索');
    for (const row of rows.filter((item) => Number(item.is_valid) === 1)) {
      last = review.clueSubmit({ clueId: row.id, today: '2026-12-06' });
      assert.equal(last.isCorrect, true);
    }
    if (last?.taskCompleted) break;
    assert.equal(last?.roundAdvanced, true, '本轮成立线索全部点对后应推进到下一轮');
  }
  assert.equal(last?.taskCompleted, true, '所有轮次点对后应完成任务');
  assert.equal(
    db.prepare("SELECT status FROM review_task WHERE id = ?").get(inference.id).status,
    'done'
  );
  db.close();
});

test('暂停后重新进入回到原步骤；已答题目与判定不丢', async () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId: 19, today: '2026-12-06' });
  const inference = started.round.tasks.find((task) => task.kind === 'inference');
  const mindmap = started.round.tasks.find((task) => task.kind === 'mindmap');
  review.taskComplete({ taskId: inference.id, today: '2026-12-06' });
  const mapData = await review.taskGet({ taskId: mindmap.id });
  assert.equal(mapData.ok, true);
  review.pause({ taskId: mindmap.id });
  const again = review.startRound({ courseId: 19, today: '2026-12-06' });
  assert.equal(again.currentTaskId, mindmap.id, '重新进入应回到暂停前的任务');
  const feynman = again.round.tasks.find((task) => task.kind === 'feynman');
  review.taskComplete({ taskId: mindmap.id, today: '2026-12-06' });
  review.taskComplete({ taskId: feynman.id, today: '2026-12-06' });

  // 第 2 轮的练习任务：已答题目要能恢复出选择和判定。
  review.bootstrap({ today: '2026-12-08' });
  const round2 = review.startRound({ courseId: 19, today: '2026-12-08' });
  const map2 = round2.round.tasks.find((task) => task.kind === 'mindmap');
  review.taskComplete({ taskId: map2.id, today: '2026-12-08' });
  const exercise = round2.round.tasks.find((task) => task.kind === 'exercise');
  const before = await review.taskGet({ taskId: exercise.id });
  assert.ok(before.questions.length > 0);
  const q = before.questions[0];
  const answer = JSON.parse(beforeAnswer(db, q.id));
  const submitted = await review.answerSubmit({ questionId: q.id, answer: { text: answer.value }, today: '2026-12-08' });
  assert.equal(submitted.ok, true);
  const restored = await review.taskGet({ taskId: exercise.id });
  const saved = restored.questions.find((item) => item.id === q.id);
  assert.equal(saved.answered, true, '重进后应知道这道题已答');
  assert.equal(saved.lastCorrect, true, '重进后应恢复判定');
  assert.equal(saved.lastAnswer.text, answer.value, '重进后应恢复已填内容');
  db.close();
});

test('清空后不自动恢复；重新生成笔记才以新 generation 进入', () => {
  const { db, review } = fresh();
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  const cleared = review.clearAll();
  assert.equal(cleared.cleared, 1);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM review_plan WHERE status = 'active'").get().n), 0);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM artifact WHERE course_id = 19 AND kind = 'notes'").get().n), 1);

  const next = review.bootstrap({ today: '2026-12-06' });
  assert.equal(next.fullPlan.length, 0, '旧笔记不能让清空后的课程自动恢复');

  // clearAll 用真实时间记录 cleared_at；这里取当前时间之后，保证重新生成笔记算“清空之后”。
  const regenerated = Math.floor(Date.now() / 1000) + 60;
  db.prepare('UPDATE artifact SET generated_at = ? WHERE course_id = 19 AND kind = ?').run(regenerated, 'notes');
  const again = review.bootstrap({ today: '2026-12-06' });
  assert.equal(again.fullPlan.length, 1);
  assert.equal(
    Number(db.prepare('SELECT generation FROM review_plan WHERE course_id = 19 AND status = ?').get('active').generation),
    2
  );
  db.close();
});

function beforeAnswer(db, questionId) {
  const row = db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(questionId);
  return row.answer_json;
}
