/* StudyMate 宣传片 · 动效引擎
   一个 GSAP 主时间轴 + 确定性 seek：渲染器逐帧截图，永不依赖 rAF 时序。 */

const IS_SHORT = new URLSearchParams(location.search).get('mode') === 'short';
const FPS = 30;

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
  // 先落初始状态再 to()，保证逐帧渲染时「未到时间」的元素不会被提前看到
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

/* ---------------- 证据帧序列 ---------------- */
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
  img.src = `/assets/ev/${id}/0001.jpg`;
  card.appendChild(img);
  card.appendChild(mk('div', 'grade'));
  if (o.scan !== false) card.appendChild(mk('div', 'scan'));
  card.appendChild(mk('div', 'rim'));
  if (o.t0 != null) addPlate(img, id, o.t0, o);
  card.style.borderRadius = (o.radius || 10) + 'px';
  return { el: card, img };
}

/* ---------------- 通用部件 ---------------- */
function chapterHead(parent, no, cn, en) {
  const box = mk('div', 'chapter');
  box.innerHTML = `<div class="num">${no}</div>
    <div class="meta"><div class="cn">${cn}</div><div class="en">${en}</div><div class="rule"></div></div>`;
  parent.appendChild(box);
  return box;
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

/* 转场 A：斜切双板 + 一条光边 */
function wipe(at, o = {}) {
  const w = mk('div', 'wipe');
  const p1 = mk('div', 'p p1'), p2 = mk('div', 'p p2');
  w.appendChild(p2); w.appendChild(p1);
  stage.appendChild(w);
  const d = o.dur || 1.0;
  master.set(p2, { x: '-170%' }, at)
    .set(p1, { x: '-170%' }, at)
    .to(p2, { x: '0%', duration: d * 0.55, ease: 'power4.in' }, at)
    .to(p1, { x: '0%', duration: d * 0.55, ease: 'power4.in' }, at + 0.05)
    .to(p2, { x: '170%', duration: d * 0.45, ease: 'power3.out' }, at + d * 0.55)
    .to(p1, { x: '170%', duration: d * 0.45, ease: 'power3.out' }, at + d * 0.55 + 0.05)
    .set(w, { display: 'none' }, at + d + 0.1);
}

/* 转场 B：光扫（暖/冷二选一），用于纸与数据之间的材质切换 */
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

/* ---------------- 背景粒子 ---------------- */
const dust = [];
(function seedDust() {
  let s = 20261215;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 70; i++) {
    dust.push({ x: rnd() * 1920, y: rnd() * 1080, r: 0.6 + rnd() * 1.7, sp: 6 + rnd() * 16, ph: rnd() * 6.28, a: 0.06 + rnd() * 0.2 });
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
      const a = Math.sin(u * Math.PI) * 0.75 * k;
      ctx.beginPath();
      ctx.fillStyle = `rgba(123,227,180,${a})`;
      ctx.arc(x, y, 1.9, 0, 6.283);
      ctx.fill();
      if (i % 6 === 0) {
        ctx.beginPath();
        ctx.fillStyle = `rgba(123,227,180,${a * 0.16})`;
        ctx.arc(x, y, 6.5, 0, 6.283);
        ctx.fill();
      }
    }
  }
}

/* ---------------- HUD ---------------- */
const hud = mk('div', 'hud');
hud.innerHTML = `<div class="hud-tl">
    <div class="mark-8"></div>
    <div class="brandline">STUDYMATE</div>
    <div class="hud-sep"></div>
    <div class="hud-chap" id="hudChap">开场</div>
  </div>
  <div class="hud-tr"><div class="hud-line"></div><div class="hud-no" id="hudNo">00 / 08</div></div>
  <div class="hud-baseline"></div>
  <div class="hud-ticks"></div>
  <div class="hud-br" id="hudTC">T+ 00:00:00</div>`;
stage.appendChild(hud);
const hudChap = hud.querySelector('#hudChap');
const hudNo = hud.querySelector('#hudNo');
const hudTC = hud.querySelector('#hudTC');

const marks = [];
function setMark(t, no, cn) { marks.push({ t, no, cn }); }

/* Logo 标记（复用） */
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

