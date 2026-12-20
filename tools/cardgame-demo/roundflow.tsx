import { CardGameStage } from '@renderer/review/cardgame/CardGameStage';
import type { InferBoard, InferNode, InferResult } from '@renderer/review/inference/types';
import './demo.css';

/**
 * 收口链路复现台（v35 牌堆规则）：
 * - 每轮固定 10 张普卡：8 张基卡 + 2 张干扰；严格 4 银 → 2 金 → 1 炫彩；
 * - 干扰卡合成出断链卡，可免费弃置；体力扣到 0 当轮结束、不再回血；
 * - 第一轮推进时故意只回一张「下一轮还没生成」的空台面，用来复现线上空白画布。
 */

type Recipe = { key: string; in: [string, string]; text: string; depth: 1 | 2 | 3 };

const TEXT = [
  '双向广搜让起点和终点同时入队，搜索空间从 b^d 压到 b^(d/2)。',
  '两个队列必须交替扩展，否则一边先跑完，深度不再平衡。',
  '用哈希表记录已访问状态，两个方向共用同一份去重记录。',
  '同一状态不能重复入队，否则队列膨胀、复杂度退化。',
  '两端在中间第一次相遇时，拼起来就是最短路径。',
  '相遇判定要覆盖边界层，否则会漏掉最短路径。',
  '路径拼装从相遇点向两侧回溯，得到完整路径。',
  '带权图改用优先队列，普通队列不再够用。',
  '递归写法直观，但把深度压进调用栈。',
  '双向广搜的时间上界是 O(b^(d/2))。'
];

function roundNodes(prefix: string, base: number): InferNode[] {
  return Array.from({ length: 10 }, (_, index) => {
    const key = index < 8 ? `${prefix}b${index + 1}` : `${prefix}d${index - 7}`;
    return {
      key,
      kind: index < 8 ? (index % 3 === 0 ? 'fact' : index % 3 === 1 ? 'condition' : 'claim') : 'distractor',
      text: TEXT[(index + base) % TEXT.length],
      slot: index,
      state: 'raw',
      title: index < 8 ? `基卡 ${index + 1}` : `干扰 ${index - 7}`,
      form: index % 2 === 0 ? 'concept' : 'derivation',
      formAlt: 'code',
      at: 30 + index * 24,
      depth: 0,
      final: false,
      rarity: null
    } as InferNode;
  });
}

function roundRecipes(prefix: string): Recipe[] {
  return [
    { key: `${prefix}r1`, in: [`${prefix}b1`, `${prefix}b2`], text: '两条起点线索合起来，说明双向扩展的动机。', depth: 1 },
    { key: `${prefix}r2`, in: [`${prefix}b3`, `${prefix}b4`], text: '交替扩展与共用去重，是正确性的两个前提。', depth: 1 },
    { key: `${prefix}r3`, in: [`${prefix}b5`, `${prefix}b6`], text: '相遇与边界层判定合起来，才能保证最短路径。', depth: 1 },
    { key: `${prefix}r4`, in: [`${prefix}b7`, `${prefix}b8`], text: '回溯拼装与复杂度上界，共同收束实现细节。', depth: 1 },
    { key: `${prefix}r5`, in: [`${prefix}r1`, `${prefix}r2`], text: '把动机与正确性并成一条主线。', depth: 2 },
    { key: `${prefix}r6`, in: [`${prefix}r3`, `${prefix}r4`], text: '把路径结论与复杂度并成另一条主线。', depth: 2 },
    { key: `${prefix}r7`, in: [`${prefix}r5`, `${prefix}r6`], text: '本节结论：双向广搜用两端交替扩展与共用去重，把最短路径搜索压到 b^(d/2)。', depth: 3 }
  ];
}

const ROUNDS = [
  { prefix: 'a', nodes: roundNodes('a', 0), recipes: roundRecipes('a') },
  { prefix: 'b', nodes: roundNodes('b', 3), recipes: roundRecipes('b') }
];

const params = new URLSearchParams(location.search);
const startStamina = Math.max(0, Math.min(5, Number(params.get('stamina') ?? 5)));

