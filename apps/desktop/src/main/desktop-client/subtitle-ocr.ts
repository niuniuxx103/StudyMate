/**
 * 字幕带 OCR：只裁视频区底部，走 Windows.Media.Ocr（与现有 ocr.ts 同一条链路）。
 * 单次串行，失败/超时不影响截帧。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from '@cc/capture';
import { recognizeImage } from '../ocr';
import { log } from '../logger';
import { cropBitmap, type Bitmap } from './layout';
import { isCenteredSubtitle, type SubtitleBox } from './subtitle-lines';

export interface OcrLine {
  text: string;
  confidence: number;
}

export interface SubtitleOcrResult {
  ok: boolean;
  lines: OcrLine[];
  text: string;
  /** 是否存在“居中字幕行”（行中心 33%–67%、宽 ≥8%，排除时间/控制栏文本） */
  centered: boolean;
  boxCount: number;
  ms: number;
  reason?: string;
}

export const SUBTITLE_BAND = {
  x0: 0.08,
  x1: 0.92,
  y0: 0.82,
  y1: 0.97
} as const;

/**
 * 课件正文/标题带：相对画布的纵向范围；用于“标题区文本指纹”。
 * canvas 已经排除顶部播放器条，这里从画布顶部开始，确保大标题不被裁掉。
 */
export const HEADER_BAND = {
  y0: 0.0,
  y1: 0.34
} as const;

/** 通用区域 OCR：把任意裁剪区域写临时 PNG 后走 Windows OCR */
export async function ocrRegion(
  bitmap: Bitmap,
  box: { x: number; y: number; width: number; height: number }
): Promise<{ ok: boolean; text: string; boxes: Array<{ text: string; x: number; y: number; width: number; height: number }>; reason?: string }> {
  if (!bitmap || bitmap.width < 40 || bitmap.height < 20) {
    return { ok: false, text: '', boxes: [], reason: 'bitmap-too-small' };
  }
  let file: string | null = null;
  try {
    const band = cropBitmap(bitmap, {
      x: Math.max(0, Math.round(box.x)),
      y: Math.max(0, Math.round(box.y)),
      width: Math.max(8, Math.round(box.width)),
      height: Math.max(8, Math.round(box.height))
    });
    const dir = app.getPath('temp');
    file = path.join(dir, `cc-region-${process.pid}-${Date.now()}.png`);
    fs.writeFileSync(file, encodePng(band));
    const res = await recognizeImage(file);
    return { ok: res.ok, text: String(res.text || ''), boxes: res.boxes || [], reason: res.reason };
  } catch (err) {
    log('capture', '区域 OCR 异常', { message: String(err).slice(0, 160) });
    return { ok: false, text: '', boxes: [], reason: 'exec_failed' };
  } finally {
    if (file) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* 忽略 */
      }
    }
  }
}

/**
 * 课件标题/正文指纹：只裁画布上部（约 30%–52%），标题与题目编号都在这里。
 * 同一页的 OCR 结果稳定，换页后会明显变化。
 */
export async function ocrHeaderBand(
  bitmap: Bitmap,
  canvas: { x: number; y: number; width: number; height: number }
): Promise<string> {
  const box = {
    x: canvas.x,
    y: canvas.y + Math.round(canvas.height * HEADER_BAND.y0),
    width: canvas.width,
    height: Math.round(canvas.height * (HEADER_BAND.y1 - HEADER_BAND.y0))
  };
  const res = await ocrRegion(bitmap, box);
  if (!res.ok) return '';
  // 只取前两行有效文本：第一行是页面标题，第二行是题目/副标题。
  // 过滤掉 “00”“50” 这类公式/页码碎行，否则第二行会被噪声占据，
  // 导致同一页的不同帧文本指纹不一致，进而被拆成多页。
  // 整段 OCR 会把下一屏的相邻行带进来，导致两页被并成一页。
  const lines = String(res.text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, '').trim())
    .filter((line) => line.length >= 4 && /[\u4e00-\u9fa5a-zA-Z]/.test(line));
  return lines.slice(0, 2).join('').slice(0, 120);
}

let busy = false;

function cleanLine(text: string) {
  return String(text || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、,.!?;；:："'“”‘’（）()\-—…·]/g, '')
    .trim();
}

export async function ocrSubtitleBand(bitmap: Bitmap): Promise<SubtitleOcrResult> {
  const started = Date.now();
  if (busy) return { ok: false, lines: [], text: '', centered: false, boxCount: 0, ms: 0, reason: 'busy' };
  if (!bitmap || bitmap.width < 80 || bitmap.height < 40) {
    return { ok: false, lines: [], text: '', centered: false, boxCount: 0, ms: 0, reason: 'bitmap-too-small' };
  }
  busy = true;
  let file: string | null = null;
  try {
    const crop = {
      x: Math.round(bitmap.width * SUBTITLE_BAND.x0),
      y: Math.round(bitmap.height * SUBTITLE_BAND.y0),
      width: Math.round(bitmap.width * (SUBTITLE_BAND.x1 - SUBTITLE_BAND.x0)),
      height: Math.round(bitmap.height * (SUBTITLE_BAND.y1 - SUBTITLE_BAND.y0))
    };
    const band = cropBitmap(bitmap, crop);
    const dir = app.getPath('temp');
    file = path.join(dir, `cc-subtitle-${process.pid}.png`);
    fs.writeFileSync(file, encodePng(band));
    const res = await recognizeImage(file);
    const boxes: SubtitleBox[] = Array.isArray(res.boxes) ? res.boxes : [];
    const centered = boxes.some((box) => isCenteredSubtitle(box, band.width));
    const lines = String(res.text || '')
      .split(/\r?\n/)
      .map(cleanLine)
      .filter((text) => text.length >= 2)
      // Windows.Media.Ocr 不返回置信度，这里用长度做启发式；调用方只用阈值做粗筛
      .map((text) => ({ text, confidence: Math.min(1, text.length / 6) }));
    return {
      ok: res.ok,
      lines,
      text: lines.map((l) => l.text).join(''),
      centered,
      boxCount: boxes.length,
      ms: Date.now() - started,
      reason: res.ok ? undefined : res.reason
    };
  } catch (err) {
    log('capture', '字幕 OCR 异常', { message: String(err).slice(0, 160) });
    return {
      ok: false,
      lines: [],
      text: '',
      centered: false,
      boxCount: 0,
      ms: Date.now() - started,
      reason: 'exec_failed'
    };
  } finally {
    busy = false;
    if (file) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* 忽略：临时文件可能已被清理 */
      }
    }
  }
}
