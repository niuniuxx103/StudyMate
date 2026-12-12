/**
 * 满屏课件判定（几何部分）：
 * 扩展上报 videoRect + viewport + 播放器模式，主进程按设计文档 6.3 的阈值判定。
 * visibleRatio >= 0.85 且宽高比接近 16:9/16:10 且处于宽屏/网页全屏/系统全屏之一。
 * 进入需连续 2s、退出需连续 3s（滞回）。
 */
export const GEOMETRY_DEFAULTS = {
  enterRatio: 0.85,
  exitRatio: 0.75,
  /** 宽高比可接受区间（16:9≈1.78，16:10=1.6，容许轻微裁切） */
  minAspect: 1.5,
  maxAspect: 1.95,
  /** 播放器模式未知时的兜底阈值 */
  strictRatio: 0.92,
  enterHoldMs: 2000,
  exitHoldMs: 3000,
  minSegmentMs: 8000
};

export const PLAYER_MODES = ['fullscreen', 'webscreen', 'wide', 'normal'];

function overlap(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/** 视频区域与视口的交集面积占视口面积的比例 */
export function visibleRatio(videoRect, viewport) {
  if (!videoRect || !viewport || !viewport.width || !viewport.height) return 0;
  const w = overlap(videoRect.x, videoRect.x + videoRect.width, 0, viewport.width);
  const h = overlap(videoRect.y, videoRect.y + videoRect.height, 0, viewport.height);
  if (!w || !h) return 0;
  return (w * h) / (viewport.width * viewport.height);
}

/** 宽高比是否接近 16:9 / 16:10 */
export function aspectOk(videoRect, opts = GEOMETRY_DEFAULTS) {
  if (!videoRect || !videoRect.width || !videoRect.height) return false;
  const aspect = videoRect.width / videoRect.height;
  return aspect >= opts.minAspect && aspect <= opts.maxAspect;
}

/**
 * 单帧几何判定（无滞回）
 * @returns {{fullBleed:boolean, ratio:number, aspect:number, mode:string|null, reason:string}}
 */
export function judgeGeometry(page, opts = GEOMETRY_DEFAULTS) {
  const rect = page && page.videoRect;
  const viewport = page && (page.viewport || page.screen);
  const ratio = visibleRatio(rect, viewport);
  const aspect = rect && rect.height ? rect.width / rect.height : 0;
  const mode = (page && page.playerMode) || (page && page.fullscreen ? 'fullscreen' : null);
  const inMode = mode === 'fullscreen' || mode === 'webscreen' || mode === 'wide';
  const geometryOk = ratio >= opts.enterRatio && aspectOk(rect, opts);
  let reason = 'ok';
  if (!rect) reason = 'no-video-rect';
  else if (!page.hasVideo) reason = 'no-video';
  else if (ratio < opts.enterRatio) reason = 'ratio-low';
  else if (!aspectOk(rect, opts)) reason = 'aspect-off';
  else if (!inMode) {
    // 播放器模式拿不到时，用更严格的占比兜底，避免把普通页面误判成满屏
    if (ratio < opts.strictRatio) return { fullBleed: false, ratio, aspect, mode, reason: 'mode-unknown' };
    reason = 'mode-fallback';
  }
  return { fullBleed: geometryOk, ratio, aspect, mode, reason };
}

/**
 * 带滞回的满屏状态追踪器（纯内存）
 * push(page, now) → {active, ratio, reason, since, changed}
 */
export class FullscreenTracker {
  constructor(opts = {}) {
    this.opts = { ...GEOMETRY_DEFAULTS, ...opts };
    this.active = false;
    this.ratio = 0;
    this.reason = 'idle';
    this.since = 0;
    this.pendingSince = 0;
    this.pendingKind = null;
  }

  reset(now = Date.now()) {
    this.active = false;
    this.ratio = 0;
    this.reason = 'idle';
    this.since = now;
    this.pendingSince = 0;
    this.pendingKind = null;
    return this.state(now);
  }

  state(now = Date.now()) {
    return {
      active: this.active,
      ratio: Math.round(this.ratio * 1000) / 1000,
      reason: this.reason,
      since: this.since,
      durationMs: this.active ? now - this.since : 0
    };
  }

  push(page, now = Date.now()) {
    const g = judgeGeometry(page, this.opts);
    this.ratio = g.ratio;
    const changed = [];
    if (!this.active) {
      if (g.fullBleed) {
        if (this.pendingKind !== 'enter') {
          this.pendingKind = 'enter';
          this.pendingSince = now;
        }
        if (now - this.pendingSince >= this.opts.enterHoldMs) {
          this.active = true;
          this.since = now;
          this.pendingKind = null;
          this.reason = 'entered';
          changed.push('enter');
        } else {
          this.reason = 'entering';
        }
      } else {
        this.pendingKind = null;
        this.pendingSince = 0;
        this.reason = g.reason;
      }
    } else {
      if (!g.fullBleed && g.ratio < this.opts.exitRatio) {
        if (this.pendingKind !== 'exit') {
          this.pendingKind = 'exit';
          this.pendingSince = now;
        }
        if (now - this.pendingSince >= this.opts.exitHoldMs) {
          this.active = false;
          this.since = now;
          this.pendingKind = null;
          this.reason = 'exited';
          changed.push('exit');
        } else {
          this.reason = 'exiting';
        }
      } else {
        this.pendingKind = null;
        this.pendingSince = 0;
        this.reason = g.reason;
      }
    }
    return { ...this.state(now), changed };
  }
}
