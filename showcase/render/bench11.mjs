import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--hide-scrollbars'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 40000 });
await page.evaluate(() => window.__stage.renderAt(2400));
let t0 = Date.now();
for (let i=0;i<6;i+=1) { await page.screenshot({type:'jpeg', quality:90, optimizeForSpeed:true}); }
console.log('static screenshot ms', ((Date.now()-t0)/6).toFixed(0));
t0 = Date.now();
for (let i=0;i<6;i+=1) { await page.evaluate(ms=>window.__stage.seek(ms), 2400+i*16.67); }
console.log('seek only ms', ((Date.now()-t0)/6).toFixed(0));
t0 = Date.now();
for (let i=0;i<6;i+=1) { await page.evaluate(ms=>window.__stage.seek(ms), 2500+i*16.67); await page.screenshot({type:'jpeg', quality:90, optimizeForSpeed:true}); }
console.log('seek+shot ms', ((Date.now()-t0)/6).toFixed(0));
await browser.close();
