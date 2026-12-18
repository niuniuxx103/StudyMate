import type { InferBoard, InferNode, InferResult } from '../../apps/desktop/src/renderer/src/review/inference/types';

type Recipe = {
  key: string;
  in: [string, string];
  outKind: 'derived' | 'claim';
  outText: string;
  require: string | null;
  title: string;
  form: InferNode['form'];
  at: number;
};

const GIVEN: InferNode[] = [
  {
    key: 'c0a',
    kind: 'fact',
    text: '起点与终点同时入队，每次只扩展一层，搜索空间从 b^d 压到 b^(d/2)。',
    slot: 0,
    state: 'raw',
    title: '双向广搜 · 队列结构',
    form: 'code',
    formAlt: 'concept',
    at: 0,
    depth: 0,
    final: false,
    rarity: 'silver'
  },
  {
    key: 'c0b',
    kind: 'condition',
    text: '两个队列必须交替扩展，否则一边会先跑完，深度不再平衡。',
    slot: 1,
    state: 'raw',
    title: '交替扩展的约束',
    form: 'concept',
    formAlt: 'memory',
    at: 46,
    depth: 0,
    final: false,
    rarity: 'gold'
  },
  {
    key: 'c1a',
    kind: 'fact',
    text: '用哈希表记录已访问状态，两个方向共用同一份去重记录。',
    slot: 2,
    state: 'raw',
    title: '状态去重与哈希表',
    form: 'code',
    formAlt: 'concept',
    at: 128,
    depth: 0,
    final: false
  },
  {
    key: 'c1b',
    kind: 'condition',
    text: '同一状态不能重复入队，否则队列会膨胀，复杂度退化。',
    slot: 3,
    state: 'raw',
    title: '去重是正确性前提',
    form: 'concept',
    formAlt: 'memory',
    at: 164,
    depth: 0,
    final: false
  },
  {
    key: 'c2a',
    kind: 'fact',
    text: '两端队列轮流推进一层，每层结束时成对比较，保证步数对齐。',
    slot: 4,
    state: 'raw',
    title: '两端交替推进',
    form: 'memory',
    formAlt: 'concept',
    at: 218,
    depth: 0,
    final: false
  },
  {
    key: 'd1',
    kind: 'distractor',
    text: '剪枝能降低常数，但不会改变双向广搜的渐进复杂度。',
    slot: 5,
    state: 'raw',
    title: '剪枝与复杂度',
    form: 'practice',
    formAlt: 'derivation',
    at: 402,
    depth: 0,
    final: false
  },
  {
    key: 'c3a',
    kind: 'fact',
    text: '两端搜索在中间第一次相遇时，拼起来就是最短路径。',
    slot: 6,
    state: 'raw',
    title: '相遇即最短路径',
    form: 'derivation',
    formAlt: 'concept',
    at: 268,
    depth: 0,
    final: false
  },
  {
    key: 'c3b',
    kind: 'condition',
    text: '相遇判定要覆盖边界层，不能只比当前节点，否则会漏路径。',
    slot: 7,
    state: 'raw',
    title: '边界层的相遇判定',
    form: 'concept',
    formAlt: 'derivation',
    at: 306,
    depth: 0,
    final: false
  },
  {
    key: 'd2',
    kind: 'distractor',
    text: '带权图更常用优先队列而不是普通队列。',
    slot: 8,
    state: 'raw',
    title: '优先队列的适用场景',
    form: 'derivation',
    formAlt: 'concept',
    at: 512,
    depth: 0,
    final: false
  },
  {
    key: 'd3',
    kind: 'distractor',
    text: '递归写法更直观，但会把搜索深度压进调用栈。',
    slot: 9,
    state: 'raw',
    title: '递归写法的代价',
    form: 'code',
    formAlt: 'practice',
    at: 608,
    depth: 0,
    final: false
  }
];

