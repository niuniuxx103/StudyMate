/**
 * 裁剪完整性校验（质量门的一部分）。
 *
 * 只解决"图截坏了"这一类问题，与清晰度/纯色判定分开：
 * - shear：整帧斜切。斜切在像素上的定义就是"每一行的内容相对上一行沿 x 平移了固定量"，
 *   所以对每一对相邻行做水平互相关，取峰值位移 s(y)；s 的中位数持续偏离 0 即为斜切。
 * - tear：横向撕裂。相邻行的位移整体正常，只在某一行出现孤立尖峰（偏离中位数 > 3px）。
 * - band：裁剪框包进了播放器/网页 UI。表现为贴边出现高亮恒定色带（近白或品牌蓝）。
 *   色带宽度按短边比例换算；亮底页面（白底课件）的贴边亮带是留白，不算 UI，
 *   否则整页课件会被整片丢弃。
 *
 * 判据全部基于"同一帧内相邻行应当对齐"，与课件版式无关；
 * 纯色背景行没有梯度，会被跳过，不会因为大片留白而误判。
 */

function toGrayStep(bitmap, step) {
  const { width, height, data } = bitmap;
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = ((y * step) * width + x * step) * 4;
      gray[y * w + x] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
  }
  return { gray, width: w, height: h };
}

/** 每行的水平梯度剖面（强竖直边缘），用于相邻行互相关 */
function gradientRows(gray, width, height) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const profile = new Float32Array(width);
    let energy = 0;
    for (let x = 1; x < width - 1; x += 1) {
      const v = Math.abs(gray[y * width + x + 1] - gray[y * width + x - 1]);
      profile[x] = v;
      energy += v;
    }
    rows.push({ profile, energy: energy / width });
  }
  return rows;
}

/** 两行梯度剖面的最佳水平位移（±maxShift）与归一化相关值 */
function bestShift(a, b, width, maxShift) {
  let best = 0;
  let bestScore = -1;
  let normA = 0;
  for (let x = maxShift; x < width - maxShift; x += 1) normA += a[x] * a[x];
  if (normA <= 0) return { shift: 0, score: 0, ok: false };
  for (let s = -maxShift; s <= maxShift; s += 1) {
    let dot = 0;
    let normB = 0;
    for (let x = maxShift; x < width - maxShift; x += 1) {
      const va = a[x];
      const vb = b[x + s];
      dot += va * vb;
      normB += vb * vb;
    }
    if (normB <= 0) continue;
    const score = dot / Math.sqrt(normA * normB);
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return { shift: best, score: bestScore, ok: bestScore >= 0.6 };
}

function median(values) {
  if (!values.length) return 0;
  const arr = [...values].sort((a, b) => a - b);
  const mid = arr.length >> 1;
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/** 整帧亮像素占比：白底课件（PPT 导出的讲义）整页底色就是近白，贴边亮带属于页面留白 */
function lightShare(bitmap) {
  const { width, height, data } = bitmap;
  const step = Math.max(1, Math.round(Math.min(width, height) / 120));
  let light = 0;
  let n = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const p = (y * width + x) * 4;
      const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      if (v > 200) light += 1;
      n += 1;
    }
  }
  return n ? light / n : 0;
}

/**
 * 贴边高亮色带：近白 UI / 品牌蓝，暗色背景不算。
 *
 * 色带宽度按短边比例（0.6%，下限 4px），不会因为 2560×1600 之类的高分辨率
 * 而变成固定像素。近白判定额外要求整帧不是亮底页面：白底课件页的贴边像素
 * 本来就是近白（均值 252 左右），只看"贴边够白"会把整页课件判成含窗口 UI。
 * 已知取舍：白底页面里再叠一条白底窗口栏时无法区分，按"宁可放行"处理。
 */
