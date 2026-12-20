/**
 * 截帧流水线：质量门 → 换页判定 → 落盘。
 *
 * 0.4.9 起主判据改为「是否换页」（见 page-signals.js）：
 * - tracker 由每门课持有，按标题文本指纹 / 缩略图栏 / 版面判断换页；
 * - 同页只保留书写最完整的一帧（action=update 覆盖旧图）；
 * - 板书/代码帧按清屏切段，落到 boards/，不进入 PPT。
 * 未传 tracker 时退回旧的整帧 dHash 判重，兼容自测脚本。
 */
import { dhash, hammingDistance, qualityGate, contentStats, laplacianVariance } from './hash.js';
import { analyzePage } from './page-signals.js';
import { DEDUPE_DEFAULTS } from '@cc/shared';

export const PIPELINE_DEFAULTS = {
  /** 旧路径：256 位 dHash（17×16）下的同页阈值，与全仓判重口径共用 DEDUPE_DEFAULTS */
  sameThreshold: DEDUPE_DEFAULTS.sameThreshold,
  changeThreshold: DEDUPE_DEFAULTS.changeThreshold,
  confirmMin: DEDUPE_DEFAULTS.confirmMin,
  confirmMaxFrames: DEDUPE_DEFAULTS.confirmMaxFrames,
  pendingWindowMs: DEDUPE_DEFAULTS.pendingWindowMs,
  /** dHash 采样尺寸 */
  hashCols: 17,
  hashRows: 16
};

