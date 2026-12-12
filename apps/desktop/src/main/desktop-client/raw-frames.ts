/**
 * 原始帧落盘（可选开关，默认关闭）。
 *
 * 目的：给换页算法留一份「真实 2 秒帧流」——每 2 秒把采集到的整窗帧原样写盘，
 * 不做换页判定、不裁剪视频区、不做同页判重；只做 PNG 无损压缩和目录组织。
 *
 * 开关：环境变量 CC_RAW_FRAMES=1（dev 用 npm run dev:raw）。
 *   CC_RAW_FRAMES_DIR       落盘根目录，默认 <userData>/raw-frames
 *   CC_RAW_FRAMES_INTERVAL_MS 采样间隔，默认 2000（tick 本身 1000ms）
 * 目录：{root}/course-{courseId}/run-YYYYMMDD-HHmmss/
 *   frames/000001.png ...
 *   manifest.jsonl  每帧一行（崩溃后仍可恢复）
 *   run.json        本次采集的汇总与状态
 *
 * 只写采集流拿到的整窗帧（宽度上限约 1280，高度随窗口比例，含标题栏），
 * 不写音频、不写裁剪后的视频区；与现有课件页流水线互不影响。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { encodePng } from '@cc/capture';
import { log } from '../logger';

function envFlag(name: string) {
  const v = String(process.env[name] || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

function envInt(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}

const ENABLED = envFlag('CC_RAW_FRAMES');
const INTERVAL_MS = Math.max(1000, envInt('CC_RAW_FRAMES_INTERVAL_MS', 2000));
const ROOT_DIR = process.env.CC_RAW_FRAMES_DIR || path.join(app.getPath('userData'), 'raw-frames');

export interface RawFrameInput {
  courseId: number;
  title: string;
  sessionId: number | null;
  bitmap: { width: number; height: number; data: Uint8Array | Buffer };
  wallMs: number;
  anchorMs: number | null;
  anchorSource?: string;
  anchorConfidence?: string;
  playing?: boolean;
}

interface RunState {
  courseId: number;
  title: string;
  sessionId: number | null;
  dir: string;
  framesDir: string;
  manifestFile: string;
  runFile: string;
  startedAt: number;
  frameCount: number;
  totalBytes: number;
  firstWallMs: number | null;
  lastWallMs: number | null;
  firstAnchorMs: number | null;
  lastAnchorMs: number | null;
  width: number;
  height: number;
  lastWriteAt: number;
  updatedAt: number;
}

function pad(n: number, width = 2) {
  return String(n).padStart(width, '0');
}

function stamp(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function uniqueDir(parent: string, base: string) {
  let dir = path.join(parent, base);
  let i = 2;
  while (fs.existsSync(dir)) {
    dir = path.join(parent, `${base}-${i}`);
    i += 1;
  }
  return dir;
}

class RawFrameSink {
  readonly enabled = ENABLED;
  readonly intervalMs = INTERVAL_MS;
  readonly rootDir = ROOT_DIR;

  private run: RunState | null = null;
  private broken = false;

  status() {
    const run = this.run;
    return {
      enabled: this.enabled,
      broken: this.broken,
      rootDir: this.rootDir,
      intervalMs: this.intervalMs,
      courseId: run?.courseId ?? null,
      sessionId: run?.sessionId ?? null,
      dir: run?.dir ?? null,
      frames: run?.frameCount ?? 0,
      totalBytes: run?.totalBytes ?? 0,
      lastWriteAt: run?.lastWriteAt ?? null
    };
  }

  /** 每个采集 tick 调用；内部按 interval 节流，调用方不用管间隔 */
  offer(input: RawFrameInput) {
    if (!this.enabled || this.broken) return;
    const { bitmap, courseId, sessionId } = input;
    if (!courseId || !bitmap || !bitmap.width || !bitmap.height) return;
    if (!bitmap.data || bitmap.data.length < bitmap.width * bitmap.height * 4) return;

    if (!this.run || this.run.courseId !== courseId || this.run.sessionId !== sessionId) {
      if (this.run) this.finish('session_switch');
      this.start(input);
      if (!this.run) return;
    }
    const run = this.run;
    if (input.wallMs - run.lastWriteAt < this.intervalMs) return;

    try {
      const buf = encodePng(bitmap as never);
      run.frameCount += 1;
      const name = `${String(run.frameCount).padStart(6, '0')}.png`;
      const file = path.join(run.framesDir, name);
      fs.writeFileSync(file, buf);
      run.totalBytes += buf.length;
      run.lastWriteAt = input.wallMs;
      run.updatedAt = Date.now();
      run.lastWallMs = input.wallMs;
      run.width = bitmap.width;
      run.height = bitmap.height;
      if (run.firstWallMs == null) run.firstWallMs = input.wallMs;
      if (input.anchorMs != null && Number.isFinite(input.anchorMs)) {
        if (run.firstAnchorMs == null) run.firstAnchorMs = Math.round(input.anchorMs);
        run.lastAnchorMs = Math.round(input.anchorMs);
      }
      const row = {
        i: run.frameCount,
        file: name,
        wallMs: input.wallMs,
        anchorMs: input.anchorMs == null ? null : Math.round(input.anchorMs),
        anchorSource: input.anchorSource || null,
        anchorConfidence: input.anchorConfidence || null,
        playing: Boolean(input.playing),
        width: bitmap.width,
        height: bitmap.height,
        bytes: buf.length
      };
      fs.appendFileSync(run.manifestFile, `${JSON.stringify(row)}\n`, 'utf8');
      // 每 30 帧刷一次 run.json（约 1 分钟），崩溃时最多丢一分钟的汇总
      if (run.frameCount % 30 === 0) this.writeRun('running', null);
    } catch (err) {
      this.broken = true;
      log('capture', '原始帧落盘失败，已停止本次落盘', {
        dir: this.run?.dir || null,
        message: (err as Error)?.message || String(err)
      });
      this.finish('write-failed');
    }
  }

  finish(reason: string) {
    if (!this.run) return;
    this.writeRun('stopped', reason);
    log('capture', '原始帧落盘已结束', {
      courseId: this.run.courseId,
      sessionId: this.run.sessionId,
      frames: this.run.frameCount,
      bytes: this.run.totalBytes,
      reason,
      dir: this.run.dir
    });
    this.run = null;
  }

  private start(input: RawFrameInput) {
    try {
      const startedAt = Date.now();
      const courseDir = path.join(this.rootDir, `course-${input.courseId}`);
      const dir = uniqueDir(courseDir, `run-${stamp(startedAt)}`);
      const framesDir = path.join(dir, 'frames');
      fs.mkdirSync(framesDir, { recursive: true });
      this.run = {
        courseId: input.courseId,
        title: String(input.title || ''),
        sessionId: input.sessionId,
        dir,
        framesDir,
        manifestFile: path.join(dir, 'manifest.jsonl'),
        runFile: path.join(dir, 'run.json'),
        startedAt,
        frameCount: 0,
        totalBytes: 0,
        firstWallMs: null,
        lastWallMs: null,
        firstAnchorMs: null,
        lastAnchorMs: null,
        width: input.bitmap.width,
        height: input.bitmap.height,
        lastWriteAt: 0,
        updatedAt: startedAt
      };
      this.writeRun('running', null);
      log('capture', '原始帧落盘已开始', {
        courseId: input.courseId,
        sessionId: input.sessionId,
        title: input.title,
        dir,
        intervalMs: this.intervalMs
      });
    } catch (err) {
      this.broken = true;
      this.run = null;
      log('capture', '原始帧落盘初始化失败', { message: (err as Error)?.message || String(err) });
    }
  }

  private writeRun(status: 'running' | 'stopped', stopReason: string | null) {
    const run = this.run;
    if (!run) return;
    const payload = {
      version: 1,
      status,
      stopReason,
      courseId: run.courseId,
      title: run.title,
      sessionId: run.sessionId,
      appVersion: app.getVersion(),
      startedAt: run.startedAt,
      endedAt: status === 'stopped' ? Date.now() : null,
      intervalMs: this.intervalMs,
      format: 'png',
      source: 'window-frame',
      note: '整窗帧（含标题栏），采集流原始尺寸（宽度上限约 1280），未裁剪、未判重',
      frameCount: run.frameCount,
      totalBytes: run.totalBytes,
      avgBytes: run.frameCount ? Math.round(run.totalBytes / run.frameCount) : 0,
      firstWallMs: run.firstWallMs,
      lastWallMs: run.lastWallMs,
      firstAnchorMs: run.firstAnchorMs,
      lastAnchorMs: run.lastAnchorMs,
      resolution: { width: run.width, height: run.height },
      updatedAt: Date.now()
    };
    try {
      const tmp = `${run.runFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, run.runFile);
    } catch (err) {
      log('capture', 'run.json 写入失败', { message: (err as Error)?.message || String(err) });
    }
  }
}

export const rawFrames = new RawFrameSink();
