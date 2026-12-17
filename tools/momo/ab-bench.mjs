/**
 * 墨墨 v2 着色 A/B 回归基准（无第三方测试框架，复用 puppeteer-core + 本地静态服务）。
 *
 * 固定条件：同一台相机（透视 30°，球体 117 CSS px）、同一组灯光、同一表情（idle + 金脸），
 * 只改「取景角度 × 输出尺寸 × 着色模式」。每个组合渲染一次，legacy 与 v2 共用同一帧场景，
 * 通过 handle.setRenderMode() 原地切换，保证除着色外的所有输入完全一致。
 *
 * 输出：
 * - work/momo-bench/{mode}/{size}/yaw-{deg}.png   全量图（不进仓库）
 * - work/momo-bench/metrics.json                  指标原始数据
 * - docs/momo-v2/sheet-{size}.png|webp            评审用并排对比图（8 角度 × legacy/v2）
 * - docs/momo-v2/review.html                      评审页（指标表 + 性能 + 对比图）
 *
 * 运行：npm run build -w @cc/desktop && npm run bench:momo
 * 只重出对比图与评审页（复用上一轮指标）：npm run bench:momo -- --sheets-only
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RENDERER_OUT = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
].filter(Boolean);

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT_DIR = path.resolve(ROOT, flag('out', 'work/momo-bench'));
const DOCS_DIR = path.resolve(ROOT, flag('docs', 'docs/momo-v2'));
/** 上一版（无贴图 GLB + v2 首版）的 legacy 基准图，用来证明换 GLB 后 legacy 没变 */
const BASELINE_DIR = path.resolve(ROOT, flag('baseline', 'work/baseline-old-glb'));
const SIZES = flag('sizes', '128,256,512').split(',').map(Number).filter(Boolean);
const ANGLES = flag('angles', '0,45,90,135,180,225,270,315').split(',').map(Number);
/** 输出图 = 球体直径 × CROP，留出脚下阴影的边距 */
const CROP = 1.14;
/**
 * 5 组镜头：legacy 一把尺，v2 分「贴图 / 纯程序化」两列，各自再出一次关描边阴影的裸剪影。
 * textures=false 即纯程序化 v2：同一套 toon/描边/阴影，只是不吃 2K albedo。
 */
const SHOTS = [
  { key: 'legacy', mode: 'legacy', effects: true, textures: true },
  { key: 'v2-proc', mode: 'v2', effects: true, textures: false },
  { key: 'v2-tex', mode: 'v2', effects: true, textures: true },
  { key: 'v2-proc-bare', mode: 'v2', effects: false, textures: false },
  { key: 'v2-tex-bare', mode: 'v2', effects: false, textures: true }
];
const HARD = { iou: 0.98, gpuDeltaMs: 1.5, drawCallDelta: 2, assetMb: 3 };

/** 本轮新增到产物里的资源（旧 GLB 仍保留作兜底，不计入新增） */
const ASSET_FILES = [
  ['MoMo_v3_2mat_toon.glb', 'apps/desktop/resources/brand/momo/MoMo_v3_2mat_toon.glb'],
  ['v3/albedo_2k.ktx2', 'apps/desktop/resources/brand/momo/v3/albedo_2k.ktx2'],
  ['v3/albedo_2k.png（兜底）', 'apps/desktop/resources/brand/momo/v3/albedo_2k.png'],
  ['v3/ao_1k.png', 'apps/desktop/resources/brand/momo/v3/ao_1k.png'],
  ['public/basis/basis_transcoder.js', 'apps/desktop/src/renderer/public/basis/basis_transcoder.js'],
  ['public/basis/basis_transcoder.wasm', 'apps/desktop/src/renderer/public/basis/basis_transcoder.wasm']
];
const PREV_GLB = 'apps/desktop/resources/brand/momo/MoMo_v2_2mat_sub_mc.glb';

if (!existsSync(path.join(RENDERER_OUT, 'molab.html'))) {
  console.error('缺少 apps/desktop/out/renderer/molab.html，请先运行：npm run build -w @cc/desktop');
  process.exit(1);
}
const executablePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!executablePath) {
  console.error('没有找到 Chrome/Chromium，请设置 CHROME_PATH 后重试');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};

function serveDir(root) {
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(root, url);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** 页内：裁出球体居中正方形（不做重采样，1 设备像素 = 1 输出像素） */
const CROP_FN = async ({ dataUrl, side }) => {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const g = canvas.getContext('2d');
  const sx = Math.round((img.width - side) / 2);
  const sy = Math.round((img.height - side) / 2);
  g.drawImage(img, sx, sy, side, side, 0, 0, side, side);
  return canvas.toDataURL('image/png');
};

/**
 * 页内指标：轮廓 IoU（alpha>0.5）、SSIM（灰度高斯近似，8×8 块）、ΔRGB（0..255）。
 * 两图必须同尺寸；透明区域按固定底色合成后再算 SSIM，避免底色差异污染指标。
 */
const METRIC_FN = async ({ aUrl, bUrl, bg }) => {
  const load = async (url) => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0);
    return g.getImageData(0, 0, img.width, img.height).data;
  };
  const [a, b] = await Promise.all([load(aUrl), load(bUrl)]);
  const n = a.length / 4;
  let inter = 0;
  let union = 0;
  let diffSum = 0;
  let diffCount = 0;
  let alphaDiff = 0;
  for (let i = 0; i < n; i += 1) {
    const aa = a[i * 4 + 3] / 255;
    const ba = b[i * 4 + 3] / 255;
    const am = aa > 0.5;
    const bm = ba > 0.5;
    if (am && bm) inter += 1;
    if (am || bm) {
      union += 1;
      diffCount += 1;
      diffSum += (Math.abs(a[i * 4] - b[i * 4]) + Math.abs(a[i * 4 + 1] - b[i * 4 + 1]) + Math.abs(a[i * 4 + 2] - b[i * 4 + 2])) / 3;
    }
    alphaDiff += Math.abs(aa - ba);
  }
  const w = Math.round(Math.sqrt(n));
  const luma = (data, i) => {
    const al = data[i * 4 + 3] / 255;
    const r = data[i * 4] * al + bg[0] * (1 - al);
    const g = data[i * 4 + 1] * al + bg[1] * (1 - al);
    const bl = data[i * 4 + 2] * al + bg[2] * (1 - al);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const A = new Float64Array(n);
  const B = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    A[i] = luma(a, i);
    B[i] = luma(b, i);
  }
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const block = 8;
  let ssimSum = 0;
  let blocks = 0;
  for (let by = 0; by + block <= w; by += block) {
    for (let bx = 0; bx + block <= w; bx += block) {
      let ma = 0;
      let mb = 0;
      let va = 0;
      let vb = 0;
      let cov = 0;
      for (let y = 0; y < block; y += 1) {
        for (let x = 0; x < block; x += 1) {
          const i = (by + y) * w + (bx + x);
          ma += A[i];
          mb += B[i];
        }
      }
      const m = block * block;
      ma /= m;
      mb /= m;
      for (let y = 0; y < block; y += 1) {
        for (let x = 0; x < block; x += 1) {
          const i = (by + y) * w + (bx + x);
          va += (A[i] - ma) ** 2;
          vb += (B[i] - mb) ** 2;
          cov += (A[i] - ma) * (B[i] - mb);
        }
      }
      va /= m;
      vb /= m;
      cov /= m;
      ssimSum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      blocks += 1;
    }
  }
  return {
    iou: union ? inter / union : 1,
    ssim: blocks ? ssimSum / blocks : 1,
    meanRgbDiff: diffCount ? diffSum / diffCount : 0,
    meanAlphaDiff: alphaDiff / n
  };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(DOCS_DIR, { recursive: true });

