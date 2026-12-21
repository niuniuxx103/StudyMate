import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InferBoard,
  InferCombineResponse,
  InferHintResponse,
  InferNode,
  InferRarity,
  InferResult,
  InferRoundLevel,
  InferSourceResponse
} from '../inference/types';
import { normalizeBoard } from './board';
import { pairKey, rarityOf } from './meta';
import { DEAL_SIZE, DUR } from './motion';

export type CardPhase =
  | 'dealing'
  | 'idle'
  | 'placing'
  | 'fusing'
  | 'success'
  | 'fail'
  | 'roundEnd'
  | 'done'
  | 'settled';

export type RoundReason = 'round' | 'final' | 'stamina';

/** 一轮结束时给收口面板的数据快照；final = 本轮是最后一轮，stamina = 体力耗尽结算。 */
export type RoundSummary = {
  roundIndex: number;
  roundTotal: number;
  reason: RoundReason;
  final: boolean;
  requiredDone: number;
  requiredTotal: number;
  discovered: number;
  total: number;
  score: number | null;
  wrongCount: number;
  stamina: number;
  staminaMax: number;
  silver: InferRoundLevel;
  gold: InferRoundLevel;
  rainbow: InferRoundLevel;
  cards: Array<{ key: string; text: string }>;
};

function levelsOf(board: InferBoard) {
  if (board.levels) return board.levels;
  const done = { silver: 0, gold: 0, rainbow: 0 };
  for (const node of board.nodes) {
    if (node.state !== 'derived' || node.broken) continue;
    const depth = Number(node.depth) || 0;
    if (depth >= 3) done.rainbow += 1;
    else if (depth === 2) done.gold += 1;
    else if (depth === 1) done.silver += 1;
  }
  return {
    silver: { done: done.silver, total: 4 },
    gold: { done: done.gold, total: 2 },
    rainbow: { done: done.rainbow, total: 1 }
  };
}

function summarizeRound(
  board: InferBoard,
  reason: RoundReason,
  score: number | null,
  final: boolean
): RoundSummary {
  const levels = levelsOf(board);
  return {
    roundIndex: board.roundIndex,
    roundTotal: board.roundTotal,
    reason,
    final,
    requiredDone: board.requiredDone,
    requiredTotal: board.requiredTotal,
    discovered: board.discovered,
    total: board.total,
    score,
    wrongCount: board.wrongCount,
    stamina: board.stamina,
    staminaMax: board.staminaMax,
    silver: levels.silver,
    gold: levels.gold,
    rainbow: levels.rainbow,
    cards: (board.chain || [])
      .filter((row) => Number(row.roundIndex) === board.roundIndex)
      .map((row) => ({ key: String(row.key), text: row.text }))
  };
}

export type CardOutcome = {
  kind: InferResult;
  tone: 'ok' | 'note' | 'warn' | 'error';
  message: string;
  nearMiss?: boolean;
  keys: string[];
  resultKey?: string | null;
  brokenKey?: string | null;
  rarity?: InferRarity;
  staminaDelta?: number;
  ended?: boolean;
};

const STRUCTURAL = new Set<InferResult>(['dup', 'self', 'blocked']);
const TRANSPORT = '网络或本机服务暂时不可用，卡牌已退回手牌。';

function sortedNodes(nodes: InferNode[]) {
  return [...nodes].sort((a, b) => a.slot - b.slot || a.key.localeCompare(b.key));
}

/** 还没有被消耗的给定卡（普卡 / 干扰卡 / 断链卡）与已产出的合成卡。 */
/**
 * 首批手牌：已产出的合成卡与断链卡优先保留（刷新不能丢结果），
 * 再用之前打过、未被消耗的给定卡补齐，最后按槽位补满 6 张。
 */
