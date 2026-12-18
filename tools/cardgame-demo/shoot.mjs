/**
 * 评审页素材：启动演示页 → 走完整操作 → 逐帧截图 + 性能采样。
 * 运行：node tools/cardgame-demo/shoot.mjs
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dir = path.join(root, 'docs/review-cardgame/demo');
const shots = path.join(root, 'docs/review-cardgame/shots');
const PORT = 5199;
const CHROME = ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(Boolean);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png'
};

const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(dir, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(dir)) throw new Error('bad path');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-device-scale-factor=1', '--hide-scrollbars']
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 880, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

await page.evaluateOnNewDocument(() => {
  window.__rafActive = 0;
  window.__rafPeak = 0;
  const original = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => {
    window.__rafActive += 1;
    window.__rafPeak = Math.max(window.__rafPeak, window.__rafActive);
    return original((time) => {
      window.__rafActive -= 1;
      callback(time);
    });
  };
  // Canvas 绘制计数：卡面本身没有 canvas，只有 CardFx 粒子会在合成时画。
  window.__draw = { fill: 0, stroke: 0 };
  const proto = CanvasRenderingContext2D.prototype;
  const fill = proto.fill;
  const stroke = proto.stroke;
  proto.fill = function patchedFill(...args) {
    window.__draw.fill += 1;
    return fill.apply(this, args);
  };
  proto.stroke = function patchedStroke(...args) {
    window.__draw.stroke += 1;
    return stroke.apply(this, args);
  };
});

const goto = async (early = false, slow = 1) => {
  const suffix = slow > 1 ? `?slow=${slow}` : '';
  await page.goto(`http://127.0.0.1:${PORT}/${suffix}`, {
    waitUntil: early ? 'domcontentloaded' : 'networkidle0'
  });
  await page.waitForSelector('.cg-card');
};

const phase = () => page.evaluate(() => document.querySelector('.cg-stage')?.getAttribute('data-phase'));
const idle = async (timeout = 16000) => {
  await page.waitForFunction(() => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'idle', {
    timeout
  });
};
const focusCard = async (key, settle = 420) => {
  const found = await page.evaluate((value) => {
    const element = document.querySelector(`.cg-card[data-card-key="${value}"]`);
    if (!element) return false;
    element.focus({ preventScroll: true });
    return true;
  }, key);
  if (!found) throw new Error(`找不到卡牌 ${key}`);
  await sleep(settle);
};
const playCard = async (key, settle = 400) => {
  await focusCard(key);
  await page.keyboard.press('Enter');
  await sleep(settle);
};
const shot = async (name) => {
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  console.log('截图', name, 'phase=', await phase());
};
/** 卡面细节裁切，避免总是用全景看不清金线 / 墨迹 / 碎屑。 */
const shotDetail = async (name, selector = '.cg-card.is-result', pad = 90) => {
  const box = await page.evaluate((sel) => {
    const elements = [...document.querySelectorAll(sel)];
    if (!elements.length) return null;
    const rects = elements.map((element) => element.getBoundingClientRect());
    const left = Math.min(...rects.map((rect) => rect.left));
    const top = Math.min(...rects.map((rect) => rect.top));
    const right = Math.max(...rects.map((rect) => rect.right));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    return { x: left, y: top, width: right - left, height: bottom - top };
  }, selector);
  if (!box) return;
  const view = page.viewport();
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad * 0.7);
  const width = Math.min((view?.width || 1440) - x, box.width + pad * 2);
  const height = Math.min((view?.height || 880) - y, box.height + pad * 1.5);
  await page.screenshot({ path: path.join(shots, `${name}.png`), clip: { x, y, width, height } });
  console.log('细节', name);
};
/** 定格当前 CSS 过渡 / WAAPI，避免截图编码期间动画跑完。 */
const freeze = () =>
  page.evaluate(() => {
    window.__cgPause = true;
    document.getAnimations().forEach((animation) => animation.pause());
  });
const thaw = () =>
  page.evaluate(() => {
    window.__cgResume?.();
    document.getAnimations().forEach((animation) => animation.play());
  });

