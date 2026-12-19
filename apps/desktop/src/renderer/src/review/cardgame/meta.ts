import type { InferForm, InferNode, InferRarity } from '../inference/types';

export const FORM_META: Record<InferForm, { label: string; en: string; glyph: string; note: string }> = {
  memory: { label: '记忆', en: 'MEMORY', glyph: '忆', note: '事实与要点' },
  concept: { label: '概念', en: 'CONCEPT', glyph: '概', note: '机制与辨析' },
  derivation: { label: '计算', en: 'CALCULATION', glyph: '算', note: '推导与公式' },
  practice: { label: '实践', en: 'PRACTICE', glyph: '践', note: '步骤与操作' },
  code: { label: '代码', en: 'CODE', glyph: '码', note: '实现与调试' }
};

/**
 * 稀有度即箔面工艺：L1 无箔 / L2 哑箔 / L3 亮箔 / L4 小全息。
 * label 仍是轮次称呼（结果条沿用），craft/mark 是卡面印章上真正展示的工艺。
 */
export const RARITY_META: Record<InferRarity, { label: string; craft: string; mark: string }> = {
  common: { label: '普', craft: '无箔', mark: '普' },
  silver: { label: '银', craft: '哑箔', mark: '哑' },
  gold: { label: '金', craft: '亮箔', mark: '亮' },
  rainbow: { label: '炫彩', craft: '小全息', mark: '炫' }
};

const KIND_FALLBACK: Record<string, string> = {
  fact: '事实卡',
  condition: '条件卡',
  claim: '主张卡',
  derived: '推论卡',
  distractor: '旁证卡'
};

export function formOf(node: InferNode): InferForm {
  return node.form && node.form in FORM_META ? node.form : 'concept';
}

export function nodeTitle(node: InferNode): string {
  return node.title?.trim() || KIND_FALLBACK[node.kind] || '线索卡';
}

/** 稀有度：合成卡按 1 合银、2 合金、3 合及以上或终局炫彩；给定卡的展示稀有度由 core 下发。 */
export function rarityOf(node: InferNode | null | undefined): InferRarity {
  if (!node) return 'common';
  if (node.rarity && node.rarity in RARITY_META) return node.rarity;
  if (node.final) return 'rainbow';
  const depth = Math.max(0, Number(node.depth) || 0);
  if (depth >= 3) return 'rainbow';
  if (depth === 2) return 'gold';
  if (depth === 1) return 'silver';
  return 'common';
}

export function formatAnchor(at: number | null | undefined) {
  if (at == null || !Number.isFinite(Number(at))) return '';
  const total = Math.max(0, Math.round(Number(at)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function pairKey(a: string, b: string) {
  return [a, b].sort().join('|');
}
