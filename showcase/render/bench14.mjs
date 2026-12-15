import puppeteer from 'puppeteer-core';
async function run(w, h, mode, module='pet') {
  const browser = await puppeteer.launch({
    executablePath: '/opt/google/chrome/chrome', headless: true,
    args: ['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--enable-unsafe-swiftshader','--use-angle=swiftshader'],
    defaultViewport: { width: w, height: h, deviceScaleFactor: 1 }
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:5273/?module=${module}&mode=${mode}&capture=1&avatar=momo`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('window.__stageReady === true', { timeout: 40000 });
  await page.evaluate(() => window.__stage.renderAt(1000));
  const N = 8; const t0 = Date.now();
  for (let i=0;i<N;i+=1){ await page.evaluate(ms=>window.__stage.seek(ms), 1000+i*16.67); await page.screenshot({type:'jpeg',quality:90,optimizeForSpeed:true}); }
  console.log(`${w}x${h} ${mode} ${module}:`, ((Date.now()-t0)/N).toFixed(0), 'ms');
  await browser.close();
}
await run(1280, 720, 'full');
await run(1280, 720, 'transparent');
await run(1920, 1080, 'transparent');
