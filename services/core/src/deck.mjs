/**
 * P3 课件组卷：把已去重的课件截图按首次出现时间排序，合成图片版 PPTX 并落盘。
 * - 不做 OCR 版式还原，一页就是一整张图（设计文档 D10/6.5）
 * - 目录遵循《技术设计文档》12.1：<根>/courses/<日期_课程名_指纹前12位>/{raw,derived,artifacts}
 * - 幂等：同一课程的产物记录已是最新（无新增课件页）时直接复用，不重复组卷
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import PptxGenJS from 'pptxgenjs';
import sharp from 'sharp';
import { BRAND } from './brand.mjs';
import { DEDUPE_DEFAULTS } from '@cc/shared';

const DECK_KIND = 'slides_pptx';
const BLUR_THRESHOLD = 100;
/** 与采集 / slide.report 共用同一套判重阈值，避免组卷与采集各判一套 */
const DUP_THRESHOLD = DEDUPE_DEFAULTS.sameThreshold;
/** 内容包围盒判据：与背景差 > 18 视为内容像素 */
const CONTENT_THRESHOLD = 18;
/** 包围盒右/下边界同时不到该比例，说明只截到了画面左上角一块，判为废页 */
const PARTIAL_EDGE = 0.7;
/** 页面尺寸：按实际截帧的宽高比定版面，避免 16:9 截图被拉伸进 16:10 页面 */
const PAGE_WIDTH = 13.333;
/** 兜底：读不到图片宽高时按 16:10（旧版裁剪的默认画布） */
const PAGE_HEIGHT = (PAGE_WIDTH * 800) / 1280;

function pageSizeOf(slides) {
  const first = slides[0] || {};
  const w = Number(first.width) || 1280;
  const h = Number(first.height) || 800;
  const aspect = w / h;
  // 异常宽高比（竖屏/超宽）时退回默认版面，避免 pptx 页面过扁
  if (!(aspect > 1.1 && aspect < 2.2)) return { width: PAGE_WIDTH, height: PAGE_HEIGHT, aspect: PAGE_WIDTH / PAGE_HEIGHT };
  return { width: PAGE_WIDTH, height: Number((PAGE_WIDTH / aspect).toFixed(4)), aspect };
}
// 2026-11-21 20:25（UTC 12:25）前的截帧来自旧的裁剪实现：整帧斜切/拖影，实测不可用（见 work/deck-preview*.png）
const LEGACY_CROP_CUTOFF = 1795263900;
// 筛选规则版本：规则变化时旧产物必须重建，避免复用按老规则生成的 PPT
// v6：0.4.9 起按“换页”判重，只收课件页，板书/代码帧不进入 PPT
const FILTER_VERSION = 6;

const ROOT_DIR =
  process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion');

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function pad(num, len) {
  return String(num).padStart(len, '0');
}

/** 目录名 = 日期_课程名_指纹前 12 位；课程名清洗非法字符并截断 40 字 */
function dirNameOf(course) {
  const title = String(course.title || '未命名课程')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 40);
  const ts = Number(course.createdAt || 0);
  const ms = ts > 1e12 ? ts : ts * 1000; // 库里既可能是秒也可能是毫秒
  const day = new Date(ms || Date.now());
  const date = `${day.getFullYear()}-${pad(day.getMonth() + 1, 2)}-${pad(day.getDate(), 2)}`;
  return `${date}_${title}_${String(course.fingerprint || '').slice(0, 12)}`;
}

/**
 * PNG 解码交给 sharp（core 进程内置 Node 运行时，不参与 Electron 原生模块重编）。
 * 输出统一为 8bit RGBA，后续 contentBox / 组卷都按 4 通道读取。
 */
async function decodePng(buf) {
  const { data, info } = await sharp(buf)
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4 || info.width <= 0 || info.height <= 0) return null;
  return { width: info.width, height: info.height, bpp: 4, data };
}

/**
 * 清晰度：灰度拉普拉斯方差，过渡/虚焦页明显偏低。
 * 灰度下采样交给 sharp（nearest 与原实现的隔点取样等价），再在 JS 里算 4 邻域方差。
 */
