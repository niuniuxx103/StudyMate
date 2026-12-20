import { CardGameStage } from '@renderer/review/cardgame/CardGameStage';
import type { InferBoard, InferNode, InferResult } from '@renderer/review/inference/types';
import './demo.css';

/**
 * 收口链路复现台：两轮、每轮 2 条必做配方。
 * 关键点：第一轮推进时，combine 故意只回一张「下一轮还没生成」的空台面
 * （这正是线上空白画布的来源），随后 reviewTaskGet 才补出第二轮。
 * 用来验证「本轮结果 / 下一轮 / 返回复习」三个出口，以及体力 0 与低值显示。
 */

type Round = { nodes: InferNode[]; recipes: Array<{ key: string; in: [string, string]; text: string; require?: string }> };

const ROUNDS: Round[] = [
  {
    nodes: [
      ['g1', '起点与终点同时入队，搜索空间从 b^d 压到 b^(d/2)。'],
      ['g2', '两个队列必须交替扩展，否则一边先跑完，深度不再平衡。'],
      ['g3', '用哈希表记录已访问状态，两个方向共用同一份去重记录。'],
      ['g4', '同一状态不能重复入队，否则队列膨胀、复杂度退化。'],
      ['g5', '两端在中间第一次相遇时，拼起来就是最短路径。'],
      ['g6', '剪枝能降低常数，但不改变渐进复杂度。']
    ].map(([key, text], index) => ({
      key,
      kind: index === 5 ? 'distractor' : 'fact',
      text,
      slot: index,
      state: 'raw',
      title: `第 1 轮 · ${key.toUpperCase()}`,
      form: 'concept',
      formAlt: 'code',
      at: 30 + index * 40,
      depth: 0,
      final: false,
      rarity: index === 0 ? 'silver' : undefined
    })) as InferNode[],
    recipes: [
      { key: 'a', in: ['g1', 'g2'], text: '双向广搜用双端队列交替扩展，把空间压到 b^(d/2)。' },
      { key: 'b', in: ['g3', 'g4'], text: '哈希表去重是双向广搜正确性的前提。' }
    ]
  },
  {
    nodes: [
      ['h1', '两端每层成对推进，步数才对齐。'],
      ['h2', '相遇判定要覆盖边界层，否则会漏路径。'],
      ['h3', '路径拼装从相遇点向两侧回溯。'],
      ['h4', '带权图改用优先队列，普通队列不再够用。'],
      ['h5', '递归写法直观，但把深度压进调用栈。'],
      ['h6', '双向广搜的时间上界是 O(b^(d/2))。']
    ].map(([key, text], index) => ({
      key,
      kind: index === 3 ? 'distractor' : 'fact',
      text,
      slot: index,
      state: 'raw',
      title: `第 2 轮 · ${key.toUpperCase()}`,
      form: 'derivation',
      formAlt: 'concept',
      at: 200 + index * 40,
      depth: 0,
      final: false,
      rarity: index === 1 ? 'gold' : undefined
    })) as InferNode[],
    recipes: [
      { key: 'd', in: ['h1', 'h2'], text: '两端交替推进 + 边界层相遇判定，才能保证最短路径。' },
      { key: 'e', in: ['d', 'h3'], text: '相遇点向两侧回溯拼装，得到完整最短路径。', require: 'd' }
    ]
  }
];

const params = new URLSearchParams(location.search);
const startStamina = Math.max(0, Math.min(5, Number(params.get('stamina') ?? 5)));

