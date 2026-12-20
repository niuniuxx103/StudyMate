/**
 * 换页判定信号（与 Electron 无关，可被 Node 回放脚本直接引用）。
 *
 * 0.5.1 起不再依赖「WPS 编辑器灰底 + 白画布」这一种版式：
 *   1) 先判页面类型：编辑器画布 / 全屏白底课件 / 暗色课件 / 黑板 / 教师镜头 / 空白过渡；
 *   2) 课件页按「画布内容签名」判重：灰度缩略图 + 边缘图 + 分块变化率 + 边缘包含率；
 *   3) 同页保留“最完整的一帧”，页面签名不随同页书写/光标/选中高亮漂移；
 *   4) 黑板/代码/教师镜头/空白帧不进入 PPT；近黑帧不再当成板书。
 *
 * 兼容旧字段：thumbHash / layoutHash / headerHash / inkScore / canvas / railScore。
 */
import { dhash, hammingDistance } from './hash.js';

export const PAGE_SIGNAL_DEFAULTS = {
  canvasRightMin: 0.76,
  canvasRightMax: 0.96,
  canvasLeftMin: 0.04,
  canvasLeftMax: 0.2,
  /** 画布探测行数（用于 canvas 命中数，兼容旧字段） */
  canvasRows: 5,
  /** 内容签名网格 */
  sigGridW: 96,
  sigGridH: 54,
  sigCellX: 8,
  sigCellY: 4,
  /** 同页判定 */
  sigSameMae: 4,
  sigSameRecall: 0.7,
  sigSameCells: 0.45,
  sigSameIou: 0.12,
  /** 新页确认所需的连续稳定帧数 */
  hashConfirmFrames: 2,
  /** 同页替换为“更完整一帧”的 ink 提升 */
  inkImprove: 0.008,
  /** 板书清屏（空白帧）判定 */
  boardBlankInk: 0.008,
  boardBlankFrames: 2,
  /** 画布内墨迹阈值（luma < 120） */
  inkLuma: 120,
  /** 近黑/过曝帧：不参与课件，也不当成板书 */
  blackInk: 0.92,
  /** 空白内容占比下限 */
  blankCoverage: 0.006
};

function lumaAt(data, i) {
  return (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
}

function cropBitmap(bitmap, box) {
  const { width, height, data } = bitmap;
  const x = Math.max(0, Math.min(width - 1, Math.floor(box.x)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(box.y)));
  const w = Math.max(1, Math.min(Math.floor(box.width ?? box.w), width - x));
  const h = Math.max(1, Math.min(Math.floor(box.height ?? box.h), height - y));
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const src = ((y + row) * width + x) * 4;
    out.set(data.subarray(src, src + w * 4), row * w * 4);
  }
  return { width: w, height: h, data: out };
}

function rowMean(bitmap, y, step = 4) {
  const { width, data } = bitmap;
  let sum = 0;
  let n = 0;
  for (let x = 0; x < width; x += step) {
    sum += lumaAt(data, (y * width + x) * 4);
    n += 1;
  }
  return n ? sum / n : 0;
}

function letterboxOf(bitmap) {
  const { width, height } = bitmap;
  let top = 0;
  let bottom = 0;
  const max = Math.floor(height * 0.2);
  while (top < max && rowMean(bitmap, top) < 16) top += 1;
  while (bottom < max && rowMean(bitmap, height - 1 - bottom) < 16) bottom += 1;
  return { top, bottom, contentWidth: width, contentHeight: Math.max(1, height - top - bottom) };
}

function railScoreOf(bitmap, top, bottom) {
  const { width, data } = bitmap;
  const x0 = Math.round(width * 0.01);
  const x1 = Math.round(width * 0.09);
  let hit = 0;
  let n = 0;
  for (let y = top + 2; y < bottom - 2; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const l = lumaAt(data, (y * width + x) * 4);
      if (l >= 205 && l <= 246) hit += 1;
      n += 1;
    }
  }
  return n ? hit / n : 0;
}

