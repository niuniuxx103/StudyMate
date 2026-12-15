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
async function shot(label){ const t0=Date.now(); for(let i=0;i<5;i+=1) await page.screenshot({type:'jpeg',quality:90,optimizeForSpeed:true}); console.log(label, ((Date.now()-t0)/5).toFixed(0)); }
await shot('all layers');
await page.evaluate(() => { document.querySelectorAll('.fx').forEach(e=>e.style.display='none'); });
await shot('no fx');
await page.evaluate(() => { document.querySelector('.bg-canvas').style.display='none'; });
await shot('no fx no bg');
await page.evaluate(() => { document.querySelector('.pet-holder').style.display='none'; });
await shot('no fx no bg no pet');
await page.evaluate(() => { document.querySelector('.ui').style.display='none'; });
await shot('nothing');
await browser.close();
