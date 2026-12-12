/**
 * 窗口采集流：用一个隐藏渲染进程持有 getDisplayMedia 视频流，按需取帧。
 *
 * 为什么不再用 desktopCapturer.getSources 每秒取缩略图：
 * 实测（tools/mem/probe-sources.cjs）在 Windows/Electron 32 下，只要每秒调用一次
 * 带 thumbnailSize 的 getSources，主进程 RSS 就以 ~14MB/s 线性上涨，
 * 1600×1000 与 320×200 都一样，thumbnailSize 0×0 才稳定。
 * 因此选源只调用一次（0 尺寸，不生成缩略图），像素改由一条常驻视频流提供。
 *
 * 渲染进程：capture.html + src/renderer/src/capture.ts
 * 主进程：本文件负责选源、启停、取帧（请求/应答 IPC）。
 */
import { BrowserWindow, desktopCapturer, ipcMain, session, type DesktopCapturerSource } from 'electron';
import path from 'node:path';
import { log } from '../logger';
import { BRAND } from '../../shared/brand';

const APP_DIR = path.join(__dirname, '..');
const PRELOAD = path.join(APP_DIR, 'preload/index.js');
const PAGE = path.join(APP_DIR, 'renderer/capture.html');
const PARTITION = 'persist:cc-capture';
const GRAB_TIMEOUT_MS = 3000;

export interface CapturedFrame {
  ok: true;
  width: number;
  height: number;
  data: Buffer;
  ms: number;
}

export interface CaptureStreamStatus {
  streaming: boolean;
  ready: boolean;
  source: string | null;
  hwnd: number | null;
  size: { width: number; height: number } | null;
  frames: number;
  lastFrameAt: number | null;
  lastGrabMs: number | null;
  lastError: string | null;
  winPid: number | null;
}

class CaptureStream {
  private win: BrowserWindow | null = null;
  private winReady: Promise<void> | null = null;
  private ready = false;
  private streaming = false;
  private source: DesktopCapturerSource | null = null;
  private target: { hwnd: number; title: string } | null = null;
  private size: { width: number; height: number } | null = null;
  private pending = new Map<number, { resolve: (v: CapturedFrame | { ok: false; reason: string }) => void; timer: NodeJS.Timeout }>();
  private seq = 0;
  private frames = 0;
  private lastFrameAt: number | null = null;
  private lastGrabMs: number | null = null;
  private lastError: string | null = null;
  private startingAt = 0;
  private ipcReady = false;
  private destroyTimer: NodeJS.Timeout | null = null;

  status(): CaptureStreamStatus {
    return {
      streaming: this.streaming,
      ready: this.ready,
      source: this.source?.name ?? null,
      hwnd: this.target?.hwnd ?? null,
      size: this.size,
      frames: this.frames,
      lastFrameAt: this.lastFrameAt,
      lastGrabMs: this.lastGrabMs,
      lastError: this.lastError,
      winPid: this.win && !this.win.isDestroyed() ? this.win.webContents.getOSProcessId() || null : null
    };
  }

  getWindow() {
    return this.win;
  }