type RoundState = {
  produced: Set<string>;
  derived: InferNode[];
  broken: Set<string>;
  discarded: Set<string>;
  used: Set<string>;
  stamina: number;
  ended: boolean;
};

function makeGame() {
  let round = 0;
  let hints = 0;
  const states: RoundState[] = ROUNDS.map(() => ({
    produced: new Set<string>(),
    derived: [],
    broken: new Set<string>(),
    discarded: new Set<string>(),
    used: new Set<string>(),
    stamina: startStamina,
    ended: startStamina <= 0
  }));

  const ready = (index: number) => ROUNDS[index].recipes.every((item) => states[index].produced.has(item.key));

  const levelsOf = (index: number) => {
    const state = states[index];
    const done = { silver: 0, gold: 0, rainbow: 0 };
    for (const recipe of ROUNDS[index].recipes) {
      if (!state.produced.has(recipe.key)) continue;
      if (recipe.depth === 1) done.silver += 1;
      else if (recipe.depth === 2) done.gold += 1;
      else done.rainbow += 1;
    }
    return {
      silver: { done: done.silver, total: 4 },
      gold: { done: done.gold, total: 2 },
      rainbow: { done: done.rainbow, total: 1 }
    };
  };

  const board = (index = round): InferBoard => {
    const state = states[index];
    const nodes = [...ROUNDS[index].nodes, ...state.derived]
      .filter((node) => !state.discarded.has(node.key))
      .map((node) =>
        state.broken.has(node.key)
          ? { ...node, broken: true }
          : { ...node, state: state.used.has(node.key) ? 'used' : node.state, broken: false }
      );
    const levels = levelsOf(index);
    const readyNow = ready(index);
    return {
      roundIndex: index,
      roundTotal: ROUNDS.length,
      nodes,
      edges: [],
      stamina: state.stamina,
      staminaMax: 5,
      ended: state.ended,
      hintsUsed: hints,
      wrongCount: 0,
      lastHintAt: null,
      score: null,
      discovered: state.produced.size,
      total: ROUNDS[index].recipes.length,
      requiredTotal: ROUNDS[index].recipes.length,
      requiredDone: state.produced.size,
      roundDone: index === ROUNDS.length - 1 && readyNow,
      deckTotal: 10,
      handSize: 6,
      deckSeed: `demo:${index}`,
      levels,
      settlement: state.ended
        ? {
            roundIndex: index,
            roundTotal: ROUNDS.length,
            score: null,
            wrongCount: 0,
            silver: levels.silver,
            gold: levels.gold,
            rainbow: levels.rainbow
          }
        : null,
      chain: states.flatMap((item, roundIndex) =>
        item.derived.map((node) => ({ key: node.key, text: node.text, roundIndex }))
      )
    };
  };

  return {
    board,
    combine(a: string, b: string) {
      const state = states[round];
      const recipes = ROUNDS[round].recipes;
      const recipe = recipes.find(
        (item) => (item.in[0] === a && item.in[1] === b) || (item.in[0] === b && item.in[1] === a)
      );
      const isDistractor = (key: string) => ROUNDS[round].nodes.some((node) => node.key === key && node.kind === 'distractor');
      let result: InferResult = recipe ? 'ok' : 'invalid';
      let message = '';
      let brokenKey: string | null = null;

      if (state.ended) {
        return { ...board(), ok: true, result: 'blocked', ended: true, message: '本轮体力已经耗尽，重开本轮或返回复习。' };
      }
      if (state.broken.has(a) || state.broken.has(b)) {
        result = 'blocked';
        message = '这是断链卡，点「弃置断链卡」免费清掉。';
      } else if (a === b) {
        result = 'self';
        message = '同一张依据不能证明它自己。';
      } else if (isDistractor(a) || isDistractor(b)) {
        result = 'broken';
        brokenKey = isDistractor(a) ? a : b;
        state.broken.add(brokenKey);
        message = '这两张接不出主线，干扰卡变成了断链卡；断链卡可以免费弃置。';
      } else if (recipe && state.produced.has(recipe.key)) {
        result = 'dup';
        message = '这一对已经合成过了。';
      } else if (!recipe) {
        result = 'invalid';
        message = '这两条线索之间没有可成立的推理，先找同一节里的配对。';
      }

      let ended = false;
      if (recipe && result === 'ok') {
        state.produced.add(recipe.key);
        state.used.add(a);
        state.used.add(b);
        state.derived.push({
          key: recipe.key,
          kind: recipe.depth === 3 ? 'claim' : 'derived',
          text: recipe.text,
          slot: 20 + state.derived.length,
          state: 'derived',
          title: `第 ${round + 1} 轮 · ${recipe.depth === 3 ? '结论' : '合成'}`,
          form: 'concept',
          formAlt: 'derivation',
          at: 60 + state.derived.length * 18,
          depth: recipe.depth,
          final: recipe.depth === 3,
          rarity: null,
          broken: false
        });
      } else if (result === 'invalid') {
        state.stamina = Math.max(0, state.stamina - 1);
        ended = state.stamina <= 0;
        if (ended) state.ended = true;
      }

      const advanced = recipe && ready(round) && round < ROUNDS.length - 1;
      const completed = recipe && ready(round) && round === ROUNDS.length - 1;
      if (advanced) {
        round += 1;
        states[round].stamina = 5;
        states[round].ended = false;
      }
      // 复现线上：推进那一刻只回一张空台面，下一轮的配方要等 reviewTaskGet 才生成。
      const after: InferBoard = advanced
        ? { ...board(round), nodes: [], total: 0, requiredTotal: 0, requiredDone: 0 }
        : board();
      return {
        ok: true,
        result,
        message,
        nearMiss: false,
        recipeKey: recipe?.key ?? null,
        brokenKey,
        staminaDelta: result === 'invalid' ? -1 : 0,
        ended,
        roundAdvanced: Boolean(advanced),
        taskCompleted: Boolean(completed),
        ...after
      };
    },
    discard(key: string) {
      const state = states[round];
      state.discarded.add(key);
      return { ...board(), ok: true, discarded: true, message: '断链卡已弃置，不消耗体力。' };
    },
    restart() {
      const state = states[round];
      state.produced.clear();
      state.derived = [];
      state.broken.clear();
      state.discarded.clear();
      state.used.clear();
      state.stamina = 5;
      state.ended = false;
      return { ...board(), ok: true, restarted: true, message: '本轮已重置：牌堆与体力回到初始状态。' };
    },
    hint(level: 1 | 2 | 3) {
      const state = states[round];
      state.stamina = Math.max(0, state.stamina - level);
      hints += 1;
      return { ok: true, hint: `提示（等级 ${level}）：先找同一知识点里的两张基卡。`, stamina: state.stamina, ...board() };
    },
    source() {
      return { ok: true, context: '本节原文示例：双向广搜的材料片段。', kpTitles: [], derived: [] };
    }
  };
}