function splitInitial(board: InferBoard) {
  const derived = sortedNodes(board.nodes.filter((node) => node.state === 'derived'));
  const broken = sortedNodes(board.nodes.filter((node) => node.broken && node.state !== 'derived'));
  const given = sortedNodes(board.nodes.filter((node) => node.state === 'raw' && !node.broken));
  const attempted = new Set(board.attemptedKeys || []);
  const kept = [...derived, ...broken].map((node) => node.key);
  const room = Math.max(0, DEAL_SIZE - kept.length);
  const preferred = [
    ...given.filter((node) => attempted.has(node.key)),
    ...given.filter((node) => !attempted.has(node.key))
  ];
  return [...preferred.slice(0, room).map((node) => node.key), ...kept].slice(0, DEAL_SIZE);
}

/** 牌库：还没进过手牌、也没被消耗的给定卡。 */
function deckOf(board: InferBoard, hand: string[]) {
  const inHand = new Set(hand);
  return sortedNodes(board.nodes.filter((node) => node.state === 'raw' && !inHand.has(node.key))).map(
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
  const initialHand = useMemo(() => splitInitial(initial), [initial]);
  const [board, setBoard] = useState<InferBoard>(initial);
  const [dealt, setDealt] = useState<string[]>(initialHand);
  const [deal, setDeal] = useState<{ token: number; keys: string[] }>({ token: 1, keys: initialHand });
  const [slots, setSlots] = useState<[string | null, string | null]>([null, null]);
  const [phase, setPhase] = useState<CardPhase>(initial.ended ? 'settled' : 'dealing');
  const [outcome, setOutcome] = useState<CardOutcome | null>(null);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const [successToken, setSuccessToken] = useState(0);
  const [focus, setFocus] = useState(() => Math.floor((Math.min(initialHand.length, DEAL_SIZE) - 1) / 2));
  const [hint, setHint] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [roundEnd, setRoundEnd] = useState<RoundSummary | null>(() =>
    initial.ended ? summarizeRound(initial, 'stamina', initial.score ?? null, false) : null
  );
  const [loadingNext, setLoadingNext] = useState(false);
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
  /** roundAdvanced 时 core 给的下一轮台面；为空说明下一轮还没生成，需要再取一次。 */
  const nextBoardRef = useRef<InferBoard | null>(null);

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

  const hand = useMemo(() => {
    const alive2 = new Set(dealt);
    return dealt.filter((key) => {
      const node = board.nodes.find((item) => item.key === key);
      return Boolean(node) && alive2.has(key) && node!.state !== 'used';
    });
  }, [board, dealt]);
  const fanKeys = useMemo(
    () => hand.filter((key) => key !== slots[0] && key !== slots[1] && key !== resultKey),
    [hand, slots, resultKey]
  );
  const undealt = useMemo(() => deckOf(board, hand), [board, hand]);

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

  /** 从牌库补牌：一次补到 6 张（牌库最多 4 张），桌面永远不超过 6 张。 */
  const draw = useCallback((nextBoard: InferBoard, currentHand: string[], max = DEAL_SIZE) => {
    const room = Math.max(0, max - currentHand.length);
    if (!room) return currentHand;
    const extra = deckOf(nextBoard, currentHand).slice(0, room);
    if (!extra.length) return currentHand;
    setDeal((prev) => ({ token: prev.token + 1, keys: extra }));
    return [...currentHand, ...extra];
  }, []);

  /** 补牌条件：手牌打空、手牌所有组合都试过、或连续两次落空。 */
  const maybeDeal = useCallback(
    (nextBoard: InferBoard | null, currentHand: string[]) => {
      const target = nextBoard || board;
      const left = deckOf(target, currentHand);
      if (!left.length) return;
      const keys = currentHand.filter((key) => {
        const node = target.nodes.find((item) => item.key === key);
        return Boolean(node) && node!.state !== 'used';
      });
      if (!keys.length) {
        setDealt(draw(target, currentHand));
        return;
      }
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
      setDealt(draw(target, currentHand));
      failStreak.current = 0;
    },
    [board, draw]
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
    if (phase === 'success' || phase === 'fusing' || phase === 'done' || phase === 'settled') return;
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

  /** 单张撤回：点击已落位的卡牌，把这张牌收回手牌；另一张保留并自动补到左槽。合成开始后不可撤回。 */
  const withdraw = useCallback(
    (key: string) => {
      if (phase !== 'idle' && phase !== 'placing') return;
      if (slots[0] !== key && slots[1] !== key) return;
      if (failTimer.current) {
        clearTimeout(failTimer.current);
        failTimer.current = null;
      }
      if (outcomeTimer.current) {
        clearTimeout(outcomeTimer.current);
        outcomeTimer.current = null;
      }
      setSlots((prev) => {
        const rest = prev.filter((item): item is string => Boolean(item) && item !== key);
        return [rest[0] ?? null, rest[1] ?? null];
      });
      setOutcome(null);
      setPhase('idle');
    },
    [phase, slots]
  );

  const applyRound = useCallback((next: InferBoard) => {
    const first = splitInitial(next);
    setDealt(first);
    setDeal((prev) => ({ token: prev.token + 1, keys: first }));
    setBoard(next);
    setSlots([null, null]);
    setResultKey(null);
    setOutcome(null);
    setRoundEnd(next.ended ? summarizeRound(next, 'stamina', next.score ?? null, false) : null);
    nextBoardRef.current = null;
    setFocus(Math.floor((Math.min(first.length, DEAL_SIZE) - 1) / 2));
    tried.current.clear();
    failStreak.current = 0;
    setPhase(next.ended ? 'settled' : 'dealing');
  }, []);

  /**
   * 「下一轮 / 重新载入」：优先用 core 上一次回传的台面；
   * 为空就再取一次任务（core 会在 reviewTaskGet 里补生成本轮配方），
   * 还是为空说明这轮没有可用线索，交回父级让它切到经典线索盘。
   */
  const startNext = useCallback(async () => {
    if (loadingNext) return;
    setLoadingNext(true);
    try {
      let next = nextBoardRef.current && nextBoardRef.current.nodes.length ? nextBoardRef.current : null;
      if (!next) {
        const res = await window.cc.reviewTaskGet({ taskId });
        const boardNext = res?.infer as InferBoard | undefined;
        next = boardNext && Array.isArray(boardNext.nodes) && boardNext.nodes.length ? boardNext : null;
      }
      if (!alive.current) return;
      if (!next) {
        onDone('这一轮没有可用线索，已切回线索盘');
        return;
      }
      applyRound(next);
      setFlash(`第 ${Math.min(next.roundIndex + 1, next.roundTotal)} 轮 · 新一手牌`);
      later(() => setFlash(null), 1700);
    } catch {
      if (alive.current) {
        setFlash('下一轮没取到，检查本机服务后点「重新载入」');
        later(() => setFlash(null), 2400);
      }
    } finally {
      if (alive.current) setLoadingNext(false);
    }
  }, [applyRound, later, loadingNext, onDone, taskId]);

  /** 重开本轮：core 重置牌堆与体力，回来重新发牌。 */
  const restart = useCallback(async () => {
    if (loadingNext) return;
    setLoadingNext(true);
    try {
      const res = await window.cc.reviewInferRestart({ taskId });
      const next = normalizeBoard(res);
      if (!alive.current) return;
      if (!next) {
        setFlash(res?.message || '重开失败，请稍后再试');
        later(() => setFlash(null), 2400);
        return;
      }
      applyRound(next);
      setFlash('本轮已重开：牌堆与体力回到初始状态');
      later(() => setFlash(null), 1800);
    } catch {
      if (alive.current) {
        setFlash('重开失败，检查本机服务后再试');
        later(() => setFlash(null), 2400);
      }
    } finally {
      if (alive.current) setLoadingNext(false);
    }
  }, [applyRound, later, loadingNext, taskId]);

  /** 最后一轮收口：交回父级刷新轮次，回到复习流程。 */
  const finishTask = useCallback(() => {
    if (!doneRef.current) return;
    doneRef.current = false;
    onDone('卡牌合成完成');
  }, [onDone]);

  /** 断链卡免费弃置：不扣体力，弃置后从牌库补 1 张。 */
  const discard = useCallback(
    async (key: string) => {
      if (phase === 'fusing' || phase === 'success' || phase === 'settled') return;
      try {
        const res = await window.cc.reviewInferDiscard({ taskId, key });
        const next = normalizeBoard(res);
        if (!alive.current) return;
        if (!next || !res?.ok) {
          setFlash(res?.message || '弃置失败，请稍后再试');
          later(() => setFlash(null), 2200);
          return;
        }
        setBoard(next);
        const remaining = dealt.filter((item) => item !== key);
        setDealt(draw(next, remaining));
        setSlots(([left, right]) => [left === key ? null : left, right === key ? null : right]);
        setOutcome(null);
        setPhase('idle');
        setFlash(res.message || '断链卡已弃置，不消耗体力');
        later(() => setFlash(null), 1800);
      } catch {
        if (alive.current) {
          setFlash('弃置失败，检查本机服务后再试');
          later(() => setFlash(null), 2400);
        }
      }
    },
    [dealt, draw, later, phase, taskId]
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
      const completedBoard =
        res.completedBoard && Array.isArray(res.completedBoard.nodes) && res.completedBoard.nodes.length
          ? res.completedBoard
          : null;

      if (kind === 'ok') {
        const nodeA = board.nodes.find((node) => node.key === a);
        const nodeB = board.nodes.find((node) => node.key === b);
        const nextNode = next?.nodes.find((node) => node.key === res.recipeKey) || null;
        const depth = Math.max(Number(nodeA?.depth) || 0, Number(nodeB?.depth) || 0) + 1;
        const rarity = rarityOf(nextNode || ({ depth, final: false } as InferNode));
        failStreak.current = 0;
        tried.current.clear();
        setSuccessToken((value) => value + 1);
        setPhase('success');

        const doneBoard = completedBoard ?? next;
        if (res.taskCompleted && doneBoard) {
          setBoard(doneBoard);
          setResultKey(res.recipeKey ?? null);
          setOutcome({
            kind,
            tone: 'ok',
            message: '整条推理链已经立住',
            keys: [a, b],
            resultKey: res.recipeKey ?? null,
            rarity,
            staminaDelta: res.staminaDelta ?? 0
          });
          // 炫彩出现即本轮结束：先让结论卡落定，再进收口面板。
          setRoundEnd(summarizeRound(doneBoard, 'final', res.score ?? doneBoard.score ?? null, true));
          doneRef.current = true;
          later(() => setPhase('done'), DUR.result);
          return;
        }

        if (res.roundAdvanced && next) {
          const finalRoundBoard = completedBoard ?? board;
          setResultKey(res.recipeKey ?? null);
          setBoard(finalRoundBoard);
          setOutcome({
            kind,
            tone: 'ok',
            message: '本轮合成完成',
            keys: [a, b],
            resultKey: res.recipeKey ?? null,
            rarity,
            staminaDelta: res.staminaDelta ?? 0
          });
          // 本轮收口：core 单独回传含最后一张炫彩的完成台面；next 若仍是空的下一轮，先不切，
          // 等用户点「下一轮」再由 reviewTaskGet 补生成配方，避免落在空白画布上。
          nextBoardRef.current =
            next.nodes.length && next.roundIndex > finalRoundBoard.roundIndex ? next : null;
          setRoundEnd(summarizeRound(finalRoundBoard, 'round', res.score ?? finalRoundBoard.score ?? null, false));
          later(() => setPhase('roundEnd'), DUR.result);
          return;
        }

        if (next) {
          setBoard(next);
          // 合成消耗两张、产出一张；牌库还有牌就补 1 张，手牌保持 6 张。
          const remaining = dealt.filter((key) => key !== a && key !== b);
          const withResult = res.recipeKey ? [...remaining, res.recipeKey] : remaining;
          setDealt(draw(next, withResult));
        }
        setResultKey(res.recipeKey ?? null);
        setOutcome({
          kind,
          tone: 'ok',
          message: res.staminaDelta ? '合成成功，体力 +1' : '',
          keys: [a, b],
          resultKey: res.recipeKey ?? null,
          rarity,
          staminaDelta: res.staminaDelta ?? 0
        });
        later(() => {
          setSlots([null, null]);
          setResultKey(null);
          setOutcome(null);
          setPhase('idle');
          if (next) {
            const keys = next.nodes.filter((node) => node.state === 'derived').map((node) => node.key);
            const index = keys.indexOf(res.recipeKey || '');
            if (index >= 0) setFocus(Math.max(0, index));
          }
        }, DUR.result);
        return;
      }

      if (next) setBoard(next);

      if (kind === 'broken') {
        failStreak.current += 1;
        setOutcome({
          kind,
          tone: 'note',
          message: res.message || '干扰卡变成了断链卡，可以免费弃置。',
          keys: [a, b],
          brokenKey: res.brokenKey ?? null
        });
        setPhase('fail');
        failTimer.current = setTimeout(() => {
          if (!alive.current) return;
          failTimer.current = null;
          setSlots([null, null]);
          setPhase('idle');
          maybeDeal(next, hand);
        }, DUR.fail);
        outcomeTimer.current = setTimeout(() => {
          if (alive.current) setOutcome(null);
        }, DUR.reason);
        return;
      }

      if (res.ended && next) {
        // 体力扣到 0：当轮立即结束，不再回血，进结算面板。
        setRoundEnd(summarizeRound(next, 'stamina', res.score ?? next.score ?? null, false));
        setOutcome({
          kind,
          tone: 'warn',
          message: res.message || '体力耗尽，本轮结束。',
          nearMiss: res.nearMiss,
          keys: [a, b],
          staminaDelta: res.staminaDelta ?? -1,
          ended: true
        });
        setSlots([null, null]);
        setPhase('settled');
        return;
      }

      const tone = STRUCTURAL.has(kind) ? 'note' : 'warn';
      if (!STRUCTURAL.has(kind)) failStreak.current += 1;
      setOutcome({
        kind,
        tone,
        message: res.message || '这一步还不成立',
        nearMiss: res.nearMiss,
        keys: [a, b],
        staminaDelta: res.staminaDelta ?? 0
      });
      setPhase('fail');
      failTimer.current = setTimeout(() => {
        if (!alive.current) return;
        failTimer.current = null;
        setSlots([null, null]);
        setPhase('idle');
        maybeDeal(next, hand);
      }, DUR.fail);
      outcomeTimer.current = setTimeout(() => {
        if (alive.current) setOutcome(null);
      }, DUR.reason);
    },
    [board, dealt, draw, hand, later, maybeDeal, taskId]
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
      if (phase === 'fusing' || phase === 'success' || phase === 'settled') return;
      try {
        const res: InferHintResponse = await window.cc.reviewInferHint({ taskId, level });
        const next = normalizeBoard(res);
        if (next) {
          setBoard(next);
          if (next.ended) {
            setRoundEnd(summarizeRound(next, 'stamina', next.score ?? null, false));
            setSlots([null, null]);
            setOutcome(null);
            setPhase('settled');
          }
        }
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
    roundEnd,
    loadingNext,
    hint,
    flash,
    source,
    busy:
      phase === 'fusing' ||
      phase === 'success' ||
      phase === 'done' ||
      phase === 'roundEnd' ||
      phase === 'settled',
    play,
    returnCards,
    withdraw,
    startNext,
    restart,
    finishTask,
    discard,
    useHint,
    openSource,
    closeSource,
    dismissHint
  };
}
