/**
 * 播放时间锚点。
 * - 有字幕文本：把 OCR 文本对齐到课程字幕 cue，取 cue 内的时间（high）；
 * - 有播放器时间读数：直接以读数为锚点，并用相邻读数估计倍速（high）；
 * - 连续 30 s 没有新观测：按最后一次速率外推并降级（medium/low），不阻断截帧。
 *
 * 倍速下不能再用“1 秒墙钟 = 1 秒视频”的假设；所有推进统一乘 rate。
 */

export interface Cue {
  id: number;
  startMs: number;
  endMs: number;
  text: string;
}

export type AnchorSource = 'ocr-subtitle' | 'wallclock' | 'progress-ocr';
export type AnchorConfidence = 'high' | 'medium' | 'low';

export interface Anchor {
  ms: number;
  source: AnchorSource;
  confidence: AnchorConfidence;
  cueId?: number | null;
  at: number;
  rate: number;
  totalMs: number | null;
}

export const ANCHOR = {
  degradeAfterMs: 30_000,
  seekBackToleranceMs: 10_000,
  matchThreshold: 0.6,
  minMatchChars: 4
} as const;

/** 倍速估计参数：观测窗口、EMA、标准档位吸附与合理范围 */
export const RATE = {
  min: 0.5,
  max: 3,
  emaAlpha: 0.6,
  /** 两次读数至少间隔这么久才参与速率估计（秒级读数需要更长基线） */
  minWindowMs: 8_000,
  /** 与“当前速率外推”相差超过该值，视为拖动 */
  seekToleranceMs: 3_000,
  seekRatio: 0.35,
  /** 与标准档位的相对误差小于该值时吸附 */
  snapTolerance: 0.06,
  /** 超过这么久没有进度读数，置信度降级 */
  staleMs: 15_000,
  standards: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]
} as const;

export function normalizeSubtitle(text: string) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:："'“”‘’（）()《》\-—…·]/g, '');
}

/** 最长公共子串长度（两行滚动数组，中文短句足够快） */
export function longestCommonSubstring(a: string, b: string) {
  if (!a || !b) return 0;
  const prev = new Uint16Array(b.length + 1);
  const cur = new Uint16Array(b.length + 1);
  let best = 0;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0;
      if (cur[j] > best) best = cur[j];
    }
    prev.set(cur);
    cur.fill(0);
  }
  return best;
}

export function matchCue(text: string, cues: Cue[]): { cue: Cue; score: number; atMs: number } | null {
  const target = normalizeSubtitle(text);
  if (target.length < ANCHOR.minMatchChars || !cues.length) return null;
  let best: { cue: Cue; lcs: number } | null = null;
  for (const cue of cues) {
    const base = normalizeSubtitle(cue.text);
    if (!base) continue;
    const lcs = longestCommonSubstring(target, base);
    if (!best || lcs > best.lcs) best = { cue, lcs };
  }
  if (!best) return null;
  const denom = Math.min(target.length, normalizeSubtitle(best.cue.text).length);
  const score = denom ? best.lcs / denom : 0;
  if (best.lcs < ANCHOR.minMatchChars || score < ANCHOR.matchThreshold) return null;
  // 字幕在整条 cue 期间是静态的，OCR 只能标识“当前是哪条 cue”，无法据此推断 cue 内进度；
  // 因此锚点取 cue 起点（用 cue 终点会系统性高估一个 cue 时长）。若当前锚点已在该 cue 内，
  // onMatch 的倒退容差会保留更靠前的时间，不会倒退。
  return { cue: best.cue, score, atMs: best.cue.startMs };
}

function clampRate(rate: number) {
  return Math.max(RATE.min, Math.min(RATE.max, rate));
}

/** 吸附到标准倍速档位，减少秒级读数的量化噪声 */
export function snapRate(rate: number) {
  const clamped = clampRate(rate);
  for (const std of RATE.standards) {
    if (Math.abs(clamped - std) <= std * RATE.snapTolerance) return std;
  }
  return Math.round(clamped * 100) / 100;
}

