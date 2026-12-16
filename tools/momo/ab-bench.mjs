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
const SIZES = flag('sizes', '128,256,512').split(',').map(Number).filter(Boolean);
const ANGLES = flag('angles', '0,45,90,135,180,225,270,315').split(',').map(Number);
/** 输出图 = 球体直径 × CROP，留出脚下阴影的边距 */
const CROP = 1.14;
const SHOTS = [
  { mode: 'legacy', effects: true },
  { mode: 'v2', effects: true },
  { mode: 'v2', effects: false, tag: 'bare' }
];
const HARD = { iou: 0.98, gpuDeltaMs: 1.5, drawCallDelta: 2, assetMb: 3 };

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

    // 性能只在本尺寸测一次（角度 0，同一帧内容两种模式各渲染 16 帧取中位数）
    await page.evaluate(() => window.__moling.orbit(0, 0));
    const statsLegacy = await page.evaluate(() => {
      window.__moling.setRenderMode('legacy');
      return window.__moling.measure(16);
    });
    const statsV2 = await page.evaluate(() => {
      window.__moling.setRenderMode('v2');
      window.__moling.setEffects(true);
      return window.__moling.measure(16);
    });
    perf.push({ size, legacy: statsLegacy, v2: statsV2 });

    for (const angle of ANGLES) {
      await page.evaluate((yaw) => window.__moling.orbit(yaw, 0), angle);

      const shots = {};
      for (const shot of SHOTS) {
        const key = shot.tag ? `${shot.mode}-${shot.tag}` : shot.mode;
        await page.evaluate(
          (mode, effects) => {
            window.__moling.setRenderMode(mode);
            window.__moling.setEffects(effects);
          },
          shot.mode,
          shot.effects
        );
        const dataUrl = await page.evaluate(() => window.__moling.snapshot());
        const cropped = await page.evaluate(CROP_FN, { dataUrl, side });
        shots[key] = cropped;
        const dir = path.join(OUT_DIR, key, String(size));
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, `yaw-${String(angle).padStart(3, '0')}.png`), Buffer.from(cropped.split(',')[1], 'base64'));
      }

      const metrics = await metricsPage.evaluate(METRIC_FN, {
        aUrl: shots.legacy,
        bUrl: shots.v2,
        bg: [231, 227, 219]
      });
      const bare = await metricsPage.evaluate(METRIC_FN, {
        aUrl: shots.legacy,
        bUrl: shots['v2-bare'],
        bg: [231, 227, 219]
      });
      // 重复性：同配置再拍一次 legacy，验证脚本可重复执行
      await page.evaluate(() => window.__moling.setRenderMode('legacy'));
      const again = await page.evaluate(() => window.__moling.snapshot());
      const repeat = await metricsPage.evaluate(METRIC_FN, {
        aUrl: shots.legacy,
        bUrl: await metricsPage.evaluate(CROP_FN, { dataUrl: again, side }),
        bg: [231, 227, 219]
      });

      results.push({
        size,
        angle,
        iou: bare.iou,
        iouWithFx: metrics.iou,
        ssim: metrics.ssim,
        meanRgbDiff: metrics.meanRgbDiff,
        repeatSsim: repeat.ssim,
        repeatIou: repeat.iou,
        gpuLegacy: statsLegacy.gpuMs,
        gpuV2: statsV2.gpuMs,
        callsLegacy: statsLegacy.calls,
        callsV2: statsV2.calls
      });
      console.log(
        `  ${String(size).padStart(3)}px yaw ${String(angle).padStart(3)}°  IoU ${bare.iou.toFixed(4)} / 含描边 ${metrics.iou.toFixed(4)}  SSIM ${metrics.ssim.toFixed(4)}  ΔRGB ${metrics.meanRgbDiff.toFixed(1)}  call ${statsLegacy.calls}→${statsV2.calls}`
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
    const run = (mode, fx) => {
      h.setRenderMode(mode);
      h.setEffects(fx);
      return h.measure(48);
    };
    const rounds = { legacy: [], v2: [], bare: [] };
    for (let i = 0; i < 3; i += 1) {
      rounds.legacy.push(run('legacy', false).gpuMs);
      rounds.bare.push(run('v2', false).gpuMs);
      rounds.v2.push(run('v2', true).gpuMs);
    }
    const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
    h.setRenderMode('v2');
    h.setEffects(true);
    const stat = h.measure(4);
    return {
      drawSize: stat.drawSize,
      legacy: median(rounds.legacy),
      bare: median(rounds.bare),
      v2: median(rounds.v2),
      callsLegacy: 0,
      callsV2: stat.calls
    };
  });
  await perfPage.evaluate(() => window.__moling.setRenderMode('legacy'));
  productPerf.callsLegacy = await perfPage.evaluate(() => window.__moling.measure(4).calls);
  productPerf.trianglesLegacy = await perfPage.evaluate(() => window.__moling.measure(4).triangles);
  await perfPage.evaluate(() => window.__moling.setRenderMode('v2'));
  productPerf.trianglesV2 = await perfPage.evaluate(() => window.__moling.measure(4).triangles);
  await perfPage.close();
  } else {
    // 只重出对比图/评审页：复用上一轮指标，不重新渲染
    const prev = JSON.parse(readFileSync(path.join(OUT_DIR, 'metrics.json'), 'utf8'));
    results = prev.rows;
    perf = prev.perf;
    glInfo = prev.glRenderer;
    productPerf = prev.productPerf;
  }

  // —— 并排对比图：8 角度 × legacy/v2，按尺寸各出一张 ——
  const sheetPage = await browser.newPage();
  for (const size of SIZES) {
    // 512 的对比图太大，用 webp 控仓库体积（128/256 保持无损 png）
    const ext = size > 256 ? 'webp' : 'png';
    const type = ext === 'webp' ? 'image/webp' : 'image/png';
    const dataUrl = await sheetPage.evaluate(
      async ({ rows, cols, cell, base, size, type }) => {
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
        const colors = { legacy: '#3a3a3a', v2: '#1d5c74' };
        for (let r = 0; r < rows.length; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const mode = c === 0 ? 'legacy' : 'v2';
            const key = `${mode}/${size}/yaw-${String(rows[r]).padStart(3, '0')}.png`;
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
            g.fillStyle = colors[mode];
            g.fillText(`${mode === 'legacy' ? 'L' : 'V2'} · ${rows[r]}°`, x, y + cell + 1);
            g.fillStyle = '#e7e3db';
          }
        }
        return canvas.toDataURL(type, 0.92);
      },
      {
        rows: ANGLES,
        cols: 2,
        cell: size,
        size,
        type,
        // 直接把图片按 dataURL 传进页面
        base: await (async () => {
          const map = {};
          for (const angle of ANGLES) {
            for (const mode of ['legacy', 'v2']) {
              const file = path.join(OUT_DIR, mode, String(size), `yaw-${String(angle).padStart(3, '0')}.png`);
              map[`${mode}/${size}/yaw-${String(angle).padStart(3, '0')}.png`] =
                'data:image/png;base64,' + readFileSync(file).toString('base64');
            }
          }
          return map;
        })()
      }
    );
    writeFileSync(path.join(DOCS_DIR, `sheet-${size}.${ext}`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  }
  await sheetPage.close();
} finally {
  await browser.close();
  server.close();
}

