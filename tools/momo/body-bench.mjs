/**
 * 墨墨身体质感定机位截图：A 现行 / B 轻度 / C 明显 三档，可选「关贴图」做来源隔离。
 *
 * 与 eye-bench 同机位同灯光同表情，只切身体着色档位与贴图开关。
 * 跑法：npm run build -w @cc/desktop && node tools/momo/body-bench.mjs --size 234 --viewport 140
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
const SIZE = Number(flag('size', '234'));
const VIEWPORT = Number(flag('viewport', '140'));
const OUT = path.resolve(ROOT, flag('out', 'work/momo-body/bench'));
const LEVELS = flag('levels', 'A,B,C')
  .split(',')
  .map((v) => v.trim().toUpperCase())
  .filter(Boolean);
const TEX = flag('textures', '1') !== '0';
const EXPR = flag('expr', 'idle');
const MODE = flag('mode', 'v2');
const TAG = flag('tag', '');
const ROUNDS = Math.max(1, Number(flag('rounds', '1')) || 1);
const FRAMES = Math.max(1, Number(flag('frames', '2')) || 2);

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
const report = { size: SIZE, viewport: VIEWPORT, textures: TEX, expr: EXPR, levels: {}, glRenderer: '' };
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('[page]', String(err).slice(0, 300)));
  await page.setViewport({ width: VIEWPORT, height: VIEWPORT, deviceScaleFactor: 1 });
  await page.goto(
    `${origin}/molab.html?avatar=momo&face=ring&expression=${EXPR}&bg=clear&still=1&size=${SIZE}&mode=v2`,
    { waitUntil: 'load', timeout: 120000 }
  );
  await page.waitForFunction(() => window.__molabReady === true, { timeout: 120000 });
  await page.evaluate(async () => {
    await window.__moling.ready();
    window.__moling.motion(false);
  });
  await page.waitForFunction(() => window.__moling.measure(1).triangles > 1000, { timeout: 120000, polling: 500 });
  for (const level of LEVELS) {
    await page.evaluate(
      ({ lv, tex, ex, mode }) => {
        window.__moling.setRenderMode(mode);
        window.__moling.setTextures(tex);
        window.__moling.setEyeProcedural(false);
        window.__moling.setEyeLevel('A');
        window.__moling.setBodyLevel?.(lv);
        window.__moling.setExpression(ex);
        window.__moling.orbit(0, 0);
      },
      { lv: level, tex: TEX, ex: EXPR, mode: MODE }
    );
    await new Promise((r) => setTimeout(r, 400));
    await page.evaluate(() => window.__moling.motion(false));
    const samples = [];
    for (let r = 0; r < ROUNDS; r += 1) {
      samples.push((await page.evaluate((n) => window.__moling.measure(n), FRAMES)).gpuMs);
    }
    const stat = await page.evaluate((n) => window.__moling.measure(n), FRAMES);
    samples.sort((a, b) => a - b);
    stat.gpuMs = samples[Math.floor(samples.length / 2)];
    const dataUrl = await page.evaluate(() => window.__moling.snapshot());
    const cropped = await page.evaluate(CROP_FN, { dataUrl, side: SIZE });
    const name = `body-${MODE === 'legacy' ? 'L' : level}${TEX ? '' : '-notex'}${TAG ? '-' + TAG : ''}-${SIZE}.png`;
    writeFileSync(path.join(OUT, 'render', name), Buffer.from(cropped.split(',')[1], 'base64'));
    report.levels[`${MODE}:${level}`] = { gpuMs: stat.gpuMs, calls: stat.calls, triangles: stat.triangles, file: name };
    console.log(`  ${MODE}:${level} tex=${TEX}  gpu ${stat.gpuMs.toFixed(1)}ms  call ${stat.calls}  tri ${stat.triangles}  ${name}`);
  }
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
writeFileSync(path.join(OUT, `body-${SIZE}${TEX ? '' : '-notex'}${TAG ? '-' + TAG : ''}.json`), JSON.stringify(report, null, 2));
console.log(`\n渲染器 ${report.glRenderer}\n输出 ${path.relative(ROOT, OUT)}/render/`);
