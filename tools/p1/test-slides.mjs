/**
 * P1 · 课件截帧流水线自测
 * 用 Edge 真实渲染"课件页"并截图（PNG），再走 decode → dHash → 质量门 → 多帧确认 → 落盘。
 * 运行：node tools/p1/test-slides.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { decodePng, encodePng, resizeBitmap } from '../../packages/capture/src/png.js';
import { dhash, hammingDistance, qualityGate, laplacianVariance, contentStats } from '../../packages/capture/src/hash.js';
import { judgeGeometry, visibleRatio, aspectOk, FullscreenTracker } from '../../packages/capture/src/geometry.js';
import { SlideStore } from '../../packages/capture/src/store.js';
import { createSlidePipeline } from '../../packages/capture/src/pipeline.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = path.resolve('work/verify/p1');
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

const BASE_STYLE = `html,body{margin:0;height:100%;background:#fbfdfb;font-family:"Microsoft YaHei",sans-serif;color:#1f2a24}
  .page{box-sizing:border-box;width:100%;height:100%;padding:46px 60px;display:flex;flex-direction:column;gap:20px}
  h1{font-size:38px;margin:0;color:#2f9e63;letter-spacing:1px}
  h2{font-size:21px;margin:0;color:#4a5b52;font-weight:400}
  ul{font-size:20px;line-height:1.95;margin:0;padding-left:26px}
  li::marker{color:#2f9e63}
  .box{border:2px solid #2f9e63;border-radius:12px;padding:18px;font-size:19px;line-height:1.8;background:#fff}
  table{border-collapse:collapse;width:100%;font-size:18px}
  td,th{border:1px solid #cfe0d6;padding:10px 12px;text-align:left}
  th{background:#edf9f0}
  .foot{margin-top:auto;font-size:14px;color:#7c8c84;display:flex;justify-content:space-between}`;

/** 六页真实版式的课件：每页结构不同，用于验证判重不会把"同模板不同内容"合并 */
function slideHtml(n) {
  const pages = {
    1: `<h1>一、极限的定义</h1><h2>ε-δ 语言与几何直观</h2>
        <ul><li>任意 ε &gt; 0，总存在 δ &gt; 0</li><li>当 0 &lt; |x − x₀| &lt; δ 时，|f(x) − A| &lt; ε</li>
        <li>几何意义：函数图像最终落在带状区域内</li><li>常见误区：δ 依赖于 ε，但不唯一</li></ul>
        <div class="box">lim<sub>x→x₀</sub> f(x) = A ⟺ ∀ε&gt;0, ∃δ&gt;0, 0&lt;|x−x₀|&lt;δ ⇒ |f(x)−A|&lt;ε</div>`,
    2: `<h1>二、两个重要极限</h1><h2>推导步骤</h2>
        <div class="box" style="font-size:30px;text-align:center;padding:34px">lim<sub>x→0</sub> (sin x)/x = 1 　·　 lim<sub>x→∞</sub> (1 + 1/x)<sup>x</sup> = e</div>
        <table><tr><th>步骤</th><th>操作</th><th>依据</th></tr>
          <tr><td>1</td><td>单位圆中比较面积</td><td>sin x &lt; x &lt; tan x</td></tr>
          <tr><td>2</td><td>三边同除 sin x</td><td>夹逼准则</td></tr>
          <tr><td>3</td><td>取极限</td><td>两端同为 1</td></tr></table>`,
    3: `<h1>三、数列敛散性数据</h1><h2>课堂练习统计</h2>
        <table><tr><th>数列</th><th>通项</th><th>极限</th><th>结论</th></tr>
          <tr><td>a</td><td>1/n</td><td>0</td><td>收敛</td></tr>
          <tr><td>b</td><td>(−1)ⁿ</td><td>不存在</td><td>发散</td></tr>
          <tr><td>c</td><td>(1+1/n)ⁿ</td><td>e</td><td>收敛</td></tr>
          <tr><td>d</td><td>n·sin(1/n)</td><td>1</td><td>收敛</td></tr></table>
        <div class="box">结论：有界不保证收敛；单调有界一定收敛。</div>`,
    4: `<h1>四、用 Python 验证极限</h1><h2>数值实验：观察误差随 n 的变化</h2>
        <pre style="background:#122019;color:#c8e96b;border-radius:12px;padding:22px;font:17px/1.75 Consolas,monospace;margin:0">import math
def seq(n):
    return n * math.sin(1 / n)

for n in (10, 100, 1000, 10000):
    print(n, seq(n), abs(seq(n) - 1))</pre>
        <div class="box">输出显示误差约 1/(6n²)，与理论展开一致。</div>`,
    5: `<h1>五、连续与可导的关系</h1><h2>反例与对比</h2>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:24px;flex:1">
          <div class="box"><b>连续</b><br>|x| 在 0 处连续<br>图像无断裂</div>
          <div class="box" style="border-color:#f4575c"><b>可导</b><br>|x| 在 0 处不可导<br>左右导数不相等</div>
        </div>
        <div class="box">记忆：可导 ⇒ 连续；连续 ⇏ 可导。</div>`,
    6: `<h1>六、本节小结</h1><h2>三个必须掌握的结论</h2>
        <ul><li>极限定义：ε-δ 语言，先给 ε 再找 δ</li><li>两个重要极限：sin x / x 与 (1+1/x)<sup>x</sup></li>
        <li>连续与可导：可导更强，反例是 |x|</li></ul>
        <div style="display:flex;gap:26px;margin-top:8px">
          <div class="box" style="flex:1;text-align:center;font-size:34px;color:#2f9e63">ε-δ</div>
          <div class="box" style="flex:1;text-align:center;font-size:34px;color:#2f9e63">e</div>
          <div class="box" style="flex:1;text-align:center;font-size:34px;color:#2f9e63">|x|</div>
        </div>`
  };
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${BASE_STYLE}</style></head>
    <body><div class="page">${pages[n]}<div class="foot"><span>学蛙 · 高等数学</span><span>${n} / 6</span></div></div></body></html>`;
}

const BLANK_HTML = '<!doctype html><html><body style="margin:0;background:#ffffff"></body></html>';
const BLUR_HTML = `<!doctype html><html><body style="margin:0;background:#fff">
  <div style="filter:blur(9px);padding:80px;font:700 64px 'Microsoft YaHei'">模糊的课件画面</div></body></html>`;
/** 同模板、仅页码不同的两页：用于记录已知局限 */
const templateHtml = (n) => `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_STYLE}</style></head>
  <body><div class="page"><h1>课堂练习</h1><h2>第 ${n} 题</h2>
  <div class="box">已知函数在区间上连续，求参数取值范围。</div></div></body></html>`;

/** 裁剪框包进了窗口 UI：白色网页顶栏 + 底部播放条，中间是暗色视频画面 */
const CHROME_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0d1b14;color:#dfe9e3;font-family:"Microsoft YaHei",sans-serif}
  .bar{height:64px;box-sizing:border-box;background:#fff;color:#3a4a42;display:flex;align-items:center;padding:0 18px;font-size:14px}
  .stage{position:absolute;top:64px;left:0;right:0;bottom:52px;box-sizing:border-box;padding:26px 40px;font-size:17px;line-height:1.8}
  .ctrl{position:absolute;left:0;right:0;bottom:0;height:52px;box-sizing:border-box;background:#f4f4f4;color:#444;display:flex;align-items:center;padding:0 18px;font-size:13px}
  </style></head><body><div class="bar">哔哩哔哩 · 高等数学 · 第 3 讲</div>
  <div class="stage"><div style="font-size:32px;margin-bottom:14px">三、数列敛散性</div>
    <div>单调有界数列一定收敛；有界不保证收敛。</div><div>反例：(−1)ⁿ 有界但发散。</div></div>
  <div class="ctrl">▶ 03:12 / 48:20 · 1080P</div></body></html>`;