function brightBand(bitmap, opts) {
  const { width, height, data } = bitmap;
  const band = Math.max(4, Math.round(Math.min(width, height) * 0.006));
  const light = lightShare(bitmap);
  const lightPage = light >= opts.lightPageRatio;
  const edges = [];
  const scan = (name, at) => {
    let sum = 0;
    let sum2 = 0;
    let n = 0;
    let colorful = 0;
    for (let i = 0; i < band; i += 1) {
      for (let j = 0; j < (name === 'top' || name === 'bottom' ? width : height); j += 2) {
        const x = name === 'left' || name === 'right' ? (name === 'left' ? i : width - 1 - i) : j;
        const y = name === 'top' || name === 'bottom' ? (name === 'top' ? i : height - 1 - i) : j;
        const p = (y * width + x) * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const v = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += v;
        sum2 += v * v;
        n += 1;
        if (b > 150 && b - r > 60) colorful += 1;
      }
    }
    if (!n) return;
    const mean = sum / n;
    const sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
    const blue = colorful / n;
    const nearWhiteChrome = mean > 170 && !lightPage;
    if (sd < 14 && (nearWhiteChrome || blue > 0.2)) {
      edges.push({ name, mean: Math.round(mean), sd: Math.round(sd), blue: Math.round(blue * 100) / 100 });
    }
  };
  scan('top');
  scan('bottom');
  scan('left');
  scan('right');
  return { band, edges, light };
}

/**
 * @param {{width:number,height:number,data:Buffer|Uint8Array}} bitmap RGBA
 * @returns {{ok:boolean,reason:string,metrics:object,codes:string[]}}
 */
export function cropIntegrity(bitmap, options = {}) {
  const opts = {
    maxShift: 6,
    // 实测：整帧斜切的相邻行位移中位数 3~5px，正常课件为 0
    maxShearMedian: 1.5, // px/row
    maxTear: 6, // px，相对中位数的孤立跳变
    minSamples: 3,
    // 亮像素（灰度 > 200）占比达到此值即视为亮底页面：白底课件的贴边亮带是留白
    lightPageRatio: 0.25,
    ...options
  };
  const step = 2;
  const { gray, width, height } = toGrayStep(bitmap, step);
  if (width < 40 || height < 40) return { ok: true, reason: 'ok', metrics: {}, codes: [] };

  const rows = gradientRows(gray, width, height);
  const shifts = [];
  for (let y = 1; y < height; y += 2) {
    const a = rows[y - 1];
    const b = rows[y];
    if (!a || !b) continue;
    if (a.energy < 1.5 || b.energy < 1.5) continue; // 空旷行不参与
    const r = bestShift(a.profile, b.profile, width, opts.maxShift);
    if (r.ok) shifts.push(r.shift);
  }

  const samples = shifts.length;
  const shearMedian = median(shifts);
  let tearMax = 0;
  if (samples >= opts.minSamples) {
    for (const s of shifts) tearMax = Math.max(tearMax, Math.abs(s - shearMedian));
  }

  // 窗口模式由 layout 负责剥掉标题栏，视频区上沿可能就是亮色内容，
  // 不能再按"贴边高亮带 = 播放器 UI"去否定整帧。
  const bands = opts.skipBrightBand ? { edges: [] } : brightBand(bitmap, opts);
  const codes = [];
  if (bands.edges.length) codes.push('crop-chrome');
  if (samples >= opts.minSamples && Math.abs(shearMedian) > opts.maxShearMedian) codes.push('crop-shear');
  if (samples >= opts.minSamples && tearMax > opts.maxTear) codes.push('crop-tear');

  const metrics = {
    samples,
    shearMedian,
    tearMax,
    edgeBands: bands.edges.map((e) => `${e.name}:${e.mean}`),
    edgeBandWidth: bands.band ?? 0,
    lightRatio: Math.round((bands.light ?? 0) * 100) / 100
  };
  return { ok: codes.length === 0, reason: codes[0] || 'ok', metrics, codes };
}
