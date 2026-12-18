/**
 * 墨墨眼睛三档（A 原版 / B 轻度 / C 重度）定机位截图 + 数值对比。
 *
 * 固定条件：同一台相机（透视 30°、球体 117 CSS px）、同一组灯光、同一表情（idle + ring），
 * 只切「眼睛增强档」，其余输入完全一致；A 档走的是 v3 的那条着色路径（程序化重绘默认关闭）。
 *
 * 输出（默认 work/momo-eye/）：
 *   render/{A,D,E}-{size}.png   整球定机位图（--levels 指定）
 *   render/proc-{size}.png      可选程序化重绘（对照用，不是默认渲染）
 *   eye-levels.json             每档的渲染耗时 / draw call / 三角形
 *
 * 跑法：npm run build -w @cc/desktop && node tools/momo/eye-bench.mjs --size 1024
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
  '/usr/bin/chromium'
].filter(Boolean);
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SIZE = Number(flag('size', '1024'));
const VIEWPORT = Number(flag('viewport', '360'));
const OUT = path.resolve(ROOT, flag('out', 'work/momo-eye'));
/** 输出图 = 球体直径 × CROP（留边），与 ab-bench 同口径 */
const CROP = 1.0;
/** 要渲染的眼睛档；--levels A,F,G,H 可只跑需要的档 */
const LEVELS = flag('levels', 'A,F,G,H').split(',').map((v) => v.trim().toUpperCase()).filter(Boolean);
/** 要渲染的表情（每个表情各出一张，脸层由 FACE_BY_EXPR 决定）；--expr idle,thinking,error */
const EXPRS = flag('expr', 'idle')
  .split(',')
  .map((v) => v.trim())
  .filter(Boolean);

if (!existsSync(path.join(RENDERER_OUT, 'molab.html'))) {
  console.error('缺少 apps/desktop/out/renderer/molab.html，请先 npm run build -w @cc/desktop');
  process.exit(1);
}
const executablePath = CHROME_CANDIDATES.find((c) => existsSync(c));
if (!executablePath) {
  console.error('没有找到 Chrome/Chromium，请设置 CHROME_PATH');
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
  '.woff2': 'font/woff2'
};
const server = await new Promise((resolve) => {
  const s = createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(RENDERER_OUT, url);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  s.listen(0, '127.0.0.1', () => resolve(s));
});
const origin = `http://127.0.0.1:${server.address().port}`;

const CROP_FN = async ({ dataUrl, side }) => {
  const img = new Image();
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = rej;
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const g = canvas.getContext('2d');
  g.drawImage(img, Math.round((img.width - side) / 2), Math.round((img.height - side) / 2), side, side, 0, 0, side, side);
  return canvas.toDataURL('image/png');
};

mkdirSync(path.join(OUT, 'render'), { recursive: true });
const browser = await puppeteer.launch({
  executablePath,
  headless: 'new',
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader']
});
const ballPx = Math.round(SIZE / CROP);
const report = { size: SIZE, viewport: VIEWPORT, ballPx, glRenderer: '', levels: {}, shots: {} };
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('[page]', String(err).slice(0, 300)));
  await page.setViewport({ width: VIEWPORT, height: VIEWPORT, deviceScaleFactor: 1 });
  await page.goto(
    `${origin}/molab.html?avatar=momo&face=ring&expression=idle&bg=clear&still=1&size=${ballPx}&mode=v2`,
    { waitUntil: 'load', timeout: 120000 }
  );
  await page.waitForFunction(() => window.__molabReady === true, { timeout: 120000 });
  // GLB / 脸层贴图是异步加载的：不等 ready() 会拍到空场景（A 档曾经拍到全透明）
  await page.evaluate(async () => {
    await window.__moling.ready();
    window.__moling.motion(false);
  });
  await page.waitForFunction(
    () => {
      const s = window.__moling.measure(1);
      return s.triangles > 1000;
    },
    { timeout: 120000, polling: 500 }
  );
  const renderLevel = async (level, expression) => {
    await page.evaluate(
      ({ lv, ex }) => {
        window.__moling.setRenderMode('v2');
        window.__moling.setTextures(true);
        window.__moling.setEyeProcedural(false);
        window.__moling.setEyeLevel(lv);
        window.__moling.setExpression(ex);
        window.__moling.orbit(0, 0);
      },
      { lv: level, ex: expression }
    );
    // 表情切换有嘴型过渡，等一拍再拍，避免拍到中间态
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => window.__moling.motion(false));
    const stat = await page.evaluate(() => window.__moling.measure(2));
    const dataUrl = await page.evaluate(() => window.__moling.snapshot());
    const cropped = await page.evaluate(CROP_FN, { dataUrl, side: SIZE });
    const name = `${level}-${expression}-${SIZE}.png`;
    writeFileSync(path.join(OUT, 'render', name), Buffer.from(cropped.split(',')[1], 'base64'));
    if (expression === 'idle') {
      // 兼容旧报告脚本的单表情文件名
      writeFileSync(path.join(OUT, 'render', `${level}-${SIZE}.png`), Buffer.from(cropped.split(',')[1], 'base64'));
    }
    report.levels[`${level}@${expression}`] = {
      gpuMs: stat.gpuMs,
      calls: stat.calls,
      triangles: stat.triangles,
      drawSize: stat.drawSize
    };
    console.log(
      `  ${level}@${expression}  gpu ${stat.gpuMs.toFixed(1)}ms  call ${stat.calls}  tri ${stat.triangles}  ${stat.drawSize.width}px`
    );
  };
  for (const expression of EXPRS) for (const level of LEVELS) await renderLevel(level, expression);
  // 可选程序化路径（默认关闭，这里只证明它还在）
  await page.evaluate(() => {
    window.__moling.setEyeLevel('B');
    window.__moling.setEyeProcedural(true);
  });
  const procStat = await page.evaluate(() => window.__moling.measure(2));
  const procUrl = await page.evaluate(() => window.__moling.snapshot());
  const procCrop = await page.evaluate(CROP_FN, { dataUrl: procUrl, side: SIZE });
  writeFileSync(path.join(OUT, 'render', `proc-${SIZE}.png`), Buffer.from(procCrop.split(',')[1], 'base64'));
  report.levels.proc = { gpuMs: procStat.gpuMs, calls: procStat.calls, triangles: procStat.triangles };
  report.procEnabled = await page.evaluate(() => window.__moling.eyeProcedural());
  report.eyeLevelAfter = await page.evaluate(() => window.__moling.eyeLevel());
  report.glRenderer = await page.evaluate(() => {
    const gl = document.querySelector('canvas').getContext('webgl2');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  });
  await page.close();
} finally {
  await browser.close();
  server.close();
}
writeFileSync(path.join(OUT, `eye-levels-${SIZE}.json`), JSON.stringify(report, null, 2));
console.log(`\n渲染器 ${report.glRenderer}\n输出 ${path.relative(ROOT, OUT)}/render/`);
