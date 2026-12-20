/**
 * v15 数据地基回归：
 * - 系列身份分层与冲突判定（5% 时长 / 6 小时间隔）；
 * - pageKey 会话命名空间：第二集首页不会被第一集吞掉（含跨会话哈希兜底）；
 * - 判重口径统一：采集 / 文件清单 / 本机服务 / 组卷共用 DEDUPE_DEFAULTS；
 * - 截图指标与会话归属落库，知识点按时间点连上 slide_id；
 * - v15 迁移可回滚、可重跑、升级前后行数一致、旧库升级有备份、历史只标注不拆分。
 *
 * 运行：node --test services/core/test/v15-data-foundation.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEDUPE_DEFAULTS } from '@cc/shared';
import { createPageTracker, SlideStore, PIPELINE_DEFAULTS } from '@cc/capture';

import { openDatabase, rollbackV15, tableRowCounts, SCHEMA_VERSION } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createP1 } from '../src/p1.mjs';
import {
  backfillIdentity,
  detectMixed,
  identityConflicts,
  normalizeTitle,
  parseEpisode,
  resolveIdentity
} from '../src/identity.mjs';

function tmpDir(prefix = 'cc-v15-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function bitmapOf(width = 8, height = 8, rgba = [250, 250, 250, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

/** 构造一份与 analyzePage 同形的页面信号，避免单测依赖真实截图 */
function fakeSignals({ title, ink = 0.2, grayFill = 0 }) {
  return {
    ok: true,
    slide: true,
    kind: 'full-white',
    region: { x: 0, y: 0, width: 64, height: 36 },
    railScore: 0,
    canvas: { x: 0, y: 0, width: 64, height: 36 },
    letterbox: { top: 0, bottom: 0 },
    contentHeight: 36,
    thumbHash: `thumb-${title}`,
    layoutHash: `layout-${title}`,
    headerHash: `header-${title}`,
    inkScore: ink,
    coverage: 0.6,
    bbox: { width: 0.9, height: 0.8 },
    colors: { white: 0.85, green: 0, dark: 0.1, skin: 0, colorful: 0 },
    selection: 0,
    gray: new Uint8Array(96 * 54).fill(grayFill),
    edge: new Uint8Array(96 * 54).fill(grayFill > 0 ? 1 : 0),
    edgeCount: grayFill > 0 ? 120 : 0,
    titleText: title
  };
}

test('系列身份：五层 canonical key 与优先级', () => {
  const cases = [
    [{ title: '【线性代数】第2讲 矩阵', bvid: 'BV1xx411c7mD', durationMs: 3600000 }, 'bvid:BV1xx411c7mD', 'bvid'],
    [{ title: '第2讲 矩阵', aid: 123, cid: 456, durationMs: 3600000 }, 'av:123:456', 'aid_cid'],
    [{ title: '第2讲 矩阵', aid: 123, durationMs: 3600000 }, 'av:123', 'aid_cid'],
    [{ title: '第2讲 矩阵', seasonId: 'season-9', durationMs: 3600000 }, 'season:season-9:ep2', 'season_episode'],
    [{ title: '线性代数 第2讲', durationMs: 3600000 }, 'title:线性代数:ep2', 'title_episode'],
    [{ title: '线性代数', durationMs: 3600000 }, 'title:线性代数:dur6', 'title_duration'],
    [{ title: '线性代数 零基础', durationMs: null }, 'title:线性代数零基础', 'title']
  ];
  for (const [input, key, layer] of cases) {
    const identity = resolveIdentity(input);
    assert.equal(identity.canonicalKey, key, `canonicalKey for ${input.title}`);
    assert.equal(identity.layer, layer, `layer for ${input.title}`);
  }
});

test('系列身份：集数解析与标题归一化', () => {
  assert.equal(parseEpisode('线性代数 第12讲 特征值').episode, 12);
  assert.equal(parseEpisode('高等数学 第十二集').episode, 12);
  assert.equal(parseEpisode('操作系统 EP03 进程调度').episode, 3);
  assert.equal(parseEpisode('编译原理 P7').episode, 7);
  assert.equal(parseEpisode('数据结构（4）').episode, 4);
  assert.equal(parseEpisode('线性代数').episode, null);
  assert.equal(normalizeTitle('【线性代数】第2讲 - 哔哩哔哩'), '线性代数');
  assert.equal(normalizeTitle('线性代数 第2讲 矩阵'), '线性代数矩阵');
});

