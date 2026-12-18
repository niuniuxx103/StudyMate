import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * B · 夜航墨星：整帧表情状态机。
 *
 * 资产由形象组发布到共享盘 B-layers-final（expr/ 与 expr-0.5x/），
 * 接入时放到 apps/desktop/resources/brand/night-ink-star/ 下即可；
 * 这里用 import.meta.glob 在构建期扫帧，不写死文件名、也不引入占位图。
 * 0.5×（820×1024）是默认包；只有 devicePixelRatio ≥ 2 才优先用 1×。
 */
export const FEYNMAN_EXPRESSIONS = ['calm', 'curious', 'think', 'confused', 'encourage'] as const;
export type FeynmanExpression = (typeof FEYNMAN_EXPRESSIONS)[number];

const TRANSITION_MS = 100;
const CANVAS_W = 1640;
const CANVAS_H = 2048;

/**
 * 资产目录只有一个入口：替换正式包时整包覆盖这个目录，并把 temp 改 false 即可。
 * 下面两个 import.meta.glob 的字面量必须与 dir 一致（Vite 要求静态路径）。
 */
export const FEYNMAN_ASSET = {
  dir: 'resources/brand/night-ink-star',
  temp: true,
  label: '临时资产，不发布'
} as const;

type UrlMap = Record<string, string>;

const PACK_0_5X = import.meta.glob('../../../resources/brand/night-ink-star/expr-0.5x/*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as UrlMap;

const PACK_1X = import.meta.glob('../../../resources/brand/night-ink-star/expr/*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as UrlMap;

function pickFrame(pack: UrlMap, name: FeynmanExpression): string | undefined {
  const suffix = `/expr_${name}.png`;
  for (const [key, url] of Object.entries(pack)) {
    if (key.endsWith(suffix)) return url;
  }
  return undefined;
}

export type FeynmanFrameSet = {
  sources: Partial<Record<FeynmanExpression, string>>;
  scale: '0.5x' | '1x' | 'none';
  ready: boolean;
};

/** 按 dpr 选包；1× 缺失时回落到 0.5×，两边都没有就保持空列，不渲染占位图。 */
export function resolveFeynmanFrames(): FeynmanFrameSet {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const preferHigh = dpr >= 2;
  const sources: Partial<Record<FeynmanExpression, string>> = {};
  let scale: FeynmanFrameSet['scale'] = 'none';

  for (const name of FEYNMAN_EXPRESSIONS) {
    const high = preferHigh ? pickFrame(PACK_1X, name) : undefined;
    const low = pickFrame(PACK_0_5X, name);
    const chosen = high || low || pickFrame(PACK_1X, name);
    if (!chosen) continue;
    sources[name] = chosen;
    if (high) scale = '1x';
    else if (scale === 'none') scale = '0.5x';
  }

  return { sources, scale, ready: Boolean(sources.calm) };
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
export function FeynmanCharacter({ expression, label = '夜航墨星' }: { expression: FeynmanExpression; label?: string }) {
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

    const preload = () => {
      for (const name of FEYNMAN_EXPRESSIONS) {
        const src = frames.sources[name];
        if (!src) continue;
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
        void img.decode?.().catch(() => undefined);
        preloadedRef.current.push(img);
      }
      setMounted(new Set(FEYNMAN_EXPRESSIONS.filter((name) => Boolean(frames.sources[name]))));
    };

    let handle = 0;
    if (idleWindow.requestIdleCallback) {
      handle = idleWindow.requestIdleCallback(preload, { timeout: 1200 });
    } else {
      handle = window.setTimeout(preload, 180);
    }

    return () => {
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
      data-asset-dir={FEYNMAN_ASSET.dir}
      data-scale={frames.scale}
      role="img"
      aria-label={label}
    >
      {FEYNMAN_ASSET.temp ? (
        <span className="feyn-asset-flag" aria-hidden>
          {FEYNMAN_ASSET.label}
        </span>
      ) : null}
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
