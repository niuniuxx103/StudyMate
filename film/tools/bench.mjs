import http from 'node:http'; import fs from 'node:fs/promises'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
const ROOT='/workspace/StudyMate-qgohtb52/film';
const server=http.createServer(async(req,res)=>{try{const p=path.join(ROOT,decodeURIComponent(req.url.split('?')[0]));const b=await fs.readFile(p);res.writeHead(200,{'Content-Type':p.endsWith('.html')?'text/html':p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.json')?'application/json':'image/jpeg'});res.end(b);}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(8098,'127.0.0.1',r));
const b=await puppeteer.launch({executablePath:'/opt/google/chrome/chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--hide-scrollbars','--force-color-profile=srgb','--font-render-hinting=none']});
const pg=await b.newPage(); await pg.setViewport({width:1920,height:1080});
await pg.goto('http://127.0.0.1:8098/src/index.html?mode=main',{waitUntil:'networkidle0'});
await pg.waitForFunction('window.__ready===true');
for (const t0 of [3,8,22,44,74,100,120,142,160,190]) {
  const t1=Date.now();
  for(let i=0;i<12;i++){ await pg.evaluate(x=>window.__seek(x), t0+i/30); await pg.screenshot({type:'jpeg',quality:94}); }
  console.log(t0, ((Date.now()-t1)/12).toFixed(0)+'ms/frame');
}
await b.close(); server.close();
