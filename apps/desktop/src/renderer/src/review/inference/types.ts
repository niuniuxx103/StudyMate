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
  /** 展示用稀有度：现在只由合成层级产生，给定卡一律普卡。 */
  rarity?: InferRarity | null;
  /** 断链卡：由干扰卡合成而来，可免费弃置。 */
  broken?: boolean;
};

export type InferEdgeRelation = 'combine' | 'support' | 'refute' | 'precede';

export type InferEdge = {
  from: string;
  to: string;
  relation: InferEdgeRelation;
};

export type InferRoundLevel = { done: number; total: number };

/** 体力耗尽后的本轮结算：银 / 金 / 炫彩三档进度。 */
export type InferSettlement = {
  roundIndex: number;
  roundTotal: number;
  score: number | null;
  wrongCount: number;
  silver: InferRoundLevel;
  gold: InferRoundLevel;
  rainbow: InferRoundLevel;
};

export type InferBoard = {
  roundIndex: number;
  roundTotal: number;
  nodes: InferNode[];
  edges: InferEdge[];
  stamina: number;
  staminaMax: number;
  /** 体力扣到 0：本轮立即结束，不再回血，只能重开或返回复习。 */
  ended?: boolean;
  settlement?: InferSettlement | null;
  hintsUsed: number;
  wrongCount: number;
  lastHintAt: number | null;
  score: number | null;
  discovered: number;
  total: number;
  requiredTotal: number;
  requiredDone: number;
  roundDone: boolean;
  /** 牌堆总张数（固定 10）与首批手牌上限（固定 6）。 */
  deckTotal?: number;
  handSize?: number;
  /** 每轮确定性种子：taskId + 轮次，刷新不换牌。 */
  deckSeed?: string;
  /** 银 / 金 / 炫彩三档进度：收口面板与体力结算共用。 */
  levels?: {
    silver: InferRoundLevel;
    gold: InferRoundLevel;
    rainbow: InferRoundLevel;
  };
  /** 旧稀有度配置的一次性提示。 */
  tuningNotice?: string | null;
  /** 已打过（参与过判定且未被消耗）的给定卡；重进页面时并入首批手牌。 */
  attemptedKeys?: string[];
  chain: { key: string; text: string; roundIndex: number }[];
};

export type InferResult = 'ok' | 'invalid' | 'blocked' | 'dup' | 'self' | 'foreign' | 'broken' | 'softfail';

export type InferCombineResponse = Partial<InferBoard> & {
  ok: boolean;
  result?: InferResult;
  message?: string;
  nearMiss?: boolean;
  recipeKey?: string | null;
  /** 断链卡对应的节点 key（干扰卡合成时返回）。 */
  brokenKey?: string | null;
  staminaDelta?: number;
  ended?: boolean;
  roundAdvanced?: boolean;
  /** 非最后一轮完成时，core 回传的“刚收束的这一轮”台面（含最后一张炫彩卡）。 */
  completedBoard?: InferBoard | null;
  taskCompleted?: boolean;
  alreadyDone?: boolean;
  discarded?: boolean;
  restarted?: boolean;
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
