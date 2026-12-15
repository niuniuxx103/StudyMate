import puppeteer from 'puppeteer-core';
const flags = process.argv[2] ? process.argv[2].split(' ') : [];
const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome', headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars', ...flags],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }
});
const page = await browser.newPage();
await page.setContent('<body style="margin:0;background:#123"><h1 style="color:#fff">blank</h1></body>');
const N = 8; let t0 = Date.now();
for (let i=0;i<N;i+=1) { await page.evaluate((k)=>{document.body.style.background = k%2? '#123':'#234';}, i); await page.screenshot({type:'jpeg', quality:90, optimizeForSpeed:true}); }
console.log(JSON.stringify(flags), 'blank shot ms', ((Date.now()-t0)/N).toFixed(0));
await browser.close();
