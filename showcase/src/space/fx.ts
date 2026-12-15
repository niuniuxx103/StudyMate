/**
 * 2D 特效层：星场、浮尘、轨道光带、冲击环、纸屑。
 * 全部是 t 的纯函数；随机量用固定种子，重渲染结果一致。
 */

export interface PetBox {
  x: number;
  y: number;
  ball: number;
  rim: number;
  orbit: number;
  orbitPhase: number;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const W = 1280;
const H = 720;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/* ---------------- 星场 ---------------- */

interface Star {
  x: number;
  y: number;
  r: number;
  b: number;
  layer: number;
  ph: number;
  warm: number;
}

let stars: Star[] | null = null;

function buildStars() {
  const rnd = mulberry32(20261215);
  const list: Star[] = [];
  for (let i = 0; i < 300; i += 1) {
    const layer = i < 300 ? 0 : i < 440 ? 1 : 2;
    list.push({
      x: rnd() * W,
      y: rnd() * H,
      r: layer === 2 ? 0.9 + rnd() * 0.9 : 0.45 + rnd() * 0.55,
      b: 0.25 + rnd() * 0.75,
      layer,
      ph: rnd() * Math.PI * 2,
      warm: rnd()
    });
  }
  stars = list;
}

let sprite: HTMLCanvasElement | null = null;
function glowSprite() {
  if (sprite) return sprite;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,248,230,0.75)');
  grad.addColorStop(0.45, 'rgba(180,230,225,0.20)');
  grad.addColorStop(1, 'rgba(120,200,200,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  sprite = c;
  return c;
}

export function drawStars(ctx: CanvasRenderingContext2D, t: number, alpha: number) {
  if (!stars) buildStars();
  ctx.clearRect(0, 0, W, H);
  if (alpha <= 0.001) return;
  const spriteEl = glowSprite();
  const time = t / 1000;
  for (const s of stars!) {
    const speed = s.layer === 0 ? 1.6 : s.layer === 1 ? 3.4 : 6.2;
    const x = (s.x + time * speed) % W;
    const y = s.y + Math.sin(time * 0.15 + s.ph) * (s.layer + 1) * 0.6;
    const tw = 0.55 + 0.45 * Math.sin(time * 1.1 + s.ph * 2.3);
    const a = s.b * tw * alpha * (s.layer === 0 ? 0.55 : s.layer === 1 ? 0.8 : 1);
    if (s.r > 1.05) {
      const size = s.r * 9;
      ctx.globalAlpha = a * 0.9;
      ctx.drawImage(spriteEl, x - size / 2, y - size / 2, size, size);
    } else {
      ctx.globalAlpha = a;
      ctx.fillStyle = s.warm > 0.72 ? '#ffe9c4' : '#dff3f4';
      ctx.fillRect(x, y, s.r, s.r);
    }
  }
  ctx.globalAlpha = 1;
}

/* ---------------- 浮尘 ---------------- */

let motes: { x: number; y: number; r: number; sp: number; ph: number }[] | null = null;

export function drawMotes(ctx: CanvasRenderingContext2D, t: number, alpha: number, clear = true) {
  if (!motes) {
    const rnd = mulberry32(778899);
    motes = Array.from({ length: 48 }, () => ({
      x: rnd() * W,
      y: rnd() * H,
      r: 1.6 + rnd() * 5.2,
      sp: 3 + rnd() * 12,
      ph: rnd() * Math.PI * 2
    }));
  }
  if (clear) ctx.clearRect(0, 0, W, H);
  if (alpha <= 0.001) return;
  const spriteEl = glowSprite();
  const time = t / 1000;
  for (const m of motes!) {
    const x = (m.x + time * m.sp) % (W + 80) - 40;
    const y = m.y - time * m.sp * 0.35 + Math.sin(time * 0.5 + m.ph) * 14;
    const yy = ((y % H) + H) % H;
    const a = 0.10 + 0.08 * Math.sin(time * 0.8 + m.ph);
    ctx.globalAlpha = Math.max(0, a * alpha);
    ctx.drawImage(spriteEl, x - m.r, yy - m.r, m.r * 2, m.r * 2);
  }
  ctx.globalAlpha = 1;
}

/* ---------------- 轨道光带 / 冲击环 ---------------- */

function ellipsePoint(cx: number, cy: number, rx: number, ry: number, rot: number, a: number) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const x = Math.cos(a) * rx;
  const y = Math.sin(a) * ry;
  return { x: cx + x * c - y * s, y: cy + x * s + y * c };
}

function ring(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  from: number,
  to: number,
  width: number,
  color: string,
  alpha: number,
  dash?: [number, number]
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.strokeStyle = color;
  // 三层描边模拟辉光：宽而淡 → 窄而实，避免出现像划痕的硬线
  for (const pass of [
    { w: width * 3.4, a: 0.2 },
    { w: width * 1.2, a: 1 }
  ]) {
    ctx.lineWidth = pass.w;
    ctx.globalAlpha = alpha * pass.a;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, from, to);
    ctx.stroke();
  }
  ctx.restore();
}

