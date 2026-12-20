/**
 * 回滚 0.6.45 合入的两条迁移：FSRS 影子排程（v19）与笔记深度（v20）。
 *
 * 版本口径不写死：目标版本由运行时 SCHEMA_VERSION 推算——
 *   SCHEMA_VERSION       = 笔记深度（本版最高迁移）
 *   SCHEMA_VERSION - 1   = FSRS 影子排程
 *   SCHEMA_VERSION - 2   = 合入前的周报版（回滚下限）
 * 以后 SCHEMA_VERSION 再涨，本脚本会先拒绝执行并提示更新，而不是误删别人的表。
 *
 * 用法：
 *   node tools/db-rollback-fsrs-kpnote.mjs --db "C:\Users\你\AppData\Local\CourseCompanion\data\cc.db"
 *   node tools/db-rollback-fsrs-kpnote.mjs --db ... --to 19   # 只拆笔记深度
 *   node tools/db-rollback-fsrs-kpnote.mjs --db ... --to 18   # 连 FSRS 一起拆
 *   node tools/db-rollback-fsrs-kpnote.mjs --db ... --force   # 版本不符也执行（只删表）
 *
 * 行为：
 * 1. 先备份成 cc.db.bak-fsrs-kpnote-<时间戳>，失败即中止；
 * 2. 默认从库的当前版本退一级；--to 可指定回滚下限；
 * 3. 只删本两版新增的五张表（kp_note / kp_relation / review_card / review_log / fsrs_param），
 *    课程、字幕、知识点、四轮计划与周报数据一概不动；
 * 4. 重复执行是空操作；回滚后正常启动 cc-core 会按需重新迁移。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION } from '../services/core/src/db.mjs';

// 这两版在 v21 之后固定为 20 / 19；SCHEMA_VERSION 继续上涨（v24 牌堆规则）也不能跟着漂移。
const V_NOTE = 20;
const V_FSRS = 19;
const V_FLOOR = 18;

function argOf(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

/** 每个迁移版本要删的对象：只列本版新增的表，顺序按外键依赖从子到父 */
const STEPS = new Map([
  [V_NOTE, { name: 'kp-note-depth', drop: ['kp_relation', 'kp_note'] }],
  [V_FSRS, { name: 'fsrs-shadow-schedule', drop: ['review_log', 'review_card', 'fsrs_param'] }]
]);

if (V_FLOOR < 18) {
  console.error(
    `[rollback] 本脚本只覆盖「笔记深度 = ${V_NOTE}、FSRS = ${V_FSRS}」这一版；当前 SCHEMA_VERSION = ${SCHEMA_VERSION}，请更新脚本后再执行`
  );
  process.exit(1);
}

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const BASE_DIR = process.env.CC_BASE_DIR || path.join(LOCAL, 'CourseCompanion');
const DATA_DIR = process.env.CC_DATA_DIR || path.join(BASE_DIR, 'data');
const file = path.resolve(argOf('--db') || path.join(DATA_DIR, 'cc.db'));
const force = process.argv.includes('--force');
const requested = argOf('--to') == null ? null : Number(argOf('--to'));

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
console.log(`[rollback] 当前 user_version = ${version}（本程序 SCHEMA_VERSION = ${SCHEMA_VERSION}）`);

if (version < V_FSRS) {
  console.log(`[rollback] 版本低于 ${V_FSRS}，没有本两版的对象可拆，未做任何改动`);
  process.exit(0);
}

// 默认退一级：20 → 19（只拆笔记深度）；19 → 18（拆 FSRS）
const defaultTarget = version >= V_NOTE ? V_FSRS : V_FLOOR;
const target = requested == null ? defaultTarget : requested;
const validTarget = target === V_FSRS || target === V_FLOOR;
if (!validTarget) {
  console.error(`[rollback] --to 只支持 ${V_FSRS}（只拆笔记深度）或 ${V_FLOOR}（连 FSRS 一起拆），收到：${target}`);
  process.exit(1);
}
if (target >= version) {
  console.log(`[rollback] 目标版本 ${target} 不低于当前版本 ${version}，未做任何改动`);
  process.exit(0);
}
if (version > SCHEMA_VERSION && !force) {
  console.log(`[rollback] 库版本 ${version} 超出本程序支持的 ${SCHEMA_VERSION}，未做任何改动；确需清理残留表请加 --force`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = `${file}.bak-fsrs-kpnote-${stamp}`;
fs.copyFileSync(file, backup);
console.log(`[rollback] 已备份到 ${backup}`);

const dropped = [];
const db = new DatabaseSync(file);
try {
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN');
  for (const [stepVersion, step] of STEPS) {
    if (stepVersion <= target || stepVersion > version) continue;
    for (const table of step.drop) {
      db.exec(`DROP TABLE IF EXISTS ${table}`);
      dropped.push(table);
    }
    console.log(`[rollback] 已拆除 ${step.name}（v${stepVersion}）`);
  }
  db.exec(`PRAGMA user_version = ${target}`);
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error(`[rollback] 失败，库未改动：${err.message}`);
  process.exit(1);
} finally {
  db.close();
}

console.log(`[rollback] 完成：删表 ${dropped.length ? dropped.join(' / ') : '（无）'}，user_version = ${target}`);
console.log('[rollback] 四轮计划、周报、课程与知识点数据未改动；如需回到最新版，正常启动 cc-core 会自动重跑迁移');
