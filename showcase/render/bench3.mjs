import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--hide-scrollbars'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
await page.addStyleTag({ content: '*{backdrop-filter:none!important;} .win, .panel-wrap{filter:none!important;}' });
await page.evaluate(() => window.__stage.renderAt(0));
const N = 12; let seek=0, shot=0;
for (let i=1;i<=N;i+=1){ const t=i*(1000/60);
  let a=Date.now(); await page.evaluate(ms=>window.__stage.seek(ms), t); seek+=Date.now()-a;
  a=Date.now(); await page.screenshot({type:'jpeg', quality:95, optimizeForSpeed:true}); shot+=Date.now()-a; }
console.log('no-backdrop jpg seek', (seek/N).toFixed(0), 'shot', (shot/N).toFixed(0));
// hide pet
await page.evaluate(() => { document.querySelector('.pet-holder').style.display='none'; });
seek=0; shot=0;
for (let i=1;i<=N;i+=1){ const t=(i+20)*(1000/60);
  let a=Date.now(); await page.evaluate(ms=>window.__stage.seek(ms), t); seek+=Date.now()-a;
  a=Date.now(); await page.screenshot({type:'jpeg', quality:95, optimizeForSpeed:true}); shot+=Date.now()-a; }
console.log('no-pet jpg seek', (seek/N).toFixed(0), 'shot', (shot/N).toFixed(0));
await browser.close();
