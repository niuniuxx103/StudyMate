/**
 * P1 · 场景判定（规则版）样本回归 + 授权决策矩阵
 * 运行：node tools/p1/test-scene.mjs
 * 样本为人工标注；判定口径：candidate=true 视为"会弹授权卡"。
 */
import assert from 'node:assert/strict';
import { judgeScene, decideConsent, fingerprintOf, normalizeUrl, SCENE_DEFAULTS } from '../../services/core/src/scene.mjs';

const COURSE = 'course';
const NOT = 'not';

const fixtures = [
  // —— 课程（20） ——
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '高等数学 第3讲 极限的定义', duration: 3600, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ab411c7mE', title: '【零基础】Python 入门教程（全集）', duration: 7200, zone: '校园学习' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1cd411c7mF', title: '数据结构与算法 第12章 图', duration: 5400, zone: '计算机技术' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ef411c7mG', title: '计算机网络 期末复习串讲', duration: 4800, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1gh411c7mH', title: '考研数学 线性代数 强化班 第8课', duration: 3600, zone: '考研' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ij411c7mI', title: 'C++ 从入门到实战（2024 完整版）', duration: 2400, zone: '技术' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1kl411c7mJ', title: '大学物理 第5章 静电场', duration: 5400, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1mn411c7mK', title: '概率论与数理统计 速成', duration: 3600, zone: '校园学习' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1op411c7mL', title: '【公开课】耶鲁大学 博弈论 第1讲', duration: 5400, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1qr411c7mM', title: '操作系统 45 讲 完整版', duration: 2700, zone: '技术' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1st411c7mN', title: '英语四级 听力技巧 精讲', duration: 1800, zone: '英语' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1uv411c7mO', title: '数据库系统概论 第三章 SQL', duration: 4500, zone: '计算机技术' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1wx411c7mP', title: '机器学习 吴恩达 课程 第2周', duration: 6000, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1yz411c7mQ', title: '离散数学 习题课 第6讲', duration: 3600, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ab411c7mR', title: '专升本 语法 全程班', duration: 3000, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1cd411c7mS', title: '电路分析基础 第4章 戴维南定理', duration: 3600, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ef411c7mT', title: '高中化学 必修一 全套', duration: 2700, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1gh411c7mU', title: '编译原理 第一章 引论', duration: 3000, zone: '计算机技术' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1ij411c7mV', title: '【干货】Blender 建模教程 第3集', duration: 2400, zone: '知识' },
  { expect: COURSE, url: 'https://www.bilibili.com/video/BV1kl411c7mW', title: '雅思写作 7 分 精讲', duration: 1800, zone: '知识' },

  // —— 非课程（21，含 1 条已知误判） ——
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1mn411c7mX', title: '【原神】4.2 版本前瞻', duration: 3600, zone: '游戏' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1op411c7mY', title: '【MAD/AMV】某科学的超电磁炮 混剪', duration: 300, zone: '动画' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1qr411c7mZ', title: '鬼畜全明星 第三弹', duration: 600, zone: '鬼畜' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1st411c7n1', title: '【4K】周杰伦 稻香 官方MV', duration: 240, zone: '音乐' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1uv411c7n2', title: '周末vlog｜逛吃逛吃的一天', duration: 900, zone: '生活' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1wx411c7n3', title: '英雄联盟 上分实况 第3期', duration: 3600, zone: '游戏' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1yz411c7n4', title: '三分钟看完某电影', duration: 180, zone: '影视' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1ab411c7n5', title: '手工耿の无用发明 第12期', duration: 1200, zone: '生活' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1cd411c7n6', title: '舞蹈《极乐净土》翻跳', duration: 300, zone: '舞蹈' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1ef411c7n7', title: '直播中：陪我一起写代码', duration: 7200, zone: '知识' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1gh411c7n8', title: '猫猫合集 第1弹', duration: 600, zone: '动物' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1ij411c7n9', title: '【吐槽】这个产品太离谱了', duration: 900, zone: '科技' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1kl411c7na', title: '我的世界 建筑教学 第5集', duration: 1800, zone: '游戏' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1mn411c7nb', title: '美食探店｜人均 50 吃到扶墙', duration: 1200, zone: '美食' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1op411c7nc', title: '短新闻速览', duration: 60, zone: '资讯' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1qr411c7nd', title: '番剧 某科学的超电磁炮 第12话', duration: 1440, zone: '番剧' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1st411c7ne', title: '5 分钟学会化妆', duration: 300, zone: '时尚' },
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1uv411c7nf', title: '大学宿舍日常 第2期', duration: 600, zone: '生活' },
  // 已知误判：规则版把"考研失败经验分享"当成课程，模型版会纠偏；保留样本以观察误报
  { expect: NOT, url: 'https://www.bilibili.com/video/BV1wx411c7ng', title: '考研失败经验分享', duration: 900, zone: '知识', knownFalsePositive: true },
  { expect: NOT, url: 'https://www.youtube.com/watch?v=abc', title: 'CS50 Lecture 1', duration: 3600, zone: '' },
  { expect: NOT, url: 'https://www.bilibili.com/', title: '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', duration: 0, zone: '' }
];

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