/* ================= 01 钩子 ================= */
function sceneHook(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();

  const g = mk('div', 'glow');
  abs(g, -380, -560, 1500, 1500);
  s.appendChild(g);
  tl.fromTo(g, { opacity: 0 }, { opacity: 0.8, duration: 2.4, ease: E.sine }, T);

  const mem = evCard('hook_math', 1920, 1080, { t0: T + 0.4, scan: false, radius: 0, rate: 0.5 });
  abs(mem.el, 0, 0);
  mem.el.style.filter = 'blur(16px) saturate(.62)';
  mem.el.style.maskImage = 'radial-gradient(120% 90% at 50% 55%, #000 30%, rgba(0,0,0,.35) 62%, transparent 84%)';
  mem.el.style.webkitMaskImage = mem.el.style.maskImage;
  s.appendChild(mem.el);
  tl.set(mem.el, { opacity: 0, scale: 1.46 }, T)
    .to(mem.el, { opacity: 0.26, duration: 2.0, ease: E.sine }, T + 0.4)
    .to(mem.el, { scale: 1.62, duration: 9, ease: 'none' }, T + 0.4)
    .to(mem.el, { opacity: 0, duration: 1.4 }, T + 5.6);

  const hl = mk('div', 'hair');
  abs(hl, 960, 512, 620, 1);
  hl.style.background = 'linear-gradient(90deg, rgba(123,227,180,0), rgba(123,227,180,.85), rgba(123,227,180,0))';
  hl.style.transformOrigin = '50% 50%';
  s.appendChild(hl);
  tl.fromTo(hl, { scaleX: 0 }, { scaleX: 1, duration: 1.2, ease: E.ex }, T + 0.2);

  const kicker = mk('div', 'label');
  abs(kicker, 120, 940, 800);
  kicker.textContent = 'WINDOWS · 本地伴学工具';
  s.appendChild(kicker);
  tl.from(kicker, { opacity: 0, y: 12, duration: 0.8, ease: E.q }, T + 1.4);

  const h1 = heroBlock(s, 120, 268, ['你看完了三小时的课。'], { w: 1560 });
  const h2 = heroBlock(s, 120, 407, ['然后忘掉'], { w: 900 });
  const h3 = heroBlock(s, 120, 546, ['第 <span class="kwc">05:38</span> 分钟的那个结论。'], { w: 1620 });
  reveal(tl, T + 2.0, h1, { stagger: 0 });
  reveal(tl, T + 2.9, h2, { stagger: 0 });
  reveal(tl, T + 3.5, h3, { stagger: 0 });

  const tag = pill(s, '时间锚点 · <span class="mono">05:38</span>', 122, 706);
  tl.from(tag, { opacity: 0, y: 14, duration: 0.7, ease: E.bk }, T + 4.6);

  tl.to([h2, h3, tag, kicker], { opacity: 0, y: -22, duration: 0.55, ease: 'power2.in', stagger: 0.03 }, T + 5.9);
  tl.to(h1, { opacity: 0, y: 18, duration: 0.5, ease: 'power2.in' }, T + 6.1);
  tl.to(hl, { opacity: 0, duration: 0.5, ease: 'power2.in' }, T + 5.9);

  const fragIds = ['hook_list', 'kp_table', 'doc_gen', 'player538', 'widget', 'cap_progress'];
  fragIds.forEach((id, i) => {
    const c = evCard(id, 402, 226, { t0: T + 6.3 + i * 0.06, offset: 20 + i * 9 });
    const px = 250 + (i % 3) * 490 + (i > 2 ? -50 : 40);
    const py = 240 + Math.floor(i / 3) * 310 + (i % 2 ? -26 : 18);
    abs(c.el, px, py);
    s.appendChild(c.el);
    gsap.set(c.el, { rotation: -16 + i * 7, scale: 0.86, opacity: 0, transformPerspective: 1200 });
    tl.to(c.el, { opacity: 1, scale: 1, duration: 0.5, ease: E.ex }, T + 6.3 + i * 0.13)
      .to(c.el, { rotation: 0, x: 960 - (px + 201), y: 496 - (py + 113), scale: 0.2, opacity: 0, duration: 0.9, ease: 'power3.in' }, T + 8.4 + i * 0.03);
  });
  // converge 在 boot() 里按实际排期注入

  const spark = mk('div');
  abs(spark, 956, 492, 8, 8);
  spark.style.cssText += 'border-radius:50%;background:var(--mint);box-shadow:0 0 60px 12px rgba(123,227,180,.55)';
  s.appendChild(spark);
  tl.fromTo(spark, { scale: 0, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.4, ease: E.bk }, T + 8.8)
    .to(spark, { scale: 5, opacity: 0, duration: 0.5, ease: 'power2.out' }, T + 9.25);

  const logo = logoMark(120, 396, 104);
  s.appendChild(logo);
  const wm = mk('div');
  abs(wm, 264, 396, 900, 64);
  wm.style.cssText += 'font-size:54px;font-weight:700;letter-spacing:.14em';
  wm.textContent = 'STUDYMATE';
  s.appendChild(wm);
  const tline = mk('div');
  abs(tline, 266, 470, 900, 40);
  tline.style.cssText += 'font-size:26px;color:#cfe0d6';
  tline.textContent = '把课，变成自己的。';
  s.appendChild(tline);

  tl.from(logo, { scale: 0.9, opacity: 0, duration: 0.7, ease: E.ex }, T + 9.7)
    .from(logo.children, { scaleX: 0, duration: 0.6, ease: E.ex, stagger: 0.07 }, T + 9.85)
    .from(wm, { opacity: 0, letterSpacing: '0.36em', duration: 1.1, ease: E.ex }, T + 10.2)
    .from(tline, { opacity: 0, y: 14, duration: 0.8, ease: E.q }, T + 10.9);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 02 定位 ================= */
function scenePosition(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.3, '01 / 08', '定位');

  const g = mk('div', 'glow');
  abs(g, 860, -440, 1300, 1300);
  s.appendChild(g);
  tl.fromTo(g, { opacity: 0 }, { opacity: 0.65, duration: 1.6, ease: E.sine }, T);

  const ch = chapterHead(s, '01', '定位', 'POSITION');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 300, ['课是别人的，', '理解得是你<span class="kw">自己的</span>。'], { size: 'sm', w: 980 });
  reveal(tl, T + 0.6, hero, { stagger: 0.12 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 552, 660);
  sub.style.fontSize = '25px';
  sub.innerHTML = 'StudyMate 不生产课程内容。它把你看过的课，整理成<b>能带走、能复习</b>的东西。';
  s.appendChild(sub);
  reveal(tl, T + 1.5, sub);

  // 三层结构
  const stack = mk('div');
  abs(stack, 1020, 440, 800, 470);
  stack.style.perspective = '1500px';
  s.appendChild(stack);
  const layerData = [
    ['课堂窗口', 'B 站客户端 · 字幕'],
    ['本机理解', '知识点 + 时间锚点'],
    ['你的资料', 'PPTX / Word / 复习'],
  ];
  const layers = layerData.map((d, i) => {
    const p = mk('div');
    abs(p, 130, 220 - i * 92, 520, 200);
    p.style.background = i === 0
      ? 'linear-gradient(160deg, rgba(123,227,180,0.12), rgba(8,20,16,0.5))'
      : 'linear-gradient(160deg, rgba(242,230,210,0.09), rgba(8,20,16,0.5))';
    p.style.border = `1px solid rgba(${i === 0 ? '123,227,180' : '242,230,210'},0.40)`;
    p.style.borderRadius = '8px';
    p.style.boxShadow = '0 30px 60px rgba(0,0,0,0.5)';
    p.innerHTML = `<div style="position:absolute;left:22px;top:16px;font-size:11px;letter-spacing:.3em;color:rgba(234,243,238,.45);font-weight:700">0${i + 1}</div>
      <div style="position:absolute;left:22px;bottom:54px;font-size:23px;font-weight:700">${d[0]}</div>
      <div style="position:absolute;left:22px;bottom:28px;font-size:12px;color:rgba(234,243,238,.45);letter-spacing:.06em;font-family:var(--mono)">${d[1]}</div>`;
    stack.appendChild(p);
    gsap.set(p, { transform: 'rotateX(52deg) rotateZ(-36deg)', transformOrigin: '50% 50%', opacity: 0 });
    tl.to(p, { opacity: 1, y: 0, duration: 1.0, ease: E.ex }, T + 2.2 + i * 0.16);
    return p;
  });
  const beam = mk('div');
  abs(beam, 1290, 470, 2, 190);
  beam.style.cssText += 'background:linear-gradient(180deg,rgba(123,227,180,0),rgba(123,227,180,.7),rgba(123,227,180,0))';
  s.appendChild(beam);
  tl.from(beam, { scaleY: 0, opacity: 0, duration: 1.2, ease: E.ex }, T + 2.6);

  // 证据窗口
  const evc = evCard('lib_app', 880, 495, { t0: T + 4.0, rate: 0.7 });
  abs(evc.el, 1140, 208);
  gsap.set(evc.el, { transform: 'rotateY(-17deg) rotateX(6deg) rotateZ(1.4deg) scale(0.9)', transformPerspective: 1700, transformOrigin: '0% 50%', opacity: 0 });
  s.appendChild(evc.el);
  tl.to(evc.el, { opacity: 1, scale: 1, duration: 1.35, ease: E.ex }, T + 4.0)
    .to(evc.el, { rotateY: -13, rotateX: 4, duration: 8, ease: E.sine }, T + 5.2);
  tl.to([...layers, beam], { opacity: 0.16, duration: 1.2, ease: E.sine }, T + 4.1);

  const p1 = pill(s, '真实界面 · <span class="mono">课程库</span>', 1140, 742);
  tl.from(p1, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 5.0);

  const cap = mk('div', 'cap');
  cap.innerHTML = '<div class="bar"></div><div class="txt"><span class="tc">00:12</span>录屏只做证据，界面本身不美化。</div>';
  s.appendChild(cap);
  tl.from(cap, { opacity: 0, y: 18, duration: 0.8, ease: E.q }, T + 6.2);

  tl.to([hero, sub, cap, p1], { opacity: 0, y: -14, duration: 0.7, ease: 'power2.in' }, T + 12.4);
  tl.to(evc.el, { scale: 1.09, rotateY: -6, duration: 2.4, ease: E.sine }, T + 12.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 03 采集链路 ================= */
function sceneCapture(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '02 / 08', '采集链路');

  const ch = chapterHead(s, '02', '采集链路', 'CAPTURE PIPELINE');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 300, ['把屏幕上的课，', '拆成<span class="kw">一句句话</span>。'], { size: 'sm', w: 900 });
  reveal(tl, T + 0.55, hero, { stagger: 0.12 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 512, 620);
  sub.style.fontSize = '25px';
  sub.innerHTML = '抓帧、去重、读字幕，只留下满屏清晰的那一帧。全部在本机完成。';
  s.appendChild(sub);
  reveal(tl, T + 1.4, sub);

  const PY = 742;
  const rail = mk('div');
  abs(rail, 200, PY, 1520, 1);
  rail.style.background = 'linear-gradient(90deg, rgba(123,227,180,.55), rgba(123,227,180,.26) 72%, rgba(123,227,180,0))';
  rail.style.transformOrigin = '0 50%';
  s.appendChild(rail);
  tl.from(rail, { scaleX: 0, duration: 1.3, ease: E.ex }, T + 2.0);

  const nodes = [
    ['窗口抓帧', '每 2 秒采样'],
    ['去重取清', 'dHash · 只留满屏清晰帧'],
    ['读字幕', '与时间轴对齐'],
    ['知识点', '自动带时间锚点'],
  ];
  const nx = [260, 690, 1120, 1550];
  nodes.forEach((n, i) => {
    const nd = mk('div', 'node');
    nd.innerHTML = '<div class="core"></div>';
    abs(nd, nx[i] - 26, PY - 26);
    s.appendChild(nd);
    const ring = mk('div', 'ring');
    abs(ring, nx[i] - 26, PY - 26, 52, 52);
    s.appendChild(ring);
    tl.from(nd, { scale: 0, opacity: 0, duration: 0.6, ease: E.bk }, T + 2.3 + i * 0.22)
      .from(ring, { scale: 0.4, opacity: 0.9, duration: 0.9, ease: E.ex }, T + 2.3 + i * 0.22)
      .to(ring, { scale: 1.5, opacity: 0, duration: 0.9, ease: 'power2.out' }, T + 2.35 + i * 0.22);

    const t1 = mk('div');
    abs(t1, nx[i] - 90, PY + 44, 180);
    t1.style.cssText += 'text-align:center;font-size:23px;font-weight:700;letter-spacing:.02em';
    t1.textContent = n[0];
    s.appendChild(t1);
    const t2 = mk('div', 'tag');
    abs(t2, nx[i] - 110, PY + 80, 220);
    t2.style.cssText += 'text-align:center;font-size:12px;line-height:1.5';
    t2.textContent = n[1];
    s.appendChild(t2);
    tl.from([t1, t2], { opacity: 0, y: 14, duration: 0.7, ease: E.q, stagger: 0.05 }, T + 2.55 + i * 0.22);
  });

  const e1 = evCard('cap_list', 560, 315, { t0: T + 5.2, rate: 0.8 });
  abs(e1.el, 1180, 138);
  gsap.set(e1.el, { rotation: -4.5, scale: 0.9, opacity: 0, transformPerspective: 1400 });
  s.appendChild(e1.el);
  tl.to(e1.el, { opacity: 1, scale: 1, duration: 1.0, ease: E.ex }, T + 5.2)
    .to(e1.el, { rotation: -2.5, duration: 8, ease: E.sine }, T + 6.0);

  const e2 = evCard('cap_progress', 430, 242, { t0: T + 6.2, rate: 1.15 });
  abs(e2.el, 1330, 486);
  gsap.set(e2.el, { rotation: 3.2, scale: 0.92, opacity: 0, transformPerspective: 1400 });
  s.appendChild(e2.el);
  tl.to(e2.el, { opacity: 1, scale: 1, duration: 1.0, ease: E.ex }, T + 6.0)
    .to(e2.el, { rotation: 1.6, duration: 7, ease: E.sine }, T + 7.0);

  const l1 = mk('div');
  abs(l1, 1092, 300, 110, 1);
  l1.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,0),rgba(123,227,180,.6));transform-origin:100% 50%';
  s.appendChild(l1);
  tl.from(l1, { scaleX: 0, duration: 0.8, ease: E.ex }, T + 5.7);
  const l2 = mk('div');
  abs(l2, 1250, 600, 100, 1);
  l2.style.cssText += 'background:linear-gradient(90deg,rgba(123,227,180,0),rgba(123,227,180,.6));transform-origin:100% 50%';
  s.appendChild(l2);
  tl.from(l2, { scaleX: 0, duration: 0.8, ease: E.ex }, T + 6.5);

  const p1 = pill(s, '每帧都记下<span class="mono">「第几秒」</span>', 122, 640);
  tl.from(p1, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 7.4);

  // 收束成一句
  tl.to([hero, sub, rail, e1.el, e2.el, l1, l2, p1], { opacity: 0.0, duration: 0.9, ease: 'power2.in' }, T + dur - 8.6);
  const stmt = heroBlock(s, 120, 320, ['每个知识点，', '都带一个<span class="kw">时间码</span>。'], { size: 'sm', w: 1100 });
  gsap.set(stmt, { opacity: 0 });
  tl.set(stmt, { opacity: 1 }, T + dur - 8.2);
  reveal(tl, T + dur - 7.9, stmt, { stagger: 0.1 });
  const p2 = pill(s, '结论 ↔ 原句 ↔ 画面', 700, 470);
  tl.from(p2, { opacity: 0, y: 14, duration: 0.7, ease: E.bk }, T + dur - 6.4);
  tl.to([stmt, p2], { opacity: 0, duration: 0.7 }, T + dur - 1.2);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 04 时间锚点 ================= */
