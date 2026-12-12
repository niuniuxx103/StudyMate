/**
 * 播放器时间读数解析单测。
 * 运行前打包：
 *   npx esbuild apps/desktop/src/main/desktop-client/player-time-parse.ts --bundle --platform=node --format=cjs --outfile=work/tmp/player-time-parse.cjs
 *   node tools/desktop/progress-ocr.test.cjs
 */
const assert = require('node:assert');
const path = require('node:path');

const modPath = path.join(__dirname, '..', '..', 'work', 'tmp', 'player-time-parse.cjs');
const { parsePlayerTime } = require(modPath);

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

test('标准 mm:ss / mm:ss', () => {
  assert.deepStrictEqual(parsePlayerTime('00:12 / 10:30'), { elapsedMs: 12000, totalMs: 630000 });
});

test('小时级 h:mm:ss / h:mm:ss', () => {
  assert.deepStrictEqual(parsePlayerTime('1:02:03 / 1:30:00'), { elapsedMs: 3723000, totalMs: 5400000 });
});

test('带中文前缀', () => {
  assert.deepStrictEqual(parsePlayerTime('已播放 00:12 / 10:30'), { elapsedMs: 12000, totalMs: 630000 });
});

test('全角字符', () => {
  assert.deepStrictEqual(parsePlayerTime('００：１２ ／ １０：３０'), { elapsedMs: 12000, totalMs: 630000 });
});

test('OCR 字母混淆 O/l', () => {
  assert.deepStrictEqual(parsePlayerTime('OO:l2 / lO:3O'), { elapsedMs: 12000, totalMs: 630000 });
});

test('斜杠丢失时按两个连续时间解析', () => {
  assert.deepStrictEqual(parsePlayerTime('00:12 10:30'), { elapsedMs: 12000, totalMs: 630000 });
});

test('OCR 在冒号/斜杠两侧插空格', () => {
  assert.deepStrictEqual(parsePlayerTime('00 ： 12 / 10 ： 30'), { elapsedMs: 12000, totalMs: 630000 });
});

test('OCR 把数字拆开（1 0 / 1 2）', () => {
  assert.deepStrictEqual(parsePlayerTime('00 ： 12 / 1 0 ： 30'), { elapsedMs: 12000, totalMs: 630000 });
  assert.deepStrictEqual(parsePlayerTime('00 ： 1 2 / 10 ： 30'), { elapsedMs: 12000, totalMs: 630000 });
});

test('非法文本返回 null', () => {
  assert.strictEqual(parsePlayerTime(''), null);
  assert.strictEqual(parsePlayerTime('没有时间信息'), null);
  assert.strictEqual(parsePlayerTime('00:90 / 10:30'), null);
});

test('总时长小于已播放返回 null', () => {
  assert.strictEqual(parsePlayerTime('10:00 / 05:00'), null);
});

test('总时长过短返回 null', () => {
  assert.strictEqual(parsePlayerTime('00:01 / 00:03'), null);
});
