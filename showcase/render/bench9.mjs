import puppeteer from 'puppeteer-core';
const extra = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars', ...extra],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
page.on('console', m => { if (m.type()==='error') console.log('[err]', m.text().slice(0,120)); });
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 40000 });
const info = await page.evaluate(() => { const c=document.createElement('canvas'); const gl=c.getContext('webgl2')||c.getContext('webgl'); const d=gl&&gl.getExtension('WEBGL_debug_renderer_info'); return d? gl.getParameter(d.UNMASKED_RENDERER_WEBGL): 'n/a'; });
const N = 5; const t0 = Date.now();
for (let i=0;i<N;i+=1) { await page.evaluate(ms=>window.__stage.seek(ms), 1000+i*16.67); await page.screenshot({type:'jpeg', quality:90, optimizeForSpeed:true}); }
console.log(JSON.stringify(extra), 'renderer=', info, 'ms/frame', ((Date.now()-t0)/N).toFixed(0));
await browser.close();