const RECIPES: Recipe[] = [
  {
    key: 'r1',
    in: ['c0a', 'c0b'],
    outKind: 'derived',
    outText: '双向广搜用双端队列交替扩展，把搜索空间从 b^d 压到 b^(d/2)。',
    require: null,
    title: '双向广搜 · 队列结构',
    form: 'code',
    at: 0
  },
  {
    key: 'r2',
    in: ['c1a', 'c1b'],
    outKind: 'derived',
    outText: '哈希表去重保证同一状态只入队一次，是双向广搜正确性的前提。',
    require: null,
    title: '去重与正确性',
    form: 'concept',
    at: 128
  },
  {
    key: 'r3',
    in: ['r1', 'c2a'],
    outKind: 'derived',
    outText: '两端每层成对推进，步数才对齐，相遇时拼出的路径才最短。',
    require: 'r1',
    title: '交替推进的节奏',
    form: 'concept',
    at: 218
  },
  {
    key: 'r4',
    in: ['r2', 'c3a'],
    outKind: 'derived',
    outText: '两端在中间第一次相遇时，两条半程拼起来就是最短路径。',
    require: 'r2',
    title: '相遇与最短路径',
    form: 'derivation',
    at: 268
  },
  {
    key: 'r5',
    in: ['r3', 'r4'],
    outKind: 'claim',
    outText: '双向广搜的结论：双端队列负责空间、哈希去重保证正确、相遇判定给出最短路径。',
    require: 'r3',
    title: '双向广搜的完整结论',
    form: 'concept',
    at: 268
  },
  {
    key: 'r6',
    in: ['c0a', 'c1a'],
    outKind: 'derived',
    outText: '队列负责扩展顺序，哈希表负责去重，两者一起构成双向广搜的骨架。',
    require: null,
    title: '队列与哈希的分工',
    form: 'code',
    at: 64
  }
];

const REPLAY = [
  { key: 'r1', text: '双向广搜用双端队列交替扩展，把搜索空间从 b^d 压到 b^(d/2)。', roundIndex: 0 },
  { key: 'r2', text: '哈希表去重保证同一状态只入队一次，是双向广搜正确性的前提。', roundIndex: 0 }
];

