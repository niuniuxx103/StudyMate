/**
 * 窗口截图 → 视频区裁剪。
 *
 * 客户端会钳制外部设置的窗口尺寸/位置，布局不能缓存（见风险排查 §3.1），
 * 因此每帧都按"当前截图尺寸 + 客户区 DIP 宽"重新算标题栏：
 *   1) 像素梯度找标题栏下沿（最稳）；
 *   2) 54 CSS px × 截图缩放比做互校（实测 175% = 55.8 CSS px）；
 *   3) 16:9 校验；偏差 >5% 直接判失败，不回退整屏。
 */

export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array | Buffer;
}

export interface LayoutCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult {
  ok: boolean;
  reason?: 'aspect' | 'titlebar' | 'too-small' | 'black' | 'empty' | 'crop-empty';
  crop: LayoutCrop;
  titleBarPx: number;
  titleBarSource: 'pixel' | 'css-constant' | 'fallback';
  aspect: number;
  aspectErrPct: number;
  letterbox: { top: number; bottom: number; left: number; right: number };
}

export const LAYOUT = {
  titleBarCssPx: 54,
  titleBarGradientMin: 8,
  titleBarSearchRatio: 0.18,
  aspectTolerancePct: 1.5,
  hardFailAspectPct: 5,
  maxTitleBarPct: 15,
  minWindowWidth: 640,
  minWindowHeight: 360,
  letterboxEdgeRatio: 0.02,
  pixelTolerancePx: 3
} as const;

const TARGET_ASPECT = 16 / 9;

