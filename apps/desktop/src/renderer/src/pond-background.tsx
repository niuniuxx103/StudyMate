import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { DEFAULT_POND_THEME, type FishSpec, type PondTheme } from './pond-theme';
import { createPondWater, type PondWater } from './pond-water';
import { useWorkbenchActive } from './use-workbench-active';
import './styles/pond.css';

export type PondMode = 'full' | 'lite' | 'off';

type Props = {
  mode: PondMode;
  hasMessages: boolean;
  /** 当前背景主题；不传时使用默认荷塘，保证旧调用行为不变 */
  theme?: PondTheme;
};

const SPRITE_FRAMES = 16;

const IDLE_MS = 60_000;
const MAX_RIPPLES = 8;
/** 水面俯视透视：涟漪压扁比例 */
const RIPPLE_SQUASH = 0.62;
/** 水面交互要排除的区域 */
const INTERACTIVE_SELECTOR = 'button,a,input,textarea,select,.composer-wrap,.chat-top,.chat-side,.msg';
/** 长按高清要排除的区域：输入、按钮、消息、会话栏与顶部条都不触发 */
const LONGPRESS_EXCLUDE =
  'button,a,input,textarea,select,.composer-wrap,.chat-top,.chat-side,.chat-resizer,.msg,.chat-switch-notice,.ctx-capsule,.side-handle,.side-hotzone';
/** 按下到判定长按的等待时间 */
const LONGPRESS_DELAY = 180;
/** 圆形揭示扫到最远角的时间 */
const REVEAL_GROW_MS = 1200;
/** 中途松手回缩的时间 */
const REVEAL_SHRINK_MS = 260;

type RippleOptions = {
  size: number;
  life: number;
  rings?: number;
  alpha?: number;
  soft?: boolean;
  dedupe?: boolean;
};

type Point = { x: number; y: number };

type FishPath = {
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  /** 21 个采样点的累计弧长，用于按速度推进 */
  samples: number[];
  length: number;
};

type FishRuntime = {
  el: HTMLDivElement;
  rotator: HTMLDivElement;
  frames: HTMLDivElement;
  spec: FishSpec;
  x: number;
  y: number;
  /** 屏幕坐标弧度：0=右，PI/2=下 */
  heading: number;
  speed: number;
  targetSpeed: number;
  accel: number;
  travel: number;
  path: FishPath | null;
  mode: 'cruise' | 'hover' | 'startle';
  modeEnd: number;
  hoverOrigin: Point;
  hoverHeading: number;
  hoverPhase: number;
  hoverAmp: number;
  cooldownUntil: number;
  nextSplash: number;
  tailDuration: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalizeAngle(value: number) {
  let angle = value;
  while (angle > 180) angle -= 360;
  while (angle <= -180) angle += 360;
  return angle;
}

type WaterMask = { data: Uint8ClampedArray; width: number; height: number };

/** 把水面遮罩按 cover 规则缩成 ~120px 的缩略图，用于快速判断某个点是不是水 */
function buildWaterMask(image: HTMLImageElement, host: HTMLElement): WaterMask | null {
  const width = host.clientWidth;
  const height = host.clientHeight;
  if (!width || !height || !image.naturalWidth) return null;
  const thumbWidth = 120;
  const thumbHeight = clamp(Math.round((thumbWidth * height) / width), 40, 240);
  const canvas = document.createElement('canvas');
  canvas.width = thumbWidth;
  canvas.height = thumbHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const scale = Math.max(thumbWidth / image.naturalWidth, thumbHeight / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  ctx.clearRect(0, 0, thumbWidth, thumbHeight);
  ctx.drawImage(image, (thumbWidth - drawWidth) / 2, (thumbHeight - drawHeight) / 2, drawWidth, drawHeight);
  try {
    return { data: ctx.getImageData(0, 0, thumbWidth, thumbHeight).data, width: thumbWidth, height: thumbHeight };
  } catch {
    return null;
  }
}

function isWaterPoint(mask: WaterMask | null, host: HTMLElement, x: number, y: number) {
  if (!mask) return true;
  const tx = clamp(Math.floor((x / host.clientWidth) * mask.width), 0, mask.width - 1);
  const ty = clamp(Math.floor((y / host.clientHeight) * mask.height), 0, mask.height - 1);
  return mask.data[(ty * mask.width + tx) * 4 + 3] > 72;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    setReduced(query.matches);
    const handler = () => setReduced(query.matches);
    query.addEventListener?.('change', handler);
    return () => query.removeEventListener?.('change', handler);
  }, []);
  return reduced;
}

function isLowEndDevice() {
  const cores = navigator.hardwareConcurrency || 8;
  const memory = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  return cores <= 4 || (typeof memory === 'number' && memory > 0 && memory <= 4);
}

/**
 * 对话页动态荷塘背景 v2。
 * - 底图不烘焙透明度，按 DPR 提供 1x/2x，decode 完成后淡入；
 * - 水光是两层平移的可平铺贴图，只动 transform；
 * - 波纹是「一组三环」的一次性 DOM，空心、按水面透视压扁，动画结束即移除；
 * - 鱼只用 CSS transition 游动，空闲 60s / 页面隐藏 / 失焦立即暂停。
 */