function makeState() {
  const produced = new Set<string>();
  const derived: InferNode[] = [];
  const edges: InferBoard['edges'] = [];
  let stamina = 5;
  let hints = 0;
  let wrong = 0;
  let attempts = 0;

  const depthOf = (key: string) => {
    if (!produced.has(key)) return 0;
    const recipe = RECIPES.find((item) => item.key === key);
    if (!recipe) return 0;
    const a = depthOf(recipe.in[0]);
    const b = depthOf(recipe.in[1]);
    const req = recipe.require ? depthOf(recipe.require) : 0;
    return Math.max(a, b, req) + 1;
  };

  const board = (): InferBoard => {
    const nodes: InferNode[] = [
      ...GIVEN.map((node) => ({
        ...node,
        state: produced.has('r1') && (node.key === 'c0a' || node.key === 'c0b') ? 'used' : produced.has('r2') && (node.key === 'c1a' || node.key === 'c1b') ? 'used' : node.state
      })),
      ...derived
    ];
    return {
      roundIndex: 0,
      roundTotal: 1,
      nodes,
      edges,
      stamina,
      staminaMax: 5,
      hintsUsed: hints,
      wrongCount: wrong,
      lastHintAt: null,
      score: null,
      discovered: produced.size,
      total: RECIPES.length,
      requiredTotal: RECIPES.length,
      requiredDone: produced.size,
      roundDone: produced.has('r5'),
      chain: REPLAY.filter((item) => produced.has(item.key))
    };
  };

  const addDerived = (recipe: Recipe, nodeA: InferNode, nodeB: InferNode) => {
    const depth = Math.max(depthOf(recipe.in[0]), depthOf(recipe.in[1]), recipe.require ? depthOf(recipe.require) : 0) + 1;
    const node: InferNode = {
      key: recipe.key,
      kind: recipe.outKind,
      text: recipe.outText,
      slot: GIVEN.length + derived.length,
      state: 'derived',
      title: recipe.title,
      form: recipe.form,
      formAlt: 'concept',
      at: recipe.at,
      depth,
      final: recipe.key === 'r5'
    };
    derived.push(node);
    edges.push(
      { from: recipe.in[0], to: recipe.key, relation: 'combine' },
      { from: recipe.in[1], to: recipe.key, relation: 'combine' }
    );
    void nodeA;
    void nodeB;
  };

  const combine = (a: string, b: string) => {
    attempts += 1;
    const all = () => board().nodes;
    const nodeA = all().find((node) => node.key === a);
    const nodeB = all().find((node) => node.key === b);
    if (!nodeA || !nodeB) return { ok: false, message: '线索不存在或不属于本轮' };
    const recipe = RECIPES.find((item) => (item.in[0] === a && item.in[1] === b) || (item.in[0] === b && item.in[1] === a));
    let result: InferResult;
    let message = '';
    let recipeKey: string | null = null;
    let nearMiss = false;
    if (a === b) {
      result = 'self';
      message = '同一张依据不能证明它自己，换一条线索试试。';
    } else if (recipe) {
      recipeKey = recipe.key;
      if (produced.has(recipe.key)) {
        result = 'dup';
        message = '这一对已经合成过了，直接用台面上的新线索继续。';
      } else if (recipe.require && !produced.has(recipe.require)) {
        result = 'blocked';
        message = `还缺一条中间结论：「${RECIPES.find((item) => item.key === recipe.require)?.title || '前置结论'}」。`;
      } else {
        result = 'ok';
        produced.add(recipe.key);
        addDerived(recipe, nodeA, nodeB);
        stamina = Math.min(5, stamina + 1);
      }
    } else if (nodeA.kind === 'distractor' || nodeB.kind === 'distractor') {
      result = 'foreign';
      message = `「${(nodeA.kind === 'distractor' ? nodeA : nodeB).title}」不属于本节推理范围。`;
    } else {
      result = 'invalid';
      message = '这两条线索之间没有可成立的推理，先找同一节里的两条。';
      nearMiss = RECIPES.some(
        (item) => !produced.has(item.key) && (item.in[0] === a || item.in[1] === a || item.in[0] === b || item.in[1] === b)
      );
    }
    let refilled = false;
    if (result !== 'ok' && result !== 'dup' && result !== 'self' && result !== 'blocked') {
      stamina -= 1;
      wrong += 1;
      if (stamina <= 0) {
        stamina = 2;
        hints += 1;
        refilled = true;
      }
    }
    void attempts;
    return {
      ok: true,
      result,
      message,
      nearMiss,
      recipeKey,
      staminaDelta: result === 'ok' ? 1 : result === 'dup' || result === 'self' || result === 'blocked' ? 0 : -1,
      refilled,
      taskCompleted: result === 'ok' && recipeKey === 'r5',
      roundAdvanced: false,
      ...board()
    };
  };

  return {
    board,
    combine,
    hint(level: number) {
      const cost = level === 1 ? 1 : level === 2 ? 2 : 3;
      stamina = Math.max(0, stamina - cost);
      hints += 1;
      const text =
        level === 1
          ? '先看属性：这两张卡都指向「队列/去重」，把它们放在一起。'
          : level === 2
            ? '「起点与终点同时入队」和「两个队列交替扩展」之间有一条能成立的组合。'
            : '直接把「起点与终点同时入队」和「两个队列必须交替扩展」打出去。';
      return { ok: true, hint: text, stamina, hintsUsed: hints, level, cost, ...board() };
    },
    source() {
      return {
        ok: true,
        context:
          '【本节原文 · 双向广搜】\n00:00 起点与终点同时入队，每次只扩展一层……\n01:28 用哈希表记录已访问状态，两个方向共用同一份去重记录……\n02:18 两端队列轮流推进一层，每层结束时成对比较，保证步数对齐……\n04:28 两端第一次相遇时，拼起来就是最短路径。',
        kpTitles: ['双向广搜 · 队列结构', '状态去重与哈希表', '交替推进的节奏', '相遇即最短路径'],
        derived: derived.map((node) => ({
          text: node.text,
          reason: '由两条更基础的线索合成。',
          evidence: '本节原文'
        }))
      };
    }
  };
}

export function createDemoBridge() {
  const game = makeState();
  return {
    __board: () => game.board(),
    uiSettings: async () => ({ pondMode: 'full', backgroundTheme: 'basic' }),
    reviewTaskGet: async () => ({ ok: true, inferMode: 'synthesis', infer: game.board() }),
    reviewInferCombine: async ({ a, b }: { taskId: number; a: string; b: string }) => {
      // 模拟一个短 RPC 延迟，让「压合」阶段真实可见（生产由 core 往返决定）。
      await new Promise((resolve) => setTimeout(resolve, 160));
      return game.combine(a, b);
    },
    reviewInferHint: async ({ level }: { taskId: number; level: 1 | 2 | 3 }) => game.hint(level),
    reviewInferSource: async () => game.source()
  };
}
