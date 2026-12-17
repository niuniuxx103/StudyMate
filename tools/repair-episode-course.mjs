#!/usr/bin/env node
/**
 * 数据修复：把误挂在「系列主页面课程」名下的某分集内容，迁移到该分集自己的课程行。
 *
 * 背景：浏览器路径以前按标题指纹建课，主页面（系列名）先建了课程，切到第 36 集后
 * 6 秒内拉到的字幕/生成的知识点被写进了主页面的课程行。修复后不再删除而是迁移：
 *   course(20, springboot 主页面) 的 502 段字幕 + 7 条知识点 + 笔记/索引/对话/作业/会话
 *   → 新建 course(bvid:BV1ATPQz5ETB#p36, "036-…")。
 *
 * 默认 dry-run（只读盘点）；加 --apply 在一个事务里执行，执行前自动备份数据库。
 *
 * 用法：
 *   node tools/repair-episode-course.mjs --course 20 --page 36 --bvid BV1ATPQz5ETB \
 *        --title "036-配合@Builder注解的@Singular注解_哔哩哔哩_bilibili" --cid 36576297803 [--apply]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const apply = process.argv.includes('--apply');
const sourceId = Number(arg('course', '0'));
const page = Number(arg('page', '0'));
const bvid = arg('bvid', '');
if (!sourceId || !page || !bvid) {
  console.error('缺少参数：--course <id> --page <p> --bvid <BV...>');
  process.exit(2);
}
const cid = Number(arg('cid', '0')) || null;
const newTitle = arg('title', '');

const defaultDb = path.join(
  process.env.CC_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'CourseCompanion', 'data'),
  'cc.db'
);
const dbFile = arg('db', defaultDb);
if (!fs.existsSync(dbFile)) {
  console.error('找不到数据库：', dbFile);
  process.exit(2);
}

const canonicalKey = `bvid:${bvid}#p${page}`;
const fingerprint = crypto.createHash('sha256').update(`bilibili|identity|${canonicalKey}`).digest('hex');

function open(readOnly) {
  return new DatabaseSync(dbFile, { readOnly });
}

function listTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
}

function plan(db) {
  const src = db.prepare('SELECT * FROM course WHERE id = ?').get(sourceId);
  if (!src) throw new Error(`源课程不存在：${sourceId}`);
  if (src.platform !== 'bilibili') throw new Error(`源课程不是浏览器课程：${src.platform}`);
  const existing = db.prepare('SELECT * FROM course WHERE canonical_key = ?').all(canonicalKey);
  const kpIds = db.prepare('SELECT id FROM knowledge_point WHERE course_id = ?').all(sourceId).map((r) => r.id);
  const threadIds = db.prepare('SELECT id FROM chat_thread WHERE course_id = ?').all(sourceId).map((r) => r.id);
  const tables = listTables(db);
  const moves = [];
  for (const t of tables) {
    if (t === 'course' || t === 'course_identity') continue;
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (cols.includes('course_id')) {
      const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE course_id = ?`).get(sourceId).n;
      if (n) moves.push({ table: t, column: 'course_id', count: n });
    }
  }
  const kpRef = [];
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (cols.includes('kp_id') && !cols.includes('course_id') && kpIds.length) {
      const marks = kpIds.map(() => '?').join(',');
      const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE kp_id IN (${marks})`).get(...kpIds).n;
      if (n) kpRef.push({ table: t, count: n });
    }
  }
  let msgMoves = 0;
  if (threadIds.length) {
    const marks = threadIds.map(() => '?').join(',');
    msgMoves = db.prepare(`SELECT COUNT(*) n FROM chat_message WHERE thread_id IN (${marks})`).get(...threadIds).n;
  }
  const usage = db.prepare('SELECT COUNT(*) n FROM usage_event WHERE course_id = ?').get(sourceId).n;
  return { src, existing, kpIds, threadIds, moves, kpRef, msgMoves, usage, tables };
}

const ro = open(true);
const p = plan(ro);
ro.close();

console.log(`数据库：${dbFile}`);
console.log(`源课程：#${p.src.id} ${p.src.title}  canonical=${p.src.canonical_key}`);
console.log(`目标：${canonicalKey}  fingerprint=${fingerprint.slice(0, 16)}…  title=${newTitle || '(沿用源标题)'}`);
console.log(`已存在同 canonical 课程：${p.existing.map((c) => `#${c.id}`).join(', ') || '无'}`);
console.log('待迁移行：');
for (const m of p.moves) console.log(`  ${m.table}.course_id  ${m.count}`);
for (const k of p.kpRef) console.log(`  ${k.table}.kp_id  ${k.count}（kp: ${p.kpIds.join(',')}）`);
if (p.msgMoves) console.log(`  chat_message(thread ${p.threadIds.join(',')})  ${p.msgMoves}`);
if (!apply) {
  console.log('\n[dry-run] 未写入。加 --apply 执行迁移（会先备份数据库）。');
  process.exit(0);
}

// 备份（主库 + WAL）
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupDir = path.join(path.dirname(dbFile), 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, `cc.before-episode-repair-${stamp}.db`);
fs.copyFileSync(dbFile, backupFile);
for (const suffix of ['-wal', '-shm']) {
  if (fs.existsSync(dbFile + suffix)) fs.copyFileSync(dbFile + suffix, backupFile + suffix);
}
console.log('已备份：', backupFile);

const db = open(false);
db.exec('BEGIN IMMEDIATE');
try {
  let target = db.prepare('SELECT * FROM course WHERE canonical_key = ?').get(canonicalKey);
  const now = Math.floor(Date.now() / 1000);
  if (!target) {
    const cols = db.prepare('PRAGMA table_info(course)').all().map((c) => c.name);
    const row = { ...p.src };
    delete row.id;
    row.fingerprint = fingerprint;
    row.title = newTitle || p.src.title;
    row.url = `https://www.bilibili.com/video/${bvid}?p=${page}`;
    row.created_at = now;
    row.last_seen_at = now;
    row.seq = undefined;
    row.canonical_key = canonicalKey;
    row.course_identity = 'bvid';
    row.episode_no = page;
    row.identity_source = 'repair-episode';
    row.identity_conflict = 0;
    row.mixed_suspected = 0;
    row.rev = 0;
    row.deleted_at = null;
    row.deleted_reason = null;
    row.purge_after = null;
    row.deleted_batch = null;
    const keys = cols.filter((c) => c !== 'id' && row[c] !== undefined);
    db.prepare(`INSERT INTO course (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
    target = db.prepare('SELECT * FROM course WHERE canonical_key = ?').get(canonicalKey);
    console.log(`已新建分集课程 #${target.id} ${target.title}`);
  } else {
    console.log(`复用已有分集课程 #${target.id}`);
  }
  const targetId = target.id;

  const moved = [];
  for (const t of p.tables) {
    if (t === 'course' || t === 'course_identity') continue;
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (cols.includes('course_id')) {
      const res = db.prepare(`UPDATE ${t} SET course_id = ? WHERE course_id = ?`).run(targetId, sourceId);
      if (res.changes) moved.push(`${t}=${res.changes}`);
    }
  }
  if (p.kpIds.length) {
    const marks = p.kpIds.map(() => '?').join(',');
    for (const t of p.tables) {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      if (cols.includes('kp_id') && !cols.includes('course_id')) {
        const res = db.prepare(`UPDATE ${t} SET kp_id = kp_id WHERE kp_id IN (${marks})`).run(...p.kpIds);
        if (res.changes) moved.push(`${t}(kp)=${res.changes}`);
      }
    }
  }
  // 身份行：把源课程那条记录改挂到分集课程并写新 canonical
  db.prepare(
    `UPDATE course_identity SET course_id = ?, canonical_key = ?, episode_no = ?, cid = COALESCE(?, cid), last_seen_at = ?
     WHERE course_id = ?`
  ).run(targetId, canonicalKey, page, cid, now, sourceId);
  // 源课程重置采集派生状态（保留主页面课程本身）
  db.prepare('UPDATE course SET mixed_suspected = 0 WHERE id IN (?, ?)').run(sourceId, targetId);
  db.exec('COMMIT');
  console.log('迁移完成：', moved.join(', '));
} catch (err) {
  db.exec('ROLLBACK');
  console.error('迁移失败，已回滚：', err.message);
  process.exitCode = 1;
} finally {
  db.close();
}