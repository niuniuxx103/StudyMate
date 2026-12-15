/* 同砚 StudyMate 宣传片 · 动效引擎（v3）
   一条 GSAP 主时间轴 + 确定性 seek：渲染器逐帧截图，不依赖 rAF 时序。
   叙事：引子 → 定位 → 三个最抓人的点（含创新点 3/4/5）→ 三条支撑（创新点 1/2/6）→ 工程底座 → 边界 → 收尾 */

const IS_SHORT = new URLSearchParams(location.search).get('mode') === 'short';
const FPS = 60;

const E = {
  ex: 'expo.out',
  io: 'power4.inOut',
  bk: 'back.out(1.45)',
  q: 'power3.out',
  sine: 'sine.inOut',
  qi: 'power2.inOut',
};

const stage = document.getElementById('stage');
const scenes = document.createElement('div');
scenes.style.cssText += 'position:absolute;inset:0';
stage.appendChild(scenes);

const canvas = document.getElementById('fx');
const ctx = canvas.getContext('2d');
canvas.width = 1920; canvas.height = 1080;

/* ---------- 安全区：120 左右、150 上、130 下 ---------- */
const SAFE = { l: 120, r: 1800, t: 150, b: 930 };

function mk(tag, cls, html) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html != null) el.innerHTML = html;
  return el;
}
function abs(el, x, y, w, h) {
  el.style.position = 'absolute';
  if (x != null) el.style.left = x + 'px';
  if (y != null) el.style.top = y + 'px';
  if (w != null) el.style.width = w + 'px';
  if (h != null) el.style.height = h + 'px';
  return el;
}
function linesHTML(arr) {
  return arr.map((s) => `<span class="ln"><span>${s}</span></span>`).join('');
}
function lineSpans(el) { return Array.from(el.querySelectorAll('.ln > span')); }
function reveal(tl, at, el, o = {}) {
  const spans = lineSpans(el);
  const targets = spans.length ? spans : [el];
  gsap.set(targets, { yPercent: o.yPercent != null ? o.yPercent : 118, opacity: 0 });
  tl.to(targets, {
    yPercent: 0,
    opacity: 1,
    duration: o.dur || 0.95,
    ease: o.ease || E.ex,
    stagger: o.stagger != null ? o.stagger : 0.085,
  }, at);
  return tl;
}

/* ---------- 逐字高亮字幕 ---------- */
function kinetic(parent, x, y, w, text, o = {}) {
  const el = mk('div', 'kinetic');
  abs(el, x, y, w);
  el.style.cssText += `font-size:${o.fs || 76}px;line-height:${o.lh || 1.28};font-weight:700;letter-spacing:-.015em;color:#eaf3ee`;
  const hot = o.hot || null;
  const chars = Array.from(text);
  el.innerHTML = chars.map((c, i) => {
    const isHot = hot && i >= hot[0] && i <= hot[1];
    const ch = c === ' ' ? '&nbsp;' : c;
    return `<span class="kc${isHot ? ' hot' : ''}">${ch}</span>`;
  }).join('');
  parent.appendChild(el);
  return el;
}
function kineticIn(tl, at, el, o = {}) {
  const cs = Array.from(el.querySelectorAll('.kc'));
  gsap.set(cs, { opacity: 0.08, y: 10 });
  tl.to(cs, {
    opacity: 1, y: 0, duration: o.dur || 0.34, ease: 'power2.out',
    stagger: o.stagger != null ? o.stagger : 0.042,
  }, at);
  return el;
}

/* ---------- 证据帧序列 ---------- */
let EV = {};
const plates = [];

function addPlate(img, id, start, o = {}) {
  plates.push({ img, id, start, rate: o.rate || 1, offset: o.offset || 0, fps: o.fps || FPS });
  return img;
}
function paintPlate(p, t) {
  const meta = EV[p.id];
  if (!meta) return Promise.resolve();
  const local = (t - p.start) * p.fps * p.rate + p.offset;
  const f = Math.min(meta.frames - 1, Math.max(0, Math.round(local)));
  const src = `/assets/ev/${p.id}/${String(f + 1).padStart(4, '0')}.jpg`;
  if (p.img.dataset.f === src) return Promise.resolve();
  p.img.dataset.f = src;
  p.img.src = src;
  return p.img.decode ? p.img.decode().catch(() => {}) : Promise.resolve();
}
function evCard(id, w, h, o = {}) {
  const card = mk('div', 'ev' + (o.dim ? ' dim' : ''));
  abs(card, 0, 0, w, h);
  const img = mk('img');
  // 首帧对齐 offset，避免卡片在场记出现前露出一帧黑场
  img.src = `/assets/ev/${id}/${String((o.offset || 0) + 1).padStart(4, '0')}.jpg`;
  card.appendChild(img);
  card.appendChild(mk('div', 'grade'));
  if (o.scan !== false) card.appendChild(mk('div', 'scan'));
  card.appendChild(mk('div', 'spec'));   // 材质高光
  card.appendChild(mk('div', 'rim'));
  if (o.t0 != null) addPlate(img, id, o.t0, o);
  card.style.borderRadius = (o.radius || 10) + 'px';
  return { el: card, img };
}

/* ---------- 部件 ---------- */
function chapterHead(parent, no, cn, en, y) {
  const box = mk('div', 'chapter');
  if (y != null) box.style.top = y + 'px';
  box.innerHTML = `<div class="num">${no}</div>
    <div class="meta"><div class="cn">${cn}</div><div class="en">${en}</div><div class="rule"></div></div>`;
  parent.appendChild(box);
  return box;
}
function chapterIn(tl, at, ch) {
  gsap.set(ch, { opacity: 0, x: -22 });
  tl.to(ch, { opacity: 1, x: 0, duration: 0.7, ease: E.q }, at)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, at + 0.3);
  return ch;
}
function heroBlock(parent, x, y, arrHTML, o = {}) {
  const el = mk('div', 'hero ' + (o.size || ''));
  abs(el, x, y, o.w || 1100);
  el.innerHTML = linesHTML(arrHTML);
  parent.appendChild(el);
  return el;
}
function pill(parent, text, x, y, o = {}) {
  const p = mk('div', 'pill');
  p.innerHTML = (o.dot === false ? '' : '<span class="dot"></span>') + text;
  abs(p, x, y);
  parent.appendChild(p);
  return p;
}
function statStrip(parent, x, y, items, o = {}) {
  const w = o.w || 1680;
  const box = mk('div');
  abs(box, x, y, w, 96);
  const top = mk('div');
  abs(top, 0, 0, w, 1);
  top.style.background = 'linear-gradient(90deg, rgba(234,243,238,.22), rgba(234,243,238,.05))';
  box.appendChild(top);
  const gap = w / items.length;
  items.forEach(([num, lab], i) => {
    const n = mk('div');
    abs(n, i * gap, 18, gap - 20);
    n.style.cssText += `font-family:var(--mono);font-size:${o.fs || 42}px;letter-spacing:-.02em;color:#eaf3ee`;
    n.innerHTML = num;
    box.appendChild(n);
    const l = mk('div', 'tag');
    abs(l, i * gap, 72, gap - 20);
    l.style.cssText += 'font-size:12px;letter-spacing:.08em;line-height:1.4;color:rgba(234,243,238,.5)';
    l.textContent = lab;
    box.appendChild(l);
  });
  parent.appendChild(box);
  return box;
}
// 真实素材的「出处标签」：细线 + 等宽小字，统一各段的证据口径
function proofTag(parent, text, y) {
  const rule = mk('div');
  abs(rule, 122, y - 26, 560, 1);
  rule.style.background = 'linear-gradient(90deg, rgba(123,227,180,.34), rgba(123,227,180,0))';
  parent.appendChild(rule);
  const t = mk('div', 'tag');
  abs(t, 122, y, 820);
  t.style.cssText += 'font-size:12.5px;letter-spacing:.16em;color:rgba(234,243,238,.42)';
  t.textContent = text;
  parent.appendChild(t);
  return [rule, t];
}
function logoMark(x, y, size) {
  const box = mk('div');
  abs(box, x, y, size, size);
  box.style.border = '1.5px solid rgba(123,227,180,0.82)';
  box.style.borderRadius = size * 0.05 + 'px';
  const k = size / 104;
  const ws = [56, 42, 50];
  [0, 1, 2].forEach((i) => {
    const l = mk('div');
    abs(l, 22 * k, (40 + i * 16) * k, ws[i] * k, 1.6 * k);
    l.style.background = i === 0 ? 'rgba(234,243,238,0.92)' : 'rgba(234,243,238,0.6)';
    box.appendChild(l);
  });
  const d = mk('div');
  abs(d, 82 * k, 37 * k, 7 * k, 7 * k);
  d.style.borderRadius = '50%';
  d.style.background = 'var(--mint)';
  d.style.boxShadow = '0 0 12px rgba(123,227,180,.9)';
  box.appendChild(d);
  return box;
}

/* ---------- 转场 ---------- */
function wipe(at, o = {}) {
  const w = mk('div', 'wipe');
  const p1 = mk('div', 'p p1'), p2 = mk('div', 'p p2');
  w.appendChild(p2); w.appendChild(p1);
  stage.appendChild(w);
  const d = o.dur || 0.62;
  master.set(p2, { x: '-170%' }, at)
    .set(p1, { x: '-170%' }, at)
    .to(p2, { x: '0%', duration: d * 0.55, ease: 'power4.in' }, at)
    .to(p1, { x: '0%', duration: d * 0.55, ease: 'power4.in' }, at + 0.05)
    .to(p2, { x: '170%', duration: d * 0.45, ease: 'power3.out' }, at + d * 0.55)
    .to(p1, { x: '170%', duration: d * 0.45, ease: 'power3.out' }, at + d * 0.55 + 0.05)
    .set(w, { display: 'none' }, at + d + 0.1);
}
function sweep(at, warm) {
  const b = mk('div');
  b.style.cssText += 'position:absolute;inset:-20%;z-index:59;pointer-events:none;transform:rotate(-12deg) translateX(-120%);'
    + 'background:linear-gradient(90deg,rgba(0,0,0,0) 0%,'
    + (warm ? 'rgba(242,230,210,0.20) 46%, rgba(242,230,210,0.55) 50%, rgba(242,230,210,0.16) 54%' : 'rgba(123,227,180,0.14) 46%, rgba(123,227,180,0.42) 50%, rgba(123,227,180,0.10) 54%')
    + ',rgba(0,0,0,0) 100%);';
  stage.appendChild(b);
  master.to(b, { x: '260%', duration: 0.95, ease: 'power2.inOut' }, at)
    .set(b, { display: 'none' }, at + 1.0);
}

