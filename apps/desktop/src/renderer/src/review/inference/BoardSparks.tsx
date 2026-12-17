import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { CardRect } from './types';

/**
 * 台面级粒子：整块台面只有一个 canvas，只在交互后 600ms 内绘制。
 * 空闲时零 rAF——这是与旧版「每张卡一个画布 + 无限循环」的核心差别。
 */

type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  ttl: number;
  color: string;
};

type Burst = { sparks: Spark[]; born: number; ttl: number };

export type SparksHandle = { fire: (rect: CardRect, kind: 'hover' | 'success' | 'reject') => void };

const COLOR = { hover: '#E8B45A', success: '#E8B45A', reject: '#C4664F' } as const;
const COUNT = { hover: 10, success: 18, reject: 6 } as const;
const TTL = { hover: 520, success: 600, reject: 420 } as const;

function makeBurst(rect: CardRect, kind: 'hover' | 'success' | 'reject'): Burst {
  const count = COUNT[kind];
  const sparks: Spark[] = [];
  for (let index = 0; index < count; index += 1) {
    // 沿卡片四周取点，向外散开：只擦边缘，不进文字区
    const side = index % 4;
    const t = (index + 0.5) / count;
    const x = side === 0 || side === 2 ? rect.x + rect.w * t : side === 1 ? rect.x + rect.w : rect.x;
    const y = side === 1 || side === 3 ? rect.y + rect.h * t : side === 0 ? rect.y : rect.y + rect.h;
    const angle = (side / 4) * Math.PI * 2 + (t - 0.5) * 0.9;
    const speed = kind === 'success' ? 26 + (index % 5) * 9 : 14 + (index % 4) * 6;
    sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (kind === 'success' ? 12 : 0),
      size: kind === 'success' ? 1.8 + (index % 3) * 0.7 : 1.2 + (index % 2) * 0.5,
      life: 0,
      ttl: TTL[kind] * (0.7 + (index % 4) * 0.1),
      color: COLOR[kind]
    });
  }
  return { sparks, born: performance.now(), ttl: TTL[kind] };
}

export const BoardSparks = forwardRef<SparksHandle, { width: number; height: number; reduced: boolean }>(
  function BoardSparks({ width, height, reduced }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const bursts = useRef<Burst[]>([]);
    const raf = useRef(0);
    const running = useRef(false);

    const stop = () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
      running.current = false;
    };

    const draw = (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      bursts.current = bursts.current.filter((burst) => now - burst.born < burst.ttl);
      for (const burst of bursts.current) {
        const age = now - burst.born;
        for (const spark of burst.sparks) {
          const t = Math.min(1, age / spark.ttl);
          if (t >= 1) continue;
          const x = spark.x + spark.vx * (age / 1000) * 60;
          const y = spark.y + spark.vy * (age / 1000) * 60;
          const alpha = (1 - t) * 0.7;
          ctx.globalAlpha = alpha * 0.25;
          ctx.fillStyle = spark.color;
          ctx.beginPath();
          ctx.arc(x, y, spark.size * 1.9, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(x, y, spark.size * 0.55, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      if (bursts.current.length) {
        raf.current = requestAnimationFrame(draw);
      } else {
        stop();
        ctx.clearRect(0, 0, width, height);
      }
    };

    const start = () => {
      if (running.current || reduced) return;
      running.current = true;
      raf.current = requestAnimationFrame(draw);
    };

    useImperativeHandle(ref, () => ({
      fire(rect, kind) {
        if (reduced) return;
        bursts.current.push(makeBurst(rect, kind));
        start();
      }
    }));

    useEffect(() => {
      const onVisible = () => {
        if (document.hidden) {
          stop();
          const canvas = canvasRef.current;
          const ctx = canvas?.getContext('2d');
          if (canvas && ctx) ctx.clearRect(0, 0, width, height);
          bursts.current = [];
        }
      };
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        document.removeEventListener('visibilitychange', onVisible);
        stop();
        bursts.current = [];
      };
    }, [height, width]);

    return (
      <canvas
        ref={canvasRef}
        className="infer-sparks"
        aria-hidden
        style={{ position: 'absolute', inset: 0, width, height, pointerEvents: 'none' }}
      />
    );
  }
);
