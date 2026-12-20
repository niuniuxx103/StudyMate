/**
 * FSRS 影子排程回归（v19）：
 * - 迁移：三张表 + 默认权重行；重复执行不重复建；可回滚到 v18 并能再升级；
 * - 算法：同一输入同一输出、评分越高间隔越长、lapse 后稳定性下降并进入 relearning；
 * - 影子链路：四轮排期/到日/清理完全不变，评分只写 review_card / review_log；
 * - 第 4 轮清理后卡片与日志仍在，且能继续算出到期；
 * - 权重优先从 fsrs_param 读，缺省回退 FSRS-4.5 默认值。
 *
 * 运行：node --test services/core/test/fsrs-shadow.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { openDatabase, migrate, rollbackV19, SCHEMA_VERSION } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';
import { DEFAULT_PARAMS, FSRS_VERSION, schedule, preview, ratingFromScore } from '../src/fsrs.mjs';

function tableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
}

function seedCourse(db, id, title, notesAt) {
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
      JSON.stringify([`要点 ${i}-A`]),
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
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  return { db, review, cutoff };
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

test('v19 迁移：建表与默认权重行；重复执行幂等；可回滚到 v18 再升级', () => {
  const { db } = openDatabase({ file: ':memory:' });
  assert.equal(SCHEMA_VERSION, 24);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  const tables = tableNames(db);
  for (const name of ['review_card', 'review_log', 'fsrs_param']) assert.ok(tables.has(name), `缺表 ${name}`);

  const param = db.prepare('SELECT * FROM fsrs_param WHERE version = ?').get(FSRS_VERSION);
  assert.ok(param, '必须落一行默认权重');
  assert.deepEqual(JSON.parse(param.params_json), [...DEFAULT_PARAMS]);

  // 重复迁移：不应重复应用，也不应复制参数行
  const again = migrate(db);
  assert.deepEqual(again.applied, []);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM fsrs_param').get().n), 1);

  const rolled = rollbackV19(db);
  assert.equal(rolled.rolledBack, true);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 18);
  const after = tableNames(db);
  for (const name of ['review_card', 'review_log', 'fsrs_param']) assert.ok(!after.has(name), `回滚后不应留着 ${name}`);

  const redo = migrate(db);
  assert.ok(redo.applied.includes('fsrs-shadow-schedule'));
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.ok(tableNames(db).has('review_card'));
  db.close();
});

test('算法：同一输入同一输出，评分越高间隔越长', () => {
  const now = 1_790_000_000;
  const first = schedule({ card: null, rating: 3, now });
  const second = schedule({ card: null, rating: 3, now });
  assert.deepEqual(first, second, '固定 now/rating 必须完全可复现');
  assert.equal(preview({ card: null, now })[3].intervalDays, first.intervalDays);

  const intervals = [1, 2, 3, 4].map((rating) => schedule({ card: null, rating, now }).intervalDays);
  for (let i = 1; i < intervals.length; i += 1) {
    assert.ok(intervals[i] > intervals[i - 1], `评分 ${i + 1} 的间隔应大于评分 ${i}：${intervals}`);
  }
  assert.equal(schedule({ card: null, rating: 1, now }).state, 'learning');

  // 已复习过的卡同样保持单调
  const card = { stability: 20, difficulty: 5, last_review_at: now - 20 * 86400, reps: 5, lapses: 0, due_at: now };
  const reviewed = [1, 2, 3, 4].map((rating) => schedule({ card, rating, now }).intervalDays);
  for (let i = 1; i < reviewed.length; i += 1) {
    assert.ok(reviewed[i] > reviewed[i - 1], `再次复习也要单调：${reviewed}`);
  }
});

test('算法：lapse 后稳定性下降、lapses+1、进入 relearning', () => {
  const now = 1_790_000_000;
  const card = { stability: 20, difficulty: 5, last_review_at: now - 20 * 86400, reps: 5, lapses: 0, due_at: now };
  const lapse = schedule({ card, rating: 1, now });
  assert.ok(lapse.stability < 20, `lapse 后稳定性必须下降：${lapse.stability}`);
  assert.equal(lapse.lapses, 1);
  assert.equal(lapse.state, 'relearning');
  assert.ok(lapse.dueAt > now);
});

test('评分映射：0.9 以上容易、0.75 良好、0.6 困难、以下重来', () => {
  assert.equal(ratingFromScore(1), 4);
  assert.equal(ratingFromScore(0.9), 4);
  assert.equal(ratingFromScore(0.8), 3);
  assert.equal(ratingFromScore(0.75), 3);
  assert.equal(ratingFromScore(0.6), 2);
  assert.equal(ratingFromScore(0), 1);
  assert.equal(ratingFromScore(null), null);
});

test('影子模式：四轮排期不变，作答只写卡片与日志', async () => {
  const { db, review, cutoff } = fresh();
  seedCourse(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  const day1 = review.bootstrap({ today: '2026-12-05' });
  assert.equal(day1.fsrs.mode, 'shadow');
  assert.equal(day1.fsrsDue.count, 0, '新卡未排期，今天没有到期');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_card WHERE course_id = 19').get().n), 5, '入组即补卡');

  const tomorrow = review.bootstrap({ today: '2026-12-06' });
  const dueBefore = tomorrow.fullPlan[0].rounds.map((round) => round.dueDate);
  const started = review.startRound({ courseId: 19, today: '2026-12-06' });
  assert.equal(started.ok, true, started.message);
  const task = started.round.tasks[0];
  const kp = db.prepare('SELECT id FROM knowledge_point WHERE course_id = 19 ORDER BY seq LIMIT 1').get();
  db.prepare(
    `INSERT INTO review_question (task_id, course_id, kp_id, seq, type, stem, options_json, answer_json, created_at)
     VALUES (?, 19, ?, 1, 'single', '题干', '["A","B"]', '{"value":1}', ?)`
  ).run(task.id, kp.id, cutoff);
  const question = db.prepare('SELECT id FROM review_question WHERE task_id = ?').get(task.id);
  const answer = await review.answerSubmit({ questionId: question.id, answer: { index: 1 }, today: '2026-12-06' });
  assert.equal(answer.ok, true);
  assert.equal(answer.isCorrect, true);

  const card = db.prepare('SELECT * FROM review_card WHERE course_id = 19 AND kp_id = ?').get(kp.id);
  assert.equal(card.reps, 1);
  assert.equal(card.lapses, 0);
  assert.equal(card.state, 'review');
  assert.ok(card.stability > 0);
  assert.ok(card.due_at > card.last_review_at);
  const log = db.prepare('SELECT * FROM review_log WHERE card_id = ?').get(card.id);
  assert.equal(log.rating, 4, '满分应映射为容易');
  assert.equal(log.source, 'task');
  assert.equal(Number(log.round_id), Number(started.round.id));
  assert.equal(Number(log.task_id), Number(task.id));

  // 四轮到期日不受影响
  const after = review.bootstrap({ today: '2026-12-06' });
  assert.deepEqual(
    after.fullPlan[0].rounds.map((round) => round.dueDate),
    dueBefore,
    'FSRS 影子不得改动四轮排期'
  );
  db.close();
});

test('第 4 轮清理：保留卡片与日志，日志外键置空且仍可算到期', async () => {
  const { db, review, cutoff } = fresh();
  seedCourse(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });

  // 第 1 轮里先作答一次，制造卡片与日志
  const started = review.startRound({ courseId: 19, today: '2026-12-06' });
  const task = started.round.tasks[0];
  const kp = db.prepare('SELECT id FROM knowledge_point WHERE course_id = 19 ORDER BY seq LIMIT 1').get();
  db.prepare(
    `INSERT INTO review_question (task_id, course_id, kp_id, seq, type, stem, options_json, answer_json, created_at)
     VALUES (?, 19, ?, 1, 'single', '题干', '["A","B"]', '{"value":0}', ?)`
  ).run(task.id, kp.id, cutoff);
  const question = db.prepare('SELECT id FROM review_question WHERE task_id = ?').get(task.id);
  await review.answerSubmit({ questionId: question.id, answer: { index: 0 }, today: '2026-12-06' });
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n), 1);

  for (const remain of started.round.tasks.filter((item) => item.id !== task.id)) {
    review.taskComplete({ taskId: remain.id, today: '2026-12-06' });
  }
  for (const day of ['2026-12-08', '2026-12-12', '2026-12-20']) {
    review.bootstrap({ today: day });
    completeRound(review, 19, day);
  }

  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_plan').get().n), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_task').get().n), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_card WHERE course_id = 19').get().n), 5, '卡片必须保留');
  const logs = db.prepare('SELECT * FROM review_log').all();
  assert.equal(logs.length, 1, '日志必须保留');
  assert.equal(logs[0].round_id, null, '轮次清理后日志外键应为空');
  assert.equal(logs[0].task_id, null, '任务清理后日志外键应为空');

  // 到期计算仍然可用：把卡片提前到今天，bootstrap 能给出建议
  const dueSec = Math.floor(Date.UTC(2026, 11, 21) / 1000) + 3600;
  db.prepare('UPDATE review_card SET due_at = ? WHERE course_id = 19').run(dueSec);
  const after = review.bootstrap({ today: '2026-12-21' });
  assert.equal(after.fsrsDue.count, 5);
  assert.equal(after.fsrsDue.items.length, 5);
  assert.equal(after.fsrsSuggestedKps[0].kpId, kp.id);
  assert.equal(after.fullPlan.length, 0, '四轮计划已结束，影子数据仍独立存在');
  db.close();
});

test('权重优先读 fsrs_param：改参数后同一张卡的间隔随之变化', async () => {
  const { db, review, cutoff } = fresh();
  seedCourse(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  const started0 = review.bootstrap({ today: '2026-12-06' });
  const round = review.startRound({ courseId: 19, today: '2026-12-06' });
  const task = round.round.tasks[0];
  const kp = db
    .prepare('SELECT id FROM knowledge_point WHERE course_id = 19 ORDER BY seq LIMIT 1')
    .get();
  db.prepare(
    `INSERT INTO review_question (task_id, course_id, kp_id, seq, type, stem, options_json, answer_json, created_at)
     VALUES (?, 19, ?, 1, 'single', '题干', '["A","B"]', '{"value":1}', ?)`
  ).run(task.id, kp.id, cutoff);
  const question = db.prepare('SELECT id FROM review_question WHERE task_id = ?').get(task.id);
  await review.answerSubmit({ questionId: question.id, answer: { index: 1 }, today: '2026-12-06' });
  const base = db.prepare('SELECT * FROM review_card WHERE course_id = 19 AND kp_id = ?').get(kp.id);
  const baseSpan = Number(base.due_at) - Number(base.last_review_at);
  assert.ok(started0.fsrs.version === FSRS_VERSION);

  // 把“容易”的初始稳定性调大，间隔应显著变长
  const custom = [...DEFAULT_PARAMS];
  custom[3] = DEFAULT_PARAMS[3] * 4;
  db.prepare('UPDATE fsrs_param SET params_json = ? WHERE version = ?').run(JSON.stringify(custom), FSRS_VERSION);
  db.prepare(
    "UPDATE review_card SET state = 'new', stability = NULL, difficulty = NULL, reps = 0, last_review_at = NULL WHERE id = ?"
  ).run(base.id);
  await review.answerSubmit({ questionId: question.id, answer: { index: 1 }, today: '2026-12-06' });
  const tuned = db.prepare('SELECT * FROM review_card WHERE id = ?').get(base.id);
  const tunedSpan = Number(tuned.due_at) - Number(tuned.last_review_at);
  assert.ok(tunedSpan > baseSpan * 2, `自定义权重应把间隔拉长：${tunedSpan} vs ${baseSpan}`);
  db.close();
});
