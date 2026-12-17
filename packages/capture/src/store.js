/**
 * 课件页仓库：同课程内全局判重（汉明距离 ≤ DEDUPE_DEFAULTS.sameThreshold）。
 * 文件：{root}/courses/{courseId}/slides/NNN_SSSSSS.png + slides.index.json
 * 数据库 slide 表由 core 负责；这里的 index.json 是文件侧清单，用于崩溃后自检与组卷。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEDUPE_DEFAULTS } from '@cc/shared';
import { encodePng } from './png.js';
import { hammingDistance } from './hash.js';

function emptyManifest(courseId) {
  return {
    courseId,
    version: 2,
    slides: [],
    boards: [],
    dropped: { blur: 0, blank: 0, pending: 0, no_rect: 0 },
    updatedAt: Date.now()
  };
}

export class SlideStore {
  constructor({ rootDir }) {
    if (!rootDir) throw new Error('SlideStore: 需要 rootDir');
    this.rootDir = rootDir;
    this.cache = new Map();
  }

  courseDir(courseId) {
    return path.join(this.rootDir, 'courses', String(courseId));
  }

  manifestPath(courseId) {
    return path.join(this.courseDir(courseId), 'slides.index.json');
  }

  read(courseId) {
    const key = String(courseId);
    if (this.cache.has(key)) return this.cache.get(key);
    let manifest = emptyManifest(courseId);
    try {
      const raw = JSON.parse(fs.readFileSync(this.manifestPath(courseId), 'utf8'));
      if (raw && Array.isArray(raw.slides)) manifest = raw;
      if (raw && !Array.isArray(manifest.boards)) manifest.boards = [];
      if (raw && manifest.version !== 2) manifest.version = 2;
    } catch {
      /* 首次运行 */
    }
    this.cache.set(key, manifest);
    return manifest;
  }

  write(courseId) {
    const manifest = this.read(courseId);
    manifest.updatedAt = Date.now();
    const file = this.manifestPath(courseId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2));
    fs.renameSync(tmp, file);
    return manifest;
  }

  list(courseId) {
    return this.read(courseId).slides;
  }

  stats(courseId) {
    const manifest = this.read(courseId);
    return {
      slides: manifest.slides.length,
      boards: manifest.boards.length,
      dropped: { ...manifest.dropped },
      last: manifest.slides[manifest.slides.length - 1] || null,
      updatedAt: manifest.updatedAt
    };
  }

  /** 命中返回 {pageNo, hamming, slide}，否则 null；阈值与全仓判重口径一致 */
  match(courseId, phash, threshold = DEDUPE_DEFAULTS.sameThreshold) {
    let best = null;
    for (const slide of this.read(courseId).slides) {
      const d = hammingDistance(slide.phash, phash);
      if (d <= threshold && (!best || d < best.hamming)) best = { pageNo: slide.pageNo, hamming: d, slide };
    }
    return best;
  }

  /** 按换页判定得到的稳定页键查页（回看同一页时复用，不再新增） */
  findByKey(courseId, pageKey) {
    if (!pageKey) return null;
    return this.read(courseId).slides.find((s) => s.pageKey === pageKey) || null;
  }

  add({
    courseId,
    bitmap,
    phash,
    timeMs,
    quality,
    pageKey = null,
    pageType = 'slide',
    titleText = '',
    inkScore = 0
  }) {
    const manifest = this.read(courseId);
    const pageNo = manifest.slides.length + 1;
    const file = `${String(pageNo).padStart(3, '0')}_${String(Math.max(0, Math.round(timeMs / 1000))).padStart(6, '0')}.png`;
    const relative = path.join('slides', file);
    const absolute = path.join(this.courseDir(courseId), relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, encodePng(bitmap));
    const slide = {
      pageNo,
      firstMs: Math.round(timeMs),
      lastMs: Math.round(timeMs),
      seenCount: 1,
      phash,
      imagePath: relative,
      width: bitmap.width,
      height: bitmap.height,
      quality: quality || 'ok',
      pageKey,
      pageType,
      titleText: String(titleText || '').slice(0, 400),
      inkScore: Math.round(Number(inkScore || 0) * 10000) / 10000,
      createdAt: Date.now()
    };
    manifest.slides.push(slide);
    this.write(courseId);
    return { ...slide, absolutePath: absolute };
  }

  /** 同页出现书写更完整的一帧：覆盖原图，保留页号 */
  replaceImage({ courseId, pageKey, bitmap, timeMs, inkScore = 0, phash = null }) {
    const manifest = this.read(courseId);
    const slide = pageKey
      ? manifest.slides.find((s) => s.pageKey === pageKey)
      : null;
    if (!slide) return null;
    const absolute = path.join(this.courseDir(courseId), slide.imagePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, encodePng(bitmap));
    slide.lastMs = Math.round(timeMs);
    slide.seenCount += 1;
    slide.width = bitmap.width;
    slide.height = bitmap.height;
    slide.inkScore = Math.round(Number(inkScore || 0) * 10000) / 10000;
    if (phash) slide.phash = phash;
    this.write(courseId);
    return { ...slide, absolutePath: absolute };
  }

  /** 板书/代码片段：单独目录，不混进 slides */
  addBoard({ courseId, segmentNo, bitmap, timeMs, inkScore = 0 }) {
    const manifest = this.read(courseId);
    const file = `seg_${String(segmentNo).padStart(3, '0')}_${String(Math.max(0, Math.round(timeMs / 1000))).padStart(6, '0')}.png`;
    const relative = path.join('boards', file);
    const absolute = path.join(this.courseDir(courseId), relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, encodePng(bitmap));
    const board = {
      segmentNo,
      firstMs: Math.round(timeMs),
      lastMs: Math.round(timeMs),
      inkScore: Math.round(Number(inkScore || 0) * 10000) / 10000,
      imagePath: relative,
      width: bitmap.width,
      height: bitmap.height,
      createdAt: Date.now()
    };
    manifest.boards.push(board);
    this.write(courseId);
    return { ...board, absolutePath: absolute };
  }

  replaceBoard({ courseId, segmentNo, bitmap, timeMs, inkScore = 0 }) {
    const manifest = this.read(courseId);
    const board = manifest.boards.find((b) => b.segmentNo === segmentNo);
    if (!board) return null;
    const absolute = path.join(this.courseDir(courseId), board.imagePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, encodePng(bitmap));
    board.lastMs = Math.round(timeMs);
    board.inkScore = Math.round(Number(inkScore || 0) * 10000) / 10000;
    board.width = bitmap.width;
    board.height = bitmap.height;
    this.write(courseId);
    return { ...board, absolutePath: absolute };
  }

  touchBoard(courseId, segmentNo, timeMs) {
    const manifest = this.read(courseId);
    const board = manifest.boards.find((b) => b.segmentNo === segmentNo);
    if (!board) return null;
    board.lastMs = Math.round(timeMs);
    this.write(courseId);
    return board;
  }

  listBoards(courseId) {
    return this.read(courseId).boards;
  }

  touch(courseId, pageNo, timeMs) {
    const manifest = this.read(courseId);
    const slide = manifest.slides.find((s) => s.pageNo === pageNo);
    if (!slide) return null;
    slide.lastMs = Math.round(timeMs);
    slide.seenCount += 1;
    this.write(courseId);
    return slide;
  }

  noteDrop(courseId, reason) {
    const manifest = this.read(courseId);
    manifest.dropped[reason] = (manifest.dropped[reason] || 0) + 1;
    this.write(courseId);
  }

  /** 诊断：常驻内存里的清单缓存规模（不含磁盘图片） */
  debug() {
    let slides = 0;
    for (const manifest of this.cache.values()) slides += manifest.slides.length;
    return { courses: this.cache.size, slides };
  }
}
