/** 线索推理合成台（M1）：与 core `review.infer.*` 对齐的类型。 */

export type InferNodeKind = 'fact' | 'condition' | 'claim' | 'derived' | 'distractor';

export type InferNode = {
  key: string;
  kind: InferNodeKind;
  text: string;
  slot: number;
  state: 'raw' | 'used' | 'rejected' | 'derived';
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