export function createSlidePipeline({ store, options = {} }) {
  const opts = { ...PIPELINE_DEFAULTS, ...options };
  /** courseId → [{hash, bitmap, timeMs, at, count}]（仅旧路径） */
  const pending = new Map();

  function slideBitmap(bitmap, sig) {
    if (!sig?.slide || !sig.region) return bitmap;
    const { x, y, width, height } = sig.region;
    if (x === 0 && y === 0 && width === bitmap.width && height === bitmap.height) return bitmap;
    const out = Buffer.alloc(width * height * 4);
    for (let row = 0; row < height; row += 1) {
      const src = ((y + row) * bitmap.width + x) * 4;
      out.set(bitmap.data.subarray(src, src + width * 4), row * width * 4);
    }
    return { width, height, data: out };
  }

  function candidates(courseId) {
    const key = String(courseId);
    if (!pending.has(key)) pending.set(key, []);
    return pending.get(key);
  }

  function reset(courseId) {
    if (courseId == null) pending.clear();
    else pending.delete(String(courseId));
  }

  function runTracker({ courseId, bitmap, timeMs, now, signals, titleText, tracker }) {
    const sig = signals || analyzePage(bitmap, titleText);
    const page = tracker.push({ bitmap, signals: sig, timeMs, now, titleText });
    if (page.mode === 'slide') {
      const savedBitmap = slideBitmap(bitmap, sig);
      if (page.action === 'new') {
        const saved = store.add({
          courseId,
          bitmap: savedBitmap,
          phash: sig.layoutHash,
          timeMs,
          quality: 'ok',
          pageKey: page.pageKey,
          pageType: 'slide',
          titleText: page.titleText,
          inkScore: page.inkScore
        });
        return {
          action: 'new',
          pageNo: saved.pageNo,
          pageKey: page.pageKey,
          titleText: page.titleText,
          phash: sig.layoutHash,
          inkScore: page.inkScore,
          timeMs,
          imagePath: saved.imagePath,
          width: saved.width,
          height: saved.height,
          signals: sig
        };
      }
      if (page.action === 'update') {
        const saved = store.replaceImage({
          courseId,
          pageKey: page.pageKey,
          bitmap: savedBitmap,
          timeMs,
          inkScore: page.inkScore,
          phash: sig.layoutHash
        });
        if (saved) {
          return {
            action: 'update',
            pageNo: saved.pageNo,
            pageKey: page.pageKey,
            titleText: page.titleText,
            phash: sig.layoutHash,
            inkScore: page.inkScore,
            timeMs,
            imagePath: saved.imagePath,
            width: saved.width,
            height: saved.height,
            signals: sig
          };
        }
      }
      const hit = store.findByKey(courseId, page.pageKey);
      if (hit) store.touch(courseId, hit.pageNo, timeMs);
      return {
        action: 'same',
        pageNo: hit?.pageNo,
        pageKey: page.pageKey,
        phash: hit?.phash,
        timeMs,
        signals: sig
      };
    }

    if (page.mode === 'board') {
      if (page.action === 'board-new') {
        const saved = store.addBoard({
          courseId,
          segmentNo: page.segmentNo,
          bitmap,
          timeMs,
          inkScore: page.inkScore
        });
        return {
          action: 'board',
          boardAction: 'new',
          segmentNo: page.segmentNo,
          inkScore: page.inkScore,
          timeMs,
          imagePath: saved.imagePath,
          width: saved.width,
          height: saved.height,
          signals: sig
        };
      }
      if (page.action === 'board-update') {
        const saved = store.replaceBoard({
          courseId,
          segmentNo: page.segmentNo,
          bitmap,
          timeMs,
          inkScore: page.inkScore
        });
        if (saved) {
          return {
            action: 'board',
            boardAction: 'update',
            segmentNo: page.segmentNo,
            inkScore: page.inkScore,
            timeMs,
            imagePath: saved.imagePath,
            width: saved.width,
            height: saved.height,
            signals: sig
          };
        }
      }
      if (page.action === 'board-same') {
        store.touchBoard(courseId, page.segmentNo, timeMs);
      }
      return { action: 'board', boardAction: page.action, segmentNo: page.segmentNo, timeMs, signals: sig };
    }

    return { action: 'pending', timeMs, signals: sig };
  }

  /**
   * @param {{courseId:number|string, bitmap:{width,height,data}, timeMs:number,
   *          now?:number, qualityOptions?:object, signals?:object, titleText?:string,
   *          tracker?:object}} input
   */
  function push({ courseId, bitmap, timeMs, now = Date.now(), qualityOptions = {}, signals, titleText = '', tracker } = {}) {
    const quality = qualityGate(bitmap, qualityOptions);
    if (!quality.ok) {
      store.noteDrop(courseId, quality.reason);
      return { action: 'dropped', reason: quality.reason, metrics: quality.metrics, timeMs };
    }

    if (tracker) {
      const result = runTracker({ courseId, bitmap, timeMs, now, signals, titleText, tracker });
      return { ...result, metrics: quality.metrics };
    }

    // ── 旧路径：整帧 dHash 判重（自测/兼容）─────────────────────────────
    const phash = dhash(bitmap, opts.hashCols, opts.hashRows);
    const hit = store.match(courseId, phash, opts.sameThreshold);
    if (hit) {
      store.touch(courseId, hit.pageNo, timeMs);
      candidates(courseId).length = 0;
      return { action: 'same', pageNo: hit.pageNo, hamming: hit.hamming, phash, timeMs };
    }

    const nowMs = now;
    const list = candidates(courseId).filter((c) => nowMs - c.at <= opts.pendingWindowMs);
    let match = null;
    for (const c of list) {
      const d = hammingDistance(c.hash, phash);
      if (d <= opts.sameThreshold) {
        if (!match || d < match.d) match = { d, c };
      }
    }

    if (match) {
      match.c.count += 1;
      match.c.bitmap = bitmap;
      match.c.timeMs = timeMs;
      match.c.at = nowMs;
      if (match.c.count >= opts.confirmMin) {
        const saved = store.add({ courseId, bitmap, phash, timeMs, quality: quality.reason });
        pending.delete(String(courseId));
        return {
          action: 'new',
          pageNo: saved.pageNo,
          phash,
          timeMs,
          hamming: match.d,
          confirms: match.c.count,
          imagePath: saved.imagePath,
          width: saved.width,
          height: saved.height,
          metrics: quality.metrics
        };
      }
      pending.set(String(courseId), list);
      return { action: 'pending', phash, timeMs, hamming: match.d, confirms: match.c.count };
    }

    list.push({ hash: phash, bitmap, timeMs, at: nowMs, count: 1 });
    while (list.length > opts.confirmMaxFrames) list.shift();
    pending.set(String(courseId), list);
    return { action: 'pending', phash, timeMs, confirms: 1 };
  }

  /** 诊断：待定候选帧的内存占用（每帧 RGBA 原图，按课程分组） */
  function debug() {
    const courses = {};
    let frames = 0;
    let bytes = 0;
    for (const [key, list] of pending) {
      const itemBytes = list.reduce((n, c) => n + (c.bitmap?.data?.length || 0), 0);
      courses[key] = { frames: list.length, bytes: itemBytes };
      frames += list.length;
      bytes += itemBytes;
    }
    return { courses: Object.keys(courses).length, frames, bytes, detail: courses };
  }

  return { push, reset, debug, options: opts };
}

export { qualityGate, dhash, hammingDistance, contentStats, laplacianVariance };
