// 逐帧渲染：静态服务 + Chrome CDP 截图 + ffmpeg 编码
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';

const run = promisify(execFile);
const ROOT = '/workspace/StudyMate-qgohtb52/film';
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const PORT = parseInt(args.port || '8099', 10);
const MODE = args.mode || 'main';
const FROM = args.from != null ? parseFloat(args.from) : null;
const TO = args.to != null ? parseFloat(args.to) : null;
const STILLS = args.stills ? args.stills.split(',').map(Number) : null;
const OUT = args.out || path.join(ROOT, 'out/frames-' + MODE);

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.jpg': 'image/jpeg' };

const server = http.createServer(async (req, res) => {
  try {
    const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    const buf = await fs.readFile(p);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    res.end(buf);
  } catch {
    res.writeHead(404).end('nope');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars',
    '--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text',
    '--window-size=1920,1080', '--allow-file-access-from-files'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') console.log('[page]', m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`http://127.0.0.1:${PORT}/src/index.html?mode=${MODE}`, { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__ready === true', { timeout: 120000 });
const dur = await page.evaluate(() => window.__duration);
console.log(`mode=${MODE} duration=${dur.toFixed(2)}s (${Math.floor(dur / 60)}:${String(Math.round(dur % 60)).padStart(2, '0')})`);

if (STILLS) {
  await fs.mkdir(path.join(ROOT, 'out/stills'), { recursive: true });
  for (const t of STILLS) {
    await page.evaluate((x) => window.__seek(x), t);
    await page.screenshot({ path: path.join(ROOT, `out/stills/${MODE}-${String(t).replace('.', '_')}.jpg`), type: 'jpeg', quality: 92 });
  }
  console.log('stills →', path.join(ROOT, 'out/stills'));
} else {
  const start = FROM != null ? FROM : 0;
  const end = TO != null ? Math.min(TO, dur) : dur;
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  const n = Math.round((end - start) * 30);
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const t = start + i / 30;
    await page.evaluate((x) => window.__seek(x), t);
    await page.screenshot({ path: path.join(OUT, String(i + 1).padStart(5, '0') + '.jpg'), type: 'jpeg', quality: 90, optimizeForSpeed: true });
    if (i % 150 === 0) {
      const el = (Date.now() - t0) / 1000;
      process.stdout.write(`\r${i}/${n}  ${(i / el).toFixed(1)} fps  eta ${((n - i) / (i / el)).toFixed(0)}s   `);
    }
  }
  console.log(`\n帧序列 → ${OUT}  (${n} 帧, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}

await browser.close();
server.close();
