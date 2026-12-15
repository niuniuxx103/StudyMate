/**
 * 展示层特效：沙粒退场、纸屑、点击涟漪、出现光扫、状态环、虚拟光标。
 * 所有粒子由固定种子预生成，绘制只依赖 t 与进度，可逐帧重放。
 */
import { clamp, easeOutCubic, mulberry32, pulse, smoothstep } from './timeline.js';

const W = 1920;
const H = 1080;

const SAND_COLORS = ['#0a1c22', '#102c32', '#173b42', '#f0c98f', '#e9d8a6', '#9fe0e4', '#dcebea'];
const SCRAP_COLORS = ['#ffffff', '#f4fbf6', '#e8f6ec', '#c8e96b', '#9fd6b2', '#f0c98f'];

function buildSand(seed, rect, count) {
  const random = mulberry32(seed);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({
      x: rect.x + random() * rect.w,
      y: rect.y + random() * rect.h,
      vx: 18 + random() * 128,
      vy: -14 + random() * 92,
      size: 1 + Math.pow(random(), 1.6) * 3.6,
      delay: random() * 0.22,
      swirl: (random() - 0.5) * 26,
      color: SAND_COLORS[Math.floor(random() * SAND_COLORS.length)],
      shape: random() < 0.28 ? 'line' : 'dot'
    });
  }
  return items;
}

function buildScraps(seed, rect, count) {
  const random = mulberry32(seed);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({
      x: rect.x + random() * rect.w,
      y: rect.y + random() * rect.h,
      vx: (random() - 0.5) * 150,
      vy: 20 + random() * 120,
      rot: random() * Math.PI * 2,
      vr: (random() - 0.5) * 10,
      w: 1.4 + random() * 3,
      h: 2.4 + random() * 6,
      delay: random() * 0.14,
      color: SCRAP_COLORS[Math.floor(random() * SCRAP_COLORS.length)]
    });
  }
  return items;
}

