import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InferBoard,
  InferCombineResponse,
  InferHintResponse,
  InferNode,
  InferRarity,
  InferResult,
  InferSourceResponse
} from '../inference/types';
import { normalizeBoard } from './board';
import { pairKey, rarityOf } from './meta';
import { DEAL_BATCH, DEAL_SIZE, DUR } from './motion';

export type CardPhase = 'dealing' | 'idle' | 'placing' | 'fusing' | 'success' | 'fail' | 'done';

export type CardOutcome = {
  kind: InferResult;
  tone: 'ok' | 'note' | 'warn' | 'error';
  message: string;
  nearMiss?: boolean;
  keys: string[];
  resultKey?: string | null;
  rarity?: InferRarity;
  staminaDelta?: number;
  refilled?: boolean;
};

const STRUCTURAL = new Set<InferResult>(['dup', 'self', 'blocked']);
const TRANSPORT = '网络或本机服务暂时不可用，卡牌已退回手牌。';

function sortedNodes(nodes: InferNode[]) {
  return [...nodes].sort((a, b) => a.slot - b.slot || a.key.localeCompare(b.key));
}

function givenOf(board: InferBoard) {
  return sortedNodes(board.nodes.filter((node) => node.state !== 'derived'));
}

function splitInitial(board: InferBoard) {
  const given = givenOf(board);
  const rest = new Set(board.attemptedKeys || []);
  const first = given.slice(0, DEAL_SIZE).map((node) => node.key);
  // 重进页面时，之前补到手并打过牌的卡要留在手牌里，不能等下一次补牌才回来。
  const kept = given
    .filter((node) => rest.has(node.key) && !first.includes(node.key))
    .map((node) => node.key);
  return [...first, ...kept];
}

function handOf(board: InferBoard, dealt: string[]) {
  const dealtSet = new Set(dealt);
  return sortedNodes(board.nodes.filter((node) => node.state === 'derived' || dealtSet.has(node.key))).map(
    (node) => node.key
  );
}

