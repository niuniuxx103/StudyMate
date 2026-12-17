import { useCallback, useEffect, useRef, useState } from 'react';
import { COMMIT_LOCK_MS, REASON_HOLD_MS, SUCCESS_MS, DUR } from './motion';
import type { InferBoard, InferCombineResponse, InferHintResponse, InferResult, InferSourceResponse } from './types';

type Phase = 'boot' | 'idle' | 'committing' | 'settling';

export type InferOutcome = {
  kind: InferResult;
  message: string;
  nearMiss?: boolean;
  recipeKey?: string | null;
  /** 失败原因要落在哪些卡上；softfail 没有具体卡，交给合成槽播报。 */
  keys: string[];
};

function boardOf(source: Partial<InferBoard> | null | undefined): InferBoard | null {
  if (!source || !Array.isArray(source.nodes)) return null;
  return {
    roundIndex: Number(source.roundIndex) || 0,
    roundTotal: Math.max(1, Number(source.roundTotal) || 1),
    nodes: source.nodes,
    edges: Array.isArray(source.edges) ? source.edges : [],
    stamina: Number(source.stamina ?? 5),
    staminaMax: Math.max(1, Number(source.staminaMax) || 5),
    hintsUsed: Number(source.hintsUsed) || 0,
    wrongCount: Number(source.wrongCount) || 0,
    lastHintAt: source.lastHintAt == null ? null : Number(source.lastHintAt),
    score: source.score == null ? null : Number(source.score),
    discovered: Number(source.discovered) || 0,
    total: Number(source.total) || 0,
    requiredTotal: Number(source.requiredTotal) || 0,
    requiredDone: Number(source.requiredDone) || 0,
    roundDone: Boolean(source.roundDone),
    chain: Array.isArray(source.chain) ? source.chain : []
  };
}