export function createFx(canvas) {
  const ctx = canvas.getContext('2d');
  const sandCache = new Map();
  const scrapCache = new Map();

  function sandFor(key, rect) {
    if (!sandCache.has(key)) sandCache.set(key, buildSand(0x5a4d00 + key.length * 97, rect, 460));
    return sandCache.get(key);
  }

  function scrapsFor(key, rect) {
    if (!scrapCache.has(key)) scrapCache.set(key, buildScraps(0x7c0a00 + key.length * 31, rect, 76));
    return scrapCache.get(key);
  }

  function roundRect(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawGlow(item, t) {
    const progress = clamp((t - item.start) / (item.duration ?? 0.75));
    if (progress <= 0 || progress >= 1) return;
    const ease = easeOutCubic(progress);
    const alpha = (1 - progress) * 0.55;
    const pad = 10 + ease * 26;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = `rgba(240, 201, 143, ${alpha * 0.8})`;
    ctx.lineWidth = 2;
    ctx.shadowColor = `rgba(240, 201, 143, ${alpha})`;
    ctx.shadowBlur = 22;
    roundRect(item.rect.x - pad, item.rect.y - pad, item.rect.w + pad * 2, item.rect.h + pad * 2, 20 + pad * 0.4);
    ctx.stroke();
    const gradient = ctx.createRadialGradient(
      item.rect.x + item.rect.w / 2,
      item.rect.y + item.rect.h / 2,
      item.rect.w * 0.1,
      item.rect.x + item.rect.w / 2,
      item.rect.y + item.rect.h / 2,
      item.rect.w * (0.6 + ease * 0.4)
    );
    gradient.addColorStop(0, `rgba(120, 230, 220, ${alpha * 0.1})`);
    gradient.addColorStop(0.7, `rgba(240, 201, 143, ${alpha * 0.12})`);
    gradient.addColorStop(1, 'rgba(240, 201, 143, 0)');
    ctx.fillStyle = gradient;
    roundRect(item.rect.x, item.rect.y, item.rect.w, item.rect.h, 20);
    ctx.fill();
    ctx.restore();
  }

  function drawDissolve(item, t) {
    const duration = item.duration ?? 0.62;
    const progress = (t - item.start) / duration;
    if (progress < 0 || progress > 1) return;
    const particles = sandFor(item.key, item.rect);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      const age = clamp((progress - p.delay) / (1 - p.delay));
      if (age <= 0 || age >= 1) continue;
      const ease = 1 - Math.pow(1 - age, 2.2);
      const x = p.x + p.vx * ease + Math.sin(age * 9 + p.delay * 20) * p.swirl * age;
      const y = p.y + p.vy * ease + age * age * 48;
      const alpha = (1 - age) * (0.25 + 0.75 * (1 - p.delay));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      if (p.shape === 'line') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(p.delay * 6 + age * 2);
        ctx.fillRect(-p.size * 2.2, -0.6, p.size * 4.4, 1.2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, p.size * (0.6 + age * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // 退场时窗内快速压暗，让粒子接管
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const veil = clamp(progress * 2.6);
    ctx.fillStyle = `rgba(2, 8, 12, ${0.55 * (1 - veil)})`;
    roundRect(item.rect.x, item.rect.y, item.rect.w, item.rect.h, 20);
    ctx.fill();
    ctx.restore();
  }

  function drawScraps(item, t) {
    const duration = item.duration ?? 1.0;
    const progress = (t - item.start) / duration;
    if (progress < 0 || progress > 1) return;
    const particles = scrapsFor(item.key, item.rect);
    ctx.save();
    for (const p of particles) {
      const age = clamp((progress - p.delay) / (1 - p.delay));
      if (age <= 0 || age >= 1) continue;
      const ease = 1 - Math.pow(1 - age, 1.8);
      const x = p.x + p.vx * ease;
      const y = p.y + p.vy * ease + age * age * 90;
      const alpha = (1 - age) * 0.92;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(p.rot + p.vr * ease);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    ctx.restore();
  }

  function drawRing(item, t) {
    const progress = clamp((t - item.start) / (item.duration ?? 0.9));
    if (progress <= 0 || progress >= 1) return;
    const ease = easeOutCubic(progress);
    const radius = (item.r ?? 120) + ease * (item.grow ?? 120);
    const alpha = (1 - progress) * 0.7;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = item.color ?? `rgba(135, 235, 224, ${alpha})`;
    ctx.lineWidth = 2.2 * (1 - progress) + 0.6;
    ctx.shadowColor = ctx.strokeStyle;
    ctx.shadowBlur = 24;
    ctx.beginPath();
    ctx.arc(item.x, item.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawSweep(item, t) {
    const progress = clamp((t - item.start) / (item.duration ?? 0.8));
    if (progress <= 0 || progress >= 1) return;
    const ease = easeOutCubic(progress);
    const x = item.rect.x + item.rect.w * (0.15 + ease * 0.7);
    const gradient = ctx.createLinearGradient(x - 60, 0, x + 60, 0);
    gradient.addColorStop(0, 'rgba(220, 250, 245, 0)');
    gradient.addColorStop(0.5, `rgba(220, 250, 245, ${0.12 * (1 - progress)})`);
    gradient.addColorStop(1, 'rgba(220, 250, 245, 0)');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = gradient;
    ctx.fillRect(x - 60, item.rect.y, 120, item.rect.h);
    ctx.restore();
  }

  function cursorAt(path, t) {
    if (!path.length) return null;
    if (t < path[0].t) return null;
    for (let i = 0; i < path.length - 1; i += 1) {
      const a = path[i];
      const b = path[i + 1];
      if (t >= a.t && t <= b.t) {
        const k = smoothstep(a.t, b.t, t);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
    }
    const lastPoint = path[path.length - 1];
    return t <= lastPoint.t + 1.2 ? { x: lastPoint.x, y: lastPoint.y } : null;
  }

  function drawCursor(opts, t) {
    if (!opts.cursorPath) return;
    const point = cursorAt(opts.cursorPath, t);
    if (!point) return;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const halo = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, 26);
    halo.addColorStop(0, 'rgba(255, 250, 235, 0.32)');
    halo.addColorStop(0.4, 'rgba(240, 201, 143, 0.12)');
    halo.addColorStop(1, 'rgba(240, 201, 143, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.strokeStyle = 'rgba(10, 20, 24, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    for (const click of opts.clicks ?? []) {
      const k = pulse(t, click.t, 0.36);
      if (k <= 0.001) continue;
      const p = 1 - k;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.strokeStyle = `rgba(240, 201, 143, ${0.75 * k})`;
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(240, 201, 143, 0.7)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(click.x, click.y, 8 + p * 34, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 245, 225, ${0.85 * k})`;
      ctx.beginPath();
      ctx.arc(click.x, click.y, 3 + p * 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function draw(t, opts = {}) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    for (const item of opts.glows ?? []) drawGlow(item, t);
    for (const item of opts.sweeps ?? []) drawSweep(item, t);
    for (const item of opts.rings ?? []) drawRing(item, t);
    for (const item of opts.dissolves ?? []) drawDissolve(item, t);
    for (const item of opts.scraps ?? []) drawScraps(item, t);
    drawCursor(opts, t);
  }

  return { draw };
}
