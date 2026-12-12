import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * 气泡外沿粒子：单层 canvas，只沿圆角矩形外沿画光点，不进入文字区。
 * 参数化后可供线索气泡、费曼追问卡等复用；同屏总量超过预算时自动降密度。
 */

export type ParticleEdgeProps = {
  /** 每 100px 周长的基础粒子数 */
  density?: number;
  /** 光点基础半径（CSS px） */
  dotRadius?: number;
  /** 从外向内聚合的时长 */
  aggregateMs?: number;
  /** 光点距气泡外沿的偏移 */
  edgeOffset?: number;
  /** 颜色令牌，例如 --cc-clue-particle */
  colorToken?: string;
  colorFallback?: string;
  /** 同一位置稳定复现 */
  seed?: number;
  /** 入场错峰，毫秒 */
  delayMs?: number;
  /** 气泡正在消失：粒子向外散开 */
  leaving?: boolean;
  className?: string;
  ariaHidden?: boolean;
};

const TAU = Math.PI * 2;
const PARTICLE_BUDGET = 200;

type Particle = {
  angle: number;
  speed: number;
  phase: number;
  twinkle: number;
  spawn: number;
  drift: number;
  burst: number;
  size: number;
  delay: number;
};

type Listener = (scale: number) => void;
const listeners = new Map<symbol, { base: number; notify: Listener }>();
let totalBase = 0;

function recomputeBudget() {
  const scale = totalBase > PARTICLE_BUDGET ? PARTICLE_BUDGET / totalBase : 1;
  for (const item of listeners.values()) item.notify(scale);
}

function register(id: symbol, notify: Listener) {
  listeners.set(id, { base: 0, notify });
}

function reportBase(id: symbol, base: number) {
  const item = listeners.get(id);
  if (!item) return;
  if (item.base === base) return;
  totalBase += base - item.base;
  item.base = base;
  recomputeBudget();
}

function unregister(id: symbol) {
  const item = listeners.get(id);
  if (!item) return;
  totalBase = Math.max(0, totalBase - item.base);
  listeners.delete(id);
  recomputeBudget();
}

function mulberry32(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let next = value;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * 外沿椭圆采样：与旧版 DOM 粒子同一套位置分布（x 半径 48%、y 半径 47%），
 * 只沿气泡外沿走动，不会进入中间文字区。
 */
function ellipseSampler(x: number, y: number, w: number, h: number) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = Math.max(1, w * 0.5);
  const ry = Math.max(1, h * 0.48);
  return {
    cx,
    cy,
    rx,
    ry,
    at(angle: number) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const nx = cos / rx;
      const ny = sin / ry;
      const length = Math.hypot(nx, ny) || 1;
      return {
        x: cx + cos * rx,
        y: cy + sin * ry,
        nx: nx / length,
        ny: ny / length
      };
    }
  };
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  return reduced;
}

