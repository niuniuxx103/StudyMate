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
  /** 0 = 远、1 = 近；只影响大小、速度与拖尾长度，不增加批次。 */
  depth: number;
  /** 出生延迟：错峰出现，不会一堆同时亮。 */
  delay: number;
  /** 拖尾残影数：近处更长。 */
  trail: number;
  material: Material;
};

const MAX_PARTICLES = 20;
const PAPER_COLOR = '#d8c4a0';
const FOIL_COLOR = '#d9b25f';

/**
 * 唯一的一块粒子画布：只做纸屑与金箔两种实体，最多 26 颗。
 * 每帧固定两个批次（纸 / 箔），靠 spawn 延迟、寿命差、尺寸与拖尾残影做出
 * 错峰、景深和运动模糊；粒子清空即停，空闲 rAF 为 0。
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
    // 近处最后画，盖住远处的碎片，叠出前后关系。
    group.sort((a, b) => a.depth - b.depth);
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const p of group) {
      if (p.delay > 0) continue;
      const age = p.max - p.life;
      // 出生 90ms 内由小长到正常，消失前 140ms 缩到 0，等价于逐颗淡入淡出。
      const grow = Math.min(1, age / 90);
      const vanish = Math.min(1, p.life / 140);
      const scale = Math.max(0, grow * vanish);
      if (scale <= 0.02) continue;
      const copies = 1 + p.trail;
      for (let copy = copies - 1; copy >= 0; copy -= 1) {
        // 沿速度反方向铺残影，越靠后越小，形成锥形拖尾。
        const back = copy * 0.026 * (0.55 + p.depth);
        const x = p.x - p.vx * back;
        const y = p.y - p.vy * back;
        const s = p.size * scale * (1 - copy * 0.17);
        const cos = Math.cos(p.rot);
        const sin = Math.sin(p.rot);
        const half = s * 0.5;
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
            const vx = x + px * cos - py * sin;
            const vy = y + px * sin + py * cos;
            if (index === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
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
            const vx = x + px * cos - py * sin;
            const vy = y + px * sin + py * cos;
            if (index === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          });
        }
        ctx.closePath();
      }
    }
    ctx.fill();
  };

  const draw = (ctx: CanvasRenderingContext2D) => {
    const { w, h, dpr } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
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
    ctx.globalCompositeOperation = 'source-over';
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
      if (p.delay > 0) {
        p.delay -= dt;
        alive.push(p);
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) continue;
      const drag = Math.pow(p.material === 'paper' ? 0.16 : 0.42, seconds);
      // 远处重力略小、速度略慢，配合尺寸差形成景深。
      const gravity = (p.material === 'paper' ? 760 : 1320) * (0.82 + p.depth * 0.3);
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
        const rainbow = kind === 'rainbow';
        const total = rainbow ? 20 : 16;
        const paperCount = rainbow ? 10 : 9;
        const born: Particle[] = [];
        for (let index = 0; index < total; index += 1) {
          const material: Material = index < paperCount ? 'paper' : 'foil';
          const depth = Math.random();
          const angle = Math.random() * Math.PI * 2;
          const speed =
            (material === 'paper' ? 150 : 230) * (0.5 + depth * 0.85) +
            Math.random() * (material === 'paper' ? 190 : 210);
          const life = (material === 'paper' ? 400 : 340) + Math.random() * 250;
          born.push({
            x: x + (Math.random() - 0.5) * (90 + depth * 56),
            y: y + (Math.random() - 0.5) * (46 + depth * 30),
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - (70 + depth * 120),
            life,
            max: life,
            size: (material === 'paper' ? 9 : 5) + (7 + depth * 9) * Math.random(),
            rot: Math.random() * Math.PI * 2,
            spin: (Math.random() - 0.5) * (material === 'paper' ? 8 : 15) * (0.6 + depth * 0.8),
            depth,
            // 70–210ms 的出生窗口错峰，避免「同时出现」。
            delay: 70 + index * 6 + Math.random() * 80,
            trail: Math.round(depth * 2),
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