console.log('\n[1/3] 判定样本');
let tp = 0;
let tn = 0;
let fp = 0;
let fn = 0;
const misses = [];
for (const sample of fixtures) {
  const page = {
    url: sample.url,
    title: sample.title,
    duration: sample.duration,
    zone: sample.zone,
    hasVideo: true,
    playing: true
  };
  const out = judgeScene(page);
  const predicted = out.candidate ? COURSE : NOT;
  const hit = predicted === sample.expect;
  if (hit && sample.expect === COURSE) tp++;
  else if (hit) tn++;
  else if (sample.expect === COURSE) fn++;
  else fp++;
  if (!hit) {
    misses.push({ ...sample, confidence: out.confidence, verdict: out.verdict, reason: out.reason, signals: out.signals });
  }
  const tag = hit ? '✓' : sample.knownFalsePositive ? '≈' : '✗';
  console.log(
    `  ${tag} ${predicted === COURSE ? '课程' : '非课'}  ${out.confidence.toFixed(2)}  ${sample.title.slice(0, 28)}`
  );
}

const total = fixtures.length;
const accuracy = (tp + tn) / total;
console.log(`\n  样本 ${total}：命中 ${tp + tn}，准确率 ${(accuracy * 100).toFixed(1)}%`);
console.log(`  课程召回 ${tp}/20，非课程误报 ${fp}/${tn + fp}`);
if (misses.length) {
  console.log('  未命中：');
  for (const m of misses) {
    console.log(`    - [${m.expect}] ${m.title} → ${m.verdict} ${m.confidence} (${m.reason})`);
  }
}

check(`准确率 ≥ 85%（实测 ${(accuracy * 100).toFixed(1)}%）`, () => assert.ok(accuracy >= 0.85));
check('20 条课程样本全部召回', () => assert.equal(tp, 20));
check('非课程误报 ≤ 2', () => assert.ok(fp <= 2, `误报 ${fp}`));
check('直播与短时长被硬门槛拦截', () => {
  const live = judgeScene({ url: 'https://www.bilibili.com/video/BV1xx411c7zz', title: '直播中：陪我写代码', duration: 7200, zone: '知识', hasVideo: true });
  assert.equal(live.candidate, false);
  assert.ok(live.signals.includes('live'));
  const short = judgeScene({ url: 'https://www.bilibili.com/video/BV1xx411c7zy', title: '课程速览', duration: 30, zone: '知识', hasVideo: true });
  assert.equal(short.candidate, false);
});
check('非 B 站站点不判定', () => {
  const out = judgeScene({ url: 'https://www.youtube.com/watch?v=abc', title: 'Lecture 1', duration: 3600, zone: '' });
  assert.equal(out.candidate, false);
  assert.equal(out.courseKey, null);
});

console.log('\n[2/3] 指纹与 URL 归一');
check('同一分 P 的冗余参数归一为同一指纹，不同分 P 分开', () => {
  const p2a = fingerprintOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333.788', title: '高等数学 第3讲' });
  const p2b = fingerprintOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2', title: '高等数学 第3讲' });
  const base = fingerprintOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD/', title: '高等数学 第3讲' });
  assert.equal(p2a, p2b);
  assert.notEqual(p2a, base);
  assert.equal(normalizeUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=3'), 'https://www.bilibili.com/video/BV1xx411c7mD?p=3');
  assert.equal(normalizeUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=1&spm_id_from=333.788'), 'https://www.bilibili.com/video/BV1xx411c7mD');
});
check('标题变化会生成新指纹（课程换讲）', () => {
  const a = fingerprintOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '第1讲' });
  const b = fingerprintOf({ url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '第2讲' });
  assert.notEqual(a, b);
});

console.log('\n[3/3] 授权决策矩阵');
const now = 1_700_000_000_000;
check('默认 ask → unknown', () => {
  assert.equal(decideConsent({ autoPolicy: 'ask' }, now).state, 'unknown');
});
check('会话进行中 → allowed', () => {
  assert.equal(decideConsent({ autoPolicy: 'ask', sessionActive: true }, now).state, 'allowed');
});
check('always / never 策略优先', () => {
  assert.equal(decideConsent({ autoPolicy: 'always' }, now).state, 'allowed');
  assert.equal(decideConsent({ autoPolicy: 'never' }, now).state, 'denied');
});
check('抑制期内 → suppressed', () => {
  const out = decideConsent({ autoPolicy: 'ask', suppressUntil: now + 1000 }, now);
  assert.equal(out.state, 'suppressed');
  assert.equal(out.suppressUntil, now + 1000);
});
check('抑制过期 → 重新询问', () => {
  assert.equal(decideConsent({ autoPolicy: 'ask', suppressUntil: now - 1 }, now).state, 'unknown');
});
check('本次暂不 → denied（会话内）', () => {
  assert.equal(decideConsent({ autoPolicy: 'ask', dismissedAt: now }, now).state, 'denied');
});
check('抑制时长 = 24h', () => assert.equal(SCENE_DEFAULTS.suppressMs, 86400000));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.error('失败项：', failed.map((f) => f.name).join('、'));
  process.exit(1);
}
