import type { InferForm, InferNode, InferRarity } from '../inference/types';

export const FORM_META: Record<InferForm, { label: string; glyph: string; note: string }> = {
  memory: { label: '记忆', glyph: '忆', note: '事实与要点' },
  concept: { label: '概念', glyph: '概', note: '机制与辨析' },
  derivation: { label: '计算', glyph: '算', note: '推导与公式' },
  practice: { label: '实践', glyph: '践', note: '步骤与操作' },
  code: { label: '代码', glyph: '码', note: '实现与调试' }
};

export const RARITY_META: Record<InferRarity, { label: string; pips: number }> = {
  common: { label: '普', pips: 1 },
  silver: { label: '银', pips: 2 },
  gold: { label: '金', pips: 3 },
  rainbow: { label: '炫彩', pips: 4 }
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

/** 稀有度：1 合银、2 合金、3 合及以上或终局炫彩；初始全普。 */
export function rarityOf(node: InferNode | null | undefined): InferRarity {
  if (!node) return 'common';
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
