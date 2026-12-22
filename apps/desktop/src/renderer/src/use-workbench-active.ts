import { useEffect, useState } from 'react';

/**
 * 工作台窗口当前是否处于需要继续渲染的状态。
 * 以主进程状态为准：show / hide / minimize / restore / 锁屏 / 休眠都会推送，
 * 主进程通过 isVisible() + isMinimized() + 电源挂起标记计算，避免 Electron
 * 在某些 Windows 最小化/恢复路径下 document.visibilityState 滞后的影响。
 */
export function useWorkbenchActive(): boolean {
  const [active, setActive] = useState(true);

  useEffect(() => {
    let mounted = true;
    const apply = (value: boolean) => {
      if (mounted) setActive(Boolean(value));
    };
    const off = window.cc.onWorkbenchActive?.(apply);
    void window.cc
      .workbenchActive?.()
      .then((value) => {
        if (typeof value === 'boolean') apply(value);
      })
      .catch(() => {});
    return () => {
      mounted = false;
      off?.();
    };
  }, []);

  return active;
}