function colorStats(bitmap) {
  const { width, height, data } = bitmap;
  let white = 0;
  let green = 0;
  let dark = 0;
  let skin = 0;
  let colorful = 0;
  let total = 0;
  const stepX = Math.max(1, Math.floor(width / 240));
  const stepY = Math.max(1, Math.floor(height / 135));
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      total += 1;
      if (r > 215 && g > 210 && b > 200) white += 1;
      if (g > r + 15 && g > b + 15 && g > 50) green += 1;
      if (r < 60 && g < 60 && b < 60) dark += 1;
      if (r > 80 && g > 30 && b > 15 && r > g + 8 && r > b + 15 && Math.abs(r - g) > 8) skin += 1;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx > 60 && mx - mn > 55) colorful += 1;
    }
  }
  return {
    white: white / total,
    green: green / total,
    dark: dark / total,
    skin: skin / total,
    colorful: colorful / total
  };
}

/**
 * 编辑器画布：多行找“从左侧起、宽度 50% 以上”的白区，并要求左侧存在纵向分界线。
 * 全屏课件没有编辑器左栏，右侧白区会一直延伸到 92% 以上，因此会被排除。
 */
function editorCanvasOf(bitmap, box, opts) {
  const { width, height, data } = bitmap;
  const y0 = box.top + 2;
  const y1 = Math.max(y0 + 4, height - box.bottom - 2);
  // WPS/Keynote 编辑器的画布上沿通常稳定，42% 行最能避开标题与工具栏
  const y = Math.round(y0 + (y1 - y0) * 0.42);
  let best = 0;
  let bestStart = -1;
  let cur = 0;
  let start = -1;
  const x0 = Math.floor(width * 0.18);
  const x1 = Math.floor(width * 0.78);
  for (let x = x0; x < x1; x += 1) {
    if (lumaAt(data, (y * width + x) * 4) >= 205) {
      if (cur === 0) start = x;
      cur += 1;
      if (cur > best) {
        best = cur;
        bestStart = start;
      }
    } else {
      cur = 0;
    }
  }
  if (best < width * 0.5 || bestStart < 0) return null;
  const lr = bestStart / width;
  const rr = (bestStart + best) / width;
  if (lr < opts.canvasLeftMin || lr > opts.canvasLeftMax || rr < opts.canvasRightMin || rr > opts.canvasRightMax) {
    return null;
  }
  // 左栏必须像“编辑器缩略图栏”：深色面板，或有多条缩略图分隔线。
  // 全屏课件左侧即使有文字/手写，也不会形成规则分隔线。
  let sum = 0;
  let n = 0;
  let separators = 0;
  for (let yy = y0 + 2; yy < y1; yy += 2) {
    let hits = 0;
    let count = 0;
    for (let xx = 1; xx < bestStart - 2; xx += 2) {
      sum += lumaAt(data, (yy * width + xx) * 4);
      n += 1;
      const dy = Math.abs(lumaAt(data, (yy * width + xx) * 4) - lumaAt(data, ((yy - 2) * width + xx) * 4));
      if (dy > 25) hits += 1;
      count += 1;
    }
    if (count && hits / count > 0.2) separators += 1;
  }
  const railMean = n ? sum / n : 255;
  if (!(railMean < 120 || separators >= 4)) return null;
  return {
    x: bestStart,
    y: y0,
    width: Math.max(8, best),
    height: Math.max(8, y1 - y0),
    hits: 1,
    leftRatio: lr,
    rightRatio: rr
  };
}

function graySignature(bitmap, region, opts) {
  const { width, data } = bitmap;
  const GW = opts.sigGridW;
  const GH = opts.sigGridH;
  const out = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y += 1) {
    for (let x = 0; x < GW; x += 1) {
      const sx = region.x + Math.min(region.width - 1, Math.floor((x * region.width) / GW));
      const sy = region.y + Math.min(region.height - 1, Math.floor((y * region.height) / GH));
      out[y * GW + x] = lumaAt(data, (sy * width + sx) * 4);
    }
  }
  // 3x3 均值，压掉压缩噪声与单像素光标
  const tmp = new Float32Array(out.length);
  for (let y = 0; y < GH; y += 1) {
    for (let x = 0; x < GW; x += 1) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < GH && xx >= 0 && xx < GW) {
            s += out[yy * GW + xx];
            n += 1;
          }
        }
      }
      tmp[y * GW + x] = s / n;
    }
  }
  return tmp;
}