import { mkdirSync } from 'node:fs';
mkdirSync(shots, { recursive: true });

// 截图链路用 3 倍慢放定格（只放慢定时器/WAAPI，不改组件）
const SLOW = 3;

// 1. 发牌
await goto(true, SLOW);
// 只放慢卡牌位移，截图能看清「从扇形移到卡槽」的中间状态
await page.addStyleTag({
  content: `.cg-card-pos{transition-duration:${340 * SLOW}ms !important}.cg-slot{transition-duration:${220 * SLOW}ms !important}`
});
await sleep(620);
await freeze();
await shot('01-dealing');
await thaw();
await idle(30000);
await shot('02-fan');
const beforeFocus = await page.evaluate(() => document.querySelector('.cg-card.is-focused .cg-card-title')?.textContent || '');
await page.mouse.move(720, 600);
await page.mouse.wheel({ deltaY: 180 });
await sleep(700);
const afterFocus = await page.evaluate(() => document.querySelector('.cg-card.is-focused .cg-card-title')?.textContent || '');
await shot('03-wheel');

// 2. 左键打出 → 落位
await focusCard('c0a');
await page.keyboard.press('Enter');
await sleep(120);
await freeze();
await shot('04-flight');
await thaw();
await sleep(760);
await shot('05-left-slot');

// 3. 第二张落位 → 合成成功（银）
await focusCard('c0b');
await page.keyboard.press('Enter');
await page.waitForFunction(
  () => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'fusing',
  { timeout: 8000 }
);
await sleep(90);
await freeze();
await shot('06-fusing');
await thaw();
await page.waitForFunction(
  () => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'success',
  { timeout: 8000 }
);
await sleep(240);
await freeze();
await shot('07-success-silver');
await shotDetail('07b-success-detail');
await thaw();
await idle(20000);
await sleep(300);

// 4. 失败：干扰卡 → 抖墨
await playCard('c0a', 650);
await focusCard('d1');
await page.keyboard.press('Enter');
await page.waitForFunction(
  () => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'fail',
  { timeout: 8000 }
);
await sleep(240);
await freeze();
await shot('08-fail-ink');
await shotDetail('08b-fail-detail', '.cg-card-pos.is-inking', 70);
await thaw();
await idle(20000);

// 5. 合成链 → 金 → 炫彩
await playCard('c1a', 650);
await playCard('c1b', 900);
await idle(20000);
await focusCard('r1');
await page.keyboard.press('Enter');
await sleep(750);
await focusCard('c2a');
await page.keyboard.press('Enter');
await page.waitForFunction(
  () => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'success',
  { timeout: 8000 }
);
await sleep(240);
await freeze();
await shot('09-gold-result');
await thaw();
await idle(20000);
await sleep(300);

// 触发下一批发牌：两次判断性错误（都用已发到手的干扰卡）
await playCard('c0b', 650);
await playCard('d1', 1450);
await idle(20000);
await playCard('c0a', 650);
await playCard('d1', 1450);
await page.waitForFunction(() => Boolean(document.querySelector('.cg-card[data-card-key="c3a"]')), { timeout: 30000 });
await sleep(160);
await freeze();
await shot('10-deal-batch');
await thaw();
await idle(30000);

// 6. 终局炫彩
await playCard('r2', 650);
await playCard('c3a', 900);
await idle(20000);
await focusCard('r3');
await page.keyboard.press('Enter');
await sleep(750);
await focusCard('r4');
await page.keyboard.press('Enter');
await page.waitForFunction(
  () => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'success',
  { timeout: 20000 }
);
await sleep(240);
await freeze();
await shot('11-rainbow');
await shotDetail('11b-rainbow-detail');
await thaw();
const rainbowTitle = await page.evaluate(
  () => document.querySelector('.cg-result-banner .cg-result-title')?.textContent || ''
);

// 7. 常驻 rAF 检查：粒子结束后应归零
await sleep(3200);
const idleRaf = await page.evaluate(() => window.__rafActive);