function sceneAnchor(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '03 / 08', '时间锚点');

  const ch = chapterHead(s, '03', '时间锚点', 'TIME ANCHOR');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 268, ['每个结论，', '都能跳回', '它出生的<span class="kw">那一秒</span>。'], { size: 'sm', w: 800 });
  reveal(tl, T + 0.55, hero, { stagger: 0.11 });

  const RY = 838, X0 = 120, X1 = 1800, TOTAL = 739;
  const tx = (sec) => X0 + (sec / TOTAL) * (X1 - X0);
  const ruler = mk('div');
  abs(ruler, X0, RY, X1 - X0, 1);
  ruler.style.cssText += 'background:rgba(234,243,238,0.22);transform-origin:0 50%';
  s.appendChild(ruler);
  tl.from(ruler, { scaleX: 0, duration: 1.4, ease: E.ex }, T + 2.0);

  for (let i = 0; i <= (X1 - X0) / 40; i++) {
    const big = i % 5 === 0;
    const tk = mk('div');
    abs(tk, X0 + i * 40, RY, 1, big ? 12 : 6);
    tk.style.background = big ? 'rgba(234,243,238,0.30)' : 'rgba(234,243,238,0.16)';
    s.appendChild(tk);
    tl.from(tk, { scaleY: 0, duration: 0.5, ease: E.q }, T + 2.2 + i * 0.011);
    if (i % 10 === 0) {
      const lb = mk('div', 'tag');
      abs(lb, X0 + i * 40 - 20, RY + 20, 60);
      lb.style.fontSize = '11px';
      lb.textContent = String(Math.round((i * 40 / (X1 - X0)) * TOTAL / 60)).padStart(2, '0') + ':00';
      s.appendChild(lb);
      tl.from(lb, { opacity: 0, duration: 0.4 }, T + 2.4 + i * 0.011);
    }
  }

  const anchors = [['03:12', 192], ['05:38', 338], ['09:26', 566]];
  anchors.forEach((a, i) => {
    const x = tx(a[1]);
    const wrap = mk('div');
    abs(wrap, x - 40, RY - 96, 80, 100);
    wrap.innerHTML = `<div class="tag" style="position:absolute;left:50%;top:0;transform:translateX(-50%);font-size:14px;color:rgba(234,243,238,.8)">${a[0]}</div>`;
    const stem = mk('div');
    abs(stem, 39, 26, 1, 70);
    stem.style.background = 'linear-gradient(180deg,rgba(123,227,180,0),rgba(123,227,180,.8))';
    wrap.appendChild(stem);
    const d = mk('div');
    abs(d, 35, 92, 9, 9);
    d.style.cssText += 'border-radius:50%;background:' + (i === 1 ? 'var(--mint)' : 'rgba(123,227,180,.75)') + ';box-shadow:0 0 18px rgba(123,227,180,.8)';
    wrap.appendChild(d);
    s.appendChild(wrap);
    tl.from(wrap, { opacity: 0, y: 18, duration: 0.7, ease: E.q }, T + 3.3 + i * 0.26);
  });

  const head = mk('div');
  abs(head, X0, RY - 9, 1, 18);
  head.style.cssText += 'background:var(--cyan);box-shadow:0 0 20px rgba(99,210,232,.9)';
  s.appendChild(head);
  tl.set(head, { x: tx(0) - X0, opacity: 0 }, T + 3.0)
    .to(head, { opacity: 1, duration: 0.3 }, T + 3.2)
    .to(head, { x: tx(338) - X0, duration: 1.5, ease: 'power2.inOut' }, T + 3.7)
    .to(head, { opacity: 0.22, duration: 0.5 }, T + 5.4);

  const ec = evCard('player538', 880, 495, { t0: T + 5.0, rate: 0.9 });
  abs(ec.el, 900, 158);
  gsap.set(ec.el, { transform: 'rotateX(7deg) rotateY(-8deg) scale(0.9)', transformPerspective: 1600, opacity: 0 });
  s.appendChild(ec.el);
  tl.to(ec.el, { opacity: 1, scale: 1, duration: 1.1, ease: E.ex }, T + 5.0)
    .to(ec.el, { rotateX: 4, rotateY: -5, duration: 8, ease: E.sine }, T + 6.0);

  const pil = pill(s, '第 <span class="mono">05:38</span> 分钟 · 原句还在', 900, 700);
  tl.from(pil, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 6.0);

  const cross = (id, at, rate) => {
    const c = evCard(id, 880, 495, { t0: at, rate });
    abs(c.el, 900, 158);
    gsap.set(c.el, { transform: 'rotateX(4deg) rotateY(-5deg)', transformPerspective: 1600, opacity: 0 });
    s.appendChild(c.el);
    tl.to(c.el, { opacity: 1, duration: 0.7, ease: E.sine }, at);
    return c;
  };
  const c2 = cross('jump_click', T + 8.8, 1.0);
  tl.to(ec.el, { opacity: 0, duration: 0.7 }, T + 8.8);
  const c3 = cross('drag', T + 12.6, 1.0);
  tl.to(c2.el, { opacity: 0, duration: 0.7 }, T + 12.6);

  const cap = mk('div', 'cap');
  cap.innerHTML = '<div class="bar"></div><div class="txt">点一下笔记里的 <span class="mono" style="color:var(--cyan)">05:38</span>，播放器回到那一句话。</div>';
  s.appendChild(cap);
  tl.from(cap, { opacity: 0, y: 18, duration: 0.8, ease: E.q }, T + 6.8);
  tl.to(cap, { opacity: 0, duration: 0.5 }, T + 10.4);

  const cap2 = mk('div', 'cap');
  cap2.innerHTML = '<div class="bar"></div><div class="txt">结论、原句、画面，三样东西永远对得上。</div>';
  s.appendChild(cap2);
  tl.from(cap2, { opacity: 0, y: 18, duration: 0.8, ease: E.q }, T + 10.8);
  tl.to(cap2, { opacity: 0, duration: 0.5 }, T + dur - 1.6);

  tl.to([hero, pil], { opacity: 0, y: -16, duration: 0.6 }, T + 10.4);
  tl.to(c3.el, { scale: 1.05, duration: 2.4, ease: E.sine }, T + 12.6);

  // 收尾一拍：把结论钉在画面上
  const beat = heroBlock(s, 120, 300, ['原句，', '还<span class="kw">在</span>。'], { size: 'sm', w: 620 });
  tl.set(beat, { opacity: 0 }, T);
  tl.set(beat, { opacity: 1 }, T + 10.9);
  reveal(tl, T + 11.1, beat, { stagger: 0.1 });
  tl.to(beat, { opacity: 0, y: -14, duration: 0.7, ease: 'power2.in' }, T + dur - 2.6);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 05 交付 ================= */
