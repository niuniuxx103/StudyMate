import puppeteer from 'puppeteer-core';
const CHROME = '/opt/google/chrome/chrome';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
await page.evaluate(() => window.__stage.renderAt(0));

let seekMs = 0;
let shotPng = 0;
let shotJpg = 0;
const N = 24;
for (let i = 1; i <= N; i += 1) {
  const t = i * (1000 / 60);
  const a = Date.now();
  await page.evaluate((ms) => window.__stage.seek(ms), t);
  seekMs += Date.now() - a;
  const b = Date.now();
  await page.screenshot({ type: 'png' });
  shotPng += Date.now() - b;
  const c = Date.now();
  await page.screenshot({ type: 'jpeg', quality: 95 });
  shotJpg += Date.now() - c;
}
console.log('seek', (seekMs / N).toFixed(1), 'ms | png', (shotPng / N).toFixed(1), 'ms | jpeg', (shotJpg / N).toFixed(1), 'ms');
await browser.close();
