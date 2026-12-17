/** 047 同名课程合并脚本：备份、越界内容迁移、行数守恒与回收站。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.mjs';
import { main } from '../../../tools/db-merge-duplicate-course.mjs';

const TS = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);

function seedCourse(db, { id, title, duration, fingerprint, episodeNo = null }) {
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, total_duration_ms, episode_no, created_at, last_seen_at)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?, ?, ?)`
  ).run(id, fingerprint, title, `https://www.bilibili.com/video/${fingerprint}`, duration, episodeNo, TS, TS);
}

function seedSegment(db, { id, courseId, startMs, text }) {
  db.prepare(
    `INSERT INTO transcript_segment
       (id, course_id, start_ms, end_ms, text, source, block_key, content_hash, created_at)
     VALUES (?, ?, ?, ?, ?, 'official_sub', ?, ?, ?)`
  ).run(id, courseId, startMs, startMs + 1000, text, `block-${id}`, `hash-${id}`, TS);
}

function seedKp(db, { id, courseId, seq, title, startMs }) {
  db.prepare(
    `INSERT INTO knowledge_point
       (id, course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, courseId, seq, title, title, '[]', startMs, startMs + 1000, `kp-hash-${id}`, TS, TS);
}

function counts(db) {
  const one = (sql, id) => Number(db.prepare(sql).get(id).n || 0);
  return {
    segments: one('SELECT COUNT(*) AS n FROM transcript_segment WHERE course_id = ?', 1) +
      one('SELECT COUNT(*) AS n FROM transcript_segment WHERE course_id = ?', 2) +
      one('SELECT COUNT(*) AS n FROM transcript_segment WHERE course_id = ?', 3),
    kps: one('SELECT COUNT(*) AS n FROM knowledge_point WHERE course_id = ?', 1) +
      one('SELECT COUNT(*) AS n FROM knowledge_point WHERE course_id = ?', 2) +
      one('SELECT COUNT(*) AS n FROM knowledge_point WHERE course_id = ?', 3)
  };
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-merge-course-'));
  const file = path.join(dir, 'cc.db');
  const { db } = openDatabase({ file });
  seedCourse(db, { id: 1, title: '047-web 自动配置都默认配置了什么', duration: 60_000, fingerprint: 'fp-keep' });
  seedCourse(db, { id: 2, title: '047-web 自动配置都默认配置了什么', duration: 60_000, fingerprint: 'fp-drop' });
  seedCourse(db, { id: 3, title: '第36集 Web 自动配置', duration: 90_000, fingerprint: 'fp-ep36', episodeNo: 36 });

  seedSegment(db, { id: 101, courseId: 1, startMs: 0, text: '047 自己的第一段。' });
  seedSegment(db, { id: 102, courseId: 1, startMs: 1000, text: '047 自己的第二段。' });
  seedSegment(db, { id: 201, courseId: 2, startMs: 1000, text: '047 重复采集的一段。' });
  seedSegment(db, { id: 202, courseId: 2, startMs: 70_000, text: '第36集越权写入的一段。' });
  seedSegment(db, { id: 301, courseId: 3, startMs: 0, text: '第36集自己的第一段。' });

  seedKp(db, { id: 11, courseId: 1, seq: 1, title: '047 知识点', startMs: 0 });
  seedKp(db, { id: 21, courseId: 2, seq: 1, title: '047 重复知识点', startMs: 1000 });
  seedKp(db, { id: 22, courseId: 2, seq: 2, title: '第36集越权知识点', startMs: 70_000 });
  seedKp(db, { id: 31, courseId: 3, seq: 1, title: '第36集知识点', startMs: 0 });

  const before = counts(db);
  db.close();
  return { dir, file, before };
}

test('047 合并：先预演不写库，执行时自动备份并按越界证据迁移', () => {
  const { dir, file, before } = fixture();
  const base = ['--db', file, '--title', '047-web', '--keep', '1', '--drop', '2', '--foreign-to', '3'];

  assert.equal(main(base), 0, '预演应成功');
  let probe = new DatabaseSync(file);
  assert.equal(probe.prepare('SELECT COUNT(*) AS n FROM transcript_segment WHERE course_id = 2').get().n, 2, '预演不写库');
  assert.equal(fs.readdirSync(dir).some((name) => name.includes('.bak-merge-course-')), false, '预演不产生备份');
  probe.close();

  assert.equal(main([...base, '--apply']), 0, '执行应成功');
  probe = new DatabaseSync(file);
  const seg = (courseId, id) =>
    Boolean(probe.prepare('SELECT 1 AS hit FROM transcript_segment WHERE course_id = ? AND id = ?').get(courseId, id));
  const kp = (courseId, id) =>
    Boolean(probe.prepare('SELECT 1 AS hit FROM knowledge_point WHERE course_id = ? AND id = ?').get(courseId, id));
  assert.equal(seg(3, 202), true, '越界字幕应迁到第 36 集课程');
  assert.equal(kp(3, 22), true, '越界知识点应迁到第 36 集课程');
  assert.equal(seg(1, 201), true, '剩余字幕应并入保留课程');
  assert.equal(kp(1, 21), true, '剩余知识点应并入保留课程');
  assert.equal(seg(2, 201), false);
  assert.equal(kp(2, 21), false);
  assert.equal(Number(probe.prepare('SELECT COUNT(*) AS n FROM transcript_segment WHERE course_id = 2').get().n), 0);
  assert.equal(Number(probe.prepare('SELECT COUNT(*) AS n FROM knowledge_point WHERE course_id = 2').get().n), 0);
  assert.notEqual(probe.prepare('SELECT deleted_at FROM course WHERE id = 2').get().deleted_at, null, '来源课程进回收站');
  assert.deepEqual(counts(probe), before, '字幕与知识点总数守恒，不删除真实内容');
  probe.close();

  const backups = fs.readdirSync(dir).filter((name) => name.includes('.bak-merge-course-'));
  assert.equal(backups.length, 1, '执行前应生成一份备份');
  assert.ok(fs.statSync(path.join(dir, backups[0])).size > 0);
});