  /** 选源 + 启动流；窗口切换时重新绑定源 */
  async select(hwnd: number, title: string): Promise<boolean> {
    this.ensureIpc();
    if (this.target?.hwnd === hwnd && this.streaming && this.ready) return true;

    const sources = await desktopCapturer.getSources({
      types: ['window'],
      // 0×0 不生成缩略图：这是唯一不会让主进程 RSS 线性上涨的枚举方式
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false
    });
    const hit =
      sources.find((s) => s.id.startsWith(`window:${hwnd}:`)) ||
      (title ? sources.find((s) => s.name === title) : undefined);
    if (!hit) {
      this.lastError = 'source-missing';
      return false;
    }
    this.source = hit;
    this.target = { hwnd, title };
    await this.ensureWindow();
    await this.startStream();
    // 首次绑定/切源时给渲染进程一点时间建立轨道；后续 tick 直接复用
    const deadline = Date.now() + 2500;
    while (!this.ready && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return this.ready;
  }

  async grab(): Promise<CapturedFrame | { ok: false; reason: string }> {
    if (!this.ready || !this.streaming) return { ok: false, reason: 'stream-not-ready' };
    const win = this.win;
    if (!win || win.isDestroyed()) return { ok: false, reason: 'window-gone' };
    const started = Date.now();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, reason: 'grab-timeout' });
      }, GRAB_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      try {
        win.webContents.send('cc:capture.grab', { id });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, reason: `grab-send-failed:${String(err).slice(0, 60)}` });
      }
      this.lastGrabMs = Date.now() - started;
    });
  }

  stop() {
    this.streaming = false;
    this.ready = false;
    this.size = null;
    this.target = null;
    this.source = null;
    for (const [, item] of this.pending) {
      clearTimeout(item.timer);
      item.resolve({ ok: false, reason: 'stopped' });
    }
    this.pending.clear();
    const win = this.win;
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('cc:capture.ctrl', { action: 'stop' });
      } catch {
        /* 窗口正在销毁 */
      }
      const toDestroy = win;
      if (this.destroyTimer) clearTimeout(this.destroyTimer);
      this.destroyTimer = setTimeout(() => {
        this.destroyTimer = null;
        // 250ms 内又切回采集时不能误杀窗口
        if (!this.streaming && toDestroy && !toDestroy.isDestroyed()) toDestroy.destroy();
        if (this.win === toDestroy) {
          this.win = null;
          this.winReady = null;
        }
      }, 250);
    }
  }

  handleReady(payload: { ok?: boolean; message?: string; width?: number; height?: number }) {
    if (!payload?.ok) {
      this.ready = false;
      this.streaming = false;
      this.lastError = payload?.message || 'stream-start-failed';
      log('capture', '采集流启动失败', { error: this.lastError, source: this.source?.name ?? null });
      return;
    }
    this.ready = true;
    this.streaming = true;
    this.size = { width: Number(payload.width) || 0, height: Number(payload.height) || 0 };
    this.lastError = null;
    log('capture', '采集流已就绪', {
      source: this.source?.name ?? null,
      hwnd: this.target?.hwnd ?? null,
      width: this.size.width,
      height: this.size.height,
      ms: Date.now() - this.startingAt
    });
  }

  handleStopped() {
    this.streaming = false;
    this.ready = false;
  }

  handleFrame(payload: {
    id?: number;
    ok?: boolean;
    reason?: string;
    width?: number;
    height?: number;
    buffer?: ArrayBuffer;
    ms?: number;
  }) {
    const id = Number(payload?.id);
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    clearTimeout(item.timer);
    if (!payload?.ok || !payload.buffer) {
      item.resolve({ ok: false, reason: payload?.reason || 'frame-empty' });
      return;
    }
    const width = Number(payload.width) || 0;
    const height = Number(payload.height) || 0;
    const data = Buffer.from(payload.buffer);
    if (!width || !height || data.length < width * height * 4) {
      item.resolve({ ok: false, reason: 'frame-size-mismatch' });
      return;
    }
    this.frames += 1;
    this.lastFrameAt = Date.now();
    this.lastGrabMs = Number(payload.ms) || this.lastGrabMs;
    item.resolve({ ok: true, width, height, data, ms: Number(payload.ms) || 0 });
  }

  private ensureIpc() {
    if (this.ipcReady) return;
    this.ipcReady = true;
    ipcMain.on('cc:capture.ready', (_event, payload: { ok?: boolean; message?: string; width?: number; height?: number }) =>
      this.handleReady(payload)
    );
    ipcMain.on('cc:capture.stopped', () => this.handleStopped());
    ipcMain.on(
      'cc:capture.frame',
      (
        _event,
        payload: { id?: number; ok?: boolean; reason?: string; width?: number; height?: number; buffer?: ArrayBuffer; ms?: number }
      ) => this.handleFrame(payload)
    );
  }

  private ensureWindow(): Promise<void> {
    if (this.destroyTimer) {
      clearTimeout(this.destroyTimer);
      this.destroyTimer = null;
    }
    if (this.win && !this.win.isDestroyed()) {
      return this.winReady ?? Promise.resolve();
    }
    const win = new BrowserWindow({
      width: 320,
      height: 120,
      show: false,
      skipTaskbar: true,
      focusable: false,
      title: `${BRAND} · 采集`,
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        partition: PARTITION
      }
    });
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('render-process-gone', (_event, details) => {
      this.ready = false;
      this.streaming = false;
      this.lastError = `采集渲染进程退出：${details.reason}`;
      log('capture', '采集渲染进程退出', details);
      this.destroyWindow();
    });
    this.win = win;
    this.winReady = win.loadFile(PAGE).then(() => undefined);
    this.winReady.catch((err) => {
      this.lastError = `采集页加载失败：${String(err?.message || err)}`;
      log('capture', '采集页加载失败', { error: this.lastError });
    });

    const ses = session.fromPartition(PARTITION);
    ses.setDisplayMediaRequestHandler(
      (_request, callback) => {
        if (!this.source) {
          callback({});
          return;
        }
        // 只要视频：声音由 ASR 那条链路单独采集
        callback({ video: this.source });
      },
      { useSystemPicker: false }
    );
    return this.winReady;
  }

  private async startStream() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try {
      await (this.winReady ?? Promise.resolve());
    } catch {
      return;
    }
    if (!this.source) return;
    this.startingAt = Date.now();
    this.ready = false;
    this.streaming = true;
    try {
      win.webContents.send('cc:capture.ctrl', { action: 'start' });
    } catch (err) {
      this.lastError = `启动采集流失败：${String(err).slice(0, 80)}`;
    }
  }

  private destroyWindow() {
    this.winReady = null;
    this.ready = false;
    this.streaming = false;
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.destroy();
      } catch {
        /* 忽略 */
      }
    }
    this.win = null;
  }
}

export const captureStream = new CaptureStream();
