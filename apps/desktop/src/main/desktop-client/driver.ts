/**
 * B 站桌面客户端采集驱动。
 *
 * 每条 tick：窗口探测 → 选窗 → 窗口源抓帧 → 帧守卫 → 实时布局裁剪
 *          → 字幕 OCR / 时间锚点 → 现有截帧流水线 → core 上报。
 * 最小化/托盘/切虚拟桌面统一按 missing 暂停；恢复后自动续采。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  SlideStore,
  createSlidePipeline,
  encodePng,
  resizeBitmap,
  analyzePage,
  createPageTracker,
  type PipelineResult
} from '@cc/capture';
import { requestCore } from '../core-client';
import { BASE_DIR, log } from '../logger';
import {
  pickWindow,
  explainPick,
  probeWindows,
  startLockWatch,
  type ClientWindow,
  type WindowProbe
} from './window-state';
import { measureLayout, cropBitmap, contentCropOf, type Bitmap, type LayoutResult } from './layout';
import {
  FRAME_GUARD,
  isBlackFrame,
  isUnchangedFrame,
  makeSig,
  verdict,
  type FrameSig
} from './frame-guard';
import { ocrSubtitleBand, ocrHeaderBand, ocrRegion } from './subtitle-ocr';
import { readPlayerTime } from './player-progress-ocr';
import { TimeAnchor, matchCue, type Cue } from './time-anchor';
import { resolveBinding, type CourseBinding } from './binding';
import { effectiveCaptureEnabled, getAutomation, setSkip } from './automation-store';
import { hasConsent, skipActive } from './automation-policy';
import {
  AUTO_SCORE,
  MIN_AUTO_MS,
  PROMPT_SCORE,
  desktopFingerprint,
  scoreCourse
} from './auto-capture';
import { asrService, type AsrContext } from './asr-service';
import { captureStream } from './capture-stream';
import { SubtitleTracker } from './subtitle-lines';
import { CcTracker, type CcSegment } from './cc-tracker';
import { fetchOfficialTrack } from './cc-subtitle';
import { rawFrames } from './raw-frames';

const TICK_MS = 1000;
const PROBE_TTL_MS = 1500;
const CAPTURE_INTERVAL_MS = 2000;
const OCR_INTERVAL_MS = 1000;
const PROGRESS_INTERVAL_MS = 3000;
const ACTIVITY_WINDOW_MS = 5000;
const SESSION_RETRY_MS = 5000;
const MAX_EDGE = 1280;
/** 字幕覆盖率达到 60% 时优先用字幕；低于阈值保留 ASR 补洞 */
const CC_COVERAGE_THRESHOLD = 0.6;

export interface DesktopCaptureStatus {
  enabled: boolean;
  state: 'idle' | 'live' | 'paused' | 'error';
  reason: string;
  since: number;
  title: string | null;
  hwnd: number | null;
  courseId: number | null;
  sessionId: number | null;
  anchor: { ms: number; source: string; confidence: string; rate?: number; totalMs?: number | null } | null;
  ocr: { atMs: number; text: string; cueId: number | null; matched: boolean } | null;
  progress: { atMs: number; elapsedMs: number; totalMs: number | null; rate: number; source: string } | null;
  nearEnd: { firedAt: number; remainingMs: number; source: string; totalMs: number | null } | null;
  lastFrame: { atMs: number; meanLuma: number; blackRatio: number; ham: number; changeRatio: number } | null;
  probeDegraded: boolean;
}

export interface NearEndInfo {
  courseId: number;
  sessionId: number;
  title: string | null;
  remainingMs: number;
  totalMs: number | null;
  rate: number;
  source: 'time-ocr' | 'end-screen';
}

/** 自动采集事件：start=已自动开始；prompt=分数够提示但不够自动；
 *  asr-start=无字幕已自动转写；model-needed=需要下载语音模型；model-disk=磁盘不足；
 *  asr-silent=10 分钟无有效语音已停；auto-idle=10 分钟未播放已暂停 */
export interface AutoEvent {
  type: 'start' | 'prompt' | 'asr-start' | 'model-needed' | 'model-disk' | 'asr-silent' | 'auto-idle';
  title: string;
  fingerprint: string;
  score?: number;
  hits?: string[];
  totalMs?: number | null;
}