function sceneOutput(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '04 / 08', '交付');
  const g = mk('div', 'glow warm');
  abs(g, 1150, 100, 1200, 1200);
  s.appendChild(g);
  tl.fromTo(g, { opacity: 0 }, { opacity: 0.7, duration: 2.0, ease: E.sine }, T);

  const ch = chapterHead(s, '04', '交付', 'OUTPUT');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 300, ['一页，', '一图。'], { w: 700 });
  reveal(tl, T + 0.55, hero, { stagger: 0.13 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 570, 470);
  sub.style.fontSize = '24px';
  sub.innerHTML = 'PPTX 每页只放一张图；Word 保存可检索的文字。原图不重排、不裁切。';
  s.appendChild(sub);
  reveal(tl, T + 1.5, sub);

  const note = mk('div', 'tag');
  abs(note, 122, 704, 470);
  note.style.fontSize = '13px';
  note.style.lineHeight = '1.9';
  note.innerHTML = '一页一图 = 图表、公式、板书的<span style="color:var(--mint)">原始像素</span>';
  s.appendChild(note);
  tl.from(note, { opacity: 0, duration: 0.8 }, T + 2.3);

  // 扇形页卡
  const fan = mk('div');
  abs(fan, 600, 60, 820, 600);
  s.appendChild(fan);
  const cards = [];
  for (let i = 4; i >= 0; i--) {
    const c = mk('div', 'sheet');
    abs(c, 30 + i * 34, 30 + i * 22, 560, 315);
    c.innerHTML = `<div class="corner"></div>
      <div class="slabel">LECTURE NOTE</div>
      <div class="srule" style="margin:12px 0 16px"></div>
      <div style="height:8px;width:${76 - i * 7}%;background:rgba(42,33,24,.5);border-radius:2px"></div>
      <div style="height:6px;width:${60 - i * 5}%;background:rgba(42,33,24,.2);border-radius:2px;margin-top:10px"></div>
      <div style="height:6px;width:${68 - i * 4}%;background:rgba(42,33,24,.2);border-radius:2px;margin-top:8px"></div>
      <div style="position:absolute;right:28px;top:28px;width:150px;height:88px;background:rgba(42,33,24,.09);border:1px solid rgba(42,33,24,.16);border-radius:3px"></div>
      <div class="pgnum">0${5 - i} / 12</div>`;
    fan.appendChild(c);
    gsap.set(c, { rotation: (i - 2) * 4.2, transformOrigin: '50% 90%', opacity: 0, y: 80 });
    tl.to(c, { opacity: 1, y: 0, duration: 1.0, ease: E.ex }, T + 2.0 + i * 0.09);
    cards.push(c);
  }

  // 主卡：真实课程内容重排
  const main = mk('div', 'sheet');
  abs(main, 0, 0, 760, 428);
  main.style.padding = '36px 44px';
  main.innerHTML = `<div class="corner"></div>
    <div class="slabel">算法笔记 · 第 07 页</div>
    <div class="stitle" style="font-size:36px;margin-top:14px">双向广搜</div>
    <div style="font-size:15px;color:#5a4a38;margin-top:5px">题目 2 · 零食问题</div>
    <div class="srule" style="margin:16px 0 14px"></div>
    <div class="sbody" style="font-size:13.5px;line-height:1.85;width:420px">
      牛牛准备参加学校组织的春游，出发前往背包里装一些零食，背包容量为 w。家里一共有 n 袋零食，第 i 袋体积为 v[i]。<br>
      求总体积不超过背包容量的放法总数（总体积为 0 也算一种）。<br>
      <span style="color:#8a7862;font-family:var(--mono);font-size:12px">1 ≤ n ≤ 40 · 1 ≤ w ≤ 2×10⁹</span>
    </div>
    <img src="/assets/ev/doc_gen/poster.jpg" style="position:absolute;right:38px;top:120px;width:230px;height:150px;object-fit:cover;object-position:50% 42%;border-radius:3px;border:1px solid rgba(42,33,24,.22);filter:saturate(.95) contrast(1.05)" />
    <div class="slabel" style="position:absolute;right:38px;top:280px;width:230px;text-align:left;color:rgba(42,33,24,.42)">原图 · 不改一个像素</div>
    <div style="position:absolute;left:44px;bottom:34px;display:flex;align-items:center;gap:9px">
      <div style="width:24px;height:1.5px;background:#48c295"></div>
      <div class="slabel" style="color:rgba(42,33,24,.55)">来源：第 05:38 分钟</div>
    </div>`;
  abs(main, 640, 104);
  gsap.set(main, { opacity: 0, rotateY: -14, x: 50, transformPerspective: 1700 });
  s.appendChild(main);
  tl.to(main, { opacity: 1, rotateY: -7, x: 0, duration: 1.2, ease: E.ex }, T + 3.6)
    .to(main, { rotateY: -5, y: -8, duration: 7, ease: E.sine }, T + 4.8);
  tl.to(cards, { opacity: 0, duration: 0.9, ease: 'power2.in' }, T + 3.9);

  const p1 = pill(s, 'PPTX · 一页一图', 640, 566);
  tl.from(p1, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 4.8);

  // Word
  const word = mk('div', 'sheet');
  abs(word, 0, 0, 340, 460);
  word.style.padding = '26px 28px';
  word.innerHTML = `<div class="corner"></div>
    <div class="slabel">WORD · 笔记</div>
    <div style="font-size:23px;font-weight:700;margin-top:12px;letter-spacing:-.02em">双向广搜 · 要点</div>
    <div class="srule" style="margin:13px 0 14px"></div>
    ${['01 两端同时 BFS', '02 状态去重：哈希', '03 相遇：集合取交', '04 复杂度 2^(n/2)'].map(t =>
      `<div style="font-size:12.5px;line-height:2.0;color:#4a3d2e">${t}</div>`).join('')}
    <div class="srule" style="margin:14px 0 10px"></div>
    <img src="/assets/ev/doc_gen/poster.jpg" style="width:100%;height:88px;object-fit:cover;object-position:50% 62%;border-radius:3px;border:1px solid rgba(42,33,24,.18);filter:saturate(.9)" />
    <div class="slabel" style="margin-top:8px;color:rgba(42,33,24,.42)">图片随文保留</div>`;
  abs(word, 1460, 300);
  gsap.set(word, { opacity: 0, x: 62, rotation: 3, transformPerspective: 1500 });
  s.appendChild(word);
  tl.to(word, { opacity: 1, x: 0, duration: 1.1, ease: E.ex }, T + 6.2)
    .to(word, { rotation: 1.6, duration: 6, ease: E.sine }, T + 6.8);

  const p2 = pill(s, 'Word · 文字可检索', 1460, 786);
  tl.from(p2, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 7.2);

  tl.to([p1, p2, note], { opacity: 0, duration: 0.5 }, T + dur - 3.6);
  tl.to(main, { scale: 1.04, rotateY: -3, duration: 2.2, ease: E.sine }, T + dur - 4.6);
  tl.to(hero, { opacity: 0.0, duration: 0.6 }, T + dur - 2.2);
  tl.to([main, word, sub], { opacity: 0, y: -14, duration: 0.7, ease: 'power2.in' }, T + dur - 1.5);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 06 四轮复习 ================= */
function sceneReview(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '05 / 08', '复习');

  const ch = chapterHead(s, '05', '四轮复习', 'SPACED REVIEW');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 300, ['四轮之后，', '它才算<span class="kw">你的</span>。'], { size: 'sm', w: 760 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 520, 600);
  sub.style.fontSize = '24px';
  sub.innerHTML = 'D+1 / D+3 / D+7 / D+15，四轮间隔重复。当天全部任务完成才算打卡。';
  s.appendChild(sub);
  reveal(tl, T + 1.4, sub);

  const ec = evCard('review_cal', 780, 439, { t0: T + 5.4, rate: 0.85 });
  abs(ec.el, 860, 140);
  gsap.set(ec.el, { opacity: 0, scale: 0.95, rotateY: -7, transformPerspective: 1600 });
  s.appendChild(ec.el);
  tl.to(ec.el, { opacity: 1, scale: 1, duration: 1.2, ease: E.ex }, T + 5.2)
    .to(ec.el, { rotateY: -4, duration: 8, ease: E.sine }, T + 6.4);

  // 四轮轨道
  const RY = 686, RX0 = 860, RX1 = 1700;
  const rail = mk('div');
  abs(rail, RX0, RY, RX1 - RX0, 1);
  rail.style.cssText += 'background:rgba(234,243,238,0.16);transform-origin:0 50%';
  s.appendChild(rail);
  tl.from(rail, { scaleX: 0, duration: 1.2, ease: E.ex }, T + 2.2);
  const days = ['D+1', 'D+3', 'D+7', 'D+15'];
  days.forEach((d, i) => {
    const x = RX0 + i * ((RX1 - RX0) / 3);
    const nd = mk('div', 'node');
    nd.innerHTML = '<div class="core"></div>';
    abs(nd, x - 18, RY - 18, 36, 36);
    s.appendChild(nd);
    const lb = mk('div');
    abs(lb, x - 50, RY + 26, 100);
    lb.style.cssText += 'text-align:center;font-family:var(--mono);font-size:17px;color:var(--mint);letter-spacing:.04em';
    lb.textContent = d;
    s.appendChild(lb);
    const r2 = mk('div');
    abs(r2, x - 18, RY - 18, 36, 36);
    r2.style.cssText += 'border-radius:50%;border:1px solid rgba(123,227,180,.55)';
    s.appendChild(r2);
    tl.from([nd, lb, r2], { scale: 0.5, opacity: 0, duration: 0.6, ease: E.bk }, T + 2.6 + i * 0.2);
    tl.fromTo(r2, { scale: 0.5, opacity: 0.9 }, { scale: 1.9, opacity: 0, duration: 1.1, ease: 'power2.out' }, T + 2.6 + i * 0.3);
  });

  const dot = mk('div');
  abs(dot, RX0 - 4, RY - 12, 8, 24);
  dot.style.cssText += 'border-radius:4px;background:var(--mint);box-shadow:0 0 22px rgba(123,227,180,.8)';
  s.appendChild(dot);
  tl.set(dot, { x: 0, opacity: 0 }, T + 3.2)
    .to(dot, { opacity: 1, duration: 0.3 }, T + 3.3)
    .to(dot, { x: RX1 - RX0, duration: 3.0, ease: 'power1.inOut' }, T + 3.6)
    .to(dot, { opacity: 0.2, duration: 0.6 }, T + 6.6);

  const p1 = pill(s, '打卡 <span class="mono">2026-12</span> · 连续天数', 860, 740);
  tl.from(p1, { opacity: 0, y: 16, duration: 0.7, ease: E.bk }, T + 6.6);

  const cap = mk('div', 'cap');
  cap.innerHTML = '<div class="bar"></div><div class="txt">不是提醒你看课，是提醒你<b style="color:#fff;font-weight:400">把课说出来</b>。</div>';
  s.appendChild(cap);
  tl.from(cap, { opacity: 0, y: 18, duration: 0.8 }, T + 8.4);

  tl.to([hero, sub, p1, cap], { opacity: 0, duration: 0.6, ease: 'power2.in' }, T + dur - 2.0);
  tl.to(ec.el, { scale: 1.05, duration: 2.4, ease: E.sine }, T + dur - 4.0);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 07 悬浮窗 / 桌宠 ================= */
function sceneWidget(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '06 / 08', '桌宠');

  const ch = chapterHead(s, '06', '旁边的小窗', 'COMPANION');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 320, ['它住在', '屏幕<span class="kw">角落</span>。'], { size: 'sm', w: 700 });
  reveal(tl, T + 0.45, hero, { stagger: 0.12 });

  const sub = mk('p', 'sub');
  abs(sub, 122, 596, 540);
  sub.style.fontSize = '24px';
  sub.innerHTML = '悬浮窗随时唤起，不抢焦点、不挡字幕。桌宠只在需要的时候出现。';
  s.appendChild(sub);
  reveal(tl, T + 1.1, sub);

  // 悬浮窗（证据填满，去掉多余外框）
  const win = mk('div');
  abs(win, 1000, 258, 760, 428);
  win.style.borderRadius = '12px';
  win.style.overflow = 'hidden';
  win.style.border = '1px solid rgba(123,227,180,0.3)';
  win.style.boxShadow = '0 60px 140px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.05)';
  const ew = evCard('overlay', 760, 428, { t0: T + 2.4, rate: 0.85 });
  abs(ew.el, 0, 0);
  ew.el.style.borderRadius = '0';
  win.appendChild(ew.el);
  s.appendChild(win);
  gsap.set(win, { opacity: 0, y: 54, rotateY: -11, transformPerspective: 1600 });
  tl.to(win, { opacity: 1, y: 0, rotateY: -6, duration: 1.2, ease: E.ex }, T + 1.5)
    .to(win, { rotateY: -3.5, y: -8, duration: 6, ease: E.sine }, T + 2.7);

  const wtag = mk('div', 'tag');
  abs(wtag, 1000, 214, 760);
  wtag.style.fontSize = '12px';
  wtag.style.letterSpacing = '0.18em';
  wtag.textContent = 'STUDYMATE · 悬浮层 · 叠在课程窗口上';
  s.appendChild(wtag);
  tl.from(wtag, { opacity: 0, duration: 0.7 }, T + 2.2);

  // 桌宠
  const pet = mk('div');
  abs(pet, 952, 646, 104, 104);
  pet.innerHTML = `<div style="position:absolute;inset:0;border-radius:30px;background:linear-gradient(158deg,#9bf0cb 0%,#5ad3a4 62%,#3fbb8d 100%);box-shadow:0 22px 50px rgba(0,0,0,.65), inset 0 2px 0 rgba(255,255,255,.55), inset 0 -8px 18px rgba(10,60,44,.25)"></div>
    <div class="eye" style="position:absolute;left:30px;top:42px;width:10px;height:15px;border-radius:6px;background:#08211a"></div>
    <div class="eye" style="position:absolute;left:62px;top:42px;width:10px;height:15px;border-radius:6px;background:#08211a"></div>
    <div style="position:absolute;left:50px;top:66px;width:14px;height:5px;border-radius:0 0 8px 8px;background:rgba(8,33,26,.55)"></div>
    <div style="position:absolute;left:50px;top:-11px;width:2px;height:12px;background:rgba(123,227,180,.65)"></div>
    <div style="position:absolute;left:42px;top:-19px;width:18px;height:8px;border-radius:50%;background:#8ff0c8;box-shadow:0 0 16px rgba(123,227,180,.9)"></div>`;
  s.appendChild(pet);
  const shadow = mk('div');
  abs(shadow, 962, 748, 84, 14);
  shadow.style.cssText += 'border-radius:50%;background:radial-gradient(ellipse,rgba(0,0,0,.55),rgba(0,0,0,0) 70%);filter:blur(4px)';
  s.appendChild(shadow);
  tl.from([pet, shadow], { opacity: 0, scale: 0.4, y: 26, duration: 0.8, ease: E.bk }, T + 2.4)
    .to(pet, { y: -10, duration: 1.5, ease: E.sine, yoyo: true, repeat: 4 }, T + 3.0);
  const eyes = pet.querySelectorAll('.eye');
  [3.8, 6.0, 8.4].forEach((tt) => {
    tl.to(eyes, { scaleY: 0.12, duration: 0.1, ease: 'power2.in' }, T + tt)
      .to(eyes, { scaleY: 1, duration: 0.14, ease: E.q }, T + tt + 0.12);
  });

  const bub = mk('div', 'pill');
  bub.innerHTML = '<span class="dot"></span>该复习 D+3 了，3 个知识点。';
  abs(bub, 1112, 706);
  s.appendChild(bub);
  tl.from(bub, { opacity: 0, y: 12, scale: 0.92, duration: 0.6, ease: E.bk }, T + 3.4);

  tl.to([win, bub, wtag], { opacity: 0, scale: 0.6, x: 360, y: 120, duration: 1.0, ease: 'power3.in' }, T + dur - 3.8);
  tl.to(pet, { x: 380, y: 110, scale: 0.6, duration: 1.0, ease: 'power3.in' }, T + dur - 3.8);
  tl.to(shadow, { opacity: 0, duration: 0.8 }, T + dur - 3.8);
  tl.to([hero, sub], { opacity: 0, duration: 0.6 }, T + dur - 3.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 08 三个不放水的地方 ================= */
function sceneHighlights(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '07 / 08', '亮点');

  const ch = chapterHead(s, '07', '三个不放水的地方', 'WHAT MATTERS');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 296, ['三件不妥协的事'], { size: 'xs', w: 1200 });
  reveal(tl, T + 0.5, hero, { stagger: 0 });

  const data = [
    { n: '01', t: '可回溯', d: '每个结论都钉在时间码上，随时跳回原句。', ev: 'kp_table', tag: '结论 ↔ 05:38' },
    { n: '02', t: '图片保真', d: '图表与公式以图片保留，不做 OCR 重排。', ev: 'ppt_open', tag: '原图 · 不重绘' },
    { n: '03', t: '数据留本机', d: '一个 SQLite 文件，不出这台电脑。', ev: 'local_files', tag: '.db · 可迁移' },
  ];
  const cards = data.map((d, i) => {
    const c = mk('div');
    abs(c, 120 + i * 600, 420, 520, 500);
    c.innerHTML = `<div class="hair-mint" style="margin-bottom:20px;width:100%"></div>
      <div style="display:flex;align-items:baseline;gap:14px">
        <div class="mono" style="font-size:12px;color:rgba(123,227,180,.75);letter-spacing:.2em">${d.n}</div>
        <div style="font-size:33px;font-weight:700;letter-spacing:-.02em">${d.t}</div>
      </div>
      <div style="font-size:16px;line-height:1.7;color:var(--muted);margin-top:12px;min-height:56px">${d.d}</div>`;
    const thumb = evCard(d.ev, 520, 232, { t0: T + 3.4 + i * 0.3, rate: 0.55, offset: 8, dim: true });
    abs(thumb.el, 0, 210);
    thumb.el.style.borderRadius = '6px';
    c.appendChild(thumb.el);
    const tg = mk('div', 'tag');
    abs(tg, 2, 460, 420);
    tg.style.color = 'rgba(123,227,180,.72)';
    tg.textContent = d.tag;
    c.appendChild(tg);
    s.appendChild(c);
    gsap.set(c, { opacity: 0, y: 40 });
    tl.to(c, { opacity: 1, y: 0, duration: 1.0, ease: E.ex }, T + 1.4 + i * 0.2);
    tl.from(c.querySelector('.hair-mint'), { scaleX: 0, duration: 1.1, ease: E.ex }, T + 1.5 + i * 0.2);
    tl.from(thumb.el, { opacity: 0, y: 24, duration: 0.9, ease: E.q }, T + 3.2 + i * 0.25);
    return c;
  });

  tl.to(cards, { opacity: 0.5, duration: 0.4 }, T + 6.0);
  cards.forEach((c, i) => {
    tl.to(c, { opacity: 1, duration: 0.5, ease: E.sine }, T + 6.0 + i * 0.75);
  });
  cards.forEach((c, i) => {
    const line = c.querySelector('.hair-mint');
    tl.to(line, { background: 'linear-gradient(90deg, rgba(123,227,180,0.95), rgba(123,227,180,0.1))', duration: 0.4 }, T + 6.0 + i * 0.75);
    tl.to(line, { background: 'linear-gradient(90deg, rgba(123,227,180,0.55), rgba(123,227,180,0))', duration: 1.2 }, T + 6.6 + i * 0.75);
  });

  const foot = mk('div', 'tag');
  abs(foot, 120, 962, 900);
  foot.style.cssText += 'font-size:13px;letter-spacing:.14em;color:rgba(234,243,238,.4)';
  foot.textContent = '可验证，才算记住了。';
  s.appendChild(foot);
  tl.from(foot, { opacity: 0, duration: 0.8 }, T + 8.8);

  tl.to([hero, foot], { opacity: 0, duration: 0.5 }, T + dur - 2.4);
  tl.to(cards, { opacity: 0, y: -20, duration: 0.7, ease: 'power2.in', stagger: 0.06 }, T + dur - 2.6);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 09 边界与结尾 ================= */
