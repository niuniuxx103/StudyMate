/**
 * 逐帧渲染 + 编码。
 *
 *   node render/render.mjs --module=floats --mode=full --fps=30
 *   node render/render.mjs --module=hero   --mode=transparent --fps=30
 *
 * 画面完全由 window.__stage.seek(t) 决定，因此同一份工程可以在本机（有 GPU）
 * 用更高帧率重跑，得到与这里逐帧一致的成片。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const args = new Map(
  process.argv.slice(2).map((raw) => {
    const [k, v] = raw.replace(/^--/, '').split('=');
    return [k, v ?? '1'];
  })
);

const moduleId = args.get('module') || 'floats';
const mode = args.get('mode') || 'full';
const fps = Number(args.get('fps') || 30);
const from = Number(args.get('from') || 0);
const to = args.get('to') ? Number(args.get('to')) : null;
const avatar = args.get('avatar') || 'momo';
const base = args.get('url') || 'http://127.0.0.1:5273/';
const outDir = path.resolve(args.get('outdir') || 'out');
const suffix = args.get('suffix') || '';
const CHROME = process.env.CHROME_PATH || '/opt/google/chrome/chrome';

const DUR = { floats: 20000, pet: 16000, hero: 40000 };
const duration = to ? Math.min(to, DUR[moduleId]) : DUR[moduleId];
const ext = mode === 'transparent' ? 'webm' : 'mp4';
const file = path.join(outDir, `${moduleId}-${mode}${suffix}.${ext}`);
fs.mkdirSync(outDir, { recursive: true });

const total = Math.round(((duration - from) / 1000) * fps);

const ffmpegArgs =
  mode === 'transparent'
    ? [
        '-y',
        '-f', 'image2pipe',
        '-framerate', String(fps),
        '-i', '-',
        '-c:v', 'libvpx-vp9',
        '-pix_fmt', 'yuva420p',
        '-b:v', '0',
        '-crf', '26',
        '-row-mt', '1',
        '-deadline', 'good',
        '-cpu-used', '3',
        '-auto-alt-ref', '0',
        file
      ]
    : [
        '-y',
        '-f', 'image2pipe',
        '-framerate', String(fps),
        '-i', '-',
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '17',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        file
      ];

const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
let ffErr = '';
ff.stderr.on('data', (d) => {
  ffErr += d.toString();
  if (ffErr.length > 8000) ffErr = ffErr.slice(-4000);
});
const ffDone = new Promise((resolve, reject) => {
  ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}\n${ffErr.slice(-1500)}`))));
});

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--hide-scrollbars',
    '--disable-lcd-text',
    '--font-render-hinting=none'
  ],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
page.on('pageerror', (err) => console.error('[pageerror]', err.message));
await page.goto(`${base}?module=${moduleId}&mode=${mode}&capture=1&avatar=${avatar}`, {
  waitUntil: 'networkidle0',
  timeout: 90000
});
await page.waitForFunction('window.__stageReady === true', { timeout: 90000 });
await page.evaluate(() => window.__stage.renderAt(0));

const started = Date.now();
for (let i = 0; i < total; i += 1) {
  const t = from + (i * 1000) / fps;
  await page.evaluate((ms) => window.__stage.seek(ms), t);
  const buf = await page.screenshot({
    type: mode === 'transparent' ? 'png' : 'jpeg',
    quality: 92,
    omitBackground: mode === 'transparent',
    optimizeForSpeed: mode !== 'transparent'
  });
  if (!ff.stdin.write(buf)) {
    await new Promise((resolve) => ff.stdin.once('drain', resolve));
  }
  if (i % 30 === 0 || i === total - 1) {
    const elapsed = (Date.now() - started) / 1000;
    const rate = (i + 1) / elapsed;
    const left = (total - i - 1) / Math.max(0.01, rate);
    console.log(
      `${moduleId}/${mode} ${i + 1}/${total}  ${rate.toFixed(2)} fps  eta ${Math.round(left / 60)}m${Math.round(left % 60)}s`
    );
  }
}
ff.stdin.end();
await ffDone;
await browser.close();
const size = fs.statSync(file).size;
console.log(`done ${file} ${(size / 1024 / 1024).toFixed(1)}MB in ${Math.round((Date.now() - started) / 60000)}min`);