async function shoot(page, html, { shift = 0 } = {}) {
  await page.setContent(html, { waitUntil: 'load' });
  if (shift) {
    await page.evaluate((dx) => {
      document.body.style.transform = `translateX(${dx}px)`;
    }, shift);
  }
  await new Promise((r) => setTimeout(r, 60));
  return page.screenshot({ type: 'png' });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p1-slides-'));

  console.log('\n[1/5] 启动 Edge 渲染课件页');
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: 'new',
    args: ['--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

  const shots = {};
  for (let n = 1; n <= 6; n++) shots[`s${n}`] = await shoot(page, slideHtml(n));
  shots.s1dup = await shoot(page, slideHtml(1), { shift: 0 });
  shots.s1shift = await shoot(page, slideHtml(1), { shift: 2 });
  shots.blank = await shoot(page, BLANK_HTML);
  shots.blur = await shoot(page, BLUR_HTML);
  shots.tplA = await shoot(page, templateHtml(1));
  shots.tplB = await shoot(page, templateHtml(2));
  shots.chrome = await shoot(page, CHROME_HTML);
  // 真实抓帧尺寸：同一版式在不同 DPI 下的像素密度（1920×1080@150%、2560×1600@175%）
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1.5 });
  shots.fhd = await shoot(page, slideHtml(1));
  await page.setViewport({ width: 1463, height: 914, deviceScaleFactor: 1.75 });
  shots.hidpi = await shoot(page, slideHtml(1));
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  for (const [key, buf] of Object.entries(shots)) {
    fs.writeFileSync(path.join(OUT, `fixture-${key}.png`), buf);
  }
  console.log(`  已生成 ${Object.keys(shots).length} 张截图（1280×720 起，含 2560×1600 / 1920×1080 / 175% DPI）→ ${OUT}`);
  await browser.close();

  console.log('\n[2/5] PNG 编解码与像素');
  const decoded = decodePng(shots.s1);
  check('PNG 解码尺寸 1280×720', () => {
    assert.equal(decoded.width, 1280);
    assert.equal(decoded.height, 720);
    assert.equal(decoded.data.length, 1280 * 720 * 4);
  });
  check('重新编码后可无损解码', () => {
    const again = decodePng(encodePng(decoded));
    assert.equal(again.width, decoded.width);
    assert.equal(again.height, decoded.height);
    assert.equal(dhash(again), dhash(decoded));
  });
  check('缩放到最长边 1280 时不变，缩到 640 时等比', () => {
    assert.equal(resizeBitmap(decoded, 1280).width, 1280);
    const small = resizeBitmap(decoded, 640);
    assert.equal(small.width, 640);
    assert.equal(small.height, 360);
  });

  console.log('\n[3/5] 哈希 / 质量门');
  const HASH = (bufOrBitmap) => {
    const bitmap = bufOrBitmap.width ? bufOrBitmap : decodePng(bufOrBitmap);
    return dhash(bitmap, 17, 16);
  };
  const hashes = Object.fromEntries(Object.entries(shots).map(([k, buf]) => [k, HASH(buf)]));
  console.log(
    '    与 s1 的距离：',
    Object.entries(hashes)
      .filter(([k]) => k !== 's1')
      .map(([k, h]) => `${k}=${hammingDistance(hashes.s1, h)}`)
      .join(' ')
  );
  check('同页重截（相同内容）汉明距离 = 0', () => assert.equal(hammingDistance(hashes.s1, hashes.s1dup), 0));
  check('2px 平移仍判同页（≤10）', () => {
    const d = hammingDistance(hashes.s1, hashes.s1shift);
    assert.ok(d <= 10, `距离 ${d}`);
  });
  check('不同课件页距离 > 10', () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const d = hammingDistance(hashes.s1, hashes[`s${n}`]);
      assert.ok(d > 10, `s1 与 s${n} 距离 ${d}`);
    }
  });
  check('已知局限：同模板仅改页码会被判同页（待 P4 OCR 补强）', () => {
    const d = hammingDistance(hashes.tplA, hashes.tplB);
    console.log(`    tplA 与 tplB 距离 = ${d}`);
    assert.ok(d <= 10, `预期合并，实际距离 ${d}`);
  });
  check('纯白页被质量门判为 blank', () => {
    const g = qualityGate(decodePng(shots.blank));
    assert.equal(g.ok, false);
    assert.equal(g.reason, 'blank');
  });
  check('模糊页被质量门判为 blur', () => {
    const g = qualityGate(decodePng(shots.blur));
    console.log(`    模糊页 laplacian=${g.metrics.laplacian} unique=${g.metrics.uniqueColors}`);
    assert.equal(g.ok, false);
    assert.equal(g.reason, 'blur');
  });
  check('正常课件通过质量门', () => {
    const g = qualityGate(decoded);
    console.log(
      `    课件页 laplacian=${g.metrics.laplacian} unique=${g.metrics.uniqueColors} dominant=${g.metrics.dominantRatio.toFixed(3)} ` +
        `edgeBands=${JSON.stringify(g.metrics.integrity?.edgeBands)} light=${g.metrics.integrity?.lightRatio}`
    );
    assert.equal(g.ok, true);
  });
  check('白底课件页的贴边留白不被判成窗口边框（crop-chrome）', () => {
    const g = qualityGate(decoded);
    const bands = g.metrics.integrity?.edgeBands;
    console.log(`    edgeBands=${JSON.stringify(bands)} 带宽=${g.metrics.integrity?.edgeBandWidth}px`);
    assert.deepEqual(bands, []);
    assert.ok(g.metrics.integrity?.lightRatio >= 0.25, `亮底占比 ${g.metrics.integrity?.lightRatio}`);
  });
  check('裁剪框混入窗口 UI 时仍判 crop-chrome（门没有被放空）', () => {
    const g = qualityGate(decodePng(shots.chrome));
    console.log(
      `    混入窗口栏 laplacian=${g.metrics.laplacian} dominant=${g.metrics.dominantRatio.toFixed(3)} ` +
        `edgeBands=${JSON.stringify(g.metrics.integrity?.edgeBands)} light=${g.metrics.integrity?.lightRatio}`
    );
    assert.equal(g.ok, false);
    assert.equal(g.reason, 'crop-chrome');
  });
  check('2560×1600 / 1920×1080 / 175% DPI 白底课件不被误杀', () => {
    for (const key of ['fhd', 'hidpi']) {
      const bitmap = decodePng(shots[key]);
      const g = qualityGate(bitmap);
      console.log(
        `    ${key} ${bitmap.width}×${bitmap.height} 带宽=${g.metrics.integrity?.edgeBandWidth ?? '-'}px ` +
          `edgeBands=${JSON.stringify(g.metrics.integrity?.edgeBands ?? null)} → ${g.reason}`
      );
      assert.equal(g.ok, true, `${key} 被判 ${g.reason}`);
    }
    assert.equal(decodePng(shots.fhd).width, 1920);
    assert.equal(decodePng(shots.hidpi).width, 2560);
  });

  console.log('\n[4/5] 流水线：去重 / 多帧确认 / 落盘');
  const store = new SlideStore({ rootDir: workDir });
  const pipeline = createSlidePipeline({ store });
  const t = (sec) => sec * 1000;
  const feed = (key, sec) => pipeline.push({ courseId: 42, bitmap: decodePng(shots[key]), timeMs: t(sec) });

  const r1 = feed('s1', 10);
  const r2 = feed('s1dup', 12);
  const r3 = feed('s1shift', 14);
  check('首帧待定，第二帧确认成页', () => {
    assert.equal(r1.action, 'pending');
    assert.equal(r2.action, 'new');
    assert.equal(r2.pageNo, 1);
  });
  check('已入库的同一页重复出现 → same', () => {
    assert.equal(r3.action, 'same');
    assert.equal(r3.pageNo, 1);
  });
  const r4 = feed('s2', 40);
  const r5 = feed('s2', 42);
  check('换页需两帧确认', () => {
    assert.equal(r4.action, 'pending');
    assert.equal(r5.action, 'new');
    assert.equal(r5.pageNo, 2);
  });
  const blankRes = feed('blank', 60);
  const blurRes = feed('blur', 62);
  check('空白/模糊帧被丢弃并计数', () => {
    assert.equal(blankRes.action, 'dropped');
    assert.equal(blankRes.reason, 'blank');
    assert.equal(blurRes.action, 'dropped');
    assert.equal(blurRes.reason, 'blur');
    const stats = store.stats(42);
    assert.ok(stats.dropped.blank >= 1);
    assert.ok(stats.dropped.blur >= 1);
  });
  const revisit = feed('s1', 300);
  check('回看旧页命中同一页并延长 last_ms', () => {
    assert.equal(revisit.action, 'same');
    const slide = store.list(42).find((s) => s.pageNo === 1);
    assert.equal(slide.lastMs, t(300));
    assert.ok(slide.seenCount >= 2);
  });
  for (const [key, sec] of [
    ['s3', 320],
    ['s3', 322],
    ['s4', 520],
    ['s4', 522],
    ['s5', 700],
    ['s5', 702],
    ['s6', 900],
    ['s6', 902]
  ]) feed(key, sec);
  const stats = store.stats(42);
  check('6 页课程共落盘 6 张图', () => assert.equal(stats.slides, 6));
  check('页面序号连续且文件存在', () => {
    for (const slide of store.list(42)) {
      const file = path.join(store.courseDir(42), slide.imagePath);
      assert.ok(fs.existsSync(file), `缺少 ${file}`);
      const buf = fs.readFileSync(file);
      const decodedFile = decodePng(buf);
      assert.equal(decodedFile.width, slide.width);
      assert.equal(decodedFile.height, slide.height);
    }
  });
  check('清单可重载（进程重启后仍能判重）', () => {
    const reloaded = new SlideStore({ rootDir: workDir });
    assert.equal(reloaded.list(42).length, 6);
    const hit = reloaded.match(42, HASH(shots.s3), 10);
    assert.ok(hit && hit.pageNo === 3);
  });
  check('未确认的最后一帧不会落盘', () => {
    const single = feed('tplA', 1000);
    assert.equal(single.action, 'pending');
    assert.equal(store.stats(42).slides, 6);
  });

  console.log('\n[5/5] 满屏判定（真实 DOM 布局 + 滞回）');
  const browser2 = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--disable-gpu'] });
  const page2 = await browser2.newPage();
  await page2.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const layouts = {
    fullscreen: '<video style="position:fixed;inset:0;width:100vw;height:100vh;background:#000"></video>',
    webscreen: '<video style="position:fixed;top:0;left:0;width:100vw;height:820px;background:#000"></video>',
    theater: '<video style="position:fixed;top:120px;left:120px;width:1200px;height:675px;background:#000"></video>',
    small: '<video style="position:fixed;top:200px;left:400px;width:640px;height:360px;background:#000"></video>'
  };
  const measured = {};
  for (const [name, html] of Object.entries(layouts)) {
    await page2.setContent(`<!doctype html><html><body style="margin:0">${html}</body></html>`);
    measured[name] = await page2.evaluate(() => {
      const v = document.querySelector('video');
      const r = v.getBoundingClientRect();
      return {
        videoRect: { x: r.x, y: r.y, width: r.width, height: r.height },
        viewport: { width: window.innerWidth, height: window.innerHeight }
      };
    });
  }
  await browser2.close();
  console.log('    实测：', Object.entries(measured).map(([k, v]) => `${k} ${visibleRatio(v.videoRect, v.viewport).toFixed(3)}`).join(' · '));

  check('系统全屏 → 满屏', () => {
    const g = judgeGeometry({ ...measured.fullscreen, fullscreen: true, playerMode: 'fullscreen', hasVideo: true });
    assert.equal(g.fullBleed, true);
    assert.ok(g.ratio > 0.98);
  });
  check('网页全屏（底部留 80px）→ 满屏', () => {
    const g = judgeGeometry({ ...measured.webscreen, playerMode: 'webscreen', hasVideo: true });
    assert.equal(g.fullBleed, true);
  });
  check('剧场模式（占比不足）→ 非满屏', () => {
    const g = judgeGeometry({ ...measured.theater, playerMode: 'wide', hasVideo: true });
    assert.equal(g.fullBleed, false);
    assert.equal(g.reason, 'ratio-low');
  });
  check('小窗播放 → 非满屏', () => {
    const g = judgeGeometry({ ...measured.small, playerMode: 'normal', hasVideo: true });
    assert.equal(g.fullBleed, false);
    assert.equal(aspectOk(measured.small.videoRect), true);
  });
  check('播放器模式未知但占比 > 0.92 → 兜底放行', () => {
    const g = judgeGeometry({ ...measured.fullscreen, hasVideo: true });
    assert.equal(g.fullBleed, true);
    assert.equal(g.reason, 'mode-fallback');
  });
  check('进入需 2s 稳定，退出需 3s 稳定', () => {
    const tracker = new FullscreenTracker();
    const pageFull = { ...measured.fullscreen, fullscreen: true, playerMode: 'fullscreen', hasVideo: true };
    const pageTheater = { ...measured.theater, playerMode: 'wide', hasVideo: true };
    let t0 = 1_000_000;
    assert.equal(tracker.push(pageFull, t0).active, false);
    assert.equal(tracker.push(pageFull, t0 + 1900).active, false);
    const entered = tracker.push(pageFull, t0 + 2100);
    assert.equal(entered.active, true);
    assert.deepEqual(entered.changed, ['enter']);
    assert.equal(tracker.push(pageTheater, t0 + 5000).active, true);
    assert.equal(tracker.push(pageTheater, t0 + 7900).active, true);
    const exited = tracker.push(pageTheater, t0 + 8100);
    assert.equal(exited.active, false);
    assert.deepEqual(exited.changed, ['exit']);
  });

  const report = {
    ok: results.every((r) => r.ok),
    generatedAt: new Date().toISOString(),
    shots: Object.keys(shots),
    hashes,
    slides: store.list(42).map((s) => ({ pageNo: s.pageNo, phash: s.phash, firstMs: s.firstMs, lastMs: s.lastMs, seenCount: s.seenCount })),
    dropped: store.stats(42).dropped,
    geometry: measured,
    checks: results
  };
  fs.writeFileSync(path.join(OUT, 'slides-report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(workDir, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
  console.log(`证据：${path.join(OUT, 'slides-report.json')}、fixture-*.png`);
  if (failed.length) {
    console.error('失败项：', failed.map((f) => f.name).join('、'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
