import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createMoonScene, type MoonScene } from './moon-scene';
import { useWorkbenchActive } from './use-workbench-active';
import { MOON_THEME } from './moon-theme';
import './styles/moon.css';

type Props = {
  mode: 'full' | 'lite' | 'off';
  hasMessages: boolean;
};

const IDLE_MS = 10_000;
const IDLE_REDUCED_MS = 3_000;
const LONGPRESS_DELAY = 180;
/**
 * 长按不触发显影的区域。
 * 正文区（.msg）不排除：会话铺满时仍要能长按扩散，按钮和输入区除外。
 */
const LONGPRESS_EXCLUDE =
  'button,a,input,textarea,select,.composer-wrap,.chat-top,.chat-side,.chat-resizer,.chat-switch-notice,.ctx-capsule,.side-handle,.side-hotzone,.msg-actions,.msg-sources';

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
 * 月夜油画背景。
 * - 夜色、月光、风、粒子与显影全部在一个 WebGL 画布内合成；
 * - 空闲 10 秒冻结，移动鼠标唤醒；页面隐藏 / 失焦同样暂停；
 * - 长按 180ms 切换：月亮粒子向外扩散显影，再次长按回收。
 */
export function MoonBackground({ mode, hasMessages }: Props) {
  const reduced = useReducedMotion();
  const effective = mode === 'off' ? 'off' : mode === 'lite' || reduced || isLowEndDevice() ? 'lite' : 'full';
  const motion = effective === 'full';
  const [idle, setIdle] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden && document.hasFocus());
  const workbenchActive = useWorkbenchActive();
  const [failed, setFailed] = useState(false);
  const live = motion && !idle && visible && workbenchActive;

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<MoonScene | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;

  /** 页面隐藏 / 窗口失焦时暂停 */
  useEffect(() => {
    const sync = () => setVisible(!document.hidden && document.hasFocus());
    const onBlur = () => setVisible(false);
    const onFocus = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    sync();
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  /** 空闲冻结：月夜比荷塘更早停帧，避免长时间空转 */
  useEffect(() => {
    if (effective === 'off') return;
    let timer = 0;
    let stopped = false;
    let lastWake = 0;
    const wait = reduced ? IDLE_REDUCED_MS : IDLE_MS;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        stopped = true;
        setIdle(true);
      }, wait);
    };
    const wake = () => {
      const now = performance.now();
      if (stopped) {
        stopped = false;
        setIdle(false);
      } else if (now - lastWake < 1500) {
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
  }, [effective, reduced]);

  /** 创建 / 销毁 WebGL 场景；full 与 lite 之间只改档位，不重建上下文 */
  const off = effective === 'off';
  useEffect(() => {
    if (off) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = createMoonScene(canvas, () => setFailed(true));
    if (!scene) {
      setFailed(true);
      return;
    }
    sceneRef.current = scene;
    scene.setQuality(effective === 'full' ? 'full' : 'lite');
    scene.setActive(liveRef.current);
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [off]);

  useEffect(() => {
    sceneRef.current?.setQuality(effective === 'full' ? 'full' : 'lite');
  }, [effective]);

  useEffect(() => {
    sceneRef.current?.setActive(live);
  }, [live]);

  /** 鼠标粒子 + 长按扩散：只在完整档接管背景手势 */
  useEffect(() => {
    if (effective !== 'full') return;
    const host = rootRef.current?.closest('.chat-main') as HTMLElement | null;
    if (!host) return;
    let timer = 0;
    let down = false;
    const downAt = { x: 0, y: 0 };

    const onMove = (event: PointerEvent) => {
      const scene = sceneRef.current;
      if (!scene) return;
      if (down && timer && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 8) {
        // 拖拽/划选文字时不判定长按
        window.clearTimeout(timer);
        timer = 0;
      }
      // 显影只画在背景层：不拦事件、不影响点击，所以指针划过任何控件都跟随散开
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      scene.pointerMove(event.clientX - rect.left, event.clientY - rect.top);
    };
    const onLeave = () => sceneRef.current?.pointerLeave();
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(LONGPRESS_EXCLUDE)) return;
      if (window.getSelection?.()?.toString()) return;
      down = true;
      downAt.x = event.clientX;
      downAt.y = event.clientY;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        if (!down) return;
        sceneRef.current?.toggleDiffusion();
      }, LONGPRESS_DELAY);
    };
    const onUp = () => {
      down = false;
      window.clearTimeout(timer);
      timer = 0;
    };
    const onCancel = () => {
      down = false;
      window.clearTimeout(timer);
      timer = 0;
      sceneRef.current?.pointerLeave();
    };

    host.addEventListener('pointermove', onMove, { passive: true });
    host.addEventListener('pointerleave', onLeave);
    host.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    return () => {
      window.clearTimeout(timer);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
    };
  }, [effective]);

  useLayoutEffect(() => {
    // 确保首帧画布已按宿主尺寸初始化
    sceneRef.current?.setActive(liveRef.current);
  }, []);

  if (effective === 'off') return null;

  return (
    <div
      ref={rootRef}
      className={`moon-layer ${hasMessages ? 'has-messages' : 'is-empty'} ${
        idle || !visible ? 'is-idle' : ''
      } ${live ? 'is-live' : 'is-static'} ${failed ? 'is-fallback' : ''}`}
      aria-hidden="true"
    >
      <img className="moon-base" src={MOON_THEME.base.src} alt="" draggable={false} decoding="async" />
      <canvas ref={canvasRef} className="moon-canvas" />
      <div className="moon-veil" />
    </div>
  );
}
