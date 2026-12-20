/**
 * v24 迁移回归：从「真实 v23 结构」升级，而不是空库建表。
 *
 * v23 已被主线批次 1 的 review_code_lang_cache 占用。这里先把库退到 v23
 * （review_infer_progress 没有 round_index / ended，且体力是旧值），再走
 * openDatabase 的正式升级路径，验证：
 * - from=23 → to=24，且升级前生成 .bak；
 * - 两列补齐，旧体力回满、ended / round_index 归零，提示与错误计数保留；
 * - 二次 migrate 返回空；
 * - rollbackV24 可删列退回 v23，行数不变，再开库还能升回 24。
 *
 * 运行：node --test services/core/test/db-v24-migration.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { migrate, openDatabase, rollbackV24, SCHEMA_VERSION } from '../src/db.mjs';

function columnsOf(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function seedProgress(db) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (1, 'fp-v24', 'bilibili', 'v24 迁移课程', 'bilibili-desktop://window/v24', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO review_plan
       (id, course_id, generation, anchor_date, first_due_date, enrolled_at, created_at, updated_at)
     VALUES (1, 1, 1, '2026-12-20', '2026-12-21', ?, ?, ?)`
  ).run(now, now, now);
  db.prepare(
    `INSERT INTO review_round
       (id, plan_id, course_id, round_no, offset_days, due_date, status, created_at, updated_at)
     VALUES (1, 1, 1, 1, 1, '2026-12-21', 'in_progress', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO review_task
       (id, round_id, course_id, kind, day_key, status, required, created_at, updated_at)
     VALUES (1, 1, 1, 'inference', '2026-12-21', 'in_progress', 1, ?, ?)`
  ).run(now, now);
  // 旧版体力：跨轮共用、曾归零回血，这里放一个残血值验证升级会回满。
  db.prepare(
    `INSERT INTO review_infer_progress
       (task_id, stamina, stamina_max, hints_used, wrong_count, updated_at)
     VALUES (1, 1, 5, 2, 3, ?)`
  ).run(now);
}

test('v24 迁移：v23 老库升级补列、回满体力、幂等且可回滚', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-v24-'));
  const file = path.join(dir, 'cc.db');

  // 先建到 v24，再用正式回滚函数退成 v23 真实结构（行与旧体力都保留）。
  const first = openDatabase({ file });
  assert.equal(SCHEMA_VERSION, 24);
  seedProgress(first.db);
  const rolled = rollbackV24(first.db);
  assert.equal(rolled.rolledBack, true);
  assert.equal(rolled.to, 23);
  assert.equal(Number(first.db.prepare('PRAGMA user_version').get().user_version), 23);
  const v23Columns = columnsOf(first.db, 'review_infer_progress');
  assert.ok(!v23Columns.includes('round_index'), 'v23 结构不应有 round_index');
  assert.ok(!v23Columns.includes('ended'), 'v23 结构不应有 ended');
  assert.equal(
    Number(first.db.prepare('SELECT stamina FROM review_infer_progress WHERE task_id = 1').get().stamina),
    1,
    '升级前保留旧体力'
  );
  first.db.close();

  // 正式升级路径：v23 → v24，必须先备份。
  const upgraded = openDatabase({ file });
  const db = upgraded.db;
  assert.equal(upgraded.migration.from, 23);
  assert.equal(upgraded.migration.to, 24);
  assert.deepEqual(upgraded.migration.applied, ['review-infer-deck-rules']);
  assert.ok(
    upgraded.migration.backupPath && fs.existsSync(upgraded.migration.backupPath),
    'v23 老库升级前必须留 .bak'
  );
  console.log(
    '[v24] 老库升级',
    JSON.stringify({
      from: upgraded.migration.from,
      to: upgraded.migration.to,
      applied: upgraded.migration.applied,
      backup: path.basename(upgraded.migration.backupPath),
      columns: columnsOf(db, 'review_infer_progress')
    })
  );

  const v24Columns = columnsOf(db, 'review_infer_progress');
  assert.ok(v24Columns.includes('round_index'));
  assert.ok(v24Columns.includes('ended'));
  const row = db.prepare('SELECT * FROM review_infer_progress WHERE task_id = 1').get();
  assert.equal(row.stamina, 5, '旧体力升级后回满');
  assert.equal(row.ended, 0);
  assert.equal(row.round_index, 0);
  assert.equal(row.hints_used, 2, '提示用量不能被迁移重置');
  assert.equal(row.wrong_count, 3, '错误计数不能被迁移重置');

  // 幂等：二次迁移什么都不做。
  const again = migrate(db);
  assert.deepEqual(again.applied, []);
  assert.equal(again.from, 24);
  assert.equal(again.to, 24);

  // 回滚：只删两列，progress 行与体力值保留。
  const rollbackAgain = rollbackV24(db);
  assert.equal(rollbackAgain.to, 23);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 23);
  const afterRollbackCols = columnsOf(db, 'review_infer_progress');
  assert.ok(!afterRollbackCols.includes('round_index'));
  assert.ok(!afterRollbackCols.includes('ended'));
  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS n FROM review_infer_progress').get().n),
    1,
    '回滚不删历史进度行'
  );
  db.close();

  // 回滚后再开库，仍能重新升到 24（迁移可重复触达）。
  const reopened = openDatabase({ file });
  assert.equal(reopened.migration.from, 23);
  assert.equal(reopened.migration.to, 24);
  assert.ok(columnsOf(reopened.db, 'review_infer_progress').includes('ended'));
  reopened.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