async function laplacianVariance(img) {
  const { width, height, bpp, data } = img;
  const step = 2;
  const gw = Math.floor(width / step);
  const gh = Math.floor(height / step);
  if (gw < 3 || gh < 3) return null;
  const gray = await sharp(data, { raw: { width, height, channels: bpp } })
    .resize({ width: gw, height: gh, kernel: 'nearest' })
    .greyscale()
    .raw()
    .toBuffer();
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < gh - 1; y += 1) {
    for (let x = 1; x < gw - 1; x += 1) {
      const i = y * gw + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - gw] - gray[i + gw];
      sum += lap;
      sum2 += lap * lap;
      n += 1;
    }
  }
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] || 0;
}

/**
 * 内容包围盒：背景色取四边环带中位数，与背景任一通道差 > CONTENT_THRESHOLD 记为内容。
 * 返回 contentRatio（非背景像素占比）与归一化的 bbox —— 只截到画面左上角一块的帧，
 * bbox 的 x1/y1 会明显小于 1，用它做量化校验，不依赖肉眼。
 */
function contentBox(img) {
  const { width, height, bpp, data } = img;
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y) => {
    const i = (y * width + x) * bpp;
    rs.push(data[i]);
    gs.push(data[i + 1]);
    bs.push(data[i + 2]);
  };
  for (let x = 0; x < width; x += 3) {
    for (const y of [0, 1, height - 2, height - 1]) push(x, y);
  }
  for (let y = 0; y < height; y += 3) {
    for (const x of [0, 1, width - 2, width - 1]) push(x, y);
  }
  const bg = [median(rs), median(gs), median(bs)];

  let masked = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * bpp;
      const d = Math.max(
        Math.abs(data[i] - bg[0]),
        Math.abs(data[i + 1] - bg[1]),
        Math.abs(data[i + 2] - bg[2])
      );
      if (d <= CONTENT_THRESHOLD) continue;
      masked += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { contentRatio: 0, bbox: null, bg };
  return {
    contentRatio: masked / (width * height),
    bbox: { x0: x0 / width, y0: y0 / height, x1: x1 / width, y1: y1 / height },
    bg
  };
}

/** 包围盒统计：用来判断整册页面的内容是否都接近铺满 */
function frameSummary(rows) {
  const boxes = rows.filter((r) => r.bbox);
  const ratios = rows.map((r) => r.contentRatio || 0);
  const widths = boxes.map((r) => r.bbox.x1 - r.bbox.x0);
  const heights = boxes.map((r) => r.bbox.y1 - r.bbox.y0);
  const round = (v) => Math.round(v * 1000) / 1000;
  return {
    pages: rows.length,
    contentRatioMin: round(Math.min(...ratios)),
    contentRatioMedian: round(median(ratios)),
    bboxWidthMin: widths.length ? round(Math.min(...widths)) : null,
    bboxHeightMin: heights.length ? round(Math.min(...heights)) : null,
    partial: rows.filter((r) => r.bbox && r.bbox.x1 < PARTIAL_EDGE && r.bbox.y1 < PARTIAL_EDGE).length
  };
}

function phashBits(hex) {
  let bits = '';
  for (const ch of String(hex || '')) bits += parseInt(ch, 16).toString(2).padStart(4, '0');
  return bits;
}

