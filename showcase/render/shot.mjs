/**
 * 抽帧检查：node render/shot.mjs <module> <mode> <t1,t2,...>
 * 输出到 /tmp/stage-shots/
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const BASE = process.env.STAGE_URL || 'http://127.0.0.1:5273/';

const [, , moduleArg = 'floats', modeArg = 'full', timesArg = '3000', avatarArg = 'planet'] = process.argv;
const times = timesArg.split(',').map((v) => Number(v));
const outDir = '/tmp/stage-shots';
fs.mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--hide-scrollbars',
    '--font-render-hinting=none'
  ],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});

const page = await browser.newPage();
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.type() === 'warning') console.log('[page]', msg.type(), msg.text());
});
page.on('pageerror', (err) => console.log('[page:error]', err.message));

await page.goto(`${BASE}?module=${moduleArg}&mode=${modeArg}&capture=1&avatar=${avatarArg}`, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
await page.evaluate(() => window.__stage.renderAt(0));

for (const t of times) {
  const t0 = Date.now();
  await page.evaluate((ms) => window.__stage.renderAt(ms), t);
  const shot = await page.screenshot({ type: 'png', omitBackground: modeArg === 'transparent' });
  const file = path.join(outDir, `${moduleArg}-${modeArg}-${avatarArg}-${t}.png`);
  fs.writeFileSync(file, shot);
  console.log(`t=${t} -> ${file} (${Date.now() - t0}ms)`);
}
await browser.close();
