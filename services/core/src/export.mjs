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
import { FORM_TYPE_LABELS, QUESTION_SUBTYPE_LABELS } from '@cc/shared';
import {
  EXPORT_KINDS,
  REVIEW_EXPORT_FORMAT_REV,
  REVIEW_EXPORT_KINDS,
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
const REVIEW_DIR_NAME = '实践题';
const REVIEW_APKG_FILE = '实践题.apkg';
const REVIEW_INDEX_FILE = 'index.md';
const REVIEW_MANIFEST_NAME = 'practice-manifest.json';

/** 复习题卡包字段：Front 不出现答案，答案只在 Back / Explanation */
const REVIEW_FIELDS = ['Front', 'Back', 'Code', 'Subtype', 'Explanation'];
const REVIEW_QFMT = [
  '<div class="sm-kicker">StudyMate · 实践题 · {{Subtype}}</div>',
  '<div class="sm-title">{{Front}}</div>',
  '{{#Code}}<div class="sm-sec"><div class="sm-h">代码</div><div class="sm-code">{{Code}}</div></div>{{/Code}}'
].join('\n');
const REVIEW_AFMT = [
  '{{FrontSide}}',
  '<hr id="answer">',
  '{{#Back}}<div class="sm-sec"><div class="sm-h">答案与评分点</div><div>{{Back}}</div></div>{{/Back}}',
  '{{#Explanation}}<div class="sm-sec"><div class="sm-h">说明</div><div>{{Explanation}}</div></div>{{/Explanation}}'
].join('\n');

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

  // ── 复习题导出（scope='review'） ─────────────────────────────────────
  function reviewDirOf(course) {
    return path.join(artifactsDirOf(course), REVIEW_DIR_NAME);
  }

  function reviewManifestPathOf(course) {
    return path.join(reviewDirOf(course), REVIEW_MANIFEST_NAME);
  }

  function reviewArtifactFresh(courseId, format, rev) {
    const artifact = store.getArtifact(courseId, REVIEW_EXPORT_KINDS[format]);
    if (!artifact || artifact.base_rev !== rev) return false;
    if (format === 'apkg') return /\.apkg$/i.test(String(artifact.path)) && fs.existsSync(artifact.path);
    return fs.existsSync(path.join(String(artifact.path), REVIEW_INDEX_FILE));
  }

  function collectReviewQuestions(courseId, planId = null) {
    const db = store.db;
    const plan = planId
      ? db.prepare('SELECT * FROM review_plan WHERE id = ? AND course_id = ?').get(Number(planId), Number(courseId))
      : db.prepare("SELECT * FROM review_plan WHERE course_id = ? AND status = 'active'").get(Number(courseId));
    if (!plan) return { ok: false, reason: 'no-review-plan' };
    const questions = db
      .prepare(
        `SELECT q.*, t.kind AS task_kind, r.round_no,
                kp.title AS kp_title, kp.seq AS kp_seq
           FROM review_question q
           JOIN review_task t ON t.id = q.task_id
           JOIN review_round r ON r.id = t.round_id
           LEFT JOIN knowledge_point kp ON kp.id = q.kp_id
          WHERE r.plan_id = ? AND q.course_id = ? AND q.subtype IS NOT NULL
          ORDER BY r.round_no ASC, q.seq ASC`
      )
      .all(Number(plan.id), Number(courseId));
    const answers = new Map();
    for (const question of questions) {
      const answer = db
        .prepare(
          'SELECT answer_json, is_correct, score, judge_source FROM review_answer WHERE question_id = ? ORDER BY attempt DESC LIMIT 1'
        )
        .get(Number(question.id));
      if (answer) answers.set(Number(question.id), answer);
    }
    return { ok: true, plan, questions, answers };
  }

  function reviewExportRevOf(plan, questions) {
    const maxCreated = questions.reduce((max, question) => Math.max(max, Number(question.created_at) || 0), 0);
    return `${Number(plan.generation) || 1}:${questions.length}:${maxCreated}:${REVIEW_EXPORT_FORMAT_REV}`;
  }

  function reviewFormOf(courseId) {
    const row = store.db
      .prepare('SELECT form_type, form_confidence, form_signals_json FROM course WHERE id = ?')
      .get(Number(courseId));
    const signals = row?.form_signals_json ? safeParse(row.form_signals_json, null) : null;
    return {
      primary: row?.form_type || signals?.primary || null,
      label: FORM_TYPE_LABELS[row?.form_type] || row?.form_type || '未判定',
      secondary: signals?.secondary || null,
      secondaryLabel: signals?.secondary ? FORM_TYPE_LABELS[signals.secondary] || signals.secondary : null,
      confidence: row?.form_confidence == null ? null : Number(row.form_confidence),
      manual: Boolean(signals?.manual)
    };
  }

  function safeParse(text, fallback) {
    try {
      const value = JSON.parse(text);
      return value == null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function questionView(question, answer) {
    const payload = safeParse(question.payload_json, {});
    const truth = safeParse(question.answer_json, {});
    return {
      id: Number(question.id),
      roundNo: Number(question.round_no),
      seq: Number(question.seq),
      subtype: question.subtype,
      subtypeLabel: QUESTION_SUBTYPE_LABELS[question.subtype] || question.subtype,
      kpTitle: question.kp_title || '知识点',
      stem: question.stem,
      payload,
      truth,
      explanation: question.explanation || '',
      answer: answer || null
    };
  }

  function answerLines(question) {
    const view = questionView(question, null);
    if (view.subtype === 'step_order') {
      const texts = Array.isArray(view.truth.texts) ? view.truth.texts : [];
      return texts.length ? [texts.join(' → ')] : [];
    }
    if (view.subtype === 'code_cloze') {
      const blanks = Array.isArray(view.truth.blanks) ? view.truth.blanks : [];
      return blanks.map((blank, index) => `第 ${index + 1} 空：${blank}`);
    }
    if (view.subtype === 'formula_cloze') {
      const slots = Array.isArray(view.truth.slots) ? view.truth.slots : [];
      return slots.map((slot, index) => {
        const accept = Array.isArray(slot.accept) ? slot.accept : [];
        const unit = slot.kind === 'unit' ? '（单位）' : '';
        return `第 ${index + 1} 空：${accept[0] ?? ''}${unit}`;
      });
    }
    if (view.subtype === 'bug_hunt') {
      const where = view.payload?.mode === 'code' ? '行' : '步';
      return [`错在第 ${view.truth.locate} ${where}；正确写法：${view.truth.value || ''}`];
    }
    if (view.subtype === 'case_apply') {
      const options = Array.isArray(view.payload?.options) ? view.payload.options : [];
      const picked = (Array.isArray(view.truth.value) ? view.truth.value : [])
        .map((index) => options[Number(index)]?.id || String.fromCharCode(65 + Number(index)))
        .join('、');
      return picked ? [`正确选项：${picked}`] : [];
    }
    return [];
  }

  function renderReviewMarkdown({ course, form, groups, generatedAt }) {
    const title = String(course.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim() || '课程';
    const lines = [];
    lines.push(`# ${title} · 实践复现题`, '');
    lines.push(
      `> 课程形态：${form.label}${form.secondaryLabel ? `（副：${form.secondaryLabel}）` : ''}${
        form.confidence == null ? '' : ` · 置信度 ${Math.round(form.confidence * 100)}%`
      }`
    );
    lines.push(`> 生成于 ${new Date(generatedAt).toISOString().slice(0, 10)}`, '');
    let questionNo = 0;
    for (const group of groups) {
      lines.push(`## 第 ${group.roundNo} 轮`, '');
      for (const view of group.items) {
        questionNo += 1;
        lines.push(`### ${questionNo}. ${view.subtypeLabel}：${view.kpTitle}`, '');
        lines.push(view.stem, '');
        if (view.subtype === 'step_order') {
          for (const step of view.payload.steps || []) lines.push(`- ${step.id}. ${step.text}`);
          lines.push('');
        } else if (view.subtype === 'code_cloze') {
          const lang = view.payload.lang && view.payload.lang !== 'text' ? view.payload.lang : '';
          lines.push('```' + lang, String(view.payload.template || ''), '```', '');
          if (view.payload.sourceLabel) lines.push(`> 素材：${view.payload.sourceLabel}`, '');
        } else if (view.subtype === 'formula_cloze') {
          lines.push('```', String(view.payload.template || ''), '```', '');
          for (const blank of view.payload.blanks || []) {
            lines.push(`- 第 ${blank.index} 空：${blank.hint || blank.kind}`);
          }
          lines.push('');
          if (view.payload.sourceLabel) lines.push(`> 素材：${view.payload.sourceLabel}`, '');
        } else if (view.subtype === 'bug_hunt') {
          const lang = view.payload.mode === 'code' ? String(view.payload.lang || '') : '';
          if (view.payload.mode === 'code') lines.push('```' + (lang === 'unknown' ? '' : lang));
          for (const line of view.payload.lines || []) {
            lines.push(view.payload.mode === 'code' ? String(line.text) : `${line.no}. ${line.text}`);
          }
          if (view.payload.mode === 'code') lines.push('```');
          lines.push('');
          if (view.payload.sourceLabel) lines.push(`> 素材：${view.payload.sourceLabel}`, '');
        } else if (view.subtype === 'case_apply') {
          for (const option of view.payload.options || []) lines.push(`- ${option.id}. ${option.text}`);
          lines.push('');
        }
        lines.push('<details>', '<summary>答案与评分点</summary>', '');
        const answers = answerLines({ ...view, payload_json: JSON.stringify(view.payload), answer_json: JSON.stringify(view.truth) });
        if (answers.length) for (const answer of answers) lines.push(answer);
        if (view.explanation) lines.push('', view.explanation);
        if (view.subtype === 'step_order') lines.push('', '顺序全对 1.0；按相邻对给部分分，≥0.8 判过。');
        if (view.subtype === 'code_cloze') lines.push('', '每空 1 分，≥0.75 判过；只做静态判分，不执行代码。');
        if (view.subtype === 'formula_cloze') lines.push('', '分槽给分；数值相对误差 ≤1% 算对，单位缺失判错，≥0.8 判过。');
        if (view.subtype === 'bug_hunt') lines.push('', '定位 0.4 + 纠正 0.6；定位错时总分不超过 0.6。');
        if (view.subtype === 'case_apply') lines.push('', '全对 1.0；多选漏选按比例，错选不得分。');
        lines.push('', '</details>', '');
      }
    }
    return `${lines.join('\n')}\n`;
  }

  function buildReviewApkgNotes({ course, plan, questions }) {
    return questions.map((question) => {
      const view = questionView(question, null);
      const frontParts = [view.stem];
      if (view.subtype === 'step_order') {
        frontParts.push(
          '',
          ...(view.payload.steps || []).map((step) => `${step.id}. ${step.text}`)
        );
      } else if (view.subtype === 'formula_cloze') {
        frontParts.push('', String(view.payload.template || ''));
      } else if (view.subtype === 'bug_hunt') {
        frontParts.push('', ...(view.payload.lines || []).map((line) => `${line.no}. ${line.text}`));
      } else if (view.subtype === 'case_apply') {
        frontParts.push('', ...(view.payload.options || []).map((option) => `${option.id}. ${option.text}`));
      }
      const answers = answerLines(question);
      const backParts = answers.length ? answers : [];
      if (question.explanation && answers.length) backParts.push('', question.explanation);
      const guid = crypto
        .createHash('sha1')
        .update(
          `${Number(course.id)}|${Number(plan.generation) || 1}|${Number(question.id)}|${Number(question.variant_seed) || 0}`
        )
        .digest('hex')
        .slice(0, 16);
      const subtypeTag =
        view.subtype === 'step_order'
          ? 'SM::code::order'
          : view.subtype === 'code_cloze'
            ? 'SM::code::cloze'
            : `SM::practice::${view.subtype || 'unknown'}`;
      return {
        guid,
        tags: [
          'studymate',
          'practice',
          `course:${String(course.fingerprint || '').slice(0, 8)}`,
          `round:${view.roundNo}`,
          subtypeTag
        ],
        fields: {
          Front: frontParts.join('\n'),
          Back: backParts.join('\n'),
          Code: view.subtype === 'code_cloze' ? String(view.payload.template || '') : '',
          Subtype: view.subtypeLabel,
          Explanation: question.explanation || ''
        }
      };
    });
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

  async function runReview({ courseId, formats, force = false } = {}) {
    const list = normalizeFormats(formats).filter((format) => format !== 'word');
    if (!list.length) return { ok: false, scope: 'review', reason: 'no-formats' };
    const key = `review:${courseId}`;
    if (running.has(key)) return { ok: false, scope: 'review', reason: 'busy' };
    running.add(key);
    const startedAt = Date.now();
    try {
      const course = store.getCourseById(courseId);
      if (!course) return { ok: false, scope: 'review', reason: 'no-course' };
      const collected = collectReviewQuestions(courseId);
      if (!collected.ok) return { ...collected, scope: 'review' };
      if (!collected.questions.length) return { ok: false, scope: 'review', reason: 'no-review-questions' };
      const rev = reviewExportRevOf(collected.plan, collected.questions);
      if (!force && list.every((format) => reviewArtifactFresh(courseId, format, rev))) {
        return {
          ok: true,
          reused: true,
          scope: 'review',
          revision: rev,
          planId: Number(collected.plan.id),
          questionCount: collected.questions.length,
          files: Object.fromEntries(
            list.map((format) => {
              const artifact = store.getArtifact(courseId, REVIEW_EXPORT_KINDS[format]);
              return [format, { kind: REVIEW_EXPORT_KINDS[format], path: artifact.path, bytes: Number(artifact.bytes || 0) }];
            })
          ),
          warnings: [],
          stats: { questions: collected.questions.length, rounds: 0, cards: 0, seconds: Math.round((Date.now() - startedAt) / 100) / 10 }
        };
      }

      const dir = reviewDirOf(course);
      fs.mkdirSync(dir, { recursive: true });
      const form = reviewFormOf(courseId);
      const groups = new Map();
      for (const question of collected.questions) {
        const roundNo = Number(question.round_no);
        if (!groups.has(roundNo)) groups.set(roundNo, []);
        groups.get(roundNo).push(questionView(question, collected.answers.get(Number(question.id)) || null));
      }
      const groupList = [...groups.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([roundNo, items]) => ({ roundNo, items }));
      const warnings = [];
      const files = {};
      const stats = {
        questions: collected.questions.length,
        rounds: groupList.length,
        cards: 0,
        costCnY: null,
        seconds: 0
      };

      if (list.includes('markdown')) {
        const markdown = renderReviewMarkdown({ course, form, groups: groupList, generatedAt: Date.now() });
        const roundFiles = [];
        groupList.forEach((group) => {
          const file = path.join(dir, `第${group.roundNo}轮.md`);
          const body = renderReviewMarkdown({ course, form, groups: [group], generatedAt: Date.now() });
          writeFile(file, body);
          roundFiles.push({ roundNo: group.roundNo, file: path.basename(file), bytes: Buffer.byteLength(body) });
        });
        const indexBody = [
          `# ${String(course.title || '课程').replace(/_哔哩哔哩_bilibili$/i, '').trim()} · 实践复现题`,
          '',
          `> 共 ${groupList.length} 轮 / ${collected.questions.length} 题`,
          '',
          ...roundFiles.map((item) => `- [第 ${item.roundNo} 轮](${encodeURI(item.file)})`)
        ].join('\n');
        writeFile(path.join(dir, REVIEW_INDEX_FILE), `${indexBody}\n`);
        writeFile(path.join(dir, '全部.md'), markdown);
        const bytes = roundFiles.reduce((sum, item) => sum + item.bytes, 0) + Buffer.byteLength(indexBody);
        store.saveArtifact({
          courseId,
          kind: REVIEW_EXPORT_KINDS.markdown,
          path: dir,
          baseRev: rev,
          bytes,
          sha256: sha256(Buffer.from(`${rev}:${roundFiles.map((item) => item.file).join(',')}:${bytes}`))
        });
        files.markdown = {
          kind: REVIEW_EXPORT_KINDS.markdown,
          path: dir,
          indexPath: path.join(dir, REVIEW_INDEX_FILE),
          bytes,
          files: roundFiles.length
        };
      }

      if (list.includes('apkg')) {
        const notes = buildReviewApkgNotes({ course, plan: collected.plan, questions: collected.questions });
        if (!notes.length) {
          warnings.push('没有可导出的实践题，跳过 Anki 卡包');
        } else {
          const buffer = buildApkg({
            deckName: `StudyMate::实践题::${String(course.title || '课程').replace(/_哔哩哔哩_bilibili$/i, '').trim()}`,
            modelName: 'StudyMate-Practice',
            fields: REVIEW_FIELDS,
            qfmt: REVIEW_QFMT,
            afmt: REVIEW_AFMT,
            notes
          });
          const file = writeFile(path.join(dir, REVIEW_APKG_FILE), buffer);
          store.saveArtifact({
            courseId,
            kind: REVIEW_EXPORT_KINDS.apkg,
            path: file,
            baseRev: rev,
            bytes: buffer.length,
            sha256: sha256(buffer)
          });
          files.apkg = {
            kind: REVIEW_EXPORT_KINDS.apkg,
            path: file,
            bytes: buffer.length,
            cards: notes.length,
            guids: notes.map((note) => note.guid)
          };
          stats.cards = notes.length;
        }
      }

      writeFile(
        reviewManifestPathOf(course),
        JSON.stringify(
          {
            version: 'practice-export-v1',
            rev,
            planId: Number(collected.plan.id),
            planGeneration: Number(collected.plan.generation) || 1,
            generatedAt: Date.now(),
            form,
            rounds: groupList.map((group) => ({ roundNo: group.roundNo, questions: group.items.length })),
            apkg: files.apkg
              ? { file: path.basename(files.apkg.path), guids: files.apkg.guids, bytes: files.apkg.bytes }
              : null,
            markdown: files.markdown
              ? { dir: REVIEW_DIR_NAME, index: REVIEW_INDEX_FILE, files: files.markdown.files, bytes: files.markdown.bytes }
              : null
          },
          null,
          2
        )
      );
      stats.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      log('export', '实践题导出完成', {
        courseId,
        formats: list,
        questions: stats.questions,
        rounds: stats.rounds,
        cards: stats.cards
      });
      return {
        ok: true,
        reused: false,
        scope: 'review',
        revision: rev,
        planId: Number(collected.plan.id),
        questionCount: collected.questions.length,
        files,
        warnings,
        stats
      };
    } catch (err) {
      log('export', '实践题导出失败', { courseId, error: String((err && err.message) || err) });
      return { ok: false, scope: 'review', reason: 'error', error: String((err && err.message) || err) };
    } finally {
      running.delete(key);
    }
  }

  async function run({ courseId, formats, template = 'detailed', force = false, linkMode = 'wiki', scope = 'notes' } = {}) {
    if (scope === 'review') return runReview({ courseId, formats, force });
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