export function useCardGame({
  taskId,
  initial,
  onDone
}: {
  taskId: number;
  initial: InferBoard;
  onDone: (message: string) => void;
}) {
  const initialDealt = useMemo(() => splitInitial(initial), [initial]);
  const [board, setBoard] = useState<InferBoard>(initial);
  const [dealt, setDealt] = useState<string[]>(initialDealt);
  const [deal, setDeal] = useState<{ token: number; keys: string[] }>({ token: 1, keys: initialDealt });
  const [slots, setSlots] = useState<[string | null, string | null]>([null, null]);
  const [phase, setPhase] = useState<CardPhase>('dealing');
  const [outcome, setOutcome] = useState<CardOutcome | null>(null);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const [successToken, setSuccessToken] = useState(0);
  const [focus, setFocus] = useState(() => Math.floor((Math.min(initialDealt.length, DEAL_SIZE) - 1) / 2));
  const [hint, setHint] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [source, setSource] = useState<{ open: boolean; loading: boolean; data: InferSourceResponse | null }>({
    open: false,
    loading: false,
    data: null
  });

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const alive = useRef(true);
  const tried = useRef(new Set<string>());
  const failStreak = useRef(0);
  const failTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outcomeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doneRef = useRef(false);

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
      if (failTimer.current) clearTimeout(failTimer.current);
      if (outcomeTimer.current) clearTimeout(outcomeTimer.current);
    };
  }, []);

  const hand = useMemo(() => handOf(board, dealt), [board, dealt]);
  const fanKeys = useMemo(
    () => hand.filter((key) => key !== slots[0] && key !== slots[1] && key !== resultKey),
    [hand, slots, resultKey]
  );
  const undealt = useMemo(() => {
    const dealtSet = new Set(dealt);
    return givenOf(board)
      .filter((node) => !dealtSet.has(node.key))
      .map((node) => node.key);
  }, [board, dealt]);

  /** 焦点始终落在可见的扇形牌列里，两侧切换不会越界。 */
  useEffect(() => {
    setFocus((value) => Math.min(Math.max(0, value), Math.max(0, fanKeys.length - 1)));
  }, [fanKeys.length]);

  /** 发牌动画结束后才允许操作。 */
  useEffect(() => {
    if (phase !== 'dealing') return;
    const wait = DUR.deal + deal.keys.length * DUR.dealStagger + 60;
    const id = setTimeout(() => {
      if (alive.current) setPhase((current) => (current === 'dealing' ? 'idle' : current));
    }, wait);
    return () => clearTimeout(id);
  }, [phase, deal.token, deal.keys.length]);

  const dealBatch = useCallback(
    (nextBoard: InferBoard, currentDealt: string[]) => {
      const dealtSet = new Set(currentDealt);
      const batch = givenOf(nextBoard)
        .filter((node) => !dealtSet.has(node.key))
        .slice(0, DEAL_BATCH)
        .map((node) => node.key);
      if (!batch.length) return false;
      setDealt((prev) => [...prev, ...batch]);
      setDeal((prev) => ({ token: prev.token + 1, keys: batch }));
      failStreak.current = 0;
      return true;
    },
    []
  );

  /** 发下一批：手牌里所有组合都试过，或连续两次判断落空。 */
  const maybeDeal = useCallback(
    (nextBoard: InferBoard | null, currentDealt: string[]) => {
      const target = nextBoard || board;
      const left = givenOf(target).filter((node) => !new Set(currentDealt).has(node.key));
      if (!left.length) return;
      const keys = handOf(target, currentDealt);
      let allTried = keys.length >= 2;
      for (let i = 0; i < keys.length && allTried; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          if (!tried.current.has(pairKey(keys[i], keys[j]))) {
            allTried = false;
            break;
          }
        }
      }
      if (!allTried && failStreak.current < 2) return;
      dealBatch(target, currentDealt);
    },
    [board, dealBatch]
  );

  const play = useCallback(
    (key: string) => {
      if (phase !== 'idle' && phase !== 'placing') return;
      if (!hand.includes(key)) return;
      if (slots[0] === key || slots[1] === key) return;
      setOutcome(null);
      setHint(null);
      setSlots((prev) => {
        if (prev[0] == null) return [key, null];
        if (prev[1] == null) return [prev[0], key];
        return prev;
      });
      setPhase('placing');
    },
    [hand, phase, slots]
  );

  const returnCards = useCallback(() => {
    if (phase === 'success' || phase === 'fusing' || phase === 'done') return;
    if (!slots[0] && !slots[1]) return;
    if (failTimer.current) {
      clearTimeout(failTimer.current);
      failTimer.current = null;
    }
    if (outcomeTimer.current) {
      clearTimeout(outcomeTimer.current);
      outcomeTimer.current = null;
    }
    setSlots([null, null]);
    setOutcome(null);
    setPhase('idle');
  }, [phase, slots]);

  const applyRound = useCallback(
    (next: InferBoard) => {
      const first = splitInitial(next);
      setDealt(first);
      setDeal((prev) => ({ token: prev.token + 1, keys: first }));
      setBoard(next);
      setSlots([null, null]);
      setResultKey(null);
      setOutcome(null);
      setFocus(Math.floor((Math.min(first.length, DEAL_SIZE) - 1) / 2));
      tried.current.clear();
      failStreak.current = 0;
      setPhase('dealing');
    },
    []
  );

  const runCombine = useCallback(
    async (a: string, b: string) => {
      if (outcomeTimer.current) {
        clearTimeout(outcomeTimer.current);
        outcomeTimer.current = null;
      }
      if (failTimer.current) {
        clearTimeout(failTimer.current);
        failTimer.current = null;
      }
      setPhase('fusing');
      setOutcome(null);
      tried.current.add(pairKey(a, b));
      let res: InferCombineResponse;
      try {
        res = await window.cc.reviewInferCombine({ taskId, a, b });
      } catch {
        if (!alive.current) return;
        setOutcome({ kind: 'softfail', tone: 'error', message: TRANSPORT, keys: [a, b] });
        setPhase('fail');
        failTimer.current = setTimeout(() => {
          if (!alive.current) return;
          failTimer.current = null;
          setSlots([null, null]);
          setPhase('idle');
        }, DUR.fail);
        outcomeTimer.current = setTimeout(() => {
          if (alive.current) setOutcome(null);
        }, DUR.reason);
        return;
      }
      if (!alive.current) return;
      if (!res?.ok) {
        setOutcome({ kind: 'softfail', tone: 'error', message: res?.message || TRANSPORT, keys: [a, b] });
        setPhase('fail');
        failTimer.current = setTimeout(() => {
          if (!alive.current) return;
          failTimer.current = null;
          setSlots([null, null]);
          setPhase('idle');
        }, DUR.fail);
        outcomeTimer.current = setTimeout(() => {
          if (alive.current) setOutcome(null);
        }, DUR.reason);
        return;
      }

      const next = normalizeBoard(res);
      const kind = (res.result || 'ok') as InferResult;

      if (kind === 'ok') {
        const nodeA = board.nodes.find((node) => node.key === a);
        const nodeB = board.nodes.find((node) => node.key === b);
        const nextNode = next?.nodes.find((node) => node.key === res.recipeKey) || null;
        const depth = Math.max(Number(nodeA?.depth) || 0, Number(nodeB?.depth) || 0) + 1;
        const rarity = rarityOf(nextNode || ({ depth, final: false } as InferNode));
        failStreak.current = 0;
        setSuccessToken((value) => value + 1);
        setPhase('success');

        if (res.taskCompleted) {
          if (next) setBoard(next);
          setResultKey(res.recipeKey ?? null);
          setOutcome({
            kind,
            tone: 'ok',
            message: '推理链已全部成立',
            keys: [a, b],
            resultKey: res.recipeKey ?? null,
            rarity,
            staminaDelta: 1
          });
          if (!doneRef.current) {
            doneRef.current = true;
            later(() => onDone('卡牌合成完成'), DUR.done);
          }
          return;
        }

        if (res.roundAdvanced) {
          setResultKey(null);
          setOutcome({ kind, tone: 'ok', message: '本轮合成完成', keys: [a, b], resultKey: null, rarity, staminaDelta: 1 });
          later(() => {
            if (!next) return;
            applyRound(next);
            setFlash(`第 ${Math.min(next.roundIndex + 1, next.roundTotal)} 轮完成 · 思路推进`);
            later(() => setFlash(null), 1700);
          }, DUR.result);
          return;
        }

        if (next) setBoard(next);
        setResultKey(res.recipeKey ?? null);
        setOutcome({
          kind,
          tone: 'ok',
          message: '',
          keys: [a, b],
          resultKey: res.recipeKey ?? null,
          rarity,
          staminaDelta: 1
        });
        later(() => {
          setSlots([null, null]);
          setResultKey(null);
          setOutcome(null);
          setPhase('idle');
          if (next) {
            const keys = handOf(next, dealt);
            const index = keys.indexOf(res.recipeKey || '');
            if (index >= 0) setFocus(index);
            maybeDeal(next, dealt);
          }
        }, DUR.result);
        return;
      }

      if (next) setBoard(next);
      failStreak.current += 1;
      const tone = STRUCTURAL.has(kind) ? 'note' : 'warn';
      setOutcome({
        kind,
        tone,
        message: res.message || '这一步还不成立',
        nearMiss: res.nearMiss,
        keys: [a, b],
        staminaDelta: res.staminaDelta,
        refilled: res.refilled
      });
      setPhase('fail');
      failTimer.current = setTimeout(() => {
        if (!alive.current) return;
        failTimer.current = null;
        setSlots([null, null]);
        setPhase('idle');
        maybeDeal(next, dealt);
      }, DUR.fail);
      outcomeTimer.current = setTimeout(() => {
        if (alive.current) setOutcome(null);
      }, DUR.reason);
    },
    [applyRound, board, dealt, later, maybeDeal, onDone, taskId]
  );

  /** 两张牌落位后自动合成：第二张的移动过程走完再判定。 */
  useEffect(() => {
    if (phase !== 'placing' && phase !== 'idle') return;
    if (!slots[0] || !slots[1]) {
      if (phase === 'placing') {
        const id = setTimeout(() => {
          if (alive.current) setPhase((current) => (current === 'placing' ? 'idle' : current));
        }, DUR.fly);
        return () => clearTimeout(id);
      }
      return;
    }
    const id = setTimeout(() => {
      if (alive.current) void runCombine(slots[0]!, slots[1]!);
    }, DUR.fuse);
    return () => clearTimeout(id);
    // 只由「两张牌都落位」触发，runCombine 通过闭包取最新台面。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, phase]);

  const useHint = useCallback(
    async (level: 1 | 2 | 3) => {
      if (phase === 'fusing' || phase === 'success') return;
      try {
        const res: InferHintResponse = await window.cc.reviewInferHint({ taskId, level });
        const next = normalizeBoard(res);
        if (next) setBoard(next);
        setHint(res?.ok ? res.hint || '' : res?.message || '提示暂时不可用');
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
  const dismissHint = useCallback(() => setHint(null), []);

  return {
    board,
    hand,
    fanKeys,
    undealt,
    slots,
    phase,
    outcome,
    resultKey,
    successToken,
    focus,
    setFocus,
    deal,
    hint,
    flash,
    source,
    busy: phase === 'fusing' || phase === 'success' || phase === 'done',
    play,
    returnCards,
    useHint,
    openSource,
    closeSource,
    dismissHint
  };
}
