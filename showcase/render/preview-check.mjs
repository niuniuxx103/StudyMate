import puppeteer from 'puppeteer-core';
const url = process.argv[2] || 'http://127.0.0.1:5274/?module=hero&t=6000';
const browser = await puppeteer.launch({ executablePath:'/opt/google/chrome/chrome', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--hide-scrollbars'],
  defaultViewport:{width:1440,height:900,deviceScaleFactor:1} });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[err]', e.message.slice(0,200)));
await page.goto(url, { waitUntil:'networkidle0', timeout:60000 });
await new Promise(r=>setTimeout(r,5000));
await page.screenshot({ path:'/tmp/stage-shots/preview-page.png' });
console.log('ok');
await browser.close();