function makeGame() {
  let round = 0;
  let stamina = startStamina;
  let hints = 0;
  let wrong = 0;
  const produced = [new Set<string>(), new Set<string>()];
  const derived: InferNode[][] = [[], []];

  const depthOf = (index: number, key: string): number => {
    const recipe = ROUNDS[index].recipes.find((item) => item.key === key);
    if (!recipe) return 0;
    const dep = recipe.require ? depthOf(index, recipe.require) : 0;
    return Math.max(depthOf(index, recipe.in[0]), depthOf(index, recipe.in[1]), dep) + 1;
  };

  const ready = (index: number) => ROUNDS[index].recipes.every((item) => produced[index].has(item.key));

  const board = (index = round): InferBoard => {
    const roundNodes = ROUNDS[index];
    const nodes: InferNode[] = [
      ...roundNodes.nodes.map((node) => ({ ...node, state: node.state })),
      ...derived[index]
    ];
    return {
      roundIndex: index,
      roundTotal: ROUNDS.length,
      nodes,
      edges: [],
      stamina,
      staminaMax: 5,
      hintsUsed: hints,
      wrongCount: wrong,
      lastHintAt: null,
      score: null,
      discovered: produced[index].size,
      total: roundNodes.recipes.length,
      requiredTotal: roundNodes.recipes.length,
      requiredDone: produced[index].size,
      roundDone: index === ROUNDS.length - 1 && ready(index),
      chain: ROUNDS.flatMap((_, roundIndex) =>
        derived[roundIndex].map((node) => ({ key: node.key, text: node.text, roundIndex }))
      )
    };
  };

  return {
    board,
    combine(a: string, b: string) {
      const roundRecipes = ROUNDS[round].recipes;
      const recipe = roundRecipes.find(
        (item) => (item.in[0] === a && item.in[1] === b) || (item.in[0] === b && item.in[1] === a)
      );
      let result: InferResult = recipe ? 'ok' : 'invalid';
      let message = '';
      if (a === b) {
        result = 'self';
        message = '同一张依据不能证明它自己。';
      } else if (recipe && produced[round].has(recipe.key)) {
        result = 'dup';
        message = '这一对已经合成过了。';
      } else if (recipe && recipe.require && !produced[round].has(recipe.require)) {
        result = 'blocked';
        message = '还缺一条中间结论。';
      } else if (!recipe) {
        message = '这两条依据之间没有可成立的推理。';
        if (!ROUNDS[round].recipes.some((item) => produced[round].has(item.key) === false && (item.in[0] === a || item.in[1] === a || item.in[0] === b || item.in[1] === b))) {
          message = '这两条线索不属于同一节。';
          result = 'foreign';
        }
      }
      let refilled = false;
      if (recipe && result === 'ok') {
        produced[round].add(recipe.key);
        const depth = Math.max(depthOf(round, recipe.in[0]), depthOf(round, recipe.in[1])) + 1;
        derived[round].push({
          key: recipe.key,
          kind: 'derived',
          text: recipe.text,
          slot: 20 + derived[round].length,
          state: 'derived',
          title: `第 ${round + 1} 轮结论 · ${recipe.key.toUpperCase()}`,
          form: 'concept',
          formAlt: 'derivation',
          at: 60 + derived[round].length * 30,
          depth,
          final: false
        });
        stamina = Math.min(5, stamina + 1);
      } else if (result !== 'self' && result !== 'dup' && result !== 'blocked') {
        stamina -= 1;
        wrong += 1;
        if (stamina <= 0) {
          stamina = 2;
          hints += 1;
          refilled = true;
        }
      }

      const advanced = recipe && ready(round) && round < ROUNDS.length - 1;
      const completed = recipe && ready(round) && round === ROUNDS.length - 1;
      if (advanced) round += 1;
      // 复现线上：推进那一刻只回一张空台面，下一轮的配方要等 reviewTaskGet 才生成。
      const after: InferBoard = advanced
        ? { ...board(round), nodes: [], total: 0, requiredTotal: 0, requiredDone: 0 }
        : board(advanced ? round - 1 : round);
      return {
        ok: true,
        result,
        message,
        nearMiss: false,
        recipeKey: recipe?.key ?? null,
        staminaDelta: result === 'ok' ? 1 : result === 'self' || result === 'dup' || result === 'blocked' ? 0 : -1,
        refilled,
        roundAdvanced: Boolean(advanced),
        taskCompleted: Boolean(completed),
        ...after
      };
    },
    hint(level: 1 | 2 | 3) {
      stamina = Math.max(0, stamina - level);
      hints += 1;
      return { ok: true, hint: `提示（等级 ${level}）：把同一对的线索放进双槽。`, stamina, ...board() };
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
    // 关键：下一轮真正取台面时才生成，和生产 core 的 ensureInferRound 行为一致。
    reviewTaskGet: async () => ({ ok: true, inferMode: 'synthesis', infer: game.board() }),
    reviewInferCombine: async ({ a, b }: { taskId: number; a: string; b: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return game.combine(a, b);
    },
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
