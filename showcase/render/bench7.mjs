import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--hide-scrollbars'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=full&capture=1&avatar=momo', { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__stageReady === true', { timeout: 60000 });
const client = await page.createCDPSession();
let waiter = null;
client.on('Page.screencastFrame', async (evt) => {
  try { await client.send('Page.screencastFrameAck', { sessionId: evt.sessionId }); } catch {}
  if (waiter) { const w = waiter; waiter = null; w(); }
});
await client.send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1, maxWidth: 1920, maxHeight: 1080 });
await new Promise(r => setTimeout(r, 400));
async function measure(label, setup) {
  await page.evaluate(setup);
  let p = new Promise(res => { waiter = res; });
  await page.evaluate(() => window.__stage.seek(1000)); await p;
  const N = 5; let total = 0;
  for (let i=1;i<=N;i+=1){ const a=Date.now(); p=new Promise(res=>{waiter=res;});
    await page.evaluate(ms=>window.__stage.seek(ms), 1000+i*(1000/60)); await p; total+=Date.now()-a; }
  console.log(label, (total/N).toFixed(0), 'ms');
}
await measure('all', () => {});
await measure('no-ui', () => { document.querySelector('.ui').style.display='none'; });
await measure('no-ui-no-shadow', () => { document.querySelector('.ui').style.display='';
  const s=document.createElement('style'); s.textContent='.float-shell{box-shadow:none!important;backdrop-filter:none!important} .win,.panel-wrap{filter:none!important}'; document.head.appendChild(s); });
await measure('ui-no-shadow-no-image-shadow', () => {});
await browser.close();