function rowMeans(bitmap: Bitmap, rows: number) {
  const { width, height, data } = bitmap;
  const stepX = Math.max(1, Math.floor(width / 320));
  const means = new Float64Array(rows);
  for (let y = 0; y < rows; y += 1) {
    let sum = 0;
    let n = 0;
    const base = y * width * 4;
    for (let x = 0; x < width; x += stepX) {
      const i = base + x * 4;
      sum += (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
      n += 1;
    }
    means[y] = n ? sum / n : 0;
  }
  return means;
}

function fallback(reason: LayoutResult['reason'], bitmap: Bitmap): LayoutResult {
  return {
    ok: false,
    reason,
    crop: { x: 0, y: 0, width: bitmap.width, height: bitmap.height },
    titleBarPx: 0,
    titleBarSource: 'fallback',
    aspect: 0,
    aspectErrPct: 100,
    letterbox: { top: 0, bottom: 0, left: 0, right: 0 }
  };
}

function findLetterbox(bitmap: Bitmap, top: number) {
  const { width, height, data } = bitmap;
  const videoH = height - top;
  const stepY = Math.max(1, Math.floor(videoH / 96));
  const colMean = (x: number) => {
    let sum = 0;
    let n = 0;
    for (let y = top; y < height; y += stepY) {
      const i = (y * width + x) * 4;
      sum += (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
      n += 1;
    }
    return n ? sum / n : 255;
  };
  let left = 0;
  while (left < width * 0.3 && colMean(left) < 10) left += 1;
  let right = 0;
  while (right < width * 0.3 && colMean(width - 1 - right) < 10) right += 1;
  const minEdge = Math.round(width * LAYOUT.letterboxEdgeRatio);
  return {
    left: left > minEdge ? left : 0,
    right: right > minEdge ? right : 0
  };
}

/**
 * @param bitmap 窗口截图（RGBA）
 * @param meta.clientWidthDip 客户区宽度（DIP）；缺失时按高度比例回退
 * @param meta.scaleFactor DPI 缩放（仅记录，换算用客户区宽度做，避免截图取整误差）
 */
export function measureLayout(
  bitmap: Bitmap,
  meta: { clientWidthDip?: number; scaleFactor?: number } = {}
): LayoutResult {
  const { width, height } = bitmap || { width: 0, height: 0 };
  if (!bitmap || !width || !height || !bitmap.data || bitmap.data.length < width * height * 4) {
    return fallback('empty', bitmap || { width: 0, height: 0, data: new Uint8Array(0) });
  }
  if (width < LAYOUT.minWindowWidth || height < LAYOUT.minWindowHeight) return fallback('too-small', bitmap);

  // 整帧全黑：交给 frame-guard 的 black 判定，这里只兜底
  const rows = rowMeans(bitmap, height);
  const overall = rows.reduce((a, b) => a + b, 0) / height;
  if (overall <= 1) return fallback('black', bitmap);

  const clientWidthDip = Number(meta.clientWidthDip || 0);
  const cssPx =
    clientWidthDip > 0
      ? LAYOUT.titleBarCssPx * (width / clientWidthDip)
      : height * 0.0639;
  const cssSource: 'css-constant' | 'fallback' = clientWidthDip > 0 ? 'css-constant' : 'fallback';

  const searchEnd = Math.max(6, Math.min(height - 4, Math.floor(height * LAYOUT.titleBarSearchRatio)));
  let bestY = 0;
  let bestGrad = 0;
  for (let y = 3; y < searchEnd; y += 1) {
    const grad = Math.abs(rows[y] - rows[y - 3]);
    if (grad > bestGrad) {
      bestGrad = grad;
      bestY = y;
    }
  }

  let titleBarPx: number;
  let titleBarSource: LayoutResult['titleBarSource'];
  if (bestGrad >= LAYOUT.titleBarGradientMin && bestY > 0) {
    titleBarPx = bestY;
    titleBarSource = 'pixel';
  } else {
    titleBarPx = Math.round(cssPx);
    titleBarSource = cssSource;
  }
  // 像素检测与常量互校：偏差超过 3px 说明检测到的是画面内横线，改用常量
  if (titleBarSource === 'pixel' && Math.abs(titleBarPx - cssPx) > LAYOUT.pixelTolerancePx) {
    titleBarPx = Math.round(cssPx);
    titleBarSource = cssSource;
  }

  if (titleBarPx <= 0 || titleBarPx / height > LAYOUT.maxTitleBarPct / 100) {
    return { ...fallback('titlebar', bitmap), titleBarPx, titleBarSource, aspectErrPct: 100 };
  }

  let aspect = width / (height - titleBarPx);
  let errPct = (Math.abs(aspect - TARGET_ASPECT) / TARGET_ASPECT) * 100;

  if (errPct > LAYOUT.aspectTolerancePct && errPct <= LAYOUT.hardFailAspectPct) {
    // 在 ±2% 高度内微调标题栏，让 16:9 误差最小；不改变"每帧重算"的性质
    const ideal = Math.round(height - width / TARGET_ASPECT);
    if (ideal > 0 && Math.abs(ideal - titleBarPx) <= height * 0.02) {
      titleBarPx = ideal;
      aspect = width / (height - titleBarPx);
      errPct = (Math.abs(aspect - TARGET_ASPECT) / TARGET_ASPECT) * 100;
    }
  }
  if (errPct > LAYOUT.hardFailAspectPct) {
    return { ...fallback('aspect', bitmap), titleBarPx, titleBarSource, aspect, aspectErrPct: errPct };
  }

  const box = findLetterbox(bitmap, titleBarPx);
  const crop: LayoutCrop = {
    x: box.left,
    y: titleBarPx,
    width: Math.max(1, width - box.left - box.right),
    height: Math.max(1, height - titleBarPx)
  };
  crop.width = Math.min(crop.width, width - crop.x);
  crop.height = Math.min(crop.height, height - crop.y);
  if (crop.width < 40 || crop.height < 40) {
    return { ...fallback('crop-empty', bitmap), titleBarPx, titleBarSource, aspect, aspectErrPct: errPct };
  }

  return {
    ok: true,
    crop,
    titleBarPx,
    titleBarSource,
    aspect,
    aspectErrPct: errPct,
    letterbox: { top: 0, bottom: 0, left: box.left, right: box.right }
  };
}

export interface WindowBoundsLike {
  rect: { x: number; y: number; width: number; height: number };
  client: { x: number; y: number; width: number; height: number };
}

/** 帧比窗口大出这个比例才认为捕获画面包含窗口外的留白/阴影，需要按 bounds 裁 */
const CONTENT_CROP_SLACK = 1.02;
/** 裁完只剩不到 35% 面积，说明 bounds 不可信，放弃裁剪走整屏 */
const CONTENT_CROP_MIN_RATIO = 0.35;

/**
 * 用窗口 bounds 把捕获画面裁到客户端内容区（B 站播放器所在区域）。
 *
 * 只在帧尺寸明显大于窗口 bounds 时裁剪：window 采集源在常态下帧≈窗口，
 * 此时返回 null，调用方继续用整窗帧算签名，保证与旧行为一致。
 * rect/client 都来自 DPI 感知的窗口探测（物理像素），这里按帧/窗口比例换算。
 */
export function contentCropOf(
  bitmap: Bitmap,
  win: WindowBoundsLike | null | undefined
): LayoutCrop | null {
  if (!bitmap || !win) return null;
  const { width, height } = bitmap;
  const rect = win.rect;
  const client = win.client;
  if (
    !(width > 0 && height > 0) ||
    !(rect.width > 0 && rect.height > 0) ||
    !(client.width > 0 && client.height > 0)
  ) {
    return null;
  }
  const scaleX = width / rect.width;
  const scaleY = height / rect.height;
  if (scaleX < CONTENT_CROP_SLACK || scaleY < CONTENT_CROP_SLACK) return null;
  const x = Math.round((client.x - rect.x) * scaleX);
  const y = Math.round((client.y - rect.y) * scaleY);
  const w = Math.round(client.width * scaleX);
  const h = Math.round(client.height * scaleY);
  if (x < 0 || y < 0 || w < 40 || h < 40) return null;
  if (x + w > width || y + h > height) return null;
  if (w * h < width * height * CONTENT_CROP_MIN_RATIO) return null;
  return { x, y, width: w, height: h };
}

/** 按行拷出裁剪区域（避免 NativeImage.crop 在分数 DPI 下的行跨度问题） */
export function cropBitmap(bitmap: Bitmap, crop: LayoutCrop): Bitmap {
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
