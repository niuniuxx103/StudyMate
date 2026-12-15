import puppeteer from 'puppeteer-core';

const URL = 'http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo';

async function open() {
  const browser = await puppeteer.launch({
    executablePath: '/opt/google/chrome/chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars'],
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
  await page.evaluate(() => window.__stage.renderAt(0));
  return { browser, page };
}

/* ---- A: CDP screencast ---- */
{
  const { browser, page } = await open();
  const client = await page.createCDPSession();
  let frames = 0;
  let waiter = null;
  client.on('Page.screencastFrame', async (evt) => {
    frames += 1;
    try {
      await client.send('Page.screencastFrameAck', { sessionId: evt.sessionId });
    } catch {}
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(evt.data.length);
    }
  });
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1, maxWidth: 1920, maxHeight: 1080 });
  await new Promise((r) => setTimeout(r, 500));
  const N = 15;
  let total = 0;
  let bytes = 0;
  for (let i = 1; i <= N; i += 1) {
    const t = i * (1000 / 60);
    const a = Date.now();
    const p = new Promise((resolve) => {
      waiter = resolve;
    });
    await page.evaluate((ms) => window.__stage.seek(ms), t);
    bytes += await p;
    total += Date.now() - a;
  }
  console.log('screencast ms/frame', (total / N).toFixed(0), 'avgKB', (bytes / N / 1024).toFixed(0));
  await client.send('Page.stopScreencast');
  await browser.close();
}

/* ---- B: 3 路并行 screenshot ---- */
{
  const started = Date.now();
  const instances = await Promise.all([open(), open(), open()]);
  const N = 10;
  await Promise.all(
    instances.map(async ({ page }) => {
      for (let i = 1; i <= N; i += 1) {
        await page.evaluate((ms) => window.__stage.seek(ms), i * (1000 / 60));
        await page.screenshot({ type: 'jpeg', quality: 92, optimizeForSpeed: true });
      }
    })
  );
  const wall = (Date.now() - started) / 1000;
  console.log('parallel 3x: per-frame-per-instance', ((wall / N) * 1000).toFixed(0), 'ms; total fps', ((N * 3) / wall).toFixed(2));
  await Promise.all(instances.map(({ browser }) => browser.close()));
}