test('系列身份：同名不同集按 5% 时长 / 6 小时间隔拆，稳定媒体 id 不拆', () => {
  const base = { stable: false, layer: 'title', totalDurationMs: 3600000, lastSeenAt: 0 };
  const hour = 60 * 60 * 1000;
  const now = Date.now();

  // 时长差 > 5%
  assert.equal(identityConflicts(base, { stable: false, layer: 'title', durationMs: 3000000, nowMs: now }), true);
  // 时长差 <= 5% 且同次学习
  assert.equal(identityConflicts(base, { stable: false, layer: 'title', durationMs: 3500000, nowMs: now }), false);
  // 间隔 > 6 小时：标题层拆
  assert.equal(
    identityConflicts({ ...base, lastSeenAt: now - 7 * hour }, { stable: false, layer: 'title', durationMs: 3600000, nowMs: now }),
    true
  );
  // 已解析出集数时不按间隔拆（同一集重看不该变两门课）
  assert.equal(
    identityConflicts(
      { ...base, layer: 'title_episode', lastSeenAt: now - 7 * hour },
      { stable: false, layer: 'title_episode', durationMs: 3600000, nowMs: now }
    ),
    false
  );
  // 稳定媒体 id 一律续用
  assert.equal(
    identityConflicts(
      { stable: true, layer: 'bvid', lastSeenAt: now - 30 * hour },
      { stable: true, layer: 'bvid', durationMs: 1000, nowMs: now }
    ),
    false
  );
});

test('pageKey 命名空间：换会话后从 p1 重新开始，文件不互相覆盖', () => {
  const rootDir = tmpDir('cc-pagekey-');
  const store = new SlideStore({ rootDir });
  const tracker = createPageTracker();

  tracker.setNamespace('s1');
  const a1 = tracker.push({ bitmap: bitmapOf(), signals: fakeSignals({ title: '第一节 课程绪论导学' }), timeMs: 1000 });
  const a2 = tracker.push({ bitmap: bitmapOf(), signals: fakeSignals({ title: '第一节 课程绪论导学' }), timeMs: 3000 });
  assert.equal(a2.action, 'new');
  assert.equal(a2.pageKey, 's1:p1');
  const saved1 = store.add({
    courseId: 1,
    bitmap: bitmapOf(),
    phash: 'a'.repeat(64),
    timeMs: 1000,
    pageKey: a2.pageKey,
    titleText: '第一节 课程绪论导学'
  });

  // 新一集：换命名空间后页号归零
  tracker.setNamespace('s2');
  tracker.push({ bitmap: bitmapOf(), signals: fakeSignals({ title: '第二节 矩阵运算入门', grayFill: 90 }), timeMs: 1000 });
  const b2 = tracker.push({ bitmap: bitmapOf(), signals: fakeSignals({ title: '第二节 矩阵运算入门', grayFill: 90 }), timeMs: 3000 });
  assert.equal(b2.action, 'new');
  assert.equal(b2.pageKey, 's2:p1');
  const saved2 = store.add({
    courseId: 1,
    bitmap: bitmapOf(8, 8, [10, 10, 10, 255]),
    phash: 'b'.repeat(64),
    timeMs: 1000,
    pageKey: b2.pageKey,
    titleText: '第二节 矩阵运算入门'
  });

  assert.notEqual(saved1.absolutePath, saved2.absolutePath);
  assert.equal(store.list(1).length, 2);
  assert.ok(store.findByKey(1, 's1:p1'), '第一集首页仍在');
  assert.ok(store.findByKey(1, 's2:p1'), '第二集首页独立存在');
  assert.equal(store.findByKey(1, 's1:p1').phash, 'a'.repeat(64));
  assert.equal(a1.action, 'pending');
});