export class TimeAnchor {
  private baseMs = 0;
  private playStartedAt: number | null = null;
  private playing = false;
  private rate = 1;
  private rateSource: 'default' | 'progress' = 'default';
  private totalMs: number | null = null;
  private source: AnchorSource = 'wallclock';
  private confidence: AnchorConfidence = 'low';
  private cueId: number | null = null;
  private lastMatchAt = 0;
  private lastProgressAt = 0;
  /** 速率估计的滑动窗口起点（只在成功更新或拖动后重置） */
  private rateRef: { elapsedMs: number; at: number } | null = null;
  /**
   * 候选倍速：单次窗口无法区分“变速”和“向前拖动”，
   * 同一候选连续出现两次才采纳；拖动通常下一窗口就回到原速率，不会误改。
   */
  private rateCandidate: number | null = null;
  private rateCandidateHits = 0;
  private at = Date.now();

  constructor(opts: { fallbackStartMs?: number } = {}) {
    this.baseMs = Math.max(0, Number(opts.fallbackStartMs) || 0);
  }

  setPlaying(playing: boolean, now = Date.now()) {
    if (playing) {
      if (!this.playing) {
        this.playing = true;
        if (this.playStartedAt == null) this.playStartedAt = now;
      }
      return;
    }
    if (this.playing) {
      this.baseMs = this.msAt(now);
      this.playStartedAt = null;
      this.playing = false;
    }
  }

  /**
   * 播放器时间读数（控制栏 “已播放 / 总时长”）。
   * - 读数本身就是权威锚点：每次都以 elapsed 重锚；
   * - 两次读数之间的视频时间差 / 墙钟差 = 倍速；
   * - 与按当前倍速外推的结果差太多，说明发生了拖动，只重锚不更新倍速。
   */
  onProgress(elapsedMs: number, totalMs: number | null = null, now = Date.now()): Anchor {
    const elapsed = Math.max(0, Math.round(Number(elapsedMs) || 0));
    const total = Number(totalMs) > 0 ? Math.round(Number(totalMs)) : null;
    if (total) this.totalMs = this.totalMs ? Math.max(this.totalMs, total) : total;

    if (!this.rateRef) this.rateRef = { elapsedMs: elapsed, at: now };
    const dw = now - this.rateRef.at;
    if (dw >= RATE.minWindowMs) {
      const dv = elapsed - this.rateRef.elapsedMs;
      if (dv < 0) {
        // 倒退一定是拖动
        this.rateCandidate = null;
        this.rateCandidateHits = 0;
      } else {
        // dv 与 dw 都以毫秒计，比值直接就是倍速
        const raw = dv / dw;
        if (raw >= RATE.min && raw <= RATE.max) {
          if (Math.abs(raw - this.rate) <= 0.2) {
            // 与当前倍速一致：平滑并吸附
            this.rate = snapRate(this.rate + (raw - this.rate) * RATE.emaAlpha);
            this.rateSource = 'progress';
            this.rateCandidate = null;
            this.rateCandidateHits = 0;
          } else if (this.rateCandidate != null && Math.abs(raw - this.rateCandidate) <= 0.3) {
            // 同一候选连续出现两次，才认为是真的变速
            this.rateCandidate = (this.rateCandidate + raw) / 2;
            this.rateCandidateHits += 1;
            if (this.rateCandidateHits >= 2) {
              this.rate = snapRate(this.rateCandidate);
              this.rateSource = 'progress';
              this.rateCandidate = null;
              this.rateCandidateHits = 0;
            }
          } else {
            this.rateCandidate = raw;
            this.rateCandidateHits = 1;
          }
        } else {
          // 超出合理倍速范围：大概率是前跳
          this.rateCandidate = null;
          this.rateCandidateHits = 0;
        }
      }
      // 无论是否采纳，都把窗口推进到最新读数，避免一次跳转长期污染速率
      this.rateRef = { elapsedMs: elapsed, at: now };
    }

    this.lastProgressAt = now;
    this.baseMs = elapsed;
    this.playStartedAt = this.playing ? now : null;
    this.source = 'progress-ocr';
    this.confidence = 'high';
    this.at = now;
    return this.current(now);
  }

