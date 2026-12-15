#!/usr/bin/env node
/**
 * 无依赖录屏：静态服务 + Chrome DevTools Protocol 逐帧截图 → ffmpeg。
 * 不使用 npm install，不跑产品构建。
 *
 *   node tools/render.mjs --scene floats
 *   node tools/render.mjs --all
 *   node tools/render.mjs --scene full --fps 30 --out out/combined-40s.mp4
 *
 * 页面必须支持 window.Stage.seek(t)；每帧渲染与实时时钟无关。
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '../../..');
const SHOWCASE = resolve(__dirname, '..');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg.startsWith('--')) {
    const [key, value] = arg.slice(2).split('=');
    args.set(key, value ?? '1');
  }
}

const fps = Number(args.get('fps') || 30);
const width = 1920;
const height = 1080;
const chromePath = process.env.CHROME_PATH || '/opt/google/chrome/chrome';
const port = Number(args.get('port') || 9321);
const httpPort = Number(args.get('http-port') || 4178);
const scene = args.get('scene') || 'floats';
const all = args.has('all');
const stills = args.get('stills');

const SCENES = [
  { id: 'floats', duration: 18, out: 'floats-loop.mp4' },
  { id: 'pet', duration: 14, out: 'pet-loop.mp4' },
  { id: 'space', duration: 12, out: 'space-loop.mp4' },
  { id: 'full', duration: 40, out: 'combined-40s.mp4' }
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

function startServer() {
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = resolve(join(ROOT, url));
    if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolvePromise) => {
    server.listen(httpPort, '127.0.0.1', () => resolvePromise(server));
  });
}

async function waitForJson(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {
      /* 浏览器还没起 */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timeout waiting for ${url}`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (pending) {
          this.pending.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message));
          else pending.resolve(message.result);
        }
      } else if (message.method) {
        const handlers = this.events.get(message.method) || [];
        for (const handler of handlers) handler(message.params);
      }
    });
  }

  send(method, params = {}) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method) {
    return new Promise((resolvePromise) => {
      const handler = (params) => {
        const list = this.events.get(method) || [];
        this.events.set(
          method,
          list.filter((item) => item !== handler)
        );
        resolvePromise(params);
      };
      const list = this.events.get(method) || [];
      list.push(handler);
      this.events.set(method, list);
    });
  }
}

async function connectPage() {
  const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((target) => target.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolvePromise, reject) => {
    ws.addEventListener('open', resolvePromise, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return new Cdp(ws);
}

async function preparePage(cdp, sceneId) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  });
  const loaded = cdp.once('Page.loadEventFired');
  const url = `http://127.0.0.1:${httpPort}/showcase/pet-stage/index.html?scene=${sceneId}&capture=1&t=0`;
  await cdp.send('Page.navigate', { url });
  await loaded;
  for (let i = 0; i < 100; i += 1) {
    const result = await cdp.send('Runtime.evaluate', {
      expression: 'Boolean(window.Stage && document.fonts && document.fonts.status)',
      returnByValue: true
    });
    if (result.result.value) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await cdp.send('Runtime.evaluate', {
    expression: `document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 600)))`,
    awaitPromise: true
  });
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'evaluate failed');
  }
  return result.result.value;
}

async function captureFrame(cdp) {
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 93,
    fromSurface: true,
    captureBeyondViewport: false,
    optimizeForSpeed: true
  });
  return Buffer.from(shot.data, 'base64');
}

async function recordScene(cdp, item) {
  const limit = Number(args.get('seconds') || 0);
  const duration = limit > 0 ? Math.min(limit, item.duration) : item.duration;
  const total = Math.round(duration * fps);
  const output = resolve(SHOWCASE, 'out', args.get('out') || item.out);
  mkdirSync(resolve(SHOWCASE, 'out'), { recursive: true });
  console.log(`\n[${item.id}] ${total} frames @ ${fps}fps → ${output}`);
  await preparePage(cdp, item.id);

  await new Promise((resolvePromise, reject) => {
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-framerate',
        String(fps),
        '-i',
        '-',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '18',
        '-vf',
        'scale=in_range=full:out_range=tv,format=yuv420p',
        '-color_range',
        'tv',
        '-movflags',
        '+faststart',
        output
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] }
    );
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => (code === 0 ? resolvePromise(output) : reject(new Error(`ffmpeg exited ${code}`))));
    ffmpeg.stdin.on('error', () => {});

    (async () => {
      const started = Date.now();
      for (let i = 0; i < total; i += 1) {
        const t = i / fps;
        await evaluate(
          cdp,
          `window.Stage.seek(${t.toFixed(4)}); new Promise((r) => requestAnimationFrame(() => r(true)))`
        );
        const frame = await captureFrame(cdp);
        if (!ffmpeg.stdin.write(frame)) {
          await new Promise((r) => ffmpeg.stdin.once('drain', r));
        }
        if (i % 30 === 0 || i === total - 1) {
          const elapsed = ((Date.now() - started) / 1000).toFixed(1);
          const rate = ((i + 1) / Math.max(0.001, Number(elapsed))).toFixed(1);
          process.stdout.write(`\r  frame ${String(i + 1).padStart(4)}/${total}  ${elapsed}s  ${rate}fps`);
        }
      }
      process.stdout.write('\n');
      ffmpeg.stdin.end();
    })().catch((error) => {
      ffmpeg.kill('SIGKILL');
      reject(error);
    });
  });
  console.log(`  done: ${output}`);
}

async function captureStills(cdp, times) {
  await preparePage(cdp, scene);
  mkdirSync(resolve(SHOWCASE, 'out'), { recursive: true });
  for (const item of times) {
    await evaluate(
      cdp,
      `window.Stage.seek(${item.t}); new Promise((r) => requestAnimationFrame(() => r(true)))`
    );
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false
    });
    const file = resolve(SHOWCASE, 'out', item.name);
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    console.log(`still: ${file}`);
  }
}

async function main() {
  const server = await startServer();
  const userDataDir = join(tmpdir(), `studymate-stage-${process.pid}`);
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--force-device-scale-factor=1',
      `--window-size=${width},${height}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--allow-file-access-from-files',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] }
  );

  try {
    const cdp = await connectPage();
    if (stills) {
      const times = stills.split(',').map((entry) => {
        const [name, t] = entry.split(':');
        return { name: `${name}.png`, t: Number(t) };
      });
      await captureStills(cdp, times);
      return;
    }

    const list = all ? SCENES : SCENES.filter((item) => item.id === scene);
    if (!list.length) throw new Error(`unknown scene: ${scene}`);
    for (const item of list) {
      await recordScene(cdp, item);
    }
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
