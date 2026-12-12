/**
 * 自动化实验公共工具：PowerShell 调用、位图裁剪、文本归一与对比指标。
 * 仅实验脚本使用，不进入产品构建。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from '../../packages/capture/src/png.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(HERE, 'out');
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function psRun(script, args = [], timeout = 300_000) {
  return new Promise((resolve, reject) => {
    execFile(
      PS,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`${path.basename(script)} 失败: ${stderr || err.message}`));
        else resolve(String(stdout || ''));
      }
    );
  });
}

export function readJson(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

/** 与 apps/desktop/src/main/desktop-client/layout.ts cropBitmap 相同语义 */
export function cropBitmap(bitmap, crop) {
  const { width, height, data } = bitmap;
  const x = Math.max(0, Math.min(width - 1, crop.x));
  const y = Math.max(0, Math.min(height - 1, crop.y));
  const w = Math.max(1, Math.min(crop.width, width - x));
  const h = Math.max(1, Math.min(crop.height, height - y));
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const src = ((y + row) * width + x) * 4;
    out.set(data.subarray(src, src + w * 4), row * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** 与 apps/desktop/src/main/desktop-client/subtitle-ocr.ts cleanLine 相同 */
export function cleanLine(text) {
  return String(text || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、,.!?;；:："'“”‘’（）()\-—…·/|]/g, '')
    .trim();
}

/** 控制栏时间读数行：这类行不能当作“有字幕” */
export function isTimeLikeLine(text) {
  const raw = String(text || '').replace(/[\s\u3000]+/g, '');
  if (!raw) return false;
  // 允许被字幕带右边界裁掉一半（"00：12 /"），也允许成对读数
  if (/^\d{1,2}[:：]\d{2}([/|｜])?$/.test(raw)) return true;
  if (/^\d{1,2}[:：]\d{2}([/|｜]\d{1,2}[:：]\d{2})?$/.test(raw)) return true;
  // OCR 常丢冒号/斜杠：原串出现过冒号且去掉符号后是 6–12 位数字，仍按时间读数处理
  const digits = raw.replace(/[^\d]/g, '');
  return /[:：]/.test(raw) && /^\d{6,12}$/.test(digits);
}

/** UI 文案模糊判定：OCR 常有 1–2 个字错（倍速→倍涑、设置→设罟） */
const UI_HINTS = [
  '发个友善的弹幕见证当下', '弹幕', '倍速', '自动', '字幕', '设置', '画中画', '网页全屏', '全屏', '清晰度'
];
function bigrams(text) {
  const chars = [...text];
  const set = new Set();
  for (let i = 0; i + 1 < chars.length; i += 1) set.add(chars[i] + chars[i + 1]);
  return set;
}
export function isUiLikeLine(text) {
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

/** B 站播放器控制栏固定 UI 文案（出现在字幕带里不算字幕） */
const UI_TOKENS = new Set([
  '发个友善的弹幕见证当下', '发个友善的弹幕', '弹幕', '倍速', '自动', '字幕', '设置',
  '画中画', '网页全屏', '全屏', '清晰度', '关闭弹幕', '开启弹幕'
]);
export function isUiTokenLine(text) {
  const t = cleanLine(text);
  if (!t) return false;
  if (UI_TOKENS.has(t)) return true;
  // 时间读数去掉标点后形如 00121030
  return /^\d{6,12}$/.test(t) && isTimeLikeLine(text);
}
export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

export function charAccuracy(expected, actual) {
  const a = cleanLine(expected);
  const b = cleanLine(actual);
  if (!a && !b) return 1;
  const d = levenshtein(a, b);
  return 1 - d / Math.max(1, Math.max(a.length, b.length));
}

export function pct(n, d) {
  return d ? `${((n / d) * 100).toFixed(1)}%` : 'n/a';
}

export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

export function tempDbCopy() {
  const src = path.join(process.env.LOCALAPPDATA || '', 'CourseCompanion', 'data');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-exp-'));
  for (const name of ['cc.db', 'cc.db-wal', 'cc.db-shm']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, name));
  }
  return { dir, db: path.join(dir, 'cc.db') };
}

export async function decodePngFile(file) {
  return decodePng(fs.readFileSync(file));
}

export { decodePng, encodePng };