  onOcrMatch(cue: Cue, text: string, now = Date.now()): Anchor {
    const matched = matchCue(text, [cue]);
    const target = matched ? matched.atMs : cue.startMs;
    return this.onMatch(cue, target, now);
  }

  /** 用已匹配好的 cue 与文本推进锚点（驱动内已算过一次 matchCue） */
  onMatch(cue: Cue, atMs: number, now = Date.now()): Anchor {
    const current = this.msAt(now);
    // 重复字幕/识别抖动不让时间倒退；超过 10 s 的倒退视为用户拖动
    if (atMs >= current || current - atMs > ANCHOR.seekBackToleranceMs) {
      this.baseMs = Math.max(0, atMs);
      if (this.playing) this.playStartedAt = now;
    }
    this.source = 'ocr-subtitle';
    this.confidence = 'high';
    this.cueId = cue.id;
    this.lastMatchAt = now;
    this.at = now;
    return this.current(now);
  }

  onNoMatch(now = Date.now()) {
    if (this.source === 'ocr-subtitle' && now - this.lastMatchAt >= ANCHOR.degradeAfterMs) {
      this.baseMs = this.msAt(now);
      if (this.playing) this.playStartedAt = now;
      // 有进度读数时仍按 progress 外推；否则保留最后一次倍速，绝不回落到 1x
      this.source = this.lastProgressAt ? 'progress-ocr' : 'wallclock';
      this.confidence = now - this.lastProgressAt <= RATE.staleMs ? 'high' : 'medium';
      this.cueId = null;
      this.at = now;
    }
  }

  private msAt(now: number) {
    const raw =
      this.playStartedAt == null
        ? this.baseMs
        : this.baseMs + Math.max(0, now - this.playStartedAt) * this.rate;
    if (this.totalMs && this.totalMs > 0) return Math.min(raw, this.totalMs);
    return raw;
  }

  private effectiveConfidence(now: number): AnchorConfidence {
    if (this.playStartedAt == null) return this.confidence;
    if (this.lastProgressAt && now - this.lastProgressAt <= RATE.staleMs) return 'high';
    if (this.lastMatchAt && now - this.lastMatchAt <= ANCHOR.degradeAfterMs) return 'high';
    if (this.rateSource === 'progress') return 'medium';
    return this.confidence === 'high' ? 'medium' : this.confidence;
  }

  current(now = Date.now()): Anchor {
    if (this.playStartedAt != null) this.at = now;
    return {
      ms: Math.round(this.msAt(now)),
      source: this.source,
      confidence: this.effectiveConfidence(now),
      cueId: this.cueId,
      at: now,
      rate: this.rate,
      totalMs: this.totalMs
    };
  }

  getRate() {
    return this.rate;
  }

  getTotalMs() {
    return this.totalMs;
  }

  /** 剩余时长；没有总时长读数时返回 null（不猜） */
  remainingMs(now = Date.now()): number | null {
    if (!this.totalMs) return null;
    return Math.max(0, Math.round(this.totalMs - this.msAt(now)));
  }

  reset(startMs = 0) {
    this.baseMs = Math.max(0, Number(startMs) || 0);
    this.playStartedAt = null;
    this.playing = false;
    this.rate = 1;
    this.rateSource = 'default';
    this.totalMs = null;
    this.source = 'wallclock';
    this.confidence = 'low';
    this.cueId = null;
    this.lastMatchAt = 0;
    this.lastProgressAt = 0;
    this.rateRef = null;
    this.rateCandidate = null;
    this.rateCandidateHits = 0;
    this.at = Date.now();
  }
}