function sceneEnd(T, dur) {
  const s = mk('div', 'scene');
  abs(s, 0, 0, 1920, 1080);
  scenes.appendChild(s);
  s.style.opacity = 0;
  const tl = gsap.timeline();
  setMark(T + 0.25, '08 / 08', '边界');

  const g = mk('div', 'glow');
  abs(g, -240, 460, 1200, 1200);
  s.appendChild(g);
  tl.fromTo(g, { opacity: 0 }, { opacity: 0.45, duration: 2.0, ease: E.sine }, T);

  const ch = chapterHead(s, '08', '边界', 'BOUNDARY');
  tl.from(ch, { opacity: 0, x: -24, duration: 0.7, ease: E.q }, T + 0.2)
    .from(ch.querySelector('.rule'), { scaleX: 0, duration: 0.9, ease: E.ex }, T + 0.5);

  const hero = heroBlock(s, 120, 262, ['说清楚边界，', '比承诺<span class="kw">全能</span>更可信。'], { size: 'sm', w: 1180 });
  reveal(tl, T + 0.5, hero, { stagger: 0.12 });

  const rows = [
    ['存到哪里', 'SQLite 单文件 · 图片 · 生成的资料，全部留在这台电脑。', 'local', 'THIS PC'],
    ['图片', '只做本地 OCR，图片本身不出本机。', 'local', 'LOCAL OCR'],
    ['会联网的', '提问与检索的文字会发往 DeepSeek。', 'net', 'DEEPSEEK'],
    ['不做的', '不下载视频、不二次分发、不代刷课、不自动答题。', 'none', '—'],
  ];
  rows.forEach((r, i) => {
    const y = 500 + i * 100;
    const box = mk('div');
    abs(box, 120, y, 1680, 92);
    const hr = mk('div', 'hair');
    abs(hr, 0, 0, 1680, 1);
    hr.style.transformOrigin = '0 50%';
    box.appendChild(hr);
    const lb = mk('div', 'mono');
    abs(lb, 0, 22, 170);
    lb.style.cssText += `font-size:13px;letter-spacing:.12em;color:${r[2] === 'net' ? 'var(--warn)' : 'rgba(123,227,180,.82)'}`;
    lb.textContent = '● ' + r[0];
    box.appendChild(lb);
    const tx = mk('div');
    abs(tx, 210, 16, 1230);
    tx.style.cssText += `font-size:26px;letter-spacing:.01em;color:${r[2] === 'net' ? '#f0d8d1' : '#dbe9e1'}`;
    tx.textContent = r[1];
    box.appendChild(tx);
    const tg = mk('div', 'tag');
    abs(tg, 1470, 22, 210);
    tg.style.cssText += `font-size:12px;letter-spacing:.16em;text-align:right;color:${r[2] === 'net' ? 'rgba(232,118,95,.8)' : 'rgba(234,243,238,.34)'}`;
    tg.textContent = r[3];
    box.appendChild(tg);
    s.appendChild(box);
    gsap.set(box, { opacity: 0, y: 22 });
    tl.to(box, { opacity: 1, y: 0, duration: 0.9, ease: E.ex }, T + 1.7 + i * 0.42);
    tl.from(hr, { scaleX: 0, duration: 1.0, ease: E.ex }, T + 1.7 + i * 0.42);
  });

  tl.to([hero, ch], { opacity: 0, duration: 0.7, ease: 'power2.in' }, T + 6.6);
  tl.to(s.children, { opacity: 0, duration: 0.8, ease: 'power2.in' }, T + 6.8);

  // 结尾卡
  const endWrap = mk('div');
  abs(endWrap, 0, 0, 1920, 1080);
  s.appendChild(endWrap);
  const eg = mk('div', 'glow');
  abs(eg, 60, 240, 900, 900);
  endWrap.appendChild(eg);
  tl.fromTo(eg, { opacity: 0 }, { opacity: 0.55, duration: 1.6 }, T + 7.2);

  const logo = logoMark(120, 424, 104);
  endWrap.appendChild(logo);
  const ghost = mk('div');
  abs(ghost, 1090, 292, 780);
  ghost.style.cssText += 'font-family:var(--mono);font-size:190px;letter-spacing:-.02em;color:rgba(123,227,180,.055);line-height:1';
  ghost.textContent = '05:38';
  endWrap.appendChild(ghost);
  const wm = mk('div');
  abs(wm, 268, 424, 900, 64);
  wm.style.cssText += 'font-size:50px;font-weight:700;letter-spacing:.14em';
  wm.textContent = 'STUDYMATE';
  endWrap.appendChild(wm);
  const tg = mk('div');
  abs(tg, 270, 494, 900, 40);
  tg.style.cssText += 'font-size:26px;color:#cfe0d6';
  tg.textContent = '把课，变成自己的。';
  endWrap.appendChild(tg);

  const rule = mk('div');
  abs(rule, 120, 596, 1680, 1);
  rule.style.cssText += 'background:linear-gradient(90deg,rgba(234,243,238,.22),rgba(234,243,238,.04));transform-origin:0 50%';
  endWrap.appendChild(rule);

  const foot = mk('div', 'tag');
  abs(foot, 122, 626, 1300);
  foot.style.cssText += 'font-size:14px;letter-spacing:.06em;line-height:2;color:rgba(234,243,238,.52)';
  foot.innerHTML = 'Windows 桌面端 · 数据留本机 · 图片只本地 OCR<br>提问与检索文字会发往 DeepSeek';
  endWrap.appendChild(foot);

  const yr = mk('div', 'tag');
  abs(yr, 1500, 626, 300);
  yr.style.cssText += 'font-size:12px;letter-spacing:.2em;text-align:right;color:rgba(234,243,238,.3)';
  yr.textContent = '2026 · v1';
  endWrap.appendChild(yr);

  tl.from(logo, { opacity: 0, scale: 0.94, duration: 0.8, ease: E.ex }, T + 7.4)
    .from(ghost, { opacity: 0, x: 26, duration: 1.8, ease: E.ex }, T + 7.2)
    .from(wm, { opacity: 0, y: 14, duration: 0.9, ease: E.q }, T + 7.7)
    .from(tg, { opacity: 0, y: 14, duration: 0.9, ease: E.q }, T + 7.9)
    .from(rule, { scaleX: 0, duration: 1.2, ease: E.ex }, T + 8.3)
    .from(foot, { opacity: 0, duration: 0.9 }, T + 8.6)
    .from(yr, { opacity: 0, duration: 0.9 }, T + 8.8);

  tl.to([hud.querySelector('.hud-baseline'), hud.querySelector('.hud-ticks'), hud.querySelector('.hud-br')], { opacity: 0.22, duration: 1.0 }, T + 7.0);

  tl.to(endWrap, { opacity: 0, duration: 1.4, ease: 'power2.in' }, T + dur - 2.4);

  tl.set(s, { opacity: 1 }, T).set(s, { opacity: 0 }, T + dur);
  master.add(tl, 0);
  return dur;
}

