/**
 * ASR 服务：隐藏窗口回环采集 → 分片 → 静音过滤 → sherpa-onnx 转写 → 字幕上报。
 * 只在 B 站客户端采集 live 且视频播放时工作；暂停/最小化/关闭立即收敛。
 */
import { BrowserWindow, app, desktopCapturer, session } from 'electron';
import { BRAND } from '../../shared/brand';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestCore } from '../core-client';
import { log } from '../logger';
import {
  buildWav,
  findSilenceGaps,
  parseSherpaOutput,
  peakOf,
  planSegments,
  rmsOf,
  snapSegmentsToSilence
} from './asr-audio';
import { ensureAsrModel, resolveAsrModel, type AsrModelInfo } from './asr-models';
import { getAutomation } from './automation-store';

const APP_DIR = path.join(__dirname, '..');
const PRELOAD = path.join(APP_DIR, 'preload/index.js');
const ASR_PAGE = path.join(APP_DIR, 'renderer/asr.html');
const SAMPLE_RATE = 16000;
const MAX_QUEUE = 6;
const PROC_TIMEOUT_MS = 30000;
const SILENCE_RMS = 0.004;
const SILENCE_PEAK = 0.02;
const MODEL_FILE = 'model.int8.onnx';
const TOKENS_FILE = 'tokens.txt';

/**
 * sherpa-onnx-offline 的 C 运行时会按 ANSI 代码页解析参数，遇到中文路径
 * （如 C:\Users\xxx\AppData\Roaming\学蛙）会报 "does not exist"。
 * 因此模型/tokens/WAV 必须放在纯 ASCII 目录；exe 本身用 Unicode 启动没问题。
 */
function isAsciiPath(p: string) {
  return /^[\x20-\x7e]*$/.test(p);
}

let asciiRootCache: string | null | undefined;

function asciiRuntimeRoot(): string | null {
  if (asciiRootCache !== undefined) return asciiRootCache;
  const candidates: string[] = [];
  if (process.env.PUBLIC) candidates.push(path.join(process.env.PUBLIC, 'XuewaASR', 'runtime'));
  candidates.push('C:\\Users\\Public\\XuewaASR\\runtime');
  if (process.env.ProgramData) candidates.push(path.join(process.env.ProgramData, 'XuewaASR', 'runtime'));
  const tmp = os.tmpdir();
  if (tmp) candidates.push(path.join(tmp, 'XuewaASR', 'runtime'));

  for (const dir of candidates) {
    if (!isAsciiPath(dir)) continue;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
      asciiRootCache = dir;
      return dir;
    } catch {
      /* 换下一个候选 */
    }
  }
  asciiRootCache = null;
  return null;
}

type CaptureState = 'off' | 'starting' | 'recording' | 'stopping' | 'error';

export interface AsrContext {
  active: boolean;
  playing: boolean;
  anchorMs: number;
  /** 当前倍速（TimeAnchor 估计）；分片跨度 = 音频时长 × rate */
  rate: number;
  courseId: number | null;
  sessionId: number | null;
  title: string | null;
  reason?: string;
}

export interface AsrStatus {
  enabled: boolean;
  consentAt: number | null;
  model: AsrModelInfo;
  capture: { state: CaptureState; message: string; since: number };
  stats: {
    chunks: number;
    voicedChunks: number;
    silentChunks: number;
    failedChunks: number;
    transcripts: number;
    lastAt: number | null;
    lastText: string | null;
    latencyMs: number | null;
  };
  active: boolean;
  courseId: number | null;
  lastError: string | null;
}

interface ChunkJob {
  pcm: Int16Array;
  startMs: number;
  endMs: number;
  at: number;
  courseId: number | null;
}

export class AsrService {
  private enabled = false;
  private consentAt: number | null = null;
  private model: AsrModelInfo = resolveAsrModel();
  private ctx: AsrContext | null = null;

  private win: BrowserWindow | null = null;
  private winReady: Promise<void> | null = null;
  private ready = false;
  private desiredActive = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private destroyTimer: NodeJS.Timeout | null = null;
  private captureState: CaptureState = 'off';
  private captureSince = Date.now();
  private captureMessage = 'off';

