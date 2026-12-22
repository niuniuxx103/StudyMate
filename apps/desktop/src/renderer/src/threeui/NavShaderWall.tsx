import { useEffect, useMemo, useRef, type CSSProperties } from 'react';

import { NAV_LIQUID_METAL_SOURCE } from './NavLiquidMetalButton';
import { NAV_TACTILE_SOURCE } from './NavShaderButton';
import { navIconMask } from './nav-icons';

export type NavWallItem = { to: string; label: string };
export type NavWallMode = 'liquid' | 'tactile' | 'star';

type Props = {
  mode: NavWallMode;
  items: NavWallItem[];
  activePath: string;
  paused?: boolean;
  surface?: string;
  onActivate: (to: string) => void;
};

type Master = {
  doc: Document;
  win: Window & typeof globalThis & { __hover?: (v: boolean) => void; __press?: (v: boolean) => void };
  btn: HTMLElement;
  canvas: HTMLCanvasElement;
};

const DPR_CAP = 2;

function canvasSize(canvas: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

function paint(canvas: HTMLCanvasElement | undefined, source: HTMLCanvasElement | null) {
  if (!canvas || !source || source.width < 1 || source.height < 1) return;
  canvasSize(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
}

/**
 * 导航按钮共享渲染墙。
 *
 * 每个主题只保留一个隐藏的同源 iframe 跑 shader（唯一 WebGL 上下文），它的画布每帧
 * 复制到 6 个按钮各自的小 2D canvas 上；按钮文字、图标和点击命中仍由宿主 DOM 负责。
 * 悬停/按压只把主 iframe 的交互状态切换给当前按钮，并把结果只拷贝给当前按钮；
 * 其余按钮继续画最近一帧空闲缓存，鼠标移出后让涟漪在目标按钮上自然淡出再恢复同步。
 * 基础白 Star Portal 本来就是纯 CSS，直接由宿主 DOM 渲染，不创建 iframe。
 */
export function NavShaderWall({ mode, items, activePath, paused = false, surface = '#131413', onActivate }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const canvasesRef = useRef(new Map<string, HTMLCanvasElement>());
  const firstHostRef = useRef<HTMLButtonElement | null>(null);
  const masterRef = useRef<Master | null>(null);
  const pausedRef = useRef(paused);
  const surfaceRef = useRef(surface);
  const feedRef = useRef<{
    hover: { to: string; x: number; y: number } | null;
    linger: { to: string; until: number } | null;
    pressedEl: HTMLButtonElement | null;
  }>({ hover: null, linger: null, pressedEl: null });
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  pausedRef.current = paused;
  surfaceRef.current = surface;

  const source = useMemo(() => {
    if (mode === 'liquid') return NAV_LIQUID_METAL_SOURCE;
    if (mode === 'tactile') return NAV_TACTILE_SOURCE;
    return '';
  }, [mode]);

  /** 主 iframe 配置同步（主题表面色 / 暂停） */
  useEffect(() => {
    if (mode === 'star') return;
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    if (mode === 'liquid') {
      win.postMessage({ navLiquidMetal: { paused: Boolean(paused), surface, active: false } }, '*');
    } else {
      win.postMessage({ navShader: { paused: Boolean(paused), active: false } }, '*');
    }
  }, [mode, paused, surface, source]);

  /** 初始化唯一 master iframe、ResizeObserver 与复制循环 */
  useEffect(() => {
    if (mode === 'star') return;
    let cancelled = false;
    let raf = 0;
    let poll = 0;
    let observer: ResizeObserver | null = null;
    let idleCache: HTMLCanvasElement | null = null;
    let idleCtx: CanvasRenderingContext2D | null = null;
    const frame = frameRef.current;
    if (!frame) return;

    const syncWidth = () => {
      const host = firstHostRef.current;
      if (!host) return;
      const w = Math.max(60, Math.round(host.getBoundingClientRect().width));
      if (frame.style.width !== `${w}px`) {
        frame.style.width = `${w}px`;
        try {
          frame.contentWindow?.dispatchEvent(new Event('resize'));
        } catch {
          /* iframe 尚未就绪时由加载后轮询触发 */
        }
      }
    };

    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (pausedRef.current || document.hidden) return;
      const master = masterRef.current;
      if (!master) return;
      const src = master.canvas;
      if (src.width < 1 || src.height < 1) return;
      const feed = feedRef.current;
      const now = performance.now();
      const canvases = canvasesRef.current;

      if (feed.hover) {
        paint(canvases.get(feed.hover.to), src);
        for (const [to, canvas] of canvases) {
          if (to !== feed.hover.to) paint(canvas, idleCache);
        }
        return;
      }
      if (feed.linger && now < feed.linger.until) {
        paint(canvases.get(feed.linger.to), src);
        for (const [to, canvas] of canvases) {
          if (to !== feed.linger.to) paint(canvas, idleCache);
        }
        return;
      }
      if (feed.linger) feed.linger = null;
      if (!idleCache) idleCache = document.createElement('canvas');
      if (idleCache.width !== src.width || idleCache.height !== src.height) {
        idleCache.width = src.width;
        idleCache.height = src.height;
        idleCtx = idleCache.getContext('2d');
      }
      if (!idleCtx) idleCtx = idleCache.getContext('2d');
      if (idleCtx) {
        idleCtx.clearRect(0, 0, idleCache.width, idleCache.height);
        idleCtx.drawImage(src, 0, 0);
      }
      for (const canvas of canvases.values()) paint(canvas, src);
    };

    const attach = () => {
      if (cancelled) return;
      const doc = frame.contentDocument;
      const win = frame.contentWindow as Master['win'] | null;
      if (!doc || !win) {
        poll = window.setTimeout(attach, 50);
        return;
      }
      const canvas = doc.getElementById(mode === 'liquid' ? 'fx' : 'gl') as HTMLCanvasElement | null;
      const btn = doc.getElementById('btn');
      const ready = mode === 'liquid' ? Boolean(canvas && btn && typeof win.__hover === 'function') : Boolean(canvas && btn);
      if (!ready || !canvas || !btn) {
        poll = window.setTimeout(attach, 50);
        return;
      }
      masterRef.current = { doc, win, btn, canvas };
      if (mode === 'liquid') {
        win.postMessage({ navLiquidMetal: { paused: pausedRef.current, surface: surfaceRef.current, active: false } }, '*');
      } else {
        win.postMessage({ navShader: { paused: pausedRef.current, active: false } }, '*');
      }
      syncWidth();
      if (firstHostRef.current) {
        observer = new ResizeObserver(syncWidth);
        observer.observe(firstHostRef.current);
      }
      // 初次尺寸同步后等源 shader 重算画布尺寸
      requestAnimationFrame(syncWidth);
      setTimeout(syncWidth, 120);
      tick();
    };

    frame.addEventListener('load', attach);
    // srcDoc iframe 可能已经在 effect 执行前加载完成，立刻尝试一次
    attach();

    return () => {
      cancelled = true;
      frame.removeEventListener('load', attach);
      cancelAnimationFrame(raf);
      clearTimeout(poll);
      observer?.disconnect();
      masterRef.current = null;
      feedRef.current.hover = null;
      feedRef.current.linger = null;
    };
  }, [mode, source]);

  /** 真实指针抬起时释放主按钮的按压态（跨按钮边界也能收到） */
  useEffect(() => {
    if (mode === 'star') return;
    const release = () => {
      const feed = feedRef.current;
      if (feed.pressedEl) {
        feed.pressedEl.dataset.press = '0';
        feed.pressedEl = null;
      }
      const master = masterRef.current;
      if (!master) return;
      try {
        master.win.dispatchEvent(new master.win.PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
      } catch {
        /* 窗口销毁时忽略 */
      }
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
  }, [mode]);

  const masterEnter = (x: number, y: number) => {
    const master = masterRef.current;
    if (!master) return;
    const { win, btn } = master;
    try {
      btn.dispatchEvent(new win.PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse', clientX: x, clientY: y }));
      if (mode === 'tactile') {
        btn.dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
      } else {
        win.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
      }
    } catch {
      /* 忽略跨文档合成事件失败 */
    }
  };

  const masterMove = (x: number, y: number) => {
    const master = masterRef.current;
    if (!master) return;
    try {
      if (mode === 'tactile') {
        master.btn.dispatchEvent(new master.win.MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
      } else {
        master.win.dispatchEvent(new master.win.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));
      }
    } catch {
      /* 忽略 */
    }
  };

  const masterLeave = () => {
    const master = masterRef.current;
    if (!master) return;
    try {
      master.btn.dispatchEvent(new master.win.PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' }));
      if (mode === 'tactile') {
        master.btn.dispatchEvent(new master.win.MouseEvent('mouseleave', { bubbles: false }));
      }
    } catch {
      /* 忽略 */
    }
  };

  const masterDown = (x: number, y: number) => {
    const master = masterRef.current;
    if (!master) return;
    try {
      master.btn.dispatchEvent(
        new master.win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y, button: 0 })
      );
      if (mode === 'tactile') {
        master.btn.dispatchEvent(new master.win.MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0 }));
      }
    } catch {
      /* 忽略 */
    }
  };

  if (mode === 'star') {
    return (
      <>
        {items.map((item, index) => {
          const active = activePath === item.to || activePath.startsWith(`${item.to}/`);
          const iconMask = navIconMask(index);
          return (
            <div key={item.to} className={`nav-item nav-metal-item${active ? ' nav-active' : ''}`} aria-current={active ? 'page' : undefined}>
              <button
                type="button"
                className="nav-wall-face nav-wall-face--star"
                onClick={() => onActivateRef.current(item.to)}
              >
                {iconMask ? (
                  <span
                    className="nav-liquid-icon"
                    aria-hidden="true"
                    style={{ '--nav-icon-mask': iconMask } as CSSProperties}
                  />
                ) : null}
                <span className="nav-wall-label">{item.label}</span>
              </button>
            </div>
          );
        })}
      </>
    );
  }

  const sourceUrl = source;

  return (
    <>
      {items.map((item, index) => {
        const active = activePath === item.to || activePath.startsWith(`${item.to}/`);
        const iconMask = navIconMask(index);
        const setFirst = (node: HTMLButtonElement | null) => {
          if (index === 0) firstHostRef.current = node;
        };
        return (
          <div
            key={item.to}
            className={`nav-item nav-metal-item${active ? ' nav-active' : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            <button
              ref={setFirst}
              type="button"
              className={`nav-wall-face nav-wall-face--${mode}`}
              style={mode === 'liquid' ? ({ '--nav-surface': surface } as CSSProperties) : undefined}
              data-hot="0"
              data-press="0"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                if (!feedRef.current.hover && event.detail > 0) {
                  // 触屏 / 指针没有悬停过程：直接在按钮中心触发一次点击反馈
                  const cx = Number.isFinite(x) ? x : rect.width / 2;
                  const cy = Number.isFinite(y) && event.clientY ? y : rect.height / 2;
                  masterEnter(cx, cy);
                  masterDown(cx, cy);
                  window.setTimeout(() => {
                    const master = masterRef.current;
                    if (!master) return;
                    try {
                      master.win.dispatchEvent(new master.win.PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
                      if (mode === 'tactile') master.btn.click();
                    } catch {
                      /* 忽略 */
                    }
                    masterLeave();
                    feedRef.current.linger = { to: item.to, until: performance.now() + 900 };
                  }, 70);
                }
                onActivateRef.current(item.to);
              }}
              onPointerEnter={(event) => {
                if (event.pointerType !== 'mouse') return;
                const rect = event.currentTarget.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                feedRef.current.hover = { to: item.to, x, y };
                feedRef.current.linger = null;
                event.currentTarget.dataset.hot = '1';
                masterEnter(x, y);
              }}
              onPointerMove={(event) => {
                if (event.pointerType !== 'mouse') return;
                const hover = feedRef.current.hover;
                if (!hover || hover.to !== item.to) return;
                const rect = event.currentTarget.getBoundingClientRect();
                hover.x = event.clientX - rect.left;
                hover.y = event.clientY - rect.top;
                masterMove(hover.x, hover.y);
              }}
              onPointerLeave={() => {
                if (feedRef.current.hover?.to !== item.to) return;
                feedRef.current.hover = null;
                feedRef.current.linger = { to: item.to, until: performance.now() + (mode === 'tactile' ? 1100 : 850) };
                masterLeave();
              }}
              onPointerDown={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                event.currentTarget.dataset.press = '1';
                feedRef.current.pressedEl = event.currentTarget;
                masterDown(x, y);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                const rect = event.currentTarget.getBoundingClientRect();
                const cx = rect.width / 2;
                const cy = rect.height / 2;
                event.currentTarget.dataset.press = '1';
                feedRef.current.hover = { to: item.to, x: cx, y: cy };
                feedRef.current.linger = null;
                masterEnter(cx, cy);
                masterDown(cx, cy);
              }}
              onKeyUp={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.currentTarget.dataset.press = '0';
                feedRef.current.hover = null;
                feedRef.current.linger = { to: item.to, until: performance.now() + 900 };
                masterLeave();
              }}
            >
              {iconMask ? (
                <span
                  className="nav-liquid-icon"
                  aria-hidden="true"
                  style={{ '--nav-icon-mask': iconMask } as CSSProperties}
                />
              ) : null}
              <canvas
                ref={(node) => {
                  if (node) {
                    canvasesRef.current.set(item.to, node);
                    canvasSize(node);
                  } else {
                    canvasesRef.current.delete(item.to);
                  }
                }}
                className="nav-wall-canvas"
                aria-hidden="true"
              />
              <span className="nav-wall-label">{item.label}</span>
            </button>
          </div>
        );
      })}
      {/* 唯一 WebGL 主 iframe：离屏运行，只负责把最新 shader 帧交给上面的按钮画布 */}
      <iframe
        ref={frameRef}
        className="nav-wall-master"
        title="导航按钮共享渲染器"
        aria-hidden="true"
        tabIndex={-1}
        srcDoc={sourceUrl}
      />
    </>
  );
}