function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function createDeck({ store, log = () => {} }) {
  const running = new Set();

  function indexPath(courseDir) {
    return path.join(courseDir, 'derived', 'slides.index.json');
  }

  async function build(courseId, options = {}) {
    if (running.has(courseId)) return { ok: false, reason: 'busy' };
    running.add(courseId);
    try {
      return await buildInner(courseId, options);
    } catch (err) {
      log('deck', '组卷失败', { courseId, error: String((err && err.message) || err) });
      return { ok: false, reason: 'error', error: String((err && err.message) || err) };
    } finally {
      running.delete(courseId);
    }
  }

  async function buildInner(courseId, options = {}) {
    const course = store.getCourseById(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const slides = store.listSlidePages ? store.listSlidePages(courseId) : store.listSlides(courseId);
    if (!slides.length) return { ok: false, reason: 'no-slides' };

    const courseDir = path.join(ROOT_DIR, 'courses', dirNameOf(course));
    const derivedDir = path.join(courseDir, 'derived');
    const slidesDir = path.join(derivedDir, 'slides');
    const framesDir = path.join(courseDir, 'raw', 'frames');
    const artifactsDir = path.join(courseDir, 'artifacts');
    let deckFile = path.join(artifactsDir, '课件合集.pptx');

    // 幂等：产物已生成且没有新增课件页时直接复用（force 时跳过）
    const artifact = store.getArtifact(courseId, DECK_KIND);
    if (
      !options.force &&
      artifact &&
      artifact.state === 'ready' &&
      fs.existsSync(artifact.path) &&
      path.resolve(artifact.path) === path.resolve(deckFile)
    ) {
      let index = null;
      try {
        index = JSON.parse(fs.readFileSync(indexPath(courseDir), 'utf8'));
      } catch {
        index = null;
      }
      const newest = Number(
        store.db
          .prepare("SELECT COALESCE(MAX(created_at), 0) AS m FROM slide WHERE course_id = ? AND page_type = 'slide'")
          .get(courseId).m
      );
      if (newest <= Number(artifact.generated_at) && index && index.filterVersion === FILTER_VERSION) {
        let pages = null;
        try {
          pages = JSON.parse(fs.readFileSync(indexPath(courseDir), 'utf8')).slides.length;
        } catch {
          /* 索引缺失不影响复用判断 */
        }
        log('deck', '复用已有产物', { courseId, pages, path: artifact.path });
        return { ok: true, reused: true, path: artifact.path, pages, artifactId: Number(artifact.id) };
      }
    }

    fs.mkdirSync(slidesDir, { recursive: true });
    fs.mkdirSync(framesDir, { recursive: true });
    fs.mkdirSync(artifactsDir, { recursive: true });
    // 重建时先清掉上一轮的筛后页，避免筛选规则变化后残留旧页混进目录
    for (const name of fs.readdirSync(slidesDir)) {
      if (name.endsWith('.png')) fs.unlinkSync(path.join(slidesDir, name));
    }

    // 页序以首次出现时间为准：重看视频时补采的页会拿到更大的 page_no，但不该排到后面
    const ordered = [...slides].sort((a, b) => a.firstMs - b.firstMs || a.pageNo - b.pageNo);

    const dropped = [];
    const kept = [];
    const seen = [];
    for (const slide of ordered) {
      if (!slide.imagePath || !fs.existsSync(slide.imagePath)) {
        dropped.push({ sourcePage: slide.pageNo, file: path.basename(slide.imagePath || ''), firstMs: slide.firstMs, reason: 'missing-file' });
        continue;
      }
      const bits = phashBits(slide.phash);
      const createdSec =
        Number(slide.createdAt) > 1e12 ? Number(slide.createdAt) / 1000 : Number(slide.createdAt || 0);
      if (createdSec && createdSec < LEGACY_CROP_CUTOFF) {
        dropped.push({
          sourcePage: slide.pageNo,
          file: path.basename(slide.imagePath),
          firstMs: slide.firstMs,
          reason: 'legacy-crop',
          detail: '旧裁剪逻辑产物（斜切/拖影）'
        });
        continue;
      }
      const dupOf = seen.find((s) => hamming(s.bits, bits) <= DUP_THRESHOLD);
      if (dupOf) {
        dropped.push({
          sourcePage: slide.pageNo,
          file: path.basename(slide.imagePath),
          firstMs: slide.firstMs,
          reason: 'duplicate',
          detail: `与第 ${dupOf.pageNo} 页相似（汉明距离 ${hamming(dupOf.bits, bits)}）`
        });
        continue;
      }
      let blur = null;
      let frame = null;
      try {
        const img = await decodePng(fs.readFileSync(slide.imagePath));
        if (img) {
          blur = await laplacianVariance(img);
          frame = contentBox(img);
        }
      } catch {
        blur = null;
        frame = null;
      }
      if (blur != null && blur < BLUR_THRESHOLD) {
        dropped.push({
          sourcePage: slide.pageNo,
          file: path.basename(slide.imagePath),
          firstMs: slide.firstMs,
          reason: 'blurry',
          detail: `拉普拉斯方差 ${blur.toFixed(1)} < ${BLUR_THRESHOLD}`
        });
        continue;
      }
      // 内容只占画面左上角一块（截帧被截断/画布大于实际内容）时，包围盒右、下边界会同时明显偏小
      if (frame && frame.bbox && frame.bbox.x1 < PARTIAL_EDGE && frame.bbox.y1 < PARTIAL_EDGE) {
        dropped.push({
          sourcePage: slide.pageNo,
          file: path.basename(slide.imagePath),
          firstMs: slide.firstMs,
          reason: 'partial-frame',
          detail: `内容包围盒 x≤${(frame.bbox.x1 * 100).toFixed(0)}% y≤${(frame.bbox.y1 * 100).toFixed(0)}%`
        });
        continue;
      }
      seen.push({ bits, pageNo: slide.pageNo });
      kept.push({ slide, blur, frame });
    }

    if (!kept.length) return { ok: false, reason: 'empty-after-filter' };

    // 原始帧与产物分开：全部截图进 raw/frames，筛选后的有序页进 derived/slides
    const indexSlides = [];
    kept.forEach((item, i) => {
      const src = item.slide;
      const pageNo = i + 1;
      const name = `${pad(pageNo, 3)}_${pad(Math.round(src.firstMs / 1000), 6)}.png`;
      const rawName = path.basename(src.imagePath);
      const rawTarget = path.join(framesDir, rawName);
      if (!fs.existsSync(rawTarget)) fs.copyFileSync(src.imagePath, rawTarget);
      fs.copyFileSync(src.imagePath, path.join(slidesDir, name));
      indexSlides.push({
        pageNo,
        sourcePage: src.pageNo,
        file: name,
        firstMs: src.firstMs,
        lastMs: src.lastMs,
        phash: src.phash,
        width: src.width,
        height: src.height,
        blurVariance: item.blur == null ? null : Math.round(item.blur),
        contentRatio: item.frame ? Math.round(item.frame.contentRatio * 1000) / 1000 : null,
        bbox: item.frame ? item.frame.bbox : null
      });
    });

    const pptx = new PptxGenJS();
    // 页面尺寸必须与截图宽高比一致：直接铺满 16:10 页面会把 16:9 截图纵向拉伸。
    const page = pageSizeOf(indexSlides);
    pptx.defineLayout({ name: 'CC_FIT', width: page.width, height: page.height });
    pptx.layout = 'CC_FIT';
    pptx.author = BRAND;
    pptx.title = String(course.title || '').replace(/_哔哩哔哩_bilibili$/i, '');
    for (const item of indexSlides) {
      const slide = pptx.addSlide();
      // 每页按自身宽高比等比缩放居中；宽高比与页面一致时正好四边贴合，不留白边也不裁切
      const imgAspect = (Number(item.width) || 1280) / (Number(item.height) || 720);
      let w = page.width;
      let h = page.height;
      let x = 0;
      let y = 0;
      if (imgAspect > page.aspect) {
        h = page.width / imgAspect;
        y = (page.height - h) / 2;
      } else if (imgAspect < page.aspect) {
        w = page.height * imgAspect;
        x = (page.width - w) / 2;
      }
      slide.addImage({
        path: path.join(slidesDir, item.file),
        x,
        y,
        w,
        h
      });
    }
    try {
      await pptx.writeFile({ fileName: deckFile });
    } catch (err) {
      // 产物正在被 PowerPoint/WPS 打开时文件被锁定，改写到带时间戳的副本，避免整轮失败
      if (!err || err.code !== 'EBUSY') throw err;
      deckFile = path.join(artifactsDir, `课件合集_${Math.floor(Date.now() / 1000)}.pptx`);
      await pptx.writeFile({ fileName: deckFile });
    }

    const bytes = fs.statSync(deckFile).size;
    const digest = sha256(fs.readFileSync(deckFile));
    const artifactId = store.saveArtifact({
      courseId,
      kind: DECK_KIND,
      path: deckFile,
      baseRev: Number(course.rev || 0),
      bytes,
      sha256: digest
    });

    writeJsonAtomic(indexPath(courseDir), {
      courseId,
      courseTitle: course.title,
      fingerprint: course.fingerprint,
      source: path.dirname(slides[0].imagePath),
      generatedAt: Math.floor(Date.now() / 1000),
      filterVersion: FILTER_VERSION,
      totalSourcePages: slides.length,
      pages: indexSlides.length,
      slides: indexSlides,
      dropped,
      deck: { path: deckFile, bytes, sha256: digest }
    });
    // 量化校验表：每页非背景像素占比 + 内容包围盒，供人工复核与后续回归
    const bboxRows = indexSlides.map((s) => ({
      pageNo: s.pageNo,
      sourcePage: s.sourcePage,
      file: s.file,
      firstMs: s.firstMs,
      width: s.width,
      height: s.height,
      blurVariance: s.blurVariance,
      contentRatio: s.contentRatio,
      bbox: s.bbox
    }));
    const summary = frameSummary(bboxRows);
    writeJsonAtomic(path.join(derivedDir, 'slides.bbox.json'), {
      generatedAt: Math.floor(Date.now() / 1000),
      filterVersion: FILTER_VERSION,
      page: { width: page.width, height: page.height },
      summary,
      rows: bboxRows
    });
    writeJsonAtomic(path.join(courseDir, 'meta.json'), {
      courseId,
      title: course.title,
      upName: course.upName || null,
      url: course.url || null,
      fingerprint: course.fingerprint,
      totalDurationMs: course.totalDurationMs,
      seasonId: course.seasonId || null,
      seasonTitle: course.seasonTitle || null,
      pages: Array.isArray(course.pages) ? course.pages : [],
      captureMode: 'text_only',
      revision: Number(course.rev || 0),
      updatedAt: Math.floor(Date.now() / 1000)
    });

    log('deck', '组卷完成', {
      courseId,
      pages: indexSlides.length,
      source: slides.length,
      dropped: dropped.length,
      bytes,
      path: deckFile
    });
    return {
      ok: true,
      reused: false,
      path: deckFile,
      pages: indexSlides.length,
      sourcePages: slides.length,
      dropped: dropped.length,
      droppedReasons: dropped.reduce((m, d) => {
        m[d.reason] = (m[d.reason] || 0) + 1;
        return m;
      }, {}),
      frameSummary: summary,
      bytes,
      artifactId
    };
  }

  /** 只读状态：供工作台展示「已是最新 / 有更新 / 未生成」，不做组卷 */
  function status(courseId) {
    const course = store.getCourseById(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const courseDir = path.join(ROOT_DIR, 'courses', dirNameOf(course));
    const artifactsDir = path.join(courseDir, 'artifacts');
    const artifact = store.getArtifact(courseId, DECK_KIND);
    const exists = Boolean(
      artifact && artifact.state === 'ready' && artifact.path && fs.existsSync(artifact.path)
    );
    let index = null;
    try {
      index = JSON.parse(fs.readFileSync(indexPath(courseDir), 'utf8'));
    } catch {
      index = null;
    }
    const newest = Number(
      store.db.prepare("SELECT COALESCE(MAX(created_at), 0) AS m FROM slide WHERE course_id = ? AND page_type = 'slide'").get(courseId).m
    );
    const stale =
      !exists || !index || index.filterVersion !== FILTER_VERSION || newest > Number(artifact.generated_at || 0);
    return {
      ok: true,
      courseId,
      exists,
      path: exists ? artifact.path : null,
      bytes: exists ? Number(artifact.bytes || 0) : 0,
      pages: index && Number.isFinite(Number(index.pages)) ? Number(index.pages) : null,
      sourcePages: store.listSlides(courseId).length,
      generatedAt: artifact ? Number(artifact.generated_at || 0) : null,
      filterVersion: FILTER_VERSION,
      stale,
      artifactsDir
    };
  }

  return { build, status, ROOT_DIR };
}