  private chunkStartMs = 0;
  private lastChunkEndMs = 0;
  private staleAnchorCount = 0;
  private latestAnchorMs = 0;
  private queue: ChunkJob[] = [];
  private processing = false;
  private proc: ChildProcess | null = null;

  private modelEnsuring = false;
  private lastEnsureAt = 0;
  private lastError: string | null = null;
  /** 一键生成等场景临时挂起 ASR，避免生成期间又开采集 */
  private holdReason: string | null = null;
  private changeListener: (() => void) | null = null;
  private displayHandlerInstalled = false;
  private lastCaptureErrorAt = 0;

  private stats: AsrStatus['stats'] = {
    chunks: 0,
    voicedChunks: 0,
    silentChunks: 0,
    failedChunks: 0,
    transcripts: 0,
    lastAt: null,
    lastText: null,
    latencyMs: null
  };

  setChangeListener(cb: () => void) {
    this.changeListener = cb;
  }

  private emit() {
    try {
      this.changeListener?.();
    } catch {
      /* UI 刷新失败不影响转写 */
    }
  }

  private setCapture(state: CaptureState, message: string) {
    if (this.captureState === state && this.captureMessage === message) return;
    this.captureState = state;
    this.captureMessage = message;
    this.captureSince = Date.now();
    this.emit();
  }

  private tmpDir() {
    return path.join(app.getPath('userData'), 'asr', 'tmp');
  }

  start() {
    this.installDisplayHandler();
    this.enabled = getAutomation().asr.override === 'on';
    this.consentAt = getAutomation().asr.consentAt;
    this.model = resolveAsrModel();
    try {
      fs.rmSync(this.tmpDir(), { recursive: true, force: true });
      fs.mkdirSync(this.tmpDir(), { recursive: true });
    } catch {
      /* 临时目录清理失败不阻塞启动 */
    }
    if (this.enabled) this.maybeEnsureModel();
    log('asr', 'ASR 服务已启动', {
      enabled: this.enabled,
      model: { state: this.model.state, source: this.model.source, dir: this.model.dir }
    });
  }

  stop() {
    this.enabled = false;
    this.desiredActive = false;
    this.killProc();
    this.destroyWindow();
    this.queue = [];
    this.setCapture('off', 'stopped');
  }

  status(): AsrStatus {
    return {
      enabled: this.enabled,
      consentAt: this.consentAt,
      model: { ...this.model },
      capture: { state: this.captureState, message: this.captureMessage, since: this.captureSince },
      stats: { ...this.stats },
      active: Boolean(this.ctx?.active && this.ctx?.playing),
      courseId: this.ctx?.courseId ?? null,
      lastError: this.lastError
    };
  }

  /** 诊断：采集窗口句柄（内存采样按窗口读渲染进程堆） */
  getWindow() {
    return this.win;
  }

  /** 诊断：采集窗口、转写子进程与队列常驻内存 */
  diagnostics() {
    const win = this.win;
    const alive = Boolean(win && !win.isDestroyed());
    let winPid: number | null = null;
    if (win && !win.isDestroyed()) {
      try {
        winPid = win.webContents.getOSProcessId() || null;
      } catch {
        winPid = null;
      }
    }
    const queuedBytes = this.queue.reduce((n, job) => n + job.pcm.byteLength, 0);
    return {
      enabled: this.enabled,
      captureState: this.captureState,
      ready: this.ready,
      winPid,
      winAlive: alive,
      queue: this.queue.length,
      queuedBytes,
      processing: this.processing,
      procPid: this.proc?.pid ?? null,
      modelState: this.model.state,
      stats: { ...this.stats },
      holdReason: this.holdReason
    };
  }

  /** 运行时开关；持久化与来源由 automation-control 负责 */
  async setEnabled(enabled: boolean): Promise<AsrStatus> {
    const next = Boolean(enabled);
    if (next === this.enabled) return this.status();
    this.enabled = next;
    if (!this.enabled) {
      this.desiredActive = false;
      this.stopCapture(true, 'disabled');
      this.queue = [];
    } else {
      this.maybeEnsureModel();
    }
    this.emit();
    return this.status();
  }