test('判重口径统一：采集、文件清单、本机服务、组卷共用一套阈值', () => {
  assert.equal(PIPELINE_DEFAULTS.sameThreshold, DEDUPE_DEFAULTS.sameThreshold);
  assert.equal(PIPELINE_DEFAULTS.changeThreshold, DEDUPE_DEFAULTS.changeThreshold);
  assert.equal(DEDUPE_DEFAULTS.sameThreshold, 10);

  const store = new SlideStore({ rootDir: tmpDir('cc-dedupe-') });
  store.add({ courseId: 2, bitmap: bitmapOf(), phash: '0'.repeat(64), timeMs: 1000 });
  // 10 位差命中默认阈值，11 位差不再命中
  assert.ok(store.match(2, `${'1'.repeat(10)}${'0'.repeat(54)}`));
  assert.equal(store.match(2, `${'1'.repeat(11)}${'0'.repeat(53)}`), null);

  // 组卷侧只允许引用同一常量，不允许再写死 10
  const deckSource = fs.readFileSync(new URL('../src/deck.mjs', import.meta.url), 'utf8');
  assert.match(deckSource, /const DUP_THRESHOLD = DEDUPE_DEFAULTS\.sameThreshold;/);
});

test('截图指标与会话归属落库，知识点按时间点连上 slide_id', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const course = store.upsertCourse({
    fingerprint: 'fp-metrics',
    platform: 'bilibili_desktop',
    title: '线性代数 第1讲',
    url: 'bilibili-desktop://window/metrics'
  });
  const sessionId = store.beginSession({ courseId: course.id, mode: 'text_only', slideEnabled: 1 });
  const slide = store.addSlide({
    courseId: course.id,
    sessionId,
    firstMs: 1000,
    lastMs: 5000,
    phash: 'c'.repeat(64),
    imagePath: '/tmp/ep1/p1.png',
    width: 1280,
    height: 800,
    pageKey: `s${sessionId}:p1`,
    quality: {
      laplacian: 88.5,
      uniqueColors: 41,
      dominantRatio: 0.31,
      edgeCount: 1234,
      contentBbox: { width: 0.91, height: 0.83, coverage: 0.62 },
      reason: 'ok'
    }
  });

  assert.equal(slide.sessionId, sessionId);
  assert.equal(slide.quality.laplacian, 88.5);
  assert.equal(slide.quality.uniqueColors, 41);
  assert.deepEqual(slide.quality.contentBbox, { width: 0.91, height: 0.83, coverage: 0.62 });
  const row = db.prepare('SELECT session_id, laplacian, edge_count, quality_reason FROM slide WHERE id = ?').get(slide.id);
  assert.deepEqual({ ...row }, { session_id: sessionId, laplacian: 88.5, edge_count: 1234, quality_reason: 'ok' });

  // 覆盖该时间点 → 命中；离得太远 → 不硬配
  assert.equal(store.slideAt(course.id, 2000)?.id, slide.id);
  assert.equal(store.slideAt(course.id, 600000), null);

  const kp = store.addKnowledgePoint({
    courseId: course.id,
    seq: 1,
    title: '矩阵的定义',
    points: ['矩阵是数表'],
    spans: [[1500, 3000]],
    slideId: store.slideAt(course.id, 1500).id,
    contentHash: 'kp-hash-1'
  });
  assert.equal(kp.slideId, slide.id);
  assert.equal(db.prepare('SELECT slide_id FROM knowledge_point WHERE id = ?').get(kp.id).slide_id, slide.id);
});