function isHomeTitle(title: string) {
  const t = String(title || '').trim();
  return /^哔哩哔哩\s*[（(]/.test(t) || t === '哔哩哔哩';
}

function pauseReason(windows: ClientWindow[]) {
  const relevant = windows.filter((w) => String(w.title || '').trim() && !isHomeTitle(w.title));
  if (relevant.some((w) => !w.visible && !w.iconic)) return 'tray-hidden';
  if (relevant.some((w) => w.visible && w.onDesktop === false)) return 'other-desktop';
  if (relevant.some((w) => w.iconic)) return 'minimized';
  return 'no-window';
}

export class DesktopCaptureDriver {
  // CC_CAPTURE_DIR 仅供自测隔离：避免压测生成的课件页写进真实课程的 captures 目录
  private store = new SlideStore({
    rootDir: process.env.CC_CAPTURE_DIR || path.join(BASE_DIR, 'captures')
  });
  private pipeline = createSlidePipeline({
    store: this.store
  });
  /** 换页判定：标题文本指纹 + 缩略图栏 + 版面，整帧哈希只兜底 */
  private tracker = createPageTracker();
  private headerOcrAt = 0;
  private headerTitle = '';
  private headerSig = '';
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private enabled = false;

  private probeAt = 0;
  private probe: WindowProbe | null = null;
  private lastWin: ClientWindow | null = null;

  private hwnd: number | null = null;
  private title: string | null = null;
  private binding: CourseBinding | null = null;
  private courseId: number | null = null;
  private sessionId: number | null = null;
  private sessionAttemptAt = 0;
  private pendingTitle: string | null = null;
  private pendingCount = 0;

  private sig: FrameSig | null = null;
  /** 上一次签名使用的窗口内容区裁剪；变化时作废旧签名，避免尺寸切换造成假变化 */
  private sigCropKey = '';
  private frozenRun = 0;
  private blackRun = 0;
  private lastChangeAt = 0;
  private lastActivityAt = 0;

  private anchor = new TimeAnchor();
  private cues: Cue[] = [];
  private cuesCourseId: number | null = null;
  private ocrAt = 0;
  private lastOcrText = '';
  private lastCueReportAt = 0;
  private ocrInfo: DesktopCaptureStatus['ocr'] = null;
  // 屏幕字幕轨（CC）：按播放器时间轴合并句子，直接入库
  private ccTracker = new CcTracker('official_sub', 'zh');
  private ccCoveredMs = 0;
  private ccDurationMs: number | null = null;
  private ccSubtitleActive = false;
  private ccApiTried = false;
  private ccApiDueAt = 0;
  private ccRouteLogged = '';
  private progressAt = 0;
  private progressInfo: DesktopCaptureStatus['progress'] = null;
  private nearEndInfo: DesktopCaptureStatus['nearEnd'] = null;
  private nearEndFiredFor: number | null = null;
  private lastReportedTotal = 0;
  private nearEndCb: ((info: NearEndInfo) => void) | null = null;

  private state: DesktopCaptureStatus['state'] = 'idle';
  private reason = 'idle';
  private since = Date.now();
  private lastShotAt = 0;
  private lastFrame: DesktopCaptureStatus['lastFrame'] = null;
  private probeDegraded = false;
  private layoutFailures = 0;
  private healthListener: (() => void) | null = null;

  // 自动采集（P1）：autoArmed 表示策略允许自动；autoActive 表示当前视频已自动开始
  private autoArmed = false;
  private autoActive = false;
  private autoCb: ((event: AutoEvent) => void) | null = null;
  private autoWatchTitle: string | null = null;
  private autoWatchFp: string | null = null;
  private autoTotalMs: number | null = null;
  private autoProgress: Array<{ at: number; ms: number }> = [];
  private autoAnchorRef: { ms: number; at: number } | null = null;
  private autoPromptedFor: string | null = null;
  private autoHistory = { at: 0, fps: new Set<string>() };

  // 无字幕自动转写（P2）
  private subtitleTracker = new SubtitleTracker();
  private asrArmed = false;
  private asrAutoActive = false;
  private asrSuspended = false;
  private modelPromptedFor: string | null = null;
  private modelApprovedFor: string | null = null;
  private asrSilentSince: number | null = null;
  private asrTranscriptsRef = 0;
  private asrHoldUntil = 0;
  private autoHoldUntil = 0;
  private autoDecision: {
    at: number;
    title: string;
    score: number;
    hits: string[];
    totalMs: number | null;
    reason: 'auto' | 'prompt' | 'confirming' | 'duration' | 'score' | 'skipped' | 'manual';
  } | null = null;

  onAuto(cb: (event: AutoEvent) => void) {
    this.autoCb = cb;
  }

  setAutoArmed(armed: boolean) {
    const next = Boolean(armed);
    if (next === this.autoArmed) return;
    this.autoArmed = next;
    if (!next) this.resetAuto('auto_disarmed');
  }

  /** 供 snapshot 展示五态：candidateOk=已自动开始，playing=画面仍活跃 */
  automationRuntime() {
    return {
      candidateOk: this.autoActive,
      playing: this.lastActivityAt > 0 && Date.now() - this.lastActivityAt <= ACTIVITY_WINDOW_MS,
      fingerprint: this.autoWatchFp
    };
  }

  /** 供工作台展示“为什么自动开了/没开” */
  autoDecisionInfo() {
    return this.autoDecision;
  }

  /** 资源守卫：只暂停自动来源，手动会话不静默杀 */
  handleMemoryPressure(level: 'asr' | 'capture') {
    if (level === 'asr') {
      if (!this.asrAutoActive) return false;
      this.asrSuspended = true;
      this.asrAutoActive = false;
      this.asrHoldUntil = Date.now() + 10 * 60_000;
      void asrService.setEnabled(false);
      log('capture', '内存守卫：暂停自动语音转写');
      return true;
    }
    if (!this.autoActive) return false;
    this.autoHoldUntil = Date.now() + 10 * 60_000;
    this.resetAuto('memory_pressure');
    this.resetSubtitleAuto('memory_pressure');
    log('capture', '内存守卫：暂停自动采集');
    return true;
  }

  /** 供 snapshot 展示 ASR 五态 */
  asrAutomationRuntime() {
    return {
      noSubtitleConfirmed: this.subtitleTracker.confirmed,
      suspended: this.asrSuspended,
      fingerprint: this.autoWatchFp || this.binding?.fingerprint || null
    };
  }

  setAsrArmed(armed: boolean) {
    const next = Boolean(armed);
    if (next === this.asrArmed) return;
    this.asrArmed = next;
    if (!next) {
      this.resetSubtitleAuto('asr_disarmed');
    } else {
      this.subtitleTracker.reset();
      this.asrSuspended = false;
    }
  }

  /** 模型询问结果：download=true 后才允许启用自动转写 */
  approveAsrModel(download: boolean) {
    const fp = this.currentFingerprint();
    if (!this.asrArmed || !this.subtitleTracker.confirmed) {
      return { ok: false, reason: 'not-needed' };
    }
    if (!download) {
      this.modelPromptedFor = fp;
      log('capture', '用户暂不下载语音模型', { title: this.title });
      return { ok: false };
    }
    if (!this.hasDiskSpace()) {
      log('capture', '磁盘空间不足，取消语音模型下载');
      return { ok: false, reason: 'disk' };
    }
    this.modelApprovedFor = fp;
    void this.enableAutoAsr();
    return { ok: true };
  }

  private currentFingerprint(): string | null {
    return (
      this.autoWatchFp ||
      (this.title ? desktopFingerprint(this.title, this.binding?.aid ?? null) : null)
    );
  }

  private hasDiskSpace(minBytes = 1024 * 1024 * 1024) {
    try {
      const st = fs.statfsSync(app.getPath('userData'));
      return st.bavail * st.bsize >= minBytes;
    } catch {
      // 读不到磁盘信息时不阻塞（交给下载失败处理）
      return true;
    }
  }

  private async enableAutoAsr() {
    if (this.asrAutoActive) return;
    if (this.ccSubtitleActive) return;
    if (!this.asrArmed || !this.subtitleTracker.confirmed) return;
    this.asrAutoActive = true;
    this.asrSuspended = false;
    this.asrSilentSince = null;
    this.asrTranscriptsRef = asrService.status().stats.transcripts;
    await asrService.setEnabled(true);
    const fp = this.currentFingerprint();
    log('capture', '无字幕自动转写已开启', {
      title: this.title,
      model: asrService.status().model.state,
      fingerprint: fp
    });
    try {
      this.autoCb?.({
        type: 'asr-start',
        title: this.title || '',
        fingerprint: fp || ''
      });
    } catch {
      /* 提示失败不影响转写 */
    }
  }

  private resetSubtitleAuto(reason: string) {
    this.subtitleTracker.reset();
    this.asrSuspended = false;
    this.asrSilentSince = null;
    this.modelPromptedFor = null;
    this.modelApprovedFor = null;
    if (this.asrAutoActive) {
      this.asrAutoActive = false;
      void asrService.setEnabled(false);
      log('capture', '自动转写已暂停', { reason });
    }
  }

  /** 字幕状态变化后决定是否自动开启/暂停转写 */
  private updateAutoAsr() {
    if (!this.asrArmed) return;
    if (Date.now() < this.asrHoldUntil) return;
    // 已有高覆盖字幕：不再启动 ASR，避免同一节课重复转写
    if (this.ccSubtitleActive) {
      if (this.asrAutoActive) {
        this.asrAutoActive = false;
        this.asrSuspended = true;
        void asrService.setEnabled(false);
        log('capture', '字幕覆盖充足，暂停语音转写');
      }
      return;
    }
    if (!this.subtitleTracker.confirmed) {
      if (this.asrAutoActive) {
        this.asrSuspended = true;
        this.asrAutoActive = false;
        void asrService.setEnabled(false);
        log('capture', '检测到字幕，自动暂停语音转写');
      }
      return;
    }
    if (this.asrAutoActive) return;
    const fp = this.currentFingerprint();
    const modelState = asrService.status().model.state;
    if (modelState === 'ready' || modelState === 'downloading' || this.modelApprovedFor === fp) {
      void this.enableAutoAsr();
      return;
    }
    if (this.modelPromptedFor === fp) return;
    this.modelPromptedFor = fp;
    const title = this.title || '';
    if (!this.hasDiskSpace()) {
      log('capture', '磁盘空间不足，无法下载语音模型');
      try {
        this.autoCb?.({ type: 'model-disk', title, fingerprint: fp || '' });
      } catch {
        /* 提示失败不影响采集 */
      }
      return;
    }
    log('capture', '无字幕视频需要下载语音模型，等待用户确认', { title });
    try {
      this.autoCb?.({ type: 'model-needed', title, fingerprint: fp || '' });
    } catch {
      /* 提示失败不影响采集 */
    }
  }

  /** 气泡「停止」：只跳过当前视频（本次 24h / 不是课程 30d），不改全局开关 */
  stopAuto(reason: 'once' | 'not-course' = 'once') {
    const fp =
      this.autoWatchFp ||
      (this.title ? desktopFingerprint(this.title, this.binding?.aid ?? null) : null);
    if (fp) {
      const until = Date.now() + (reason === 'not-course' ? 30 * 24 * 3600_000 : 24 * 3600_000);
      setSkip(fp, until);
      log('capture', '自动采集已停止并记住', {
        reason,
        title: this.autoWatchTitle || this.title,
        until
      });
    }
    this.resetAuto(`auto_${reason}`);
    return { ok: Boolean(fp), fingerprint: fp };
  }

  /** 点击提示气泡：只对当前视频开始，不写全局 override */
  acceptAutoPrompt() {
    if (this.enabled || !this.autoWatchFp || !this.autoWatchTitle) return false;
    if (!this.autoAllowedFor(this.autoWatchFp)) return false;
    this.beginAuto(this.autoWatchTitle, this.autoWatchFp, 0, ['用户确认']);
    return true;
  }

  private autoAllowedFor(fingerprint: string | null) {
    if (!this.autoArmed) return false;
    if (Date.now() < this.autoHoldUntil) return false;
    return !skipActive(getAutomation().capture, fingerprint);
  }

  private resetAuto(reason: string, stopSession = true) {
    const wasActive = this.autoActive;
    this.autoActive = false;
    this.autoWatchTitle = null;
    this.autoWatchFp = null;
    this.autoTotalMs = null;
    this.autoProgress = [];
    this.autoAnchorRef = null;
    this.autoPromptedFor = null;
    this.sig = null;
    this.sigCropKey = '';
    if (stopSession && wasActive && !this.enabled) void this.stopSession(reason);
  }

  private async historyHas(fingerprint: string): Promise<boolean> {
    const now = Date.now();
    if (now - this.autoHistory.at > 60_000) {
      const res = await requestCore('desktop.recent', { limit: 20 }, 4000);
      const list = Array.isArray(res?.result?.courses) ? res.result.courses : [];
      this.autoHistory = {
        at: now,
        fps: new Set(list.map((c: Record<string, unknown>) => String(c.fingerprint || '')).filter(Boolean))
      };
    }
    return this.autoHistory.fps.has(fingerprint);
  }

  private beginAuto(title: string, fingerprint: string, score: number, hits: string[]) {
    this.autoActive = true;
    this.autoPromptedFor = fingerprint;
    this.setHealth('paused', 'auto_starting');
    log('capture', '自动开始记录课程', {
      title,
      score,
      hits,
      totalMs: this.autoTotalMs
    });
    try {
      this.autoCb?.({ type: 'start', title, fingerprint, score, hits, totalMs: this.autoTotalMs });
    } catch {
      /* 提示失败不影响采集 */
    }
  }

  /** 进度主信号：最近 4 次读数跨度 ≥9s 且已播增加 ≥1s；兜底：画面活动 + 锚点 10s 推进 ≥2s */
  private playbackConfirmed(now: number): boolean {
    const s = this.autoProgress;
    if (s.length >= 4) {
      const a = s[s.length - 4];
      const b = s[s.length - 1];
      if (b.at - a.at >= 9000 && b.ms - a.ms >= 1000) return true;
    }
    if (now - this.lastActivityAt <= ACTIVITY_WINDOW_MS) {
      const ref = this.autoAnchorRef;
      if (ref && now - ref.at >= 10_000 && this.anchor.current(now).ms - ref.ms >= 2000) return true;
      if (!ref) this.autoAnchorRef = { ms: this.anchor.current(now).ms, at: now };
    }
    return false;
  }

  /** 自动监视：只抓帧、读进度、评分；不建会话、不落课件页 */
  private async autoWatch(win: ClientWindow, now: number) {
    const fp = desktopFingerprint(win.title, resolveBinding(win.title).aid);
    if (this.autoWatchTitle !== win.title) {
      this.autoWatchTitle = win.title;
      this.autoWatchFp = fp;
      this.autoTotalMs = null;
      this.autoProgress = [];
      this.autoAnchorRef = null;
      this.autoPromptedFor = null;
    }
    if (!this.autoAllowedFor(fp)) {
      this.autoDecision = {
        at: now,
        title: win.title,
        score: 0,
        hits: [],
        totalMs: this.autoTotalMs,
        reason: 'skipped'
      };
      this.setHealth('paused', 'auto_skipped');
      return;
    }
    const grabbed = await this.grabWindow(win.hwnd, win.title);
    if (!grabbed.ok) {
      this.setHealth('paused', grabbed.reason);
      return;
    }
    const bitmap = grabbed.bitmap;
    const sig = makeSig(bitmap, this.sig || undefined);
    this.sig = sig;
    if (!isUnchangedFrame(sig)) {
      this.lastChangeAt = now;
      this.lastActivityAt = now;
    }
    if (isBlackFrame(sig)) {
      this.setHealth('paused', 'black');
      return;
    }
    const scale = win.scaleFactor || win.dpi / 96 || 1;
    const clientWidthDip = win.client.width > 0 ? win.client.width / scale : 0;
    const layout = measureLayout(bitmap, { clientWidthDip, scaleFactor: scale });
    if (!layout.ok) {
      this.setHealth('paused', `layout-failed:${layout.reason}`);
      return;
    }
    let cropped = cropBitmap(bitmap, layout.crop);
    if (cropped.width > MAX_EDGE || cropped.height > MAX_EDGE) {
      cropped = resizeBitmap(cropped as never, MAX_EDGE) as unknown as Bitmap;
    }
    if (now - this.progressAt >= PROGRESS_INTERVAL_MS) {
      this.progressAt = now;
      await this.runProgress(cropped, now);
      if (this.progressInfo && this.progressInfo.atMs === now) {
        this.autoProgress.push({ at: now, ms: this.progressInfo.elapsedMs });
        if (this.autoProgress.length > 6) this.autoProgress.shift();
        if (this.progressInfo.totalMs) this.autoTotalMs = this.progressInfo.totalMs;
      }
    }
    const playing = now - this.lastActivityAt <= ACTIVITY_WINDOW_MS;
    this.anchor.setPlaying(playing, now);

    const score = scoreCourse(win.title, this.autoTotalMs, await this.historyHas(fp));
    const confirmed = this.playbackConfirmed(now);
    const longEnough = this.autoTotalMs != null && this.autoTotalMs >= MIN_AUTO_MS;
    const canAuto = confirmed && longEnough && score.score >= AUTO_SCORE;
    this.autoDecision = {
      at: now,
      title: win.title,
      score: score.score,
      hits: score.hits,
      totalMs: this.autoTotalMs,
      reason: canAuto ? 'auto' : !longEnough ? 'duration' : score.score < AUTO_SCORE ? 'score' : 'confirming'
    };
    if (canAuto) {
      this.beginAuto(win.title, fp, score.score, score.hits);
      return;
    }
    if (this.autoPromptedFor !== fp && score.score >= PROMPT_SCORE) {
      this.autoPromptedFor = fp;
      if (this.autoDecision) this.autoDecision.reason = 'prompt';
      log('capture', '课程识别分达到提示阈值', {
        title: win.title,
        score: score.score,
        hits: score.hits,
        totalMs: this.autoTotalMs
      });
      try {
        this.autoCb?.({ type: 'prompt', title: win.title, fingerprint: fp, score: score.score, hits: score.hits, totalMs: this.autoTotalMs });
      } catch {
        /* 提示失败不影响监视 */
      }
    }
    this.setHealth('paused', 'auto_watch');
  }

  setHealthListener(cb: () => void) {
    this.healthListener = cb;
  }

  /** 视频快结束/片尾画面出现时回调；主进程据此弹系统通知 */
  onNearEnd(cb: (info: NearEndInfo) => void) {
    this.nearEndCb = cb;
  }

  start() {
    // 这里只取“手动开启”；自动模式由 autoArmed + 监视流程决定，不算 sticky
    this.enabled = effectiveCaptureEnabled();
    const policy = getAutomation().capture;
    this.autoArmed = policy.override === null && policy.auto && hasConsent(policy);
    const asrPolicy = getAutomation().asr;
    this.asrArmed = asrPolicy.override === null && asrPolicy.auto && hasConsent(asrPolicy);
    startLockWatch();
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
    log('capture', '桌面客户端采集驱动已启动', { enabled: this.enabled, autoArmed: this.autoArmed });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    void this.stopSession('driver_stop');
    captureStream.stop();
    this.setHealth('idle', 'stopped');
    asrService.updateContext(this.inactiveAsrContext('driver_stop'));
  }

  /** 运行时开关；持久化与来源由 automation-control 负责 */
  setEnabled(enabled: boolean) {
    const next = Boolean(enabled);
    if (next === this.enabled) return;
    this.enabled = next;
    if (!this.enabled) {
      this.resetAuto('desktop_disabled', false);
      void this.stopSession('desktop_disabled');
      captureStream.stop();
      this.hwnd = null;
      this.title = null;
      this.lastWin = null;
      this.sig = null;
      this.setHealth('idle', 'disabled');
      asrService.updateContext(this.inactiveAsrContext('desktop_disabled'));
    } else {
      // 切到手动开启：清掉自动态，但保留当前会话
      this.resetAuto('manual_enable', false);
      this.setHealth('paused', 'starting');
      if (this.timer) void this.tick();
    }
  }

  isSessionActive() {
    return Boolean(this.sessionId);
  }

  private inactiveAsrContext(reason: string): AsrContext {
    return {
      active: false,
      playing: false,
      anchorMs: this.anchor.current().ms,
      rate: this.anchor.getRate(),
      courseId: this.courseId,
      sessionId: this.sessionId,
      title: this.title,
      reason
    };
  }

  status(): DesktopCaptureStatus {
    return {
      enabled: this.enabled,
      state: this.state,
      reason: this.reason,
      since: this.since,
      title: this.title,
      hwnd: this.hwnd,
      courseId: this.courseId,
      sessionId: this.sessionId,
      anchor: this.anchor.current(),
      ocr: this.ocrInfo,
      progress: this.progressInfo,
      nearEnd: this.nearEndInfo,
      lastFrame: this.lastFrame,
      probeDegraded: this.probeDegraded
    };
  }

  getHealthLogPath() {
    return path.join(app.getPath('userData'), 'desktop-client', 'health.jsonl');
  }

  /** 诊断：常驻内存持有者（转写线索、待定帧、清单缓存）的规模，供内存采样记录 */
  diagnostics() {
    return {
      state: this.state,
      reason: this.reason,
      sessionId: this.sessionId,
      courseId: this.courseId,
      cues: this.cues.length,
      cueChars: this.cues.reduce((n, c) => n + c.text.length, 0),
      pipeline: this.pipeline.debug(),
      slides: this.store.debug(),
      anchor: this.anchor.current(),
      progress: this.progressInfo,
      probe: { windows: this.probe?.windows.length ?? 0, degraded: this.probeDegraded },
      stream: captureStream.status()
    };
  }

  private setHealth(state: DesktopCaptureStatus['state'], reason: string) {
    if (this.state === state && this.reason === reason) return;
    const from = `${this.state}:${this.reason}`;
    this.state = state;
    this.reason = reason;
    this.since = Date.now();
    this.appendHealth({ t: this.since, from, to: `${state}:${reason}` });
    try {
      this.healthListener?.();
    } catch {
      /* UI 刷新失败不影响采集 */
    }
  }

  private appendHealth(row: Record<string, unknown>) {
    try {
      const file = this.getHealthLogPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
    } catch {
      /* 健康日志失败不影响采集 */
    }
  }

  private async currentProbe(now: number) {
    if (this.probe && now - this.probeAt < PROBE_TTL_MS) return this.probe;
    const result = await probeWindows();
    this.probe = result;
    this.probeAt = Date.now();
    this.probeDegraded = result.probeDegraded;
    return result;
  }

  /**
   * 取一帧窗口画面。
   * 不再每秒调用 desktopCapturer.getSources 生成缩略图（Windows 下会让主进程
   * RSS 以 ~14MB/s 线性上涨）；改为常驻采集流按需取帧，见 capture-stream.ts。
   */
  private async grabWindow(hwnd: number, expectedTitle?: string | null) {
    const selected = await captureStream.select(hwnd, String(expectedTitle || ''));
    if (!selected) return { ok: false as const, reason: captureStream.status().lastError || 'source-missing' };
    const frame = await captureStream.grab();
    if (!frame.ok) return { ok: false as const, reason: frame.reason || 'empty' };
    return {
      ok: true as const,
      bitmap: { width: frame.width, height: frame.height, data: frame.data } as Bitmap
    };
  }

  private async ensureSession(title: string, hwnd: number) {
    if (this.sessionId && this.title === title) return true;
    const now = Date.now();
    if (now - this.sessionAttemptAt < SESSION_RETRY_MS) return false;
    this.sessionAttemptAt = now;

    if (this.sessionId && this.title !== title) await this.stopSession('desktop_switch');
    const binding = resolveBinding(title);
    this.binding = binding;
    this.title = title;
    this.anchor.reset(0);
    this.cues = [];
    this.cuesCourseId = null;
    this.progressInfo = null;
    this.progressAt = 0;
    this.nearEndInfo = null;
    this.nearEndFiredFor = null;
    this.lastReportedTotal = 0;
    this.sig = null;
    this.sigCropKey = '';
    this.frozenRun = 0;
    this.blackRun = 0;
    this.lastChangeAt = now;
    this.lastActivityAt = now;
    this.resetCcState();

    const res = await requestCore(
      'desktop.session.start',
      { title, aid: binding.aid, cid: binding.cid, hwnd },
      5000
    );
    const result = res && res.result;
    if (!result || !result.ok) {
      log('capture', '桌面客户端会话开启失败', { title, error: res?.error || null });
      this.setHealth('error', 'session-failed');
      return false;
    }
    this.courseId = Number(result.courseId) || null;
    this.sessionId = Number(result.sessionId) || null;
    // 页键按会话命名空间隔离：新一集首页从 p1 重新开始，不会命中上一集的 p1
    this.tracker.setNamespace(this.sessionId ? `s${this.sessionId}` : '');
    this.hwnd = hwnd;
    await this.loadCues();
    this.applySubtitleSnapshot(result.subtitle);
    log('capture', '桌面客户端会话就绪', {
      title,
      courseId: this.courseId,
      sessionId: this.sessionId,
      aid: binding.aid,
      reused: Boolean(result.reused)
    });
    return true;
  }

  private async stopSession(reason: string) {
    rawFrames.finish(`session_stop:${reason}`);
    if (!this.sessionId) return;
    // 屏幕字幕轨的最后一句先落库，再清课程上下文
    const ccTail = this.ccTracker.flush();
    if (ccTail) this.reportCcSegment(ccTail);
    // 先把 ASR 尾段落库再清课程上下文，否则切课后最后一个分片会因 no-course 丢失
    try {
      await asrService.flushAndDrain({ timeoutMs: 5000 });
    } catch {
      /* 收尾失败不阻断停会 */
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.courseId = null;
    this.tracker.reset();
    this.headerTitle = '';
    this.headerSig = '';
    this.headerOcrAt = 0;
    // 会话结束即退出自动态；下次窗口/标题变化重新做播放确认
    this.resetAuto(`session_stopped:${reason}`, false);
    this.resetSubtitleAuto(`session_stopped:${reason}`);
    this.cues = [];
    this.cuesCourseId = null;
    this.progressInfo = null;
    this.nearEndInfo = null;
    this.nearEndFiredFor = null;
    this.lastReportedTotal = 0;
    try {
      await requestCore('desktop.session.stop', { reason }, 3000);
    } catch {
      /* core 离线时保持本地状态已收尾 */
    }
    asrService.updateContext(this.inactiveAsrContext(`session-stopped:${reason}`));
    // 会话结束/切课：释放采集流，换课时 select 会重新绑定新窗口
    captureStream.stop();
    this.appendHealth({ t: Date.now(), from: `${this.state}:${this.reason}`, to: 'idle:session-stopped', sessionId, reason });
  }

  private async loadCues() {
    if (!this.courseId || this.cuesCourseId === this.courseId) return;
    this.cuesCourseId = this.courseId;
    try {
      const res = await requestCore('transcript.query', { courseId: this.courseId, limit: 5000 }, 5000);
      const list = Array.isArray(res?.result) ? res.result : [];
      this.cues = list
        .map((c: Record<string, unknown>) => ({
          id: Number(c.id) || 0,
          startMs: Number(c.startMs) || 0,
          endMs: Number(c.endMs) || 0,
          text: String(c.text || '')
        }))
        .filter((c: Cue) => c.text.trim().length > 0);
    } catch {
      this.cues = [];
    }
  }

  private resetCcState() {
    this.ccTracker.reset();
    this.ccCoveredMs = 0;
    this.ccDurationMs = null;
    this.ccSubtitleActive = false;
    this.ccApiTried = false;
    this.ccApiDueAt = 0;
    this.ccRouteLogged = '';
  }

  /** 会话开启时 core 已统计好字幕覆盖：高覆盖直接复用，低覆盖保留 ASR 补洞 */
  private applySubtitleSnapshot(subtitle: Record<string, unknown> | null | undefined) {
    const duration = Number(subtitle?.durationMs) || 0;
    const coverage = subtitle?.coverage == null ? null : Number(subtitle.coverage);
    this.ccDurationMs = duration > 0 ? duration : null;
    this.ccCoveredMs = Number(subtitle?.coveredMs) || 0;
    this.ccSubtitleActive = coverage != null && coverage >= CC_COVERAGE_THRESHOLD;
    this.logSubtitleRoute('session-start', coverage);
    // 已有高覆盖字幕（DB 即缓存）时不再请求接口；
    // 低覆盖先给屏幕字幕轨 15s 证明自己，仍没有字幕才走接口兜底。
    this.ccApiDueAt = this.ccSubtitleActive ? 0 : Date.now() + 15_000;
  }

  /** 接口兜底只在屏幕字幕轨 15s 仍无输出时触发一次 */
  private maybeFetchOfficialTrack() {
    if (!this.ccApiDueAt || Date.now() < this.ccApiDueAt) return;
    this.ccApiDueAt = 0;
    if (this.ccSubtitleActive || this.ccTracker.covered > 0 || this.ccTracker.currentText) return;
    void this.tryOfficialSubtitles();
  }

  /** 接口兜底：只有屏幕没有字幕时才尝试；失败静默，主链路继续 ASR */
  private async tryOfficialSubtitles() {
    if (this.ccApiTried || !this.courseId || !this.title) return;
    this.ccApiTried = true;
    const courseId = this.courseId;
    const track = await fetchOfficialTrack({
      title: this.title,
      bv: this.binding?.bv ?? null,
      cid: this.binding?.cid ?? null,
      timeoutMs: 5000
    });
    if (!track || !track.segments.length) {
      this.logSubtitleRoute('api-empty', null);
      return;
    }
    for (let i = 0; i < track.segments.length; i += 200) {
      if (this.courseId !== courseId) return;
      const batch = track.segments.slice(i, i + 200).map((s) => ({
        startMs: s.startMs,
        endMs: s.endMs,
        text: s.text,
        source: s.source,
        lang: s.lang,
        confidence: null
      }));
      await requestCore(
        'desktop.subtitle.report',
        {
          segments: batch,
          lang: track.lang || 'zh',
          source: track.source,
          note: 'desktop-cc-api',
          courseId
        },
        6000
      );
    }
    if (!this.ccDurationMs && track.durationMs) this.ccDurationMs = track.durationMs;
    this.ccCoveredMs = Math.max(
      this.ccCoveredMs,
      track.segments.reduce((sum, s) => sum + Math.max(0, s.endMs - s.startMs), 0)
    );
    this.updateCcCoverage('api');
    log('capture', '官方字幕已入库', {
      courseId,
      bvid: track.bvid,
      cid: track.cid,
      source: track.source,
      segments: track.segments.length,
      cached: track.cached
    });
  }

  private reportCcSegment(seg: CcSegment) {
    if (!seg.text || seg.endMs <= seg.startMs) return;
    this.ccCoveredMs += seg.endMs - seg.startMs;
    const courseId = this.courseId;
    if (courseId) {
      void requestCore(
        'desktop.subtitle.report',
        {
          segments: [{ ...seg, confidence: null }],
          lang: seg.lang || 'zh',
          source: seg.source,
          note: 'desktop-cc-screen',
          courseId
        },
        4000
      );
    }
    this.updateCcCoverage('screen');
  }

  /** 覆盖率跨过 60% 时切到字幕优先并停 ASR；低于阈值继续用 ASR 补洞 */
  private updateCcCoverage(reason: string) {
    const duration = this.ccDurationMs;
    const coverage = duration && duration > 0 ? Math.min(1, this.ccCoveredMs / duration) : null;
    const wasActive = this.ccSubtitleActive;
    if (coverage != null && coverage >= CC_COVERAGE_THRESHOLD) this.ccSubtitleActive = true;
    if (this.ccSubtitleActive && !wasActive) {
      this.resetSubtitleAuto(`cc_coverage:${reason}`);
      log('capture', '字幕覆盖达到阈值，切换为字幕优先', {
        reason,
        coverage,
        coveredMs: this.ccCoveredMs,
        durationMs: duration
      });
    }
    this.logSubtitleRoute(`cc:${reason}`, coverage);
  }

  /** 每节课的字幕路径与覆盖率：route=subtitle 时不再跑 ASR */
  private logSubtitleRoute(reason: string, coverage: number | null) {
    const route = this.ccSubtitleActive ? 'subtitle' : this.ccApiTried ? 'subtitle-api+asr' : 'screen-cc+asr';
    const key = `${route}|${coverage == null ? 'na' : coverage.toFixed(2)}|${String(reason).split(':')[0]}`;
    if (key === this.ccRouteLogged) return;
    this.ccRouteLogged = key;
    log('capture', '字幕路径', {
      reason,
      route,
      coverage,
      coveredMs: this.ccCoveredMs,
      durationMs: this.ccDurationMs,
      courseId: this.courseId
    });
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    let asrCtx: AsrContext | null = null;
    try {
      if (!this.enabled && !this.autoActive && !this.autoArmed) {
        if (this.sessionId) await this.stopSession('desktop_disabled');
        this.setHealth('idle', 'disabled');
        return;
      }
      const now = Date.now();
      const probe = await this.currentProbe(now);
      if (probe.locked) {
        this.setHealth('paused', 'locked');
        return;
      }

      // 探测降级时退回上一份窗口信息，只靠"窗口源是否存在"判 missing
      const win =
        pickWindow(probe.windows, this.hwnd) ||
        (probe.probeDegraded && this.lastWin ? this.lastWin : null);
      if (!win) {
        this.setHealth('paused', pauseReason(probe.windows));
        if (probe.windows.length === 0 || !this.probeDegraded) {
          // 窗口真的没了：收尾会话；探测降级时保留，等源恢复
          if (!this.probeDegraded) await this.stopSession('no-window');
        }
        return;
      }
      this.lastWin = win;

      // 换课防抖：标题连续 2 tick 稳定才切换，避免加载态标题抖动
      if (this.sessionId && this.title && win.title !== this.title) {
        if (this.pendingTitle === win.title) this.pendingCount += 1;
        else {
          this.pendingTitle = win.title;
          this.pendingCount = 1;
        }
        if (this.pendingCount < 2) {
          this.setHealth('paused', 'title-switching');
          return;
        }
        this.pendingTitle = null;
        this.pendingCount = 0;
        await this.stopSession('desktop_switch');
      }

      // 自动态已确认但会话尚未建立时换视频：重新监视，不沿用上一个视频的结论
      if (this.autoActive && this.autoWatchTitle && win.title !== this.autoWatchTitle) {
        this.resetAuto('auto_title_switch', false);
        await this.autoWatch(win, now);
        return;
      }

      // 自动模式：先监视（不建会话），确认在放课后才开始
      if (!this.enabled && !this.autoActive) {
        await this.autoWatch(win, now);
        return;
      }

      if (!(await this.ensureSession(win.title, win.hwnd))) {
        if (this.state !== 'error') this.setHealth('paused', 'session-pending');
        return;
      }

      const grabbed = await this.grabWindow(win.hwnd, win.title);      if (!grabbed.ok) {
        this.setHealth('paused', grabbed.reason);
        return;
      }
      const bitmap = grabbed.bitmap;
      // 先用窗口 bounds 把捕获画面裁到客户端内容区，再算页面签名；
      // 帧≈窗口时 contentCropOf 返回 null，继续用整窗帧，保持旧行为。
      const sigCrop = contentCropOf(bitmap, win);
      const sigCropKey = sigCrop ? `${sigCrop.x},${sigCrop.y},${sigCrop.width},${sigCrop.height}` : '';
      if (sigCropKey !== this.sigCropKey) {
        this.sigCropKey = sigCropKey;
        this.sig = null;
        this.frozenRun = 0;
        this.blackRun = 0;
      }
      const sigBitmap = sigCrop ? cropBitmap(bitmap, sigCrop) : bitmap;
      const sig = makeSig(sigBitmap, this.sig || undefined);
      this.sig = sig;
      this.blackRun = isBlackFrame(sig) ? this.blackRun + 1 : 0;
      this.frozenRun = isUnchangedFrame(sig) ? this.frozenRun + 1 : 0;
      if (!isUnchangedFrame(sig)) {
        this.lastChangeAt = now;
        this.lastActivityAt = now;
      }
      const frameVerdict = verdict(sig, this.frozenRun, now - this.lastChangeAt, null, this.blackRun);
      this.lastFrame = {
        atMs: now,
        meanLuma: Math.round(sig.meanLuma * 10) / 10,
        blackRatio: Math.round(sig.blackRatio * 10000) / 10000,
        ham: sig.ham,
        changeRatio: Math.round(sig.changeRatio * 10000) / 10000
      };
      if (frameVerdict === 'black') {
        // 片尾/播放器黑场兜底：时间读数不可用时，至少在这里把“视频结束了”告诉用户。
        // blackRun>=2 过滤一帧黑场；总时长已知时只认接近结尾的黑场，避免暗场景误报。
        const cur = this.anchor.current(now);
        const lead = cur.totalMs ? Math.min(120_000, Math.max(30_000, Math.round(cur.totalMs * 0.12))) : 0;
        const plausibleEnd = cur.totalMs ? cur.totalMs - cur.ms <= Math.max(lead, 15_000) : cur.ms >= 60_000;
        if (this.blackRun >= 2 && plausibleEnd && now - this.lastActivityAt < 60000) {
          this.maybeNearEnd(cur, now, 'end-screen');
        }
        this.setHealth('paused', 'black');
        return;
      }
      if (frameVerdict === 'empty') {
        this.setHealth('paused', 'empty');
        return;
      }
      if (frameVerdict === 'error') {
        this.setHealth('error', sig.err || 'frame-error');
        return;
      }
      if (frameVerdict === 'frozen' && now - this.lastChangeAt >= FRAME_GUARD.pauseAfterMs) {
        this.setHealth('paused', 'frozen');
      } else {
        this.setHealth('live', frameVerdict === 'frozen' ? 'frozen-skip' : 'ok');
      }

      // 原始帧落盘（可选开关）：整窗帧原样写盘，不裁剪、不判重、不影响下面的换页流水线
      // 黑帧（加载/片尾/全遮挡）不落，避免把无效画面混进 2 秒帧流
      if (this.courseId && !isBlackFrame(sig)) {
        const rawAnchor = this.anchor.current(now);
        rawFrames.offer({
          courseId: this.courseId,
          title: win.title,
          sessionId: this.sessionId,
          bitmap,
          wallMs: now,
          anchorMs: rawAnchor.ms,
          anchorSource: rawAnchor.source,
          anchorConfidence: rawAnchor.confidence,
          playing: now - this.lastActivityAt <= ACTIVITY_WINDOW_MS
        });
      }

      const scale = win.scaleFactor || win.dpi / 96 || 1;
      const clientWidthDip = win.client.width > 0 ? win.client.width / scale : 0;
      const layout = measureLayout(bitmap, { clientWidthDip, scaleFactor: scale });
      if (!layout.ok) {
        this.saveLayoutFailure(bitmap, layout);
        this.setHealth('paused', `layout-failed:${layout.reason}`);
        return;
      }
      let cropped = cropBitmap(bitmap, layout.crop);
      if (cropped.width > MAX_EDGE || cropped.height > MAX_EDGE) {
        cropped = resizeBitmap(cropped as never, MAX_EDGE) as unknown as Bitmap;
      }

      // 字幕 OCR：只在 live 时跑；frozen 时字幕通常也不变，跳过省 CPU
      if (frameVerdict !== 'frozen' && now - this.ocrAt >= OCR_INTERVAL_MS) {
        this.ocrAt = now;
        await this.runOcr(cropped, now);
      } else if (frameVerdict === 'frozen') {
        this.anchor.onNoMatch(now);
      }
      this.maybeFetchOfficialTrack();

      // 控制栏时间读数：倍速与剩余时长的主信号
      if (frameVerdict !== 'frozen' && now - this.progressAt >= PROGRESS_INTERVAL_MS) {
        this.progressAt = now;
        await this.runProgress(cropped, now);
      }

      const playing = now - this.lastActivityAt <= ACTIVITY_WINDOW_MS;
      // 墙钟兜底只有在 playing=true 时才前进；暂停/遮挡时冻结锚点，避免把暂停时长算进进度
      this.anchor.setPlaying(playing, now);
      const anchor = this.anchor.current(now);
      // ASR 只在窗口可见、画面正常（live/frozen-skip）且视频在播时采集
      asrCtx = {
        active: this.state === 'live',
        playing,
        anchorMs: anchor.ms,
        rate: anchor.rate,
        courseId: this.courseId,
        sessionId: this.sessionId,
        title: win.title,
        reason: 'tick'
      };

      this.enforceAutoTimeouts(now);

      if (frameVerdict === 'frozen') {
        // 冻结不落盘，但仍上报页面状态，让 UI 显示"画面未更新"
        await this.reportPage(win, anchor, playing, scale);
        return;
      }

      if (now - this.lastShotAt >= CAPTURE_INTERVAL_MS) {
        this.lastShotAt = now;
        await this.captureFrame(cropped, anchor.ms);
      }
      await this.reportPage(win, anchor, playing, scale);
    } catch (err) {
      log('capture', '桌面采集 tick 异常', { message: (err as Error).message });
      this.setHealth('error', 'tick-failed');
    } finally {
      // 每 tick 收敛一次：早退（最小化/锁屏/黑帧/布局失败/会话未就绪）自然传 active=false
      asrService.updateContext(asrCtx ?? this.inactiveAsrContext(this.reason));
      this.busy = false;
    }
  }

  /** 资源/空闲守卫：只作用于自动来源 */
  private enforceAutoTimeouts(now: number) {
    if (this.asrAutoActive) {
      const stats = asrService.status().stats;
      if (stats.transcripts !== this.asrTranscriptsRef) {
        this.asrTranscriptsRef = stats.transcripts;
        this.asrSilentSince = now;
      } else if (this.asrSilentSince == null) {
        this.asrSilentSince = now;
      } else if (now - this.asrSilentSince >= 10 * 60_000) {
        this.asrSuspended = true;
        this.asrAutoActive = false;
        this.asrSilentSince = null;
        void asrService.setEnabled(false);
        log('capture', '自动转写连续 10 分钟无有效语音，已停止');
        this.emitAuto('asr-silent');
      }
    } else {
      this.asrSilentSince = null;
    }

    // 播放暂停超过 10 分钟：停自动采集，等待下次播放重新确认
    if (this.autoActive && now - this.lastActivityAt > 10 * 60_000) {
      log('capture', '自动采集连续 10 分钟未播放，已暂停');
      this.resetAuto('auto_idle_10m');
      this.resetSubtitleAuto('auto_idle_10m');
      this.emitAuto('auto-idle');
    }
  }

  private emitAuto(type: AutoEvent['type']) {
    try {
      this.autoCb?.({
        type,
        title: this.title || '',
        fingerprint: this.currentFingerprint() || ''
      });
    } catch {
      /* 提示失败不影响采集 */
    }
  }

  /** 控制栏时间读数：给出倍速、总时长，并在剩余时间进入提醒窗口时回调 */
  private async runProgress(bitmap: Bitmap, now: number) {
    const res = await readPlayerTime(bitmap);
    if (!res.ok || res.elapsedMs == null) {
      // 读数失败不推进任何时间；锚点按最后一次速率外推，置信度由 TimeAnchor 降级
      return;
    }
    const anchor = this.anchor.onProgress(res.elapsedMs, res.totalMs ?? null, now);
    this.progressInfo = {
      atMs: now,
      elapsedMs: Math.round(res.elapsedMs),
      totalMs: res.totalMs ?? null,
      rate: anchor.rate,
      source: 'time-ocr'
    };
    if (this.courseId && res.totalMs && Math.abs(res.totalMs - this.lastReportedTotal) >= 5000) {
      this.lastReportedTotal = res.totalMs;
      void requestCore('desktop.progress', { courseId: this.courseId, totalMs: res.totalMs }, 3000);
    }
    // 首节课 core 还没有总时长时，用进度 OCR 补上，才能算字幕覆盖率
    if (!this.ccDurationMs && Number(res.totalMs) > 0) {
      this.ccDurationMs = Number(res.totalMs);
      if (!this.ccSubtitleActive && this.ccCoveredMs > 0) this.updateCcCoverage('progress');
    }
    this.maybeNearEnd(anchor, now, 'time-ocr');
  }

  /**
   * 结束前提醒：剩余 <= 总时长 12%（夹 30–120s）时触发一次；
   * 片尾画面兜底时 remaining=0，只负责“已经结束”的补生成入口。
   */
  private maybeNearEnd(anchor: ReturnType<TimeAnchor['current']>, now: number, via: 'time-ocr' | 'end-screen') {
    if (!this.sessionId || this.nearEndFiredFor === this.sessionId) return;
    let remainingMs: number | null = anchor.totalMs ? Math.round(anchor.totalMs - anchor.ms) : null;
    let lead = anchor.totalMs ? Math.min(120_000, Math.max(30_000, Math.round(anchor.totalMs * 0.12))) : 0;
    if (via === 'end-screen') {
      remainingMs = 0;
      lead = 1;
    }
    if (remainingMs == null) return;
    if (remainingMs > lead || remainingMs < -5_000) return;
    this.nearEndFiredFor = this.sessionId;
    this.nearEndInfo = {
      firedAt: now,
      remainingMs: Math.max(0, remainingMs),
      source: via,
      totalMs: anchor.totalMs
    };
    const info: NearEndInfo = {
      courseId: this.courseId as number,
      sessionId: this.sessionId,
      title: this.title,
      remainingMs: Math.max(0, remainingMs),
      totalMs: anchor.totalMs,
      rate: anchor.rate,
      source: via
    };
    log('capture', '视频即将结束，触发补生成提醒', {
      courseId: info.courseId,
      remainingMs: info.remainingMs,
      totalMs: info.totalMs,
      rate: info.rate,
      source: via
    });
    try {
      this.nearEndCb?.(info);
    } catch {
      /* 通知失败不影响采集 */
    }
  }

  private async runOcr(bitmap: Bitmap, now: number) {
    const res = await ocrSubtitleBand(bitmap);
    // 无字幕判定：只吃“播放中 + OCR 成功”的采样；居中行算有字幕
    const playing = now - this.lastActivityAt <= ACTIVITY_WINDOW_MS;
    this.subtitleTracker.feed({ at: now, ok: res.ok, centered: res.centered, playing });
    this.updateAutoAsr();

    // 主链路：播放器已经渲染的屏幕字幕轨。按播放器时钟合并句子，
    // 文本变化时把上一句按真实起止时间入库（不再用固定 +2.5s / 2s 节流）。
    if (res.ok) {
      const closed = this.ccTracker.feed({
        atMs: Math.round(this.anchor.current(now).ms),
        text: res.text,
        centered: res.centered
      });
      if (closed) this.reportCcSegment(closed);
    }

    if (!res.ok || !res.text) {
      if (res.reason && res.reason !== 'busy') this.anchor.onNoMatch(now);
      return;
    }
    const changed = res.text !== this.lastOcrText;
    this.lastOcrText = res.text;
    if (changed) this.lastActivityAt = now;

    const hit = this.cues.length ? matchCue(res.text, this.cues) : null;
    if (hit) {
      this.anchor.onMatch(hit.cue, hit.atMs, now);
      this.ocrInfo = {
        atMs: hit.atMs,
        text: res.text.slice(0, 120),
        cueId: hit.cue.id,
        matched: true
      };
      // 非居中字幕保留旧的 cue 命中上报（居中字幕已由 ccTracker 按真实时间轴入库）
      if (!res.centered && changed && now - this.lastCueReportAt >= 2000) {
        this.lastCueReportAt = now;
        void requestCore(
          'desktop.subtitle.report',
          {
            segments: [
              {
                startMs: Math.round(hit.atMs),
                endMs: Math.round(hit.atMs) + 2500,
                text: res.text,
                source: 'ocr',
                confidence: res.lines[0]?.confidence || 0.6
              }
            ],
            lang: 'zh',
            note: 'desktop-ocr'
          },
          4000
        );
      }
    } else {
      this.anchor.onNoMatch(now);
      this.ocrInfo = { atMs: 0, text: res.text.slice(0, 120), cueId: null, matched: false };
    }
  }

  private async reportPage(win: ClientWindow, anchor: ReturnType<TimeAnchor['current']>, playing: boolean, scale: number) {
    const viewport = {
      width: Math.round(win.client.width / scale),
      height: Math.round(win.client.height / scale)
    };
    await requestCore(
      'page.tickLocal',
      {
        platform: 'bilibili_desktop',
        hwnd: win.hwnd,
        title: win.title,
        aid: this.binding?.aid ?? null,
        cid: this.binding?.cid ?? null,
        url: this.binding?.aid ? `https://www.bilibili.com/video/av${this.binding.aid}` : `bilibili-desktop://window/${encodeURIComponent(win.title)}`,
        playing,
        currentTime: anchor.ms / 1000,
        duration: null,
        timeAnchor: { ms: anchor.ms, source: anchor.source, confidence: anchor.confidence },
        viewport,
        screen: {
          x: Math.round(win.rect.x / scale),
          y: Math.round(win.rect.y / scale),
          dpr: scale
        },
        hasVideo: true,
        hasDanmaku: false,
        source: 'desktop'
      },
      3000
    );
  }

  private async captureFrame(bitmap: Bitmap, timeMs: number) {
    if (!this.courseId) return;
    // 换页信号：先便宜地判“是不是课件画布”，只有课件帧才做标题 OCR
    const signals = analyzePage(bitmap);
    let titleText = '';
    if (signals.slide) {
      const sigKey = `${signals.kind || 'slide'}:${signals.thumbHash}:${signals.headerHash}`;
      // 截帧间隔 2s；这里只做 600ms 去抖，保证每次换页都能拿到当页标题/题干，
      // 而不是因为 OCR 节流把标题留空、导致同页被拆开或新页被并进旧页。
      if (sigKey !== this.headerSig || !this.headerTitle) {
        this.headerSig = sigKey;
        if (Date.now() - this.headerOcrAt >= 600) {
          this.headerOcrAt = Date.now();
          const canvas = signals.canvas || {
            x: 0,
            y: 0,
            width: bitmap.width,
            height: bitmap.height
          };
          const text = await ocrHeaderBand(bitmap, canvas);
          this.headerTitle = text || '';
          titleText = this.headerTitle;
        } else {
          // 换页发生在 OCR 节流窗口内：宁可空标题，也不要把上一页标题带过来
          this.headerTitle = '';
          titleText = '';
        }
      } else {
        titleText = this.headerTitle;
      }
    }
    const result: PipelineResult = this.pipeline.push({
      courseId: this.courseId,
      bitmap: bitmap as never,
      timeMs,
      signals,
      titleText,
      tracker: this.tracker,
      qualityOptions: { integrity: { skipBrightBand: true } }
    });
    if (result.action === 'new') {
      const entry = this.store.list(this.courseId).find((s) => s.pageNo === result.pageNo);
      const absolute = entry
        ? path.join(this.store.rootDir, 'courses', String(this.courseId), entry.imagePath)
        : null;
      await this.report({
        action: 'new',
        pageNo: result.pageNo,
        pageKey: result.pageKey,
        pageType: 'slide',
        titleText: result.titleText || '',
        inkScore: result.inkScore,
        phash: result.phash,
        imagePath: absolute,
        width: entry?.width || bitmap.width,
        height: entry?.height || bitmap.height,
        quality: 'ok',
        metrics: this.slideMetrics(result),
        timeMs
      });
      log('capture', '桌面客户端新增课件页', { pageNo: result.pageNo, file: absolute });
    } else if (result.action === 'update') {
      const entry = this.store.list(this.courseId).find((s) => s.pageNo === result.pageNo);
      const absolute = entry
        ? path.join(this.store.rootDir, 'courses', String(this.courseId), entry.imagePath)
        : null;
      await this.report({
        action: 'update',
        pageNo: result.pageNo,
        pageKey: result.pageKey,
        inkScore: result.inkScore,
        phash: result.phash,
        imagePath: absolute,
        width: entry?.width || bitmap.width,
        height: entry?.height || bitmap.height,
        metrics: this.slideMetrics(result),
        timeMs
      });
      log('capture', '同页书写更完整，已替换课件图', { pageNo: result.pageNo, ink: result.inkScore });
    } else if (result.action === 'board') {
      if (result.boardAction === 'new' || result.boardAction === 'update') {
        const entry = this.store.listBoards(this.courseId).find((b) => b.segmentNo === result.segmentNo);
        const absolute = entry
          ? path.join(this.store.rootDir, 'courses', String(this.courseId), entry.imagePath)
          : null;
        // 板书/代码 OCR：只读画面主体，供知识点生成与笔记证据使用
        let ocrText = '';
        try {
          const res = await ocrRegion(bitmap, {
            x: bitmap.width * 0.02,
            y: bitmap.height * 0.08,
            width: bitmap.width * 0.96,
            height: bitmap.height * 0.8
          });
          ocrText = res.ok ? String(res.text || '').replace(/\s*\n\s*/g, ' ').slice(0, 1200) : '';
        } catch {
          ocrText = '';
        }
        await this.report({
          action: 'board',
          segmentNo: result.segmentNo,
          inkScore: result.inkScore,
          imagePath: absolute,
          width: entry?.width || bitmap.width,
          height: entry?.height || bitmap.height,
          ocrText,
          timeMs
        });
        log('capture', '板书片段归档', { segmentNo: result.segmentNo, file: absolute, ink: result.inkScore, ocr: ocrText.length });
      }
    } else if (result.action === 'same') {
      await this.report({ action: 'same', pageNo: result.pageNo, pageKey: result.pageKey, phash: result.phash, timeMs });
    } else if (result.action === 'dropped') {
      await this.report({ action: 'dropped', reason: result.reason || 'quality', timeMs });
    }
  }

  /** 截图指标随帧上报：本机服务据此解释“为什么这张图被判废”，也是阈值回归的依据 */
  private slideMetrics(result: PipelineResult) {
    const metrics = result.metrics;
    if (!metrics) return undefined;
    const signals = result.signals;
    const bbox = signals?.bbox;
    return {
      laplacian: metrics.laplacian,
      uniqueColors: metrics.uniqueColors,
      dominantRatio: metrics.dominantRatio,
      edgeCount: signals?.edgeCount ?? null,
      contentBbox: bbox
        ? { width: bbox.width, height: bbox.height, coverage: signals?.coverage ?? null }
        : null
    };
  }

  private async report(payload: Record<string, unknown>) {
    const res = await requestCore('slide.report', payload, 5000);
    if (res && res.error) log('capture', 'slide.report 失败', res.error);
  }

  private saveLayoutFailure(bitmap: Bitmap, layout: LayoutResult) {
    this.layoutFailures += 1;
    if (this.layoutFailures > 3) return;
    try {
      const dir = path.join(app.getPath('userData'), 'desktop-client');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `layout-failed-${this.layoutFailures}.png`);
      fs.writeFileSync(file, encodePng(bitmap as never));
      log('capture', '布局失败已落盘', { file, reason: layout.reason, aspectErrPct: layout.aspectErrPct });
    } catch {
      /* 忽略 */
    }
  }

  /** 自测入口：选窗 + 单帧裁剪指标（不写库、不建会话） */
  async selfTest() {
    const probe = await probeWindows();
    const explain = explainPick(probe.windows, null);
    const win = pickWindow(probe.windows, null);
    if (!win) return { ok: false, reason: 'no-window', probe: { at: probe.at, probeDegraded: probe.probeDegraded }, explain };
    const grabbed = await this.grabWindow(win.hwnd, win.title);
    if (!grabbed.ok) return { ok: false, reason: grabbed.reason, explain };
    const scale = win.scaleFactor || win.dpi / 96 || 1;
    const layout = measureLayout(grabbed.bitmap, {
      clientWidthDip: win.client.width > 0 ? win.client.width / scale : 0,
      scaleFactor: scale
    });
    try {
      const dir = path.join(app.getPath('userData'), 'desktop-client');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'selftest-frame.png'), encodePng(grabbed.bitmap as never));
    } catch {
      /* 忽略 */
    }
    return {
      ok: layout.ok,
      explain,
      window: {
        hwnd: win.hwnd,
        title: win.title,
        className: win.className,
        rect: win.rect,
        client: win.client,
        dpi: win.dpi,
        scaleFactor: scale
      },
      frame: { width: grabbed.bitmap.width, height: grabbed.bitmap.height },
      layout
    };
  }
}

export const desktopCapture = new DesktopCaptureDriver();