/* ================= 组装 ================= */
async function boot() {
  EV = await (await fetch('/assets/ev/index.json')).json();
  master = gsap.timeline({ paused: true, defaults: { ease: 'none' } });

  // [场景, 内容时长, 倍速]。短版是「补速重剪」，不是把长版硬压
  const plan = IS_SHORT
    ? [[sceneHook, 14, 1.5], [sceneAnchor, 26, 1.5], [sceneOutput, 30, 1.55],
       [sceneHighlights, 26, 1.5], [sceneEnd, 22, 1.4]]
    : [[sceneHook, 14, 1], [scenePosition, 18, 1], [sceneCapture, 28, 1], [sceneAnchor, 24, 1],
       [sceneOutput, 30, 1], [sceneReview, 22, 1], [sceneWidget, 16, 1], [sceneHighlights, 26, 1], [sceneEnd, 22, 1]];

  let p = 0;
  const info = [];
  for (const [fn, dur, k] of plan) {
    const cap = [];
    const origAdd = master.add.bind(master);
    master.add = function (tl) { cap.push(tl); return this; };
    fn(0, dur);
    master.add = origAdd;
    const tl = cap[0];
    if (k !== 1) tl.timeScale(k);
    const real = dur / k;
    origAdd(tl, p);
    info.push({ fn, start: p, real, k });
    p += real;
  }

  // 章节标记按实际排期重算
  marks.length = 0;
  info.forEach((it) => {
    const cnMap = { sceneHook: '开场', scenePosition: '定位', sceneCapture: '采集链路', sceneAnchor: '时间锚点', sceneOutput: '交付', sceneReview: '复习', sceneWidget: '桌宠', sceneHighlights: '亮点', sceneEnd: '边界' };
    const noMap = { sceneHook: '00 / 08', scenePosition: '01 / 08', sceneCapture: '02 / 08', sceneAnchor: '03 / 08', sceneOutput: '04 / 08', sceneReview: '05 / 08', sceneWidget: '06 / 08', sceneHighlights: '07 / 08', sceneEnd: '08 / 08' };
    setMark(it.start + 0.3 / it.k, noMap[it.fn.name], cnMap[it.fn.name]);
  });

  // 依赖绝对时间的特效
  converge = { from: info[0].start + 7.3 / info[0].k, to: info[0].start + 9.2 / info[0].k, cx: 960, cy: 496 };
  const ci = info.findIndex((x) => x.fn === sceneCapture);
  if (ci >= 0) {
    streams.push({ x0: 200, x1: 1650, y: 742, from: info[ci].start + 3.0 / info[ci].k, to: info[ci].start + 19.5 / info[ci].k, amp: 4, count: 30 });
  }

  // 转场：除最后一段外，全部用设计过的转场，而不是淡出拼接
  info.slice(1).forEach((it, i) => {
    const b = it.start;
    const prev = info[i].fn.name;
    if (prev === 'sceneOutput') sweep(b - 0.5, false);
    else if (prev === 'sceneAnchor') sweep(b - 0.5, true);
    else if (prev === 'sceneCapture') wipe(b - 0.5, { dur: 1.1 });
    else wipe(b - 0.5, { dur: 0.9 });
  });

  master.totalDuration(p);
  window.__duration = p;
  window.__ready = true;
}

window.__seek = async (t) => {
  master.seek(t, false);
  let cur = { no: '00 / 08', cn: '开场' };
  for (const m of marks) if (m.t <= t) cur = m;
  hudNo.textContent = cur.no;
  hudChap.textContent = cur.cn;
  const ff = Math.floor((t % 1) * FPS);
  hudTC.textContent = `T+ ${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
  drawFX(t);
  const ps = [];
  for (const p of plates) if (t >= p.start - 1.0 && t <= p.start + 40) ps.push(paintPlate(p, t));
  await Promise.all(ps);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
};

boot();
