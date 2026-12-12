import { app, nativeImage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';
import { recognizeImage } from './ocr';

/**
 * 聊天图片：原图落 userData/chat-images，聊天记录只存路径与摘要。
 * 模型是纯文本接口，图片只通过本地 OCR 提取文字后作为上下文；不要声称模型"看见"了图片。
 */
const MAX_BYTES = 8 * 1024 * 1024;
/** OCR 文本上限，避免一张超长截图把上下文预算吃光 */
const MAX_OCR_CHARS = 4000;

const MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/gif': '.gif'
};

const NAME_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];

export interface SavedImage {
  ok: boolean;
  image?: { id: number; path: string; name: string; mime: string; bytes: number };
  thumb?: string | null;
  ocrChars?: number;
  ocrReason?: string;
  message?: string;
}

export function chatImageDir() {
  return path.join(app.getPath('userData'), 'chat-images');
}

function mimeOf(name: string, declared?: string) {
  const clean = String(declared || '').toLowerCase();
  if (MIME_EXT[clean]) return clean;
  const ext = path.extname(String(name || '')).toLowerCase();
  const hit = Object.entries(MIME_EXT).find(([, value]) => value === ext || (ext === '.jpeg' && value === '.jpg'));
  return hit ? hit[0] : 'image/png';
}

/** 原图落盘：sha256 做文件名，重复选择同一张图不会产生多份 */
export function saveImageFile(buffer: Buffer, name: string, declaredMime?: string) {
  if (!buffer?.length) return { ok: false as const, message: '图片内容为空' };
  if (buffer.length > MAX_BYTES) return { ok: false as const, message: '图片超过 8MB，请压缩后再试' };
  const mime = mimeOf(name, declaredMime);
  const ext = MIME_EXT[mime] || '.png';
  const dir = chatImageDir();
  fs.mkdirSync(dir, { recursive: true });
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24);
  const target = path.join(dir, `${hash}${ext}`);
  if (!fs.existsSync(target)) fs.writeFileSync(target, buffer);
  const cleanName = path.basename(String(name || `图片${ext}`)).slice(0, 80) || `图片${ext}`;
  return { ok: true as const, path: target, name: cleanName, mime, bytes: buffer.length };
}

/** 用 nativeImage 生成缩略图；高 DPI 下用 480 宽，气泡里显示 160 左右仍然清晰 */
const thumbCache = new Map<string, { mtimeMs: number; dataUrl: string | null }>();

export function thumbOf(imagePath: string): string | null {
  if (!imagePath) return null;
  try {
    const stat = fs.statSync(imagePath);
    const cached = thumbCache.get(imagePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.dataUrl;
    const image = nativeImage.createFromPath(imagePath);
    const dataUrl = image.isEmpty()
      ? null
      : image.resize({ width: 480, quality: 'good' }).toDataURL({ scaleFactor: 1 });
    if (thumbCache.size > 120) {
      const first = thumbCache.keys().next().value;
      if (first) thumbCache.delete(first);
    }
    thumbCache.set(imagePath, { mtimeMs: stat.mtimeMs, dataUrl });
    return dataUrl;
  } catch {
    return null;
  }
}

/**
 * 落盘 + 离线 OCR。
 * OCR 失败不阻断发送：返回 ocrChars=0 与明确原因，由界面提示“未识别到文字”。
 */
export async function prepareImage(buffer: Buffer, name: string, mime?: string) {
  const saved = saveImageFile(buffer, name, mime);
  if (!saved.ok) return { ok: false as const, message: saved.message };

  let text = '';
  let reason = '';
  try {
    const ocr = await recognizeImage(saved.path);
    if (ocr.ok) {
      text = String(ocr.text || '');
      if (text.length > MAX_OCR_CHARS) text = text.slice(0, MAX_OCR_CHARS);
    } else {
      reason = ocr.reason || 'unavailable';
    }
  } catch (err) {
    reason = 'exec_failed';
    log('ocr', 'OCR 异常', { message: String(err).slice(0, 160) });
  }

  return {
    ok: true as const,
    file: saved as { path: string; name: string; mime: string; bytes: number },
    thumb: thumbOf(saved.path),
    ocrText: text,
    ocrChars: text.length,
    ocrReason: reason || undefined
  };
}

export function isSupportedImageName(name: string) {
  return NAME_EXT.includes(path.extname(String(name || '')).toLowerCase());
}
