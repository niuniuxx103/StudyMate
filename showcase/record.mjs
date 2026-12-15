/* 零依赖录制：Chrome DevTools Protocol 逐帧截图 → ffmpeg 编码 1080p mp4。
 * 用法：
 *   node record.mjs                 # 录三模块 + 综合 + 预览
 *   node record.mjs pet             # 只录某个场景
 *   node record.mjs pet --seconds 2 --out out/test.mp4
 * 依赖：本机 Chrome、ffmpeg；不安装任何 npm 包。 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';

const CHROME = process.env.CHROME_BIN || '/opt/google/chrome/chrome';
const PORT = Number(process.env.CDP_PORT || 9333);
const FPS = Number(process.env.FPS || 25);
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const OUT_DIR = path.join(ROOT, 'out');
const PAGE = `file://${path.join(ROOT, 'index.html')}`;

const JOBS = [
  { scene: 'windows', file: '01-windows-18s.mp4' },
  { scene: 'pet', file: '02-pet-14s.mp4' },
  { scene: 'composite', file: '03-composite-42s.mp4' },
  { scene: 'background', file: '04-background-12s.mp4' }
];

const args = process.argv.slice(2);
const sceneFilter = args.filter((a) => !a.startsWith('--'));
const secondsArg = args.includes('--seconds') ? Number(args[args.indexOf('--seconds') + 1]) : null;
const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;

fs.mkdirSync(OUT_DIR, { recursive: true });
const profile = fs.mkdtempSync('/tmp/cc-record-');

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=1920,1080',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank'
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] }
);
chrome.stderr.on('data', () => {});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeout = 30000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function getWsUrl() {
  return waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    const json = await res.json();
    return json.webSocketDebuggerUrl;
  }, 20000, 'CDP');
}

async function newPage() {
  return waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
    const json = await res.json();
    return { id: json.id, ws: json.webSocketDebuggerUrl };
  }, 20000, 'page target');
}

async function closePage(id) {
  try {
    await fetch(`http://127.0.0.1:${PORT}/json/close/${id}`);
  } catch {
    /* ignore */
  }
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.events.has(msg.method)) {
        for (const fn of this.events.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, []);
    this.events.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() {
    this.ws.close();
  }
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true
  });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'evaluate failed');
  return res.result.value;
}

async function openPage(cdp, url) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false
  });
  await cdp.send('Page.navigate', { url });
  await cdp.send('Page.bringToFront').catch(() => {});
  await waitFor(() => evaluate(cdp, 'document.readyState === "complete"'), 20000, 'load');
  await waitFor(
    () => evaluate(cdp, 'window.__SHOWCASE_READY__ === true'),
    30000,
    'showcase ready'
  );
}

function ffmpegFor(outPath) {
  const ff = spawn(
    'ffmpeg',
    [
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(FPS),
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  );
  let err = '';
  ff.stderr.on('data', (d) => {
    err += d.toString();
    if (err.length > 8000) err = err.slice(-8000);
  });
  ff.on('exit', (code) => {
    if (code !== 0) console.error('ffmpeg failed', code, err.slice(-1200));
  });
  return ff;
}

async function record(scene, outPath, secondsOverride) {
  const page = await newPage();
  const cdp = new CDP(page.ws);
  await cdp.ready;
  const url = `${PAGE}?scene=${scene}&record=1&hud=0`;
  await openPage(cdp, url);
  const duration = await evaluate(cdp, 'window.__SHOWCASE__.duration');
  const total = secondsOverride || duration;
  const frames = Math.round(total * FPS);
  const ff = ffmpegFor(outPath);
  const started = Date.now();
  console.log(`[${scene}] ${frames} frames → ${path.basename(outPath)}`);

  for (let i = 0; i < frames; i += 1) {
    const t = i / FPS;
    // seek 内部同步完成 canvas 绘制与 DOM 样式；截图会强制合成一帧
    await evaluate(cdp, `window.__SHOWCASE__.seek(${t.toFixed(4)}); 1`);
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 94,
      fromSurface: true,
      captureBeyondViewport: false
    });
    const buf = Buffer.from(shot.data, 'base64');
    if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
    if (i % 30 === 0 || i === frames - 1) {
      const pct = (((i + 1) / frames) * 100).toFixed(1);
      process.stdout.write(`\r[${scene}] ${i + 1}/${frames} ${pct}%  ${((Date.now() - started) / 1000).toFixed(0)}s`);
    }
  }
  ff.stdin.end();
  await once(ff, 'exit');
  process.stdout.write('\n');
  cdp.close();
  await closePage(page.id);
}

try {
  await getWsUrl();
  const jobs = sceneFilter.length
    ? JOBS.filter((j) => sceneFilter.includes(j.scene))
    : JOBS;
  for (const job of jobs) {
    const outPath = outArg && jobs.length === 1 ? path.resolve(outArg) : path.join(OUT_DIR, job.file);
    await record(job.scene, outPath, secondsArg);
  }
} catch (err) {
  console.error('record failed:', err);
  process.exitCode = 1;
} finally {
  chrome.kill('SIGTERM');
  await sleep(400);
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