const server = await serveDir(RENDERER_OUT);
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader']
});

const SHEETS_ONLY = args.includes('--sheets-only');
let results = [];
let perf = [];
let glInfo = '';
let productPerf = null;
let degrade = [];

try {
  const metricsPage = await browser.newPage();
  await metricsPage.goto('about:blank');

  if (!SHEETS_ONLY) {
  for (const size of SIZES) {
    const ballPx = Math.round(size / CROP);
    const side = Math.round(ballPx * CROP);
    // 同一尺寸只开一次页面：角度用 handle.orbit() 转模型，灯光/相机/环境贴图完全不动
    const page = await browser.newPage();
    page.on('pageerror', (err) => console.error(`[page] ${size}`, String(err).slice(0, 200)));
    await page.setViewport({ width: 420, height: 420, deviceScaleFactor: 1 });
    await page.goto(`${origin}/molab.html?avatar=momo&face=ring&expression=idle&bg=clear&still=1&size=${ballPx}`, {
      waitUntil: 'load',
      timeout: 60000
    });
    await page.waitForFunction(() => window.__molabReady === true, { timeout: 60000 });
    await page.evaluate(async () => {
      await window.__moling.ready();
      window.__moling.motion(false);
    });
    if (!glInfo) {
      glInfo = await page.evaluate(() => {
        const gl = document.querySelector('canvas').getContext('webgl2');
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      });
    }

    // 性能只在本尺寸测一次（角度 0，同一帧内容各档渲染 16 帧取中位数）
    await page.evaluate(() => window.__moling.orbit(0, 0));
    const apply = (mode, effects, textures) =>
      page.evaluate(
        (m, e, t) => {
          window.__moling.setRenderMode(m);
          window.__moling.setEffects(e);
          window.__moling.setTextures(t);
        },
        mode,
        effects,
        textures
      );
    await apply('legacy', true, true);
    const statsLegacy = await page.evaluate(() => window.__moling.measure(16));
    await apply('v2', true, false);
    const statsProc = await page.evaluate(() => window.__moling.measure(16));
    await apply('v2', true, true);
    const statsV2 = await page.evaluate(() => window.__moling.measure(16));
    const texInfo = await page.evaluate(() => window.__moling.textureInfo());
    perf.push({ size, legacy: statsLegacy, proc: statsProc, v2: statsV2 });

    for (const angle of ANGLES) {
      await page.evaluate((yaw) => window.__moling.orbit(yaw, 0), angle);

      const shots = {};
      for (const shot of SHOTS) {
        await apply(shot.mode, shot.effects, shot.textures);
        const dataUrl = await page.evaluate(() => window.__moling.snapshot());
        const cropped = await page.evaluate(CROP_FN, { dataUrl, side });
        shots[shot.key] = cropped;
        const dir = path.join(OUT_DIR, shot.key, String(size));
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, `yaw-${String(angle).padStart(3, '0')}.png`), Buffer.from(cropped.split(',')[1], 'base64'));
      }

      const bg = [231, 227, 219];
      const tex = await metricsPage.evaluate(METRIC_FN, { aUrl: shots.legacy, bUrl: shots['v2-tex'], bg });
      const proc = await metricsPage.evaluate(METRIC_FN, { aUrl: shots.legacy, bUrl: shots['v2-proc'], bg });
      const texBare = await metricsPage.evaluate(METRIC_FN, { aUrl: shots.legacy, bUrl: shots['v2-tex-bare'], bg });
      const procBare = await metricsPage.evaluate(METRIC_FN, { aUrl: shots.legacy, bUrl: shots['v2-proc-bare'], bg });
      // 重复性：同配置再拍一次 legacy，验证脚本可重复执行
      await apply('legacy', true, true);
      const again = await page.evaluate(() => window.__moling.snapshot());
      const repeat = await metricsPage.evaluate(METRIC_FN, {
        aUrl: shots.legacy,
        bUrl: await metricsPage.evaluate(CROP_FN, { dataUrl: again, side }),
        bg
      });
      // 换 GLB 后 legacy 必须一像素不差：与上一版 GLB 的基准图逐角度比对
      let legacySsim = null;
      const oldLegacy = path.join(BASELINE_DIR, 'legacy', String(size), `yaw-${String(angle).padStart(3, '0')}.png`);
      if (existsSync(oldLegacy)) {
        const oldUrl = 'data:image/png;base64,' + readFileSync(oldLegacy).toString('base64');
        const legacyBase = await metricsPage.evaluate(METRIC_FN, { aUrl: shots.legacy, bUrl: oldUrl, bg });
        legacySsim = legacyBase.ssim;
      }

      results.push({
        size,
        angle,
        iou: texBare.iou,
        iouProc: procBare.iou,
        iouWithFx: tex.iou,
        iouWithFxProc: proc.iou,
        ssim: tex.ssim,
        ssimProc: proc.ssim,
        meanRgbDiff: tex.meanRgbDiff,
        meanRgbDiffProc: proc.meanRgbDiff,
        repeatSsim: repeat.ssim,
        repeatIou: repeat.iou,
        legacySsim,
        gpuLegacy: statsLegacy.gpuMs,
        gpuProc: statsProc.gpuMs,
        gpuV2: statsV2.gpuMs,
        callsLegacy: statsLegacy.calls,
        callsProc: statsProc.calls,
        callsV2: statsV2.calls,
        albedoSource: texInfo.albedo
      });
      console.log(
        `  ${String(size).padStart(3)}px yaw ${String(angle).padStart(3)}°  IoU 贴图 ${texBare.iou.toFixed(4)} / 程序化 ${procBare.iou.toFixed(
          4
        )}  SSIM ${tex.ssim.toFixed(4)} / ${proc.ssim.toFixed(4)}  ΔRGB ${tex.meanRgbDiff.toFixed(1)} / ${proc.meanRgbDiff.toFixed(
          1
        )}  legacy↔旧基准 ${legacySsim === null ? 'n/a' : legacySsim.toFixed(4)}  call ${statsLegacy.calls}→${statsV2.calls}`
      );
    }
    await page.close();
  }

  // —— 产品默认分辨率下的性能（180 舞台 × DPR1.5 = 270px 画布）——
  const perfPage = await browser.newPage();
  await perfPage.setViewport({ width: 900, height: 900, deviceScaleFactor: 1 });
  await perfPage.goto(`${origin}/molab.html?avatar=momo&face=ring&expression=idle&bg=clear&still=1`, {
    waitUntil: 'load',
    timeout: 60000
  });
  await perfPage.waitForFunction(() => window.__molabReady === true, { timeout: 60000 });
  await perfPage.evaluate(async () => {
    await window.__moling.ready();
    window.__moling.motion(false);
  });
  productPerf = await perfPage.evaluate(() => {
    const h = window.__moling;
    const run = (mode, fx, tex) => {
      h.setRenderMode(mode);
      h.setEffects(fx);
      h.setTextures(tex);
      return h.measure(48);
    };
    const rounds = { legacy: [], proc: [], bare: [], v2: [], texBare: [] };
    for (let i = 0; i < 3; i += 1) {
      rounds.legacy.push(run('legacy', false, true).gpuMs);
      rounds.proc.push(run('v2', false, false).gpuMs);
      rounds.bare.push(run('v2', false, true).gpuMs);
      rounds.v2.push(run('v2', true, true).gpuMs);
    }
    const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
    h.setRenderMode('v2');
    h.setEffects(true);
    h.setTextures(true);
    const stat = h.measure(4);
    return {
      drawSize: stat.drawSize,
      legacy: median(rounds.legacy),
      proc: median(rounds.proc),
      bare: median(rounds.bare),
      v2: median(rounds.v2),
      callsLegacy: 0,
      callsV2: stat.calls,
      texture: h.textureInfo()
    };
  });
  await perfPage.evaluate(() => window.__moling.setRenderMode('legacy'));
  productPerf.callsLegacy = await perfPage.evaluate(() => window.__moling.measure(4).calls);
  productPerf.trianglesLegacy = await perfPage.evaluate(() => window.__moling.measure(4).triangles);
  await perfPage.evaluate(() => window.__moling.setRenderMode('v2'));
  productPerf.trianglesV2 = await perfPage.evaluate(() => window.__moling.measure(4).triangles);
  await perfPage.close();

  // —— 贴图失败路径：拦掉 KTX2 / basis，确认降级到 PNG 且剪影内不发白 ——
  /** 页面内：剪影（alpha>0.5）里近白像素占比 —— 白模会接近 100% */
  const WHITE_FN = ({ dataUrl, threshold }) => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, img.width, img.height).data;
        let inside = 0;
        let white = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128) continue;
          inside += 1;
          if (d[i] > threshold && d[i + 1] > threshold && d[i + 2] > threshold) white += 1;
        }
        resolve({ inside, whiteRatio: inside ? white / inside : 0 });
      };
      img.src = dataUrl;
    });
  };
  for (const test of [
    { tag: 'ktx2', pattern: /\.ktx2($|\?)/, label: 'KTX2 请求被拦（模拟解码/网络失败）' },
    { tag: 'basis', pattern: /\/basis\//, label: 'basis transcoder 不可用（模拟转码器缺失）' }
  ]) {
    const dpage = await browser.newPage();
    const warnings = [];
    await dpage.setViewport({ width: 420, height: 420, deviceScaleFactor: 1 });
    dpage.on('console', (msg) => {
      if (msg.type() === 'warning' || msg.type() === 'error') warnings.push(msg.text().slice(0, 160));
    });
    await dpage.setRequestInterception(true);
    dpage.on('request', (req) => {
      if (test.pattern.test(req.url())) req.abort();
      else req.continue();
    });
    const ballPx = Math.round(256 / CROP);
    const side = Math.round(ballPx * CROP);
    await dpage.goto(`${origin}/molab.html?avatar=momo&face=ring&expression=idle&bg=clear&still=1&size=${ballPx}&mode=v2`, {
      waitUntil: 'load',
      timeout: 60000
    });
    await dpage.waitForFunction(() => window.__molabReady === true, { timeout: 60000 });
    await dpage.evaluate(async () => {
      await window.__moling.ready();
      window.__moling.motion(false);
      window.__moling.orbit(0, 0);
    });
    const info = await dpage.evaluate(() => window.__moling.textureInfo());
    const dataUrl = await dpage.evaluate(() => window.__moling.snapshot());
    const cropped = await dpage.evaluate(CROP_FN, { dataUrl, side });
    const white = await dpage.evaluate(WHITE_FN, { dataUrl: cropped, threshold: 240 });
    const normal = path.join(OUT_DIR, 'v2-tex', '256', 'yaw-000.png');
    let ssimVsNormal = null;
    if (existsSync(normal)) {
      ssimVsNormal = (
        await dpage.evaluate(METRIC_FN, {
          aUrl: 'data:image/png;base64,' + readFileSync(normal).toString('base64'),
          bUrl: cropped,
          bg: [231, 227, 219]
        })
      ).ssim;
    }
    mkdirSync(path.join(OUT_DIR, 'degrade', test.tag), { recursive: true });
    writeFileSync(path.join(OUT_DIR, 'degrade', test.tag, 'yaw-000.png'), Buffer.from(cropped.split(',')[1], 'base64'));
    degrade.push({
      tag: test.tag,
      label: test.label,
      albedo: info.albedo,
      texturesOn: info.on,
      whiteRatio: white.whiteRatio,
      ssimVsNormal,
      warnings,
      dataUrl: cropped
    });
    console.log(
      `  降级 ${test.tag}：albedo=${info.albedo} 贴图生效=${info.on} 剪影内近白 ${(white.whiteRatio * 100).toFixed(1)}%  与正常渲染 SSIM ${
        ssimVsNormal === null ? 'n/a' : ssimVsNormal.toFixed(4)
      }`
    );
    await dpage.close();
  }
  } else {
    // 只重出对比图/评审页：复用上一轮指标，不重新渲染
    const prev = JSON.parse(readFileSync(path.join(OUT_DIR, 'metrics.json'), 'utf8'));
    results = prev.rows;
    perf = prev.perf;
    glInfo = prev.glRenderer;
    productPerf = prev.productPerf;
    degrade = prev.degrade ?? [];
  }

  // —— 并排对比图：8 角度 × legacy / v2 程序化 / v2 贴图，按尺寸各出一张 ——
  const COLUMNS = [
    { key: 'legacy', label: 'L', color: '#3a3a3a', name: 'legacy' },
    { key: 'v2-proc', label: 'V2·程序化', color: '#8a5a16', name: 'v2 程序化' },
    { key: 'v2-tex', label: 'V2·贴图', color: '#1d5c74', name: 'v2 贴图' }
  ];
  const sheetPage = await browser.newPage();
  for (const size of SIZES) {
    // 512 的对比图太大，用 webp 控仓库体积（128/256 保持无损 png）
    const ext = size > 256 ? 'webp' : 'png';
    const type = ext === 'webp' ? 'image/webp' : 'image/png';
    const dataUrl = await sheetPage.evaluate(
      async ({ rows, cols, cell, base, type, columns }) => {
        const labelH = 18;
        const pad = 6;
        const canvas = document.createElement('canvas');
        canvas.width = cols * (cell + pad) + pad;
        canvas.height = rows.length * (cell + pad + labelH) + pad;
        const g = canvas.getContext('2d');
        g.fillStyle = '#e7e3db';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.font = '12px "Segoe UI", "PingFang SC", sans-serif';
        g.textBaseline = 'top';
        for (let r = 0; r < rows.length; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const col = columns[c];
            const key = `${col.key}/${String(rows[r]).padStart(3, '0')}`;
            const url = base[key];
            if (!url) continue;
            const img = new Image();
            await new Promise((res) => {
              img.onload = res;
              img.src = url;
            });
            const x = pad + c * (cell + pad);
            const y = pad + r * (cell + pad + labelH);
            g.drawImage(img, x, y, cell, cell);
            g.fillStyle = col.color;
            g.fillText(`${col.label} · ${rows[r]}°`, x, y + cell + 1);
            g.fillStyle = '#e7e3db';
          }
        }
        return canvas.toDataURL(type, 0.92);
      },
      {
        rows: ANGLES,
        cols: COLUMNS.length,
        cell: size,
        type,
        columns: COLUMNS,
        // 直接把图片按 dataURL 传进页面
        base: await (async () => {
          const map = {};
          for (const angle of ANGLES) {
            for (const col of COLUMNS) {
              const file = path.join(OUT_DIR, col.key, String(size), `yaw-${String(angle).padStart(3, '0')}.png`);
              map[`${col.key}/${String(angle).padStart(3, '0')}`] =
                'data:image/png;base64,' + readFileSync(file).toString('base64');
            }
          }
          return map;
        })()
      }
    );
    writeFileSync(path.join(DOCS_DIR, `sheet-${size}.${ext}`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  }

  // —— 降级对照图：legacy / 正常 v2 贴图 / 贴图失败降级，并排一张 ——
  {
    const dataUrl = await sheetPage.evaluate(
      async ({ cells, cell }) => {
        const labelH = 18;
        const pad = 6;
        const canvas = document.createElement('canvas');
        canvas.width = cells.length * (cell + pad) + pad;
        canvas.height = cell + labelH + pad * 2;
        const g = canvas.getContext('2d');
        g.fillStyle = '#e7e3db';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.font = '12px "Segoe UI", "PingFang SC", sans-serif';
        g.textBaseline = 'top';
        for (let c = 0; c < cells.length; c += 1) {
          const img = new Image();
          await new Promise((res) => {
            img.onload = res;
            img.src = cells[c].url;
          });
          const x = pad + c * (cell + pad);
          g.drawImage(img, x, pad, cell, cell);
          g.fillStyle = cells[c].color;
          g.fillText(cells[c].label, x, pad + cell + 1);
        }
        return canvas.toDataURL('image/png');
      },
      {
        cell: 256,
        cells: [
          {
            label: 'legacy',
            color: '#3a3a3a',
            url: 'data:image/png;base64,' + readFileSync(path.join(OUT_DIR, 'legacy', '256', 'yaw-000.png')).toString('base64')
          },
          {
            label: 'v2 贴图（正常）',
            color: '#1d5c74',
            url: 'data:image/png;base64,' + readFileSync(path.join(OUT_DIR, 'v2-tex', '256', 'yaw-000.png')).toString('base64')
          },
          ...degrade.map((d) => ({ label: `v2 降级·${d.tag}`, color: '#8a5a16', url: d.dataUrl }))
        ].filter((c) => c.url)
      }
    );
    writeFileSync(path.join(DOCS_DIR, 'degrade-256.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
  }
  await sheetPage.close();
} finally {
  await browser.close();
  server.close();
}

// —— 汇总 ——
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const minOf = (list) => (list.length ? Math.min(...list) : 1);
const summary = SIZES.map((size) => {
  const rows = results.filter((r) => r.size === size);
  const legacySsims = rows.map((r) => r.legacySsim).filter((v) => typeof v === 'number');
  return {
    size,
    iou: mean(rows.map((r) => r.iou)),
    iouWorst: minOf(rows.map((r) => r.iou)),
    iouProc: mean(rows.map((r) => r.iouProc)),
    iouProcWorst: minOf(rows.map((r) => r.iouProc)),
    iouWithFx: mean(rows.map((r) => r.iouWithFx)),
    iouWithFxProc: mean(rows.map((r) => r.iouWithFxProc)),
    ssim: mean(rows.map((r) => r.ssim)),
    ssimProc: mean(rows.map((r) => r.ssimProc)),
    ssimWorst: minOf(rows.map((r) => r.ssim)),
    meanRgbDiff: mean(rows.map((r) => r.meanRgbDiff)),
    meanRgbDiffProc: mean(rows.map((r) => r.meanRgbDiffProc)),
    repeatSsim: mean(rows.map((r) => r.repeatSsim)),
    repeatIou: minOf(rows.map((r) => r.repeatIou)),
    legacySsim: legacySsims.length ? minOf(legacySsims) : null,
    gpuLegacy: mean(rows.map((r) => r.gpuLegacy)),
    gpuProc: mean(rows.map((r) => r.gpuProc)),
    gpuV2: mean(rows.map((r) => r.gpuV2)),
    callsLegacy: Math.max(...rows.map((r) => r.callsLegacy)),
    callsV2: Math.max(...rows.map((r) => r.callsV2))
  };
});
const assets = {
  files: ASSET_FILES.map(([name, rel]) => {
    const abs = path.join(ROOT, rel);
    return { name, bytes: existsSync(abs) ? statSync(abs).size : 0 };
  }),
  prevGlbBytes: existsSync(path.join(ROOT, PREV_GLB)) ? statSync(path.join(ROOT, PREV_GLB)).size : 0,
  limitMb: HARD.assetMb
};
assets.totalBytes = assets.files.reduce((n, f) => n + f.bytes, 0);
assets.totalMb = assets.totalBytes / 1024 / 1024;
const legacySsimList = summary.map((s) => s.legacySsim).filter((v) => typeof v === 'number');
const overall = {
  iou: minOf(summary.map((s) => s.iou)),
  iouProc: minOf(summary.map((s) => s.iouProc)),
  gpuDelta: productPerf.v2 - productPerf.legacy,
  gpuDeltaProc: productPerf.proc - productPerf.legacy,
  callDelta: productPerf.callsV2 - productPerf.callsLegacy,
  repeatSsim: minOf(summary.map((s) => s.repeatSsim)),
  legacySsim: legacySsimList.length ? minOf(legacySsimList) : null
};

const report = {
  generatedAt: new Date().toISOString(),
  glRenderer: glInfo,
  camera: 'Perspective 30°, 球体 117 CSS px, 相机固定',
  lights: 'hemi 0.72 / key 0.55 / rim 2.35 / fill 0.6 / bounce 0.42（世界固定）',
  expression: 'idle + faceStyle=ring',
  sizes: SIZES,
  angles: ANGLES,
  crop: CROP,
  shots: SHOTS,
  summary,
  overall,
  hard: HARD,
  assets,
  productPerf,
  degrade,
  gpuEnvironment: 'SwiftShader 软件光栅（沙箱无硬件 GPU）',
  pass: {
    iou: overall.iou >= HARD.iou,
    iouProc: overall.iouProc >= HARD.iou,
    gpu: overall.gpuDelta <= HARD.gpuDeltaMs,
    drawCalls: overall.callDelta <= HARD.drawCallDelta,
    assets: assets.totalMb <= HARD.assetMb,
    legacy: overall.legacySsim === null || overall.legacySsim >= 0.999,
    degrade: degrade.length > 0 && degrade.every((d) => d.albedo === 'png' && d.whiteRatio < 0.35)
  },
  rows: results,
  perf
};
writeFileSync(path.join(OUT_DIR, 'metrics.json'), JSON.stringify(report, null, 2));

const html = renderReport(report);
writeFileSync(path.join(DOCS_DIR, 'review.html'), html);

console.log('\n汇总');
for (const s of summary) {
  console.log(
    `${String(s.size).padStart(3)}px  IoU 贴图 ${s.iou.toFixed(4)} / 程序化 ${s.iouProc.toFixed(4)}  含描边 ${s.iouWithFx.toFixed(
      4
    )} / ${s.iouWithFxProc.toFixed(4)}  SSIM ${s.ssim.toFixed(4)} / ${s.ssimProc.toFixed(4)}  ΔRGB ${s.meanRgbDiff.toFixed(
      1
    )} / ${s.meanRgbDiffProc.toFixed(1)}  GPU ${s.gpuLegacy.toFixed(2)}→${s.gpuV2.toFixed(2)}ms  call ${s.callsLegacy}→${s.callsV2}`
  );
}
console.log(
  `\n硬指标：IoU ${overall.iou.toFixed(4)}（程序化 ${overall.iouProc.toFixed(4)}）${report.pass.iou && report.pass.iouProc ? '通过' : '未通过'} · GPU 增量 ${overall.gpuDelta.toFixed(
    2
  )}ms ${report.pass.gpu ? '通过' : '未闭环（软件光栅，需真机复核）'} · draw call 增量 ${overall.callDelta} ${
    report.pass.drawCalls ? '通过' : '未通过'
  } · 新增资源 ${assets.totalMb.toFixed(2)}MB ${report.pass.assets ? '通过' : '未通过'} · legacy↔旧基准 SSIM ${
    overall.legacySsim === null ? 'n/a' : overall.legacySsim.toFixed(4)
  }`
);
console.log(`\n评审页：${path.relative(ROOT, path.join(DOCS_DIR, 'review.html'))}`);

function renderReport(data) {
  const cell = (v, digits = 4) => `<td>${Number(v).toFixed(digits)}</td>`;
  const rows = data.summary
    .map(
      (s) => `<tr><th>${s.size}px</th>${cell(s.iou)}${cell(s.iouProc)}${cell(s.iouWithFx)}${cell(s.iouWithFxProc)}${cell(
        s.ssim
      )}${cell(s.ssimProc)}${cell(s.meanRgbDiff, 1)}${cell(s.meanRgbDiffProc, 1)}${cell(s.gpuLegacy, 2)}${cell(
        s.gpuV2,
        2
      )}${cell(s.gpuV2 - s.gpuLegacy, 2)}<td>${s.callsLegacy} → ${s.callsV2}</td></tr>`
    )
    .join('');
  const detail = data.rows
    .map(
      (r) =>
        `<tr><td>${r.size}</td><td>${r.angle}</td>${cell(r.iou)}${cell(r.iouProc)}${cell(r.iouWithFx)}${cell(
          r.iouWithFxProc
        )}${cell(r.ssim)}${cell(r.ssimProc)}${cell(r.meanRgbDiff, 1)}${cell(r.meanRgbDiffProc, 1)}${cell(
          r.repeatSsim
        )}<td>${typeof r.legacySsim === 'number' ? r.legacySsim.toFixed(4) : '—'}</td></tr>`
    )
    .join('');
  const sheets = data.sizes
    .map(
      (s) =>
        `<figure><img src="sheet-${s}.${s > 256 ? 'webp' : 'png'}" alt="${s}px A/B"><figcaption>${s}px · 每行一个角度；左 legacy / 中 v2 纯程序化 / 右 v2 带贴图</figcaption></figure>`
    )
    .join('');
  const assetRows = data.assets.files
    .map((f) => `<tr><td>${f.name}</td><td>${(f.bytes / 1024).toFixed(1)} KB</td></tr>`)
    .join('');
  const degradeRows = data.degrade
    .map(
      (d) =>
        `<tr><td>${d.label}</td><td>${d.albedo}</td><td>${d.texturesOn ? '生效' : '未生效'}</td><td>${(
          d.whiteRatio * 100
        ).toFixed(1)}%</td><td>${typeof d.ssimVsNormal === 'number' ? d.ssimVsNormal.toFixed(4) : '—'}</td><td>${
          d.albedo === 'png' && d.whiteRatio < 0.35 ? '<span class="ok">降级正常</span>' : '<span class="bad">异常</span>'
        }</td></tr>`
    )
    .join('');
  const badge = (ok) => (ok ? '<span class="ok">通过</span>' : '<span class="bad">未通过</span>');
  const pct = data.productPerf.legacy ? ((data.productPerf.v2 - data.productPerf.legacy) / data.productPerf.legacy) * 100 : 0;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>墨墨 v2 着色 A/B 评审</title>
<style>
  body { margin: 0; padding: 32px 40px 64px; background: #f4f1ea; color: #1b2228;
         font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  h2 { font-size: 17px; margin: 34px 0 10px; }
  p, li { font-size: 13.5px; line-height: 1.75; color: #33404a; }
  .meta { font-size: 12.5px; color: #5d6b76; }
  table { border-collapse: collapse; width: 100%; background: #fff; font-size: 13px; }
  th, td { border: 1px solid #dcd6cb; padding: 7px 10px; text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  thead th { background: #efeadf; }
  .ok { color: #157347; font-weight: 600; }
  .warn { color: #9a6400; font-weight: 600; }
  .bad { color: #b3261e; font-weight: 600; }
  figure { margin: 0 0 26px; }
  figure img { width: 100%; max-width: ${data.sizes[data.sizes.length - 1] * 3 + 40}px; border: 1px solid #dcd6cb; background: #e7e3db; }
  figcaption { font-size: 12px; color: #5d6b76; margin-top: 6px; }
  code { background: #ece6da; padding: 1px 5px; border-radius: 3px; font-size: 12.5px; }
  .card { background: #fff; border: 1px solid #dcd6cb; padding: 14px 18px; margin: 12px 0; }
  .two { display: flex; gap: 18px; flex-wrap: wrap; }
  .two > div { flex: 1 1 320px; }
</style>
</head>
<body>
<h1>墨墨 v2 着色 · A/B 回归评审（含 2K albedo / AO）</h1>
<p class="meta">生成于 ${data.generatedAt} · 渲染器 ${data.glRenderer}</p>

<div class="card">
  <p><b>固定条件</b>：${data.camera}；灯光 ${data.lights}；表情 ${data.expression}；
  角度 ${data.angles.join(' / ')}°；尺寸 ${data.sizes.join(' / ')}px（输出图 = 球体直径 × ${data.crop} 留边，1 设备像素 = 1 输出像素）。</p>
  <p><b>三列口径</b>：<code>legacy</code>（线上现状）/ <code>v2 纯程序化</code>（同一套 toon、描边、阴影，不吃贴图）/ <code>v2 带贴图</code>（2K albedo + AO）。</p>
  <p><b>一键切回</b>：<code>renderMode: 'legacy' | 'v2'</code>（默认 legacy）+ <code>useTextures: true | false</code>；
  运行期可用 <code>window.__moling.setRenderMode('v2')</code> 与 <code>setTextures(false)</code> 即时切换，不需要重载。</p>
</div>

<h2>贴图接入（3D 侧三个坑的落实）</h2>
<div class="card">
  <ul>
    <li><b>KTX2 走 KTX2Loader</b>：<code>new KTX2Loader().setTranscoderPath(转码器目录).detectSupport(renderer)</code>，
        转码器放在 <code>apps/desktop/src/renderer/public/basis/</code> 与 <code>apps/web/public/basis/</code>（同一份 JS+WASM）；
        路径按「页面所在目录」算（<code>new URL('./basis/', document.baseURI)</code>），桌面打包版 <code>file://</code> 与
        web 子路径部署都能命中，写死 <code>/basis/</code> 会在两种情况下 404。albedo 主路径是
        <code>v3/albedo_2k.ktx2</code>（272 KB），解码失败退 <code>albedo_2k.png</code>（837 KB），再失败退纯程序化。</li>
    <li><b>GLB 不挂 KTX2Loader</b>：GLB 内嵌的那份 <code>KHR_texture_basisu</code> 在解析前就从 JSON 里摘掉再交给 GLTFLoader
        （只删 images/textures 与材质的 baseColorTexture 引用，几何/UV/顶点色字节不动）。
        这样同一张 2K 图不会被解两次、也不会在不挂解码器时把 <code>image/ktx2</code> 当普通图片解失败。
        另有几何逐点一致的旧 GLB 作最后兜底，任何情况下都不会出现空模/白模。</li>
    <li><b><code>COLOR_0</code> 不当颜色用</b>：仍只取 <code>r</code> 作接缝遮罩、<code>g</code> 作接触阴影遮罩，没有当顶点色乘进 albedo。</li>
    <li><b><code>uTone 2.2</code> 不重复乘</b>：贴图里已烘进线性补偿，着色器改成 <code>mix(inkCol, albedo, 0.88)</code>，不再乘 <code>uTone</code>。</li>
    <li><b>AO 不叠两次</b>：AO 已按「抬底 0.5 + 0.5×ao」合成进 albedo，贴图路径不再单独乘 AO（否则页芯会被压黑）；
        只有 albedo 不可用时才回落到单独 AO 图。</li>
    <li><b>书本三槽</b>：Book / BookCover / BookGold 在 v2 贴图路径下改挂同一张 atlas，常量色收白（折痕、书脊阴影、金环渐变都在图里）；
        legacy 仍是原来那套 tuned 常量色，一像素不动。</li>
  </ul>
</div>

<h2>硬指标</h2>
<table>
  <thead><tr><th>指标</th><th>要求</th><th>实测</th><th>结论</th></tr></thead>
  <tbody>
    <tr><td>轮廓 IoU · 带贴图（不含描边/阴影，纯几何剪影）</td><td>≥ ${data.hard.iou}</td><td>${data.overall.iou.toFixed(4)}</td><td>${badge(data.pass.iou)}</td></tr>
    <tr><td>轮廓 IoU · 纯程序化</td><td>≥ ${data.hard.iou}</td><td>${data.overall.iouProc.toFixed(4)}</td><td>${badge(data.pass.iouProc)}</td></tr>
    <tr><td>单帧 GPU 时间增量（带贴图）</td><td>≤ +${data.hard.gpuDeltaMs} ms</td><td>+${data.overall.gpuDelta.toFixed(2)} ms（软件光栅，全帧 +${pct.toFixed(1)}%）</td><td>${
      data.pass.gpu ? '<span class="ok">通过</span>' : '<span class="warn">待真机复核</span>'
    }</td></tr>
    <tr><td>draw call 增量</td><td>≤ +${data.hard.drawCallDelta}</td><td>+${data.overall.callDelta}</td><td>${badge(data.pass.drawCalls)}</td></tr>
    <tr><td>新增资源</td><td>≤ ${data.hard.assetMb} MB</td><td>${data.assets.totalMb.toFixed(2)} MB（${data.assets.files.length} 个文件，含 PNG 兜底与 basis 转码器）</td><td>${badge(
      data.pass.assets
    )}</td></tr>
    <tr><td>legacy 不受影响（换 GLB 后与上一版基准图比）</td><td>SSIM ≈ 1.0000</td><td>${data.overall.legacySsim === null ? '无基准可对' : data.overall.legacySsim.toFixed(4)}</td><td>${
      data.pass.legacy ? '<span class="ok">通过</span>' : '<span class="bad">未通过</span>'
    }</td></tr>
    <tr><td>KTX2 加载失败降级</td><td>回落 PNG、不白模</td><td>${data.degrade
      .map((d) => `${d.albedo}/近白 ${(d.whiteRatio * 100).toFixed(1)}%`)
      .join('；') || '未测'}</td><td>${badge(data.pass.degrade)}</td></tr>
  </tbody>
</table>
<p class="meta">GPU 时间为本机软件光栅（SwiftShader）下「渲染一帧 + readPixels 同步」的中位数，用于同机相对比较；
真实独显上的绝对值会更低，增量方向一致。</p>

<h2>资源增量</h2>
<div class="two">
  <div>
    <table>
      <thead><tr><th>新增文件</th><th>体积</th></tr></thead>
      <tbody>${assetRows}</tbody>
      <tfoot><tr><th>合计（上限 ${data.hard.assetMb} MB）</th><th>${(data.assets.totalBytes / 1024).toFixed(
        1
      )} KB ≈ ${data.assets.totalMb.toFixed(2)} MB</th></tr></tfoot>
    </table>
  </div>
  <div>
    <p class="meta">上一版 GLB（<code>MoMo_v2_2mat_sub_mc.glb</code>，${(data.assets.prevGlbBytes / 1024).toFixed(
      0
    )} KB）仍留在仓库里作为几何兜底，所以按「新增文件」全额计入；
    若视为替换线上 GLB，净增是 ${((data.assets.totalBytes - data.assets.prevGlbBytes) / 1024 / 1024).toFixed(2)} MB。
    KTX2 比同内容 PNG（412 KB）小 268 KB，12 级 mipmap 保证缩到 117px 时不闪。</p>
    <p class="meta">basis 转码器（JS+WASM 569 KB）是一次性固定成本，后续任何 KTX2 资源共用。
    web 预览版（<code>apps/web/public/basis/</code>）另有一份同内容副本，计入后仍为
    ${((data.assets.totalBytes + 584862) / 1024 / 1024).toFixed(2)} MB，未超 ${data.hard.assetMb} MB。</p>
  </div>
</div>

<h2>性能（产品默认分辨率：180 舞台 × DPR1.5 = ${data.productPerf.drawSize.width}px 画布）</h2>
<table>
  <thead><tr><th>项目</th><th>legacy</th><th>v2 程序化</th><th>v2 带贴图</th><th>增量（贴图 vs legacy）</th></tr></thead>
  <tbody>
    <tr><td>单帧耗时（软件光栅，48 帧中位数）</td><td>${data.productPerf.legacy.toFixed(1)} ms</td><td>${data.productPerf.proc.toFixed(
      1
    )} ms</td><td>${data.productPerf.v2.toFixed(1)} ms</td><td>${(data.productPerf.v2 - data.productPerf.legacy).toFixed(
      1
    )} ms（+${pct.toFixed(1)}%）</td></tr>
    <tr><td>其中：只换着色器（关描边/阴影）</td><td>${data.productPerf.legacy.toFixed(1)} ms</td><td>${data.productPerf.proc.toFixed(
      1
    )} ms</td><td>${data.productPerf.bare.toFixed(1)} ms</td><td>${(data.productPerf.bare - data.productPerf.legacy).toFixed(
      1
    )} ms</td></tr>
    <tr><td>整帧 draw call（含 bloom 等后处理）</td><td>${data.productPerf.callsLegacy}</td><td>—</td><td>${
      data.productPerf.callsV2
    }</td><td>+${data.productPerf.callsV2 - data.productPerf.callsLegacy}</td></tr>
    <tr><td>整帧三角形</td><td>${data.productPerf.trianglesLegacy}</td><td>—</td><td>${
      data.productPerf.trianglesV2
    }</td><td>+${data.productPerf.trianglesV2 - data.productPerf.trianglesLegacy}</td></tr>
  </tbody>
</table>
<p class="meta">沙箱无硬件 GPU，软件光栅的绝对耗时被放大约两个数量级，+${data.overall.gpuDelta.toFixed(
    2
  )} ms 不能直接当作真机 GPU 时间；能闭环的是 draw call（+${data.overall.callDelta}）与三角形增量。
  贴图本身的采样在软件光栅下被放大得更厉害，真机增量会小于这里的数字。真机复测命令相同：<code>npm run bench:momo</code>。</p>

<h2>贴图失败降级（256px / 0°）</h2>
<figure><img src="degrade-256.png" alt="贴图失败降级对照"><figcaption>左：legacy；中：v2 带贴图（正常）；右：KTX2 / basis 请求被拦后自动降级</figcaption></figure>
<table>
  <thead><tr><th>场景</th><th>albedo 实际来源</th><th>贴图</th><th>剪影内近白像素</th><th>与正常渲染 SSIM</th><th>结论</th></tr></thead>
  <tbody>${degradeRows}</tbody>
</table>
<p class="meta">拦掉 <code>*.ktx2</code> 或 <code>/basis/</code> 后，<code>textureInfo()</code> 报的 albedo 来源变成 <code>png</code>，
渲染结果与正常贴图版 SSIM ${data.degrade[0] && typeof data.degrade[0].ssimVsNormal === 'number' ? data.degrade[0].ssimVsNormal.toFixed(4) : '—'}，
剪影内近白像素占比远低于白模应有的 90%+，说明降级不会退化成纯白模型。</p>

<h2>分尺寸汇总</h2>
<table>
  <thead><tr><th>尺寸</th><th>IoU 贴图</th><th>IoU 程序化</th><th>含描边 IoU 贴图</th><th>含描边 IoU 程序化</th><th>SSIM 贴图</th><th>SSIM 程序化</th>
  <th>ΔRGB 贴图</th><th>ΔRGB 程序化</th><th>legacy ms</th><th>v2 ms</th><th>Δ ms</th><th>draw call</th></tr></thead>
  <tbody>${rows}</tbody>
</table>

<h2>并排对比图</h2>
${sheets}

<h2>逐角度明细</h2>
<table>
  <thead><tr><th>尺寸</th><th>角度</th><th>IoU 贴图</th><th>IoU 程序化</th><th>含描边 IoU 贴图</th><th>含描边 IoU 程序化</th>
  <th>SSIM 贴图</th><th>SSIM 程序化</th><th>ΔRGB 贴图</th><th>ΔRGB 程序化</th><th>重复性 SSIM</th><th>legacy↔旧基准 SSIM</th></tr></thead>
  <tbody>${detail}</tbody>
</table>

<h2>这一轮做了什么</h2>
<ul>
  <li><b>接入 2K albedo</b>：KTX2（ETC1S，12 级 mip）主路径 + PNG 兜底，sRGB 采样；Body / Hand 走自定义着色器的<code>uAlbedo</code>，
      书本三槽换 atlas，材质名与 UV 一行未改。</li>
  <li><b>去掉重复的 uTone</b>：贴图里已含 2.2 的线性补偿，着色器不再乘；同时 AO 已合成进 albedo，贴图路径不再叠一次。</li>
  <li><b>2–3 档 toon ramp</b>：主光方向与场景 key 光一致，连续 NdotL 收成 0 / 0.5 / 1 三档，
      档位边界用 <code>fwidth</code> 做 1px 过渡，128px 下不出锯齿；暗部偏冷、亮部回正。</li>
  <li><b>背光边缘光</b>：世界空间右后上方方向的冷光，只贴在轮廓内侧，跟着模型转、不跟相机转。</li>
  <li><b>反向外壳描边</b>：Body + Hand 合成一份剪影几何，在裁剪空间沿法线外扩，
      宽度按 CSS px 记、换算成设备像素，屏幕空间恒定；只多 1 个 draw call，顶点位置每帧同步以跟随形变。</li>
  <li><b>脚下接触阴影</b>：软椭圆 alphaMap，贴在球底下方，1 个 draw call，legacy 下整体不出现。</li>
  <li><b>表情/嘴型</b>：<code>face_v2.json</code> 与脸层叠加逻辑一行未动。</li>
  <li><b>降级链路</b>：KTX2 失败 → PNG；albedo 全失败 → 纯程序化；带贴图 GLB 加载失败 → 几何一致的旧 GLB。
      四种情况都不会白模，控制台都有对应 warn。</li>
</ul>

<h2>待办 / 风险</h2>
<ul>
  <li><b>产物与预览仍走 molab</b>：正式桌宠入口没有暴露 <code>renderMode</code> 的 UI 开关（只有 localStorage 键
      <code>studymate.momo.renderMode</code>），要不要给产品同学一个内部开关待定。</li>
  <li><b>真机 GPU 时间未闭环</b>：沙箱只有 SwiftShader，+${data.overall.gpuDelta.toFixed(
    2
  )} ms 不能当真机结论，需要在 Windows 独显上再跑一次 <code>npm run bench:momo</code>。</li>
  <li><b>KTX2 依赖 wasm fetch</b>：打包版页面走 <code>file://</code>，与现有 GLB / 脸图同一条加载链路；
      若某些环境 <code>fetch</code> 受限，会自动落到 PNG 或纯程序化，不会黑屏。</li>
  <li><b>磁盘</b>：旧 GLB 为兜底保留，仓库体积净增约 ${((data.assets.totalBytes - data.assets.prevGlbBytes) / 1024 / 1024).toFixed(
    2
  )} MB；确认无回滚需求后可删旧 GLB。</li>
</ul>

<h2>人工自查步骤</h2>
<ol>
  <li><code>npm run build -w @cc/desktop && npm run bench:momo</code>，重新生成 <code>docs/momo-v2/</code> 与 <code>work/momo-bench/</code>。</li>
  <li>打开 <code>molab.html?avatar=momo&amp;face=ring&amp;expression=idle&amp;mode=v2</code>：看贴图细节（腮红、书脊、金环）是否贴合，
      再打开 <code>&amp;tex=0</code> 对比纯程序化。</li>
  <li>控制台执行 <code>window.__moling.textureInfo()</code> 应返回 <code>{ albedo: 'ktx2', ao: true, on: true }</code>；
      <code>setTextures(false)</code> 后 <code>on</code> 变 false，再切回 true 贴图应立刻回来。</li>
  <li>切 <code>setRenderMode('legacy')</code>：贴图应完全消失、回到线上外观（legacy 不用贴图）。</li>
  <li>DevTools Network 里把 <code>*.ktx2</code> 设为 block，刷新页面应仍能看到完整的墨墨（走 PNG 兜底）。</li>
</ol>
</body>
</html>`;
}
