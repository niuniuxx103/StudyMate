/** 学习周报：本地自然周、跨天会话、空数据、清理前归档、LLM 数字白名单。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';
import { createWeekly } from '../src/weekly.mjs';

function localSec(y, m, d, h = 0, min = 0) {
  return Math.floor(new Date(y, m - 1, d, h, min, 0, 0).getTime() / 1000);
}

function fresh({ llm = null } = {}) {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const weekly = createWeekly({ store, llm });
  const review = createReview({ store, pack: null, llm, weekly });
  return { db, weekly, review };
}

function seedCourse(db, id, title = `课程 ${id}`) {
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?)`
  ).run(id, `fp-${id}`, title, `https://example.com/${id}`, localSec(2026, 12, 1), localSec(2026, 12, 1));
}

function seedKp(db, { id, courseId, title, createdAt, state = 'active', updatedAt = createdAt }) {
  db.prepare(
    `INSERT INTO knowledge_point
       (id, course_id, seq, title, summary, points_json, start_ms, end_ms, state, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    courseId,
    id,
    title,
    `${title} 的摘要`,
    JSON.stringify(['要点']),
    id * 1000,
    id * 1000 + 900,
    state,
    `hash-${id}`,
    createdAt,
    updatedAt
  );
}

function seedNotes(db, courseId, at) {
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (?, 'notes', ?, 0, 1024, 'sha', ?, 'ready')`
  ).run(courseId, `C:/courses/${courseId}/notes.docx`, at);
}

test('本地自然周：周日跨到周一的会话分别计入两周', () => {
  const { db, weekly } = fresh();
  seedCourse(db, 1);
  const started = localSec(2026, 12, 13, 23, 30);
  const ended = localSec(2026, 12, 14, 0, 30);
  db.prepare("INSERT INTO session (course_id, started_at, ended_at, mode, slide_enabled) VALUES (1, ?, ?, 'subtitle', 0)").run(
    started,
    ended
  );

  const current = weekly.get({ weekStart: '2026-12-14' });
  assert.equal(current.facts.session.onSiteSeconds, 1800, '只算周一 00:00 之后的 30 分钟');
  assert.equal(current.facts.study.days, 1);
  assert.equal(current.facts.session.includesIdle, true, '口径必须标注含暂停/挂机');

  const prev = weekly.get({ weekStart: '2026-12-07' });
  assert.equal(prev.facts.session.onSiteSeconds, 1800, '周日 23:30 之后的 30 分钟归上一周');
  db.close();
});

test('空数据周：显示 —，不用 0 冒充', () => {
  const { db, weekly } = fresh();
  const report = weekly.get({ weekStart: '2026-12-14' });
  assert.equal(report.facts.hasData, false);
  assert.equal(report.facts.session.onSiteSeconds, null);
  assert.equal(report.facts.study.days, null);
  assert.equal(report.facts.kp.added, null);
  assert.equal(report.facts.artifacts.total, null);
  assert.match(report.narrative, /还没有可统计/);
  db.close();
});

test('事实层：学习天数、知识点、打卡、任务、产物与成本同口径复算', () => {
  const { db, weekly } = fresh();
  seedCourse(db, 1);
  db.prepare("INSERT INTO session (course_id, started_at, ended_at, mode, slide_enabled) VALUES (1, ?, ?, 'subtitle', 0)").run(
    localSec(2026, 12, 14, 10),
    localSec(2026, 12, 14, 11)
  );
  seedKp(db, { id: 11, courseId: 1, title: '动态规划', createdAt: localSec(2026, 12, 15, 9) });
  seedKp(db, { id: 12, courseId: 1, title: '状态转移', createdAt: localSec(2026, 12, 16, 9) });
  seedKp(db, {
    id: 13,
    courseId: 1,
    title: '旧版知识点',
    state: 'superseded',
    createdAt: localSec(2026, 12, 1, 9),
    updatedAt: localSec(2026, 12, 15, 9)
  });
  const checkin = db.prepare(
    `INSERT INTO review_checkin (day, course_id, source, backfilled, checked_at, created_at)
     VALUES (?, 1, 'auto', 0, ?, ?)`
  );
  checkin.run('2026-12-16', localSec(2026, 12, 16, 21), localSec(2026, 12, 16, 21));
  checkin.run('2026-12-17', localSec(2026, 12, 17, 21), localSec(2026, 12, 17, 21));

  const plan = db
    .prepare(
      `INSERT INTO review_plan
         (course_id, generation, status, kind, anchor_date, first_due_date, source, enrolled_at, created_at, updated_at)
       VALUES (1, 1, 'active', 'memory', '2026-12-16', '2026-12-18', 'notes', ?, ?, ?)`
    )
    .run(localSec(2026, 12, 16), localSec(2026, 12, 16), localSec(2026, 12, 16));
  const round = db
    .prepare(
      `INSERT INTO review_round
         (plan_id, course_id, round_no, offset_days, due_date, status, created_at, updated_at)
       VALUES (?, 1, 1, 1, '2026-12-18', 'in_progress', ?, ?)`
    )
    .run(Number(plan.lastInsertRowid), localSec(2026, 12, 16), localSec(2026, 12, 16));
  db.prepare(
    `INSERT INTO review_task
       (round_id, course_id, kind, day_key, status, required, completed_at, created_at, updated_at)
     VALUES (?, 1, 'exercise', '2026-12-18', 'done', 1, ?, ?, ?)`
  ).run(Number(round.lastInsertRowid), localSec(2026, 12, 18, 20), localSec(2026, 12, 18), localSec(2026, 12, 18));

  seedNotes(db, 1, localSec(2026, 12, 15, 12));
  db.prepare(
    `INSERT INTO usage_event (ts, course_id, kind, model, prompt_tokens, completion_tokens, cost_cny, estimated, request_id)
     VALUES (?, 1, 'chat', 'deepseek-chat', 100, 50, 0.5, 0, 'req-weekly-1')`
  ).run(localSec(2026, 12, 15, 13));

  const report = weekly.get({ weekStart: '2026-12-14' });
  const facts = report.facts;
  assert.equal(facts.hasData, true);
  assert.equal(facts.session.onSiteSeconds, 3600);
  assert.equal(facts.study.days, 4, '周一会话 + 两次打卡 + 一个任务完成日');
  assert.equal(facts.kp.added, 2);
  assert.equal(facts.kp.superseded, 1);
  assert.equal(facts.checkin.days, 2);
  assert.equal(facts.checkin.rate, 0.286);
  assert.equal(facts.task.done, 1);
  assert.equal(facts.task.due, 1);
  assert.equal(facts.task.rate, 1);
  assert.equal(facts.artifacts.total, 1);
  assert.equal(facts.artifacts.byKind.notes, 1);
  assert.equal(facts.cost.cny, 0.5);
  assert.equal(facts.compare.sessionSeconds.prev, null, '上周没有数据时 delta 不用 0 冒充');
  assert.match(report.narrative, /学习 4 天/);
  db.close();
});

test('第 4 轮清理后：任务、薄弱点仍能从 append-only 归档里复算', () => {
  const { db, weekly, review } = fresh();
  const cutoff = localSec(2026, 12, 5);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seedCourse(db, 19, '算法讲解063 双向广搜');
  seedNotes(db, 19, cutoff - 100);
  for (let i = 1; i <= 5; i += 1) {
    seedKp(db, { id: i, courseId: 19, title: `知识点 ${i}`, createdAt: cutoff - 100 });
  }

  review.bootstrap({ today: '2026-12-05' });
  for (const day of ['2026-12-06', '2026-12-08', '2026-12-12']) {
    review.bootstrap({ today: day });
    const started = review.startRound({ courseId: 19, today: day });
    assert.equal(started.ok, true, started.message);
    for (const task of started.round.tasks) {
      const res = review.taskComplete({ taskId: task.id, today: day });
      assert.equal(res.ok, true, res.message);
    }
  }

  review.bootstrap({ today: '2026-12-20' });
  const started = review.startRound({ courseId: 19, today: '2026-12-20' });
  assert.equal(started.ok, true, started.message);
  const plan = db.prepare('SELECT * FROM review_plan WHERE course_id = 19 AND status = ?').get('active');
  db.prepare(
    `INSERT INTO review_weak_point (course_id, plan_id, round_id, kp_id, source, text, status, created_at)
     VALUES (19, ?, ?, 1, 'feynman', '边界条件容易漏', 'open', ?)`
  ).run(plan.id, started.round.id, localSec(2026, 12, 20, 10));
  for (const task of started.round.tasks) {
    const res = review.taskComplete({ taskId: task.id, today: '2026-12-20' });
    assert.equal(res.ok, true, res.message);
  }

  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_plan').get().n), 0, '第 4 轮后计划被清理');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_task').get().n), 0, '任务被清理');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM review_weak_point').get().n), 0, '薄弱点被清理');
  assert.ok(Number(db.prepare("SELECT COUNT(*) AS n FROM weekly_archive WHERE kind = 'task'").get().n) >= 5);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM weekly_archive WHERE kind = 'weak'").get().n), 1);

  const report = weekly.get({ weekStart: '2026-12-14' });
  assert.equal(report.facts.task.due, 5, '第 4 轮 5 个必做任务来自归档');
  assert.equal(report.facts.task.done, 5);
  assert.equal(report.facts.completion.count, 1);
  assert.ok(report.facts.weak.some((item) => item.kpTitle === '知识点 1'), '薄弱章节清理后仍可展示');
  db.close();
});

test('跨月打卡清理前归档：删除后周报仍算得出打卡', () => {
  const { db, weekly } = fresh();
  seedCourse(db, 1);
  db.prepare(
    `INSERT INTO review_checkin (day, course_id, source, backfilled, checked_at, created_at)
     VALUES ('2026-11-30', 1, 'auto', 0, ?, ?)`
  ).run(localSec(2026, 11, 30, 21), localSec(2026, 11, 30, 21));
  assert.equal(weekly.archiveCheckinsBefore('2026-12-01'), 1);
  db.prepare("DELETE FROM review_checkin WHERE day < '2026-12-01'").run();

  const report = weekly.get({ weekStart: '2026-11-30' });
  assert.equal(report.facts.checkin.days, 1, '打卡明细已删除，归档仍保留');
  assert.equal(report.facts.checkin.rate, 0.143);
  db.close();
});

test('LLM 润色：数字白名单与单位成对校验，失败回退模板', async () => {
  let mode = 'ok';
  const llm = {
    keyInfo: () => ({ ready: true }),
    async jsonChat({ messages }) {
      const payload = JSON.parse(messages[1].content);
      if (mode === 'bad') return { content: '{"text":"本周学习 999 天，效率惊人。"}', model: 'fake' };
      if (mode === 'unit') {
        return { content: JSON.stringify({ text: payload.template.replace(/学习 \d+ 天/, '学习 2 天') }), model: 'fake' };
      }
      return { content: JSON.stringify({ text: payload.template }), model: 'fake-good' };
    }
  };
  const { db, weekly } = fresh({ llm });
  seedCourse(db, 1);
  db.prepare("INSERT INTO session (course_id, started_at, ended_at, mode, slide_enabled) VALUES (1, ?, ?, 'subtitle', 0)").run(
    localSec(2026, 12, 14, 10),
    localSec(2026, 12, 14, 11)
  );
  seedKp(db, { id: 21, courseId: 1, title: '动态规划', createdAt: localSec(2026, 12, 15) });
  seedKp(db, { id: 22, courseId: 1, title: '状态转移', createdAt: localSec(2026, 12, 16) });
  db.prepare(
    `INSERT INTO review_checkin (day, course_id, source, backfilled, checked_at, created_at)
     VALUES ('2026-12-16', 1, 'auto', 0, ?, ?)`
  ).run(localSec(2026, 12, 16, 21), localSec(2026, 12, 16, 21));
  db.prepare(
    `INSERT INTO review_checkin (day, course_id, source, backfilled, checked_at, created_at)
     VALUES ('2026-12-17', 1, 'auto', 0, ?, ?)`
  ).run(localSec(2026, 12, 17, 21), localSec(2026, 12, 17, 21));

  const good = await weekly.generate({ weekStart: '2026-12-14', useLlm: true });
  assert.equal(good.model, 'fake-good');
  assert.equal(good.narrative, good.template, '只改写措辞时事实不变');
  assert.equal(good.llm.ok, true);

  const cached = weekly.get({ weekStart: '2026-12-14' });
  assert.equal(cached.cached, true);
  assert.equal(cached.narrative, good.narrative);

  mode = 'bad';
  const bad = await weekly.generate({ weekStart: '2026-12-14', useLlm: true });
  assert.equal(bad.model, null);
  assert.equal(bad.llm.ok, false);
  assert.equal(bad.llm.reason, 'NUMBER_NOT_IN_TEMPLATE');
  assert.equal(bad.narrative, bad.template, '数字不合规必须回退模板');

  mode = 'unit';
  const unit = await weekly.generate({ weekStart: '2026-12-14', useLlm: true });
  assert.equal(unit.llm.reason, 'NUMBER_UNIT_CHANGED', '数字集合没变但“4 天”被改成“2 天”也要拒绝');
  assert.equal(unit.narrative, unit.template);
  db.close();
});
