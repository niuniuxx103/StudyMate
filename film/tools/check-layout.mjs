/* 版式安全区自检：逐场景检查标题/字幕/证据的包围盒是否越界或互相压字
   用法： node tools/check-layout.mjs [main|short] */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = '/workspace/StudyMate-qgohtb52/film';
const MODE = process.argv[2] || 'main';
const PORT = 8131;

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  try {
    const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    const b = await fs.readFile(p);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath: '/opt/google/chrome/chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080 });
await page.goto(`http://127.0.0.1:${PORT}/src/index.html?mode=${MODE}`, { waitUntil: 'networkidle0' });
await page.waitForFunction('window.__ready===true');
const dur = await page.evaluate('window.__duration');

// 每个场景取两个采样点（开头后 1s / 场景中段）
const samples = [];
for (let t = 1; t < dur; t += 3) samples.push(+t.toFixed(2));

const bad = [];
for (const t of samples) {
  const rects = await page.evaluate(async (tt) => {
    await window.__seek(tt);
    const out = [];
    const sel = '.chapter, .hero, .sub, .kinetic, .pill, .tag, .sheet, .ev, .kinetic .kc';
    document.querySelectorAll('.scene').forEach((scene) => {
      const st = getComputedStyle(scene);
      if (st.opacity === '0' || st.display === 'none') return;
      scene.querySelectorAll(sel).forEach((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (cs.opacity === '0' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) return;
        let op = 1;
        let p = el;
        while (p && p !== document.body) { op *= parseFloat(getComputedStyle(p).opacity || '1'); p = p.parentElement; }
        if (op < 0.15) return;
        out.push({
          cls: el.className.toString().slice(0, 26) || el.tagName,
          text: (el.textContent || '').trim().slice(0, 16),
          x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        });
      });
    });
    return out;
  }, t);

  for (const r of rects) {
    if (r.x < 60 || r.y < 40 || r.x + r.w > 1870 || r.y + r.h > 1040) {
      bad.push({ t, ...r, why: '越界' });
    }
  }
}

// 压字检测：标题/字幕/章节之间不允许重叠
const textRects = (lists) => lists.filter((r) => /hero|sub|kinetic|chapter|pill/.test(r.cls));
const overlapPairs = [];
for (const t of samples) {
  const rects = await page.evaluate(async (tt) => {
    await window.__seek(tt);
    const out = [];
    document.querySelectorAll('.scene').forEach((scene) => {
      const st = getComputedStyle(scene);
      if (st.opacity === '0') return;
      scene.querySelectorAll('.hero .ln > span, .sub, .kinetic .kc, .chapter, .pill').forEach((el) => {
        const r = el.getBoundingClientRect();
        let op = 1, p = el;
        while (p && p !== document.body) { op *= parseFloat(getComputedStyle(p).opacity || '1'); p = p.parentElement; }
        if (op < 0.2 || r.width < 2) return;
        out.push({ cls: el.className.slice(0, 20), text: (el.textContent || '').trim().slice(0, 14), x: r.x, y: r.y, w: r.width, h: r.height });
      });
    });
    return out;
  }, t);
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 6 && oy > 6) overlapPairs.push({ t, a: `${a.cls}:${a.text}`, b: `${b.cls}:${b.text}`, ox: Math.round(ox), oy: Math.round(oy) });
    }
  }
}

console.log(`mode=${MODE} dur=${dur.toFixed(2)}s 采样=${samples.length}`);
console.log(`越界: ${bad.length}`);
bad.slice(0, 20).forEach((b) => console.log(`  t=${b.t} ${b.cls} "${b.text}" x=${b.x} y=${b.y} w=${b.w} h=${b.h}`));
console.log(`压字: ${overlapPairs.length}`);
overlapPairs.slice(0, 20).forEach((o) => console.log(`  t=${o.t} ${o.a} × ${o.b} (${o.ox}×${o.oy})`));

await browser.close();
server.close();
