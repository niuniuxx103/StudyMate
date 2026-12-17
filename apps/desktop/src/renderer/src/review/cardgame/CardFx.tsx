import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

export type FxKind = 'success' | 'rainbow' | 'ink';

export type FxHandle = { fire: (x: number, y: number, kind: FxKind) => void };

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  shape: 'dot' | 'shard' | 'ring';
  rot: number;
  spin: number;
};

const RAINBOW = ['#ffd479', '#ff9e6b', '#f47fb0', '#a78bfa', '#6fd7e6', '#9be7a8', '#fff4cf'];
const MAX_PARTICLES = 220;

/**
 * 卡牌工坊唯一的粒子画布：事件驱动，粒子清空即停，空闲时 rAF 计数为 0。
 */
export const CardFx = forwardRef<FxHandle, { reduced?: boolean; className?: string }>(function CardFx(
  { reduced, className },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const parts = useRef<Particle[]>([]);
  const raf = useRef(0);
  const running = useRef(false);
  const last = useRef(0);
  const size = useRef({ w: 0, h: 0, dpr: 1 });

  const draw = (ctx: CanvasRenderingContext2D) => {
    const { w, h, dpr } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const p of parts.current) {
      const alpha = Math.max(0, Math.min(1, p.life / p.max));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = alpha;
      if (p.shape === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = Math.max(1, p.size * 0.18);
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (1.6 - alpha), 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.shape === 'shard') {
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size * 0.5, -p.size * 0.16, p.size, p.size * 0.32);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  };

  const step = (now: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!ctx) {
      running.current = false;
      return;
    }
    const delta = last.current ? Math.min(3, (now - last.current) / 16.667) : 1;
    last.current = now;
    const alive: Particle[] = [];
    for (const p of parts.current) {
      p.life -= delta;
      if (p.life <= 0) continue;
      const drag = p.shape === 'ring' ? 1 : 0.985;
      p.vx *= drag;
      p.vy = p.vy * drag + (p.shape === 'shard' ? 0.11 : 0.04);
      p.x += p.vx * delta;
      p.y += p.vy * delta;
      p.rot += p.spin * delta;
      alive.push(p);
    }
    parts.current = alive;
    draw(ctx);
    if (alive.length) {
      raf.current = requestAnimationFrame(step);
    } else {
      running.current = false;
      last.current = 0;
      ctx.clearRect(0, 0, size.current.w, size.current.h);
    }
  };

  const start = () => {
    if (running.current) return;
    running.current = true;
    last.current = 0;
    raf.current = requestAnimationFrame(step);
  };

  const push = (particle: Particle) => {
    if (parts.current.length >= MAX_PARTICLES) parts.current.shift();
    parts.current.push(particle);
  };

  useImperativeHandle(
    ref,
    () => ({
      fire(x: number, y: number, kind: FxKind) {
        if (reduced) return;
        if (kind === 'ink') {
          for (let index = 0; index < 26; index += 1) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 0.6 + Math.random() * 2.6;
            push({
              x: x + (Math.random() - 0.5) * 30,
              y: y + (Math.random() - 0.5) * 22,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed - 0.6,
              life: 26 + Math.random() * 22,
              max: 48,
              size: 3 + Math.random() * 9,
              color: index % 3 === 0 ? 'rgba(20,24,26,.72)' : 'rgba(12,16,18,.5)',
              shape: 'dot',
              rot: 0,
              spin: 0
            });
          }
        } else if (kind === 'rainbow') {
          for (let index = 0; index < 96; index += 1) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 2.4 + Math.random() * 7;
            push({
              x,
              y,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed - 1.6,
              life: 52 + Math.random() * 40,
              max: 92,
              size: 7 + Math.random() * 12,
              color: RAINBOW[index % RAINBOW.length],
              shape: index % 3 === 0 ? 'shard' : 'dot',
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 0.3
            });
          }
          for (let index = 0; index < 3; index += 1) {
            push({
              x,
              y,
              vx: 0,
              vy: 0,
              life: 34 + index * 8,
              max: 34 + index * 8,
              size: 26 + index * 18,
              color: index === 0 ? 'rgba(255,236,178,.95)' : 'rgba(255,255,255,.5)',
              shape: 'ring',
              rot: 0,
              spin: 0
            });
          }
        } else {
          for (let index = 0; index < 40; index += 1) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 1 + Math.random() * 4.2;
            push({
              x,
              y,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed - 1.2,
              life: 30 + Math.random() * 28,
              max: 58,
              size: 3 + Math.random() * 6,
              color: index % 4 === 0 ? '#fff4cf' : index % 3 === 0 ? '#ffd479' : 'rgba(255,214,140,.82)',
              shape: index % 5 === 0 ? 'ring' : 'dot',
              rot: 0,
              spin: 0
            });
          }
        }
        start();
      }
    }),
    [reduced]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.current = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf.current);
      running.current = false;
      parts.current = [];
    };
  }, []);

  return <canvas ref={canvasRef} className={`cg-fx ${className || ''}`} aria-hidden />;
});
