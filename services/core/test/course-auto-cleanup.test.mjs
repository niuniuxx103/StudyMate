/**
 * 回归：空课程自动回收
 * 规则：超过 idleDays 未访问 + 无课件/知识点/笔记/对话/复习/导出等内容
 *       + 字幕为空或累计观看 < maxWatchSec → 软删进回收站（deleted_reason=auto_empty），
 *       保留 retentionDays 天；过期后自动彻底删除，且不会碰用户手动删除的回收站课程。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-auto-cleanup-'));
process.env.CC_LIBRARY_DIR = path.join(tmpRoot, 'library');
fs.mkdirSync(path.join(process.env.CC_LIBRARY_DIR, 'courses'), { recursive: true });
const { createLibrary } = await import('../src/library.mjs');

function setup() {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const logs = [];
  const library = createLibrary({
    store,
    deck: {},
    pack: {},
    log: (...args) => logs.push(args.join(' ')),
    dataDir: path.join(tmpRoot, 'data')
  });
  return { db, store, library, logs };
}

let seq = 0;
function addCourse(store, db, { title = '课程', old = true, now } = {}) {
  seq += 1;
  const ts = now || Math.floor(Date.now() / 1000);
  const course = store.upsertCourse({
    fingerprint: `fp-auto-${seq}`,
    platform: 'bilibili',
    title,
    url: `https://www.bilibili.com/video/BVauto${seq}`,
    totalDurationMs: 600000
  });
  const seen = old ? ts - 10 * 86400 : ts - 3600;
  db.prepare('UPDATE course SET created_at = ?, last_seen_at = ? WHERE id = ?').run(ts - 20 * 86400, seen, course.id);
  return course;
}

function addSession(db, courseId, seconds, now) {
  const ts = now || Math.floor(Date.now() / 1000);
  const res = db
    .prepare(
      `INSERT INTO session (course_id, started_at, ended_at, mode, slide_enabled)
       VALUES (?, ?, ?, 'text_only', 0)`
    )
    .run(courseId, ts - 1000, ts - 1000 + seconds);
  return Number(res.lastInsertRowid);
}

test('自动回收：空壳/误开短看课程进回收站；有内容、看过、刚访问、任务运行中的课程不动', () => {
  const { db, store, library } = setup();
  const now = Math.floor(Date.now() / 1000);

  const empty = addCourse(store, db, { title: '只误开的空课程' });
  const shortWithSubs = addCourse(store, db, { title: '看了几秒就退出（有字幕）' });
  const sShort = addSession(db, shortWithSubs.id, 6, now);
  store.addTranscriptSegments(shortWithSubs.id, sShort, [{ startMs: 0, endMs: 1000, text: '字幕一' }]);

  const watched = addCourse(store, db, { title: '看了十分钟的课程' });
  const sWatched = addSession(db, watched.id, 600, now);
  store.addTranscriptSegments(watched.id, sWatched, [{ startMs: 0, endMs: 1000, text: '字幕二' }]);

  const watchedNoSubs = addCourse(store, db, { title: '手动看了两分半但没有字幕的课程' });
  addSession(db, watchedNoSubs.id, 146, now);

  const recent = addCourse(store, db, { title: '昨天刚打开的空课程', old: false });
  const withKp = addCourse(store, db, { title: '有知识点的课程' });
  store.addKnowledgePoint({ courseId: withKp.id, seq: 1, title: '知识点', spans: [[0, 1000]], contentHash: 'kp-hash' });
  const running = addCourse(store, db, { title: '任务运行中的空课程' });
  const job = store.ensureJob(running.id, 'ingest');
  store.setJobState(job.id, 'running');

  const dry = library.sweepAutoEmpty({ now, dryRun: true });
  assert.equal(dry.ok, true);
  assert.deepEqual(
    dry.ids.sort((a, b) => a - b),
    [empty.id, shortWithSubs.id].sort((a, b) => a - b),
    '只应命中纯空壳与短看课程'
  );

  const result = library.sweepAutoEmpty({ now });
  assert.equal(result.deleted, 2);
  const rows = db.prepare('SELECT id, deleted_reason, purge_after, deleted_batch, deleted_at FROM course ORDER BY id').all();
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  for (const id of [empty.id, shortWithSubs.id]) {
    const row = byId.get(id);
    assert.ok(row.deleted_at, '应已软删除');
    assert.equal(row.deleted_reason, 'auto_empty');
    assert.match(row.deleted_batch, /^auto-empty-/);
    assert.ok(Number(row.purge_after) > now + 13 * 86400, '默认保留 14 天');
  }
  for (const id of [watched.id, watchedNoSubs.id, recent.id, withKp.id, running.id]) {
    assert.equal(byId.get(id).deleted_at, null, `课程 ${id} 不应被回收`);
  }
  const trash = library.listTrash();
  assert.equal(trash.length, 2);
  assert.ok(trash.every((item) => item.deletedReason === 'auto_empty'));
  assert.equal(trash[0].remainingDays, 14);

  // 回收站里可恢复
  const restored = library.restoreTrash({ batch: byId.get(empty.id).deleted_batch });
  assert.equal(restored.ok, true);
  assert.equal(db.prepare('SELECT deleted_at FROM course WHERE id = ?').get(empty.id).deleted_at, null);

  // 回收时未结束的会话会被关闭
  const empty2 = addCourse(store, db, { title: '带着未结束会话的空课程' });
  const sOpen = addSession(db, empty2.id, 0, now);
  db.prepare('UPDATE session SET ended_at = NULL, started_at = ? WHERE id = ?').run(now - 5, sOpen);
  assert.equal(library.sweepAutoEmpty({ now }).deleted, 1);
  const closed = db.prepare('SELECT ended_at, end_reason FROM session WHERE id = ?').get(sOpen);
  assert.ok(closed.ended_at);
  assert.equal(closed.end_reason, 'auto_empty_cleanup');
});

test('过期自动彻底删除：只清 auto_empty 且删掉采集/课程目录；用户手动删除的回收站课程不动', () => {
  const { db, store, library } = setup();
  const now = Math.floor(Date.now() / 1000);
  const auto = addCourse(store, db, { title: '过期的自动回收课程' });
  const manual = addCourse(store, db, { title: '用户手动删除的课程', old: false });

  const sweep = library.sweepAutoEmpty({ now });
  assert.equal(sweep.deleted, 1);
  const autoRow = db.prepare('SELECT id, fingerprint, deleted_batch FROM course WHERE id = ?').get(auto.id);
  assert.ok(autoRow.deleted_batch);

  const manualDel = library.softDeleteCourses({ courseIds: [manual.id] });
  assert.equal(manualDel.ok, true);
  const manualBatch = manualDel.batch;

  // 让两个批次的保留期都过期
  db.prepare('UPDATE course SET purge_after = ? WHERE deleted_reason = ? OR deleted_reason = ?').run(now - 10, 'auto_empty', 'user');

  // 造两个磁盘目录：回收站课程目录（Documents 课程库）与采集目录（LOCALAPPDATA captures）
  const suffix = String(autoRow.fingerprint).slice(0, 12).toLowerCase();
  const libCourseDir = path.join(process.env.CC_LIBRARY_DIR, 'courses', `自动回收课_${suffix}`);
  fs.mkdirSync(path.join(libCourseDir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(libCourseDir, 'artifacts', 'note.md'), 'x');
  const captureDir = path.join(tmpRoot, 'data', 'captures', 'courses', String(auto.id), 'slides');
  fs.mkdirSync(captureDir, { recursive: true });
  fs.writeFileSync(path.join(captureDir, '001.png'), 'x');

  const purged = library.purgeExpiredAutoEmpty({ now });
  assert.equal(purged.ok, true);
  assert.equal(purged.purged, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM course WHERE id = ?').get(auto.id).n, 0, '过期的 auto_empty 行应彻底删除');
  assert.equal(fs.existsSync(libCourseDir), false, '课程库目录应删除');
  assert.equal(fs.existsSync(path.join(tmpRoot, 'data', 'captures', 'courses', String(auto.id))), false, '采集目录应删除');

  const manualRow = db.prepare('SELECT deleted_at, deleted_reason FROM course WHERE id = ?').get(manual.id);
  assert.ok(manualRow.deleted_at, '用户手动删除的回收站课程仍在');
  assert.equal(manualRow.deleted_reason, 'user');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM course WHERE deleted_batch = ?').get(manualBatch).n, 1);
});