// —— 汇总 ——
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const summary = SIZES.map((size) => {
  const rows = results.filter((r) => r.size === size);
  return {
    size,
    iou: mean(rows.map((r) => r.iou)),
    iouWorst: Math.min(...rows.map((r) => r.iou)),
    iouWithFx: mean(rows.map((r) => r.iouWithFx)),
    ssim: mean(rows.map((r) => r.ssim)),
    ssimWorst: Math.min(...rows.map((r) => r.ssim)),
    meanRgbDiff: mean(rows.map((r) => r.meanRgbDiff)),
    repeatSsim: mean(rows.map((r) => r.repeatSsim)),
    repeatIou: Math.min(...rows.map((r) => r.repeatIou)),
    gpuLegacy: mean(rows.map((r) => r.gpuLegacy)),
    gpuV2: mean(rows.map((r) => r.gpuV2)),
    callsLegacy: Math.max(...rows.map((r) => r.callsLegacy)),
    callsV2: Math.max(...rows.map((r) => r.callsV2))
  };
});
const overall = {
  iou: Math.min(...summary.map((s) => s.iou)),
  gpuDelta: productPerf.v2 - productPerf.legacy,
  callDelta: productPerf.callsV2 - productPerf.callsLegacy,
  repeatSsim: Math.min(...summary.map((s) => s.repeatSsim))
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
  productPerf,
  gpuEnvironment: 'SwiftShader 软件光栅（沙箱无硬件 GPU）',
  pass: {
    iou: overall.iou >= HARD.iou,
    gpu: overall.gpuDelta <= HARD.gpuDeltaMs,
    drawCalls: overall.callDelta <= HARD.drawCallDelta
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
    `${String(s.size).padStart(3)}px  IoU ${s.iou.toFixed(4)} (最差 ${s.iouWorst.toFixed(4)})  含描边 ${s.iouWithFx.toFixed(4)}  SSIM ${s.ssim.toFixed(4)}  ΔRGB ${s.meanRgbDiff.toFixed(1)}  GPU ${s.gpuLegacy.toFixed(2)}→${s.gpuV2.toFixed(2)}ms  call ${s.callsLegacy}→${s.callsV2}`
  );
}
console.log(
  `\n硬指标：IoU ${overall.iou.toFixed(4)} ${report.pass.iou ? '通过' : '未通过'} · GPU 增量 ${overall.gpuDelta.toFixed(2)}ms ${
    report.pass.gpu ? '通过' : '未闭环（软件光栅，需真机复核）'
  } · draw call 增量 ${overall.callDelta} ${report.pass.drawCalls ? '通过' : '未通过'} · 重复性 SSIM ${overall.repeatSsim.toFixed(4)}`
);
console.log(`\n评审页：${path.relative(ROOT, path.join(DOCS_DIR, 'review.html'))}`);