export function PondBackground({ mode, hasMessages, theme = DEFAULT_POND_THEME }: Props) {
  const reduced = useReducedMotion();
  const effective: PondMode =
    mode === 'off' ? 'off' : mode === 'lite' ? 'lite' : reduced || isLowEndDevice() ? 'lite' : 'full';
  const motion = !reduced && effective !== 'off';
  const waterEnabled = effective === 'full' && motion;
  const [idle, setIdle] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden && document.hasFocus());
  const workbenchActive = useWorkbenchActive();
  const live = effective === 'full' && motion && !idle && visible && workbenchActive;
  /** 荷叶/荷花只做便宜的 transform，空闲时不跟着停，避免"看起来没动" */
  const ambient = effective !== 'off' && motion && visible && workbenchActive;
  const fishEnabled = live;
  const [baseReady, setBaseReady] = useState(false);
  const [waterReady, setWaterReady] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLElement | null>(null);
  const rippleLayerRef = useRef<HTMLDivElement>(null);
  const bubbleLayerRef = useRef<HTMLDivElement>(null);
  const waterCanvasRef = useRef<HTMLCanvasElement>(null);
  const waterRef = useRef<PondWater | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** 高清锁定：只保留在本次会话内存里，不写设置 */
  const [hd, setHd] = useState(false);
  const hdRef = useRef(hd);
  hdRef.current = hd;
  /** 提交瞬间的合焦动画：由 React 状态驱动，避免被 className 重渲染抹掉 */
  const [snapping, setSnapping] = useState(false);
  /** 长按高清揭示图按需挂载：空闲时不保留第二张全屏 2x 图片/合成层 */
  const [revealImgOn, setRevealImgOn] = useState(false);
  /** 默认使用 1x 底图（有纱层与低透明度，2x 在此处几乎无感）；长按提交高清后才切 2x，且本会话保持 */
  const [hdBase, setHdBase] = useState(false);
  const revealRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  /** 长按触发后短暂屏蔽点击水波/惊鱼，避免松手又补一圈涟漪 */
  const suppressClickRef = useRef(0);

  // 底图按 cover 铺满，托起层要落在同一块主题底图的映射区域上
  const coverScale =
    size.width && size.height ? Math.max(size.width / theme.base.w, size.height / theme.base.h) : 0;
  const coverWidth = theme.base.w * coverScale;
  const coverHeight = theme.base.h * coverScale;

  const spawnRippleRef = useRef<(x: number, y: number, opts: RippleOptions) => void>(() => {});
  const spawnBubbleRef = useRef<(x: number, y: number, bubbleSize?: number) => void>(() => {});
  const lastPointerRef = useRef<{ x: number; y: number; at: number } | null>(null);

  const fishElsRef = useRef<Array<HTMLDivElement | null>>([]);
  const fishRotatorsRef = useRef<Array<HTMLDivElement | null>>([]);
  const fishFramesRefs = useRef<Array<HTMLDivElement | null>>([]);
  const fishRuntimeRef = useRef<FishRuntime[]>([]);
  const startleRef = useRef<(index: number, x: number, y: number) => void>(() => {});

  /** 页面隐藏 / 窗口失焦时暂停，回来再恢复 */
  useEffect(() => {
    const sync = () => setVisible(!document.hidden && document.hasFocus());
    const onVisibility = () => setVisible(!document.hidden && document.hasFocus());
    const onBlur = () => setVisible(false);
    const onFocus = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    sync();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  /** 空闲 60s 停止所有环境动画；鼠标/键盘一动立即恢复 */
  useEffect(() => {
    let timer = 0;
    let lastWake = 0;
    let stopped = false;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        stopped = true;
        setIdle(true);
      }, IDLE_MS);
    };
    const wake = () => {
      const now = performance.now();
      if (stopped) {
        stopped = false;
        setIdle(false);
      } else if (now - lastWake < 2000) {
        return;
      }
      lastWake = now;
      arm();
    };
    arm();
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);

  /** 找到会话外壳，按它的真实尺寸铺设背景（会话栏与对话区共用同一张水面） */
  useLayoutEffect(() => {
    const host = rootRef.current?.closest('.chat-shell') as HTMLElement | null;
    if (!host) return;
    hostRef.current = host;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  /** WebGL 水光：仅在 full 档创建；失败返回 null，保留 CSS 水光 */
  useEffect(() => {
    if (!waterEnabled) return;
    const canvas = waterCanvasRef.current;
    if (!canvas) return;
    const water = createPondWater(canvas);
    if (!water) return;
    waterRef.current = water;
    setWaterReady(true);
    water.setActive(liveRef.current);
    return () => {
      water.dispose();
      waterRef.current = null;
      setWaterReady(false);
    };
  }, [waterEnabled]);

  /** 空闲 / 隐藏时冻结水光 */
  useEffect(() => {
    waterRef.current?.setActive(live);
  }, [live]);

  /** 波纹池：改为「一组三环」的一次性 DOM，播完即删；位置去重避免连成一片 */
  useEffect(() => {
    if (!motion) return;
    const layer = rippleLayerRef.current;
    if (!layer) return;
    const alive: Array<{ el: HTMLElement; until: number }> = [];
    const recent: Array<{ x: number; y: number; at: number }> = [];

    const spawn = (x: number, y: number, opts: RippleOptions) => {
      const { size: diameter, life, alpha = 0.55, soft = false, dedupe = false } = opts;
      // 精简档只保留单环，降低合成开销
      const rings = effective === 'lite' ? 1 : opts.rings ?? 3;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const now = performance.now();
      if (dedupe) {
        if (recent.some((item) => now - item.at < 420 && Math.hypot(item.x - x, item.y - y) < 18)) return;
        recent.push({ x, y, at: now });
        if (recent.length > 12) recent.splice(0, recent.length - 12);
      }

      // full 档由着色器统一渲染（亮脊 + 暗槽 + 折射），不再生成 DOM 圆环
      const water = waterRef.current;
      if (water) {
        water.ripple(x, y, diameter, clamp(alpha / 0.68, 0.3, 1), life / 1000);
        return;
      }

      const el = document.createElement('div');
      el.className = `pond-ripple${soft ? ' is-soft' : ''}`;
      el.style.width = `${diameter}px`;
      el.style.height = `${Math.round(diameter * RIPPLE_SQUASH)}px`;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;

      const ks = rings === 4 ? [0.46, 0.64, 0.82, 1] : rings === 1 ? [1] : [0.62, 0.82, 1];
      const delays = rings === 4 ? [0, 110, 220, 330] : rings === 1 ? [0] : [0, 130, 260];
      const widths = rings === 4 ? [3.6, 3, 2.4, 1.8] : rings === 1 ? [3.2] : [3.2, 2.6, 2];
      for (let index = 0; index < ks.length; index += 1) {
        const ring = document.createElement('span');
        ring.className = 'pond-ring';
        ring.style.setProperty('--pond-k', String(ks[index]));
        ring.style.setProperty('--pond-delay', `${delays[index]}ms`);
        ring.style.setProperty('--pond-life', `${life}ms`);
        ring.style.setProperty('--pond-a', String(Math.max(0.14, alpha * (1 - index * 0.18))));
        ring.style.setProperty('--pond-ring-w', `${widths[index]}px`);
        el.appendChild(ring);
      }

      layer.appendChild(el);
      alive.push({ el, until: now + life + 400 });
      while (alive.length > MAX_RIPPLES) alive.shift()?.el.remove();
      window.setTimeout(() => {
        el.remove();
        const index = alive.findIndex((item) => item.el === el);
        if (index >= 0) alive.splice(index, 1);
      }, life + 400);
    };
    spawnRippleRef.current = spawn;

    return () => {
      alive.splice(0).forEach((item) => item.el.remove());
      spawnRippleRef.current = () => {};
    };
  }, [motion, effective]);

  /** 气泡：鱼惊动时的小水花 */
  useEffect(() => {
    if (!motion) return;
    const layer = bubbleLayerRef.current;
    if (!layer) return;
    const spawn = (x: number, y: number, bubbleSize = 9) => {
      const el = document.createElement('div');
      el.className = 'pond-bubble';
      el.style.left = `${x + (Math.random() - 0.5) * 18}px`;
      el.style.top = `${y + (Math.random() - 0.5) * 10}px`;
      el.style.setProperty('--pond-bubble-size', `${bubbleSize + Math.random() * 4}px`);
      el.style.setProperty('--pond-bubble-dx', `${(Math.random() - 0.5) * 14}px`);
      el.addEventListener('animationend', () => el.remove(), { once: true });
      layer.appendChild(el);
    };
    spawnBubbleRef.current = spawn;
    return () => {
      layer.replaceChildren();
      spawnBubbleRef.current = () => {};
    };
  }, [motion]);

  /** 环境气泡：full 档随机上浮，落点用 1/8 水面遮罩缩略图校验，避开荷叶与岸边 */
  useEffect(() => {
    if (!live) return;
    const layer = bubbleLayerRef.current;
    const host = hostRef.current;
    if (!layer || !host) return;

    let disposed = false;
    let timer = 0;
    let thumb: WaterMask | null = null;

    const mask = new Image();
    mask.src = theme.mask;

    const isWater = (x: number, y: number) => isWaterPoint(thumb, host, x, y);

    const spawn = () => {
      if (disposed) return;
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      if (!thumb) thumb = buildWaterMask(mask, host);
      if (layer.querySelectorAll('.pond-bubble.is-ambient').length >= 6) return;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const x = width * (0.06 + Math.random() * 0.88);
        const y = height * (0.3 + Math.random() * 0.58);
        if (!isWater(x, y)) continue;
        const el = document.createElement('div');
        el.className = 'pond-bubble is-ambient';
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.setProperty('--pond-bubble-size', `${3 + Math.random() * 6}px`);
        el.style.setProperty('--pond-ambient-rise', `${40 + Math.random() * 70}px`);
        el.style.setProperty('--pond-ambient-sway', `${(Math.random() * 2 - 1) * 10}px`);
        el.style.setProperty('--pond-ambient-dur', `${3.5 + Math.random() * 2.5}s`);
        el.style.setProperty('--pond-ambient-alpha', `${0.32 + Math.random() * 0.2}`);
        el.addEventListener('animationend', () => el.remove(), { once: true });
        layer.appendChild(el);
        return;
      }
    };

    const arm = (delay: number) => {
      timer = window.setTimeout(() => {
        if (disposed) return;
        spawn();
        // 2.4–6s 一个，约 10–20 个/分钟
        arm(2400 + Math.random() * 3600);
      }, delay);
    };

    thumb = buildWaterMask(mask, host);
    arm(1500);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      layer.querySelectorAll('.pond-bubble.is-ambient').forEach((el) => el.remove());
    };
  }, [live, theme.mask]);

  /** 荷叶摇曳带起的微小水波：随机在叶缘落点补一圈很小的软波 */
  useEffect(() => {
    if (!live) return;
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let timer = 0;
    const tick = () => {
      timer = window.setTimeout(() => {
        if (disposed) return;
        const leaves = Array.from(host.querySelectorAll<HTMLElement>('.pond-lotus'));
        if (leaves.length) {
          const leaf = leaves[Math.floor(Math.random() * leaves.length)];
          const hostBox = host.getBoundingClientRect();
          const box = leaf.getBoundingClientRect();
          // 落在叶片上缘外侧的水面：这里通常露在输入框上方，能看到微波
          const rim = Math.random() < 0.5 ? -1 : 1;
          const x = (rim < 0 ? box.left - 8 : box.right + 8) - hostBox.left;
          const y = box.top + box.height * (0.03 + Math.random() * 0.1) - hostBox.top;
          spawnRippleRef.current(x, y, {
            size: 46 + Math.random() * 28,
            life: 1200,
            rings: 2,
            alpha: 0.24,
            soft: true
          });
        }
        tick();
      }, 2400 + Math.random() * 2200);
    };
    tick();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [live]);

  /** 叶面水珠：每滚落一次，就在叶缘落点补一圈微波 */
  useEffect(() => {
    if (!live) return;
    const host = hostRef.current;
    if (!host) return;
    const drops = Array.from(host.querySelectorAll<HTMLElement>('.pond-drop'));
    if (!drops.length) return;
    const onCycle = (event: Event) => {
      const el = event.currentTarget as HTMLElement;
      const hostBox = host.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const dx = parseFloat(style.getPropertyValue('--drop-dx')) || 6;
      const dy = parseFloat(style.getPropertyValue('--drop-dy')) || 5;
      const x = box.left + box.width / 2 + dx * 1.4 - hostBox.left;
      const y = box.top + box.height / 2 + dy * 1.6 - hostBox.top;
      spawnRippleRef.current(x, y, {
        size: 46 + Math.random() * 20,
        life: 1000,
        rings: 1,
        alpha: 0.24,
        soft: true
      });
    };
    drops.forEach((el) => el.addEventListener('animationiteration', onCycle));
    return () => drops.forEach((el) => el.removeEventListener('animationiteration', onCycle));
  }, [live]);

  /** 鼠标滑过：60ms 节流 + 12px 位移 + 18px 位置去重，明显但不成片 */
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !motion) return;
    let lastAt = 0;
    let lastX = 0;
    let lastY = 0;
    const onMove = (event: PointerEvent) => {
      if (event.buttons) return;
      const rect = host.getBoundingClientRect();
      const now = performance.now();
      const target = event.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) {
        lastPointerRef.current = null;
        return;
      }
      lastPointerRef.current = { x: event.clientX - rect.left, y: event.clientY - rect.top, at: now };
      if (now - lastAt < 60) return;
      const distance = Math.hypot(event.clientX - lastX, event.clientY - lastY);
      if (distance < 12) return;
      spawnRippleRef.current(event.clientX - rect.left, event.clientY - rect.top, {
        size: 158,
        life: 1200,
        rings: 3,
        alpha: 0.68,
        dedupe: true
      });
      lastAt = now;
      lastX = event.clientX;
      lastY = event.clientY;
    };
    const onLeave = () => {
      lastPointerRef.current = null;
    };
    host.addEventListener('pointermove', onMove, { passive: true });
    host.addEventListener('pointerleave', onLeave);
    return () => {
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
    };
  }, [motion, effective]);

  /** 鼠标停住时，在原处缓缓呼吸一圈，让水面保持“活着” */
  useEffect(() => {
    if (!live) return;
    let timer = 0;
    const tick = () => {
      timer = window.setTimeout(() => {
        const pointer = lastPointerRef.current;
        if (pointer && performance.now() - pointer.at > 220) {
          spawnRippleRef.current(pointer.x, pointer.y, {
            size: 120,
            life: 1900,
            rings: 3,
            alpha: 0.3,
            soft: true
          });
        }
        tick();
      }, 2400 + Math.random() * 600);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [live]);

  /** 点击水面：一圈更大的涟漪（点鱼时的惊动波纹由鱼自己补） */
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !motion) return;
    const onClick = (event: MouseEvent) => {
      if (performance.now() < suppressClickRef.current) return;
      if (window.getSelection?.()?.toString()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) return;
      const rect = host.getBoundingClientRect();
      spawnRippleRef.current(event.clientX - rect.left, event.clientY - rect.top, {
        size: 300,
        life: 1700,
        rings: 4,
        alpha: 0.58
      });
    };
    host.addEventListener('click', onClick);
    return () => host.removeEventListener('click', onClick);
  }, [motion, effective]);

  /** 长按背景：按点扩散圆，圈内高清；满屏提交锁定，中途松手回缩且状态不变 */
  useEffect(() => {
    const host = hostRef.current;
    const reveal = revealRef.current;
    const ring = ringRef.current;
    const flash = flashRef.current;
    if (!host || effective === 'off' || !reveal || !ring || !flash) return;

    let timer = 0;
    let raf = 0;
    let phase: 'idle' | 'grow' | 'shrink' | 'fade' = 'idle';
    let origin = { x: 0, y: 0 };
    let maxR = 0;
    let radius = 0;
    let fromR = 0;
    let start = 0;
    let targetHd = false;
    let down = false;

    const setPoint = (x: number, y: number) => {
      origin = { x, y };
      const px = `${x}px`;
      const py = `${y}px`;
      for (const el of [reveal, ring, flash]) {
        el.style.setProperty('--pond-x', px);
        el.style.setProperty('--pond-y', py);
      }
    };

    const setRadius = () => {
      reveal.style.setProperty('--pond-r', `${radius}px`);
      ring.style.setProperty('--pond-r', `${radius}px`);
    };

    const measure = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      maxR = Math.max(
        Math.hypot(origin.x, origin.y),
        Math.hypot(w - origin.x, origin.y),
        Math.hypot(origin.x, h - origin.y),
        Math.hypot(w - origin.x, h - origin.y)
      );
    };

    const stopRaf = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const commit = () => {
      setRevealImgOn(false);
      // 收尾：三环冲击 + 冷光扫过 + 合焦，再整页切换
      flash.classList.remove('is-on');
      void flash.offsetWidth;
      flash.classList.add('is-on');
      setSnapping(true);
      window.setTimeout(() => setSnapping(false), 600);
      suppressClickRef.current = performance.now() + 400;
      setHd(targetHd);
      if (targetHd) setHdBase(true);
      reveal.classList.remove('is-on');
      ring.classList.remove('is-on');
      phase = 'idle';
    };

    const growFrame = () => {
      const t = Math.min(1, (performance.now() - start) / REVEAL_GROW_MS);
      const eased = 1 - Math.pow(1 - t, 3);
      radius = maxR * eased;
      setRadius();
      if (t < 1) {
        raf = requestAnimationFrame(growFrame);
      } else {
        radius = maxR;
        setRadius();
        commit();
      }
    };

    const shrinkFrame = () => {
      const t = Math.min(1, (performance.now() - start) / REVEAL_SHRINK_MS);
      radius = fromR * (1 - t);
      setRadius();
      if (t < 1) {
        raf = requestAnimationFrame(shrinkFrame);
      } else {
        radius = 0;
        setRadius();
        reveal.classList.remove('is-on');
        ring.classList.remove('is-on');
        setRevealImgOn(false);
        phase = 'idle';
      }
    };

    const begin = () => {
      if (phase !== 'idle') return;
      targetHd = !hdRef.current;
      setRevealImgOn(targetHd);
      measure();
      // 去高清时用"低清圆"，否则用高清圆
      reveal.classList.toggle('is-low', !targetHd);
      radius = 0;
      setRadius();
      suppressClickRef.current = performance.now() + 400;
      if (reduced) {
        // 降低动效：直接 200ms 淡化切换，不做径向扩散
        radius = maxR;
        setRadius();
        reveal.classList.add('is-on');
        ring.classList.remove('is-on');
        phase = 'fade';
        timer = window.setTimeout(() => {
          timer = 0;
          if (phase === 'fade') commit();
        }, 220);
        return;
      }
      reveal.classList.add('is-on');
      ring.classList.add('is-on');
      phase = 'grow';
      fromR = 0;
      start = performance.now();
      stopRaf();
      raf = requestAnimationFrame(growFrame);
    };

    const cancelPress = () => {
      window.clearTimeout(timer);
      timer = 0;
    };

    const startShrink = () => {
      if (phase === 'grow') {
        stopRaf();
        fromR = radius;
        start = performance.now();
        phase = 'shrink';
        raf = requestAnimationFrame(shrinkFrame);
      } else if (phase === 'fade') {
        cancelPress();
        reveal.classList.remove('is-on');
        ring.classList.remove('is-on');
        phase = 'idle';
      }
      // idle（含已提交满屏）或正在回缩：保持当前状态
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(LONGPRESS_EXCLUDE)) return;
      if (window.getSelection?.()?.toString()) return;
      down = true;
      const rect = host.getBoundingClientRect();
      setPoint(event.clientX - rect.left, event.clientY - rect.top);
      cancelPress();
      if (phase !== 'idle') return;
      timer = window.setTimeout(() => {
        timer = 0;
        if (!down) return;
        begin();
      }, LONGPRESS_DELAY);
    };

    const onUp = () => {
      down = false;
      cancelPress();
      if (phase !== 'idle') suppressClickRef.current = performance.now() + 400;
      startShrink();
    };

    const onCancel = () => {
      down = false;
      cancelPress();
      startShrink();
    };

    host.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    document.addEventListener('visibilitychange', onCancel);

    return () => {
      cancelPress();
      stopRaf();
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      document.removeEventListener('visibilitychange', onCancel);
      reveal.classList.remove('is-on');
      ring.classList.remove('is-on');
      flash.classList.remove('is-on');
      rootRef.current?.classList.remove('is-focus-snap');
      phase = 'idle';
    };
  }, [effective, reduced]);

  /** 鱼群：沿曲线路径游动（rAF）+ 点击惊动；只在 is-live 时运行 */
  useEffect(() => {
    if (!fishEnabled) return;
    const host = hostRef.current;
    if (!host || !size.width || !size.height) return;
    let alive = true;
    let raf = 0;
    let last = 0;
    const runtimes: FishRuntime[] = [];
    const maskImage = new Image();
    maskImage.src = theme.mask;
    let mask: WaterMask | null = null;
    const ensureMask = () => {
      if (!mask) mask = buildWaterMask(maskImage, host);
    };

    const bezierPoint = (path: FishPath, t: number): Point => {
      const inv = 1 - t;
      const a = inv * inv * inv;
      const b = 3 * inv * inv * t;
      const c = 3 * inv * t * t;
      const d = t * t * t;
      return {
        x: a * path.p0.x + b * path.p1.x + c * path.p2.x + d * path.p3.x,
        y: a * path.p0.y + b * path.p1.y + c * path.p2.y + d * path.p3.y
      };
    };

    const bezierTangent = (path: FishPath, t: number): Point => {
      const inv = 1 - t;
      return {
        x:
          3 * inv * inv * (path.p1.x - path.p0.x) +
          6 * inv * t * (path.p2.x - path.p1.x) +
          3 * t * t * (path.p3.x - path.p2.x),
        y:
          3 * inv * inv * (path.p1.y - path.p0.y) +
          6 * inv * t * (path.p2.y - path.p1.y) +
          3 * t * t * (path.p3.y - path.p2.y)
      };
    };

    /** 起终点切线分别取当前朝向与目标朝向，转弯是一条弧线而不是原地打方向 */
    const makePath = (fish: FishRuntime, targetX: number, targetY: number, startled: boolean): FishPath => {
      const p0 = { x: fish.x, y: fish.y };
      const dx = targetX - p0.x;
      const dy = targetY - p0.y;
      const distance = Math.max(40, Math.hypot(dx, dy));
      const targetHeading = Math.atan2(dy, dx);
      const perp = { x: -dy / distance, y: dx / distance };
      const bend = (Math.random() - 0.5) * distance * (startled ? 0.16 : 0.34);
      const p1 = {
        x: p0.x + Math.cos(fish.heading) * distance * 0.36 + perp.x * bend,
        y: p0.y + Math.sin(fish.heading) * distance * 0.36 + perp.y * bend
      };
      const p2 = {
        x: targetX - Math.cos(targetHeading) * distance * 0.3 - perp.x * bend * 0.7,
        y: targetY - Math.sin(targetHeading) * distance * 0.3 - perp.y * bend * 0.7
      };
      const path: FishPath = { p0, p1, p2, p3: { x: targetX, y: targetY }, samples: [0], length: 0 };
      let previous = p0;
      for (let i = 1; i <= 20; i += 1) {
        const point = bezierPoint(path, i / 20);
        path.length += Math.hypot(point.x - previous.x, point.y - previous.y);
        path.samples.push(path.length);
        previous = point;
      }
      return path;
    };

    const tForDistance = (path: FishPath, distance: number) => {
      const value = clamp(distance, 0, path.length);
      for (let i = 1; i < path.samples.length; i += 1) {
        if (path.samples[i] >= value) {
          const span = path.samples[i] - path.samples[i - 1] || 1;
          return (i - 1 + (value - path.samples[i - 1]) / span) / 20;
        }
      }
      return 1;
    };

    const pickGoal = (fish: FishRuntime): Point => {
      ensureMask();
      const top = host.clientHeight * theme.fishBand.top;
      const bottom = host.clientHeight * theme.fishBand.bottom - fish.spec.height;
      const others = runtimes.filter((item) => item !== fish);
      let goal: Point = { x: fish.x, y: fish.y };
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const roll = Math.random();
        const distance =
          roll < 0.32 ? 90 + Math.random() * 90 : roll < 0.78 ? 170 + Math.random() * 170 : 300 + Math.random() * 220;
        // 多向前方转，偶尔大角度回头；距离分三档，避免固定节奏
        const spread = Math.random() < 0.24 ? 0.95 : 0.55;
        const angle = fish.heading + (Math.random() * 2 - 1) * Math.PI * spread;
        const x = clamp(fish.x + Math.cos(angle) * distance, 30, host.clientWidth - 30);
        // 目标留在巡游带内部，避免每次都贴到上下边缘、游成一条直线
        const lo = top + 12;
        const hi = Math.max(lo, bottom - 12);
        let y = fish.y + Math.sin(angle) * distance * 0.55;
        if (y < lo) y = lo + (lo - y) * 0.5;
        if (y > hi) y = hi - (y - hi) * 0.5;
        y = clamp(y, lo, hi);
        goal = { x, y };
        const away = others.every((item) => Math.hypot(item.x - x, item.y - y) > 140);
        // 目标中心必须落在水面，避免鱼游到荷叶上
        const onWater = isWaterPoint(mask, host, x + fish.spec.width / 2, y + fish.spec.height / 2);
        if (away && onWater && Math.hypot(x - fish.x, y - fish.y) > 70) break;
      }
      return goal;
    };

    const setTail = (fish: FishRuntime, duration: number) => {
      if (Math.abs(fish.tailDuration - duration) < 0.04) return;
      fish.tailDuration = duration;
      fish.frames.style.animationDuration = `${duration.toFixed(2)}s`;
    };

    /** 每一帧都把鱼限制在正文与输入框之间的水面，窗口尺寸变化时也不会跑到卡片后面 */
    const constrain = (fish: FishRuntime) => {
      const top = host.clientHeight * theme.fishBand.top;
      const bottom = host.clientHeight * theme.fishBand.bottom - fish.spec.height;
      fish.x = clamp(fish.x, 24, Math.max(24, host.clientWidth - fish.spec.width - 24));
      fish.y = clamp(fish.y, top, Math.max(top, bottom));
    };

    const applyPose = (fish: FishRuntime) => {
      const theta = (fish.heading * 180) / Math.PI;
      let diff = normalizeAngle(theta - fish.spec.base);
      let mirrored = false;
      if (Math.abs(diff) > 90) {
        mirrored = true;
        diff = normalizeAngle(theta - (180 - fish.spec.base));
      }
      // 侧视鱼不做大幅俯仰，只保留轻微倾斜
      diff = clamp(diff, -32, 32);
      fish.rotator.style.transform = `rotate(${diff.toFixed(2)}deg) scaleX(${mirrored ? -1 : 1})`;
      fish.el.style.transform = `translate3d(${fish.x.toFixed(2)}px, ${fish.y.toFixed(2)}px, 0)`;
    };

    /** 尾鳍水花：惊动时更密更大，平时只是一圈很小的软波 */
    const splash = (fish: FishRuntime, startled: boolean) => {
      const centerX = fish.x + fish.spec.width / 2;
      const centerY = fish.y + fish.spec.height / 2;
      const tailX = centerX - Math.cos(fish.heading) * fish.spec.width * 0.42;
      const tailY = centerY - Math.sin(fish.heading) * fish.spec.width * 0.42;
      if (startled) {
        spawnRippleRef.current(tailX, tailY, {
          size: 90 + Math.random() * 46,
          life: 1100,
          rings: 2,
          alpha: 0.34,
          soft: true
        });
        for (let index = 0; index < 2; index += 1) {
          spawnBubbleRef.current(tailX, tailY, 6 + Math.random() * 4);
        }
        // 溅起的小水珠：短促抛物线，和气泡一起形成"被惊动"的水花
        const layer = bubbleLayerRef.current;
        if (layer) {
          for (let index = 0; index < 3; index += 1) {
            const drop = document.createElement('span');
            drop.className = 'pond-splash-drop';
            drop.style.left = `${tailX + (Math.random() - 0.5) * 16}px`;
            drop.style.top = `${tailY + (Math.random() - 0.5) * 8}px`;
            drop.style.setProperty('--splash-x', `${(Math.random() * 2 - 1) * 28}px`);
            drop.style.setProperty('--splash-y', `${18 + Math.random() * 24}px`);
            drop.addEventListener('animationend', () => drop.remove(), { once: true });
            layer.appendChild(drop);
          }
        }
      } else {
        spawnRippleRef.current(tailX, tailY, {
          size: 60 + Math.random() * 34,
          life: 950,
          rings: 1,
          alpha: 0.2,
          soft: true
        });
      }
    };

    const beginCruise = (fish: FishRuntime, now: number) => {
      const goal = pickGoal(fish);
      fish.path = makePath(fish, goal.x, goal.y, false);
      fish.travel = 0;
      fish.mode = 'cruise';
      fish.targetSpeed = fish.spec.speed * (0.75 + Math.random() * 0.55);
      fish.accel = 45;
      fish.modeEnd = now;
    };

    const beginHover = (fish: FishRuntime, now: number, duration: number) => {
      fish.mode = 'hover';
      fish.modeEnd = now + duration;
      fish.hoverOrigin = { x: fish.x, y: fish.y };
      fish.hoverHeading = fish.heading;
      fish.hoverPhase = Math.random() * Math.PI * 2;
      fish.hoverAmp = 1.5 + Math.random() * 2.5;
      fish.targetSpeed = 0;
      fish.accel = 60;
      fish.path = null;
    };

    const approach = (value: number, target: number, step: number) =>
      value < target ? Math.min(target, value + step) : Math.max(target, value - step);

    const update = (fish: FishRuntime, now: number, dt: number) => {
      if (fish.mode === 'hover') {
        if (now >= fish.modeEnd) {
          beginCruise(fish, now);
        } else {
          const k = now / 1000;
          fish.x = fish.hoverOrigin.x + Math.sin(k * 0.9 + fish.hoverPhase) * fish.hoverAmp;
          fish.y = fish.hoverOrigin.y + Math.cos(k * 0.7 + fish.hoverPhase) * fish.hoverAmp * 0.6;
          fish.heading = fish.hoverHeading + Math.sin(k * 0.55 + fish.hoverPhase) * 0.05;
          fish.speed = approach(fish.speed, 0, 60 * dt);
          setTail(fish, 1.35 + Math.sin(k * 0.4 + fish.hoverPhase) * 0.12);
          constrain(fish);
          applyPose(fish);
          return;
        }
      }

      if (!fish.path) beginCruise(fish, now);
      const path = fish.path;
      if (!path) return;

      fish.speed = approach(fish.speed, fish.targetSpeed, fish.accel * dt);
      fish.travel += fish.speed * dt;

      if (fish.travel >= path.length) {
        fish.x = path.p3.x;
        fish.y = path.p3.y;
        constrain(fish);
        beginHover(fish, now, fish.mode === 'startle' ? 420 + Math.random() * 380 : 900 + Math.random() * 1900);
        applyPose(fish);
        return;
      }

      const t = tForDistance(path, fish.travel);
      const point = bezierPoint(path, t);
      const tangent = bezierTangent(path, t);
      if (Math.hypot(tangent.x, tangent.y) > 0.001) {
        fish.heading = Math.atan2(tangent.y, tangent.x);
      }
      fish.x = point.x;
      fish.y = point.y;
      constrain(fish);

      if (fish.mode === 'startle') {
        setTail(fish, 0.36 + Math.sin(now / 90) * 0.02);
        if (now >= fish.nextSplash) {
          splash(fish, true);
          fish.nextSplash = now + 220 + Math.random() * 90;
        }
      } else {
        // 游得越快，尾鳍周期越短
        setTail(fish, clamp(1.2 - fish.speed / 90, 0.62, 1.15));
        if (now >= fish.nextSplash) {
          splash(fish, false);
          fish.nextSplash = now + 900 + Math.random() * 700;
        }
      }
      applyPose(fish);
    };

    theme.fish.forEach((spec, index) => {
      const el = fishElsRef.current[index];
      const rotator = fishRotatorsRef.current[index];
      const frames = fishFramesRefs.current[index];
      if (!el || !rotator || !frames) return;
      const previous = fishRuntimeRef.current[index];
      const top = host.clientHeight * theme.fishBand.top;
      const bottom = host.clientHeight * theme.fishBand.bottom - spec.height;
      const x = previous ? clamp(previous.x, 24, host.clientWidth - spec.width - 24) : host.clientWidth * (0.28 + index * 0.34);
      const y = previous ? clamp(previous.y, top, bottom) : host.clientHeight * (0.58 + index * 0.07);
      el.style.width = `${spec.width}px`;
      el.style.height = `${spec.height}px`;
      el.style.transition = 'none';
      frames.style.animationDuration = `${spec.duration}s`;
      const heading = previous ? previous.heading : index === 0 ? 0.12 : Math.PI - 0.2;
      const runtime: FishRuntime = {
        el,
        rotator,
        frames,
        spec,
        x,
        y,
        heading,
        speed: 0,
        targetSpeed: 0,
        accel: 45,
        travel: 0,
        path: null,
        mode: 'hover',
        modeEnd: performance.now() + 700 + index * 1100,
        hoverOrigin: { x, y },
        hoverHeading: heading,
        hoverPhase: Math.random() * Math.PI * 2,
        hoverAmp: 2,
        cooldownUntil: 0,
        nextSplash: performance.now() + 1200 + Math.random() * 900,
        tailDuration: spec.duration
      };
      runtimes.push(runtime);
      applyPose(runtime);
    });
    fishRuntimeRef.current = runtimes;

    const frame = (now: number) => {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      if (!last) last = now;
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      runtimes.forEach((fish) => update(fish, now, dt));
    };
    raf = requestAnimationFrame(frame);


    const startle = (index: number, clickX: number, clickY: number) => {
      if (!alive) return;
      const fish = runtimes[index];
      if (!fish) return;
      const now = performance.now();
      if (now < fish.cooldownUntil) return;
      fish.cooldownUntil = now + 1400;
      ensureMask();

      const centerX = fish.x + fish.spec.width / 2;
      const centerY = fish.y + fish.spec.height / 2;
      let awayX = centerX - clickX;
      let awayY = centerY - clickY;
      let awayLength = Math.hypot(awayX, awayY);
      if (awayLength < 6) {
        const angle = Math.random() * Math.PI * 2;
        awayX = Math.cos(angle);
        awayY = Math.sin(angle);
        awayLength = 1;
      }
      const dirX = awayX / awayLength;
      const dirY = awayY / awayLength;
      const distance = 260 + Math.random() * 170;
      const top = host.clientHeight * 0.46;
      const bottom = host.clientHeight * theme.fishBand.bottom - fish.spec.height;
      let targetX = clamp(centerX + dirX * distance - fish.spec.width / 2, 34, host.clientWidth - fish.spec.width - 34);
      let targetY = clamp(centerY + dirY * distance * 0.85 - fish.spec.height / 2, top, bottom);
      const tooClose = Math.hypot(targetX - fish.x, targetY - fish.y) < 120;
      const dry = !isWaterPoint(mask, host, targetX + fish.spec.width / 2, targetY + fish.spec.height / 2);
      if (tooClose || dry) {
        // 被逼到角落或逃向荷叶时，反向逃
        targetX = clamp(centerX - dirX * distance - fish.spec.width / 2, 34, host.clientWidth - fish.spec.width - 34);
        targetY = clamp(centerY - dirY * distance * 0.85 - fish.spec.height / 2, top, bottom);
      }

      fish.mode = 'startle';
      fish.path = makePath(fish, targetX, targetY, true);
      fish.travel = 0;
      fish.targetSpeed = 165 + Math.random() * 75;
      fish.accel = 1100;
      fish.modeEnd = now + 3000;
      setTail(fish, 0.36 + Math.random() * 0.06);

      // 惊动瞬间：鱼身一圈大波纹 + 尾鳍持续水花与气泡
      spawnRippleRef.current(centerX, centerY, { size: 230, life: 1500, rings: 4, alpha: 0.5 });
      splash(fish, true);
      fish.nextSplash = now + 180;
    };
    startleRef.current = startle;

    const onClick = (event: MouseEvent) => {
      if (performance.now() < suppressClickRef.current) return;
      if (window.getSelection?.()?.toString()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) return;
      const hostBox = host.getBoundingClientRect();
      const x = event.clientX - hostBox.left;
      const y = event.clientY - hostBox.top;
      for (let index = 0; index < runtimes.length; index += 1) {
        const fish = runtimes[index];
        const centerX = fish.x + fish.spec.width / 2;
        const centerY = fish.y + fish.spec.height / 2;
        const hit = Math.max(fish.spec.width, fish.spec.height) * 0.75 + 12;
        if (Math.hypot(x - centerX, y - centerY) <= hit) {
          startle(index, x, y);
          break;
        }
      }
    };
    host.addEventListener('click', onClick);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      host.removeEventListener('click', onClick);
      startleRef.current = () => {};
    };
  }, [fishEnabled, size.width, size.height, theme.mask, theme.fish, theme.fishBand.top, theme.fishBand.bottom]);

  if (effective === 'off') return null;

  return (
    <>
      <div
        ref={rootRef}
        className={`pond-layer ${hasMessages ? 'has-messages' : 'is-empty'} ${
          idle || !visible ? 'is-idle' : ''
        } ${ambient ? 'is-ambient' : ''} ${live ? 'is-live' : 'is-static'} ${hd ? 'is-hd' : ''} ${
          snapping ? 'is-focus-snap' : ''
        }`}
        aria-hidden="true"
      >
      <img
        className={`pond-base ${baseReady ? 'is-ready' : ''}`}
        src={hdBase ? theme.base.src2x : theme.base.src1x}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          const image = event.currentTarget;
          const done = () => setBaseReady(true);
          if (typeof image.decode === 'function') {
            image.decode().then(done, done);
          } else {
            done();
          }
        }}
      />
      {waterEnabled ? (
        <div
          className={`pond-caustics-wrap${waterReady ? ' is-water' : ''}`}
          style={{ '--pond-mask': `url("${theme.mask}")` } as CSSProperties}
        >
          <canvas ref={waterCanvasRef} className="pond-water-canvas" />
          {!waterReady ? (
            <>
              <div className="pond-caustics" />
              <div className="pond-caustics is-fine" />
            </>
          ) : null}
        </div>
      ) : null}
      {baseReady && coverScale > 0 ? (
        <div
          className="pond-lift"
          style={{
            width: `${coverWidth}px`,
            height: `${coverHeight}px`,
            left: `${(size.width - coverWidth) / 2}px`,
            top: `${(size.height - coverHeight) / 2}px`
          }}
        >
          {theme.lift.map((item) => (
            <div
              key={item.name}
              className={`pond-lift-item ${item.className}`}
              style={{ left: `${item.left}%`, top: `${item.top}%`, width: `${item.width}%` }}
            >
              <img className="pond-lift-img" src={item.src} alt="" draggable={false} />
              {item.dew ? (
                <span
                  className="pond-dew-drop"
                  style={{
                    left: `${item.dew.left}%`,
                    top: `${item.dew.top}%`,
                    animationDelay: item.dew.delay
                  }}
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <div className="pond-glow" />
      <div className="pond-decor">
        <div className="pond-decor-item pond-lotus pond-lotus-large">
          <img className="pond-lotus-img" src={theme.decor.lotusLarge} alt="" draggable={false} />
          <span className="pond-drop" />
          <span className="pond-drop" />
        </div>
        <div className="pond-decor-item pond-lotus pond-lotus-small">
          <img className="pond-lotus-img" src={theme.decor.lotusSmall} alt="" draggable={false} />
          <span className="pond-drop" />
        </div>
        <img className="pond-decor-item pond-reeds" src={theme.decor.reeds} alt="" draggable={false} />
        <img className="pond-decor-item pond-duckweed" src={theme.decor.duckweed} alt="" draggable={false} />
        <img className="pond-decor-item pond-dragonfly" src={theme.decor.dragonfly} alt="" draggable={false} />
        <div className="pond-decor-item pond-lotus pond-lotus-fg-a">
          <img className="pond-lotus-img" src={theme.decor.lotusLarge} alt="" draggable={false} />
          <span className="pond-drop" />
        </div>
        <div className="pond-decor-item pond-lotus pond-lotus-fg-b">
          <img className="pond-lotus-img" src={theme.decor.lotusSmall} alt="" draggable={false} />
          <span className="pond-drop" />
        </div>
      </div>
      {fishEnabled ? (
        <div className="pond-fish-layer">
          {theme.fish.map((spec, index) => (
            <div
              key={spec.sheet}
              className="pond-fish"
              style={{ width: spec.width, height: spec.height }}
              ref={(el) => {
                fishElsRef.current[index] = el;
              }}
            >
              <div
                className="pond-fish-rotator"
                ref={(el) => {
                  fishRotatorsRef.current[index] = el;
                }}
              >
                <div className="pond-fish-sway">
                  <div
                    className="pond-fish-frames"
                    style={{
                      backgroundImage: `url(${spec.sheet})`,
                      animationDuration: `${spec.duration}s`
                    }}
                    ref={(el) => {
                      fishFramesRefs.current[index] = el;
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="pond-ripples" ref={rippleLayerRef} />
      <div className="pond-bubbles" ref={bubbleLayerRef} />
      <div className="pond-veil-top" />
      <div className="pond-veil-text" />
      <div className="pond-veil-foot" />
      </div>
      <div className="pond-reveal" ref={revealRef} aria-hidden="true">
        {revealImgOn ? (
          <img className="pond-reveal-img" src={theme.base.src2x} alt="" draggable={false} decoding="async" />
        ) : null}
        <div className="pond-reveal-glow" />
      </div>
      <div className="pond-reveal-ring" ref={ringRef} aria-hidden="true" />
      <div className="pond-finish" ref={flashRef} aria-hidden="true">
        <div className="pond-finish-bloom" />
        <div className="pond-finish-sheen" />
        <span className="pond-finish-ring" />
        <span className="pond-finish-ring is-b" />
        <span className="pond-finish-ring is-c" />
      </div>
    </>
  );
}
