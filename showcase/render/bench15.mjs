import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath:'/opt/google/chrome/chrome', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--enable-unsafe-swiftshader','--use-angle=swiftshader'],
  defaultViewport:{width:1920,height:1080,deviceScaleFactor:1} });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=pet&mode=transparent&capture=1&avatar=momo',{waitUntil:'networkidle0'});
await page.waitForFunction('window.__stageReady === true',{timeout:40000});
await page.evaluate(()=>window.__stage.renderAt(1000));
const N=8,t0=Date.now();
for(let i=0;i<N;i+=1){ await page.evaluate(ms=>window.__stage.seek(ms),1000+i*16.67); await page.screenshot({type:'jpeg',quality:90,optimizeForSpeed:true}); }
console.log('no-bloom transparent:',((Date.now()-t0)/N).toFixed(0),'ms');
await browser.close();
