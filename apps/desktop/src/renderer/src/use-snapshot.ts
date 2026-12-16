import { formatTimecode } from '@cc/shared/time';
import { useEffect, useState } from 'react';
import type { Snapshot } from './env';

export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  useEffect(() => {
    let alive = true;
    window.cc.bootstrap().then((value) => {
      if (alive) setSnapshot(value);
    });
    const off = window.cc.onState((value) => {
      if (alive) setSnapshot(value);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  return snapshot;
}

/** 秒 → 时间码；超过 1 小时补小时位，非法值不再拼出 NaN / 16666:39 */
export function formatTime(seconds?: number) {
  if (!seconds || seconds < 0) return '00:00';
  return formatTimecode(seconds * 1000);
}
