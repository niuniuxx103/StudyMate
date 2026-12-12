import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './styles/course-name.css';

/**
 * 各展示位的字符上限。最长课程名 67 字；上限按各容器实测可用宽度留 10–20% 余量取值
 * （库行/详情为最窄 947px 下实测，其余为 1267px 常用宽度；渲染宽度 ≈ 字符数 × 单字宽）：
 * - libraryRow 30 字 ≈ 375px / 容器 387px（14px/600）
 * - libraryDetail 24 字 ≈ 250px / 容器 316px（12px/600）
 * - achievementHead 26 字 ≈ 293px / 容器 535px（13px）
 * - channelNotice 30 字 ≈ 344px / 容器 983px（13px）
 * - chatContext 28 字 ≈ 282px / 容器 381px（11.5px）
 * - chatBanner 32 字 ≈ 342px / 容器 908px（12px）
 * - chatCapsule 26 字 ≈ 266px / 容器 386px（11.8px）
 * - sceneKv 32 字 ≈ 350px / 容器 ≈ 536px（13px，随扩展上下文渲染）
 * - usageTable 24 字 ≈ 221px / 容器 529px（13px）
 * - overlayPanel 18 字 ≈ 252px / 容器 ≈ 260px（桌宠侧栏标题，14px）
 * 字符上限只负责观感统一，真正的溢出兜底仍是 CSS 省略号。
 */
export const COURSE_NAME_MAX = {
  libraryRow: 30,
  libraryDetail: 24,
  achievementHead: 26,
  channelNotice: 30,
  chatContext: 28,
  chatBanner: 32,
  chatCapsule: 26,
  sceneKv: 32,
  usageTable: 24,
  overlayPanel: 18
} as const;

export function truncateCourseName(name: string, max: number): string {
  const full = String(name ?? '').trim();
  const chars = Array.from(full);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : full;
}

type Tip = { left: number; top: number; above: boolean };

/**
 * 课程名统一展示：超出字符上限时截断并加「…」，同时保留 CSS 省略号兜底；
 * 悬停 180ms 后显示完整名浮层（300px 定宽自动换行），
 * 靠右时向左收边、上方空间不足时翻转到下方，移出 100ms 后再隐藏以消除抖动。
 */
export function CourseName({
  name,
  max,
  className = ''
}: {
  name: string;
  max: number;
  className?: string;
}) {
  const full = String(name ?? '').trim();
  const text = truncateCourseName(full, max);
  const truncated = text !== full;
  const ref = useRef<HTMLSpanElement | null>(null);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  const clearShow = () => {
    if (showTimer.current != null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  };
  const clearHide = () => {
    if (hideTimer.current != null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };

  useEffect(() => () => {
    clearShow();
    clearHide();
  }, []);

  useEffect(() => {
    if (!tip) return () => {};
    const dismiss = () => setTip(null);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [tip]);

  const place = () => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 8 - width));
    const above = rect.top > 96;
    setTip({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  };

  return (
    <>
      <span
        ref={ref}
        className={`cc-name${truncated ? ' is-cut' : ''}${className ? ` ${className}` : ''}`}
        tabIndex={truncated ? 0 : undefined}
        onMouseEnter={() => {
          if (!truncated) return;
          clearHide();
          if (showTimer.current != null) return;
          showTimer.current = window.setTimeout(() => {
            showTimer.current = null;
            place();
          }, 180);
        }}
        onMouseLeave={() => {
          clearShow();
          if (!truncated) return;
          clearHide();
          hideTimer.current = window.setTimeout(() => {
            hideTimer.current = null;
            setTip(null);
          }, 100);
        }}
        onFocus={() => {
          if (!truncated) return;
          clearHide();
          place();
        }}
        onBlur={() => {
          clearShow();
          setTip(null);
        }}
      >
        {text}
      </span>
      {tip
        ? createPortal(
            <div
              className={`cc-name-tip${tip.above ? ' is-above' : ''}`}
              style={{ left: tip.left, top: tip.top }}
              role="tooltip"
            >
              {full}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
