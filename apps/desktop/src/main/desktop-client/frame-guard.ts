/**
 * 单帧健康判定：遮挡/最小化/托盘/切虚拟桌面在帧层面的统一信号。
 *
 * 实测（风险排查 §1.2）：
 * - 部分遮挡：meanLuma 与无遮挡一致，不能因为"不是前台"就暂停；
 * - 完全遮挡：found=true 但 91.7% 黑帧 → 必须加黑帧判据；
 * - 最小化/托盘/切桌面：窗口源直接消失 → 由驱动传 missingReason，优先级最高。
 */
import { dhash, hammingDistance } from '@cc/capture';
import type { Bitmap } from './layout';

export type FrameVerdict = 'live' | 'frozen' | 'black' | 'empty' | 'missing' | 'error';

export interface FrameSig {
  t: number;
  meanLuma: number;
  blackRatio: number;
  /** 与上一帧 dHash 的汉明距离；首帧 -1 */
  ham: number;
  /** 与上一帧亮度差 >12 的采样点占比；首帧 -1 */
  changeRatio: number;
  empty: boolean;
  err?: string;
  /** 内部用：当前灰度采样与 dHash，供下一帧比较 */
  gray?: Uint8Array;
  hash?: string;
}

export const FRAME_GUARD = {
  blackMeanLuma: 8,
  /**
   * 实测（哔哩哔哩 1.17.2，1600×954 窗口源）：完全遮挡时 meanLuma≈4.2、blackRatio≈0.907，
   * 剩余非黑像素来自标题栏/圆角/边缘抗锯齿；部分遮挡 blackRatio≈0。
   * 因此阈值取 0.88：既能命中真实全遮挡，又与部分遮挡拉开足够间隔。
   */
  blackRatio: 0.88,
  blackConfirmFrames: 2,
  frozenSkipSamples: 3,
  pauseAfterMs: 60_000,
  resumeChangeRatio: 0.01,
  /** 亮度差阈值 */
  diffLuma: 12
} as const;

function lumaAt(data: Bitmap['data'], i: number) {
  return (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
}

export function makeSig(bitmap: Bitmap, prev?: FrameSig): FrameSig {
  const t = Date.now();
  if (!bitmap || !bitmap.width || !bitmap.height || !bitmap.data) {
    return { t, meanLuma: 0, blackRatio: 1, ham: -1, changeRatio: -1, empty: true };
  }
  const { width, height, data } = bitmap;
  if (data.length < width * height * 4) {
    return { t, meanLuma: 0, blackRatio: 0, ham: -1, changeRatio: -1, empty: true, err: 'bitmap-short' };
  }

  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 200_000)));
  const gray = new Uint8Array(Math.ceil(width / step) * Math.ceil(height / step));
  let sum = 0;
  let black = 0;
  let n = 0;
  let diff = 0;
  const sameSize = Boolean(prev?.gray) && prev?.gray?.length === gray.length;

  for (let y = 0, gy = 0; y < height; y += step, gy += 1) {
    const base = y * width * 4;
    const grow = gy * Math.ceil(width / step);
    for (let x = 0, gx = 0; x < width; x += step, gx += 1) {
      const i = base + x * 4;
      const l = lumaAt(data, i);
      gray[grow + gx] = l;
      sum += l;
      if (l <= FRAME_GUARD.blackMeanLuma) black += 1;
      if (sameSize && Math.abs(l - prev!.gray![grow + gx]) > FRAME_GUARD.diffLuma) diff += 1;
      n += 1;
    }
  }

  const hash = dhash(bitmap as never);
  const ham = prev?.hash ? hammingDistance(hash, prev.hash) : -1;
  return {
    t,
    meanLuma: n ? sum / n : 0,
    blackRatio: n ? black / n : 1,
    ham,
    changeRatio: sameSize && n ? diff / n : prev ? 1 : -1,
    empty: false,
    gray,
    hash
  };
}

export function isBlackFrame(sig: FrameSig) {
  return !sig.empty && sig.blackRatio >= FRAME_GUARD.blackRatio && sig.meanLuma <= FRAME_GUARD.blackMeanLuma;
}

export function isUnchangedFrame(sig: FrameSig) {
  return !sig.empty && sig.ham === 0 && sig.changeRatio >= 0 && sig.changeRatio < FRAME_GUARD.resumeChangeRatio;
}

export function verdict(
  sig: FrameSig,
  consecutiveFrozen: number,
  silentMs: number,
  missingReason?: string | null,
  consecutiveBlack = 0
): FrameVerdict {
  if (missingReason) return 'missing';
  if (sig.empty) return 'empty';
  if (sig.err) return 'error';
  if (isBlackFrame(sig) && consecutiveBlack >= FRAME_GUARD.blackConfirmFrames) return 'black';
  if (isUnchangedFrame(sig) && (consecutiveFrozen >= FRAME_GUARD.frozenSkipSamples || silentMs >= FRAME_GUARD.pauseAfterMs)) {
    return 'frozen';
  }
  return 'live';
}