test('同名系列第二集不会被第一集吞掉（课程与 slide 都不覆盖）', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const p1 = createP1({ store, dataDir: os.tmpdir(), log: () => {}, emit: () => {} });

  const first = p1.desktopStart({ title: '线性代数', durationMs: 3600000 });
  assert.ok(first.ok);
  p1.slideReport({
    action: 'new',
    pageKey: `s${first.sessionId}:p1`,
    phash: 'a1'.repeat(32),
    imagePath: '/ep1/p1.png',
    width: 1280,
    height: 800,
    timeMs: 1000,
    metrics: { laplacian: 61.2, uniqueColors: 33, dominantRatio: 0.42, edgeCount: 900 }
  });
  p1.desktopStop('test');

  // 模拟 8 小时后再开同名课，且时长只有一半：两侧都超过合并容忍度
  db.prepare('UPDATE course SET last_seen_at = ? WHERE id = ?').run(
    Math.floor(Date.now() / 1000) - 8 * 3600,
    first.courseId
  );
  const second = p1.desktopStart({ title: '线性代数', durationMs: 1800000 });
  assert.ok(second.ok);
  assert.notEqual(second.courseId, first.courseId, '同名不同集必须另建课程');
  assert.equal(second.course.identityConflict, true);
  p1.slideReport({
    action: 'new',
    pageKey: `s${second.sessionId}:p1`,
    phash: 'b2'.repeat(32),
    imagePath: '/ep2/p1.png',
    width: 1280,
    height: 800,
    timeMs: 1000
  });

  const ep1Slides = store.listSlides(first.courseId);
  assert.equal(ep1Slides.length, 1);
  assert.equal(ep1Slides[0].imagePath, '/ep1/p1.png', '第一集首页没有被覆盖');
  assert.equal(ep1Slides[0].pageKey, `s${first.sessionId}:p1`);
  const ep2Slides = store.listSlides(second.courseId);
  assert.equal(ep2Slides.length, 1);
  assert.equal(ep2Slides[0].pageKey, `s${second.sessionId}:p1`);
  assert.equal(ep2Slides[0].sessionId, second.sessionId);

  const identityRows = db.prepare('SELECT canonical_key, course_id FROM course_identity ORDER BY id').all();
  assert.equal(identityRows.length, 2, '两个 canonical key 各记一条身份');
});

test('同一课程内跨会话不按哈希吞页（新一集首页仍落新行）', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const p1 = createP1({ store, dataDir: os.tmpdir(), log: () => {}, emit: () => {} });

  const first = p1.desktopStart({ title: '概率论', durationMs: 3600000 });
  p1.slideReport({ action: 'new', pageKey: `s${first.sessionId}:p1`, phash: '0'.repeat(64), imagePath: '/p1.png', timeMs: 1000 });
  p1.desktopStop('test');

  const again = p1.desktopStart({ title: '概率论', durationMs: 3600000 });
  assert.equal(again.courseId, first.courseId, '同一集（时长一致、间隔很短）续用课程');
  // 与上一会话首页只差 10 位：旧实现会按哈希兜底并进上一页
  p1.slideReport({
    action: 'new',
    pageKey: `s${again.sessionId}:p1`,
    phash: `${'1'.repeat(10)}${'0'.repeat(54)}`,
    imagePath: '/p1-again.png',
    timeMs: 1000
  });

  const slides = store.listSlides(first.courseId);
  assert.equal(slides.length, 2, '跨会话相似页必须落新行');
  assert.deepEqual(
    slides.map((s) => s.pageKey),
    [`s${first.sessionId}:p1`, `s${again.sessionId}:p1`]
  );
});