export function createRoundBridge() {
  const game = makeGame();
  return {
    uiSettings: async () => ({ pondMode: 'full', backgroundTheme: 'basic' }),
    reviewTaskGet: async () => ({ ok: true, inferMode: 'synthesis', infer: game.board() }),
    reviewInferCombine: async ({ a, b }: { taskId: number; a: string; b: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return game.combine(a, b);
    },
    reviewInferDiscard: async ({ key }: { taskId: number; key: string }) => game.discard(key),
    reviewInferRestart: async () => game.restart(),
    reviewInferHint: async ({ level }: { taskId: number; level: 1 | 2 | 3 }) => game.hint(level),
    reviewInferSource: async () => game.source(),
    __board: () => game.board()
  };
}

export function RoundFlow({ bridge }: { bridge: ReturnType<typeof createRoundBridge> }) {
  return (
    <div className="demo-shell">
      <CardGameStage
        taskId={1}
        initial={bridge.__board()}
        intro={params.get('intro') === '1'}
        onDone={(message) => {
          const chip = document.createElement('div');
          chip.className = 'demo-done';
          chip.textContent = message;
          document.body.appendChild(chip);
          setTimeout(() => chip.remove(), 2600);
        }}
        onExit={() => {
          const chip = document.createElement('div');
          chip.className = 'demo-done';
          chip.textContent = '返回复习（演示：真实环境会退出到复习列表）';
          document.body.appendChild(chip);
          setTimeout(() => chip.remove(), 2600);
        }}
      />
    </div>
  );
}