/* ---------- 背景微尘 ---------- */
const dust = [];
(function seedDust() {
  let s = 20261215;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 64; i++) {
    dust.push({ x: rnd() * 1920, y: rnd() * 1080, r: 0.6 + rnd() * 1.6, sp: 5 + rnd() * 14, ph: rnd() * 6.28, a: 0.05 + rnd() * 0.16 });
  }
})();
const streams = [];
let converge = null;

function drawFX(t) {
  ctx.clearRect(0, 0, 1920, 1080);
  const fade = (a, b, x) => Math.max(0, Math.min(1, (x - a) / (b - a)));
  for (const d of dust) {
    const y = ((d.y - t * d.sp) % 1120 + 1120) % 1120 - 20;
    const x = d.x + Math.sin(t * 0.22 + d.ph) * 16;
    if (converge) {
      const k = fade(converge.from, converge.to, t);
      if (k > 0) {
        const e = k * k;
        ctx.beginPath();
        ctx.fillStyle = `rgba(123,227,180,${d.a * (0.2 + 0.8 * (1 - e))})`;
        ctx.arc(x + (converge.cx - x) * e, y + (converge.cy - y) * e, d.r * (1 - 0.6 * e), 0, 6.283);
        ctx.fill();
        continue;
      }
    }
    ctx.beginPath();
    ctx.fillStyle = `rgba(190,235,215,${d.a})`;
    ctx.arc(x, y, d.r, 0, 6.283);
    ctx.fill();
  }
  for (const s of streams) {
    if (t < s.from || t > s.to) continue;
    const k = Math.min(fade(s.from, s.from + 0.6, t), 1 - fade(s.to - 0.6, s.to, t));
    const n = s.count || 26;
    for (let i = 0; i < n; i++) {
      const u = ((i / n) + t * 0.42) % 1;
      const x = s.x0 + (s.x1 - s.x0) * u;
      const y = s.y + Math.sin(u * 6.2 + t * 2.4 + i) * (s.amp || 5);
      const a = Math.sin(u * Math.PI) * 0.7 * k;
      ctx.beginPath();
      ctx.fillStyle = `rgba(123,227,180,${a})`;
      ctx.arc(x, y, 1.9, 0, 6.283);
      ctx.fill();
    }
  }
}

/* ---------- 体积光关键帧 ---------- */
const glCues = [];
function glCue(from, to, o = {}) {
  glCues.push({ from, to, amp: o.amp != null ? o.amp : 0.55, warm: o.warm || 0, ox: o.ox != null ? o.ox : 0.2, oy: o.oy != null ? o.oy : 0.8, rays: o.rays != null ? o.rays : 1 });
}
let __glQ = -1;
function applyGL(t) {
  // 体积光变化很慢：量化到 6 Hz，省下 5/6 的着色器开销，观感无差
  const q = Math.round(t * 6) / 6;
  if (q === __glQ) return;
  __glQ = q;
  t = q;
  if (!window.GLFX) return;
  let cur = { amp: 0.5, warm: 0, ox: 0.2, oy: 0.8, rays: 1 };
  for (const c of glCues) {
    if (t < c.from) break;
    const k = Math.min(1, (t - c.from) / 1.1);
    cur = {
      amp: cur.amp + (c.amp - cur.amp) * k,
      warm: cur.warm + (c.warm - cur.warm) * k,
      ox: cur.ox + (c.ox - cur.ox) * k,
      oy: cur.oy + (c.oy - cur.oy) * k,
      rays: cur.rays + (c.rays - cur.rays) * k,
    };
    if (t < c.from + 1.1) break;
  }
  window.GLFX.jump(cur);
  window.GLFX.render(t);
}

/* ---------- HUD ---------- */
const hud = mk('div', 'hud');
const grainEl = document.querySelector('.grain');
hud.innerHTML = `<div class="hud-tl">
    <div class="mark-8"></div>
    <div class="brandline">同砚 STUDYMATE</div>
    <div class="hud-sep"></div>
    <div class="hud-chap" id="hudChap">引子</div>
  </div>
  <div class="hud-tr"><div class="hud-line"></div><div class="hud-no" id="hudNo">00 / 10</div></div>
  <div class="hud-baseline"></div>
  <div class="hud-ticks"></div>
  <div class="hud-br" id="hudTC">T+ 00:00:00</div>`;
stage.appendChild(hud);
const hudChap = hud.querySelector('#hudChap');
const hudNo = hud.querySelector('#hudNo');
const hudTC = hud.querySelector('#hudTC');

const marks = [];
function setMark(t, no, cn) { marks.push({ t, no, cn }); }

/* =====================================================================
   00 · 引子：为什么做这个
   ===================================================================== */
function sceneIntro(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.62, rays: 1.25, ox: 0.16, oy: 0.86 });

  const mem = mk('img');
  mem.src = '/assets/bg-lecture-blur.jpg';
  abs(mem, 0, 0, 1920, 1080);
  mem.style.cssText += 'object-fit:cover;filter:saturate(.42) brightness(.46) contrast(1.15);'
    + 'mask-image:radial-gradient(120% 90% at 50% 55%,#000 26%,rgba(0,0,0,.3) 60%,transparent 82%);'
    + '-webkit-mask-image:radial-gradient(120% 90% at 50% 55%,#000 26%,rgba(0,0,0,.3) 60%,transparent 82%)';
  s.appendChild(mem);
  tl.set(mem, { opacity: 0, scale: 1.02 }, T)
    .to(mem, { opacity: 0.13, duration: 2.2, ease: E.sine }, T + 0.3)
    .to(mem, { scale: 1.12, duration: 16, ease: 'none' }, T + 0.3)
    .to(mem, { opacity: 0, duration: 2.0 }, T + 15.0);

  const k1 = kinetic(s, 120, 300, 1300, '网课，越来越多了。', { fs: 104, hot: [6, 7] });
  kineticIn(tl, T + 0.8, k1, { stagger: 0.05 });
  const k2 = kinetic(s, 122, 452, 1200, '各年龄段都在靠它学新东西。', { fs: 52, hot: [0, 2] });
  k2.style.color = 'rgba(234,243,238,.72)';
  kineticIn(tl, T + 2.6, k2, { stagger: 0.03 });

  const line = mk('div');
  abs(line, 122, 560, 620, 1);
  line.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,.75),rgba(123,227,180,0))';
  line.style.transformOrigin = '0 50%';
  s.appendChild(line);
  tl.from(line, { scaleX: 0, duration: 1.0, ease: E.ex }, T + 4.2);

  const k3 = kinetic(s, 122, 596, 1180, '但资源很丰富，流程是空的。', { fs: 62, hot: [8, 11] });
  k3.style.color = '#dfeee7';
  kineticIn(tl, T + 4.5, k3, { stagger: 0.035 });

  const probs = [
    ['01', '课件只在播放器里', 'UP 主不分享资源，就只剩进度条'],
    ['02', '看完一遍，留不下东西', '手抄来不及，截图找不到'],
    ['03', '想复习，只能重看', '两小时十一分的课，再看一遍'],
  ];
  probs.forEach((p, i) => {
    const row = mk('div');
    abs(row, 122, 700 + i * 66, 900, 60);
    row.innerHTML = `<span class="mono" style="font-size:13px;color:rgba(123,227,180,.8);letter-spacing:.14em">${p[0]}</span>
      <span style="margin-left:18px;font-size:26px;font-weight:700">${p[1]}</span>
      <span style="margin-left:16px;font-size:15px;color:rgba(234,243,238,.42)">${p[2]}</span>`;
    row.style.opacity = 0;
    s.appendChild(row);
    gsap.set(row, { x: -18 });
    tl.to(row, { opacity: 1, x: 0, duration: 0.7, ease: E.ex }, T + 6.2 + i * 0.5);
  });

  const ev1 = evCard('hook_list', 520, 292, { t0: T + 6.6, rate: 0.8 });
  abs(ev1.el, 1290, 690);
  gsap.set(ev1.el, { opacity: 0, y: 26, rotation: -3, transformPerspective: 1400 });
  s.appendChild(ev1.el);
  tl.to(ev1.el, { opacity: 1, y: 0, duration: 1.0, ease: E.ex }, T + 6.6)
    .to(ev1.el, { rotation: -1.4, duration: 7, ease: E.sine }, T + 7.4);
  const cap1 = mk('div', 'tag');
  abs(cap1, 1290, 1000, 520);
  cap1.style.cssText += 'font-size:12px;color:rgba(234,243,238,.4)';
  cap1.textContent = '课程列表 · 真实界面';
  s.appendChild(cap1);
  tl.from(cap1, { opacity: 0, duration: 0.7 }, T + 7.4);

  tl.to([k1, k2, k3, line, ev1.el, cap1, ...s.querySelectorAll('div')].filter((v, i, a) => a.indexOf(v) === i),
    { opacity: 0, duration: 0.8, ease: 'power2.in' }, T + 10.2);

  // 初衷
  const k4 = kinetic(s, 120, 330, 1400, '所以我们做了同砚。', { fs: 100, hot: [5, 6] });
  gsap.set(k4, { opacity: 0 });
  tl.set(k4, { opacity: 1 }, T + 10.6);
  kineticIn(tl, T + 10.8, k4, { stagger: 0.055 });

  const k5 = kinetic(s, 122, 480, 1280, '看课时记下时间点，截下那一页，随时问一句。', { fs: 44 });
  k5.style.color = 'rgba(234,243,238,.76)';
  gsap.set(k5, { opacity: 0 });
  tl.set(k5, { opacity: 1 }, T + 12.0);
  kineticIn(tl, T + 12.2, k5, { stagger: 0.022 });

  const acts = [['记时间点', '20:11'], ['截那一页', '原图'], ['随时问', '带引用']];
  acts.forEach((a, i) => {
    const node = mk('div');
    abs(node, 122 + i * 300, 600, 260, 96);
    node.style.cssText += 'border-top:1px solid rgba(123,227,180,.4);padding-top:14px';
    node.innerHTML = `<div style="font-size:15px;letter-spacing:.2em;color:rgba(234,243,238,.5);font-weight:700">${a[0]}</div>
      <div class="mono" style="font-size:30px;color:var(--mint);margin-top:10px">${a[1]}</div>`;
    node.style.opacity = 0;
    s.appendChild(node);
    gsap.set(node, { y: 16 });
    tl.to(node, { opacity: 1, y: 0, duration: 0.75, ease: E.bk }, T + 13.6 + i * 0.26);
  });

  const lock = mk('div');
  abs(lock, 1180, 560, 620, 240);
  const lm = logoMark(0, 10, 84);
  lock.appendChild(lm);
  const lw = mk('div');
  abs(lw, 104, 10, 500, 50);
  lw.style.cssText += 'font-size:40px;font-weight:700;letter-spacing:.06em';
  lw.textContent = '同砚';
  lock.appendChild(lw);
  const ls = mk('div', 'mono');
  abs(ls, 106, 62, 500);
  ls.style.cssText += 'font-size:15px;letter-spacing:.42em;color:rgba(234,243,238,.6)';
  ls.textContent = 'STUDYMATE';
  lock.appendChild(ls);
  s.appendChild(lock);
  gsap.set(lock, { opacity: 0 });
  tl.to(lock, { opacity: 1, duration: 0.9, ease: E.ex }, T + 16.4)
    .from(lm, { scale: 0.86, duration: 0.8, ease: E.ex }, T + 16.4);

  tl.to([k4, k5, lock, ...s.querySelectorAll('div')].filter((v, i, a) => a.indexOf(v) === i),
    { opacity: 0, duration: 0.7, ease: 'power2.in' }, T + dur - 2.2);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   01 · 定位
   ===================================================================== */
