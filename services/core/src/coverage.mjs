/**
 * 覆盖区间：用"已采集的视频时间段集合"表达进度，而不是百分比。
 * 设计文档 13.1：covered = [[0,612000],[900000,1830000]]，能正确处理回看、拖动与崩溃。
 * 约定：区间为毫秒、左闭右开，相邻或重叠即合并。
 */

function normalize(interval) {
  const start = Math.max(0, Math.round(Number(interval[0]) || 0));
  const end = Math.max(start, Math.round(Number(interval[1]) || 0));
  return [start, end];
}

/** 合并区间：排序 + 吸收重叠/相接 */
export function mergeIntervals(intervals) {
  const list = (intervals || []).map(normalize).filter(([s, e]) => e > s);
  list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [s, e] of list) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function addInterval(intervals, interval) {
  return mergeIntervals([...(intervals || []), normalize(interval)]);
}

export function totalCovered(intervals) {
  return mergeIntervals(intervals).reduce((sum, [s, e]) => sum + (e - s), 0);
}

export function coveredRatio(intervals, totalMs) {
  if (!totalMs || totalMs <= 0) return 0;
  return Math.min(1, totalCovered(intervals) / totalMs);
}

/** 未覆盖的空隙；totalMs 缺省时按最后一个区间末尾补一段 [lastEnd, totalMs] */
export function gaps(intervals, totalMs) {
  const merged = mergeIntervals(intervals);
  const limit = Math.max(0, Math.round(Number(totalMs) || 0));
  const out = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (limit > cursor) out.push([cursor, limit]);
  return out;
}

/**
 * 播放推进：把两次采样之间的时间计入覆盖。
 * 跳变 > maxStepMs 视为 seek/倍速异常，不计入覆盖，只移动锚点。
 */
export function advanceCoverage(intervals, prevMs, nextMs, maxStepMs = 2000) {
  if (!Number.isFinite(prevMs) || prevMs < 0) return { intervals: mergeIntervals(intervals), added: null };
  if (!Number.isFinite(nextMs) || nextMs <= prevMs) return { intervals: mergeIntervals(intervals), added: null };
  const delta = nextMs - prevMs;
  if (delta > maxStepMs) return { intervals: mergeIntervals(intervals), added: null, seek: true };
  return { intervals: addInterval(intervals, [prevMs, nextMs]), added: [prevMs, nextMs] };
}
