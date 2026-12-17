import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

export type FxKind = 'success' | 'rainbow' | 'ink';

export type FxHandle = { fire: (x: number, y: number, kind: FxKind) => void };

type Material = 'paper' | 'foil';

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  rot: number;
  spin: number;
  material: Material;
};

const MAX_PARTICLES = 12;
const PAPER_COLOR = '#d8c4a0';
const FOIL_COLOR = '#d9b25f';

/**
 * 唯一的一块粒子画布：只做纸屑与金箔两种实体，最多 12 颗。
 * 每帧固定两个批次（纸 / 箔），各一次 fill；粒子清空即停，空闲 rAF 为 0。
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

  const drawGroup = (
    ctx: CanvasRenderingContext2D,
    group: Particle[],
    color: string,
    kind: Material
  ) => {
    if (!group.length) return;
    const alpha = group.reduce((sum, p) => sum + Math.max(0, p.life / p.max), 0) / group.length;
    if (alpha <= 0.01) return;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const p of group) {
      const cos = Math.cos(p.rot);
      const sin = Math.sin(p.rot);
      const half = p.size * 0.5;
      if (kind === 'paper') {
        // 纸条：一端略宽，带一点折痕造成的缺口
        const points: [number, number][] = [
          [-half, -half * 0.34],
          [half * 0.92, -half * 0.44],
          [half, half * 0.36],
          [-half * 0.82, half * 0.44],
          [-half * 0.9, half * 0.02]
        ];
        points.forEach(([px, py], index) => {
          const x = p.x + px * cos - py * sin;
          const y = p.y + px * sin + py * cos;
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      } else {
        // 金箔：细长的不规则碎片
        const points: [number, number][] = [
          [-half, 0],
          [-half * 0.2, -half * 0.5],
          [half * 0.9, -half * 0.18],
          [half * 0.5, half * 0.34],
          [-half * 0.3, half * 0.46]
        ];
        points.forEach(([px, py], index) => {
          const x = p.x + px * cos - py * sin;
          const y = p.y + px * sin + py * cos;
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      }
      ctx.closePath();
    }
    ctx.fill();
  };

  const draw = (ctx: CanvasRenderingContext2D) => {
    const { w, h, dpr } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawGroup(
      ctx,
      parts.current.filter((p) => p.material === 'paper'),
      PAPER_COLOR,
      'paper'
    );
    drawGroup(
      ctx,
      parts.current.filter((p) => p.material === 'foil'),
      FOIL_COLOR,
      'foil'
    );
    ctx.globalAlpha = 1;
  };

  const step = (now: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!ctx) {
      running.current = false;
      return;
    }
    const dt = last.current ? Math.min(34, now - last.current) : 16.7;
    const seconds = dt / 1000;
    last.current = now;
    const alive: Particle[] = [];
    for (const p of parts.current) {
      p.life -= dt;
      if (p.life <= 0) continue;
      const drag = Math.pow(p.material === 'paper' ? 0.16 : 0.42, seconds);
      const gravity = p.material === 'paper' ? 760 : 1320;
      p.vx *= drag;
      p.vy = p.vy * drag + gravity * seconds;
      p.x += p.vx * seconds;
      p.y += p.vy * seconds;
      p.rot += p.spin * seconds;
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

  useImperativeHandle(
    ref,
    () => ({
      fire(x, y, kind) {
        if (reduced || kind === 'ink') return;
        const total = 12;
        const paperCount = 7;
        const born: Particle[] = [];
        for (let index = 0; index < total; index += 1) {
          const material: Material = index < paperCount ? 'paper' : 'foil';
          const angle = Math.random() * Math.PI * 2;
          const speed = (material === 'paper' ? 170 : 260) + Math.random() * (material === 'paper' ? 230 : 260);
          const life = 540 + Math.random() * 60;
          born.push({
            x: x + (Math.random() - 0.5) * 110,
            y: y + (Math.random() - 0.5) * 56,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 90,
            life,
            max: life,
            size: material === 'paper' ? 14 + Math.random() * 8 : 7 + Math.random() * 6,
            rot: Math.random() * Math.PI * 2,
            spin: (Math.random() - 0.5) * (material === 'paper' ? 9 : 16),
            material
          });
        }
        parts.current = [...parts.current, ...born].slice(-MAX_PARTICLES);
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
