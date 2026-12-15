import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--use-gl=angle','--use-angle=gl'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 40000 });
await page.evaluate(() => window.__stage.renderAt(2400));
const ok = await page.evaluate(() => {
  const c = document.createElement('canvas');
  const gl2 = c.getContext('webgl2');
  const gl1 = c.getContext('webgl');
  return { webgl2: !!gl2, webgl1: !!gl1, canvases: document.querySelectorAll('canvas').length,
    petCanvas: !!document.querySelector('.pet-holder canvas') };
});
console.log(JSON.stringify(ok));
await page.screenshot({ path: '/tmp/stage-shots/gl-test.png', type: 'png' });
await browser.close();
