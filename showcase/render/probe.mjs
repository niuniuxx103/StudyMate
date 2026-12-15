import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath:'/opt/google/chrome/chrome', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--enable-unsafe-swiftshader','--use-angle=swiftshader'],
  defaultViewport:{width:1920,height:1080,deviceScaleFactor:1} });
const page = await browser.newPage();
page.on('console', m => console.log('[console]', m.type(), m.text().slice(0, 400)));
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,300)));
await page.goto('http://127.0.0.1:5273/?module=floats&mode=full&capture=1&avatar=momo',{waitUntil:'networkidle0'});
await page.waitForFunction('window.__stageReady === true',{timeout:40000});
await page.evaluate(()=>window.__stage.renderAt(3000));
const out = await page.evaluate(() => {
  const c = document.querySelector('.bg-canvas');
  const tmp = document.createElement('canvas'); tmp.width = 40; tmp.height = 24;
  const g = tmp.getContext('2d');
  g.drawImage(c, 0, 0, 40, 24);
  const d = g.getImageData(0, 0, 40, 24).data;
  let sum = [0,0,0]; let max=[0,0,0];
  for (let i=0;i<d.length;i+=4){ for(let k=0;k<3;k++){ sum[k]+=d[i+k]; max[k]=Math.max(max[k],d[i+k]); } }
  const n = d.length/4;
  return { avg: sum.map(v=>Math.round(v/n)), max, w: c.width, h: c.height, style: c.style.cssText, display: getComputedStyle(c).display, opacity: getComputedStyle(c).opacity };
});
console.log(JSON.stringify(out));
await browser.close();