function scenePosition(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.42, rays: 0.8, ox: 0.78, oy: 0.28 });

  const ch = chapterHead(s, '01', '定位', 'WHAT IT IS');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 330, ['同砚，是一个', 'Windows <span class="kw">桌面伴学工具</span>。'], { size: 'sm', w: 1050 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 596, 720);
  sub.style.fontSize = '25px';
  sub.innerHTML = '它认得你正在放的网课，把一节课沉淀成<b>能点回原片</b>的知识点、<b>整页原样</b>的课件，和<b>有状态</b>的四轮复习。';
  s.appendChild(sub);
  reveal(tl, T + 1.6, sub, { stagger: 0.05 });

  const pts = [['1', '回答能点回那一秒'], ['2', '整页原图变成 PPT'], ['3', '四轮复习真的催你']];
  pts.forEach((p, i) => {
    const row = mk('div');
    abs(row, 122, 760 + i * 58, 760, 50);
    row.style.cssText += 'border-top:1px solid rgba(234,243,238,.12);padding-top:12px';
    row.innerHTML = `<span class="mono" style="font-size:14px;color:rgba(123,227,180,.85)">0${p[0]}</span>
      <span style="margin-left:16px;font-size:24px;font-weight:700">${p[1]}</span>`;
    row.style.opacity = 0;
    s.appendChild(row);
    gsap.set(row, { y: 12 });
    tl.to(row, { opacity: 1, y: 0, duration: 0.65, ease: E.ex }, T + 3.0 + i * 0.42);
  });

  const evc = evCard('lib_app', 770, 433, { t0: T + 3.6, rate: 0.65 });
  abs(evc.el, 1080, 258);
  gsap.set(evc.el, { transform: 'rotateY(-18deg) rotateX(7deg) rotateZ(1.2deg) scale(0.92)', transformPerspective: 1700, transformOrigin: '0% 50%', opacity: 0 });
  s.appendChild(evc.el);
  tl.to(evc.el, { opacity: 1, scale: 1, duration: 1.4, ease: E.ex }, T + 3.6)
    .to(evc.el, { rotateY: -12, rotateX: 4, duration: 8, ease: E.sine }, T + 5.0);

  const shadow = mk('div', 'ev-shadowstage');
  abs(shadow, 1080, 700, 780, 190);
  s.appendChild(shadow);
  tl.from(shadow, { opacity: 0, duration: 1.4 }, T + 3.8);

  const p1 = pill(s, '真实界面 · <span class="mono">课程库</span>', 1080, 766);
  tl.from(p1, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 5.2);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   02 · 点一：回答能点回那一秒（创新点 4：可回溯检索）
   ===================================================================== */
