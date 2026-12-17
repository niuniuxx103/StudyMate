/**
 * 导出编排：apkg（Anki）与带时间锚点的 Markdown 双链。
 *
 * - 内容来自 pack.collect() 的同一份 ExportModel，和 Word 不漂移；
 * - 媒体管线（选图 → sharp 缩放 → sha1 命名 → 上限）三种格式共用；
 * - 产物登记进 artifact 表（kind=anki_apkg / markdown），课程数据只读不改写。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { buildSeekUrl } from '@cc/shared/time';
import {
  EXPORT_KINDS,
  codeLikeOcr,
  courseReliable,
  displayTime,
  exportRevOf,
  sanitizeForUser,
  stripTags,
  templateIdOf
} from './pack.mjs';
import { buildApkg, escapeHtml, guidOf } from './apkg.mjs';
import { nameMapOf, renderIndex, renderKpNote } from './mdnote.mjs';
import { linkKindLabel, NOTE_BATCH } from './note.mjs';
import { PRICE } from './llm.mjs';

/** 媒体：单张最大宽 1280，每知识点 1 张、每门课 40 张、总量 50MB */
const MEDIA_MAX_WIDTH = 1280;
const MEDIA_PER_COURSE = 40;
const MEDIA_TOTAL_BYTES = 50 * 1024 * 1024;
const MD_DIR_NAME = '笔记双链';
const APKG_FILE_NAME = '知识点卡包.apkg';
const MANIFEST_NAME = 'export-manifest.json';

const ALL_FORMATS = ['word', 'apkg', 'markdown'];
const DEFAULT_FORMATS = ['apkg', 'markdown'];
const FORMAT_ALIASES = {
  word: 'word',
  docx: 'word',
  notes: 'word',
  plan: 'word',
  review: 'word',
  anki: 'apkg',
  apkg: 'apkg',
  md: 'markdown',
  markdown: 'markdown'
};

/** 预览/导出都接受宽松的格式写法，最终收敛成 word / apkg / markdown */
export function normalizeFormats(value) {
  const list = Array.isArray(value) ? value : value ? [value] : DEFAULT_FORMATS;
  const out = [];
  for (const item of list) {
    const format = FORMAT_ALIASES[String(item || '').trim().toLowerCase()];
    if (format && !out.includes(format)) out.push(format);
  }
  return out;
}

function pad(num, len) {
  return String(num).padStart(len, '0');
}

function sha1(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 落盘：文件被 Word/Anki 占用时退让到带时间戳的副本，不覆盖用户正在看的文件 */
function writeFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, data);
    return file;
  } catch (err) {
    if (!err || err.code !== 'EBUSY') throw err;
    const ext = path.extname(file);
    const alt = path.join(path.dirname(file), `${path.basename(file, ext)}_${Math.floor(Date.now() / 1000)}${ext}`);
    fs.writeFileSync(alt, data);
    return alt;
  }
}

function kpLabel(kp) {
  return `KP-${pad(Number(kp.seq) || 0, 4)} ${stripTags(kp.title)}`.trim();
}