export function useInferenceBoard({
  taskId,
  initial,
  onDone
}: {
  taskId: number;
  initial: InferBoard;
  onDone: (message: string) => void;
}) {
  const [board, setBoard] = useState<InferBoard>(initial);
  const [phase, setPhase] = useState<Phase>('idle');
  const [selected, setSelected] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<InferOutcome | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [successToken, setSuccessToken] = useState(0);
  const [source, setSource] = useState<{ open: boolean; loading: boolean; data: InferSourceResponse | null }>({
    open: false,
    loading: false,
    data: null
  });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const alive = useRef(true);

  const later = useCallback((fn: () => void, delay: number) => {
    const id = setTimeout(() => {
      if (alive.current) fn();
    }, delay);
    timers.current.push(id);
    return id;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await window.cc.reviewTaskGet({ taskId });
      const next = boardOf(res?.infer);
      if (next) setBoard(next);
    } catch {
      /* 保留当前盘面 */
    }
  }, [taskId]);

  const toggle = useCallback(
    (key: string) => {
      if (phase !== 'idle') return;
      setHint(null);
      setSelected((prev) => {
        if (prev.includes(key)) return prev.filter((item) => item !== key);
        if (prev.length >= 2) return [key];
        return [...prev, key];
      });
    },
    [phase]
  );

  const clearSelection = useCallback(() => setSelected([]), []);

  /** 拖拽入槽：按槽位放置，保留另一槽；同一张卡落在另一槽时两槽互换。 */
  const placeInSlot = useCallback((slotIndex: number, key: string) => {
    setSelected((prev) => {
      const next = [...prev];
      const current = next[slotIndex];
      if (current === key) return prev;
      const other = next[1 - slotIndex];
      if (other === key) {
        next[slotIndex] = key;
        next[1 - slotIndex] = current;
        return next.filter(Boolean);
      }
      next[slotIndex] = key;
      return next.filter(Boolean).slice(0, 2);
    });
    setHint(null);
  }, []);

  const combine = useCallback(async () => {
    if (phase !== 'idle' || selected.length !== 2) return;
    setPhase('committing');
    setOutcome(null);
    setHint(null);
    const keysOf = (kind: InferResult): string[] => {
      if (kind === 'ok' || kind === 'softfail') return [];
      if (kind === 'foreign') {
        const foreign = selected.filter(
          (key) => board.nodes.find((node) => node.key === key)?.kind === 'distractor'
        );
        return foreign.length ? foreign : selected;
      }
      return Array.from(new Set(selected));
    };
    try {
      const res: InferCombineResponse = await window.cc.reviewInferCombine({
        taskId,
        a: selected[0],
        b: selected[1]
      });
      if (!res?.ok) {
        setOutcome({ kind: 'softfail', message: res?.message || '合成失败，请重试', keys: [] });
        setPhase('idle');
        return;
      }
      const next = boardOf(res);
      if (next) setBoard(next);
      const kind = (res.result || 'ok') as InferResult;
      setOutcome({
        kind,
        message: res.message || '',
        nearMiss: res.nearMiss,
        recipeKey: res.recipeKey ?? null,
        keys: keysOf(kind)
      });
      if (kind === 'ok') {
        setPhase('settling');
        setSuccessToken((value) => value + 1);
        later(() => {
          setSelected([]);
          setPhase('idle');
          setOutcome((prev) => (prev && prev.kind === 'ok' ? null : prev));
        }, SUCCESS_MS);
        if (res.taskCompleted) {
          later(() => {
            setFlash('推理链已全部成立');
            later(() => {
              setFlash(null);
              onDone('推理链已全部成立');
            }, DUR.move);
          }, SUCCESS_MS);
        } else if (res.roundAdvanced) {
          later(() => {
            const finished = Math.max(1, next ? next.roundIndex : board.roundIndex + 1);
            setFlash(`第 ${finished} 轮完成 · 思路推进`);
            later(() => {
              void refresh();
              setSelected([]);
              setPhase('idle');
            }, DUR.scene);
            later(() => setFlash(null), DUR.scene + 320);
          }, SUCCESS_MS);
        }
      } else {
        setPhase('settling');
        later(() => setPhase('idle'), COMMIT_LOCK_MS);
        later(() => setOutcome(null), REASON_HOLD_MS);
      }
    } catch (err) {
      setOutcome({ kind: 'softfail', message: String(err), keys: [] });
      setPhase('idle');
    }
  }, [board.nodes, board.roundIndex, later, onDone, phase, refresh, selected, taskId]);

  const useHint = useCallback(
    async (level: 1 | 2 | 3) => {
      if (phase === 'committing') return;
      try {
        const res: InferHintResponse = await window.cc.reviewInferHint({ taskId, level });
        const next = boardOf(res);
        if (next) setBoard(next);
        if (!res?.ok) {
          setHint(res?.message || '提示暂时不可用');
          return;
        }
        setHint(res.hint || '');
      } catch (err) {
        setHint(String(err));
      }
    },
    [phase, taskId]
  );

  const openSource = useCallback(async () => {
    setSource({ open: true, loading: true, data: null });
    try {
      const data: InferSourceResponse = await window.cc.reviewInferSource({ taskId });
      setSource({ open: true, loading: false, data: data?.ok ? data : null });
    } catch {
      setSource({ open: true, loading: false, data: null });
    }
  }, [taskId]);

  const closeSource = useCallback(() => setSource({ open: false, loading: false, data: null }), []);
  const dismissOutcome = useCallback(() => setOutcome(null), []);
  const dismissHint = useCallback(() => setHint(null), []);

  return {
    board,
    phase,
    selected,
    outcome,
    hint,
    flash,
    successToken,
    source,
    busy: phase === 'committing',
    toggle,
    placeInSlot,
    clearSelection,
    combine,
    useHint,
    openSource,
    closeSource,
    dismissOutcome,
    dismissHint,
    refresh
  };
}