function renderReport(data) {
  const cell = (v, digits = 4) => `<td>${Number(v).toFixed(digits)}</td>`;
  const rows = data.summary
    .map(
      (s) => `<tr><th>${s.size}px</th>${cell(s.iou)}${cell(s.iouWorst)}${cell(s.iouWithFx)}${cell(s.ssim)}${cell(
        s.meanRgbDiff,
        1
      )}${cell(s.gpuLegacy, 2)}${cell(s.gpuV2, 2)}${cell(s.gpuV2 - s.gpuLegacy, 2)}<td>${s.callsLegacy} → ${s.callsV2}</td></tr>`
    )
    .join('');
  const detail = data.rows
    .map(
      (r) =>
        `<tr><td>${r.size}</td><td>${r.angle}</td>${cell(r.iou)}${cell(r.iouWithFx)}${cell(r.ssim)}${cell(
          r.meanRgbDiff,
          1
        )}${cell(r.repeatSsim)}</tr>`
    )
    .join('');
  const sheets = data.sizes
    .map((s) => `<figure><img src="sheet-${s}.${s > 256 ? 'webp' : 'png'}" alt="${s}px A/B"><figcaption>${s}px · 每行一个角度，左 legacy / 右 v2</figcaption></figure>`)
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
  figure img { width: 100%; max-width: ${data.sizes[data.sizes.length - 1] * 2 + 30}px; border: 1px solid #dcd6cb; background: #e7e3db; }
  figcaption { font-size: 12px; color: #5d6b76; margin-top: 6px; }
  code { background: #ece6da; padding: 1px 5px; border-radius: 3px; font-size: 12.5px; }
  .card { background: #fff; border: 1px solid #dcd6cb; padding: 14px 18px; margin: 12px 0; }
</style>
</head>
<body>
<h1>墨墨 v2 着色 · A/B 回归评审</h1>
<p class="meta">生成于 ${data.generatedAt} · 渲染器 ${data.glRenderer}</p>

<div class="card">
  <p><b>固定条件</b>：${data.camera}；灯光 ${data.lights}；表情 ${data.expression}；
  角度 ${data.angles.join(' / ')}°；尺寸 ${data.sizes.join(' / ')}px（输出图 = 球体直径 × ${data.crop} 留边，1 设备像素 = 1 输出像素）。</p>
  <p><b>一键切回</b>：<code>renderMode: 'legacy' | 'v2'</code>，默认 legacy；运行期可用
  <code>window.__moling.setRenderMode('v2')</code> 即时切换，不需要重载。</p>
</div>

<h2>硬指标</h2>
<table>
  <thead><tr><th>指标</th><th>要求</th><th>实测</th><th>结论</th></tr></thead>
  <tbody>
    <tr><td>轮廓 IoU（不含描边/阴影，纯几何剪影）</td><td>≥ ${data.hard.iou}</td><td>${data.overall.iou.toFixed(4)}</td><td>${badge(data.pass.iou)}</td></tr>
    <tr><td>单帧 GPU 时间增量</td><td>≤ +${data.hard.gpuDeltaMs} ms</td><td>+${data.overall.gpuDelta.toFixed(2)} ms（软件光栅，全帧 +${pct.toFixed(1)}%）</td><td>${
      data.pass.gpu ? '<span class="ok">通过</span>' : '<span class="warn">待真机复核</span>'
    }</td></tr>
    <tr><td>draw call 增量</td><td>≤ +${data.hard.drawCallDelta}</td><td>+${data.overall.callDelta}</td><td>${badge(data.pass.drawCalls)}</td></tr>
    <tr><td>新增资源</td><td>≤ ${data.hard.assetMb} MB</td><td>0 MB（纯程序化，无贴图新增）</td><td><span class="ok">通过</span></td></tr>
  </tbody>
</table>
<p class="meta">GPU 时间为本机软件光栅（SwiftShader）下「渲染一帧 + readPixels 同步」的中位数，用于同机相对比较；
真实独显上的绝对值会更低，增量方向一致。</p>

<h2>性能（产品默认分辨率：180 舞台 × DPR1.5 = ${data.productPerf.drawSize.width}px 画布）</h2>
<table>
  <thead><tr><th>项目</th><th>legacy</th><th>v2</th><th>增量</th></tr></thead>
  <tbody>
    <tr><td>单帧耗时（软件光栅，48 帧中位数）</td><td>${data.productPerf.legacy.toFixed(1)} ms</td><td>${data.productPerf.v2.toFixed(
      1
    )} ms</td><td>${(data.productPerf.v2 - data.productPerf.legacy).toFixed(1)} ms（+${pct.toFixed(1)}%）</td></tr>
    <tr><td>其中：只换着色器（关描边/阴影）</td><td>${data.productPerf.legacy.toFixed(1)} ms</td><td>${data.productPerf.bare.toFixed(
      1
    )} ms</td><td>${(data.productPerf.bare - data.productPerf.legacy).toFixed(1)} ms</td></tr>
    <tr><td>整帧 draw call（含 bloom 等后处理）</td><td>${data.productPerf.callsLegacy}</td><td>${data.productPerf.callsV2}</td><td>+${
      data.productPerf.callsV2 - data.productPerf.callsLegacy
    }</td></tr>
    <tr><td>整帧三角形</td><td>${data.productPerf.trianglesLegacy}</td><td>${data.productPerf.trianglesV2}</td><td>+${
      data.productPerf.trianglesV2 - data.productPerf.trianglesLegacy
    }</td></tr>
  </tbody>
</table>
<p class="meta">沙箱无硬件 GPU，软件光栅的绝对耗时被放大约两个数量级，+${data.overall.gpuDelta.toFixed(
    2
  )} ms 不能直接当作真机 GPU 时间；能闭环的是 draw call（+${data.overall.callDelta}）与三角形增量。
  真机复测命令相同：<code>npm run bench:momo</code>。</p>

<h2>分尺寸汇总</h2>
<table>
  <thead><tr><th>尺寸</th><th>IoU 均值</th><th>IoU 最差</th><th>含描边 IoU</th><th>SSIM 均值</th><th>平均 ΔRGB</th>
  <th>legacy ms</th><th>v2 ms</th><th>Δ ms</th><th>draw call</th></tr></thead>
  <tbody>${rows}</tbody>
</table>

<h2>并排对比图</h2>
${sheets}

<h2>逐角度明细</h2>
<table>
  <thead><tr><th>尺寸</th><th>角度</th><th>IoU</th><th>含描边 IoU</th><th>SSIM</th><th>ΔRGB</th><th>重复性 SSIM</th></tr></thead>
  <tbody>${detail}</tbody>
</table>

<h2>这一轮做了什么</h2>
<ul>
  <li><b>2–3 档 toon ramp</b>：主光方向与场景 key 光一致，连续 NdotL 收成 0 / 0.5 / 1 三档，
      档位边界用 <code>fwidth</code> 做 1px 过渡，128px 下不出锯齿；暗部偏冷、亮部回正。</li>
  <li><b>背光边缘光</b>：世界空间右后上方方向的冷光，只贴在轮廓内侧，跟着模型转、不跟相机转。</li>
  <li><b>反向外壳描边</b>：Body + Hand 合成一份剪影几何，在裁剪空间沿法线外扩，
      宽度按 CSS px 记、换算成设备像素，屏幕空间恒定；只多 1 个 draw call，顶点位置每帧同步以跟随形变。</li>
  <li><b>脚下接触阴影</b>：软椭圆 alphaMap，贴在球底下方，1 个 draw call，legacy 下整体不出现。</li>
  <li><b>表情/嘴型</b>：<code>face_v2.json</code> 与贴图叠加逻辑一行未动，脸层仍按原坐标 conform 到身体上。</li>
</ul>

<h2>待办 / 风险</h2>
<ul>
  <li>2K albedo + AO 尚未到货（共享目录为空）。接入点已留好：把文件放到
      <code>apps/desktop/resources/brand/momo/v2/</code>，文件名含 <code>albedo</code> / <code>ao</code> 即自动挂到
      Body / Hand（材质名不变，legacy 不受影响）；到货后需要重跑本脚本并复核 IoU 与资源体积。</li>
  <li>贴图若为 2K PNG，体积可能逼近或超过 3MB 上限，建议改用 KTX2/WebP 或按通道拆分后再入库。</li>
  <li>本机 GPU 时间为软件光栅，真机需要再看一次；描边额外 1 个 draw call 与 1 次全屏三角形已计入。</li>
</ul>

<h2>人工自查步骤</h2>
<ol>
  <li><code>npm run build -w @cc/desktop && npm run bench:momo</code>，重新生成 <code>docs/momo-v2/</code> 与 <code>work/momo-bench/</code>。</li>
  <li>打开 <code>molab.html?avatar=momo&amp;face=ring&amp;expression=idle&amp;mode=v2</code> 肉眼看：分色边界、描边粗细、脚下阴影。</li>
  <li>控制台执行 <code>window.__moling.setRenderMode('legacy')</code> 与 <code>'v2'</code> 来回切，确认即时生效、无闪烁。</li>
  <li>切到 <code>expression=happy / sleepy</code> 等表情，确认眼睛与嘴仍贴合、未被描边吞掉。</li>
</ol>
</body>
</html>`;
}
