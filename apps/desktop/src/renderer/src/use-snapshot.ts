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

export function formatTime(seconds?: number) {
  if (!seconds || seconds < 0) return '00:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}