function sceneAnchor(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.5, rays: 1.0, ox: 0.24, oy: 0.72 });

  const ch = chapterHead(s, '02', '点一 · 回答能点回那一秒', 'TRACEABLE');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 316, ['不是「这节讲了什么」，', '是「出自 <span class="kwc">20:11</span> 那一页」。'], { size: 'xs', w: 980 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 500, 840);
  sub.style.fontSize = '24px';
  sub.innerHTML = '每条结论都带来源编号与时间码；点一下，播放器跳回那一秒。';
  s.appendChild(sub);
  reveal(tl, T + 1.5, sub, { stagger: 0.05 });

  /* 时间轴：左栏 122–940（收进一个组，方便整体压暗） */
  const tlWrap = mk('div');
  abs(tlWrap, 0, 0, 1920, 1080);
  s.appendChild(tlWrap);
  const RY = 652, RX0 = 122, RX1 = 940;
  const rail = mk('div');
  abs(rail, RX0, RY, RX1 - RX0, 1);
  rail.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,.5),rgba(123,227,180,.2) 70%,rgba(123,227,180,.05))';
  rail.style.transformOrigin = '0 50%';
  tlWrap.appendChild(rail);
  tl.from(rail, { scaleX: 0, duration: 1.4, ease: E.ex }, T + 2.2);

  const ticks = mk('div', 'hud-ticks');
  abs(ticks, RX0, RY + 3, RX1 - RX0, 9);
  ticks.style.cssText += 'background-size:68px 9px';
  tlWrap.appendChild(ticks);
  tl.from(ticks, { opacity: 0, duration: 1.0 }, T + 2.6);

  const anchors = [['03:12', 0.22], ['11:14', 0.54], ['20:11', 0.86]];
  anchors.forEach((a, i) => {
    const x = RX0 + (RX1 - RX0) * a[1];
    const dot = mk('div');
    abs(dot, x - 6, RY - 6, 12, 12);
    dot.style.cssText += 'border-radius:50%;background:var(--mint);box-shadow:0 0 20px rgba(123,227,180,.9)';
    tlWrap.appendChild(dot);
    tl.from(dot, { scale: 0, duration: 0.5, ease: E.bk }, T + 2.8 + i * 0.26);
    const lab = mk('div', 'mono');
    abs(lab, x - 60, RY + 24, 120);
    lab.style.cssText += 'font-size:15px;text-align:center;color:rgba(234,243,238,.62);letter-spacing:.06em';
    lab.textContent = a[0];
    tlWrap.appendChild(lab);
    tl.from(lab, { opacity: 0, y: 8, duration: 0.6 }, T + 2.9 + i * 0.26);
  });

  const head = mk('div');
  abs(head, RX0, RY - 32, 2, 64);
  head.style.cssText += 'background:linear-gradient(180deg,rgba(99,210,232,0),var(--cyan),rgba(99,210,232,0))';
  tlWrap.appendChild(head);
  tl.fromTo(head, { x: 0, opacity: 0 }, { opacity: 1, duration: 0.3 }, T + 4.2)
    .to(head, { x: (RX1 - RX0) * 0.86, duration: 1.8, ease: 'power2.inOut' }, T + 4.3)
    .to(head, { opacity: 0.35, duration: 0.6 }, T + 6.1);

  const hcap = mk('div', 'tag');
  abs(hcap, RX0, RY + 56, 820);
  hcap.style.cssText += 'font-size:12px;color:rgba(234,243,238,.42)';
  hcap.textContent = '检索按 [S1] [kp:id] [mm:ss–mm:ss] 拼装，随回答一起落库';
  tlWrap.appendChild(hcap);
  tl.from(hcap, { opacity: 0, duration: 0.8 }, T + 6.0);

  /* 证据窗口：右栏 1000–1800 */
  const qtag = mk('div', 'tag');
  abs(qtag, 1000, 172, 800);
  qtag.style.cssText += 'font-size:12px;letter-spacing:.16em';
  qtag.textContent = '真实录屏 · 视频停在 27:12，问「这页为什么用双向广搜」';
  s.appendChild(qtag);
  tl.from(qtag, { opacity: 0, duration: 0.8 }, T + 7.0);

  const qa = evCard('player538', 800, 450, { t0: T + 7.2, rate: 0.9 });
  abs(qa.el, 1000, 206);
  gsap.set(qa.el, { opacity: 0, y: 30, rotateY: -8, transformPerspective: 1500, scale: 0.94 });
  s.appendChild(qa.el);
  tl.to(qa.el, { opacity: 1, y: 0, scale: 1, duration: 1.2, ease: E.ex }, T + 7.2)
    .to(qa.el, { rotateY: -3, duration: 6, ease: E.sine }, T + 8.2);

  const cite = pill(s, '<span class="mono">[kp:302]</span> · <span class="mono">[20:11]</span> · 原句还在', 1002, 692);
  tl.from(cite, { opacity: 0, y: 16, scale: 0.96, duration: 0.7, ease: E.bk }, T + 9.2);
  const jump = pill(s, '点时间码 → 客户端跳回 <span class="mono">20:11</span>', 1002, 748);
  tl.from(jump, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 10.2);

  const stats = statStrip(s, 122, 772, [
    ['<span class="kw">3200</span> 字符', '单次检索预算'],
    ['≤ 520 字符', '单块上限，整块取舍'],
    ['0.82', 'Jaccard 去重阈值'],
    ['5 条', 'A/B 实测命中（注入 1274 字）'],
  ], { w: 830, fs: 34 });
  gsap.set(stats, { opacity: 0, y: 20 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 12.4);

  /* A/B：有依据 vs 没依据 */
  const dim = [hero, sub, stats, hcap, cite, jump, qa.el, qtag];
  tl.to(dim, { opacity: 0, duration: 0.7, ease: E.sine }, T + 18.4);
  tl.to(tlWrap, { opacity: 0.1, duration: 0.7 }, T + 18.4);

  const ab = mk('div');
  abs(ab, 122, 300, 1640, 300);
  s.appendChild(ab);
  const mkBox = (x, w, title, body, tone) => {
    const b = mk('div');
    abs(b, x, 0, w, 268);
    b.style.cssText += `border:1px solid ${tone === 'bad' ? 'rgba(232,118,95,.4)' : 'rgba(123,227,180,.4)'};`
      + 'border-radius:8px;padding:24px 26px;background:linear-gradient(160deg,rgba(10,26,20,.86),rgba(5,11,9,.78))';
    b.innerHTML = `<div class="tag" style="font-size:11px;letter-spacing:.26em;color:${tone === 'bad' ? 'rgba(232,118,95,.9)' : 'rgba(123,227,180,.85)'}">${title}</div>
      <div style="margin-top:16px;font-size:25px;line-height:1.55;color:#e6f2ec">${body}</div>`;
    return b;
  };
  const b1 = mkBox(0, 790, '课程上下文开启', '「用双向广搜，是因为这一层展开的分支数最少。」<span class="mono" style="font-size:14px;color:var(--mint)"> [S2] [kp:302] [20:11–20:44]</span>', 'ok');
  const b2 = mkBox(850, 790, '上下文关闭', '「课程资料里没有讲到这个问题。」<span class="tag" style="font-size:13px"> 无命中就不注入，直接拒答</span>', 'bad');
  ab.appendChild(b1); ab.appendChild(b2);
  gsap.set([b1, b2], { opacity: 0, y: 22 });
  tl.to(b1, { opacity: 1, y: 0, duration: 0.8, ease: E.ex }, T + 19.0)
    .to(b2, { opacity: 1, y: 0, duration: 0.8, ease: E.ex }, T + 19.6);

  const kd = kinetic(s, 122, 640, 1500, '每句都得标出处；引用不存在的编号，会被拦下来。', { fs: 40, hot: [5, 9] });
  gsap.set(kd, { opacity: 0 });
  tl.set(kd, { opacity: 1 }, T + 21.2);
  kineticIn(tl, T + 21.3, kd, { stagger: 0.02 });

  tl.to([ab, kd], { opacity: 0, duration: 0.7, ease: 'power2.in' }, T + dur - 2.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   03 · 点二：整页原图变 PPT（创新点 3）
   ===================================================================== */
function sceneOutput(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.34, warm: 0.55, rays: 0.55, ox: 0.72, oy: 0.3 });

  const ch = chapterHead(s, '03', '点二 · 整页原图变 PPT', 'PIXEL-FAITHFUL');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 300, ['一页，<span class="kw">就是一整张图</span>。'], { size: 'xs', w: 1300 });
  reveal(tl, T + 0.5, hero, { stagger: 0.1 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 404, 1120);
  sub.style.fontSize = '24px';
  sub.innerHTML = '不 OCR、不重排。公式与手写推导原样保留，按第一次出现的时间排页序。';
  s.appendChild(sub);
  reveal(tl, T + 1.2, sub, { stagger: 0.05 });

  /* 纸卡扇形：展开再收成一张 */
  const cards = [];
  for (let i = 0; i < 5; i++) {
    const sh = mk('div', 'sheet');
    abs(sh, 250 + i * 30, 500 - i * 14, 520, 320);
    sh.style.opacity = 0;
    sh.innerHTML = `<div class="corner"></div><div class="slabel" style="position:absolute;left:36px;top:30px">课件合集 · 第 0${i + 3} 页</div>
      <div style="position:absolute;left:36px;top:62px;right:36px;bottom:36px;border-radius:4px;background:linear-gradient(150deg,#efe4d1,#e2d3ba)"></div>
      <div class="pgnum">0${i + 3}</div>`;
    s.appendChild(sh);
    gsap.set(sh, { rotation: -7 + i * 3.4, y: 24 });
    tl.to(sh, { opacity: 0.5, y: 0, duration: 0.8, ease: E.ex }, T + 1.9 + i * 0.09);
    cards.push(sh);
  }
  tl.to(cards, { opacity: 0, duration: 0.65 }, T + 5.0);

  /* 主卡：真实课件页 */
  const page = mk('div', 'sheet');
  abs(page, 96, 512, 700, 356);
  page.style.opacity = 0;
  page.innerHTML = `<div class="corner"></div>
    <div class="slabel" style="position:absolute;left:38px;top:30px">算法笔记 · 第 07 页</div>
    <div class="stitle" style="position:absolute;left:38px;top:52px;font-size:26px">双向广搜</div>
    <div class="tag" style="position:absolute;left:38px;top:90px;font-size:11px;color:rgba(42,33,24,.55)">题目 2 · 零食问题</div>
    <div class="sbody" style="position:absolute;left:38px;top:122px;width:330px;font-size:13px;line-height:1.8">牛奶准备参加学校组织的春游，出发前往包里装一些零食，背包容量为 w，家里一共有 n 袋零食，第 i 个体积为 vi。<br>求总体积不超过背包容量的放法总数。</div>
    <div class="mono" style="position:absolute;left:38px;top:262px;font-size:10.5px;color:rgba(42,33,24,.5)">1 ≤ n ≤ 40，1 &lt; w &lt; 2^31</div>
    <div style="position:absolute;left:38px;top:292px;width:240px;height:1px;background:rgba(42,33,24,.16)"></div>
    <div class="tag" style="position:absolute;left:38px;top:302px;font-size:10.5px;color:rgba(42,33,24,.5)">来源 · 第 05:38 分钟</div>
    <div style="position:absolute;left:396px;top:122px;width:266px;height:150px;border-radius:4px;background:linear-gradient(150deg,#0c1a15,#08120e);border:1px solid rgba(123,227,180,.25)"></div>
    <div class="tag" style="position:absolute;left:396px;top:282px;font-size:10px;color:rgba(42,33,24,.45)">原图 · 不重绘</div>`;
  s.appendChild(page);
  gsap.set(page, { opacity: 0, y: 24, scale: 0.97 });
  tl.to(page, { opacity: 1, y: 0, scale: 1, duration: 1.0, ease: E.ex }, T + 5.3);

  const ptag = pill(s, '<span class="dot"></span>PPTX · 一页一张图', 96, 884);
  tl.from(ptag, { opacity: 0, y: 14, duration: 0.7, ease: E.bk }, T + 6.2);

  /* 四道过滤 */
  const filt = [['去旧裁切', '旧产物直接丢'], ['去模糊', '拉普拉斯方差'], ['去废帧', '包围盒不合格'], ['去重复', '汉明距离 ≤ 10']];
  filt.forEach((f, i) => {
    const row = mk('div');
    abs(row, 826, 516 + i * 68, 404, 58);
    row.style.cssText += 'border-top:1px solid rgba(123,227,180,.28);padding-top:9px';
    row.innerHTML = `<span style="font-size:17px;font-weight:700">${f[0]}</span>
      <span class="tag" style="font-size:11px;margin-left:14px;color:rgba(234,243,238,.42)">${f[1]}</span>`;
    row.style.opacity = 0;
    s.appendChild(row);
    gsap.set(row, { y: 12 });
    tl.to(row, { opacity: 1, y: 0, duration: 0.65, ease: E.ex }, T + 7.0 + i * 0.2);
  });

  const stats = statStrip(s, 826, 796, [
    ['<span class="kw">4.3–5</span> 秒', '组卷本机实测'],
    ['43 KB', '资料包产物'],
  ], { w: 404, fs: 30 });
  gsap.set(stats, { opacity: 0, y: 14 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 8.4);

  /* 证据：WPS 打开产物 */
  const evP = evCard('ppt_open', 570, 320, { t0: T + 8.6, rate: 0.16, offset: 22 });
  abs(evP.el, 1250, 512);
  gsap.set(evP.el, { opacity: 0, y: 20, scale: 0.96 });
  s.appendChild(evP.el);
  tl.to(evP.el, { opacity: 1, y: 0, scale: 1, duration: 1.0, ease: E.ex }, T + 8.6);

  const et = mk('div', 'tag');
  abs(et, 1250, 846, 570);
  et.style.cssText += 'font-size:11px;color:rgba(234,243,238,.38)';
  et.textContent = 'WPS 打开 pptx 产物 · 真实录屏，手写推导未被重排';
  s.appendChild(et);
  tl.from(et, { opacity: 0, duration: 0.7 }, T + 9.2);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   04 · 点三：四轮复习真的催你（创新点 5）
   ===================================================================== */
function sceneReview(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.45, rays: 0.9, ox: 0.3, oy: 0.24 });

  const ch = chapterHead(s, '04', '点三 · 四轮复习真的催你', 'SPACED REVIEW');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 316, ['四轮之后，', '它才算<span class="kw">你的</span>。'], { size: 'sm', w: 720 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 544, 620);
  sub.style.fontSize = '24px';
  sub.innerHTML = 'D+1 / D+3 / D+7 / D+15 各来一次。上一轮没做完，下一轮不排班；当天必做全做完才算打卡。';
  s.appendChild(sub);
  reveal(tl, T + 1.3, sub, { stagger: 0.05 });

  /* 四轮轨道（左栏） */
  const RY = 700, x0 = 122, x1 = 760;
  const rail = mk('div');
  abs(rail, x0, RY, x1 - x0, 1);
  rail.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,.55),rgba(123,227,180,.18))';
  rail.style.transformOrigin = '0 50%';
  s.appendChild(rail);
  tl.from(rail, { scaleX: 0, duration: 1.3, ease: E.ex }, T + 2.0);

  const rounds = [['D+1', '线索·导图·费曼'], ['D+3', '线索·导图·费曼'], ['D+7', '＋薄弱点回流'], ['D+15', '＋总结']];
  rounds.forEach((r, i) => {
    const x = x0 + (x1 - x0) * (i / 3);
    const dot = mk('div');
    abs(dot, x - 9, RY - 9, 18, 18);
    dot.style.cssText += 'border-radius:50%;background:#08130f;border:1px solid rgba(123,227,180,.7)';
    s.appendChild(dot);
    const fill = mk('div');
    abs(fill, x - 5, RY - 5, 10, 10);
    fill.style.cssText += 'border-radius:50%;background:var(--mint);box-shadow:0 0 16px var(--mint);transform:scale(0)';
    s.appendChild(fill);
    tl.to(fill, { scale: 1, duration: 0.45, ease: E.bk }, T + 2.4 + i * 0.46);
    const lab = mk('div', 'mono');
    abs(lab, Math.max(120, x - 62), RY + 24, 124);
    lab.style.cssText += 'text-align:center;font-size:16px;color:#dfeee7';
    lab.textContent = r[0];
    s.appendChild(lab);
    const l2 = mk('div', 'tag');
    abs(l2, Math.max(120, x - 70), RY + 52, 140);
    l2.style.cssText += 'text-align:center;font-size:10px;line-height:1.5';
    l2.textContent = r[1];
    s.appendChild(l2);
    tl.from([lab, l2], { opacity: 0, y: 10, duration: 0.6 }, T + 2.4 + i * 0.46);
  });

  const travel = mk('div');
  abs(travel, x0 - 5, RY - 5, 10, 10);
  travel.style.cssText += 'border-radius:50%;background:var(--cyan);box-shadow:0 0 22px rgba(99,210,232,.9)';
  s.appendChild(travel);
  tl.fromTo(travel, { x: 0, opacity: 0 }, { opacity: 1, duration: 0.3 }, T + 3.4)
    .to(travel, { x: x1 - x0, duration: 2.8, ease: 'power1.inOut' }, T + 3.6)
    .to(travel, { opacity: 0, duration: 0.5 }, T + 6.3);

  /* 复习证据（右栏 1000–1800） */
  const evR = evCard('review_cal', 700, 394, { t0: T + 2.4, rate: 1.0 });
  abs(evR.el, 1000, 200);
  gsap.set(evR.el, { opacity: 0, y: 26 });
  s.appendChild(evR.el);
  tl.to(evR.el, { opacity: 1, y: 0, duration: 1.0, ease: E.ex }, T + 2.4);

  const rtag = mk('div', 'tag');
  abs(rtag, 1000, 168, 700);
  rtag.style.cssText += 'font-size:12px;letter-spacing:.16em';
  rtag.textContent = '真实录屏 · 复习月历与打卡';
  s.appendChild(rtag);
  tl.from(rtag, { opacity: 0, duration: 0.7 }, T + 2.2);

  const steps = [['线索推理', '2–4 轮，末轮加干扰项'], ['费曼追问', '最多 3 问，说不会就停'], ['薄弱点回流', '答错的进导图']];
  steps.forEach((st, i) => {
    const box = mk('div');
    abs(box, 1000 + i * 234, 620, 220, 96);
    box.style.cssText += 'border-top:1px solid rgba(123,227,180,.35);padding-top:12px';
    box.innerHTML = `<div style="font-size:18px;font-weight:700">${st[0]}</div>
      <div class="tag" style="font-size:11px;margin-top:8px;line-height:1.5;color:rgba(234,243,238,.45)">${st[1]}</div>`;
    box.style.opacity = 0;
    s.appendChild(box);
    gsap.set(box, { y: 14 });
    tl.to(box, { opacity: 1, y: 0, duration: 0.7, ease: E.ex }, T + 7.2 + i * 0.3);
  });

  const p2 = pill(s, '不是导出计划 · 是真的会来问你', 1000, 730);
  tl.from(p2, { opacity: 0, y: 14, duration: 0.7, ease: E.bk }, T + 8.6);

  const stats = statStrip(s, 122, 794, [
    ['3 问', '费曼追问上限'],
    ['补卡', '只补当月原日期'],
    ['串行', '上轮未完不排下轮'],
    ['6 张表', '复习状态存在库里'],
  ], { w: 1560, fs: 36 });
  gsap.set(stats, { opacity: 0, y: 18 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 10.0);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   05 · 支撑一：读窗口，不录屏（创新点 1）
   ===================================================================== */
function sceneCapture(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.4, rays: 0.75, ox: 0.5, oy: 0.86 });

  const ch = chapterHead(s, '05', '支撑一 · 读窗口，不录屏', 'WINDOW CAPTURE');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 318, ['不是录屏，', '是<span class="kw">读那个窗口</span>。'], { size: 'sm', w: 940 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 556, 640);
  sub.style.fontSize = '24px';
  sub.innerHTML = '浏览器插件拿不到画面，录屏要人手动开停。我们走第四条：直接读桌面客户端的窗口。';
  s.appendChild(sub);
  reveal(tl, T + 1.3, sub, { stagger: 0.05 });

  const PY = 728;
  const rail = mk('div');
  abs(rail, 150, PY, 1500, 1);
  rail.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,.55),rgba(123,227,180,.22) 72%,rgba(123,227,180,0))';
  rail.style.transformOrigin = '0 50%';
  s.appendChild(rail);
  tl.from(rail, { scaleX: 0, duration: 1.3, ease: E.ex }, T + 1.8);

  const nodes = [
    ['选窗', 'user32 枚举 · 进程/类名/DPI'],
    ['满屏判定', '占比 ≥ 0.85 · 进 2 s 退 3 s'],
    ['质量门 + 判重', '拉普拉斯方差 · 256 位 dHash'],
    ['只在该采时采', '授权 + 播放中 + 满屏'],
  ];
  const nx = [230, 660, 1090, 1520];
  nodes.forEach((n, i) => {
    const nd = mk('div', 'node');
    nd.innerHTML = '<div class="core"></div>';
    abs(nd, nx[i] - 24, PY - 24);
    s.appendChild(nd);
    const ring = mk('div', 'ring');
    abs(ring, nx[i] - 24, PY - 24, 48, 48);
    s.appendChild(ring);
    tl.from(nd, { scale: 0, opacity: 0, duration: 0.55, ease: E.bk }, T + 2.1 + i * 0.2)
      .from(ring, { scale: 0.4, opacity: 0.9, duration: 0.9, ease: E.ex }, T + 2.1 + i * 0.2)
      .to(ring, { scale: 1.5, opacity: 0, duration: 0.9, ease: 'power2.out' }, T + 2.15 + i * 0.2);
    const t1 = mk('div');
    abs(t1, nx[i] - 100, PY + 42, 200);
    t1.style.cssText += 'text-align:center;font-size:22px;font-weight:700';
    t1.textContent = n[0];
    s.appendChild(t1);
    const t2 = mk('div', 'tag');
    abs(t2, nx[i] - 120, PY + 76, 240);
    t2.style.cssText += 'text-align:center;font-size:11px;line-height:1.5';
    t2.textContent = n[1];
    s.appendChild(t2);
    tl.from([t1, t2], { opacity: 0, y: 12, duration: 0.65, ease: E.q }, T + 2.35 + i * 0.2);
  });

  const e1 = evCard('cap_list', 540, 304, { t0: T + 5.0, rate: 0.8 });
  abs(e1.el, 1130, 158);
  gsap.set(e1.el, { rotation: -4, scale: 0.9, opacity: 0, transformPerspective: 1400 });
  s.appendChild(e1.el);
  tl.to(e1.el, { opacity: 1, scale: 1, duration: 1.0, ease: E.ex }, T + 5.0)
    .to(e1.el, { rotation: -2.2, duration: 7, ease: E.sine }, T + 5.8);

  const e2 = evCard('cap_progress', 420, 236, { t0: T + 6.0, rate: 1.1 });
  abs(e2.el, 1250, 492);
  gsap.set(e2.el, { rotation: 3, scale: 0.92, opacity: 0, transformPerspective: 1400 });
  s.appendChild(e2.el);
  tl.to(e2.el, { opacity: 1, scale: 1, duration: 1.0, ease: E.ex }, T + 6.0)
    .to(e2.el, { rotation: 1.4, duration: 7, ease: E.sine }, T + 6.9);

  const l1 = mk('div');
  abs(l1, 1048, 300, 100, 1);
  l1.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,0),rgba(123,227,180,.6));transform-origin:100% 50%';
  s.appendChild(l1);
  tl.from(l1, { scaleX: 0, duration: 0.8, ease: E.ex }, T + 5.5);

  const stats = statStrip(s, 122, 826, [
    ['1 s / 2 s', '采集节拍 / 取帧间隔'],
    ['<span class="kw">+14 MB/s</span>', '旧取帧方式的内存增速，已改常驻流'],
    ['455 ms', '字幕 OCR 全链路 p50（p95 468）'],
    ['11–21 ms', 'OCR 引擎本身耗时'],
  ], { w: 1640 });
  gsap.set(stats, { opacity: 0, y: 20 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 7.6);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   06 · 支撑二：三级字幕（创新点 2）
   ===================================================================== */
function sceneASR(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.4, rays: 0.85, ox: 0.32, oy: 0.2 });

  const ch = chapterHead(s, '06', '支撑二 · 字幕优先，离线兜底', 'SUBTITLE FIRST');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 296, ['能省就省，', '省不掉就<span class="kw">本机跑</span>。'], { size: 'sm', w: 1120 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 520, 760);
  sub.style.fontSize = '24px';
  sub.innerHTML = '三级降级：字幕够用就不跑模型；字幕断了等 15 秒，再拉官方轨道；实在没有，才跑随包的离线模型。';
  s.appendChild(sub);
  reveal(tl, T + 1.3, sub, { stagger: 0.05 });

  const tiers = [
    ['第一级', '字幕轨', '覆盖率 ≥ 60% 直接用，同时停掉语音识别', '覆盖率 ≥ 60%'],
    ['第二级', '官方接口', '字幕轨先给 15 s 宽限，仍无输出再兜底', '15 s 宽限'],
    ['第三级', '离线 ASR', 'SenseVoice int8 + sherpa-onnx，随包分发', '断网可转写'],
  ];
  tiers.forEach((t, i) => {
    const box = mk('div');
    abs(box, 122 + i * 560, 618, 520, 182);
    box.style.cssText += 'border:1px solid rgba(123,227,180,.28);border-radius:8px;padding:22px 24px;'
      + 'background:linear-gradient(160deg,rgba(10,26,20,.72),rgba(5,11,9,.5))';
    box.innerHTML = `<div class="tag" style="font-size:11px;letter-spacing:.26em;color:rgba(123,227,180,.8)">${t[0]}</div>
      <div style="font-size:30px;font-weight:700;margin-top:10px">${t[1]}</div>
      <div class="tag" style="font-size:12px;line-height:1.6;margin-top:12px;color:rgba(234,243,238,.48)">${t[2]}</div>
      <div class="mono" style="position:absolute;right:22px;top:22px;font-size:13px;color:var(--mint)">${t[3]}</div>`;
    box.style.opacity = 0;
    s.appendChild(box);
    gsap.set(box, { y: 24 });
    tl.to(box, { opacity: 1, y: 0, duration: 0.8, ease: E.ex }, T + 2.6 + i * 0.45);
    const ar = mk('div');
    abs(ar, 122 + i * 560 + 520, 730, 40, 1);
    ar.style.cssText += 'background:rgba(123,227,180,.45)';
    if (i < 2) {
      s.appendChild(ar);
      tl.from(ar, { scaleX: 0, duration: 0.5, ease: E.ex }, T + 3.0 + i * 0.45);
    }
  });

  const ev1 = evCard('cap_progress', 420, 236, { t0: T + 6.2, rate: 0.5 });
  abs(ev1.el, 1400, 176);
  gsap.set(ev1.el, { opacity: 0, x: -20 });
  s.appendChild(ev1.el);
  tl.to(ev1.el, { opacity: 1, x: 0, duration: 1.0, ease: E.ex }, T + 6.2);

  const stats = statStrip(s, 122, 820, [
    ['275 MB', '安装包体积'],
    ['<span class="kw">249 MB</span>', '其中离线语音模型'],
    ['68 种', '不用上传，不上云'],
  ], { w: 1640 });
  gsap.set(stats, { opacity: 0, y: 20 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 8.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   07 · 支撑三：桌宠是状态的出口（创新点 6）
   ===================================================================== */
/* v4：真实录屏按局部裁切单独取出，和动效做三层合成
   —— 玻璃面板（透视 + 边缘高光 + 反射）、屏幕空间光晕、接触阴影 */

// 一块真的「玻璃面板」：透视、反射高光、贴地投影
function panel3d(parent, id, x, y, w, h, o = {}) {
  const holder = mk('div');
  abs(holder, x, y, w, h);
  holder.style.perspective = (o.persp || 1900) + 'px';
  const inner = mk('div');
  abs(inner, 0, 0, w, h);
  inner.style.transformStyle = 'preserve-3d';
  const card = evCard(id, w, h, { t0: o.t0, rate: o.rate || 1, offset: o.offset || 0, radius: o.radius || 12, scan: false });
  abs(card.el, 0, 0, w, h);
  card.el.style.boxShadow = '0 58px 150px rgba(0,0,0,.9), 0 12px 40px rgba(0,0,0,.6),'
    + '0 0 0 1px rgba(123,227,180,.22), 0 0 70px rgba(99,210,232,.12)';
  const rim = card.el.querySelector('.rim');
  rim.style.borderRadius = (o.radius || 12) + 'px';
  rim.style.boxShadow = 'inset 0 1px 0 rgba(255,255,255,.32), inset 0 0 0 1px rgba(123,227,180,.16)';
  card.el.querySelector('.grade').style.background =
    'linear-gradient(158deg, rgba(10,32,26,.20) 0%, rgba(0,0,0,0) 44%, rgba(2,8,6,.36) 100%)';
  card.el.querySelector('img').style.filter = 'saturate(.92) contrast(1.05) brightness(.94)';
  inner.appendChild(card.el);
  holder.appendChild(inner);
  parent.appendChild(holder);
  return { holder, inner, card };
}

// 暗底上取出的真实形象：屏幕混合 + 径向羽化，避免一块方形背景贴在暗场里
function floatSprite(parent, id, x, y, w, o = {}) {
  const h = o.h || w * (o.ar || 1.237);
  const holder = mk('div');
  abs(holder, x, y, w, h);
  const img = mk('img');
  img.style.cssText += 'width:100%;height:100%;object-fit:contain;display:block;';
  img.style.mixBlendMode = 'screen';
  img.style.filter = o.filter || 'brightness(1.03) contrast(1.08) saturate(1.03)';
  if (o.mask) {
    img.style.webkitMaskImage = o.mask;
    img.style.maskImage = o.mask;
  }
  img.src = `/assets/ev/${id}/0001.jpg`;
  holder.appendChild(img);
  addPlate(img, id, o.t0, { rate: o.rate || 1, offset: o.offset || 0 });
  parent.appendChild(holder);
  return { holder, img };
}

// 场景内的光扫：跟着场景时间轴走，不经过 master
function lightSweep(parent, tl, at, o = {}) {
  const b = mk('div');
  const w = o.w || 1500;
  b.style.cssText += `position:absolute;left:${o.x != null ? o.x : 0}px;top:${o.y != null ? o.y : 0}px;`
    + `width:${w}px;height:${o.h || 1080}px;z-index:20;pointer-events:none;`
    + `transform:rotate(${o.rot != null ? o.rot : -14}deg) translateX(-140%);`
    + 'background:linear-gradient(90deg,rgba(0,0,0,0) 0%,'
    + (o.warm
      ? 'rgba(242,230,210,.14) 44%,rgba(255,246,232,.40) 50%,rgba(242,230,210,.12) 56%'
      : 'rgba(160,255,220,.11) 44%,rgba(215,255,240,.34) 50%,rgba(123,227,180,.10) 56%')
    + ',rgba(0,0,0,0) 100%)';
  parent.appendChild(b);
  tl.to(b, { x: o.dist || 2300, duration: o.dur || 0.95, ease: 'power2.inOut' }, at)
    .set(b, { display: 'none' }, at + (o.dur || 0.95) + 0.05);
  return b;
}

function sceneWidget(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.46, rays: 0.95, ox: 0.7, oy: 0.72 });
  const SHORT = IS_SHORT;

  const ch = chapterHead(s, '07', '支撑三 · 桌宠是状态的出口', 'COMPANION');
  chapterIn(tl, T + 0.12, ch);

  /* ---------- A：真实悬浮窗 + 真实桌宠 ---------- */
  const hero = heroBlock(s, 120, SHORT ? 284 : 306,
    ['它住在屏幕角落，', '却<span class="kw">知道你在干什么</span>。'], { size: 'sm', w: 860 });
  reveal(tl, T + 0.4, hero, { stagger: 0.11 });

  let sub = null;
  if (!SHORT) {
    sub = mk('p', 'sub');
    abs(sub, 122, 552, 760);
    sub.style.fontSize = '24px';
    sub.innerHTML = '悬浮层就叠在课程窗口上：笔记、时间锚点、复习入口都在这一小块里；不抢焦点，也不挡字幕。';
    s.appendChild(sub);
    reveal(tl, T + 1.14, sub, { stagger: 0.04 });
  }

  // 窗后一团冷光，给玻璃面板一个环境
  const glow = mk('div');
  abs(glow, 830, 40, 940, 940);
  glow.style.cssText += 'border-radius:50%;pointer-events:none;'
    + 'background:radial-gradient(circle,rgba(99,210,232,.15) 0%,rgba(123,227,180,.06) 44%,rgba(0,0,0,0) 72%);'
    + 'filter:blur(10px)';
  s.appendChild(glow);
  gsap.set(glow, { opacity: 0 });
  tl.to(glow, { opacity: 1, duration: 1.6, ease: E.sine }, T + 1.35);

  const panel = panel3d(s, 'win_v4', 992, 186, 496, 614, { t0: T + 1.55, rate: 0.62 });
  gsap.set(panel.inner, { rotationY: -14, rotationX: 2.6, z: -90, opacity: 0 });
  tl.to(panel.inner, { rotationY: -4.5, rotationX: 0.7, z: 0, opacity: 1, duration: 1.55, ease: E.ex }, T + 1.5);
  tl.to(panel.inner, { rotationY: -2.2, z: 30, duration: dur - 3.4, ease: 'sine.inOut' }, T + 3.1);
  tl.to(panel.holder, { y: -7, duration: 4.2, ease: E.sine, yoyo: true, repeat: 8 }, T + 3.3);
  lightSweep(s, tl, T + 2.45, { x: 700, w: 900, y: 100, h: 780, rot: -18, dur: 1.2, dist: 1150 });

  let shadow = null;
  if (!SHORT) {
    shadow = mk('div');
    abs(shadow, 890, 792, 720, 120);
    shadow.style.cssText += 'border-radius:50%;pointer-events:none;'
      + 'background:radial-gradient(ellipse at 50% 50%,rgba(0,0,0,.9),rgba(0,0,0,0) 70%);filter:blur(20px)';
    s.appendChild(shadow);
    tl.from(shadow, { opacity: 0, duration: 1.4, ease: E.sine }, T + 1.9);
  }

  const pet = floatSprite(s, 'pet_v4', 1448, 434, 316, { t0: T + 1.95, rate: 1 });
  // 位移必须落在 img 上：父级一旦有 transform 就会形成独立混合组，screen 就失效了
  gsap.set(pet.img, { y: 30, opacity: 0, scale: 0.95 });
  tl.to(pet.img, { y: 0, opacity: 1, scale: 1, duration: 1.25, ease: E.ex }, T + 1.9);
  tl.to(pet.img, { y: -10, duration: 2.6, ease: E.sine, yoyo: true, repeat: 8 }, T + 3.1);

  const bub = pill(s, '<span class="mono">D+3</span> 该复习了', 1498, 372);
  bub.style.fontSize = '17px';
  tl.from(bub, { opacity: 0, y: 12, scale: 0.96, duration: 0.7, ease: E.bk }, T + 2.85);

  let ptA = null;
  if (!SHORT) {
    ptA = proofTag(s, '真实录屏 · 悬浮层叠在课程窗口上', 782);
    gsap.set(ptA, { opacity: 0 });
    tl.to(ptA, { opacity: 1, duration: 0.8, ease: E.q }, T + 3.25);
  }

  /* ---------- 三个 Windows 坑 ---------- */
  const holes = [
    ['置顶会被抢', '1.5 s 看门狗钉回首位，只改 z 序不抢焦点'],
    ['独占全屏盖不住', '500 ms 检测前台，全屏就主动让位'],
    ['会被截进课件', 'overlay 开内容保护，排除在采集之外'],
  ];
  const pitY = SHORT ? 520 : 478;
  const pitStep = SHORT ? 64 : 76;
  const pitAt = SHORT ? 3.15 : 15.35;
  holes.forEach((h, i) => {
    const box = mk('div');
    abs(box, 122, pitY + i * pitStep, SHORT ? 700 : 640, 58);
    box.style.cssText += 'border-top:1px solid rgba(123,227,180,.34);padding-top:14px';
    box.innerHTML = `<span style="font-size:${SHORT ? 18 : 20}px;font-weight:700">${h[0]}</span>
      <span class="tag" style="font-size:11.5px;margin-left:12px;color:rgba(234,243,238,.44)">${h[1]}</span>`;
    box.style.opacity = 0;
    s.appendChild(box);
    gsap.set(box, { y: 16 });
    tl.to(box, { opacity: 1, y: 0, duration: 0.7, ease: E.ex }, T + pitAt + i * 0.28);
  });

  const stats = statStrip(s, 122, SHORT ? 772 : 792, [
    ['7 draw call', '桌宠实机渲染调用'],
    ['9,414 三角面', '单一 GLB，334,412 B'],
    ['1.5 s', '置顶看门狗周期'],
    ['500 ms', '前台全屏检测周期'],
  ], { w: 1660, fs: SHORT ? 30 : 36 });
  gsap.set(stats, { opacity: 0, y: 20 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + (SHORT ? 4.6 : 16.55));

  /* ---------- B：形象墙（只进主版） ---------- */
  if (!SHORT) {
    const outAt = T + 8.92;
    tl.to([panel.holder, glow], { opacity: 0, x: -26, duration: 0.5, ease: 'power2.in' }, outAt);
    tl.to(pet.img, { opacity: 0, x: 30, duration: 0.5, ease: 'power2.in' }, outAt);
    tl.to([hero, sub], { opacity: 0, y: -14, duration: 0.45, ease: 'power2.in' }, outAt);
    tl.to([bub, shadow, ptA], { opacity: 0, duration: 0.4 }, outAt);

    const cap = heroBlock(s, 120, 292, ['同一只桌宠，<span class="kw">六款形象</span>可换。'], { size: 'xs', w: 1500 });
    reveal(tl, T + 9.35, cap, { stagger: 0.06, dur: 0.85 });
    const capSub = mk('p', 'sub');
    abs(capSub, 122, 398, 1200);
    capSub.style.fontSize = '21px';
    capSub.innerHTML = '形象可替换，状态不变：采集、生成、复习都由它转达。';
    s.appendChild(capSub);
    reveal(tl, T + 9.95, capSub, { stagger: 0.04 });

    const strip = floatSprite(s, 'pet_skins', 120, 468, 1680, {
      h: 299, t0: T + 9.5, rate: 1,
      mask: 'linear-gradient(90deg, rgba(0,0,0,0) 0%, #000 5%, #000 95%, rgba(0,0,0,0) 100%)',
      filter: 'brightness(1.06) contrast(1.05) saturate(1.05)',
    });
    gsap.set(strip.img, { opacity: 0, y: 26, scale: 0.985 });
    tl.to(strip.img, { opacity: 1, y: 0, scale: 1, duration: 1.1, ease: E.ex }, T + 9.42);
    tl.to(strip.img, { y: -8, duration: 4.0, ease: E.sine }, T + 9.95);
    lightSweep(s, tl, T + 10.35, { x: 0, w: 1200, y: 400, h: 430, rot: -6, dur: 1.3, dist: 2200 });

    const ptB = proofTag(s, '真实录屏 · 桌宠形象墙', 792);
    gsap.set(ptB, { opacity: 0 });
    tl.to(ptB, { opacity: 1, duration: 0.8, ease: E.q }, T + 10.55);

    tl.to([cap, capSub, strip.img, ptB], { opacity: 0, y: -18, duration: 0.45, ease: 'power2.in' }, T + 14.05);

    /* ---------- C：Windows 上活下来 + 材质特写 ---------- */
    const hero2 = heroBlock(s, 120, 272, ['在 Windows 上活下来，', '比画出来难。'], { size: 'xs', w: 1000 });
    reveal(tl, T + 14.55, hero2, { stagger: 0.1 });

    const sglow = mk('div');
    abs(sglow, 1130, 90, 860, 860);
    sglow.style.cssText += 'border-radius:50%;pointer-events:none;'
      + 'background:radial-gradient(circle,rgba(99,210,232,.16) 0%,rgba(80,140,255,.06) 46%,rgba(0,0,0,0) 74%);'
      + 'filter:blur(16px)';
    s.appendChild(sglow);
    gsap.set(sglow, { opacity: 0 });
    tl.to(sglow, { opacity: 1, duration: 1.8, ease: E.sine }, T + 14.4);

    const sph = floatSprite(s, 'pet_sphere', 1286, 244, 448, {
      ar: 1, t0: T + 14.4, rate: 1,
      mask: 'radial-gradient(circle closest-side at 50% 50%, #000 86%, rgba(0,0,0,0) 100%)',
      filter: 'brightness(1.05) contrast(1.06) saturate(1.06)',
    });
    gsap.set(sph.img, { opacity: 0, scale: 0.9 });
    tl.to(sph.img, { opacity: 1, scale: 1, duration: 1.4, ease: E.ex }, T + 14.45);
    tl.to(sph.img, { scale: 1.045, duration: 6.0, ease: 'sine.inOut' }, T + 15.95);
    lightSweep(s, tl, T + 17.1, { x: 900, w: 1000, y: 120, h: 820, rot: -20, dur: 1.25, dist: 1300 });
  }

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   08 · 支撑四：工程底座
   ===================================================================== */
function sceneBase(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.36, rays: 0.6, ox: 0.5, oy: 0.12 });

  const ch = chapterHead(s, '08', '支撑四 · 一条契约，一个写入者', 'ARCHITECTURE');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 318, ['三条纪律，', '一份<span class="kw">契约</span>。'], { size: 'sm', w: 900 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });
  const sub = mk('p', 'sub');
  abs(sub, 122, 548, 700);
  sub.style.fontSize = '24px';
  sub.innerHTML = '渲染层不碰文件、数据库和网络；主进程不解析业务语义、不写库；只有 core 写 SQLite。';
  s.appendChild(sub);
  reveal(tl, T + 1.3, sub, { stagger: 0.05 });

  // 三层架构
  const layers = [
    ['渲染层', 'window.cc.* 只拿 IPC', 0],
    ['主进程 core', '采集 · 字幕 · 知识点 · 组卷 · 检索 · 复习', 1],
    ['SQLite', '唯一写入者 · 迁移 13 版 · 36 条建表', 2],
  ];
  layers.forEach((l, i) => {
    const box = mk('div');
    abs(box, 880, 300 + i * 120, 900, 96);
    box.style.cssText += 'border:1px solid rgba(123,227,180,.3);border-radius:8px;padding:18px 24px;'
      + 'background:linear-gradient(120deg,rgba(10,26,20,.8),rgba(5,11,9,.55))';
    box.innerHTML = `<div style="font-size:22px;font-weight:700">${l[0]}</div>
      <div class="tag" style="font-size:12px;margin-top:8px">${l[1]}</div>`;
    box.style.opacity = 0;
    s.appendChild(box);
    gsap.set(box, { x: 24 });
    tl.to(box, { opacity: 1, x: 0, duration: 0.8, ease: E.ex }, T + 2.4 + i * 0.3);
    if (i < 2) {
      const arrow = mk('div');
      abs(arrow, 902, 398 + i * 120, 2, 20);
      arrow.style.cssText += 'background:linear-gradient(180deg,rgba(123,227,180,.6),rgba(123,227,180,.1))';
      s.appendChild(arrow);
      tl.from(arrow, { scaleY: 0, duration: 0.4, ease: E.ex }, T + 2.7 + i * 0.3);
    }
  });

  const stats = statStrip(s, 122, 780, [
    ['<span class="kw">86</span> 个 RPC', '契约集中在 packages/shared'],
    ['17890', '固定回环端口 · token + Origin'],
    ['13 版迁移', '全部幂等，user_version 自增'],
    ['36 条建表', '含迁移中的重建表'],
  ], { w: 1640 });
  gsap.set(stats, { opacity: 0, y: 20 });
  tl.to(stats, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 4.4);

  const note = mk('div', 'tag');
  abs(note, 122, 900, 1600);
  note.style.cssText += 'font-size:12px;color:rgba(234,243,238,.36)';
  note.textContent = '失败可解释：截帧丢弃带 reason、字幕缺失带降级文案、检索无命中直接拒答——三处都不允许「假装成功」。';
  s.appendChild(note);
  tl.from(note, { opacity: 0, duration: 0.8 }, T + 6.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   09 · 边界
   ===================================================================== */
function sceneBoundary(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.28, rays: 0.45, ox: 0.5, oy: 0.5 });

  const ch = chapterHead(s, '09', '边界', 'BOUNDARY');
  chapterIn(tl, T + 0.15, ch);

  const hero = heroBlock(s, 120, 318, ['说清楚它<span class="kw">不做</span>什么。'], { size: 'sm', w: 1200 });
  reveal(tl, T + 0.5, hero, { stagger: 0.1 });

  const rows = [
    ['平台', '只有 Windows x64（10 1809+ / 11）', '不报「全平台」'],
    ['来源', '只认哔哩哔哩 Windows 客户端窗口', '网页课只取进度与字幕，没有画面帧'],
    ['模型', '只接 DeepSeek 文本模型，图片先本机 OCR', '不接多模态，不发画面帧'],
    ['产出', 'PPT 是图片版，不可编辑', '刻意取舍，换公式不被猜错'],
    ['离线性', '识别与 OCR 可完全离线，提问需要联网', '只发文本上下文'],
  ];
  rows.forEach((r, i) => {
    const row = mk('div');
    abs(row, 122, 470 + i * 88, 1640, 80);
    row.style.cssText += 'border-top:1px solid rgba(234,243,238,.1);display:flex;align-items:baseline';
    row.innerHTML = `<span class="tag" style="width:110px;font-size:11px;letter-spacing:.24em;color:rgba(123,227,180,.75)">${r[0]}</span>
      <span style="flex:1;font-size:23px">${r[1]}</span>
      <span class="tag" style="width:420px;text-align:right;font-size:12px;color:rgba(234,243,238,.38)">${r[2]}</span>`;
    row.style.opacity = 0;
    s.appendChild(row);
    gsap.set(row, { y: 14 });
    tl.to(row, { opacity: 1, y: 0, duration: 0.7, ease: E.ex }, T + 1.8 + i * 0.3);
  });

  const red = mk('div');
  abs(red, 122, 928, 1640, 1);
  red.style.cssText += 'background:linear-gradient(90deg,rgba(232,118,95,.5),rgba(232,118,95,0))';
  s.appendChild(red);
  const rt = mk('div', 'tag');
  abs(rt, 122, 942, 1600);
  rt.style.cssText += 'font-size:13px;color:rgba(232,118,95,.72)';
  rt.textContent = '不做自动答题、不做代刷课；没有通用评测集，因此不报任何准确率数字。';
  s.appendChild(rt);
  tl.from([red, rt], { opacity: 0, duration: 0.8 }, T + 4.2);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* =====================================================================
   10 · 收尾
   ===================================================================== */
