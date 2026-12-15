import puppeteer from 'puppeteer-core';

async function run(label, { width, height, mode, optimize, type, quality }) {
  const browser = await puppeteer.launch({
    executablePath: '/opt/google/chrome/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars'],
    defaultViewport: { width, height, deviceScaleFactor: 1 }
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:5273/?module=pet&mode=${mode}&capture=1&avatar=momo`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
  await page.evaluate(() => window.__stage.renderAt(0));
  const N = 12;
  let seek = 0;
  let shot = 0;
  for (let i = 1; i <= N; i += 1) {
    const t = i * (1000 / 60);
    let a = Date.now();
    await page.evaluate((ms) => window.__stage.seek(ms), t);
    seek += Date.now() - a;
    a = Date.now();
    await page.screenshot({ type, quality, optimizeForSpeed: optimize });
    shot += Date.now() - a;
  }
  console.log(label, 'seek', (seek / N).toFixed(0), 'shot', (shot / N).toFixed(0));
  await browser.close();
}

await run('1920 png opt', { width: 1920, height: 1080, mode: 'full', optimize: true, type: 'png' });
await run('1920 jpg opt', { width: 1920, height: 1080, mode: 'full', optimize: true, type: 'jpeg', quality: 95 });
await run('1280 jpg opt', { width: 1280, height: 720, mode: 'full', optimize: true, type: 'jpeg', quality: 95 });
await run('1920 jpg flat', { width: 1920, height: 1080, mode: 'flat', optimize: true, type: 'jpeg', quality: 95 });