export function createExport({ store, pack, log = () => {} }) {
  const running = new Set();

  function artifactsDirOf(course) {
    return pack.dirsOf(course).artifacts;
  }

  function apkgPathOf(course) {
    return path.join(artifactsDirOf(course), APKG_FILE_NAME);
  }

  function markdownDirOf(course) {
    return path.join(artifactsDirOf(course), MD_DIR_NAME);
  }

  function manifestPathOf(course) {
    return path.join(artifactsDirOf(course), MANIFEST_NAME);
  }

  function readManifest(course) {
    try {
      return JSON.parse(fs.readFileSync(manifestPathOf(course), 'utf8'));
    } catch {
      return null;
    }
  }

  function artifactFresh(courseId, course, format, rev) {
    const artifact = store.getArtifact(courseId, EXPORT_KINDS[format]);
    if (!artifact || artifact.base_rev !== rev) return false;
    if (format === 'apkg') return /\.apkg$/i.test(String(artifact.path)) && fs.existsSync(artifact.path);
    return fs.existsSync(path.join(String(artifact.path), 'index.md'));
  }

  // ── 媒体管线 ─────────────────────────────────────────────────────────
  /** 兜底：按与知识点起点的时间距离挑最近的板书帧 / 课件页 */
  function nearestFrame(kp, boards, slides) {
    let best = null;
    const consider = (source, frame) => {
      if (!frame.imagePath) return;
      const distance = Math.abs(Number(frame.firstMs || 0) - Number(kp.startMs || 0));
      if (!best || distance < best.distance) best = { source, frame, distance };
    };
    for (const slide of slides) consider('slide', slide);
    for (const board of boards) consider('board', board);
    return best;
  }

  /** 优先知识点时间窗内的代码型板书（墨迹 0.01–0.6），否则取最近的板书帧 / 课件页 */
  function pickFrame(kp, boards, slides) {
    const inWindow = boards.filter(
      (board) =>
        board.imagePath &&
        Number(board.lastMs || 0) >= Number(kp.startMs || 0) - 3000 &&
        Number(board.firstMs || 0) <= Number(kp.endMs || 0) + 3000
    );
    const codeLike = inWindow
      .filter((board) => {
        const ink = Number(board.inkScore);
        const inkOk = !Number.isFinite(ink) || (ink >= 0.01 && ink <= 0.6);
        return inkOk && codeLikeOcr(board.ocrText);
      })
      .sort((a, b) => Number(a.inkScore || 0) - Number(b.inkScore || 0));
    if (codeLike.length) return { source: 'board', frame: codeLike[0], startMs: Number(codeLike[0].firstMs || 0) };
    const nearest = nearestFrame(kp, boards, slides);
    if (nearest) return { source: nearest.source, frame: nearest.frame, startMs: Number(nearest.frame.firstMs || 0) };
    return null;
  }

  /**
   * 为一门课准备媒体：处理后的 buffer 按 sha1 去重，返回 kpId → 媒体信息与 manifest 条目。
   */
  async function prepareMedia({ courseId, kps, warnings }) {
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    const slides = store.listSlidePages
      ? store.listSlidePages(courseId)
      : store.listSlides
        ? store.listSlides(courseId)
        : [];
    const byKp = new Map();
    const bySha1 = new Map();
    const manifest = [];
    let totalBytes = 0;
    let count = 0;
    for (const kp of kps) {
      if (count >= MEDIA_PER_COURSE) {
        warnings.push(`配图达到每门课 ${MEDIA_PER_COURSE} 张上限，后续知识点不再配图`);
        break;
      }
      const picked = pickFrame(kp, boards, slides);
      if (!picked) continue;
      const file = String(picked.frame.imagePath || '');
      if (!fs.existsSync(file)) {
        warnings.push(`知识点 ${kpLabel(kp)} 的配图文件不存在，已跳过`);
        continue;
      }
      let buffer;
      let width;
      let height;
      try {
        const resized = await sharp(file)
          .rotate()
          .resize({ width: MEDIA_MAX_WIDTH, height: MEDIA_MAX_WIDTH, fit: 'inside', withoutEnlargement: true })
          .png({ compressionLevel: 9 })
          .toBuffer({ resolveWithObject: true });
        buffer = resized.data;
        width = resized.info.width;
        height = resized.info.height;
      } catch (err) {
        warnings.push(`知识点 ${kpLabel(kp)} 的配图无法处理：${String((err && err.message) || err).slice(0, 80)}`);
        continue;
      }
      const digest = sha1(buffer);
      let media = bySha1.get(digest);
      if (!media) {
        if (totalBytes + buffer.length > MEDIA_TOTAL_BYTES) {
          warnings.push(`配图总量超过 ${Math.round(MEDIA_TOTAL_BYTES / 1024 / 1024)}MB，后续知识点不再配图`);
          break;
        }
        count += 1;
        totalBytes += buffer.length;
        const name = `kp-${pad(Number(kp.seq) || 0, 4)}-${picked.source === 'board' ? 'board' : 'slide'}-${pad(count, 2)}-${digest.slice(0, 8)}.png`;
        media = { file: name, sha1: digest, bytes: buffer.length, data: buffer, width, height };
        bySha1.set(digest, media);
      }
      byKp.set(kp.id, {
        file: media.file,
        sha1: media.sha1,
        bytes: media.bytes,
        width: media.width,
        height: media.height,
        startMs: picked.startMs,
        source: picked.source
      });
      manifest.push({
        kpId: kp.id,
        mediaFile: media.file,
        sha1: media.sha1,
        startMs: picked.startMs,
        source: picked.source,
        width: media.width,
        height: media.height
      });
    }
    return { byKp, bySha1, manifest, totalBytes };
  }

  // ── apkg ────────────────────────────────────────────────────────────
  function relationsTextOf(kp, kps, namesById, section = {}) {
    const lines = [];
    const linked = new Set();
    // 笔记深度（v20）：kp_relation 的关联带理由；与相邻节重合时把理由并到那一行
    const links = Array.isArray(section.links) ? section.links : [];
    const linkOfKp = new Map(links.map((link) => [Number(link.toKpId), link]));
    const reasonOf = (id) => {
      const link = linkOfKp.get(Number(id));
      return link?.reason ? ` —— ${sanitizeForUser(link.reason)}` : '';
    };
    const index = kps.findIndex((item) => item.id === kp.id);
    if (index > 0) {
      linked.add(kps[index - 1].id);
      lines.push(`上一节：${kpLabel(kps[index - 1])}（${displayTime(kps[index - 1].startMs)}）${reasonOf(kps[index - 1].id)}`);
    }
    if (index >= 0 && index + 1 < kps.length) {
      linked.add(kps[index + 1].id);
      lines.push(`下一节：${kpLabel(kps[index + 1])}（${displayTime(kps[index + 1].startMs)}）${reasonOf(kps[index + 1].id)}`);
    }
    const related = namesById.get(Number(kp.relatedKpId));
    if (related && related.id !== kp.id && !linked.has(related.id)) {
      lines.push(`关联：${kpLabel(related)}（${displayTime(related.startMs)}）${reasonOf(related.id)}`);
    }
    for (const link of links) {
      const target = namesById.get(Number(link.toKpId));
      if (!target || target.id === kp.id || linked.has(target.id)) continue;
      linked.add(target.id);
      lines.push(`${linkKindLabel(link.kind)}：${kpLabel(target)}${link.reason ? ` —— ${link.reason}` : ''}`);
    }
    return lines.map((line) => `• ${line}`).join('\n');
  }

  function explanationTextOf(section) {
    const parts = [];
    // 笔记深度（v20）：详细版讲解来自 kp_note，优先于简洁版的三段式
    const deep = sanitizeForUser(section.explanationText || '');
    if (deep) parts.push(deep);
    for (const key of ['problem', 'idea']) {
      const value = sanitizeForUser(section[key] || '');
      if (value) parts.push(value);
    }
    for (const step of section.steps || []) {
      const value = sanitizeForUser(step);
      if (value) parts.push(`• ${value}`);
    }
    return parts.join('\n');
  }

  function buildApkgFile({ course, kps, sections, anchorsByKp, media, warnings, previous, maxBytes }) {
    const courseTitle = String(course.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim() || '课程';
    const fingerprint = String(course.fingerprint || '').slice(0, 8);
    const subject = /算法|递归|动态规划|数据结构|leetcode|复杂度|字符串|数组|排序|图论|二叉树|链表|哈希|栈|队列/i.test(
      courseTitle
    )
      ? 'algorithm'
      : 'general';
    const reliable = courseReliable(course);
    const byId = new Map(kps.map((kp) => [kp.id, kp]));
    const noteList = [];
    const mediaList = [];
    const mediaIndex = new Map();
    const guids = [];

    for (const kp of kps) {
      const section = sections.get(kp.id) || {};
      const anchors = anchorsByKp.get(kp.id) || [];
      // 卡片锚点是知识点起点，不是某句证据的时间
      const anchorMs = Math.max(0, Math.round(Number(kp.startMs) || 0));
      const anchorDisplay = reliable ? displayTime(anchorMs) : `约 ${displayTime(anchorMs)}`;
      const anchorUrl = reliable ? buildSeekUrl(course.url, anchorMs, Number(course.totalDurationMs || 0)) || '' : '';
      const mediaInfo = media.byKp.get(kp.id) || null;
      const explanation = explanationTextOf(section);
      const example = stripTags(section.example || section.code || '');
      const pitfalls = (section.pitfalls || []).map((item) => `• ${sanitizeForUser(item)}`).filter((line) => line !== '• ').join('\n');
      const relations = relationsTextOf(kp, kps, byId, section);
      const evidence = anchors
        .slice(0, 4)
        .map((anchor) => {
          const time = anchor.display;
          if (anchor.kind === 'transcript') {
            const quote = String(anchor.quote || '').replace(/\r?\n/g, ' ').slice(0, 100);
            return `• ${time} 字幕：${quote || '（无原文）'}`;
          }
          return `• ${time} ${anchor.kind === 'board' ? '板书' : '课件'}`;
        })
        .join('\n');
      const contentHash = sha1(
        [
          stripTags(kp.title),
          sanitizeForUser(section.summary || kp.summary || ''),
          explanation,
          example,
          pitfalls,
          relations
        ].join('|')
      );
      const guid = guidOf(course.fingerprint, kp.id, contentHash);
      guids.push(guid);

      if (mediaInfo && !mediaIndex.has(mediaInfo.sha1)) {
        const source = media.bySha1.get(mediaInfo.sha1);
        if (source) {
          mediaIndex.set(mediaInfo.sha1, mediaIndex.size);
          mediaList.push({ name: source.file, data: source.data, sha1: source.sha1 });
        }
      }
      const boardImage = mediaInfo
        ? `<img src="${escapeHtml(mediaInfo.file)}" alt="${escapeHtml(`板书 ${anchorDisplay}`)}">`
        : '';
      noteList.push({
        guid,
        tags: [
          'studymate',
          `course:${fingerprint}`,
          `subject:${subject}`,
          `kp:${kp.id}`,
          `anchor:${displayTime(anchorMs)}`
        ],
        fields: {
          Title: stripTags(kp.title),
          Summary: sanitizeForUser(section.summary || kp.summary || ''),
          Explanation: explanation,
          Example: example,
          Pitfalls: pitfalls,
          Relations: relations,
          Anchor: anchorDisplay,
          AnchorUrl: anchorUrl,
          Course: courseTitle,
          BoardImage: boardImage,
          Evidence: evidence,
          KpId: String(kp.id),
          AnchorMs: String(anchorMs),
          CourseFingerprint: String(course.fingerprint || ''),
          FormatVersion: 'apkg-v2'
        }
      });
    }

    const buffer = buildApkg({
      deckName: `StudyMate::${courseTitle}`,
      notes: noteList,
      media: mediaList
    });
    if (buffer.length > maxBytes) {
      warnings.push(`Anki 卡包 ${(buffer.length / 1024 / 1024).toFixed(1)}MB，超过 ${Math.round(maxBytes / 1024 / 1024)}MB 建议上限`);
    }
    const before = new Set(Array.isArray(previous?.apkg?.guids) ? previous.apkg.guids : []);
    const now = new Set(guids);
    return {
      buffer,
      cards: noteList.length,
      media: mediaList.length,
      guids,
      added: guids.filter((guid) => !before.has(guid)).length,
      unchanged: guids.filter((guid) => before.has(guid)).length,
      removed: [...before].filter((guid) => !now.has(guid)).length
    };
  }

  // ── Markdown ────────────────────────────────────────────────────────
  function writeMarkdown({ course, kps, sections, anchorsByKp, media, mode, warnings }) {
    const dir = markdownDirOf(course);
    const kpDir = path.join(dir, 'kp');
    const assetsDir = path.join(dir, 'assets');
    fs.mkdirSync(kpDir, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });

    const names = nameMapOf(kps);
    const byId = new Map(kps.map((kp) => [kp.id, kp]));
    const reliable = courseReliable(course);
    const expected = new Set();

    for (const kp of kps) {
      const base = names.get(kp.id);
      expected.add(`${base}.md`);
      const info = media.byKp.get(kp.id) || null;
      const content = renderKpNote({
        course,
        kp,
        section: sections.get(kp.id) || {},
        anchors: anchorsByKp.get(kp.id) || [],
        names,
        kps,
        media: info ? { file: info.file, caption: `板书 · ${displayTime(info.startMs)}` } : null,
        mode,
        relatedById: byId,
        reliable,
        durationMs: Number(course.totalDurationMs || 0)
      });
      writeFile(path.join(kpDir, `${base}.md`), content);
    }

    // 清掉上一轮生成本轮已不存在的知识点文件（只动我们自己的 KP-*.md）
    for (const name of fs.readdirSync(kpDir)) {
      if (/^KP-.*\.md$/i.test(name) && !expected.has(name)) {
        fs.rmSync(path.join(kpDir, name), { force: true });
      }
    }

    const mediaFiles = new Set();
    for (const item of media.bySha1.values()) {
      mediaFiles.add(item.file);
      fs.writeFileSync(path.join(assetsDir, item.file), item.data);
    }
    for (const name of fs.readdirSync(assetsDir)) {
      if (/^kp-.*\.png$/i.test(name) && !mediaFiles.has(name)) fs.rmSync(path.join(assetsDir, name), { force: true });
    }

    const index = renderIndex({
      course,
      kps,
      sections,
      names,
      meta: { generatedAt: Date.now(), durationMs: Number(course.totalDurationMs || 0) },
      mode,
      reliable
    });
    writeFile(path.join(dir, 'index.md'), index);

    let bytes = Buffer.byteLength(index, 'utf8');
    for (const name of fs.readdirSync(kpDir)) bytes += fs.statSync(path.join(kpDir, name)).size;
    bytes += media.totalBytes;
    if (!media.bySha1.size && warnings.length === 0) {
      warnings.push('本课程没有可用板书/课件截图，Markdown 未包含配图');
    }
    return { dir, indexPath: path.join(dir, 'index.md'), bytes, files: kps.length + 1 + mediaFiles.size };
  }

  function manifestOf({ course, kps, media, apkg, markdown, mode }) {
    return {
      version: 'export-v1',
      courseId: Number(course.id),
      courseTitle: String(course.title || ''),
      courseFingerprint: String(course.fingerprint || ''),
      generatedAt: Date.now(),
      template: mode.templateId,
      links: mode.linkMode,
      kpCount: kps.length,
      media: media.manifest,
      apkg: apkg
        ? { file: APKG_FILE_NAME, cards: apkg.cards, media: apkg.media, guids: apkg.guids }
        : null,
      markdown: markdown ? { dir: MD_DIR_NAME, files: markdown.files } : null
    };
  }

  // ── 预估 ────────────────────────────────────────────────────────────
  function cacheReady(course) {
    try {
      const data = JSON.parse(fs.readFileSync(pack.dirsOf(course).data, 'utf8'));
      const sig = pack.signature(course.id);
      return data.rev === sig.rev && Array.isArray(data.chapters) && data.chapters.length > 0;
    } catch {
      return false;
    }
  }

  function preview({ courseId, formats, template = 'detailed', linkMode = 'wiki' } = {}) {
    const course = store.getCourseById(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const kps = store
      .listKnowledgePoints(courseId)
      .filter((kp) => kp.state === 'active')
      .sort((a, b) => a.startMs - b.startMs);
    if (!kps.length) return { ok: false, reason: 'no-knowledge-points' };
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    const slides = store.listSlidePages
      ? store.listSlidePages(courseId)
      : store.listSlides
        ? store.listSlides(courseId)
        : [];
    let images = 0;
    for (const kp of kps) if (pickFrame(kp, boards, slides)) images += 1;
    const needsModel = !cacheReady(course);
    // 详细版走 kp_note 管线，按 4 个一批调用；简洁版仍是 8 个一批
    const batches = Math.ceil(kps.length / (templateIdOf(template) === 'detailed' ? NOTE_BATCH : 8));
    const price = PRICE.models['deepseek-chat'];
    const estimatedCostCny = needsModel
      ? Number((((kps.length * 700) / 1e6) * price.input + ((kps.length * 600) / 1e6) * price.output).toFixed(3))
      : 0;
    return {
      ok: true,
      courseId: Number(courseId),
      kpCount: kps.length,
      imageCount: Math.min(images, MEDIA_PER_COURSE),
      formats: normalizeFormats(formats),
      template: templateIdOf(template),
      linkMode: linkMode === 'markdown' ? 'markdown' : 'wiki',
      needsModel,
      batches,
      estimatedSeconds: (needsModel ? batches * 12 : 0) + 4 + images * 0.4,
      estimatedCostCny
    };
  }

  // ── 导出 ────────────────────────────────────────────────────────────
  function reusedFiles(courseId, list, revs) {
    const files = {};
    for (const format of list) {
      const artifact = store.getArtifact(courseId, EXPORT_KINDS[format]);
      files[format] = {
        kind: format,
        path: artifact.path,
        bytes: Number(artifact.bytes || 0),
        rev: revs[format]
      };
    }
    return files;
  }

  async function run({ courseId, formats, template = 'detailed', force = false, linkMode = 'wiki' } = {}) {
    const list = normalizeFormats(formats);
    if (!list.length) return { ok: false, reason: 'no-formats' };
    const key = String(courseId);
    if (running.has(key)) return { ok: false, reason: 'busy' };
    running.add(key);
    const startedAt = Date.now();
    try {
      const course = store.getCourseById(courseId);
      if (!course) return { ok: false, reason: 'no-course' };
      const warnings = [];
      const files = {};
      const stats = { kps: 0, anchors: 0, images: 0, cards: 0, costCny: null, seconds: 0 };
      let sig = pack.signature(courseId);
      let templateId = templateIdOf(template);

      // Word 走原资料包管线，行为与旧版一致
      if (list.includes('word')) {
        const res = await pack.build({ courseId, kinds: ['notes', 'plan', 'review'], force, template });
        if (!res.ok) return res;
        if (Array.isArray(res.files)) {
          ['notes', 'plan', 'review'].forEach((kind, index) => {
            if (res.files[index]) files[kind] = { kind, path: res.files[index] };
          });
        } else {
          for (const [kind, value] of Object.entries(res.files || {})) {
            files[kind] = { kind, path: value.path, bytes: value.bytes };
          }
        }
      }

      const mediaFormats = list.filter((format) => format !== 'word');
      if (!mediaFormats.length) {
        stats.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
        log('export', '仅导出 Word 资料包', { courseId, template: templateId });
        return { ok: true, reused: false, template: templateId, files, warnings, stats };
      }

      // 幂等：所有导出产物都新鲜时直接复用，不调用模型
      const revs = {};
      for (const format of mediaFormats) revs[format] = exportRevOf(sig, templateId, format);
      if (!force && mediaFormats.every((format) => artifactFresh(courseId, course, format, revs[format]))) {
        stats.kps = sig.kps;
        stats.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
        return {
          ok: true,
          reused: true,
          template: templateId,
          files: { ...files, ...reusedFiles(courseId, mediaFormats, revs) },
          warnings,
          stats
        };
      }

      const model = await pack.collect({ courseId, template, force });
      if (!model.ok) return model;
      templateId = model.layout.id;
      sig = model.sig;
      for (const format of mediaFormats) revs[format] = exportRevOf(sig, templateId, format);

      // pack 内部按证据 id 索引锚点；导出侧按时间排序成数组
      const anchorsByKp = new Map();
      for (const kp of model.kps) {
        const map = model.anchorsByKp.get(kp.id) || new Map();
        anchorsByKp.set(kp.id, [...map.values()].sort((a, b) => a.startMs - b.startMs));
      }

      const media = await prepareMedia({ courseId, kps: model.kps, warnings });
      stats.kps = model.kps.length;
      stats.images = media.byKp.size;
      stats.anchors = model.kps.filter((kp) => (anchorsByKp.get(kp.id) || []).length > 0).length;

      const previous = readManifest(course);
      let apkgResult = null;
      let markdownResult = null;

      if (mediaFormats.includes('apkg')) {
        apkgResult = buildApkgFile({
          course,
          kps: model.kps,
          sections: model.sections,
          anchorsByKp,
          media,
          warnings,
          previous,
          maxBytes: MEDIA_TOTAL_BYTES
        });
        const file = writeFile(apkgPathOf(course), apkgResult.buffer);
        store.saveArtifact({
          courseId,
          kind: EXPORT_KINDS.apkg,
          path: file,
          baseRev: revs.apkg,
          bytes: apkgResult.buffer.length,
          sha256: sha256(apkgResult.buffer)
        });
        files.apkg = {
          kind: 'apkg',
          path: file,
          bytes: apkgResult.buffer.length,
          cards: apkgResult.cards,
          media: apkgResult.media,
          added: apkgResult.added,
          unchanged: apkgResult.unchanged
        };
        stats.cards = apkgResult.cards;
      }

      if (mediaFormats.includes('markdown')) {
        markdownResult = writeMarkdown({
          course,
          kps: model.kps,
          sections: model.sections,
          anchorsByKp,
          media,
          mode: linkMode === 'markdown' ? 'markdown' : 'wiki',
          warnings
        });
        store.saveArtifact({
          courseId,
          kind: EXPORT_KINDS.markdown,
          path: markdownResult.dir,
          baseRev: revs.markdown,
          bytes: markdownResult.bytes,
          sha256: sha256(Buffer.from(`${markdownResult.files}:${markdownResult.bytes}:${path.basename(markdownResult.indexPath)}`))
        });
        files.markdown = {
          kind: 'markdown',
          path: markdownResult.dir,
          indexPath: markdownResult.indexPath,
          bytes: markdownResult.bytes,
          files: markdownResult.files
        };
      }

      const manifest = manifestOf({
        course,
        kps: model.kps,
        media,
        apkg: apkgResult,
        markdown: markdownResult,
        mode: { templateId, linkMode: linkMode === 'markdown' ? 'markdown' : 'wiki' }
      });
      const manifestBody = JSON.stringify(manifest, null, 2);
      writeFile(manifestPathOf(course), manifestBody);
      // 笔记文件夹里再放一份，整个目录搬走后仍可追溯来源
      if (markdownResult) writeFile(path.join(markdownResult.dir, MANIFEST_NAME), manifestBody);

      stats.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      log('export', '导出完成', {
        courseId,
        formats: mediaFormats,
        cards: stats.cards,
        images: stats.images,
        seconds: stats.seconds
      });
      return { ok: true, reused: false, template: templateId, files, warnings, stats };
    } catch (err) {
      log('export', '导出失败', { courseId, error: String((err && err.message) || err) });
      return { ok: false, reason: 'error', error: String((err && err.message) || err) };
    } finally {
      running.delete(key);
    }
  }

  return { run, preview, normalizeFormats };
}

export { ALL_FORMATS, DEFAULT_FORMATS, MD_DIR_NAME, APKG_FILE_NAME };
