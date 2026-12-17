/** 三档节奏：微交互 120ms / 位移 280ms / 场景 640ms；同一目标不允许串行超过两段。 */
export const DUR = {
  micro: 120,
  move: 280,
  scene: 640,
  cardIn: 280,
  resolve: 320,
  shake: 180,
  reason: 180,
  trace: 300,
  seal: 280
} as const;

/** 缓动：入场快出、退场收敛；spring 只允许用在「合成成功」的产出卡上。 */
export const EASE = {
  out: 'cubic-bezier(.2,.8,.2,1)',
  inOut: 'cubic-bezier(.4,0,.2,1)',
  spring: 'cubic-bezier(.34,1.24,.64,1)'
} as const;

/** 发牌错峰：8 张卡 280ms + 7×16ms ≈ 392ms；每张自身 280ms 内可读。 */
export const DEAL_STAGGER_MS = 16;
/** 合成判定锁：只锁两张卡，不锁全盘。 */
export const COMMIT_LOCK_MS = 280;
/** 成功后的强因果光带与墨晕；印章要留够看清的时间。 */
export const SUCCESS_MS = 720;
/** 失败就地原因停留在卡面。 */
export const REASON_HOLD_MS = 3200;

export function prefersReducedMotion() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
