/**
 * 截图判重统一口径（v15）。
 *
 * 采集换页（pipeline / SlideStore）、本机服务 slide.report 兜底、组卷批处理
 * 四处原先各写一套：10 / 10 / 10 / 精确相等。这里收敛成一套可配置值，
 * 任何一处要调阈值都只改这里，并由 packages/shared 的测试与 core 的测试共同校验。
 *
 * 阈值依据：dHash 17×16 = 256 位，汉明距离 10 ≈ 3.9% 位差。
 * 同页书写/光标/选中高亮带来的变化通常 < 4%，真正换页 ≥ 8%；
 * 11–16 只作为人工复核区间，不自动合并。
 */
export const DEDUPE_DEFAULTS = Object.freeze({
  /** 判为同一页的汉明距离上限（256 位 dHash） */
  sameThreshold: 10,
  /** 旧路径上“疑似新页”的距离上限：连续 confirmMin 帧确认后才落页 */
  changeThreshold: 20,
  /** 新页确认所需连续帧数 */
  confirmMin: 2,
  /** 候选帧窗口上限 */
  confirmMaxFrames: 3,
  /** 候选帧有效期 */
  pendingWindowMs: 6000
});

/**
 * 两个十六进制 dHash 的汉明距离；长度不同或非法输入返回 Infinity。
 * 采集侧（capture/hash.js）直接复用这一实现，避免两套位运算。
 */
export function hammingHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    if (Number.isNaN(x)) return Infinity;
    let v = x;
    while (v) {
      v &= v - 1;
      d += 1;
    }
  }
  return d;
}