export function ParticleEdge({
  density = 1,
  dotRadius = 2.45,
  aggregateMs = 620,
  edgeOffset = 13,
  colorToken = '--cc-clue-particle',
  colorFallback = '#fff8e2',
  seed = 1,
  delayMs = 0,
  leaving = false,
  className = '',
  ariaHidden = true
}: ParticleEdgeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const instanceId = useRef(Symbol('particle-edge'));
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [budgetScale, setBudgetScale] = useState(1);
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const update = () => {
      const next = { w: canvas.clientWidth, h: canvas.clientHeight };
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const id = instanceId.current;
    register(id, setBudgetScale);
    return () => unregister(id);
  }, []);

  const bubbleW = Math.max(0, size.w - edgeOffset * 2);
  const bubbleH = Math.max(0, size.h - edgeOffset * 2);
  const baseCount = (bubbleW > 340 ? 24 : 18) * density;

  useEffect(() => {
    if (!bubbleW || !bubbleH) return;
    reportBase(instanceId.current, clamp(baseCount, 8, 36));
  }, [bubbleW, bubbleH, baseCount]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bubbleW || !bubbleH || !size.w || !size.h) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const color = getComputedStyle(canvas).getPropertyValue(colorToken).trim() || colorFallback;
    const count = Math.max(8, Math.round(clamp(baseCount, 8, 36) * budgetScale));
    const rand = mulberry32(seed * 2654435761 + Math.round(bubbleW) * 31 + Math.round(bubbleH) * 17);
    const sampler = ellipseSampler(edgeOffset, edgeOffset, bubbleW, bubbleH);
    const particles: Particle[] = Array.from({ length: count }, (_, index) => ({
      angle: ((index + (rand() - 0.5) * 0.42) / count) * TAU,
      speed: 0.16 + rand() * 0.28,
      phase: rand() * TAU,
      twinkle: 1.4 + rand() * 2.2,
      spawn: 22 + rand() * 16,
      drift: 1.4 + rand() * 2.4,
      burst: 16 + rand() * 22,
      size: dotRadius * (0.55 + rand() * 0.9),
      delay: rand() * 180
    }));

    const pointer = { x: sampler.cx, y: sampler.cy, inside: false };
    const host = canvas.parentElement;
    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      pointer.inside = true;
    };
    const onLeave = () => {
      pointer.inside = false;
    };
    host?.addEventListener('pointerenter', onMove);
    host?.addEventListener('pointermove', onMove);
    host?.addEventListener('pointerleave', onLeave);

    let raf = 0;
    let hover = 0;
    const born = performance.now();
    const enterDelay = leaving ? 0 : delayMs;

    const draw = (now: number) => {
      if (document.hidden) return;
      const life = now - born - enterDelay;
      const enter = reduced ? 1 : easeOutCubic(clamp(life / aggregateMs, 0, 1));
      const leaveT = leaving && !reduced ? easeOutCubic(clamp((now - born) / 860, 0, 1)) : 0;
      hover += ((pointer.inside && !leaving ? 1 : 0) - hover) * 0.14;

      ctx.clearRect(0, 0, size.w, size.h);
      ctx.fillStyle = color;

      const rim = 0.1 + enter * 0.08 + hover * 0.28;
      ctx.globalAlpha = leaving ? rim * (1 - leaveT) : rim * Math.min(1, Math.max(0, life) / 180);
      ctx.lineWidth = 1 + hover * 0.8;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.ellipse(sampler.cx, sampler.cy, sampler.rx, sampler.ry, 0, 0, TAU);
      ctx.stroke();

      if (hover > 0.04 && !leaving) {
        const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 78);
        glow.addColorStop(0, color);
        glow.addColorStop(1, 'transparent');
        ctx.globalAlpha = 0.55 * hover;
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = glow;
        ctx.beginPath();
        ctx.ellipse(sampler.cx, sampler.cy, sampler.rx, sampler.ry, 0, 0, TAU);
        ctx.stroke();
        ctx.fillStyle = color;
      }

      const time = now / 1000;
      for (const particle of particles) {
        const local = reduced ? 1 : clamp((life - particle.delay) / aggregateMs, 0, 1);
        if (!reduced && local <= 0) continue;
        const eased = easeOutCubic(local);
        let angle = particle.angle + (reduced ? 0 : time * particle.speed * (leaving ? 2.4 : 1));
        if (hover > 0.02 && !leaving) {
          const aim = Math.atan2(pointer.y - sampler.cy, pointer.x - sampler.cx);
          const delta = Math.atan2(Math.sin(aim - angle), Math.cos(aim - angle));
          const reach = Math.max(0, 1 - Math.hypot(pointer.x - sampler.cx, pointer.y - sampler.cy) / (Math.max(sampler.rx, sampler.ry) + 36));
          angle += delta * reach * hover * 0.42;
        }
        const point = sampler.at(angle);
        let distance = particle.drift * Math.sin(time * particle.twinkle + particle.phase);
        if (!reduced && !leaving) distance = particle.spawn * (1 - eased) + distance * eased;
        if (leaving) distance = particle.drift + particle.burst * leaveT;
        let alpha = reduced ? 0.4 : leaving ? 0.86 * (1 - leaveT) * eased : 0.28 + 0.5 * eased;
        alpha *= 0.72 + 0.28 * Math.sin(time * particle.twinkle + particle.phase);
        if (hover > 0.02 && !leaving) {
          const near = Math.max(0, 1 - Math.hypot(pointer.x - point.x, pointer.y - point.y) / 108);
          distance += near * hover * 8;
          alpha += near * hover * 0.45;
        }
        if (alpha <= 0.02) continue;
        const x = point.x + point.nx * distance;
        const y = point.y + point.ny * distance;
        const radius = particle.size * (leaving ? 1 - 0.45 * leaveT : 0.45 + 0.55 * eased + hover * 0.15);

        ctx.globalAlpha = alpha * 0.08;
        ctx.beginPath();
        ctx.arc(x, y, radius * 2.1, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = alpha * 0.22;
        ctx.beginPath();
        ctx.arc(x, y, radius * 1.15, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.beginPath();
        ctx.arc(x, y, radius * 0.52, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      const finished = leaving ? leaveT >= 1 : false;
      if (!finished && !reduced) raf = requestAnimationFrame(draw);
    };

    if (reduced) draw(performance.now());
    else raf = requestAnimationFrame(draw);

    const onVisible = () => {
      if (!document.hidden) raf = requestAnimationFrame(draw);
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisible);
      host?.removeEventListener('pointerenter', onMove);
      host?.removeEventListener('pointermove', onMove);
      host?.removeEventListener('pointerleave', onLeave);
      ctx.clearRect(0, 0, size.w, size.h);
    };
  }, [aggregateMs, baseCount, bubbleH, bubbleW, budgetScale, colorFallback, colorToken, delayMs, dotRadius, edgeOffset, leaving, reduced, seed, size.h, size.w]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden={ariaHidden}
      style={{
        position: 'absolute',
        left: -edgeOffset,
        top: -edgeOffset,
        width: `calc(100% + ${edgeOffset * 2}px)`,
        height: `calc(100% + ${edgeOffset * 2}px)`,
        pointerEvents: 'none'
      }}
    />
  );
}
