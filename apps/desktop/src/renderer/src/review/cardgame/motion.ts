/** 卡牌工坊：三档节奏 + 发牌/合成/庆祝的专用时长；全部只动 transform / opacity。 */
export const DUR = {
  micro: 120,
  move: 280,
  fly: 380,
  /** 两张落位后先压合 300ms，再等 core 判定。 */
  fuse: 300,
  /** 成功序列：结果卡压入 + 金线 + 粒子 + 回槽，560ms 一条线。 */
  result: 560,
  fail: 600,
  reason: 2400,
  done: 900,
  deal: 560,
  dealStagger: 58,
  round: 900
} as const;

/** 缓动：入场快出、退场收敛；合成产出允许一次轻微回弹。 */
export const EASE = {
  out: 'cubic-bezier(.2,.8,.2,1)',
  inOut: 'cubic-bezier(.4,0,.2,1)',
  spring: 'cubic-bezier(.34,1.24,.64,1)'
} as const;

/** 发牌：首批 6 张手牌，牌库 4 张；补牌时一次补满到 6。 */
export const DEAL_SIZE = 6;
export const DECK_SIZE = 10;

export function prefersReducedMotion() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
