/**
 * P2 自测：字幕清洗/切分 → 真实 DeepSeek 知识点抽取 → 引用与用量落库 → 对话 → 降级 → 重试/限流。
 * 运行：node tools/p2/run-all.mjs
 * 使用临时目录数据库，不影响真实数据；密钥只从环境变量或用户注册表读取，不打印。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { openDatabase } from '../../services/core/src/db.mjs';
import { createStore } from '../../services/core/src/store.mjs';
import { createP2 } from '../../services/core/src/p2.mjs';
import { makeLlm } from '../../services/core/src/llm.mjs';
import { normalizeSegments, coverageOf, buildBlocks, blockText } from '../../services/core/src/subtitle.mjs';

let passed = 0;
function ok(name, extra = '') {
  passed += 1;
  console.log(`PASS ${passed}. ${name}${extra ? ` — ${extra}` : ''}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p2-'));
const dbFile = path.join(tmp, 'data', 'cc.db');
const { db } = openDatabase({ file: dbFile });
const store = createStore({ db });
const events = [];
const llm = makeLlm({ log: () => {}, minGapMs: 1100 });
const p2 = createP2({
  store,
  llm,
  log: (scope, msg, meta) => {
    if (process.env.CC_VERBOSE) console.log(`[${scope}] ${msg}`, meta || '');
  },
  emit: (method, params) => events.push({ method, params, at: Date.now() })
});

// ---------- 1. 字幕清洗 ----------
const rawCues = [
  { startMs: 0, endMs: 800, text: '嗯' },
  { startMs: 1000, endMs: 4000, text: '这一节我们讲梯度下降' },
  { startMs: 4100, endMs: 7000, text: '它是训练神经网络最基础的方法' },
  { startMs: 7100, endMs: 9000, text: '核心思想是沿着梯度的反方向' },
  { startMs: 16000, endMs: 19000, text: '更新参数，让损失函数下降' },
  { startMs: 19000, endMs: 22000, text: '' },
  { startMs: 16500, endMs: 19500, text: '更新参数，让损失函数下降' }
];
const normalized = normalizeSegments(rawCues);
assert.equal(normalized.length, 2, `清洗后应有 2 条（前三条合并、重复项去重），实际 ${normalized.length}`);
assert.ok(normalized[0].text.startsWith('这一节我们讲梯度下降'));
assert.ok(normalized[0].text.includes('最基础的方法') && normalized[0].text.includes('反方向'), '短间隔应合并');
assert.equal(normalized[1].text, '更新参数，让损失函数下降');
ok('字幕清洗：去语气词、短间隔合并、去重');

const cov = coverageOf(normalized, 22000);
assert.ok(cov.ratio > 0.4 && cov.ratio <= 1, `覆盖率异常 ${cov.ratio}`);
ok('覆盖统计', `覆盖率 ${(cov.ratio * 100).toFixed(1)}%`);

// ---------- 2. 切分 ----------
const longCues = [];
const sentences = [
  '这一节我们讲线性回归的损失函数',
  '损失函数衡量预测值和真实值的差距',
  '均方误差是最常用的形式',
  '接下来推导梯度下降的更新公式',
  '学习率太大会震荡太小会收敛很慢',
  '我们用一个二次函数举例说明',
  '初始化参数为零向量开始迭代',
  '每一轮计算梯度并更新参数',
  '迭代一百轮之后损失基本收敛',
  '最后看一下学习率对收敛的影响',
  '把学习率调大可以看到明显的震荡',
  '把学习率调小则收敛过程变慢',
  '实践中一般从零点零一开始调',
  '也可以使用自适应学习率的方法',
  '比如 Adam 和 RMSProp',
  '它们会根据历史梯度调整步长'
];
for (let i = 0; i < 40; i++) {
  longCues.push({
    startMs: i * 12000,
    endMs: i * 12000 + 9000,
    text: sentences[i % sentences.length]
  });
}
const blocks = buildBlocks(longCues, { slideTurns: [180000] });
assert.ok(blocks.length >= 3, `应切出至少 3 段，实际 ${blocks.length}`);
assert.ok(blocks.every((b) => b.endMs - b.startMs <= 185000));
assert.ok(blockText(blocks[0]).length > 0);
ok('长字幕切分', `${blocks.length} 段，最长 ${Math.max(...blocks.map((b) => b.endMs - b.startMs))} ms`);

// ---------- 3. 课程 + 字幕入库 ----------
const course = store.upsertCourse({
  fingerprint: 'p2-test-gradient-descent',
  title: 'Python+机器学习+深度学习 第 6 P（真实课程元数据）',
  platform: 'bilibili',
  url: 'https://www.bilibili.com/video/BV17W42197Nm/?p=6',
  totalDurationMs: 480000
});
const sessionId = store.beginSession({ courseId: course.id, tabId: 1 });
const lecture = [
  '这节课我们来学习梯度下降算法',
  '它是深度学习中最重要的优化方法之一',
  '首先回顾一下什么是损失函数',
  '损失函数用来衡量模型预测和真实标签的差距',
  '在回归问题里我们常用均方误差',
  '均方误差就是把每个样本的误差平方后求平均',
  '训练的目标就是找到一组参数让损失最小',
  '梯度告诉我们损失函数在当前位置变化最快的方向',
  '所以要沿着梯度的反方向更新参数',
  '这就是梯度下降的基本思想',
  '参数更新公式是参数减去学习率乘以梯度',
  '学习率决定了每一步走多远',
  '学习率太大会导致损失震荡甚至发散',
  '学习率太小会让收敛变得非常慢',
  '实践中一般从零点零一开始尝试',
  '也可以使用学习率衰减的策略',
  '接下来我们用一个小例子演示',
  '假设损失函数是一个二次函数',
  '我们随机初始化参数',
  '然后计算当前点的梯度',
  '根据梯度更新参数',
  '重复这个过程直到损失不再下降',
  '可以看到损失曲线逐渐变平',
  '说明参数已经接近最优解',
  '除了批量梯度下降还有随机梯度下降',
  '随机梯度下降每次只用一个样本计算梯度',
  '它的更新更频繁但梯度噪声更大',
  '小批量梯度下降是两者的折中',
  '也是实际训练中最常用的方式',
  '最后总结一下今天的要点',
  '第一理解损失函数和梯度的含义',
  '第二掌握参数更新的公式',
  '第三知道学习率对训练的影响',
  '第四了解三种梯度下降的变体',
  '下节课我们会讲反向传播算法',
  '它是计算神经网络梯度的核心方法',
  '今天的作业是用 numpy 实现梯度下降',
  '在一维二次函数上验证收敛过程',
  '并对比不同学习率的效果',
  '有问题可以在评论区留言'
];
const cues = lecture.map((text, i) => ({
  startMs: i * 12000,
  endMs: i * 12000 + 10000,
  text,
  source: 'official_sub',
  lang: 'zh-CN',
  confidence: null
}));
const ingest = p2.ingestSubtitles({ courseId: course.id, sessionId, segments: cues, lang: 'zh-CN', source: 'official_sub' });
assert.ok(ingest.added > 0, `字幕应入库，实际 ${ingest.added}`);
const stats = store.transcriptStats(course.id);
assert.equal(stats.segments, ingest.added);
ok('字幕入库', `${stats.segments} 段 / ${stats.chars} 字 / 语言 ${stats.langs.map((l) => l.lang).join(',')}`);

// ---------- 4. 真实 DeepSeek 抽取 ----------
const key = llm.keyInfo();
if (!key.ready) {
  console.error('FAIL：未读到 DEEPSEEK_API_KEY（环境变量与用户注册表都没有），无法验证真实调用');
  process.exitCode = 1;
} else {
  ok('密钥读取', `来源 ${key.origin}，模型 ${key.model}`);
  const started = Date.now();
  await p2.runNow(course.id);
  const kps = store.listKnowledgePoints(course.id);
  const spans = store.recentKnowledgePoints(course.id, 50);
  assert.ok(kps.length >= 1, `至少应生成 1 个知识点，实际 ${kps.length}`);
  assert.ok(kps.every((kp) => kp.title && kp.startMs < kp.endMs));
  const citations = db.prepare('SELECT COUNT(*) AS n FROM kp_citation').get().n;
  assert.ok(Number(citations) >= kps.length, '每个知识点至少 1 条原始句引用');
  const usage = store.usageSummary({ fromMs: Date.now() - 3600000, toMs: Date.now() + 60000 });
  assert.ok(usage.totals.requests >= 1);
  assert.ok(usage.totals.promptTokens > 0 && usage.totals.completionTokens > 0);
  assert.ok(usage.totals.costCny >= 0);
  const sample = (kps[0] || {});
  ok(
    '知识点抽取（真实 DeepSeek）',
    `${kps.length} 个知识点，${citations} 条引用，${usage.totals.requests} 次调用，${(
      (Date.now() - started) / 1000
    ).toFixed(1)}s，¥${usage.totals.costCny.toFixed(4)}`
  );
  console.log(`     样例：#${sample.seq} ${sample.title} → ${(sample.points || []).slice(0, 2).join(' / ')}`);
  const spanRows = db.prepare('SELECT COUNT(*) AS n FROM kp_span').get().n;
  assert.ok(Number(spanRows) >= kps.length);
  ok('知识点跨度与引用落库', `${spanRows} 条 kp_span`);
  assert.ok(events.some((e) => e.method === 'evt.kp.created'), '应推送 evt.kp.created');
  ok('知识点事件推送（悬浮窗）', `${events.filter((e) => e.method === 'evt.kp.created').length} 次`);

  // ---------- 5. 对话 ----------
  const preEvents = events.length;
  const chat = await p2.chatSend({ courseId: course.id, message: '这节课讲了什么？学习率太大会怎样？', anchorMs: 120000 });
  assert.ok(chat.ok, `对话应开始：${JSON.stringify(chat.error || {})}`);
  const deadline = Date.now() + 120000;
  let assistant = null;
  while (Date.now() < deadline) {
    const hit = events
      .slice(preEvents)
      .find((e) => e.method === 'evt.chat.message' && e.params?.message?.role === 'assistant');
    if (hit) {
      assistant = hit.params.message;
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.ok(assistant && assistant.content.length > 10, '应返回助手回答并落库');
  const deltas = events.slice(preEvents).filter((e) => e.method === 'evt.chat.delta');
  assert.ok(deltas.some((d) => d.params.delta), '应有流式增量');
  assert.ok(deltas.some((d) => d.params.done), '应有结束事件');
  const history = p2.chatHistory({ courseId: course.id });
  assert.ok(history.messages.length >= 2);
  const usage2 = store.usageSummary({ fromMs: Date.now() - 3600000, toMs: Date.now() + 60000 });
  assert.ok(usage2.totals.requests >= usage.totals.requests + 1);
  ok(
    '对话（流式 + 落库 + 用量）',
    `${deltas.length} 个增量，回答 ${assistant.content.length} 字，累计 ${usage2.totals.requests} 次调用`
  );
  console.log(`     回答片段：${assistant.content.slice(0, 80).replace(/\n/g, ' ')}`);

  // ---------- 6. 降级 ----------
  const course2 = store.upsertCourse({
    fingerprint: 'p2-test-no-sub',
    title: '编码器-解码器 与 seq2seq（真实课程元数据）',
    platform: 'bilibili',
    url: 'https://www.bilibili.com/video/BV1Gk3G6pESk/',
    totalDurationMs: 2628000
  });
  p2.ingestSubtitles({ courseId: course2.id, sessionId: null, segments: [], lang: null, source: 'official_sub', note: 'no-subtitle' });
  const degraded = p2.status(course2.id);
  assert.equal(degraded.degraded?.kind, 'no_subtitle');
  assert.ok(degraded.degraded.message.includes('没有字幕'));
  const blocked = await p2.chatSend({ courseId: course2.id, message: '讲什么' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'NO_SUBTITLE');
  ok('无字幕降级：状态与对话均明确失败，不静默');
}

// ---------- 7. 重试与限流（桩 fetch，不消耗额度） ----------
{
  const stub = makeLlm({ log: () => {}, minGapMs: 250 });
  const original = globalThis.fetch;
  const starts = [];
  let attempt = 0;
  globalThis.fetch = async () => {
    starts.push(Date.now());
    attempt += 1;
    if (attempt <= 2) {
      return new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"title":"桩","points":["a"]}' } }], usage: { prompt_tokens: 8, completion_tokens: 4 } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };
  try {
    const out = await stub.jsonChat({ messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(out.attempts, 3, `应重试到第 3 次，实际 ${out.attempts}`);
    assert.ok(out.content.includes('桩'));
    ok('5xx 重试', `3 次尝试，总耗时 ${out.ms} ms`);
    const out2 = await stub.jsonChat({ messages: [{ role: 'user', content: 'hello2' }] });
    const gap = starts[starts.length - 1] - starts[starts.length - 2];
    assert.ok(gap >= 200, `相邻请求间隔应 ≥ 200ms，实际 ${gap}ms`);
    ok('限流间隔', `实测间隔 ${gap} ms（配置 250 ms）`);
    assert.ok(out2.costCny >= 0);
  } finally {
    globalThis.fetch = original;
  }
}

db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nP2 自测完成：${passed} 项通过，临时库已清理（${tmp}）。`);
