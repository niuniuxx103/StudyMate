/**
 * 感知哈希与画质指标：
 * - dHash 64 位（9×8 灰度），用于判重
 * - 拉普拉斯方差，用于模糊判定
 * - 颜色直方图，用于纯色/黑屏/加载态判定
 * - 裁剪完整性（斜切/撕裂/边框）见 integrity.js
 */
import { cropIntegrity } from './integrity.js';

/** RGBA → 灰度 */
export function toGray(bitmap) {
  const { width, height, data } = bitmap;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  }
  return { gray, width, height };
}

/** 灰度图缩放到指定尺寸（盒式采样） */
export function resampleGray(gray, width, height, outWidth, outHeight) {
  const out = new Uint8Array(outWidth * outHeight);
  for (let y = 0; y < outHeight; y++) {
    const y0 = Math.floor((y * height) / outHeight);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / outHeight));
    for (let x = 0; x < outWidth; x++) {
      const x0 = Math.floor((x * width) / outWidth);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / outWidth));
      let sum = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          sum += gray[sy * width + sx];
          n++;
        }
      }
      out[y * outWidth + x] = Math.round(sum / n);
    }
  }
  return out;
}

/**
 * dHash：灰度缩放后逐行比较相邻像素。
 * 默认 9×8（64 位，设计文档口径）；整页课件只有版式与文字差异时 64 位区分力不足，
 * 截帧流水线使用 17×16（256 位）并在验收记录中说明偏差。
 * @param {object} bitmap RGBA
 * @param {number} cols 采样列数（比较 cols-1 次）
 * @param {number} rows 采样行数
 * @returns {string} 十六进制串，长度 = ceil((cols-1)*rows/4)
 */
export function dhash(bitmap, cols = 9, rows = 8) {
  const { gray, width, height } = toGray(bitmap);
  const small = resampleGray(gray, width, height, cols, rows);
  let bits = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols - 1; x++) {
      bits += small[y * cols + x] > small[y * cols + x + 1] ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4).padEnd(4, '0'), 2).toString(16);
  }
  return hex;
}

function popcount(n) {
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
}

/** 两个 dHash 的汉明距离；长度不同或非法输入返回 Infinity */
export function hammingDistance(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    if (Number.isNaN(x)) return Infinity;
    d += popcount(x);
  }
  return d;
}

/** 拉普拉斯方差（越大越清晰）；在缩放后的灰度图上算，控制成本 */
export function laplacianVariance(bitmap, maxEdge = 320) {
  const { gray, width, height } = toGray(bitmap);
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = Math.max(3, Math.round(width * scale));
  const h = Math.max(3, Math.round(height * scale));
  const small = resampleGray(gray, width, height, w, h);
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = 4 * small[i] - small[i - 1] - small[i + 1] - small[i - w] - small[i + w];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** 颜色统计：4bit 量化后的唯一色数 + 主色占比 */
export function contentStats(bitmap) {
  const { width, height, data } = bitmap;
  const buckets = new Map();
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 40000)));
  let total = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      buckets.set(key, (buckets.get(key) || 0) + 1);
      total++;
    }
  }
  let top = 0;
  for (const value of buckets.values()) if (value > top) top = value;
  return { uniqueColors: buckets.size, dominantRatio: total ? top / total : 1 };
}

export const QUALITY_DEFAULTS = {
  /** 拉普拉斯方差下限：低于此值视为模糊 */
  minLaplacian: 25,
  /** 唯一色数下限：低于此值视为纯色/黑屏/加载态 */
  minUniqueColors: 12,
  /** 主色占比上限：高于此值视为几乎纯色 */
  maxDominantRatio: 0.985
};

/**
 * 质量门：返回 {ok, reason, metrics}
 * reason: ok | blank | blur | crop-chrome | crop-shear | crop-tear
 * 裁剪完整性（斜切/撕裂/播放器边框）见 integrity.js；可用 options.integrity = false 关闭。
 */
export function qualityGate(bitmap, options = {}) {
  const opts = { ...QUALITY_DEFAULTS, ...options };
  const laplacian = laplacianVariance(bitmap);
  const stats = contentStats(bitmap);
  const metrics = { laplacian: Math.round(laplacian * 100) / 100, ...stats };
  if (stats.uniqueColors < opts.minUniqueColors || stats.dominantRatio > opts.maxDominantRatio) {
    return { ok: false, reason: 'blank', metrics };
  }
  if (laplacian < opts.minLaplacian) {
    return { ok: false, reason: 'blur', metrics };
  }
  if (opts.integrity !== false) {
    const integrity = cropIntegrity(bitmap, opts.integrity || {});
    metrics.integrity = integrity.metrics;
    if (!integrity.ok) return { ok: false, reason: integrity.reason, metrics };
  }
  return { ok: true, reason: 'ok', metrics };
}
