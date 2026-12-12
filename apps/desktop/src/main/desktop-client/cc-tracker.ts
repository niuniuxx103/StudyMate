/**
 * 屏幕字幕轨（CC）时间轴跟踪（纯函数，不依赖 Electron）。
 *
 * 播放器上已经渲染出 CC 字幕时，OCR 每拍到的是一句“当前显示”的字幕；
 * 这里按播放器时间轴把连续相同的文本合并成一段，文本变化时关闭上一段。
 * 与旧的“固定 +2.5s / 2s 节流”不同，段起止来自播放器时钟，可直接用于
 * 知识点分块与引用回跳。
 */

export type CcSource = 'official_sub' | 'ai_sub';

export interface CcSample {
  /** 播放器时间轴（毫秒），来自进度 OCR / 时间锚点 */
  atMs: number;
  text: string;
  /** 是否是居中的播放器字幕行（控制栏/UI 文本不算） */
  centered: boolean;
}

export interface CcSegment {
  startMs: number;
  endMs: number;
  text: string;
  source: CcSource;
  lang: string | null;
}

/** 连续多少拍没有字幕才认为这一句结束，避免 OCR 单帧漏检把句子切碎 */
const BLANK_CLOSE_SAMPLES = 2;
/** 单段最短时长；OCR 采样 1s 一拍，小于该值多半是抖动 */
const MIN_SEGMENT_MS = 300;

function clean(text: string) {
  return String(text || '').replace(/\s+/g, '').trim();
}

export class CcTracker {
  private active: { startMs: number; text: string } | null = null;
  private blankRun = 0;
  private lastAtMs = 0;
  private coveredMs = 0;

  constructor(
    private source: CcSource = 'official_sub',
    private lang: string | null = 'zh'
  ) {}

  reset() {
    this.active = null;
    this.blankRun = 0;
    this.lastAtMs = 0;
    this.coveredMs = 0;
  }

  /** 已累计覆盖的字幕时长（各段不重叠，直接累加） */
  get covered() {
    return this.coveredMs;
  }

  get currentText() {
    return this.active?.text || '';
  }

  /**
   * 喂入一次 OCR 采样。
   * @returns 关闭并产出的上一段字幕（文本变化 / 连续无字幕时）
   */
  feed(sample: CcSample): CcSegment | null {
    const at = Math.max(0, Math.round(Number(sample.atMs) || 0));
    const text = sample.centered ? clean(sample.text) : '';
    // 播放器回跳/拖动进度：当前句作废，重新按新时间轴开始
    if (this.active && at + 1000 < this.lastAtMs) {
      const closed = this.close(this.lastAtMs);
      this.active = null;
      this.blankRun = 0;
      return closed;
    }
    this.lastAtMs = at;

    if (!text) {
      this.blankRun += 1;
      if (this.active && this.blankRun >= BLANK_CLOSE_SAMPLES) {
        const closed = this.close(at);
        this.active = null;
        return closed;
      }
      return null;
    }

    this.blankRun = 0;
    if (this.active && this.active.text === text) return null;
    const closed = this.active ? this.close(at) : null;
    this.active = { startMs: at, text };
    return closed;
  }

  /** 会话结束/切换时收口当前句 */
  flush(atMs?: number): CcSegment | null {
    if (!this.active) return null;
    const at = Math.max(this.active.startMs + MIN_SEGMENT_MS, Math.round(Number(atMs) || this.lastAtMs));
    const closed = this.close(at);
    this.active = null;
    return closed;
  }

  private close(atMs: number): CcSegment {
    const startMs = this.active?.startMs ?? atMs;
    const endMs = Math.max(startMs + MIN_SEGMENT_MS, Math.round(atMs));
    const seg: CcSegment = {
      startMs,
      endMs,
      text: this.active?.text || '',
      source: this.source,
      lang: this.lang
    };
    this.coveredMs += endMs - startMs;
    return seg;
  }
}
