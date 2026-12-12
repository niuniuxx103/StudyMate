/**
 * asr-audio 纯函数单测。
 * 运行前先打包：
 *   npx esbuild apps/desktop/src/main/desktop-client/asr-audio.ts --bundle --platform=node --format=cjs --outfile=work/tmp/asr-audio.cjs
 *   node tools/asr/asr-audio.test.cjs
 */
const assert = require('node:assert');
const path = require('node:path');

const modPath = path.join(__dirname, '..', '..', 'work', 'tmp', 'asr-audio.cjs');
const {
  toInt16,
  rmsOf,
  peakOf,
  buildWav,
  planSegments,
  parseSherpaOutput,
  findSilenceGaps,
  snapSegmentsToSilence
} = require(modPath);

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

test('toInt16 饱和截断', () => {
  const out = toInt16(new Float32Array([0, 1.5, -1.5, 0.5]));
  assert.strictEqual(out[0], 0);
  assert.strictEqual(out[1], 32767);
  assert.strictEqual(out[2], -32768);
  assert.ok(Math.abs(out[3] - 16384) <= 1);
});

test('rmsOf / peakOf', () => {
  assert.strictEqual(rmsOf(new Int16Array(100)), 0);
  const full = new Int16Array(100).fill(-32768);
  assert.ok(Math.abs(rmsOf(full) - 1) < 1e-6);
  assert.ok(Math.abs(peakOf(full) - 1) < 1e-6);
});

test('buildWav 头与长度', () => {
  const pcm = new Int16Array(160000);
  const wav = buildWav(pcm);
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE');
  assert.strictEqual(wav.toString('ascii', 12, 16), 'fmt ');
  assert.strictEqual(wav.readUInt16LE(20), 1);
  assert.strictEqual(wav.readUInt16LE(22), 1);
  assert.strictEqual(wav.readUInt32LE(24), 16000);
  assert.strictEqual(wav.readUInt16LE(34), 16);
  assert.strictEqual(wav.toString('ascii', 36, 40), 'data');
  assert.strictEqual(wav.readUInt32LE(40), pcm.length * 2);
  assert.strictEqual(wav.length, 44 + pcm.length * 2);
});

test('planSegments 三句连续且总时长不变', () => {
  const segs = planSegments('第一句。第二句！第三句？', 0, 9000);
  assert.strictEqual(segs.length, 3);
  assert.strictEqual(segs[0].startMs, 0);
  assert.strictEqual(segs[2].endMs, 9000);
  for (let i = 1; i < segs.length; i++) assert.strictEqual(segs[i].startMs, segs[i - 1].endMs);
  for (const s of segs) {
    assert.strictEqual(s.source, 'asr');
    assert.strictEqual(s.confidence, null);
    assert.ok(s.endMs > s.startMs);
  }
});

test('planSegments 长句按逗号/长度切分', () => {
  const long = '这是一个很长的句子，'.repeat(8) + '结束。';
  const segs = planSegments(long, 1000, 11000);
  assert.ok(segs.length > 3);
  assert.strictEqual(segs[0].startMs, 1000);
  assert.strictEqual(segs[segs.length - 1].endMs, 11000);
});

test('planSegments 空文本', () => {
  assert.deepStrictEqual(planSegments('   ', 0, 1000), []);
});

test('findSilenceGaps 识别句间静音', () => {
  const rate = 16000;
  const pcm = new Int16Array(rate * 2.5);
  // 0-1s 有声，1-1.5s 静音，1.5-2.5s 有声
  for (let i = 0; i < rate; i += 1) pcm[i] = 8000;
  for (let i = rate * 1.5; i < pcm.length; i += 1) pcm[i] = 8000;
  const gaps = findSilenceGaps(pcm, 0, 2500, rate);
  assert.strictEqual(gaps.length, 1);
  assert.ok(gaps[0].startMs >= 950 && gaps[0].startMs <= 1050);
  assert.ok(gaps[0].endMs >= 1450 && gaps[0].endMs <= 1550);
});

test('snapSegmentsToSilence 吸附边界且不改总时长', () => {
  const segs = [
    { startMs: 0, endMs: 1800, text: '第一句', source: 'asr', confidence: null },
    { startMs: 1800, endMs: 4000, text: '第二句', source: 'asr', confidence: null }
  ];
  const out = snapSegmentsToSilence(segs, [{ startMs: 2200, endMs: 2600 }]);
  assert.strictEqual(out.adjusted, 1);
  assert.strictEqual(out.segments[0].endMs, 2400);
  assert.strictEqual(out.segments[1].startMs, 2400);
  assert.strictEqual(out.segments[1].endMs, 4000);
  assert.strictEqual(out.segments[0].text, '第一句');
});

test('snapSegmentsToSilence 无静音时保持原样', () => {
  const segs = [
    { startMs: 0, endMs: 2000, text: 'a', source: 'asr', confidence: null },
    { startMs: 2000, endMs: 4000, text: 'b', source: 'asr', confidence: null }
  ];
  const out = snapSegmentsToSilence(segs, []);
  assert.strictEqual(out.adjusted, 0);
  assert.deepStrictEqual(out.segments, segs);
});

test('parseSherpaOutput 读取 SenseVoice JSON', () => {
  const stdout =
    '{"lang": "<|zh|>", "emotion": "<|NEUTRAL|>", "event": "<|Speech|>", "text": "开饭时间早上九点至下午五点", "tokens":["开"]}\r\n';
  const stderr = 'num threads: 2\ndecoding method: greedy_search\nElapsed seconds: 0.2 s\nReal time factor (RTF): 0.03\n';
  assert.strictEqual(parseSherpaOutput(stdout, stderr), '开饭时间早上九点至下午五点');
});

test('parseSherpaOutput 过滤配置噪声并提取文本', () => {
  const stdout = [
    'sherpa-onnx-offline --tokens=... --sense-voice-model=...',
    '--num-threads=2',
    '/tmp/0.wav: 今天讲编码器解码器。',
    '0.000 -- 3.200 : 先看注意力机制'
  ].join('\n');
  const stderr = '\u001b[32mINFO\u001b[0m onnxruntime session created\n/tmp/1.wav: 再看残差连接。';
  const text = parseSherpaOutput(stdout, stderr);
  assert.strictEqual(text, '今天讲编码器解码器。先看注意力机制再看残差连接。');
});

console.log('all asr-audio tests passed');
