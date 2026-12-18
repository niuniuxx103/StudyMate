/** 线索推理合成台（M1）：与 core `review.infer.*` 对齐的类型。 */

export type InferNodeKind = 'fact' | 'condition' | 'claim' | 'derived' | 'distractor';

/** 课程五型：卡牌属性直接沿用这套分型，不另造属性。 */
export type InferForm = 'memory' | 'concept' | 'derivation' | 'practice' | 'code';

export type InferRarity = 'common' | 'silver' | 'gold' | 'rainbow';

export type InferNode = {
  key: string;
  kind: InferNodeKind;
  text: string;
  slot: number;
  state: 'raw' | 'used' | 'rejected' | 'derived';
  /** 卡面标题：线索所属知识点标题，缺失时回落为节点类型。 */
  title?: string;
  /** 卡牌属性（知识点粒度五型）。 */
  form?: InferForm;
  formAlt?: InferForm | null;
  /** 时间锚点（秒）：知识点在原片里的起点。 */
  at?: number | null;
  /** 合成深度：给定卡 0，每合一次 +1（require 前置也计一层）。 */
  depth?: number;
  /** 是否为终局配方产出。 */
  final?: boolean;
  /** 展示用稀有度：给定卡由 core 按分布下发，合成卡为空时按 depth 推导。 */
  rarity?: InferRarity | null;
};

export type InferEdgeRelation = 'combine' | 'support' | 'refute' | 'precede';

export type InferEdge = {
  from: string;
  to: string;
  relation: InferEdgeRelation;
};

export type InferBoard = {
  roundIndex: number;
  roundTotal: number;
  nodes: InferNode[];
  edges: InferEdge[];
  stamina: number;
  staminaMax: number;
  hintsUsed: number;
  wrongCount: number;
  lastHintAt: number | null;
  score: number | null;
  discovered: number;
  total: number;
  requiredTotal: number;
  requiredDone: number;
  roundDone: boolean;
  /** 已打过（参与过判定）的给定卡；重进页面时并入首批手牌，补牌不会丢。 */
  attemptedKeys?: string[];
  chain: { key: string; text: string; roundIndex: number }[];
};

export type InferResult = 'ok' | 'invalid' | 'blocked' | 'dup' | 'self' | 'foreign' | 'softfail';

export type InferCombineResponse = Partial<InferBoard> & {
  ok: boolean;
  result?: InferResult;
  message?: string;
  nearMiss?: boolean;
  recipeKey?: string | null;
  staminaDelta?: number;
  refilled?: boolean;
  roundAdvanced?: boolean;
  taskCompleted?: boolean;
  alreadyDone?: boolean;
  completion?: {
    roundCompleted?: boolean;
    score?: number | null;
    checkin?: { day: string; backfilled: boolean } | null;
  } | null;
};

export type InferHintResponse = Partial<InferBoard> & {
  ok: boolean;
  hint?: string;
  level?: number;
  cost?: number;
  message?: string;
};

export type InferSourceResponse = {
  ok: boolean;
  context?: string;
  kpTitles?: string[];
  derived?: { text: string; reason: string; evidence: string }[];
  message?: string;
};

/** 卡片矩形（相对台面左上角），布局与连线共用同一份几何。 */
export type CardRect = { key: string; x: number; y: number; w: number; h: number };