  updateContext(ctx: AsrContext) {
    this.ctx = ctx;
    this.latestAnchorMs = Math.max(0, Math.round(Number(ctx.anchorMs) || 0));
    const shouldRun = Boolean(this.enabled && ctx.active && ctx.playing && !this.holdReason);
    if (shouldRun) {
      if (this.model.state !== 'ready') this.maybeEnsureModel();
      if (this.model.state === 'ready') void this.ensureCapture();
      else this.stopCapture(false, 'model-not-ready');
      return;
    }
    this.stopCapture(true, ctx.reason || (ctx.active ? 'paused' : 'inactive'));
  }

  /** 临时挂起采集（一键生成期间），release 后由下一次 updateContext 自动恢复 */
  hold(reason = 'hold') {
    this.holdReason = reason;
  }

  release() {
    this.holdReason = null;
  }

  /**
   * 停采并等待队列转写完成（切课/停会前调用），避免最后一个分片因为课程上下文已切走而丢失。
   * 超时后清空队列并返回 ok=false，调用方记录丢弃数量。
   */
  async flushAndDrain({ timeoutMs = 5000 }: { timeoutMs?: number } = {}) {
    if (!this.win && !this.queue.length && !this.processing) return { ok: true, dropped: 0 };
    const droppedBefore = this.stats.failedChunks;
    this.stopCapture(true, 'flush');
    const deadline = Date.now() + Math.max(500, timeoutMs);
    while (Date.now() < deadline) {
      if (!this.queue.length && !this.processing && !this.proc) break;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    const ok = !this.queue.length && !this.processing;
    if (!ok) this.queue = [];
    return { ok, dropped: this.stats.failedChunks - droppedBefore };
  }

  private maybeEnsureModel() {
    if (!this.enabled || this.model.state === 'ready' || this.modelEnsuring) return;
    const now = Date.now();
    if (now - this.lastEnsureAt < 30000) return;
    this.lastEnsureAt = now;
    this.modelEnsuring = true;
    void ensureAsrModel((info) => {
      this.model = info;
      this.emit();
    }).then((info) => {
      this.model = info;
      this.modelEnsuring = false;
      if (info.state === 'error') this.lastError = info.error;
      this.emit();
    });
  }

  /**
   * Electron 32 回环音频只支持 getDisplayMedia + setDisplayMediaRequestHandler，
   * 旧的 getUserMedia({mandatory:{chromeMediaSource:'desktop'}}) 在新版会崩渲染进程。
   */
  private installDisplayHandler() {
    if (this.displayHandlerInstalled) return;
    this.displayHandlerInstalled = true;
    try {
      session.defaultSession.setDisplayMediaRequestHandler(
        async (_request, callback) => {
          try {
            const sources = await desktopCapturer.getSources({
              types: ['screen'],
              thumbnailSize: { width: 0, height: 0 }
            });
            if (!sources.length) {
              callback({});
              return;
            }
            callback({ video: sources[0], audio: 'loopback' as const });
          } catch (err) {
            log('asr', '获取回环音频源失败', { error: String((err as Error)?.message || err) });
            callback({});
          }
        },
        { useSystemPicker: false }
      );
    } catch (err) {
      log('asr', '注册回环音频处理器失败', { error: String((err as Error)?.message || err) });
    }
  }

  private captureUrl() {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    return devUrl ? `${devUrl}/asr.html` : null;
  }

  private createWindow() {
    if (this.win && !this.win.isDestroyed()) return;
    const win = new BrowserWindow({
      width: 320,
      height: 120,
      show: false,
      skipTaskbar: true,
      focusable: false,
      title: `${BRAND} · 语音转写`,
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      }
    });
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('render-process-gone', (_event, details) => {
      this.ready = false;
      this.lastError = `采集窗口退出：${details.reason}`;
      this.setCapture('error', this.lastError);
      log('asr', '采集窗口退出', details);
      this.destroyWindow();
    });
    win.webContents.on('did-finish-load', () => {
      if (!this.desiredActive || this.ready) return;
      win.webContents.send('cc:asr.ctrl', { action: 'start' });
    });
    const devUrl = this.captureUrl();
    this.win = win;
    this.winReady = (devUrl ? win.loadURL(devUrl) : win.loadFile(ASR_PAGE)).then(() => undefined);
    this.winReady.catch((err) => {
      this.lastError = `采集页加载失败：${String(err?.message || err)}`;
      this.setCapture('error', this.lastError);
      log('asr', '采集页加载失败', { error: this.lastError });
    });
    log('asr', '采集窗口已创建', { dev: Boolean(devUrl) });
  }

