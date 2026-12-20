/**
 * P1 · SQLite 迁移、幂等、表约束与续传状态机自测
 * 运行：node tools/p1/test-db.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, SCHEMA_VERSION } from '../../services/core/src/db.mjs';
import { createStore } from '../../services/core/src/store.mjs';
import { advanceCoverage, gaps, mergeIntervals, totalCovered } from '../../services/core/src/coverage.mjs';
import { hammingDistance } from '../../packages/capture/src/hash.js';

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p1-db-'));
const file = path.join(dir, 'cc.db');
let store;
let db;

console.log(`\n[1/4] 迁移与幂等  (${file})`);
const first = openDatabase({ file });
db = first.db;
// 版本号只认 db.mjs 的 SCHEMA_VERSION，迁移顺延后这里自动跟随，不再写死数字
check(`首次迁移到版本 ${SCHEMA_VERSION}`, () => assert.equal(first.migration.to, SCHEMA_VERSION));
check(`user_version = ${SCHEMA_VERSION}`, () =>
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
);
check('WAL 已启用', () => assert.equal(String(db.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal'));

db.close();
const second = openDatabase({ file });
db = second.db;
check('二次打开不重复迁移', () => assert.deepEqual(second.migration.applied, []));
check('表齐全（设计文档 12.4）', () => {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of [
    'course',
    'session',
    'transcript_segment',
    'slide',
    'knowledge_point',
    'kp_span',
    'kp_citation',
    'ingest_block',
    'dedupe_entry',
    'job',
    'job_item',
    'artifact',
    'chat_thread',
    'chat_message',
    'usage_event',
    'scene_cache',
    'setting'
  ]) {
    assert.ok(names.includes(t), `缺少表 ${t}`);
  }
});

console.log('\n[2/4] 课程 / 会话 / 课件页');
store = createStore({ db });
let course;
check('课程写入并复用指纹', () => {
  const a = store.upsertCourse({
    fingerprint: 'fp-demo',
    title: '高等数学 第3讲 极限',
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    zone: '知识',
    totalDurationMs: 3600000,
    sceneConfidence: 0.86,
    sceneReason: '命中课程特征「第3讲」'
  });
  const b = store.upsertCourse({ fingerprint: 'fp-demo', title: '高等数学 第3讲 极限（修订）' });
  assert.equal(a.id, b.id);
  assert.equal(b.title, '高等数学 第3讲 极限（修订）');
  course = b;
});
check('课程数与计数一致', () => assert.equal(store.counts().courses, 1));
check('授权抑制写库', () => {
  const until = Date.now() + 3600000;
  const c = store.setCoursePolicy(course.id, { autoPolicy: 'ask', suppressUntil: until });
  assert.ok(c.suppressUntil >= until - 1000);
  course = c;
});
let sessionId;
check('开会话会替换未结束的旧会话', () => {
  sessionId = store.beginSession({ courseId: course.id, tabId: 7, mode: 'text_only', slideEnabled: 1 });
  const secondSession = store.beginSession({ courseId: course.id, tabId: 7, mode: 'text_only', slideEnabled: 1 });
  const sessions = db.prepare('SELECT * FROM session WHERE course_id = ? ORDER BY id').all(course.id);
  assert.equal(sessions.length, 2);
  assert.equal(Number(sessions[0].id), sessionId);
  assert.equal(sessions[0].end_reason, 'replaced');
  assert.ok(sessions[0].ended_at);
  assert.equal(Number(sessions[1].id), secondSession);
  sessionId = secondSession;
});
check('课件页序号自增且同页可命中', () => {
  const s1 = store.addSlide({
    courseId: course.id,
    firstMs: 12000,
    lastMs: 12000,
    phash: '0123456789abcdef',
    imagePath: 'slides/001.png',
    width: 1280,
    height: 720
  });
  assert.equal(s1.pageNo, 1);
  const dup = store.findSimilarSlideRaw(course.id, '0123456789abcdee', 6, hammingDistance);
  assert.ok(dup, '应命中相邻哈希');
  assert.equal(dup.pageNo, 1);
  store.touchSlide(dup.id, 18000);
  assert.equal(store.listSlides(course.id)[0].lastMs, 18000);
  const s2 = store.addSlide({
    courseId: course.id,
    firstMs: 40000,
    lastMs: 40000,
    phash: 'ffffffffffffffff',
    imagePath: 'slides/002.png',
    width: 1280,
    height: 720
  });
  assert.equal(s2.pageNo, 2);
});
check('不同画面不会误判同页', () => {
  const dup = store.findSimilarSlideRaw(course.id, '0f0f0f0f0f0f0f0f', 6, hammingDistance);
  assert.equal(dup, null);
});

console.log('\n[3/4] 知识点 / kp_span / 任务状态机');
let kp1;
check('知识点支持多段与 related_kp_id', () => {
  kp1 = store.addKnowledgePoint({
    courseId: course.id,
    seq: 1,
    title: '极限的 ε-δ 定义',
    points: ['任意 ε>0', '存在 δ>0'],
    spans: [
      [12000, 48000],
      [600000, 640000]
    ],
    contentHash: 'kp-hash-1',
    slideId: 1
  });
  assert.equal(kp1.spans.length, 2);
  assert.equal(kp1.spans[1].source, 'revisit');
  const kp2 = store.addKnowledgePoint({
    courseId: course.id,
    seq: 2,
    title: '补充：夹逼定理',
    points: ['两端收敛'],
    spans: [[640000, 700000]],
    relatedKpId: kp1.id,
    origin: 'manual',
    contentHash: 'kp-hash-2'
  });
  assert.equal(kp2.relatedKpId, kp1.id);
  assert.equal(store.listKnowledgePoints(course.id).length, 2);
});
check('同一课程同一内容哈希不可重复', () => {
  assert.throws(() =>
    store.addKnowledgePoint({
      courseId: course.id,
      seq: 3,
      title: '重复',
      spans: [[1, 2]],
      contentHash: 'kp-hash-1'
    })
  );
});
let job;
check('同类型活动任务唯一', () => {
  const a = store.ensureJob(course.id, 'ingest');
  const b = store.ensureJob(course.id, 'ingest');
  assert.equal(a.id, b.id);
  job = a;
}); 
check('任务项状态机与崩溃恢复', () => {
  store.upsertJobItem(job.id, 'audio:000-030', 'doing');
  store.upsertJobItem(job.id, 'audio:030-060', 'done');
  store.upsertJobItem(job.id, 'audio:060-090', 'failed', 'network');
  assert.deepEqual(store.itemCounts(job.id), { doing: 1, done: 1, failed: 1 });
  assert.equal(store.pendingJobItems(job.id).length, 1, 'doing 不进入待处理列表');
  const paused = store.setJobState(job.id, 'running', { progress: 0.3 });
  assert.equal(paused.state, 'running');
  const recovered = store.recoverInterrupted();
  assert.equal(recovered.jobs, 1);
  assert.equal(recovered.items, 1);
  assert.equal(store.ensureJob(course.id, 'ingest').id, job.id, '暂停后仍复用同一任务');
  assert.equal(store.pendingJobItems(job.id).length, 2, '崩溃后 doing 回到待处理');
  const items = store.jobItems(job.id);
  const doing = items.find((i) => i.itemKey === 'audio:000-030');
  assert.equal(doing.state, 'new');
  assert.equal(doing.attempts, 1);
});
check('覆盖区间写入 checkpoint 后可恢复', () => {
  store.updateCheckpoint(job.id, { coverage: [[0, 60000], [120000, 180000]] });
  const summary = store.courseSummary(course.id);
  assert.equal(summary.coverageMs, 120000);
  assert.equal(summary.slides, 2);
  assert.equal(summary.knowledgePoints, 2);
  assert.ok(summary.session);
});

console.log('\n[4/4] 覆盖区间算法');
check('合并重叠与相接', () => {
  assert.deepEqual(
    mergeIntervals([[0, 1000], [1000, 2000], [4000, 5000], [3000, 4500]]),
    [[0, 2000], [3000, 5000]]
  );
});
check('播放推进计入覆盖', () => {
  let cov = [];
  cov = advanceCoverage(cov, 1000, 3000).intervals;
  cov = advanceCoverage(cov, 3000, 5000).intervals;
  assert.equal(totalCovered(cov), 4000);
});
check('跳变（seek）不计入覆盖', () => {
  const r = advanceCoverage([[0, 2000]], 2000, 600000);
  assert.equal(r.seek, true);
  assert.equal(totalCovered(r.intervals), 2000);
});
check('空隙计算', () => {
  assert.deepEqual(gaps([[0, 60000], [120000, 180000]], 200000), [[60000, 120000], [180000, 200000]]);
});

db.close();
fs.rmSync(dir, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.error('失败项：', failed.map((f) => f.name).join('、'));
  process.exit(1);
}
