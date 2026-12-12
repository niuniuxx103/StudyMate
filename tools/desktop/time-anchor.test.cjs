/**
 * TimeAnchor 倍速模型单测。
 * 运行前打包：
 *   npx esbuild apps/desktop/src/main/desktop-client/time-anchor.ts --bundle --platform=node --format=cjs --outfile=work/tmp/time-anchor.cjs
 *   node tools/desktop/time-anchor.test.cjs
 */
const assert = require('node:assert');
const path = require('node:path');

const modPath = path.join(__dirname, '..', '..', 'work', 'tmp', 'time-anchor.cjs');
const { TimeAnchor, snapRate, RATE } = require(modPath);

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

function calibrate2x(anchor) {
  anchor.setPlaying(true, 0);
  anchor.onProgress(0, 600000, 0);
  anchor.onProgress(20000, 600000, 10000);
  anchor.onProgress(40000, 600000, 20000);
  anchor.onProgress(60000, 600000, 30000);
}

test('1x 墙钟积分不变', () => {
  const a = new TimeAnchor();
  a.setPlaying(true, 0);
  assert.strictEqual(a.current(10000).ms, 10000);
  assert.strictEqual(a.current(10000).rate, 1);
});

test('2x：三次读数后倍速收敛到 2，推进按 2 倍', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  assert.strictEqual(a.getRate(), 2);
  assert.strictEqual(a.current(40000).ms, 80000);
  assert.strictEqual(a.current(40000).confidence, 'high');
});

test('2x：总时长与剩余时间', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  assert.strictEqual(a.getTotalMs(), 600000);
  assert.strictEqual(a.remainingMs(30000), 540000);
});

test('暂停冻结，恢复后继续按倍速推进', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  a.setPlaying(false, 30000);
  const frozen = a.current(45000).ms;
  assert.strictEqual(frozen, 60000);
  a.setPlaying(true, 45000);
  assert.strictEqual(a.current(55000).ms, 80000);
});

test('拖动（时间倒退）只重锚，不污染倍速', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  a.onProgress(5000, 600000, 40000);
  assert.strictEqual(a.getRate(), 2);
  assert.strictEqual(a.current(45000).ms, 15000);
});

test('拖动（大幅前跳）只重锚，不污染倍速', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  a.onProgress(300000, 600000, 40000);
  assert.strictEqual(a.getRate(), 2);
  assert.strictEqual(a.current(41000).ms, 302000);
});

test('字幕命中优先级高于墙钟，且保留当前倍速', () => {
  const a = new TimeAnchor();
  calibrate2x(a);
  a.onMatch({ id: 7, startMs: 90000, endMs: 93000, text: '测试' }, 90000, 35000);
  assert.strictEqual(a.current(35000).ms, 90000);
  assert.strictEqual(a.getRate(), 2);
  assert.strictEqual(a.current(45000).ms, 110000);
  assert.strictEqual(a.current(45000).source, 'ocr-subtitle');
});

test('没有任何读数：保持 1x 并标记低置信度', () => {
  const a = new TimeAnchor();
  a.setPlaying(true, 0);
  const cur = a.current(10000);
  assert.strictEqual(cur.rate, 1);
  assert.strictEqual(cur.confidence, 'low');
  assert.strictEqual(cur.totalMs, null);
  assert.strictEqual(a.remainingMs(10000), null);
});

test('snapRate 吸附标准档位', () => {
  assert.strictEqual(snapRate(1.94), 2);
  assert.strictEqual(snapRate(1.58), 1.5);
  assert.ok(Math.abs(snapRate(1.35) - 1.35) < 1e-9);
  assert.strictEqual(snapRate(9), RATE.max);
});