// 8. A/B 台面：同一机位、同一手牌状态
await page.goto(`http://127.0.0.1:${PORT}/?desk=wood`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await idle(20000);
await shot('12-desk-wood');
await page.goto(`http://127.0.0.1:${PORT}/?desk=stone`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await idle(20000);
await shot('12-desk-stone');

// 9. 卡面三版方向（同一机位）
await page.goto(`http://127.0.0.1:${PORT}/?lab=1`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.sl-card');
await new Promise((resolve) => setTimeout(resolve, 400));
const labStage = await page.$('.lab-stage');
await labStage.screenshot({ path: path.join(shots, '15-style-lab.png') });
const styleCards = await page.$$('.sl-card');
for (let index = 0; index < styleCards.length; index += 1) {
  await styleCards[index].screenshot({ path: path.join(shots, `style-s${index + 1}.png`) });
}

// 10. 参考重构 v29：两个方向各 1:1、缩到 80%、字号实测
// DPR 2 截图后缩一档导出 1440×880（卡面即 300×420），避免 1:1 图上出现缩放锯齿。
await page.setViewport({ width: 1440, height: 880, deviceScaleFactor: 2 });
const refFan = [
  ['r1', 1, '26-ref-v29-r1-1x.png'],
  ['r1', 0.8, '27-ref-v29-r1-80.png'],
  ['r2', 1, '29-ref-v29-r2-1x.png'],
  ['r2', 0.8, '30-ref-v29-r2-80.png']
];
for (const [dir, scale, file] of refFan) {
  await page.goto(`http://127.0.0.1:${PORT}/?ref=1&dir=${dir}&scale=${scale}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.rl-card');
  await sleep(420);
  await page.screenshot({ path: path.join(shots, file) });
  console.log('参考方向', dir, 'scale=', scale);
}
await page.setViewport({ width: 1060, height: 740, deviceScaleFactor: 2 });
const refSpecs = [
  ['r1', '28-ref-v29-r1-spec.png'],
  ['r2', '31-ref-v29-r2-spec.png']
];
for (const [spec, file] of refSpecs) {
  await page.goto(`http://127.0.0.1:${PORT}/?ref=1&spec=${spec}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.rl-typespec');
  await sleep(420);
  const tile = await page.$('.rl-typespec');
  await tile.screenshot({ path: path.join(shots, file) });
  console.log('参考字号图', spec);
}
// 复位视口，后面的性能采样仍按 1440×880 / DPR 1 来
await page.setViewport({ width: 1440, height: 880, deviceScaleFactor: 1 });

// 8. 性能：重开一局，无截图跑完整链路，采样帧间隔；跑 3 轮取中位数（软件光栅单轮抖动约 ±1 个百分点）
const runPerfRound = async () => {
  await goto();
  await idle();
  await page.evaluate(() => {
    window.__frames = [];
    window.__sampling = true;
    let last = 0;
    const loop = (time) => {
      if (last) window.__frames.push(time - last);
      last = time;
      if (window.__sampling) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  const scripted = [
    ['c0a', 'c0b'],
    ['c1a', 'c1b'],
    ['r1', 'c2a']
  ];
  for (const [a, b] of scripted) {
    await playCard(a, 420);
    await playCard(b, 1500);
    await idle();
  }
  // 触发发牌
  for (const [a, b] of [
    ['c0b', 'd1'],
    ['c0a', 'd1']
  ]) {
    await playCard(a, 420);
    await playCard(b, 3600);
    await idle();
  }
  for (const [a, b] of [
    ['r2', 'c3a'],
    ['r3', 'r4']
  ]) {
    await playCard(a, 420);
    await playCard(b, 2200);
  }
  const rafPeak = await page.evaluate(() => window.__rafPeak);
  const stats = await page.evaluate(() => {
    window.__sampling = false;
    const list = window.__frames.slice().sort((a, b) => a - b);
    const pick = (p) => list[Math.min(list.length - 1, Math.max(0, Math.floor(list.length * p)))] || 0;
    const avg = list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);
    const slow = window.__frames.filter((value) => value > 22).length / Math.max(1, window.__frames.length);
    return { count: list.length, avg, p50: pick(0.5), p95: pick(0.95), p99: pick(0.99), max: list[list.length - 1] || 0, slow: +slow.toFixed(3) };
  });
  return { ...stats, rafPeak };
};
const perfRounds = [];
for (let round = 0; round < 3; round += 1) {
  const roundStats = await runPerfRound();
  perfRounds.push(roundStats);
  console.log('整局性能', round + 1, JSON.stringify(roundStats));
}
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const frames = {
  rounds: perfRounds,
  p95: median(perfRounds.map((item) => item.p95)),
  avg: median(perfRounds.map((item) => item.avg)),
  p50: median(perfRounds.map((item) => item.p50)),
  p99: median(perfRounds.map((item) => item.p99)),
  max: Math.max(...perfRounds.map((item) => item.max)),
  slow: median(perfRounds.map((item) => item.slow))
};

// 9. 卡面对照图鉴已不在评审页使用，停止生成 13-cards / card-*，避免留下孤儿文件。

// 9.5 生产场景：实木台面上 6 张扇形 + 单张抬起，并采样 6 卡同屏
await page.setViewport({ width: 1440, height: 880, deviceScaleFactor: 1 });
await page.goto(`http://127.0.0.1:${PORT}/?desk=wood`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await idle();
await page.mouse.move(20, 700);
await sleep(320);
await page.screenshot({ path: path.join(shots, '21-prod-fan.png') });
const prodCards = await page.$$('.cg-card');
const sixCount = prodCards.length;
await page.evaluate(() => {
  window.__frames = [];
  window.__sampling = true;
  let last = 0;
  const loop = (time) => {
    if (last) window.__frames.push(time - last);
    last = time;
    if (window.__sampling) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});
for (let pass = 0; pass < 2; pass += 1) {
  for (const card of prodCards) {
    const box = await card.boundingBox();
    if (!box) continue;
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.34);
    await sleep(90);
  }
}
await sleep(400);
const liftCard = prodCards[2];
const liftBox = liftCard ? await liftCard.boundingBox() : null;
if (liftBox) {
  await page.mouse.move(liftBox.x + liftBox.width * 0.5, liftBox.y + liftBox.height * 0.4);
  await sleep(320);
}
await page.screenshot({ path: path.join(shots, '21-prod-lift.png') });
const sixFrames = await page.evaluate(() => {
  window.__sampling = false;
  const list = window.__frames.slice().sort((a, b) => a - b);
  const pick = (p) => list[Math.min(list.length - 1, Math.max(0, Math.floor(list.length * p)))] || 0;
  return {
    count: list.length,
    avg: list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length),
    p95: pick(0.95),
    p99: pick(0.99),
    max: list[list.length - 1] || 0
  };
});

// 9.6 台面 A 生产六态：落位 / 成功 / 失败 / 结果回槽（发牌与抬起在上方 21-prod 两帧）
await page.goto(`http://127.0.0.1:${PORT}/?desk=wood`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await idle();
await playCard('c0a', 700);
await page.screenshot({ path: path.join(shots, '21-prod-slots.png') });
console.log('截图 21-prod-slots');

await playCard('c0b', 0);
await page.waitForFunction(() => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'success', {
  timeout: 8000
});
// 只统计成功序列 560ms 内的 canvas 调用，飞行与 RPC 阶段不计入。
await page.evaluate(() => {
  window.__draw.fill = 0;
  window.__draw.stroke = 0;
});
await sleep(240);
await freeze();
await page.screenshot({ path: path.join(shots, '21-prod-success.png') });
console.log('截图 21-prod-success');
await thaw();
await sleep(320);
const successDraw = await page.evaluate(() => ({ ...window.__draw }));
await idle();
await sleep(260);

await playCard('c0a', 650);
await focusCard('d1');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'fail', {
  timeout: 8000
});
await sleep(240);
await freeze();
await page.screenshot({ path: path.join(shots, '21-prod-fail.png') });
console.log('截图 21-prod-fail');
await thaw();
await idle();

await playCard('c1a', 650);
await playCard('c1b', 900);
await page.waitForFunction(() => Boolean(document.querySelector('.cg-card-pos.is-returning')), { timeout: 8000 });
await sleep(140);
await page.screenshot({ path: path.join(shots, '21-prod-return.png') });
console.log('截图 21-prod-return');

const textureList = await page.evaluate(() =>
  performance
    .getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((name) => /\.(webp|png|jpe?g)$/i.test(name))
    .map((name) => name.split('/').pop())
);

// 10. 材质特写：同一张卡 300×420，1:1 与 3×（DPR 3）各一组
await page.setViewport({ width: 1560, height: 1100, deviceScaleFactor: 1 });
await page.goto(`http://127.0.0.1:${PORT}/?mat=1`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.mc-card');
await new Promise((resolve) => setTimeout(resolve, 400));
const matCards = await page.$$('.mat-row .mc-card');
for (let index = 0; index < matCards.length; index += 1) {
  const box = await matCards[index].boundingBox();
  if (!box) continue;
  await page.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.3);
  await new Promise((resolve) => setTimeout(resolve, 60));
}
const matRow = await page.$('.mat-row');
await matRow.screenshot({ path: path.join(shots, '16-material-row.png') });
const matKeys = ['common', 'silver', 'gold', 'rainbow'];
const matShots = await page.$$('.mat-row .mat-shot');
for (let index = 0; index < Math.min(matKeys.length, matShots.length); index += 1) {
  await matShots[index].screenshot({ path: path.join(shots, `16-mat-${matKeys[index]}.png`) });
}
const matShadow = await page.$('.mat-shadow');
if (matShadow) await matShadow.screenshot({ path: path.join(shots, '18-mat-shadow.png') });

await page.setViewport({ width: 1560, height: 1100, deviceScaleFactor: 3 });
await new Promise((resolve) => setTimeout(resolve, 400));
const matShots3x = await page.$$('.mat-row .mat-shot');
for (let index = 0; index < Math.min(matKeys.length, matShots3x.length); index += 1) {
  await matShots3x[index].screenshot({ path: path.join(shots, `17-mat-3x-${matKeys[index]}.png`) });
}

// 11. v31 四档：受控演示数据，扇形同机位 1:1 / 缩到 0.7 / 单卡并排
await page.setViewport({ width: 1440, height: 880, deviceScaleFactor: 1 });
for (const [mode, name] of [
  ['fan', '32-craft-fan'],
  ['fan70', '33-craft-fan-70'],
  ['row', '34-craft-row']
]) {
  await page.goto(`http://127.0.0.1:${PORT}/?craft=1&view=${mode}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.cg-card');
  await sleep(520);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  console.log('四档对照', name);
}

// 11b. v32 常驻光效：四档静帧、6 卡高稀有度性能、全景录屏
const SCREENCAST = { ffmpegPath: '/usr/bin/ffmpeg' };
await page.goto(`http://127.0.0.1:${PORT}/?craft=1&view=glow`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await sleep(1600);
// 定格在「呼吸中段 + 流光扫到一半」的相位，静帧也能看清光效
await page.evaluate(() => {
  document.getAnimations().forEach((animation) => {
    const duration = animation.effect?.getTiming?.().duration;
    if (typeof duration === 'number' && duration > 0) animation.currentTime = duration * 0.35;
    try {
      animation.pause();
    } catch {
      /* 忽略不支持暂停的动画 */
    }
  });
});
await sleep(220);
const glowRowPng = path.join(shots, '43-glow-row.png');
await page.screenshot({ path: glowRowPng });
for (const [name, x] of [
  ['common', 0],
  ['silver', 358],
  ['gold', 722],
  ['rainbow', 1080]
]) {
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    glowRowPng,
    '-vf',
    `crop=360:560:${x}:180`,
    '-frames:v',
    '1',
    '-y',
    path.join(shots, `43-glow-${name}.png`)
  ]);
}
console.log('光效静帧 43');

let recorder = null;
await page.goto(`http://127.0.0.1:${PORT}/?craft=1&view=glow`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.cg-card');
recorder = await page.screencast({ path: path.join(shots, '45-glow-tour.webm'), ...SCREENCAST });
await sleep(5400);
await recorder.stop();
console.log('录屏 45-glow-tour');

await page.goto(`http://127.0.0.1:${PORT}/?craft=1&view=glow6`, { waitUntil: 'networkidle0' });
await page.waitForSelector('.cg-card');
await sleep(1200);
await page.evaluate(() => {
  document.getAnimations().forEach((animation) => {
    const duration = animation.effect?.getTiming?.().duration;
    if (typeof duration === 'number' && duration > 0) animation.currentTime = duration * 0.35;
    try {
      animation.pause();
    } catch {
      /* 忽略 */
    }
  });
});
await sleep(200);
await page.screenshot({ path: path.join(shots, '44-glow6.png') });
// 恢复动画后再采性能，避免定格影响帧时间
await page.evaluate(() => {
  document.getAnimations().forEach((animation) => {
    try {
      animation.play();
    } catch {
      /* 忽略 */
    }
  });
});
await sleep(400);
const glow6 = await page.evaluate(async () => {
  const orig = window.requestAnimationFrame.bind(window);
  let rafCount = 0;
  window.requestAnimationFrame = (cb) => {
    rafCount += 1;
    return orig(cb);
  };
  const drawStart = window.__draw.fill + window.__draw.stroke;
  // 1.5s 空闲：不主动申请帧，统计 JS 常驻 rAF 与 canvas 绘制
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const rafIdle = rafCount;
  const drawIdle = window.__draw.fill + window.__draw.stroke - drawStart;
  // 3s 帧采样
  const list = [];
  let last = 0;
  await new Promise((resolve) => {
    const t0 = performance.now();
    const loop = (t) => {
      if (last) list.push(t - last);
      last = t;
      if (performance.now() - t0 < 3000) orig(loop);
      else resolve();
    };
    orig(loop);
  });
  window.requestAnimationFrame = orig;
  const s = list.slice().sort((a, b) => a - b);
  const p = (x) => s[Math.min(s.length - 1, Math.floor(s.length * x))] || 0;
  return {
    n: s.length,
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    max: s[s.length - 1],
    avg: +(list.reduce((a, b) => a + b, 0) / list.length).toFixed(2),
    rafIdle,
    drawIdle,
    animations: document.getAnimations().length
  };
});
console.log('glow6', JSON.stringify(glow6));

// 12. v31 动效录屏：发牌一段、合成成功一段（正常速度，不 freeze）
await page.goto(`http://127.0.0.1:${PORT}/?desk=wood`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.cg-card');
recorder = await page.screencast({ path: path.join(shots, '35-deal.webm'), ...SCREENCAST });
await sleep(1500);
await recorder.stop();
console.log('录屏 35-deal');

await idle();
await playCard('c0a', 700);
recorder = await page.screencast({ path: path.join(shots, '36-success.webm'), ...SCREENCAST });
await focusCard('c0b');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.cg-stage')?.getAttribute('data-phase') === 'success', {
  timeout: 8000
});
await sleep(900);
await recorder.stop();
console.log('录屏 36-success');

// 13. PNG 统一转 webp（评审页只引用 webp），转完删掉 PNG，避免仓库里出现双份大图
const pngs = readdirSync(shots).filter((file) => file.endsWith('.png'));
for (const file of pngs) {
  // 参考图是 DPR2 采的，按评审页尺寸缩回去，避免仓库里出现 700KB 级大图。
  const vf = /^(26|27|29|30)-/.test(file)
    ? ['-vf', 'scale=1440:880']
    : /^(28|31)-/.test(file)
      ? ['-vf', 'scale=1060:740']
      : [];
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    path.join(shots, file),
    ...vf,
    '-quality',
    '90',
    '-y',
    path.join(shots, file.replace(/\.png$/, '.webp'))
  ]);
  unlinkSync(path.join(shots, file));
}
console.log(`转 webp ${pngs.length} 张`);

console.log(
  JSON.stringify(
    {
      errors,
      focusBefore: beforeFocus.trim(),
      focusAfter: afterFocus.trim(),
      rainbowTitle: rainbowTitle.trim(),
      idleRaf,
      frames,
      sixCount,
      sixFrames,
      rafPeak: Math.max(...perfRounds.map((item) => item.rafPeak)),
      successDraw,
      glow6,
      textureList
    },
    null,
    2
  )
);

await browser.close();
server.close();
