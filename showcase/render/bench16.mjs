import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath:'/opt/google/chrome/chrome', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--enable-unsafe-swiftshader','--use-angle=swiftshader'],
  defaultViewport:{width:1920,height:1080,deviceScaleFactor:1} });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=floats&mode=full&capture=1&avatar=momo',{waitUntil:'networkidle0'});
await page.waitForFunction('window.__stageReady === true',{timeout:40000});
await page.evaluate(()=>window.__stage.renderAt(0));
let seek=0, shot=0; const N=10;
for(let i=0;i<N;i+=1){
  let a=Date.now(); await page.evaluate(ms=>window.__stage.seek(ms), i*33.3); seek+=Date.now()-a;
  a=Date.now(); await page.screenshot({type:'jpeg',quality:92,optimizeForSpeed:true}); shot+=Date.now()-a;
}
console.log('1920 full floats: seek', (seek/N).toFixed(0), 'shot', (shot/N).toFixed(0));
await browser.close();
