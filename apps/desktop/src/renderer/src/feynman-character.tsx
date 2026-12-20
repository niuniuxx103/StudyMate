import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * 星墨学长：由墨墨 Q 版形象延伸的拟人漫画角色，整帧表情状态机。
 *
 * 正式资产在 assets/momo/feynman/expr-0.5x/（五张透明 WebP，820×1024）。
 * 用 import.meta.glob 在构建期扫帧，不写死文件名、也不引入占位图。
 */
export const FEYNMAN_EXPRESSIONS = ['calm', 'curious', 'think', 'confused', 'encourage'] as const;
const EXPRESSION_LABELS: Record<FeynmanExpression, string> = {
  calm: '微笑倾听',
  curious: '举指提问',
  think: '托腮思考',
  confused: '摊手疑惑',
  encourage: '握拳鼓励'
};
export type FeynmanExpression = (typeof FEYNMAN_EXPRESSIONS)[number];

const TRANSITION_MS = 100;
const CANVAS_W = 820;
const CANVAS_H = 1024;
const FRAME_DIR = 'assets/momo/feynman/expr-0.5x';

type UrlMap = Record<string, string>;

const PACK_0_5X = import.meta.glob('./assets/momo/feynman/expr-0.5x/*.webp', {
  eager: true,
  query: '?url',
  import: 'default'
}) as UrlMap;

function pickFrame(pack: UrlMap, name: FeynmanExpression): string | undefined {
  const suffix = `/expr_${name}.webp`;
  for (const [key, url] of Object.entries(pack)) {
    if (key.endsWith(suffix)) return url;
  }
  return undefined;
}

export type FeynmanFrameSet = {
  sources: Partial<Record<FeynmanExpression, string>>;
  scale: '0.5x' | 'none';
  ready: boolean;
};

/** 只用 0.5× 原生包；缺帧就保持空列，不渲染占位图。 */
export function resolveFeynmanFrames(): FeynmanFrameSet {
  const sources: Partial<Record<FeynmanExpression, string>> = {};
  for (const name of FEYNMAN_EXPRESSIONS) {
    const src = pickFrame(PACK_0_5X, name);
    if (src) sources[name] = src;
  }
  return { sources, scale: sources.calm ? '0.5x' : 'none', ready: Boolean(sources.calm) };
}

type StatsWindow = Window & {
  __feynmanBStats?: {
    ready: boolean;
    firstFrameMs: number | null;
    frames: number;
    scale: FeynmanFrameSet['scale'];
    transitionMs: number;
  };
};

function publishStats(stats: NonNullable<StatsWindow['__feynmanBStats']>) {
  if (typeof window === 'undefined') return;
  (window as StatsWindow).__feynmanBStats = stats;
}

/**
 * 人物列内容。呼吸作用在最外层，表情切换只改 opacity；
 * 帧图全部同画布、同 scale，不做单层缩放或头部旋转。
 */
export function FeynmanCharacter({ expression, label = '星墨学长' }: { expression: FeynmanExpression; label?: string }) {
  const frames = useMemo(resolveFeynmanFrames, []);
  const [mounted, setMounted] = useState<Set<FeynmanExpression>>(() =>
    frames.sources.calm ? new Set<FeynmanExpression>(['calm']) : new Set<FeynmanExpression>()
  );
  const mountedAtRef = useRef(typeof performance === 'undefined' ? 0 : performance.now());
  const firstFrameRef = useRef<number | null>(null);
  const preloadedRef = useRef<HTMLImageElement[]>([]);

  useEffect(() => {
    if (!frames.ready) {
      publishStats({ ready: false, firstFrameMs: null, frames: 0, scale: 'none', transitionMs: TRANSITION_MS });
      return;
    }

    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };

    // calm 已经在首帧里，其余四帧在空闲时逐张解码。
    const queue = FEYNMAN_EXPRESSIONS.filter((name) => name !== 'calm' && Boolean(frames.sources[name]));
    let cancelled = false;
    let handle = 0;

    function schedule() {
      if (cancelled || queue.length === 0) return;
      if (idleWindow.requestIdleCallback) {
        handle = idleWindow.requestIdleCallback(step, { timeout: 400 });
      } else {
        handle = window.setTimeout(step, 120);
      }
    }

    function step() {
      if (cancelled) return;
      const name = queue.shift();
      if (!name) return;
      const src = frames.sources[name];
      if (src) {
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
        void img.decode?.().catch(() => undefined);
        preloadedRef.current.push(img);
        setMounted((prev) => {
          if (prev.has(name)) return prev;
          const next = new Set(prev);
          next.add(name);
          return next;
        });
      }
      schedule();
    }

    schedule();

    return () => {
      cancelled = true;
      if (idleWindow.cancelIdleCallback) idleWindow.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [frames]);

  // 空闲预加载完成前就切到某帧时，先把这一帧挂上，避免等到 idle。
  useEffect(() => {
    setMounted((prev) => {
      if (!frames.sources[expression] || prev.has(expression)) return prev;
      const next = new Set(prev);
      next.add(expression);
      return next;
    });
  }, [expression, frames]);

  function handleFirstLoad() {
    if (firstFrameRef.current != null) return;
    firstFrameRef.current = Math.max(0, Math.round(performance.now() - mountedAtRef.current));
    publishStats({
      ready: true,
      firstFrameMs: firstFrameRef.current,
      frames: FEYNMAN_EXPRESSIONS.filter((name) => Boolean(frames.sources[name])).length,
      scale: frames.scale,
      transitionMs: TRANSITION_MS
    });
  }

  return (
    <div
      className="feyn-person-character"
      data-assets={frames.ready ? 'ready' : 'missing'}
      data-asset-dir={FRAME_DIR}
      data-scale={frames.scale}
      role="img"
      aria-label={label + '，' + EXPRESSION_LABELS[expression]}
    >
      <div className="feyn-person-breathe">
        {FEYNMAN_EXPRESSIONS.map((name) => {
          const src = frames.sources[name];
          if (!src || !mounted.has(name)) return null;
          return (
            <img
              key={name}
              className={`feyn-expr${name === expression ? ' is-active' : ''}`}
              src={src}
              alt=""
              aria-hidden
              draggable={false}
              decoding="async"
              onLoad={name === 'calm' ? handleFirstLoad : undefined}
            />
          );
        })}
      </div>
    </div>
  );
}

export const FEYNMAN_CANVAS = { w: CANVAS_W, h: CANVAS_H } as const;
