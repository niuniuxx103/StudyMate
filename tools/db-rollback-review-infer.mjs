/**
 * 回滚 0.6.44「线索推理合成玩法」数据库迁移（user_version 15 → 14）。
 * 合并 v15 数据地基后 SCHEMA_VERSION = 16，15/16 都可直接执行本脚本。
 *
 * 用法：
 *   node tools/db-rollback-review-infer.mjs --db "C:\Users\你\AppData\Local\CourseCompanion\data\cc.db"
 *   node tools/db-rollback-review-infer.mjs --db ... --force   # 允许在非 15/16 版本上执行（只删表）
 *
 * 行为：
 * 1. 先把库复制成 cc.db.bak-review-infer-<时间戳>，失败即中止；
 * 2. 默认要求 user_version = 15 或当前 SCHEMA_VERSION，否则只打印现状、不做任何改动；
 * 3. 删掉 review_infer_* 五张表、review_task.score 列，user_version 置回 14；
 * 4. 不触碰 review_clue / review_system 其余表，经典线索流程不受影响。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION } from '../services/core/src/db.mjs';

function argOf(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const BASE_DIR = process.env.CC_BASE_DIR || path.join(LOCAL, 'CourseCompanion');
const DATA_DIR = process.env.CC_DATA_DIR || path.join(BASE_DIR, 'data');
const file = path.resolve(argOf('--db') || path.join(DATA_DIR, 'cc.db'));
const force = process.argv.includes('--force');

if (!fs.existsSync(file)) {
  console.error(`[rollback] 找不到数据库：${file}`);
  process.exit(1);
}

const version = (() => {
  const probe = new DatabaseSync(file);
  try {
    return Number(probe.prepare('PRAGMA user_version').get().user_version || 0);
  } finally {
    probe.close();
  }
})();

console.log(`[rollback] 数据库：${file}`);
console.log(`[rollback] 当前 user_version = ${version}`);

const allowed = version === 15 || version === SCHEMA_VERSION;
if (!allowed && !force) {
  console.log(`[rollback] 不是 15/${SCHEMA_VERSION}，未做任何改动；确需清理残留表请加 --force`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = `${file}.bak-review-infer-${stamp}`;
fs.copyFileSync(file, backup);
console.log(`[rollback] 已备份到 ${backup}`);

const db = new DatabaseSync(file);
try {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN');
  db.exec(`
    DROP TABLE IF EXISTS review_infer_attempt;
    DROP TABLE IF EXISTS review_infer_edge;
    DROP TABLE IF EXISTS review_infer_recipe;
    DROP TABLE IF EXISTS review_infer_progress;
    DROP TABLE IF EXISTS review_infer_node;
  `);
  try {
    db.exec('ALTER TABLE review_task DROP COLUMN score');
  } catch (err) {
    console.warn(`[rollback] review_task.score 未删除（${err.message}），该列留空不影响经典模式`);
  }
  db.exec('PRAGMA user_version = 14');
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`[rollback] 失败，库未改动：${err.message}`);
  process.exit(1);
} finally {
  db.close();
}

console.log('[rollback] 完成：五张 review_infer_* 表已删除，user_version = 14');
console.log('[rollback] 如需回到 15，正常启动 cc-core 会自动重跑迁移（推理台数据为空，需重新生成）');