  private async ensureCapture() {
    if (!this.enabled) return;
    if (this.desiredActive && this.ready) return;
    if (this.captureState === 'starting' || this.captureState === 'stopping') return;
    if (this.captureState === 'error' && Date.now() - this.lastCaptureErrorAt < 10000) return;
    this.desiredActive = true;
    this.setCapture('starting', 'starting');
    this.createWindow();
    try {
      await this.winReady;
    } catch {
      return;
    }
    if (!this.desiredActive) {
      this.stopCapture(false, 'cancelled');
      return;
    }
    if (!this.ready && this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('cc:asr.ctrl', { action: 'start' });
    }
  }

  private stopCapture(flush: boolean, reason: string) {
    if (!this.desiredActive && (this.captureState === 'off' || !this.win)) {
      if (this.captureState !== 'off') this.setCapture('off', reason);
      return;
    }
    this.desiredActive = false;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.destroyTimer) {
      clearTimeout(this.destroyTimer);
      this.destroyTimer = null;
    }
    const win = this.win;
    if (!win || win.isDestroyed()) {
      this.setCapture('off', reason);
      return;
    }
    this.setCapture('stopping', reason);
    if (flush) {
      try {
        win.webContents.send('cc:asr.ctrl', { action: 'flush' });
      } catch {
        /* 窗口正在关闭 */
      }
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!win || win.isDestroyed()) return;
      try {
        win.webContents.send('cc:asr.ctrl', { action: 'stop' });
      } catch {
        /* 忽略 */
      }
      this.destroyTimer = setTimeout(() => {
        this.destroyTimer = null;
        this.destroyWindow();
        this.setCapture('off', reason);
      }, 250);
    }, 400);
  }

  private destroyWindow() {
    this.ready = false;
    this.winReady = null;
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy();
      } catch {
        /* 忽略销毁异常 */
      }
    }
    this.win = null;
  }

  handleReady(payload: { ok?: boolean; message?: string }) {
    if (!payload?.ok) {
      this.ready = false;
      this.lastCaptureErrorAt = Date.now();
      this.lastError = payload?.message || '回环音频采集失败';
      this.setCapture('error', this.lastError);
      log('asr', '回环音频采集失败', { error: this.lastError });
      this.desiredActive = false;
      this.destroyWindow();
      return;
    }
    this.ready = true;
    this.chunkStartMs = this.latestAnchorMs;
    this.lastChunkEndMs = this.latestAnchorMs;
    this.staleAnchorCount = 0;
    this.setCapture('recording', 'recording');
    log('asr', '回环音频采集已开始', { anchorMs: this.chunkStartMs, title: this.ctx?.title || null });
  }

  handleStopped() {
    this.ready = false;
    this.setCapture('off', 'stopped');
  }

  handlePcm(payload: { pcm?: ArrayBuffer | Uint8Array; frames?: number }) {
    if (!this.enabled || !this.ready) return;
    const raw = payload?.pcm;
    if (!raw) return;
    let pcm: Int16Array;
    if (raw instanceof ArrayBuffer) {
      pcm = new Int16Array(raw.slice(0));
    } else {
      const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      const copy = Buffer.alloc(buf.length);
      buf.copy(copy);
      pcm = new Int16Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 2));
    }
    const frames = Number(payload.frames) || pcm.length;
    if (frames < 1600) return;

    const durationMs = Math.round((frames / SAMPLE_RATE) * 1000);
    const rate = Math.max(0.5, Math.min(3, Number(this.ctx?.rate) || 1));
    this.stats.chunks += 1;
    const rms = rmsOf(pcm);
    const peak = peakOf(pcm);
    if (rms < SILENCE_RMS && peak < SILENCE_PEAK) {
      this.stats.silentChunks += 1;
      // 静音不推进分片时间：下一段有声分片仍以当时的视频锚点为准
      log('asr', '分片静音跳过', { frames, rms: Number(rms.toFixed(5)), durationMs, rate });
      return;
    }
    this.stats.voicedChunks += 1;

    // 统一以“分片到达时的视频锚点”作为 end：音频是墙钟 10s，视频跨度是 10s × 倍速
    let endMs: number;
    if (this.latestAnchorMs > 0 && this.latestAnchorMs > this.lastChunkEndMs) {
      endMs = this.latestAnchorMs;
      this.staleAnchorCount = 0;
    } else {
      // 锚点失效兜底：按上一次端点 + 音频时长 × 倍速累加
      this.staleAnchorCount += 1;
      endMs = Math.max(this.lastChunkEndMs, this.chunkStartMs) + Math.round(durationMs * rate);
      if (this.staleAnchorCount === 2) {
        log('asr', '锚点未推进，退回按墙钟累加', { anchorMs: this.latestAnchorMs, lastEndMs: this.lastChunkEndMs, rate });
      }
    }
    const startMs = Math.max(0, Math.round(endMs - durationMs * rate));
    this.lastChunkEndMs = endMs;
    this.chunkStartMs = endMs;

    if (this.queue.length >= MAX_QUEUE) {
      this.queue.shift();
      this.stats.failedChunks += 1;
    }
    this.queue.push({
      pcm,
      startMs,
      endMs,
      at: Date.now(),
      courseId: this.ctx?.courseId ?? null
    });
    log('asr', '分片入队', { frames, rms: Number(rms.toFixed(5)), startMs, endMs, queue: this.queue.length });
    void this.drainQueue();
  }

  private async drainQueue() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length) {
        const job = this.queue.shift() as ChunkJob;
        if (!this.enabled) continue;
        if (job.courseId != null && this.ctx?.courseId != null && job.courseId !== this.ctx.courseId) {
          log('asr', '课程已切换，丢弃旧分片', { jobCourse: job.courseId, current: this.ctx?.courseId });
          continue;
        }
        await this.transcribe(job);
      }
    } finally {
      this.processing = false;
    }
  }

  /** 返回 sherpa 可用的 ASCII 模型/tokens/WAV 目录（中文路径会 hardlink 到 Public） */
  private runtimeFor(model: AsrModelInfo): { model: string; tokens: string; wavDir: string } {
    const tmp = this.tmpDir();
    const asciiTmp = isAsciiPath(tmp);
    const modelAscii = isAsciiPath(model.model as string) && isAsciiPath(model.tokens as string);
    if (!modelAscii) {
      const root = asciiRuntimeRoot();
      if (!root) throw new Error('找不到可写的纯英文临时目录（C:\\Users\\Public\\XuewaASR）');
      const stage = (src: string, dest: string) => {
        const size = fs.statSync(src).size;
        if (fs.existsSync(dest) && fs.statSync(dest).size === size) return dest;
        fs.rmSync(dest, { force: true });
        try {
          fs.linkSync(src, dest);
        } catch {
          log('asr', '硬链接失败，改为复制模型文件', { src, dest });
          fs.copyFileSync(src, dest);
        }
        return dest;
      };
      const stagedModel = stage(model.model as string, path.join(root, MODEL_FILE));
      const stagedTokens = stage(model.tokens as string, path.join(root, TOKENS_FILE));
      return { model: stagedModel, tokens: stagedTokens, wavDir: root };
    }
    const wavDir = asciiTmp ? tmp : asciiRuntimeRoot();
    if (!wavDir) throw new Error('找不到可写的纯英文临时目录（C:\\Users\\Public\\XuewaASR）');
    return { model: model.model as string, tokens: model.tokens as string, wavDir };
  }

  private async transcribe(job: ChunkJob) {
    const model = this.model;
    if (model.state !== 'ready' || !model.bin || !model.model || !model.tokens) {
      this.stats.failedChunks += 1;
      return;
    }
    const startedAt = Date.now();
    const base = `${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
    let wavPath = '';
    try {
      const runtime = this.runtimeFor(model);
      wavPath = path.join(runtime.wavDir, `${base}.wav`);
      fs.writeFileSync(wavPath, buildWav(job.pcm));
      const { code, stdout, stderr } = await this.runSherpa(model.bin, runtime.model, runtime.tokens, wavPath);
      const text = parseSherpaOutput(stdout, stderr);
      if (!text) {
        this.stats.failedChunks += 1;
        log('asr', '转写结果为空', { code, stdout: stdout.slice(-200), stderr: stderr.slice(-200) });
        return;
      }
      if (!this.enabled) return;
      // 时间轴先按字数分配，再吸附到句间静音中点（轻量校正，不改文本/总时长）。
      // 没有可用静音时保持原分配，避免整段重对齐带来的抖动。
      const baseSegments = planSegments(text, job.startMs, job.endMs);
      const gaps = findSilenceGaps(job.pcm, job.startMs, job.endMs);
      const aligned = snapSegmentsToSilence(baseSegments, gaps);
      const segments = aligned.segments;
      if (aligned.adjusted > 0) {
        log('asr', '按句间静音轻量校正时间轴', {
          courseId: job.courseId,
          adjusted: aligned.adjusted,
          gaps: gaps.length,
          startMs: job.startMs,
          endMs: job.endMs
        });
      }
      if (!segments.length) {
        this.stats.failedChunks += 1;
        return;
      }
      const res = await requestCore(
        'desktop.subtitle.report',
        { segments, lang: 'zh', source: 'asr', note: 'desktop-asr', courseId: job.courseId },
        5000
      );
      const ok = Boolean(res?.result?.ok);
      if (!ok) {
        this.stats.failedChunks += 1;
        this.lastError = res?.result?.reason || res?.error?.message || 'subtitle.report 失败';
        log('asr', 'ASR 字幕上报失败', { result: res?.result ?? null, error: res?.error ?? null });
        return;
      }
      this.stats.transcripts += segments.length;
      this.stats.lastAt = Date.now();
      this.stats.lastText = text.slice(0, 160);
      this.stats.latencyMs = Date.now() - job.at;
      this.lastError = null;
      log('asr', 'ASR 字幕入库', {
        startMs: job.startMs,
        endMs: job.endMs,
        ms: Date.now() - startedAt,
        latencyMs: this.stats.latencyMs,
        segments: segments.length,
        chars: text.length,
        text: text.slice(0, 60)
      });
      this.emit();
    } catch (err) {
      this.stats.failedChunks += 1;
      this.lastError = String((err as Error)?.message || err);
      log('asr', '转写异常', { error: this.lastError });
    } finally {
      try {
        if (wavPath) fs.rmSync(wavPath, { force: true });
      } catch {
        /* 忽略临时文件清理失败 */
      }
    }
  }

  private runSherpa(
    bin: string,
    model: string,
    tokens: string,
    wavPath: string
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const args = [
        `--tokens=${tokens}`,
        `--sense-voice-model=${model}`,
        '--num-threads=2',
        '--print-args=false',
        wavPath
      ];
      const child = spawn(bin, args, {
        cwd: path.dirname(bin),
        windowsHide: true
      });
      this.proc = child;
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* 忽略 */
        }
      }, PROC_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => {
        if (stdout.length < 20000) stdout += d.toString('utf8');
      });
      child.stderr?.on('data', (d: Buffer) => {
        if (stderr.length < 20000) stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        this.proc = null;
        resolve({ code: -1, stdout, stderr: `${stderr}\n${String(err.message || err)}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.proc === child) this.proc = null;
        resolve({ code, stdout, stderr });
      });
    });
  }

  private killProc() {
    if (!this.proc) return;
    try {
      this.proc.kill();
    } catch {
      /* 忽略 */
    }
    this.proc = null;
  }
}

export const asrService = new AsrService();