function sceneEnd(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  glCue(T, T + dur, { amp: 0.5, rays: 0.9, ox: 0.22, oy: 0.5 });

  const ghost = mk('div');
  abs(ghost, 1090, 292, 780);
  ghost.style.cssText += 'font-family:var(--mono);font-size:190px;letter-spacing:-.02em;color:rgba(123,227,180,.055);line-height:1';
  ghost.textContent = '20:11';
  s.appendChild(ghost);
  tl.from(ghost, { opacity: 0, x: 26, duration: 1.8, ease: E.ex }, T + 0.2);

  const logo = logoMark(120, 396, 104);
  s.appendChild(logo);
  const wm = mk('div');
  abs(wm, 264, 392, 260, 64);
  wm.style.cssText += 'font-size:52px;font-weight:700;letter-spacing:.08em';
  wm.textContent = '同砚';
  s.appendChild(wm);
  const en = mk('div');
  abs(en, 268, 458, 900, 40);
  en.style.cssText += 'font-family:var(--mono);font-size:16px;letter-spacing:.46em;color:rgba(234,243,238,.62)';
  en.textContent = 'STUDYMATE';
  s.appendChild(en);
  const tg = mk('div');
  abs(tg, 268, 522, 900, 44);
  tg.style.cssText += 'font-size:28px;color:#cfe0d6';
  tg.textContent = '把听懂这件事，变短。';
  s.appendChild(tg);

  tl.from(logo, { opacity: 0, scale: 0.94, duration: 0.8, ease: E.ex }, T + 0.5)
    .from(wm, { opacity: 0, y: 12, duration: 0.8, ease: E.q }, T + 0.8)
    .from(en, { opacity: 0, letterSpacing: '0.7em', duration: 1.0, ease: E.ex }, T + 1.0)
    .from(tg, { opacity: 0, y: 12, duration: 0.8, ease: E.q }, T + 1.4);

  const rule = mk('div');
  abs(rule, 120, 620, 1680, 1);
  rule.style.cssText += 'background:linear-gradient(90deg,rgba(234,243,238,.22),rgba(234,243,238,.04));transform-origin:0 50%';
  s.appendChild(rule);
  tl.from(rule, { scaleX: 0, duration: 1.2, ease: E.ex }, T + 1.8);

  const foot = mk('div', 'tag');
  abs(foot, 122, 650, 1300);
  foot.style.cssText += 'font-size:14px;letter-spacing:.06em;line-height:2;color:rgba(234,243,238,.5)';
  foot.innerHTML = 'Windows 桌面端 · 数据留本机 · 图片只本地 OCR<br>提问与检索文字会发往 DeepSeek';
  s.appendChild(foot);
  tl.from(foot, { opacity: 0, duration: 0.9 }, T + 2.2);

  const yr = mk('div', 'tag');
  abs(yr, 1500, 650, 300);
  yr.style.cssText += 'font-size:12px;letter-spacing:.2em;text-align:right;color:rgba(234,243,238,.3)';
  yr.textContent = '0.6.42';
  s.appendChild(yr);
  tl.from(yr, { opacity: 0, duration: 0.9 }, T + 2.4);

  tl.to([hud.querySelector('.hud-baseline'), hud.querySelector('.hud-ticks'), hud.querySelector('.hud-br')], { opacity: 0.2, duration: 1.0 }, T + 0.6);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 组装 ================= */
async function boot() {
  EV = await (await fetch('/assets/ev/index.json')).json();
  master = gsap.timeline({ paused: true, defaults: { ease: 'none' } });

  // [场景, 内容时长, 倍速]。短版是重剪，不是把长版硬压
  const plan = IS_SHORT
    ? [[sceneIntro, 8, 1.4], [scenePosition, 6, 1.5], [sceneAnchor, 20, 1.35],
       [sceneOutput, 16, 1.4], [sceneReview, 14, 1.45], [sceneCapture, 9, 1.6],
       [sceneASR, 9, 1.5], [sceneWidget, 9, 1.5], [sceneBoundary, 9, 1.4], [sceneEnd, 8, 1.2]]
    : [[sceneIntro, 22, 1], [scenePosition, 14, 1], [sceneAnchor, 30, 1], [sceneOutput, 26, 1],
       [sceneReview, 24, 1], [sceneCapture, 22, 1], [sceneASR, 18, 1], [sceneWidget, 22, 1],
       [sceneBase, 16, 1], [sceneBoundary, 14, 1], [sceneEnd, 12, 1]];

  let p = 0;
  const info = [];
  let plateMark = 0;
  for (const [fn, dur, k] of plan) {
    const cap = [];
    const origAdd = master.add.bind(master);
    master.add = function (tl) { cap.push(tl); return this; };
    fn(0, dur);
    master.add = origAdd;
    // 场景里登记的帧序列是「场景内时间」，这里换算成全片绝对时间
    // （v3 漏了这一步，证据层实际一直停在第一帧）
    for (let i = plateMark; i < plates.length; i++) {
      const pl = plates[i];
      pl.start = p + pl.start / k;
      pl.rate *= k;
    }
    plateMark = plates.length;
    const tl = cap[0];
    if (k !== 1) tl.timeScale(k);
    const real = dur / k;
    origAdd(tl, p);
    info.push({ fn, start: p, real, k });
    p += real;
  }

  /* 章节标记：名称与编号全片统一 */
  const meta = {
    sceneIntro: ['00 / 10', '引子'],
    scenePosition: ['01 / 10', '定位'],
    sceneAnchor: ['02 / 10', '点一'],
    sceneOutput: ['03 / 10', '点二'],
    sceneReview: ['04 / 10', '点三'],
    sceneCapture: ['05 / 10', '支撑一'],
    sceneASR: ['06 / 10', '支撑二'],
    sceneWidget: ['07 / 10', '支撑三'],
    sceneBase: ['08 / 10', '支撑四'],
    sceneBoundary: ['09 / 10', '边界'],
    sceneEnd: ['10 / 10', '收尾'],
  };
  marks.length = 0;
  info.forEach((it) => {
    const m = meta[it.fn.name];
    setMark(it.start + 0.3 / it.k, m[0], m[1]);
  });

  // 依赖绝对时间的粒子
  converge = { from: info[0].start + 6.0 / info[0].k, to: info[0].start + 7.4 / info[0].k, cx: 960, cy: 420 };
  const ci = info.findIndex((x) => x.fn === sceneCapture);
  if (ci >= 0) {
    streams.push({ x0: 150, x1: 1650, y: 760, from: info[ci].start + 2.6 / info[ci].k, to: info[ci].start + 18.5 / info[ci].k, amp: 4, count: 28 });
  }

  // 转场（v4 更克制：短切为主，只在三个落点用光扫）
  info.slice(1).forEach((it, i) => {
    const b = it.start;
    const prev = info[i].fn.name;
    if (prev === 'sceneAnchor' || prev === 'sceneASR' || prev === 'sceneWidget') sweep(b - 0.5, prev === 'sceneAnchor');
    else wipe(b - 0.42, { dur: 0.62 });
  });

  master.totalDuration(p);
  window.__duration = p;
  window.__ready = true;
}

window.__seek = async (t) => {
  master.seek(t, false);
  let cur = { no: '00 / 10', cn: '引子' };
  for (const m of marks) if (m.t <= t) cur = m;
  hudNo.textContent = cur.no;
  hudChap.textContent = cur.cn;
  const ff = Math.floor((t % 1) * FPS);
  hudTC.textContent = `T+ ${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
  drawFX(t);
  applyGL(t);
  // 颗粒逐帧位移：静态噪点看得出来是贴图，动起来才像胶片
  const gf = Math.round(t * FPS);
  grainEl.style.backgroundPosition = `${(gf * 37) % 220}px ${(gf * 61) % 220}px`;
  const ps = [];
  for (const p of plates) if (t >= p.start - 1.0 && t <= p.start + 40) ps.push(paintPlate(p, t));
  await Promise.all(ps);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
};

boot();
