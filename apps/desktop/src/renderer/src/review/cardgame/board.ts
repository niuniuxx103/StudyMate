import type { InferBoard } from '../inference/types';

/** 台面响应归一化：core 的字段可能缺席（老缓存/Web 预览），这里只做类型兜底。 */
export function normalizeBoard(source: Partial<InferBoard> | null | undefined): InferBoard | null {
  if (!source || !Array.isArray(source.nodes)) return null;
  return {
    roundIndex: Number(source.roundIndex) || 0,
    roundTotal: Math.max(1, Number(source.roundTotal) || 1),
    nodes: source.nodes.map((node) => ({
      ...node,
      slot: Number(node.slot) || 0,
      state: node.state || 'raw',
      depth: Number(node.depth) || 0,
      final: Boolean(node.final)
    })),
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
    ended: Boolean(source.ended),
    settlement: source.settlement || null,
    deckTotal: Number(source.deckTotal) || 0,
    handSize: Number(source.handSize) || 6,
    deckSeed: source.deckSeed || '',
    tuningNotice: source.tuningNotice || null,
    levels: source.levels || undefined,
    chain: Array.isArray(source.chain) ? source.chain : []
  };
}