function edgeSignature(gray, opts) {
  const GW = opts.sigGridW;
  const GH = opts.sigGridH;
  const mag = new Float32Array(GW * GH);
  for (let y = 1; y < GH - 1; y += 1) {
    for (let x = 1; x < GW - 1; x += 1) {
      const gx = gray[y * GW + x + 1] - gray[y * GW + x - 1];
      const gy = gray[(y + 1) * GW + x] - gray[(y - 1) * GW + x];
      mag[y * GW + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  let sum = 0;
  let sq = 0;
  for (const v of mag) {
    sum += v;
    sq += v * v;
  }
  const mean = sum / mag.length;
  const std = Math.sqrt(Math.max(0, sq / mag.length - mean * mean));
  const th = Math.max(10, mean + std * 1.35);
  const mask = new Uint8Array(GW * GH);
  let count = 0;
  for (let i = 0; i < mag.length; i += 1) {
    if (mag[i] > th) {
      mask[i] = 1;
      count += 1;
    }
  }
  return { mask, count };
}

function contentCoverage(gray, opts) {
  const GW = opts.sigGridW;
  const GH = opts.sigGridH;
  const sorted = Array.from(gray).sort((a, b) => a - b);
  const bg = sorted[Math.floor(sorted.length * 0.5)];
  let count = 0;
  let minX = GW;
  let maxX = -1;
  let minY = GH;
  let maxY = -1;
  for (let y = 0; y < GH; y += 1) {
    for (let x = 0; x < GW; x += 1) {
      if (Math.abs(gray[y * GW + x] - bg) > 22) {
        count += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (count === 0) return { coverage: 0, bboxW: 0, bboxH: 0 };
  return {
    coverage: count / (GW * GH),
    bboxW: (maxX - minX + 1) / GW,
    bboxH: (maxY - minY + 1) / GH
  };
}

function selectionRatio(bitmap, region) {
  const { width, data } = bitmap;
  let blue = 0;
  let total = 0;
  for (let y = region.y; y < region.y + region.height; y += 3) {
    for (let x = region.x; x < region.x + region.width; x += 3) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      total += 1;
      if (b > 120 && b > r + 25 && b > g + 20) blue += 1;
    }
  }
  return blue / Math.max(1, total);
}

function inkScoreOf(bitmap, region, lumaThreshold) {
  const { width, data } = bitmap;
  let dark = 0;
  let n = 0;
  for (let y = region.y; y < region.y + region.height; y += 2) {
    for (let x = region.x; x < region.x + region.width; x += 2) {
      if (lumaAt(data, (y * width + x) * 4) < lumaThreshold) dark += 1;
      n += 1;
    }
  }
  return n ? dark / n : 0;
}

function maeOf(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

function cellChangeOf(a, b, opts) {
  const GW = opts.sigGridW;
  const GH = opts.sigGridH;
  const CW = opts.sigCellX;
  const CH = opts.sigCellY;
  const cw = GW / CW;
  const ch = GH / CH;
  let changed = 0;
  for (let cy = 0; cy < CH; cy += 1) {
    for (let cx = 0; cx < CW; cx += 1) {
      let s = 0;
      let n = 0;
      for (let y = Math.floor(cy * ch); y < Math.floor((cy + 1) * ch); y += 1) {
        for (let x = Math.floor(cx * cw); x < Math.floor((cx + 1) * cw); x += 1) {
          s += Math.abs(a[y * GW + x] - b[y * GW + x]);
          n += 1;
        }
      }
      if (s / n > 9) changed += 1;
    }
  }
  return changed / (CW * CH);
}

function edgeRecallOf(a, aCount, bMask) {
  if (!aCount) return 0;
  let hit = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] && bMask[i]) hit += 1;
  return hit / aCount;
}

function edgeIoU(a, b) {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x && y) inter += 1;
    if (x || y) union += 1;
  }
  return union ? inter / union : 0;
}

/** 两帧课件页的内容相似度；导出给回放/回归脚本使用。 */
export function compareSignals(a, b) {
  const GW = 96;
  const GH = 54;
  const mae = maeOf(a.gray, b.gray);
  const cells = cellChangeOf(a.gray, b.gray, { sigGridW: GW, sigGridH: GH, sigCellX: 8, sigCellY: 4 });
  const r1 = edgeRecallOf(a.edge, a.edgeCount, b.edge);
  const r2 = edgeRecallOf(b.edge, b.edgeCount, a.edge);
  const titleRows = 10 * GW;
  return {
    mae,
    cells,
    recall: Math.max(r1, r2),
    iou: edgeIoU(a.edge, b.edge),
    titleMae: maeOf(a.gray.subarray(0, titleRows), b.gray.subarray(0, titleRows))
  };
}

export function samePageSignals(a, b) {
  if (!a || !b || !a.slide || !b.slide) return false;
  const c = compareSignals(a, b);
  if (c.mae <= 3.5) return true;
  if (c.mae <= 3.2 && c.recall >= 0.8) return true;
  if (c.cells <= 0.25 && c.recall >= 0.6 && c.iou >= 0.2) return true;
  if (c.mae <= 6.0 && c.recall >= 0.6 && c.cells <= 0.4) return true;
  if (c.titleMae <= 1.0 && c.recall >= 0.7 && c.iou >= 0.5 && c.cells <= 0.35) return true;
  if (c.iou >= 0.75 && c.mae <= 6.0) return true;
  return false;
}

/**
 * 单帧信号。titleText 由驱动侧 OCR 提供（非课件帧可省略）。
 */
export function analyzePage(bitmap, titleText = '', options = {}) {
  const opts = { ...PAGE_SIGNAL_DEFAULTS, ...options };
  if (!bitmap || !bitmap.width || !bitmap.height || !bitmap.data) {
    return { ok: false, reason: 'empty', slide: false, titleText: titleText || '' };
  }
  const box = letterboxOf(bitmap);
  const contentHeight = box.contentHeight;
  const railScore = railScoreOf(bitmap, box.top, bitmap.height - box.bottom);
  const colors = colorStats(bitmap);
  let slide = false;
  let kind = 'board';
  const region = { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
  const canvas = colors.green <= 0.45 ? editorCanvasOf(bitmap, box, opts) : null;
  if (canvas && colors.white > 0.2 && colors.colorful < 0.12) {
    slide = true;
    kind = 'editor';
  } else if (colors.green > 0.45) {
    slide = false;
    kind = 'blackboard';
  } else if (colors.colorful > 0.06 && colors.white < 0.75) {
    slide = false;
    kind = 'camera';
  } else if (colors.white > 0.5) {
    slide = true;
    kind = 'full-white';
  } else if (colors.dark > 0.45) {
    slide = colors.skin < 0.06 && colors.colorful < 0.12;
    kind = slide ? 'full-dark' : 'camera';
  }

  // 内容签名区域：避开底部播放器控件、顶部“N 人正在看”和四周黑边。
  // 保存图片仍用整帧，避免编辑器画布裁剪把 PPT 页裁掉。
  const sigBox = {
    x: Math.round(bitmap.width * 0.02),
    y: Math.round(bitmap.height * 0.03),
    width: Math.max(8, Math.round(bitmap.width * 0.96)),
    height: Math.max(8, Math.round(bitmap.height * 0.87))
  };
  const gray = graySignature(bitmap, sigBox, opts);
  const edge = edgeSignature(gray, opts);
  const content = contentCoverage(gray, opts);
  if (slide && (content.coverage < opts.blankCoverage || content.bboxW < 0.35 || content.bboxH < 0.22)) {
    slide = false;
    kind = 'blank';
  }

  const workCrop = cropBitmap(bitmap, slide ? sigBox : {
    x: Math.round(bitmap.width * 0.015),
    y: box.top + 2,
    width: Math.max(8, Math.round(bitmap.width * 0.97)),
    height: Math.max(8, bitmap.height - box.top - box.bottom - 4)
  });
  const thumbStrip = cropBitmap(bitmap, {
    x: Math.round(bitmap.width * 0.008),
    y: box.top + 2,
    width: Math.round(bitmap.width * 0.087),
    height: Math.max(8, bitmap.height - box.top - box.bottom - 4)
  });
  const thumbHash = dhash(thumbStrip, 17, 16);
  const layoutHash = dhash(workCrop, 17, 16);
  const headerHash = dhash(
    cropBitmap(workCrop, {
      x: 0,
      y: 0,
      width: workCrop.width,
      height: Math.max(8, Math.round(workCrop.height * 0.42))
    }),
    17,
    16
  );
  const inkScore = inkScoreOf(bitmap, slide ? sigBox : { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, opts.inkLuma);

  const canvasBox = slide
    ? canvas
      ? {
          x: canvas.x,
          y: canvas.y,
          width: canvas.width,
          height: canvas.height,
          hits: canvas.hits || 1,
          leftRatio: canvas.leftRatio,
          rightRatio: canvas.rightRatio
        }
      : {
          x: sigBox.x,
          y: sigBox.y,
          width: sigBox.width,
          height: sigBox.height,
          hits: opts.canvasRows,
          leftRatio: sigBox.x / bitmap.width,
          rightRatio: (sigBox.x + sigBox.width) / bitmap.width
        }
    : null;

  return {
    ok: true,
    slide,
    kind,
    region,
    railScore: Math.round(railScore * 1000) / 1000,
    canvas: canvasBox,
    letterbox: { top: box.top, bottom: box.bottom },
    contentHeight,
    thumbHash,
    layoutHash,
    headerHash,
    inkScore: Math.round(inkScore * 10000) / 10000,
    gray,
    edge: edge.mask,
    edgeCount: edge.count,
    coverage: Math.round(content.coverage * 10000) / 10000,
    bbox: { width: Math.round(content.bboxW * 1000) / 1000, height: Math.round(content.bboxH * 1000) / 1000 },
    colors: {
      white: Math.round(colors.white * 1000) / 1000,
      green: Math.round(colors.green * 1000) / 1000,
      dark: Math.round(colors.dark * 1000) / 1000,
      skin: Math.round(colors.skin * 1000) / 1000,
      colorful: Math.round(colors.colorful * 1000) / 1000
    },
    selection: Math.round(selectionRatio(bitmap, region) * 1000) / 1000,
    titleText: String(titleText || '').slice(0, 400)
  };
}

function normalizeText(text) {
  return String(text || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
    .toLowerCase();
}

function bigrams(text) {
  const s = normalizeText(text);
  const set = new Set();
  for (let i = 0; i + 1 < s.length; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

/** 标题/正文文本相似度（bigram Jaccard） */
export function textSimilarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * 判断两段标题文本是否指同一页：
 * - Jaccard 相似；或
 * - 短文本的大部分 bigram 被长文本包含（处理“题目4解码方法II” vs
 *   “解码方法II一条包含字母…”这类首行截取差异）。
 */
export function samePageText(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  const jac = inter / (A.size + B.size - inter);
  if (jac >= 0.42) return true;
  const minSize = Math.min(A.size, B.size);
  return minSize >= 6 && inter / minSize >= 0.6;
}

/** 提取“例4-11 / 4一12”这类题号，用于区分同标题的不同页 */
function exampleKey(text) {
  const raw = String(text || '').replace(/\s+/g, '');
  const m = raw.match(/[例題题][^\d]{0,2}(\d{1,2})\s*[-—–一]\s*(\d{1,2})/);
  return m ? `${Number(m[1])}-${Number(m[2])}` : '';
}

/** 文本 a 的 bigram 有多少被 b 包含（0–1） */
function textContainment(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / A.size;
}

/**
 * 由稳定标题/题干判断是否同页。
 * 返回 'same' | 'conflict' | 'unknown'：
 * - same：标题+题干高度一致，或当前文本只是旧页文本的子集（OCR 丢了细节）；
 * - conflict：文本明确不同（例如 Transformer → Transformer Details、例4-11 → 例4-12）；
 * - unknown：文本太短，交给图像判断。
 */
export function pageTextRelation(current, pageText) {
  const na = normalizeText(current);
  const nb = normalizeText(pageText);
  if (!na || !nb) return 'unknown';
  if (na === nb) return 'same';
  // 题号是最可靠的主题标识：同题号必同页，不同题号必不同页。
  const ka = exampleKey(current);
  const kb = exampleKey(pageText);
  if (ka && kb) return ka === kb ? 'same' : 'conflict';
  const A = bigrams(na);
  const B = bigrams(nb);
  if (!A.size || !B.size) return 'unknown';
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  // OCR 只读到标题、旧页文本更完整：当前文本是旧页子集
  if (na.length >= 6 && inter >= 4 && inter / A.size >= 0.8) return 'same';
  // 旧页只读到了标题、当前帧多读到同一标题的后续字符（如 Transformer → Transformer + Encoder）
  if (nb.length >= 6 && na.startsWith(nb) && na.length <= nb.length + 12) return 'same';
  // 旧页只读到了标题、当前帧读到了完整题干：标题被完整包含，且新增内容足够多。
  // 这类帧应当并回旧页并把旧页文本补全，而不是多出一页。
  if (nb.length < 16 && na.length >= nb.length + 18) {
    let hit = 0;
    for (const x of B) if (A.has(x)) hit += 1;
    if (B.size && hit / B.size >= 0.9) return 'same';
  }
  if (na.length >= 12 && nb.length >= 12) {
    const jac = inter / (A.size + B.size - inter);
    if (jac >= 0.75) return 'same';
    if (jac <= 0.7) return 'conflict';
  }
  return 'unknown';
}

/**
 * 换页跟踪器。每个课程一个实例。
 * push 返回：
 *   slide: new | same | update | pending | ignored
 *   board: board-new | board-update | board-same | board-blank
 */
export function createPageTracker(options = {}) {
  const opts = { ...PAGE_SIGNAL_DEFAULTS, ...options };
  const state = {
    /**
     * 页键命名空间：同一次采集会话一个值（桌面端用 s<sessionId>），
     * 保证新一集从 p1 重新开始，不会和上一集的 p1 命中同一条记录。
     */
    namespace: String(options.namespace || ''),
    pages: [],
    current: null,
    pending: null,
    board: null,
    boardSeq: 0,
    blankRun: 0,
    lastMode: null,
    lastConflict: false,
    seq: 0
  };

  function keyPrefix() {
    return state.namespace ? `${state.namespace}:` : '';
  }

  function qualityOf(sig) {
    return sig.inkScore - (sig.selection || 0) * 0.6;
  }

  function findBySignature(sig, text) {
    state.lastConflict = false;
    const nt = normalizeText(text);
    // 0) 只读到标题（<12 字）时无法判定主题，直接沿用当前页；
    //    否则同一标题的旧页会把后续帧吸走，导致 4-11/4-12 来回横跳。
    if (nt.length >= 1 && nt.length < 12 && state.current && state.current.example) {
      return state.current;
    }
    // 1) 稳定标题/题干优先：同标题即同页，允许书写、擦除、遮挡等大幅画面变化。
    if (text && normalizeText(text).length >= 6) {
      const same = [];
      let conflict = false;
      for (const page of state.pages) {
        if (!page.text) continue;
        const rel = pageTextRelation(text, page.rawText || page.text);
        if (rel === 'same') {
          same.push(page);
        } else if (rel === 'conflict') {
          // 文字明确不同时，只有画面几乎逐像素一致才允许并页（处理 OCR 误识别）。
          const c = compareSignals(page.best, sig);
          if (c.mae <= 3 && c.cells <= 0.12) same.push(page);
          else conflict = true;
        }
      }
      // 只读到标题且当前页也在候选里：保持连续性，避免被同标题旧页用画面距离吸走。
      if (same.length && state.current && !exampleKey(text) && same.includes(state.current)) {
        return state.current;
      }
      // 同标题可能命中多页（例：4-11 和 4-12 标题相同，OCR 只读到标题）。
      // 用画面距离挑选最接近的一页，避免来回并错。
      if (same.length) {
        let pick = same[0];
        let best = compareSignals(pick.best, sig).mae;
        for (const page of same.slice(1)) {
          const d = compareSignals(page.best, sig).mae;
          if (d < best) {
            best = d;
            pick = page;
          }
        }
        return pick;
      }
      // 文本明确冲突且画面不是几乎一致：相信文本，判定为新页，不再用图像相似度兜底，
      // 否则 “Transformer” 这类同模板新页会被并进旧页。
      if (conflict) {
        // OCR 只读到题干碎片（短文本且没有题号）时，优先并回当前页，避免一页拆成多页。
        if (state.current && nt.length < 24 && !exampleKey(text) && state.current.example) {
          return state.current;
        }
        state.lastConflict = true;
        return null;
      }
    }
    // 2) 无稳定文本时退回图像签名；只与规范帧/最佳帧比较，避免逐帧漂移把新页并进旧页。
    let best = null;
    for (const page of state.pages) {
      let matched = false;
      let score = Infinity;
      if (samePageSignals(page.ref, sig)) {
        matched = true;
        score = compareSignals(page.ref, sig).mae + 0.2;
      }
      if (!matched && samePageSignals(page.best, sig)) {
        matched = true;
        score = compareSignals(page.best, sig).mae + 0.5;
      }
      if (matched && (!best || score < best.score)) best = { page, score };
    }
    return best ? best.page : null;
  }

  function createPage(sig, timeMs) {
    const page = {
      key: `${keyPrefix()}p${state.pages.length + 1}`,
      text: normalizeText(sig.titleText),
      rawText: sig.titleText,
      example: exampleKey(sig.titleText),
      ref: sig,
      best: sig,
      recent: sig,
      thumbHash: sig.thumbHash,
      layoutHash: sig.layoutHash,
      headerHash: sig.headerHash,
      bestInk: qualityOf(sig),
      firstMs: timeMs,
      lastMs: timeMs,
      count: 1
    };
    state.pages.push(page);
    state.current = page;
    state.pending = null;
    return page;
  }

  function updatePage(page, sig, timeMs) {
    page.lastMs = Math.max(page.lastMs, timeMs);
    page.count += 1;
    page.recent = sig;
    // 页文本优先保留首次确认的标题；若初始只读到标题、后续帧读到完整题干，
    // 则补全一次，避免同一页因 OCR 信息量变化被拆开。
    if (sig.titleText) {
      const next = normalizeText(sig.titleText);
      if (!page.text) {
        page.text = next;
        page.rawText = sig.titleText;
      } else if (next.length > page.text.length && textContainment(page.text, next) >= 0.8) {
        page.text = next;
        page.rawText = sig.titleText;
      }
      page.example = exampleKey(page.rawText);
    }
    page.thumbHash = sig.thumbHash;
    page.headerHash = sig.headerHash;
    page.layoutHash = sig.layoutHash;
  }

  function push({ bitmap, signals, timeMs = 0, now = Date.now(), titleText = '' } = {}) {
    const sig = signals || analyzePage(bitmap, titleText, opts);
    if (!sig || !sig.ok) return { mode: 'unknown', action: 'ignored', reason: sig?.reason || 'empty' };
    state.seq += 1;
    const text = sig.titleText || titleText || '';

    if (!sig.slide) {
      // 空白/近黑/教师镜头/黑板：不进入 PPT。近黑帧不再当板书。
      const blank =
        sig.kind === 'blank' ||
        sig.kind === 'camera' ||
        sig.inkScore < opts.boardBlankInk ||
        sig.inkScore > opts.blackInk;
      state.blankRun = blank ? state.blankRun + 1 : 0;
      state.lastMode = 'board';
      if (blank) {
        state.board = null;
        return { mode: 'board', action: 'board-blank', segmentNo: null, inkScore: sig.inkScore, signals: sig };
      }
      const freshStart =
        !state.board ||
        (state.blankRun >= opts.boardBlankFrames && sig.inkScore >= opts.boardBlankInk);
      if (freshStart) {
        state.boardSeq += 1;
        state.board = {
          segmentNo: state.boardSeq,
          bestInk: sig.inkScore,
          firstMs: timeMs,
          lastMs: timeMs,
          layoutHash: sig.layoutHash
        };
        return {
          mode: 'board',
          action: 'board-new',
          segmentNo: state.board.segmentNo,
          inkScore: sig.inkScore,
          signals: sig
        };
      }
      const seg = state.board;
      seg.lastMs = Math.max(seg.lastMs, timeMs);
      if (sig.inkScore > seg.bestInk + opts.inkImprove) {
        seg.bestInk = sig.inkScore;
        seg.layoutHash = sig.layoutHash;
        return {
          mode: 'board',
          action: 'board-update',
          segmentNo: seg.segmentNo,
          inkScore: sig.inkScore,
          signals: sig
        };
      }
      return {
        mode: 'board',
        action: 'board-same',
        segmentNo: seg.segmentNo,
        inkScore: sig.inkScore,
        signals: sig
      };
    }

    // 课件画布
    state.blankRun = 0;
    state.lastMode = 'slide';
    // 上一帧已出现“文本明确冲突的新页”时，优先让后续帧确认它，
    // 而不是被残缺 OCR 文本拉回旧页（如 4-12 开头的标题行）。
    const pend = state.pending;
    if (pend && pend.strong && samePageSignals(pend.sig, sig)) {
      pend.hits += 1;
      pend.sig = sig;
      if (pend.hits >= opts.hashConfirmFrames) {
        const page = createPage(sig, pend.timeMs);
        state.pending = null;
        return {
          mode: 'slide',
          action: 'new',
          pageKey: page.key,
          titleText: page.rawText,
          inkScore: page.bestInk,
          signals: sig
        };
      }
      return { mode: 'slide', action: 'pending', inkScore: sig.inkScore, signals: sig };
    }
    const matched = findBySignature(sig, text);
    if (matched) {
      updatePage(matched, sig, timeMs);
      state.current = matched;
      state.pending = null;
      // 大字报/警告遮挡层：彩色面积突增且墨量远高于本页已有帧，不能作为“更完整”的页面保存。
      // 但仍算同页（只跳过替换），避免遮挡一出现就多出一页。
      const colorful = sig.colors?.colorful ?? 0;
      const looksOverlay = colorful >= 0.065 && sig.inkScore >= Math.max(0.06, matched.bestInk * 1.6);
      if (!looksOverlay && qualityOf(sig) > matched.bestInk + opts.inkImprove) {
        matched.best = sig;
        matched.bestInk = qualityOf(sig);
        return {
          mode: 'slide',
          action: 'update',
          pageKey: matched.key,
          titleText: matched.rawText,
          inkScore: sig.inkScore,
          signals: sig
        };
      }
      return {
        mode: 'slide',
        action: 'same',
        pageKey: matched.key,
        titleText: matched.rawText,
        inkScore: sig.inkScore,
        signals: sig
      };
    }

    // 新页：连续 2 帧稳定一致才确认，避免播放器控件/选中高亮/鼠标制造瞬时页
    const pending = state.pending;
    const sameAsPending = pending && samePageSignals(pending.sig, sig);
    const strong = Boolean(state.lastConflict);
    if (sameAsPending) {
      pending.hits += 1;
      pending.sig = sig;
      pending.strong = pending.strong || strong;
    } else {
      state.pending = { sig, hits: 1, timeMs, strong };
    }
    if (state.pending.hits >= opts.hashConfirmFrames) {
      const page = createPage(sig, state.pending.timeMs);
      return {
        mode: 'slide',
        action: 'new',
        pageKey: page.key,
        titleText: page.rawText,
        inkScore: page.bestInk,
        signals: sig
      };
    }
    return { mode: 'slide', action: 'pending', inkScore: sig.inkScore, signals: sig };
  }

  /** 只清空页面状态，保留当前命名空间（停会时用） */
  function reset() {
    state.pages = [];
    state.current = null;
    state.pending = null;
    state.board = null;
    state.boardSeq = 0;
    state.blankRun = 0;
    state.lastMode = null;
    state.seq = 0;
  }

  /**
   * 切到新的采集会话命名空间：页面计数同时归零，新一集首页重新从 p1 开始。
   * 传空串回到旧的全局 p1 口径（仅自测/兼容用）。
   */
  function setNamespace(namespace) {
    state.namespace = String(namespace || '');
    reset();
  }

  function debug() {
    return {
      pages: state.pages.map((p) => ({
        key: p.key,
        title: p.rawText,
        bestInk: p.bestInk,
        firstMs: p.firstMs,
        lastMs: p.lastMs,
        count: p.count
      })),
      current: state.current?.key || null,
      boardSegments: state.boardSeq,
      pending: Boolean(state.pending)
    };
  }

  return { push, reset, setNamespace, debug, options: opts, state };
}