test('v15 迁移：可回滚、可重跑、行数不变、旧库升级有备份', () => {
  const dir = tmpDir('cc-migrate-');
  const file = path.join(dir, 'cc.db');
  const opened = openDatabase({ file });
  const db = opened.db;
  const store = createStore({ db });
  const course = store.upsertCourse({
    fingerprint: 'fp-legacy-merged',
    platform: 'bilibili_desktop',
    title: '线性代数',
    url: 'bilibili-desktop://window/legacy',
    totalDurationMs: 3600000
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const insSession = db.prepare(
    "INSERT INTO session (course_id, started_at, mode, slide_enabled) VALUES (?, ?, 'text_only', 1)"
  );
  insSession.run(course.id, nowSec - 9 * 3600);
  insSession.run(course.id, nowSec - 1 * 3600);
  const insSlide = db.prepare(`
    INSERT INTO slide (course_id, page_no, first_ms, last_ms, seen_count, phash, image_path, page_key, created_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);
  // 历史合并痕迹：两次会话都把首页记成 p1，但哈希不同
  insSlide.run(course.id, 1, 1000, 5000, 'a'.repeat(64), '/p1-1.png', 'p1', nowSec);
  insSlide.run(course.id, 2, 1000, 5000, 'b'.repeat(64), '/p1-2.png', 'p1', nowSec);

  const beforeCounts = tableRowCounts(db);
  const rolled = rollbackV15(db);
  assert.equal(rolled.rolledBack, true);
  assert.equal(rolled.to, 14);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 14);
  const courseCols = db.prepare('PRAGMA table_info(course)').all().map((row) => row.name);
  const slideCols = db.prepare('PRAGMA table_info(slide)').all().map((row) => row.name);
  for (const name of ['canonical_key', 'course_identity', 'mixed_suspected']) assert.ok(!courseCols.includes(name));
  for (const name of ['session_id', 'laplacian', 'quality_reason']) assert.ok(!slideCols.includes(name));

  const afterRollback = tableRowCounts(db);
  assert.equal(afterRollback.course, beforeCounts.course);
  assert.equal(afterRollback.slide, beforeCounts.slide);
  assert.equal(afterRollback.session, beforeCounts.session);
  assert.equal(afterRollback.course_identity, null, '回滚后身份表被移除');
  db.close();

  // 重新打开 = 旧库升级：备份 + 行数核对 + 不拆历史
  const reopened = openDatabase({ file });
  // 合并后数据地基顺延为 v16（复习推理仍是 v15），升级目标版本以 SCHEMA_VERSION 为准
  assert.equal(reopened.migration.to, SCHEMA_VERSION);
  assert.equal(reopened.migration.from, 14);
  assert.ok(reopened.migration.backupPath && fs.existsSync(reopened.migration.backupPath), '升级前必须留备份');
  assert.ok(reopened.migration.durationMs >= 0);
  assert.equal(reopened.migration.countsBefore.course, beforeCounts.course);
  assert.equal(reopened.migration.countsAfter.course, beforeCounts.course);
  assert.equal(reopened.migration.countsAfter.slide, beforeCounts.slide);
  assert.equal(reopened.migration.countsAfter.session, beforeCounts.session);

  // 幂等：再次执行迁移不应报错也不应改行数
  const secondRun = openDatabase({ file });
  assert.equal(secondRun.migration.applied.length, 0);
  assert.equal(secondRun.migration.durationMs, 0);
  assert.equal(secondRun.migration.countsAfter.slide, beforeCounts.slide);

  const filled = backfillIdentity({ db: secondRun.db });
  assert.equal(filled.scanned, 1);
  assert.equal(filled.filled, 1);
  assert.equal(filled.mixed, 1, '两次会话把同页记成 p1 → 标注疑似合并');
  assert.equal(filled.mixedRatio, 1);

  const legacy = secondRun.db
    .prepare('SELECT canonical_key, course_identity, identity_source, mixed_suspected FROM course WHERE id = ?')
    .get(course.id);
  assert.equal(legacy.canonical_key, 'title:线性代数:dur6');
  assert.equal(legacy.course_identity, 'title_duration');
  assert.equal(legacy.identity_source, 'backfill');
  assert.equal(legacy.mixed_suspected, 1);
  assert.equal(Number(secondRun.db.prepare('SELECT COUNT(*) AS n FROM course').get().n), 1, '历史数据只标注，不拆分');
});

test('疑似合并判定：会话间隔与时间轴回退', () => {
  const now = Math.floor(Date.now() / 1000);
  const mixed = detectMixed({
    sessions: [{ started_at: now - 9 * 3600 }, { started_at: now - 3600 }],
    slides: [{ page_key: 'p1', phash: 'a', first_ms: 1000 }, { page_key: 'p1', phash: 'b', first_ms: 1000 }]
  });
  assert.equal(mixed.mixed, true);
  assert.deepEqual(mixed.reasons.sort(), ['page-key-collision', 'session-gap']);

  const clean = detectMixed({
    sessions: [{ started_at: now - 600 }],
    slides: [{ page_key: 'p1', phash: 'a', first_ms: 1000 }, { page_key: 'p2', phash: 'b', first_ms: 60000 }]
  });
  assert.equal(clean.mixed, false);
});
