/**
 * 字幕行级判定（纯函数，不依赖 Electron）。
 * 阈值来自 E1 实验：行中心落在字幕带 33%–67%、宽度 ≥8%，可排除控制栏文字。
 */

export const NO_SUBTITLE_MS = 60_000;
export const MIN_VALID_SAMPLES = 30;
export const SUBTITLE_BACK_SAMPLES = 5;
export const OCR_GAP_RESET_MS = 10_000;

export interface SubtitleBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function cleanLine(text: string): string {
  return String(text || '').replace(/[\s\u3000]+/g, '');
}

/** 时间读数（00:12 / 01:02:03）不是字幕 */
export function isTimeLikeLine(text: string): boolean {
  const raw = cleanLine(text);
  if (!raw) return false;
  if (/^\d{1,2}[:：]\d{2}([/|｜])?$/.test(raw)) return true;
  if (/^\d{1,2}[:：]\d{2}([/|｜]\d{1,2}[:：]\d{2})?$/.test(raw)) return true;
  const digits = raw.replace(/[^\d]/g, '');
  return /[:：]/.test(raw) && /^\d{6,12}$/.test(digits);
}

const UI_HINTS = [
  '发个友善的弹幕见证当下', '弹幕', '倍速', '自动', '字幕', '设置', '画中画', '网页全屏', '全屏', '清晰度'
];

function bigrams(text: string) {
  const chars = [...cleanLine(text)];
  const set = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i += 1) set.add(chars[i] + chars[i + 1]);
  if (chars.length === 1) set.add(chars[0]);
  return set;
}

/** UI 文案模糊判定：OCR 常有 1–2 个字错（倍速→倍涑、设置→设罟） */
export function isUiLikeLine(text: string): boolean {
  const clean = cleanLine(text);
  if (!clean) return false;
  if (isTimeLikeLine(text)) return true;
  for (const hint of UI_HINTS) {
    const h = cleanLine(hint);
    if (!h) continue;
    if (clean.includes(h) || h.includes(clean)) return true;
    const a = bigrams(clean);
    const b = bigrams(h);
    if (!a.size || !b.size) continue;
    let hit = 0;
    for (const g of a) if (b.has(g)) hit += 1;
    if (hit / a.size >= 0.5) return true;
  }
  return false;
}

/** 居中的字幕行：非时间/UI 文本，中心在 33%–67%，宽度 ≥8% 字幕带 */
export function isCenteredSubtitle(box: SubtitleBox, bandWidth: number): boolean {
  if (!box || bandWidth <= 0) return false;
  if (cleanLine(box.text).length < 2) return false;
  if (isTimeLikeLine(box.text) || isUiLikeLine(box.text)) return false;
  const center = (box.x + box.width / 2) / bandWidth;
  const widthRatio = box.width / bandWidth;
  return center >= 0.33 && center <= 0.67 && widthRatio >= 0.08;
}

export interface SubtitleSample {
  at: number;
  ok: boolean;
  centered: boolean;
  playing: boolean;
}

/**
 * 连续无字幕计时：
 * - 只在“播放中 + OCR 成功”的采样上累计，暂停/失败不计时；
 * - 连续 60s 且有效采样 ≥30 才确认，避免 OCR 全失败被误判；
 * - 有字幕连续 5 个采样确认恢复；
 * - 恢复后进入冷却（默认 5 分钟），冷却期内不再自动确认。
 */
export class SubtitleTracker {
  private startAt: number | null = null;
  private valid = 0;
  private lastAt = 0;
  private centeredRun = 0;
  private cooldownUntil = 0;
  confirmed = false;

  reset() {
    this.startAt = null;
    this.valid = 0;
    this.lastAt = 0;
    this.centeredRun = 0;
    this.confirmed = false;
    this.cooldownUntil = 0;
  }

  feed(sample: SubtitleSample, cooldownMs = 5 * 60_000): 'confirmed' | 'subtitle-back' | null {
    if (!sample.playing) return null;
    if (!sample.ok) {
      if (this.lastAt && sample.at - this.lastAt > OCR_GAP_RESET_MS) {
        this.startAt = null;
        this.valid = 0;
      }
      return null;
    }
    this.centeredRun = sample.centered ? this.centeredRun + 1 : 0;
    if (sample.centered) {
      this.startAt = null;
      this.valid = 0;
      if (this.confirmed && this.centeredRun >= SUBTITLE_BACK_SAMPLES) {
        this.confirmed = false;
        this.cooldownUntil = sample.at + cooldownMs;
        return 'subtitle-back';
      }
      return null;
    }
    this.valid += 1;
    this.lastAt = sample.at;
    if (this.startAt == null) this.startAt = sample.at;
    if (
      !this.confirmed &&
      this.valid >= MIN_VALID_SAMPLES &&
      sample.at - this.startAt >= NO_SUBTITLE_MS &&
      sample.at >= this.cooldownUntil
    ) {
      this.confirmed = true;
      return 'confirmed';
    }
    return null;
  }
}
