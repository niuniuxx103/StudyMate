import React, { useRef } from 'react';

type ResizeKind = 'note' | 'ai' | 'pet';

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  pendingW: number;
  pendingH: number;
  raf: number;
};

/**
 * 悬浮窗右下角拖拽调尺寸的把手。
 * 用屏幕坐标累计位移，窗口改变大小时指针不会因为局部坐标变化而抖动；
 * 每次移动合并到一帧再通知主进程 setBounds，避免触发过多 IPC。
 */
export function FloatResizeGrip({
  kind,
  getStartSize,
  onSize,
  className = ''
}: {
  kind: ResizeKind;
  getStartSize?: (el: HTMLElement) => { width: number; height: number };
  onSize?: (size: { width: number; height: number }) => void;
  className?: string;
}) {
  const dragRef = useRef<DragState | null>(null);
  /** 记录主进程回写的真实尺寸，避免 Windows 缩放下的 1px 客户端舍入在多次拖拽中累积漂移 */
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);

  function sendSize(width: number, height: number) {
    void window.cc
      .floatResize({ key: kind, width, height })
      .then((res) => {
        if (res?.ok && Number.isFinite(res.width) && Number.isFinite(res.height)) {
          const actual = { width: Number(res.width), height: Number(res.height) };
          lastSizeRef.current = actual;
          onSize?.(actual);
        }
      })
      .catch(() => {
        /* 拖拽中偶发失败由下一帧继续校正 */
      });
  }

  function flush(state: DragState) {
    state.raf = 0;
    sendSize(state.pendingW, state.pendingH);
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const fallback = lastSizeRef.current ?? { width: window.innerWidth, height: window.innerHeight };
    const start = getStartSize?.(event.currentTarget) ?? fallback;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 某些合成事件不支持捕获，仍可依靠元素内移动 */
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      startW: Math.max(1, Math.round(start.width)),
      startH: Math.max(1, Math.round(start.height)),
      pendingW: Math.max(1, Math.round(start.width)),
      pendingH: Math.max(1, Math.round(start.height)),
      raf: 0
    };
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    event.preventDefault();
    state.pendingW = Math.round(state.startW + (event.screenX - state.startX));
    state.pendingH = Math.round(state.startH + (event.screenY - state.startY));
    if (!state.raf) {
      state.raf = window.requestAnimationFrame(() => flush(state));
    }
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    event.preventDefault();
    dragRef.current = null;
    if (state.raf) {
      window.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    sendSize(state.pendingW, state.pendingH);
  }

  function onPointerCancel(event: React.PointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (state.raf) {
      window.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  return (
    <div
      className={`float-resize-grip ${className}`.trim()}
      role="button"
      aria-label="拖动调整窗口大小"
      title="拖动调整大小"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M8.8 2.9 L2.9 8.8 M8.8 5.9 L5.9 8.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </div>
  );
}