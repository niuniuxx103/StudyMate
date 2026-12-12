/**
 * 播放器控制栏时间读数 OCR：识别 “00:12 / 10:30” 这类文本。
 * 这是倍速与剩余时长的主信号：一次读数同时给出已播放与总时长，不依赖播放器内部状态。
 * OCR 串行执行，失败/超时只影响本次读数，不影响字幕与截帧。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from '@cc/capture';
import { recognizeImage } from '../ocr';
import { log } from '../logger';
import { cropBitmap, type Bitmap } from './layout';
import { parsePlayerTime, type PlayerTime } from './player-time-parse';

export { parsePlayerTime };
export type { PlayerTime };

export interface PlayerTimeResult extends Partial<PlayerTime> {
  ok: boolean;
  text: string;
  ms: number;
  reason?: string;
}

/** 控制栏在视频区底部；时间读数通常在右侧 */
export const PROGRESS_BAND = {
  x0: 0.52,
  x1: 1.0,
  y0: 0.86,
  y1: 0.995
} as const;

let busy = false;

export async function readPlayerTime(bitmap: Bitmap): Promise<PlayerTimeResult> {
  const started = Date.now();
  if (busy) return { ok: false, text: '', ms: 0, reason: 'busy' };
  if (!bitmap || bitmap.width < 160 || bitmap.height < 90) {
    return { ok: false, text: '', ms: 0, reason: 'bitmap-too-small' };
  }
  busy = true;
  let file: string | null = null;
  try {
    const crop = {
      x: Math.round(bitmap.width * PROGRESS_BAND.x0),
      y: Math.round(bitmap.height * PROGRESS_BAND.y0),
      width: Math.round(bitmap.width * (PROGRESS_BAND.x1 - PROGRESS_BAND.x0)),
      height: Math.round(bitmap.height * (PROGRESS_BAND.y1 - PROGRESS_BAND.y0))
    };
    const band = cropBitmap(bitmap, crop);
    const dir = app.getPath('temp');
    file = path.join(dir, `cc-player-time-${process.pid}.png`);
    fs.writeFileSync(file, encodePng(band));
    const res = await recognizeImage(file);
    const text = String(res.text || '').replace(/\s+/g, ' ').trim();
    const parsed = parsePlayerTime(text);
    return {
      ok: Boolean(parsed),
      text: text.slice(0, 120),
      ms: Date.now() - started,
      reason: parsed ? undefined : res.ok ? 'no-time-text' : res.reason,
      ...(parsed || {})
    };
  } catch (err) {
    log('capture', '播放器读数 OCR 异常', { message: String(err).slice(0, 160) });
    return { ok: false, text: '', ms: Date.now() - started, reason: 'exec_failed' };
  } finally {
    busy = false;
    if (file) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* 忽略临时文件清理失败 */
      }
    }
  }
}
