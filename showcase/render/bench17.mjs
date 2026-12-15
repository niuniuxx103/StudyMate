import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath:'/opt/google/chrome/chrome', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--enable-unsafe-swiftshader','--use-angle=swiftshader'],
  defaultViewport:{width:1920,height:1080,deviceScaleFactor:1} });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:5273/?module=floats&mode=full&capture=1&avatar=momo',{waitUntil:'networkidle0'});
await page.waitForFunction('window.__stageReady === true',{timeout:40000});
await page.evaluate(()=>window.__stage.renderAt(0));
async function m(label){ const N=6; const t0=Date.now(); for(let i=0;i<N;i+=1){ await page.evaluate(ms=>window.__stage.seek(ms), 600+i*33); await page.screenshot({type:'jpeg',quality:92,optimizeForSpeed:true}); } console.log(label, ((Date.now()-t0)/N).toFixed(0)); }
await m('base');
await page.addStyleTag({content:'.win,.panel-wrap{filter:none!important}'});
await m('no-drop-shadow');
await page.addStyleTag({content:'.grain{display:none!important}.grade{mix-blend-mode:normal!important}'});
await m('no-grain-blend');
await page.addStyleTag({content:'.float-shell{box-shadow:none!important;backdrop-filter:none!important}'});
await m('no-box-shadow');
await page.evaluate(()=>{document.querySelector('.fx.stars').style.display='none';});
await m('no-stars');
await page.evaluate(()=>{document.querySelectorAll('.fx').forEach(e=>e.style.display='none');});
await m('no-fx');
await browser.close();