/** 背层：轨道椭圆、扫光、卫星、地面反光 */
export function drawOrbitBack(ctx: CanvasRenderingContext2D, pet: PetBox, t: number, alpha: number, clear = true) {
  if (clear) ctx.clearRect(0, 0, W, H);
  if (alpha <= 0.001) return;
  const time = t / 1000;
  const cy = pet.y + pet.ball * 0.16;
  const rx = pet.ball * 0.95;
  const ry = pet.ball * 0.26;
  const rot = -0.3;
  const orbit = pet.orbit * alpha;

  // 桌宠背后的柔光：替代实时 bloom，让主体从深空里“亮起来”
  const aura = ctx.createRadialGradient(pet.x, pet.y - pet.ball * 0.05, pet.ball * 0.2, pet.x, pet.y, pet.ball * 1.15);
  aura.addColorStop(0, `rgba(130, 210, 225, ${0.30 * orbit})`);
  aura.addColorStop(0.55, `rgba(70, 150, 175, ${0.13 * orbit})`);
  aura.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(pet.x, pet.y, pet.ball * 1.15, 0, Math.PI * 2);
  ctx.fill();

  // 地平反光：让桌宠像浮在星尘上，而不是贴在背景上
  const floor = ctx.createRadialGradient(pet.x, cy + pet.ball * 0.36, 0, pet.x, cy + pet.ball * 0.36, pet.ball * 1.0);
  floor.addColorStop(0, `rgba(120, 220, 210, ${0.16 * orbit})`);
  floor.addColorStop(0.45, `rgba(60, 140, 150, ${0.08 * orbit})`);
  floor.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = floor;
  ctx.beginPath();
  ctx.ellipse(pet.x, cy + pet.ball * 0.36, pet.ball * 1.05, pet.ball * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();

  // 后半个轨道（细线 + 虚线）
  ring(ctx, pet.x, cy, rx, ry, rot, Math.PI, Math.PI * 2, 1.0, 'rgba(150, 235, 225, 1)', 0.30 * orbit);
  ring(ctx, pet.x, cy, rx * 1.16, ry * 1.15, rot + 0.14, Math.PI, Math.PI * 2, 0.7, 'rgba(240, 201, 143, 1)', 0.20 * orbit, [26, 40]);

  // 扫光：沿外环缓慢行进的一段高亮弧
  const sweepA = pet.orbitPhase * Math.PI * 2 + time * 0.35;
  for (let i = 0; i < 9; i += 1) {
    const a0 = sweepA - i * 0.045;
    ring(
      ctx,
      pet.x,
      cy,
      rx * 1.02,
      ry * 1.02,
      rot,
      a0 - 0.02,
      a0 + 0.02,
      2.6 - i * 0.15,
      'rgba(190, 255, 244, 1)',
      (0.42 - i * 0.028) * orbit
    );
  }

  // 卫星：两粒带拖影的光点
  for (let k = 0; k < 2; k += 1) {
    const base = sweepA * (k === 0 ? 1 : -0.62) + k * 2.1;
    for (let i = 7; i >= 0; i -= 1) {
      const a = base - i * 0.035;
      const pt = ellipsePoint(pet.x, cy, rx * 1.02, ry * 1.02, rot, a);
      const r = (k === 0 ? 2.4 : 1.9) * (1 - i * 0.09);
      ctx.globalAlpha = (0.5 - i * 0.055) * orbit;
      ctx.fillStyle = k === 0 ? '#d8fff8' : '#ffe1b0';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(0.4, r), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** 前层：前半个轨道弧 + 暖色补光，压在桌宠前面制造纵深 */
export function drawOrbitFront(ctx: CanvasRenderingContext2D, pet: PetBox, t: number, alpha: number) {
  ctx.clearRect(0, 0, W, H);
  if (alpha <= 0.001) return;
  const cy = pet.y + pet.ball * 0.16;
  const rx = pet.ball * 0.95;
  const ry = pet.ball * 0.26;
  const rot = -0.3;
  const orbit = pet.orbit * alpha;
  ring(ctx, pet.x, cy, rx, ry, rot, 0, Math.PI, 1.0, 'rgba(170, 245, 235, 1)', 0.16 * orbit);
  ring(ctx, pet.x, cy, rx * 1.16, ry * 1.15, rot + 0.14, 0, Math.PI, 0.7, 'rgba(255, 225, 180, 1)', 0.12 * orbit, [30, 46]);

  const time = t / 1000;
  const sweepA = pet.orbitPhase * Math.PI * 2 + time * 0.35;
  for (let i = 0; i < 7; i += 1) {
    const a0 = sweepA - i * 0.045;
    ring(
      ctx,
      pet.x,
      cy,
      rx * 0.99,
      ry * 0.99,
      rot,
      a0 - 0.02,
      a0 + 0.02,
      2.2 - i * 0.18,
      'rgba(210, 255, 248, 1)',
      (0.26 - i * 0.024) * orbit
    );
  }
  ctx.globalAlpha = 1;
}

/** 点击冲击环 + 径向火花 */
export function drawShock(ctx: CanvasRenderingContext2D, pet: PetBox, p: number, alpha: number) {
  if (p <= 0 || p >= 1 || alpha <= 0.001) return;
  const rnd = mulberry32(4242);
  for (let k = 0; k < 3; k += 1) {
    const pp = Math.max(0, Math.min(1, p * 1.15 - k * 0.14));
    if (pp <= 0 || pp >= 1) continue;
    const r = pet.ball * (0.42 + pp * 0.95);
    ctx.globalAlpha = Math.pow(1 - pp, 2.2) * 0.75 * alpha;
    ctx.strokeStyle = k === 1 ? 'rgba(255, 226, 180, 1)' : 'rgba(180, 255, 244, 1)';
    ctx.lineWidth = 2.4 * (1 - pp) + 0.5;
    ctx.beginPath();
    ctx.arc(pet.x, pet.y, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // 火花
  const n = 26;
  for (let i = 0; i < n; i += 1) {
    const a = rnd() * Math.PI * 2;
    const speed = 0.55 + rnd() * 0.9;
    const dist = pet.ball * (0.42 + p * speed);
    const len = pet.ball * 0.06 * (1 - p) * (0.6 + rnd());
    const x0 = pet.x + Math.cos(a) * dist;
    const y0 = pet.y + Math.sin(a) * dist;
    ctx.globalAlpha = Math.pow(1 - p, 2) * alpha * 0.9;
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(255, 232, 190, 1)' : 'rgba(200, 255, 246, 1)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + Math.cos(a) * len * 3.2, y0 + Math.sin(a) * len * 3.2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** 纸屑：笔记卡片删除时的碎散（复刻产品「纸屑化」语义） */
const SCRAP_COLORS = ['#ffffff', '#f4fbf6', '#e8f6ec', '#c8e96b', '#9fd6b2', '#2f9e63'];

export function drawScraps(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  p: number,
  alpha: number
) {
  if (p <= 0 || p >= 1 || alpha <= 0.001) return;
  const rnd = mulberry32(9107);
  const count = 120;
  for (let i = 0; i < count; i += 1) {
    const sx = rect.x + rnd() * rect.w;
    const sy = rect.y + rnd() * rect.h;
    const vx = 30 + rnd() * 120;
    const vy = 10 + rnd() * 90;
    const w = 1.4 + rnd() * 3.2;
    const h = 2.2 + rnd() * 4.5;
    const rot = (rnd() - 0.5) * 6 * p * 6;
    const life = 0.7 + rnd() * 0.3;
    if (p > life) continue;
    const k = p / life;
    const x = sx + vx * p * 2.4;
    const y = sy + vy * p * 2.4 + 200 * p * p;
    ctx.save();
    ctx.globalAlpha = (1 - k) * 0.92 * alpha;
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = SCRAP_COLORS[Math.floor(rnd() * SCRAP_COLORS.length)];
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

/**
 * 碎散退场：整窗按网格拆成细沙，向一侧飘散并淡出。
 * 对应产品里 runSandDissolve 的「整窗碎散」语义（产品走主进程截图，这里用粒子近似）。
 */
export function drawSand(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  p: number,
  alpha: number,
  colors = ['#f6d8a6', '#9fe0e4', '#dfeaea', '#f0c98f', '#5f9aa0']
) {
  if (p <= 0 || p >= 1 || alpha <= 0.001) return;
  const rnd = mulberry32(31337);
  const cols = 34;
  const rows = 40;
  for (let i = 0; i < cols; i += 1) {
    for (let j = 0; j < rows; j += 1) {
      // 从右往左剥落：右侧先散
      const local = clamp01((p * 2.6 - (1 - i / cols) * 0.9 - rnd() * 0.25));
      if (local <= 0) continue;
      const sx = rect.x + (i / cols) * rect.w + (rnd() - 0.5) * 4;
      const sy = rect.y + (j / rows) * rect.h + (rnd() - 0.5) * 4;
      const drift = 46 + rnd() * 120;
      const x = sx + local * local * drift * 2.2;
      const y = sy + local * (rnd() - 0.35) * 90 + local * local * 60;
      const size = 1.1 + rnd() * 2.4;
      ctx.globalAlpha = (1 - local) * 0.85 * alpha;
      ctx.fillStyle = colors[Math.floor(rnd() * colors.length)];
      ctx.fillRect(x, y, size, size * (1 + rnd()));
    }
  }
  ctx.globalAlpha = 1;
}

export const STAGE_SIZE = { W, H };
