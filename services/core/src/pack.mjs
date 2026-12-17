/**
 * P4 学习资料包：结构化笔记 / 学习计划 / 复习计划（Word .docx）
 * - 只用真实数据：active 知识点 + 字幕统计 + 课件页索引
 * - 笔记按知识点编排：每个知识点一个 Word 标题，时间只作为标题下的一行位置信息，不再用“第 N 段 · 时间段”做标题
 * - 幂等：知识点签名（数量:最大更新时间:格式版本）写入产物的 base_rev；
 *   签名变化或旧版 Markdown 产物会标记 stale=true，但不自动重建、不覆盖正在看的文件
 * - 落盘遵循 12.1 目录：<根>/courses/<日期_课程名_指纹>/artifacts/*.docx
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  HeadingLevel,
  ImageRun,
  PageBreak,
  PageNumber,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableOfContents,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
  convertMillimetersToTwip
} from 'docx';
import { buildSeekUrl, formatTimecode, isHttpUrl } from '@cc/shared/time';
import { EVENTS } from '@cc/shared';
import sharp from 'sharp';
import { BRAND } from './brand.mjs';
import { createNotes, linkKindLabel } from './note.mjs';

const ROOT_DIR =
  process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion');
/** 产物类型 → artifact.kind（必须是 artifact 表 CHECK 约束允许的既有值） */
export const PACK_KINDS = { notes: 'notes', plan: 'study_plan', review: 'review_plan' };
/** 导出格式 → artifact.kind（迁移 17 起允许 anki_apkg / markdown） */
export const EXPORT_KINDS = { apkg: 'anki_apkg', markdown: 'markdown' };
/** 复习题导出 → artifact.kind（迁移 22 起允许，与笔记产物分开避免 manifest 串台） */
export const REVIEW_EXPORT_KINDS = { apkg: 'review_apkg', markdown: 'review_markdown' };
export const REVIEW_EXPORT_FORMAT_REV = 'review-vexp-1';
/** 各导出格式的格式版本：进入 base_rev，格式升级会让旧产物自动 stale
 *  v2：内容开始取 kp_note 的讲解 / 例子 / 关联（笔记深度合入后） */
export const EXPORT_FORMAT_REV = { apkg: 'apkg-v2', markdown: 'md-v2' };
const FILE_NAMES = { notes: '结构化笔记.docx', plan: '学习计划.docx', review: '复习计划.docx' };
/**
 * 6：v18 起笔记带「讲解 / 例子 / 易错 / 关联 / 证据」；同时用于让旧产物自动过期。
 * 旧包不删不改，只在 status 里标 stale，用户重新生成即可拿到深度讲解。
 */
const PACK_VERSION = 6;
const FORMAT_REV = 'docx-kp-v6';
/** 每次送给模型的知识点数量（只影响分批，不影响标题结构）：深度讲解按 4 个一批 */
const KP_PER_GROUP = 4;
/** 每个知识点最多带入的转录证据条数 */
const EVIDENCE_LIMIT = 14;

/**
 * 学科模板：算法课必须写清“题目/思路/步骤/复杂度/代码/易错”，
 * 且每条结论都要挂到具体字幕片段或板书帧上；写不出证据的条目不写入。
 */
export const SUBJECT_TEMPLATES = {
  algorithm: {
    id: 'algorithm',
    title: '算法题解',
    elements: ['problem', 'idea', 'steps', 'complexity', 'code', 'pitfalls'],
    labels: {
      problem: '题目',
      idea: '思路',
      steps: '步骤',
      complexity: '复杂度',
      code: '代码',
      pitfalls: '易错点'
    }
  },
  general: {
    id: 'general',
    title: '知识点',
    elements: ['problem', 'idea', 'steps'],
    labels: { problem: '主题', idea: '要点', steps: '展开' }
  }
};

/** 按课程标题与知识点文本判定学科；算法课走六要素模板 */
export function subjectOf(course) {
  const text = `${course?.title || ''}`;
  if (/算法|递归|动态规划|数据结构|leetcode|复杂度|字符串|数组|排序|图论|二叉树|链表|哈希|栈|队列/i.test(text)) {
    return 'algorithm';
  }
  if (/数学|概率|微积分|线性代数|统计/.test(text)) return 'math';
  return 'general';
}

/** 版式模板：只控制呈现层，不改变笔记内容。 */
export const DOC_TEMPLATES = {
  concise: {
    id: 'concise',
    label: '简洁版',
    anchors: 'inline',
    cover: false,
    toc: false,
    evidenceTable: false
  },
  detailed: {
    id: 'detailed',
    label: '详细版',
    anchors: 'footnote',
    cover: true,
    toc: true,
    evidenceTable: true
  }
};
const DEFAULT_TEMPLATE = 'detailed';

function templateOf(value) {
  if (value && typeof value === 'object' && value.id) {
    return DOC_TEMPLATES[value.id] || DOC_TEMPLATES[DEFAULT_TEMPLATE];
  }
  const id = String(value || DEFAULT_TEMPLATE);
  return DOC_TEMPLATES[id] || DOC_TEMPLATES[DEFAULT_TEMPLATE];
}

/** 版式 id：导出侧在做幂等判断前就要知道 rev，不能等 collect 返回 */
export function templateIdOf(value) {
  return templateOf(value).id;
}

/** 导出产物的 rev：格式版本独立，改 Word 版式不会让 apkg / Markdown 过期 */
export function exportRevOf(sig, templateId, format) {
  return `${sig.kps}:${sig.updatedAt}:${EXPORT_FORMAT_REV[format]}:${templateId}`;
}

const FONT = { ascii: 'Segoe UI', hAnsi: 'Segoe UI', eastAsia: '微软雅黑' };
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: '微软雅黑' };
const INK = '1F2933';
const MUTED = '5B6B7A';
const ACCENT = '2F5D8A';
const LINE = 'D9E2EA';
const SOFT = 'F4F6F8';
const TABLE_HEAD = 'F2F5F7';
const ZEBRA = 'FAFBFC';
const CELL_BORDER = { style: BorderStyle.SINGLE, size: 4, color: LINE };
const CODE_BORDER = { style: BorderStyle.SINGLE, size: 4, color: LINE };
/** A4，上下 22mm、左右 20mm；版心宽 170mm */
const PAGE_SIZE = { width: convertMillimetersToTwip(210), height: convertMillimetersToTwip(297) };
const PAGE_MARGIN = {
  top: convertMillimetersToTwip(22),
  bottom: convertMillimetersToTwip(22),
  left: convertMillimetersToTwip(20),
  right: convertMillimetersToTwip(20)
};
const CONTENT_WIDTH_TWIP = convertMillimetersToTwip(170);
/** 图片最大宽高按版心回算，避免固定像素导致变形 */
const MAX_IMAGE_WIDTH_PX = 600;
const MAX_IMAGE_HEIGHT_PX = 440;
/** 单个文档最多内联多少张「代码/板书原图」，避免 docx 体积失控 */
const INLINE_BOARD_LIMIT = 10;

function pad(num, len) {
  return String(num).padStart(len, '0');
}

/** 文档统一显示 h:mm:ss（不足 1 小时补 00:），避免 18:05 被误读成「小时:分钟」。 */
export function displayTime(ms) {
  const value = formatTimecode(ms);
  if (!value || value === '—') return value || '00:00:00';
  return value.split(':').length === 2 ? `00:${value}` : value;
}

function kpRange(kp) {
  return `${displayTime(kp.startMs)}–${displayTime(kp.endMs)}`;
}

function courseTitleOf(course) {
  return String(course?.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim() || '课程';
}

/** 课程时间是否可靠：桌面客户端抓帧只能给 OCR 估算 */
export function courseReliable(course) {
  if (course?.timeReliable === false) return false;
  return course?.platform !== 'bilibili_desktop';
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 与组卷保持一致的课程目录命名（createdAt 已是毫秒；摘要取课程指纹前 12 位） */
function dirNameOf(course) {
  const title = String(course.title || '未命名课程')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 40) || '未命名课程';
  const ts = Number(course.createdAt || 0);
  const ms = ts > 1e12 ? ts : ts * 1000; // 库里既可能是秒也可能是毫秒
  const day = new Date(ms || Date.now());
  const date = `${day.getFullYear()}-${pad(day.getMonth() + 1, 2)}-${pad(day.getDate(), 2)}`;
  return `${date}_${title}_${String(course.fingerprint || '').slice(0, 12)}`;
}

/** 从模型输出里取出 JSON（容忍 ```json 围栏与前后说明） */
function parseJson(content) {
  const text = String(content || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型输出不是 JSON');
  return JSON.parse(body.slice(start, end + 1));
}

function truncateAtLine(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const nl = cut.lastIndexOf('\n');
  return (nl > limit * 0.5 ? cut.slice(0, nl) : cut) + '…';
}

/** 去掉证据编号；任何进入用户视野的文本都不能带 [t:] / [b:] / [s:]。 */
export function stripTags(text) {
  return String(text ?? '').replace(/\s*\[[tbs]:\d+\]/g, '').trim();
}

/**
 * 旧版 kp_note 可能把证据编号存成裸数字（41 而不是 t:41）：
 * 这种编号既不会被 [tbs]:\d+ 正则删掉，也进不了锚点解析，最后会以 [41][42] 落进正文。
 * 这里统一补回类型前缀；无法识别的编号返回 null，交给调用方丢弃。
 */
export function normalizeEvidenceRef(raw, kind) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/^[tbs]:\d+$/.test(value)) return value;
  if (/^\d+$/.test(value)) return `${kind === 'b' || kind === 's' ? kind : 't'}:${value}`;
  return null;
}

/**
 * 去掉内部诊断信息：DB 主键、内部模板名、要素覆盖、墨迹比例、证据编号。
 * 除 [t:]/[b:]/[s:] 外，还要兜住检索来源 [S1]、知识点 [kp:12] 与旧版裸编号 [41]，
 * 任何进入正文的文本都不能带内部码。
 */
export function sanitizeForUser(text) {
  return stripTags(text)
    .replace(/\[[Ss]\d+\]/g, '')
    .replace(/\[kp:\d+\]/g, '')
    .replace(/\[\d{1,6}\]/g, '')
    .replace(/(?<![A-Za-z0-9])[tbs]:\d+\b/g, '')
    .replace(/知识点\s*#\d+\b/g, '')
    .replace(/模板\s*(算法题解|知识点|数学题解)/g, '')
    .replace(/要素覆盖\s*\d+\s*\/\s*\d+/g, '')
    .replace(/（?\s*证据\s*[tbs]?:\d+\s*）?/g, '')
    .replace(/墨迹\s*\d+(?:\.\d+)?%/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s*·\s*(?=·|$)/g, '')
    .trim();
}

/** Word 里不需要 Markdown 标记，统一抹掉，避免正文出现 ** 与反引号 */
function plain(text) {
  return sanitizeForUser(
    String(text ?? '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
  );
}

const ANCHOR_KIND_LABEL = { transcript: '字幕', board: '板书', slide: '课件' };

/** 证据项 → 展示锚点；只在这里决定「约」和「可点击」。 */
function anchorOf(item, ctx) {
  const startMs = Number(item.startMs ?? 0);
  const endMs = Number(item.endMs ?? startMs);
  const reliable = Boolean(ctx.reliable);
  const display = reliable ? displayTime(startMs) : `约 ${displayTime(startMs)}`;
  const url =
    reliable && isHttpUrl(ctx.courseUrl)
      ? buildSeekUrl(ctx.courseUrl, startMs, ctx.durationMs)
      : null;
  return {
    key: item.id,
    ref: item.id,
    kind: item.kind === 'b' ? 'board' : item.kind === 's' ? 'slide' : 'transcript',
    startMs,
    endMs,
    display,
    quote: String(item.text || '').trim(),
    reliable,
    url
  };
}

function anchorMapOf(evidence, ctx) {
  const map = new Map();
  for (const item of evidence.items || []) map.set(item.id, anchorOf(item, ctx));
  return map;
}

/**
 * 把带 [t:] 的文本切成「文字 / 锚点组」；相邻编号合并成一组，避免一句话挂 3 个时间。
 * 同时兼容旧版裸编号 [41]：能对上 t:/s:/b: 任意锚点时按锚点渲染，对不上则当内部码丢弃。
 */
function runModelsOf(text, anchors) {
  const raw = String(text ?? '');
  const re = /\[([tbs]):(\d+)\]|\[(\d+)\]/g;
  const runs = [];
  let last = 0;
  let match;
  let previousWasAnchor = false;
  const pushText = (value) => {
    const body = plain(value);
    if (!body) return false;
    runs.push({ type: 'text', text: body });
    return true;
  };
  while ((match = re.exec(raw))) {
    if (pushText(raw.slice(last, match.index))) previousWasAnchor = false;
    const key = match[1] ? `${match[1]}:${match[2]}` : normalizeEvidenceRef(match[3], 't');
    const anchor = key
      ? anchors.get(key) || anchors.get(`s:${match[3] || ''}`) || anchors.get(`b:${match[3] || ''}`)
      : null;
    if (anchor) {
      const tail = runs[runs.length - 1];
      if (previousWasAnchor && tail && tail.type === 'anchor-group') {
        if (!tail.anchors.some((item) => item.key === anchor.key)) tail.anchors.push(anchor);
      } else {
        runs.push({ type: 'anchor-group', anchors: [anchor] });
      }
      previousWasAnchor = true;
    } else {
      // 证据已不存在（旧产物/字幕被裁剪）：静默移除编号，不把内部 ID 印给用户
      previousWasAnchor = false;
    }
    last = re.lastIndex;
  }
  pushText(raw.slice(last));
  return runs;
}

function collectAnchorModels(runs, used) {
  for (const run of runs || []) {
    if (run.type !== 'anchor-group') continue;
    for (const anchor of run.anchors) {
      if (!used.has(anchor.key)) used.set(anchor.key, anchor);
    }
  }
}

function anchorDisplaysOf(text, anchors, used) {
  const runs = runModelsOf(text, anchors);
  collectAnchorModels(runs, used);
  const out = [];
  for (const run of runs) {
    if (run.type !== 'anchor-group') continue;
    for (const anchor of run.anchors) if (!out.includes(anchor.display)) out.push(anchor.display);
  }
  return out;
}

function anchorInlineRun(anchor) {
  const options = {
    text: anchor.display,
    size: 20,
    color: anchor.url ? '0563C1' : MUTED
  };
  if (anchor.url) options.style = 'Hyperlink';
  const run = new TextRun(options);
  if (!anchor.url) return run;
  return new ExternalHyperlink({ link: anchor.url, children: [run] });
}

function anchorFootnoteRun(anchor) {
  const quote = truncateAtLine(anchor.quote, 120);
  return new FootnoteReferenceRun({
    children: [
      new Paragraph({
        spacing: { after: 0, line: 260 },
        children: [
          new TextRun({ text: `${anchor.display} · ${ANCHOR_KIND_LABEL[anchor.kind]}`, bold: true, size: 16, color: INK }),
          new TextRun({ text: quote ? `：${quote}` : '：无原文', size: 16, color: MUTED })
        ]
      })
    ]
  });
}

function renderRunModels(runs, mode, used) {
  const children = [];
  for (const run of runs || []) {
    if (run.type === 'text') {
      children.push(new TextRun({ text: run.text, size: 22 }));
      continue;
    }
    if (run.type !== 'anchor-group') continue;
    const unique = [];
    for (const anchor of run.anchors) {
      if (unique.some((item) => item.key === anchor.key)) continue;
      unique.push(anchor);
    }
    if (!unique.length) continue;
    const occurrences = unique.map((anchor) => {
      const first = !used || !used.has(anchor.key);
      if (used && !used.has(anchor.key)) used.set(anchor.key, anchor);
      return { anchor, first };
    });
    if (mode === 'footnote') {
      for (const { anchor, first } of occurrences) {
        children.push(first ? anchorFootnoteRun(anchor) : anchorInlineRun(anchor));
      }
    } else {
      unique.forEach((anchor, index) => {
        if (index) children.push(new TextRun({ text: ' / ', size: 18, color: MUTED }));
        children.push(anchorInlineRun(anchor));
      });
    }
  }
  return children;
}

function anchoredBullet(text, anchors, mode, used, boldPrefix) {
  const children = [];
  if (boldPrefix) children.push(new TextRun({ text: `${plain(boldPrefix)}：`, bold: true, size: 22 }));
  children.push(...renderRunModels(runModelsOf(text, anchors), mode, used));
  return new Paragraph({ children, bullet: { level: 0 }, spacing: { after: 80, line: 340 } });
}

function para(text, opts = {}) {
  const runOptions = {
    text: plain(text),
    bold: opts.bold,
    size: opts.size || 22,
    italics: opts.italics
  };
  if (opts.color) runOptions.color = opts.color;
  if (opts.font) runOptions.font = opts.font;
  return new Paragraph({
    spacing: opts.spacing,
    alignment: opts.alignment,
    children: [new TextRun(runOptions)]
  });
}

function cellOf(text, bold, width, header = false, zebra = false) {
  const cellOptions = {
    width: { size: width, type: WidthType.DXA },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 90, bottom: 90, left: 120, right: 120 },
    children: [
      new Paragraph({
        spacing: { before: 0, after: 0, line: 300 },
        children: [new TextRun(header ? { text: plain(text), bold, size: 19, color: INK } : { text: plain(text), bold, size: 19 })]
      })
    ]
  };
  if (header) cellOptions.shading = { fill: TABLE_HEAD };
  else if (zebra) cellOptions.shading = { fill: ZEBRA };
  return new TableCell(cellOptions);
}

function fitWidths(widths) {
  const list = widths && widths.length ? widths.map((n) => Math.max(1, Number(n) || 1)) : null;
  if (!list) return null;
  const sum = list.reduce((a, b) => a + b, 0);
  return list.map((n) => Math.floor((n * CONTENT_WIDTH_TWIP) / sum));
}

function tableOf(headers, rows, widths) {
  const columns = fitWidths(widths) || fitWidths(headers.map((_, index) => (index === 0 ? 10 : 30)));
  return new Table({
    width: { size: CONTENT_WIDTH_TWIP, type: WidthType.DXA },
    columnWidths: columns,
    layout: TableLayoutType.FIXED,
    borders: {
      top: CELL_BORDER,
      bottom: CELL_BORDER,
      left: CELL_BORDER,
      right: CELL_BORDER,
      insideHorizontal: CELL_BORDER,
      insideVertical: CELL_BORDER
    },
    rows: [
      new TableRow({
        tableHeader: true,
        cantSplit: true,
        children: headers.map((h, index) => cellOf(h, true, columns[index], true))
      }),
      ...rows.map(
        (row, rowIndex) =>
          new TableRow({
            cantSplit: true,
            children: row.map((cell, index) => cellOf(cell, false, columns[index], false, rowIndex % 2 === 1))
          })
      )
    ]
  });
}

function codeLines(text) {
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\u3000/g, '  ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const out = [];
  let blank = 0;
  for (const line of lines) {
    if (!line.trim()) {
      blank += 1;
      if (blank > 1) continue;
    } else {
      blank = 0;
    }
    out.push(
      new Paragraph({
        spacing: { before: 0, after: 0, line: 240 },
        children: [new TextRun({ text: line || ' ', font: MONO, size: 18, color: INK })]
      })
    );
  }
  return out.length ? out : [new Paragraph({ children: [new TextRun({ text: ' ', font: MONO, size: 18 })] })];
}

/** 代码块：整块浅底 + 边框，不再逐行底纹（逐行会在行间留下白缝）。 */
function codeBlock(text) {
  return new Table({
    width: { size: CONTENT_WIDTH_TWIP, type: WidthType.DXA },
    columnWidths: [CONTENT_WIDTH_TWIP],
    layout: TableLayoutType.FIXED,
    borders: {
      top: CODE_BORDER,
      bottom: CODE_BORDER,
      left: CODE_BORDER,
      right: CODE_BORDER,
      insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'auto' },
      insideVertical: { style: BorderStyle.NONE, size: 0, color: 'auto' }
    },
    rows: [
      new TableRow({
        cantSplit: false,
        children: [
          new TableCell({
            shading: { fill: SOFT },
            margins: { top: 140, bottom: 140, left: 200, right: 200 },
            children: codeLines(text)
          })
        ]
      })
    ]
  });
}

/** 板书 OCR 是否像代码：OCR 会插空格，先去掉空白再匹配关键词 */
export function codeLikeOcr(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (s.length < 16) return false;
  return /(publicstatic|class[A-Za-z_]|void[A-Za-z_]|return[;A-Za-z(]|for\(|while\(|if\(|function[A-Za-z_]|def[A-Za-z_]|import[A-Za-z_]|package[A-Za-z_]|int[A-Za-z_]|String\[|char\[|System\.out|console\.log|\{|\}|;)/.test(
    s
  );
}

/** 按版心回算图片尺寸：等比缩放，不拉伸；图注不带内部编号。 */
async function imageBlockOf(board, { caption } = {}) {
  const abs = board?.imagePath && fs.existsSync(board.imagePath) ? board.imagePath : null;
  if (!abs) return null;
  try {
    // 按版心需要缩放后再嵌入，避免把 1920px 原图整张塞进 docx
    const resized = await sharp(abs)
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer({ resolveWithObject: true });
    const sourceWidth = resized.info.width || Number(board.width) || 1280;
    const sourceHeight = resized.info.height || Number(board.height) || 720;
    let width = MAX_IMAGE_WIDTH_PX;
    let height = Math.round((width * sourceHeight) / sourceWidth);
    if (height > MAX_IMAGE_HEIGHT_PX) {
      height = MAX_IMAGE_HEIGHT_PX;
      width = Math.round((height * sourceWidth) / sourceHeight);
    }
    return {
      type: 'image',
      data: resized.data,
      width,
      height,
      caption: caption || `板书 · ${displayTime(board.firstMs)}–${displayTime(board.lastMs)}`
    };
  } catch {
    return null;
  }
}

function headingParagraph(text, level = 2) {
  return new Paragraph({
    text: plain(text),
    heading: level === 1 ? HeadingLevel.HEADING_1 : level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2,
    keepNext: true
  });
}

function renderBlocks(blocks, { template } = {}) {
  const mode = template?.anchors === 'footnote' ? 'footnote' : 'inline';
  const rendered = new Map();
  const out = [];
  for (const b of blocks) {
    if (b.type === 'intro') {
      out.push(
        new Paragraph({
          spacing: { after: 200, line: 320 },
          children: [new TextRun({ text: plain(b.text), color: MUTED, size: 19 })]
        })
      );
    } else if (b.type === 'heading') {
      out.push(headingParagraph(b.text, b.level));
    } else if (b.type === 'meta') {
      out.push(
        new Paragraph({
          spacing: { after: 140, line: 300 },
          children: [new TextRun({ text: plain(b.text), color: MUTED, size: 18 })]
        })
      );
    } else if (b.type === 'label') {
      out.push(
        new Paragraph({
          keepNext: true,
          spacing: { before: 200, after: 80 },
          children: [new TextRun({ text: plain(b.text), bold: true, size: 22, color: ACCENT })]
        })
      );
    } else if (b.type === 'paragraph') {
      if (b.runs) {
        out.push(
          new Paragraph({
            spacing: { after: 140, line: 360 },
            children: renderRunModels(b.runs, mode, rendered)
          })
        );
      } else {
        out.push(para(b.text, { spacing: { after: 140, line: 360 } }));
      }
    } else if (b.type === 'bullets') {
      for (const item of b.items || []) {
        if (item && item.runs) {
          out.push(
            new Paragraph({
              bullet: { level: 0 },
              spacing: { after: 80, line: 340 },
              children: renderRunModels(item.runs, mode, rendered)
            })
          );
        } else {
          out.push(
            new Paragraph({
              bullet: { level: 0 },
              spacing: { after: 80, line: 340 },
              children: [new TextRun({ text: plain(item), size: 22 })]
            })
          );
        }
      }
    } else if (b.type === 'kv') {
      for (const item of b.items || []) {
        if (item && item.runs) {
          const children = [];
          if (item.name) children.push(new TextRun({ text: `${plain(item.name)}：`, bold: true, size: 22 }));
          children.push(...renderRunModels(item.runs, mode, rendered));
          out.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: 80, line: 340 }, children }));
        } else {
          out.push(anchoredBullet(item?.explain || '', new Map(), mode, undefined, item?.name));
        }
      }
    } else if (b.type === 'code') {
      out.push(codeBlock(b.text));
      out.push(new Paragraph({ spacing: { after: 120 } }));
    } else if (b.type === 'table') {
      out.push(tableOf(b.headers, b.rows, b.widths));
      out.push(new Paragraph({ spacing: { after: 120 } }));
    } else if (b.type === 'image') {
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: true,
          spacing: { before: 140, after: 40 },
          children: [
            new ImageRun({
              type: 'png',
              data: b.data,
              transformation: { width: b.width || MAX_IMAGE_WIDTH_PX, height: b.height || 315 },
              altText: { name: b.caption || '板书', description: b.caption || '课程板书截图', title: b.caption || '板书' }
            })
          ]
        })
      );
      if (b.caption) {
        out.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 160, line: 280 },
            children: [new TextRun({ text: plain(b.caption), color: MUTED, size: 17 })]
          })
        );
      }
    } else if (b.type === 'pageBreak') {
      out.push(new Paragraph({ children: [new PageBreak()] }));
    } else if (b.type === 'spacer') {
      out.push(new Paragraph({ spacing: { after: 120 } }));
    }
  }
  return out;
}

function docStyles() {
  return {
    default: {
      document: {
        run: { font: FONT, size: 22, color: INK },
        paragraph: { spacing: { line: 360, after: 120 } }
      },
      title: {
        run: { font: FONT, size: 44, bold: true, color: INK },
        paragraph: { spacing: { before: 2200, after: 240 }, alignment: AlignmentType.CENTER }
      },
      heading1: {
        run: { font: FONT, size: 32, bold: true, color: INK },
        paragraph: { spacing: { before: 360, after: 180 }, keepNext: true }
      },
      heading2: {
        run: { font: FONT, size: 28, bold: true, color: INK },
        paragraph: { spacing: { before: 300, after: 120 }, keepNext: true }
      },
      heading3: {
        run: { font: FONT, size: 23, bold: true, color: ACCENT },
        paragraph: { spacing: { before: 220, after: 80 }, keepNext: true }
      },
      caption: {
        run: { font: FONT, size: 17, color: MUTED },
        paragraph: { spacing: { after: 120 } }
      }
    },
    characterStyles: [
      {
        id: 'Hyperlink',
        name: 'Hyperlink',
        run: { color: '0563C1', underline: { type: UnderlineType.SINGLE } }
      }
    ]
  };
}

function headerOf(title) {
  return new Header({
    children: [
      new Paragraph({
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE, space: 4 } },
        spacing: { after: 0, line: 240 },
        children: [
          new TextRun({ text: truncateAtLine(plain(title), 36) || '学习资料', bold: true, size: 17, color: MUTED }),
          new TextRun({ text: `    ${BRAND} · 学习资料`, size: 16, color: MUTED })
        ]
      })
    ]
  });
}

function footerOf(generatedAt) {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, line: 240 },
        children: [
          new TextRun({ text: `生成于 ${new Date(generatedAt).toLocaleString('zh-CN')}    `, size: 16, color: MUTED }),
          new TextRun({
            children: ['第 ', PageNumber.CURRENT, ' 页 / 共 ', PageNumber.TOTAL_PAGES, ' 页'],
            size: 16,
            color: MUTED
          })
        ]
      })
    ]
  });
}

function coverOf(model) {
  const meta = model.meta || {};
  const generatedAt = Number(meta.generatedAt || Date.now());
  return [
    new Paragraph({ text: '', spacing: { before: 1600 } }),
    new Paragraph({ style: 'Title', text: plain(model.title || '学习资料') }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 1800 },
      children: [
        new TextRun({
          text: `${meta.kpCount || 0} 个知识点 · 课程时长 ${displayTime(meta.durationMs || 0)}`,
          size: 22,
          color: MUTED
        })
      ]
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: `生成于 ${new Date(generatedAt).toLocaleString('zh-CN')}`, size: 20, color: MUTED })]
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 2400 },
      children: [new TextRun({ text: `${BRAND} · 本机生成，仅供本人学习`, size: 20, color: MUTED })]
    }),
    new Paragraph({ children: [new PageBreak()] })
  ];
}

async function toDocx(model) {
  const template = templateOf(model.template);
  const meta = model.meta || {};
  const generatedAt = Number(meta.generatedAt || Date.now());
  const title = plain(model.title || meta.courseTitle || '学习资料');
  const headerTitle = meta.courseTitle || title;
  const children = [];
  if (template.cover) {
    children.push(...coverOf({ ...model, title }));
  } else {
    children.push(new Paragraph({ text: title, heading: HeadingLevel.HEADING_1, spacing: { after: 240 } }));
  }
  if (template.toc) {
    children.push(
      new Paragraph({
        spacing: { before: 0, after: 160 },
        children: [new TextRun({ text: '目录', bold: true, size: 30, color: INK })]
      })
    );
    children.push(
      new TableOfContents('目录', {
        hyperlink: true,
        headingStyleRange: '1-2',
        beginDirty: true
      })
    );
    children.push(new Paragraph({ children: [new PageBreak()] }));
  }
  children.push(...renderBlocks(model.blocks, { template }));

  const doc = new Document({
    creator: BRAND,
    title,
    subject: headerTitle,
    description: `由 ${BRAND} 在本机生成的学习资料；数据未上传。`,
    keywords: '学习笔记, 课程复习, StudyMate',
    lastModifiedBy: BRAND,
    revision: 1,
    features: { updateFields: template.toc },
    styles: docStyles(),
    sections: [
      {
        properties: {
          page: {
            size: PAGE_SIZE,
            margin: {
              ...PAGE_MARGIN,
              header: convertMillimetersToTwip(10),
              footer: convertMillimetersToTwip(10)
            }
          },
          titlePage: template.cover
        },
        headers: template.cover
          ? { default: headerOf(headerTitle), first: new Header({ children: [new Paragraph({ text: '' })] }) }
          : { default: headerOf(headerTitle) },
        footers: template.cover
          ? { default: footerOf(generatedAt), first: new Footer({ children: [new Paragraph({ text: '' })] }) }
          : { default: footerOf(generatedAt) },
        children
      }
    ]
  });
  return Packer.toBuffer(doc);
}

function modelChars(model) {
  let n = 0;
  const countRuns = (runs) => {
    for (const run of runs || []) if (run.type === 'text') n += String(run.text || '').length;
  };
  for (const b of model.blocks) {
    if (b.text) n += String(b.text).length;
    countRuns(b.runs);
    if (b.items) {
      for (const item of b.items) {
        if (typeof item === 'string') {
          n += item.length;
          continue;
        }
        n += (item.name || '').length + (item.explain || '').length;
        countRuns(item.runs);
      }
    }
    if (b.rows) for (const row of b.rows) for (const cell of row) n += String(cell).length;
  }
  return n;
}

export function createPack({ store, llm, log = () => {}, emit = () => {} }) {
  const running = new Set();
  const notes = createNotes({ store, llm, log, emit });

  function courseOf(courseId) {
    return store.getCourseById(courseId);
  }

  function dirsOf(course) {
    const dir = path.join(ROOT_DIR, 'courses', dirNameOf(course));
    return {
      dir,
      artifacts: path.join(dir, 'artifacts'),
      data: path.join(dir, 'artifacts', 'pack.data.json')
    };
  }

  /** 知识点签名：任何新增/更新/格式升级都会改变 rev */
  function signature(courseId) {
    const row = store.db
      .prepare(
        "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM knowledge_point WHERE course_id = ? AND state = 'active'"
      )
      .get(courseId);
    const kps = Number(row.n || 0);
    const updatedAt = Number(row.t || 0);
    return { kps, updatedAt, rev: `${kps}:${updatedAt}:${FORMAT_REV}` };
  }

  function artifactRev(sig, layout) {
    return `${sig.rev}:${layout.id}`;
  }

  function activeKps(courseId) {
    return store
      .listKnowledgePoints(courseId)
      .filter((kp) => kp.state === 'active')
      .sort((a, b) => a.startMs - b.startMs);
  }

  /** 只用于分批调用模型，不再生成“第 N 段”标题 */
  function groupsOf(kps) {
    const groups = [];
    for (let i = 0; i < kps.length; i += KP_PER_GROUP) {
      const slice = kps.slice(i, i + KP_PER_GROUP);
      const fromMs = slice[0].startMs;
      const toMs = slice.reduce((max, kp) => Math.max(max, kp.endMs), slice[0].endMs);
      groups.push({
        index: groups.length + 1,
        kps: slice,
        fromMs,
        toMs,
        range: `${displayTime(fromMs)}–${displayTime(toMs)}`
      });
    }
    return groups;
  }

  function kpInput(kp) {
    return {
      id: kp.id,
      title: kp.title,
      time: kpRange(kp),
      summary: kp.summary,
      points: (kp.points || []).slice(0, 8)
    };
  }

  // ── 证据（字幕片段 / 板书帧）────────────────────────────────────────
  function bigramSet(text) {
    const s = String(text || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
    const set = new Set();
    for (let i = 0; i + 1 < s.length; i += 1) set.add(s.slice(i, i + 2));
    return set;
  }

  function overlap(a, b) {
    const A = bigramSet(a);
    const B = bigramSet(b);
    if (!A.size || !B.size) return 0;
    let n = 0;
    for (const x of A) if (B.has(x)) n += 1;
    return n / Math.min(A.size, B.size);
  }

  /**
   * 取一个知识点时间范围内的全部证据：
   *   t:字幕片段 id，b:板书帧 segment_no
   * 字幕过多时按与知识点文本的重合度取前 N 条，避免 prompt 膨胀。
   */
  function evidenceOf(courseId, kp) {
    const segments = (store.allTranscript ? store.allTranscript(courseId) : [])
      .filter((s) => s.endMs >= kp.startMs - 1500 && s.startMs <= kp.endMs + 1500)
      .map((s) => ({
        id: `t:${s.id}`,
        kind: 't',
        startMs: Number(s.startMs || 0),
        endMs: Number(s.endMs || s.startMs || 0),
        time: displayTime(s.startMs),
        text: String(s.text || '')
      }))
      .filter((s) => s.text.trim());
    const anchor = `${kp.title} ${kp.summary || ''} ${(kp.points || []).join(' ')}`;
    if (segments.length > EVIDENCE_LIMIT) {
      const bonus = (text) => {
        let b = 0;
        if (/(O\s*\(|(时间|空间)[^。；;]{0,6}(复杂度|复[衍杂朵]杂?|压缩|优化))/.test(text)) b += 1.2;
        if (/(dp\[|public\s+static|for\s*\(|if\s*\(|return\s+|int\s+\w+\s*[=;])/.test(text)) b += 1.0;
        if (/(注意|易错|不要|不能|边界|越界|溢出)/.test(text)) b += 0.4;
        return b;
      };
      segments.sort((a, b) => overlap(anchor, b.text) + bonus(b.text) - (overlap(anchor, a.text) + bonus(a.text)));
      segments.length = EVIDENCE_LIMIT;
    }
    const boards = (store.listBoardFrames ? store.listBoardFrames(courseId) : [])
      .filter((b) => b.lastMs >= kp.startMs - 3000 && b.firstMs <= kp.endMs + 3000)
      .map((b) => ({
        id: `b:${b.segmentNo}`,
        kind: 'b',
        startMs: Number(b.firstMs || 0),
        endMs: Number(b.lastMs || b.firstMs || 0),
        time: displayTime(b.firstMs),
        text: String(b.ocrText || ''),
        imagePath: b.imagePath
      }));
    return {
      items: [...segments, ...boards],
      segments,
      boards,
      valid: new Set([...segments, ...boards].map((i) => i.id))
    };
  }

  /** 把一句话挂到最相关的证据上；没有任何证据时返回 null（该条不写） */
  function attachEvidence(text, evidence) {
    const body = String(text || '').trim();
    if (!body || !evidence.items.length) return null;
    let best = null;
    for (const item of evidence.items) {
      const score = overlap(body, item.text) + (item.kind === 'b' ? 0.05 : 0);
      if (!best || score > best.score) best = { item, score };
    }
    if (!best) return null;
    return `${body} [${best.item.id}]`;
  }

  /** 代码是否疑似直接抄自板书 OCR：OCR 有识别误差，抄进 Word 必然乱码，一律拒绝 */
  function looksLikeBoardOcr(text, evidence) {
    if (!evidence.boards.length) return false;
    const probe = String(text || '').slice(0, 800);
    if (probe.length < 12) return false;
    return evidence.boards.some((b) => b.text && b.text.length > 40 && overlap(probe, b.text) >= 0.6);
  }

  function extractComplexity(evidence) {
    // 复杂度只能来自字幕原话；板书 OCR 的方括号/括号经常被识别错，不能当结论
    for (const item of evidence.segments) {
      // ASR 常把“时间复杂度”识别成“时间复衍复杂/时间复杂”等，按上下文修正术语后仍以原句为证据
      const m = item.text.match(
        /(O\s*\([^)]{1,24}\)|(时间|空间)[^。；;]{0,6}(复杂度|复[衍杂朵]杂?|压缩|优化)[^。；;]{0,24})/
      );
      if (m) return `${m[1].trim()}（按字幕原话）[${item.id}]`;
    }
    return null;
  }

  function extractCode(evidence) {
    // 只认字幕原话；板书/课件 OCR 文本识别误差极大（字符间被插空格、标识符被认错），
    // 直接写进 Word 就是乱码。OCR 只作为「板书原图」证据，不再转写成代码。
    for (const item of evidence.segments) {
      const text = String(item.text || '');
      if (!text) continue;
      const codeLike = /(dp\[|public\s+static|for\s*\(|if\s*\(|return\s+|int\s+\w+\s*[=;]|f\s*\(\s*i\s*\))/.test(text);
      if (codeLike) return `${text.slice(0, 600)} [${item.id}]`;
    }
    return null;
  }

  function extractPitfalls(evidence) {
    // 易错点同样只取字幕：OCR 里的“注意/边界”常是页面垃圾文字
    const out = [];
    for (const item of evidence.segments) {
      const text = String(item.text || '');
      const hit = text.match(/(注意[^。；;]{0,60}|易错[^。；;]{0,60}|不要[^。；;]{0,60}|不能[^。；;]{0,60}|边界[^。；;]{0,60}|越界[^。；;]{0,40}|溢出[^。；;]{0,40})/);
      if (hit) out.push(`${hit[1].trim()} [${item.id}]`);
      if (out.length >= 3) break;
    }
    return out;
  }

  /** 无模型/模型漏项时的确定性兜底：只写有证据的要素 */
  function deterministicSection(kp, evidence, subject) {
    const problem = attachEvidence(kp.title, evidence);
    const idea = attachEvidence(kp.summary || '', evidence);
    const steps = (kp.points || []).map((p) => attachEvidence(p, evidence)).filter(Boolean).slice(0, 6);
    const section = { problem, idea, steps, complexity: null, code: null, pitfalls: [] };
    if (subject === 'algorithm') {
      section.complexity = extractComplexity(evidence);
      section.code = extractCode(evidence);
      section.pitfalls = extractPitfalls(evidence);
    }
    return section;
  }

  function tagsOf(text) {
    return [...String(text || '').matchAll(/\[([tb]):(\d+)\]/g)].map((m) => `${m[1]}:${m[2]}`);
  }

  /** 只保留挂了真实证据的条目；返回清洗后的 section */
  function validateSection(hit, kp, evidence, subject) {
    const template = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES.general;
    const clean = (value, el) => {
      if (!value) return null;
      const text = String(value).trim();
      const tags = tagsOf(text);
      if (!tags.length) return null;
      if (!tags.some((t) => evidence.valid.has(t))) return null;
      if (el === 'code') {
        // 板书/课件 OCR 不是可信代码来源：带 b: 编号或与 OCR 原文高度重合，一律丢弃，
        // 改由「代码见板书原图」呈现，避免 Word 里出现乱码代码。
        if (tags.some((t) => t.startsWith('b:'))) return null;
        if (looksLikeBoardOcr(text, evidence)) return null;
      }
      return text;
    };
    const section = {};
    for (const el of template.elements) {
      const raw = hit?.[el];
      if (el === 'steps' || el === 'pitfalls') {
        section[el] = (Array.isArray(raw) ? raw : [])
          .map((v) => clean(v, el))
          .filter(Boolean)
          .slice(0, 6);
      } else {
        section[el] = clean(raw, el);
      }
    }
    // 模型漏掉的要素用确定性兜底补齐（同样只写有证据的）
    const fallback = deterministicSection(kp, evidence, subject);
    for (const el of template.elements) {
      const missing = el === 'steps' || el === 'pitfalls'
        ? !(section[el] && section[el].length)
        : !section[el];
      if (missing && fallback[el] && (!Array.isArray(fallback[el]) || fallback[el].length)) {
        section[el] = fallback[el];
      }
    }
    // 兜底补齐后仍要复核代码来源，杜绝 OCR 文本混入
    if (section.code) {
      const tags = tagsOf(section.code);
      if (tags.some((t) => t.startsWith('b:')) || looksLikeBoardOcr(section.code, evidence)) section.code = null;
    }
    return section;
  }

  /** 笔记要素覆盖率：每个知识点命中了模板中的几个要素 */
  function coverageOf(sections, kps, subject) {
    const template = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES.general;
    const per = [];
    for (const kp of kps) {
      const sec = sections.get(kp.id) || {};
      const hit = template.elements.filter((el) => {
        const v = sec[el];
        return Array.isArray(v) ? v.length > 0 : Boolean(v);
      });
      const bullets = [];
      for (const el of template.elements) {
        const v = sec[el];
        if (Array.isArray(v)) bullets.push(...v);
        else if (v) bullets.push(v);
      }
      const tagged = bullets.filter((b) => tagsOf(b).some((t) => t)).length;
      per.push({
        kpId: kp.id,
        elements: hit,
        coverage: hit.length / template.elements.length,
        bullets: bullets.length,
        tagged,
        evidenceRate: bullets.length ? tagged / bullets.length : 0
      });
    }
    const avg = per.length ? per.reduce((n, p) => n + p.coverage, 0) / per.length : 0;
    const bullets = per.reduce((n, p) => n + p.bullets, 0);
    const tagged = per.reduce((n, p) => n + p.tagged, 0);
    return {
      subject,
      template: template.elements,
      kps: per.length,
      elementCoverage: Math.round(avg * 1000) / 1000,
      bullets,
      tagged,
      evidenceRate: bullets ? Math.round((tagged / bullets) * 1000) / 1000 : 0,
      per
    };
  }

  /** 板书配图：从磁盘读 PNG，带时间与 segment 编号 */
  async function boardImageBlocks(courseId, usedSegs = new Set()) {
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    if (!boards.length) return [];
    const blocks = [{ type: 'heading', level: 2, text: '板书与代码配图' }];
    for (const b of boards.slice(0, 24)) {
      if (usedSegs.has(Number(b.segmentNo))) continue; // 已作为代码原图内联，避免重复占版面
      const block = await imageBlockOf(b, {
        caption: `板书 · ${displayTime(b.firstMs)}–${displayTime(b.lastMs)}`
      });
      if (block) blocks.push(block);
    }
    return blocks.length > 1 ? blocks : [];
  }

  /**
   * 为没有可信代码的知识点挑一张板书原图（按墨迹量优先），
   * 返回 kpId → 图片块；跳过的 segment 记入 usedSegs，末尾配图区不再重复。
   */
  async function inlineBoardImages(courseId, kps, usedSegs = new Set()) {
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    const map = new Map();
    if (!boards.length) return map;
    let count = 0;
    for (const kp of kps) {
      if (count >= INLINE_BOARD_LIMIT) break;
      const hit = boards
        .filter((b) => {
          if (b.lastMs < kp.startMs - 3000 || b.firstMs > kp.endMs + 3000 || !b.imagePath) return false;
          // inkScore 是暗像素占比：接近 1 说明是黑屏/片头，不能当代码图
          const ink = Number(b.inkScore);
          if (Number.isFinite(ink) && (ink > 0.6 || ink < 0.01)) return false;
          return codeLikeOcr(b.ocrText); // 只挑看起来真是代码的板书
        })
        .sort((a, b) => Number(a.inkScore || 0) - Number(b.inkScore || 0))[0]; // 亮一点、内容多的优先
      if (!hit || usedSegs.has(Number(hit.segmentNo))) continue;
      const block = await imageBlockOf(hit);
      if (!block) continue;
      usedSegs.add(Number(hit.segmentNo));
      map.set(kp.id, {
        data: block.data,
        width: block.width,
        height: block.height,
        seg: hit.segmentNo,
        range: `${displayTime(hit.firstMs)}–${displayTime(hit.lastMs)}`
      });
      count += 1;
    }
    return map;
  }

  async function llmJson(system, user, maxTokens = 2200) {
    const res = await llm.jsonChat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      maxTokens,
      temperature: 0.3
    });
    return parseJson(res.content);
  }

  function writeArtifactBuffer(artifactsDir, kind, buffer) {
    fs.mkdirSync(artifactsDir, { recursive: true });
    let file = path.join(artifactsDir, FILE_NAMES[kind]);
    try {
      fs.writeFileSync(file, buffer);
    } catch (err) {
      // 文件正被 Word 打开时改写到带时间戳的副本，绝不覆盖用户正在看的内容
      if (!err || err.code !== 'EBUSY') throw err;
      const ext = path.extname(FILE_NAMES[kind]);
      const base = path.basename(FILE_NAMES[kind], ext);
      file = path.join(artifactsDir, `${base}_${Math.floor(Date.now() / 1000)}${ext}`);
      fs.writeFileSync(file, buffer);
    }
    return file;
  }

  function notesSystemPrompt(subject) {
    if (subject === 'algorithm') {
      return `你是算法课笔记整理助手。只根据用户给出的知识点与证据整理，不得编造。
每条结论必须在句末挂至少一个证据编号，编号只能来自输入 evidence 的 id（形如 [t:123] 或 [b:4]，kind=t 是字幕原话，kind=b 是板书 OCR）。
输出严格 JSON：
{"sections":[{"kpId":1,"problem":"题目描述 [t:...]","idea":"一句话思路 [t:...]","steps":["解题步骤 [t:...]"],"complexity":"时间复杂度 O(...)、空间复杂度 O(...) [t:...]","code":"关键代码，纯文本 [t:...]","pitfalls":["易错点 [t:...]"]}]}
要求：
1. sections 必须覆盖输入的每一个知识点，kpId 原样返回；
2. 没有证据支撑的字段直接省略或给空数组，不要编造代码、复杂度或题目；
3. code 只能取自 kind=t 的字幕原话；禁止把 kind=b 的板书 OCR 文本转写成代码——OCR 字符间常被插入空格、标识符会被认错（如 str1→strl），写进 Word 就是乱码。板书代码由文档自动插入板书原图呈现；
4. 这门课的字幕可能有口误/重复字（如“时间复衍复杂”），可按上下文修正术语，但结论仍必须挂原句证据编号。`;
    }
    return `你是课程笔记整理助手。只根据用户给出的知识点与证据整理，不得编造。
每条结论必须在句末挂证据编号（形如 [t:123] 或 [b:4]）。
输出严格 JSON：
{"sections":[{"kpId":1,"problem":"主题 [t:...]","idea":"一句话概述 [t:...]","steps":["要点 [t:...]"]}]}
sections 必须覆盖输入的每一个知识点；没有证据的字段省略或给空数组。`;
  }

  /** 笔记结构：目录 + 每个知识点一个标题；时间锚点在正文内联或脚注/文末证据表 */
  function notesModel(course, kps, sections, meta, extra = {}) {
    const subject = extra.subject || 'general';
    const subjectTemplate = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES.general;
    const layout = templateOf(extra.layout || extra.template);
    const usedAnchors = new Map();
    const blocks = [
      {
        type: 'intro',
        text: `生成于 ${new Date(meta.generatedAt || Date.now()).toLocaleString('zh-CN')}；共 ${meta.kpCount} 个知识点 / ${meta.slideCount} 页课件 / ${meta.boardCount || 0} 段板书 / 课程时长 ${displayTime(meta.durationMs)}。按${subjectTemplate.title}编排；时间与原文证据均可回溯。`
      }
    ];
    // 详细版用 Word 目录域列出知识点；简洁版用一张轻量目录表，避免重复两套目录
    if (!layout.toc) {
      blocks.push({ type: 'heading', level: 2, text: '知识点目录' });
      blocks.push({
        type: 'table',
        headers: ['序号', '知识点', '视频位置'],
        widths: [900, 5300, 3400],
        rows: kps.map((kp, i) => [pad(i + 1, 2), kp.title, kpRange(kp)])
      });
    }

    for (const kp of kps) {
      const sec = sections.get(kp.id) || {};
      const anchors = extra.anchorsByKp?.get(kp.id) || new Map();
      blocks.push({ type: 'heading', level: 2, text: `${pad(kp.seq ?? kp.id, 2)} ${kp.title}` });
      blocks.push({ type: 'meta', text: `视频位置 ${kpRange(kp)} · 第 ${pad(kp.seq ?? kp.id, 2)} 节` });
      if (layout.id === 'detailed') {
        // 详细版：一句话 → 讲解 → 例子 → 易错 → 关联 → 证据；空态必须写出来，避免用户以为漏了
        const lead = String(kp.summary || (kp.points || [])[0] || '').trim();
        if (lead) {
          const runs = runModelsOf(lead, anchors);
          collectAnchorModels(runs, usedAnchors);
          blocks.push({ type: 'paragraph', runs });
        }
        blocks.push({ type: 'label', text: '讲解' });
        if (String(sec.explanation || '').trim()) {
          const runs = runModelsOf(sec.explanation, anchors);
          collectAnchorModels(runs, usedAnchors);
          blocks.push({ type: 'paragraph', runs });
        } else {
          blocks.push({ type: 'meta', text: '讲解未生成（未配置模型或调用失败），重新生成可获得讲解。' });
        }
        blocks.push({ type: 'label', text: '例子' });
        if (sec.example) {
          if (sec.exampleKind === 'code') {
            blocks.push({ type: 'code', text: stripTags(sec.example) });
          } else {
            const runs = runModelsOf(sec.example, anchors);
            collectAnchorModels(runs, usedAnchors);
            blocks.push({ type: 'paragraph', runs });
          }
        } else {
          blocks.push({ type: 'meta', text: '本节未给例题（课程材料里没有例题 / 代码 / 公式）' });
        }
        blocks.push({ type: 'label', text: '易错' });
        if ((sec.pitfalls || []).length) {
          blocks.push({
            type: 'bullets',
            items: sec.pitfalls.map((item) => {
              const runs = runModelsOf(item, anchors);
              collectAnchorModels(runs, usedAnchors);
              return { runs };
            })
          });
        } else {
          blocks.push({ type: 'meta', text: '未发现明确的易错提示' });
        }
        blocks.push({ type: 'label', text: '关联' });
        if ((sec.links || []).length) {
          blocks.push({
            type: 'bullets',
            items: sec.links.map((link) => ({
              runs: [
                {
                  type: 'text',
                  text: `${linkKindLabel(link.kind)}：${link.title}${link.range ? `（${link.range}）` : ''} —— ${link.reason}`
                }
              ]
            }))
          });
        } else {
          blocks.push({ type: 'meta', text: '暂无关联知识点' });
        }
        if ((sec.evidence || []).length) {
          blocks.push({ type: 'label', text: '证据' });
          blocks.push({
            type: 'bullets',
            items: sec.evidence.map((row) => ({
              runs: [
                {
                  type: 'text',
                  text: `${displayTime(row.startMs)} · ${ANCHOR_KIND_LABEL[row.kind === 'b' ? 'board' : row.kind === 's' ? 'slide' : 'transcript']}：${
                    truncateAtLine(row.text || '—', 80)
                  }`
                }
              ]
            }))
          });
        }
        // 算法课保留「复杂度 / 代码」两段；代码只认字幕原话，取不到就插板书原图
        if (subjectTemplate.id === 'algorithm') {
          if (sec.complexity) {
            blocks.push({ type: 'label', text: subjectTemplate.labels.complexity });
            const runs = runModelsOf(sec.complexity, anchors);
            collectAnchorModels(runs, usedAnchors);
            blocks.push({ type: 'paragraph', runs });
          }
          if (sec.code) {
            blocks.push({ type: 'label', text: subjectTemplate.labels.code });
            blocks.push({ type: 'code', text: stripTags(sec.code) });
            const tags = anchorDisplaysOf(sec.code, anchors, usedAnchors);
            if (tags.length) blocks.push({ type: 'meta', text: `代码证据：${tags.join(' · ')}` });
          } else {
            const img = extra.inlineImages?.get(kp.id);
            if (img) {
              blocks.push({ type: 'label', text: subjectTemplate.labels.code });
              blocks.push({
                type: 'image',
                data: img.data,
                width: img.width,
                height: img.height,
                caption: `代码见板书原图 · ${img.range}；OCR 识别误差较大，不转写为文本。`
              });
            }
          }
        }
        blocks.push({ type: 'spacer' });
        continue;
      }
      for (const el of subjectTemplate.elements) {
        const value = sec[el];
        const empty = Array.isArray(value) ? !value.length : !value;
        if (el === 'code' && empty) {
          // 没有可信的字幕代码：插入对应板书原图，避免把 OCR 文本当代码写进来
          const img = extra.inlineImages?.get(kp.id);
          if (img) {
            blocks.push({ type: 'label', text: subjectTemplate.labels[el] });
            blocks.push({
              type: 'image',
              data: img.data,
              width: img.width,
              height: img.height,
              caption: `代码见板书原图 · ${img.range}；OCR 识别误差较大，不转写为文本。`
            });
          }
          continue;
        }
        if (empty) continue;
        blocks.push({ type: 'label', text: subjectTemplate.labels[el] });
        if (Array.isArray(value)) {
          blocks.push({
            type: 'bullets',
            items: value.map((item) => {
              const runs = runModelsOf(item, anchors);
              collectAnchorModels(runs, usedAnchors);
              return { runs };
            })
          });
        } else if (el === 'code') {
          blocks.push({ type: 'code', text: stripTags(value) });
          const tags = anchorDisplaysOf(value, anchors, usedAnchors);
          if (tags.length) blocks.push({ type: 'meta', text: `代码证据：${tags.join(' · ')}` });
        } else {
          const runs = runModelsOf(value, anchors);
          collectAnchorModels(runs, usedAnchors);
          blocks.push({ type: 'paragraph', runs });
        }
      }
      blocks.push({ type: 'spacer' });
    }

    if (!layout.evidenceTable) {
      blocks.push({ type: 'heading', level: 2, text: '知识点时间索引' });
      blocks.push({
        type: 'table',
        headers: ['时间', '知识点', '摘要'],
        widths: [2200, 3400, 4000],
        rows: kps.map((kp) => [kpRange(kp), kp.title, truncateAtLine(String(kp.summary || ''), 60)])
      });
    } else if (usedAnchors.size) {
      blocks.push({ type: 'heading', level: 2, text: '证据与时间索引' });
      blocks.push({
        type: 'table',
        headers: ['时间', '类型', '原文摘录'],
        widths: [2000, 1200, 6400],
        rows: [...usedAnchors.values()].map((anchor) => [
          anchor.display,
          ANCHOR_KIND_LABEL[anchor.kind],
          truncateAtLine(anchor.quote || '—', 80)
        ])
      });
    }

    if (extra.boardBlocks && extra.boardBlocks.length) blocks.push(...extra.boardBlocks);
    return {
      title: `课程笔记：${courseTitleOf(course)}`,
      template: layout.id,
      meta: {
        courseTitle: courseTitleOf(course),
        durationMs: meta.durationMs,
        kpCount: meta.kpCount,
        generatedAt: meta.generatedAt || Date.now()
      },
      blocks
    };
  }

  function countSectionChars(sections, kps, subject) {
    const template = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES.general;
    let n = 0;
    for (const kp of kps) {
      const sec = sections.get(kp.id) || {};
      n += String(kp.title || '').length;
      for (const el of template.elements) {
        const v = sec[el];
        if (Array.isArray(v)) for (const item of v) n += String(item).length;
        else if (v) n += String(v).length;
      }
    }
    return n;
  }

  /** 相邻知识点：-2/-1/+1/+2，只用于「关联」，不允许跨课程 */
  function neighborsOf(all, groupKps) {
    const map = new Map();
    const at = new Map(all.map((kp, index) => [kp.id, index]));
    for (const kp of groupKps) {
      const index = at.get(kp.id) ?? 0;
      const rows = [];
      for (const offset of [-2, -1, 1, 2]) {
        const row = all[index + offset];
        if (!row) continue;
        rows.push({ id: row.id, title: row.title, summary: row.summary || '', range: kpRange(row) });
      }
      map.set(kp.id, rows);
    }
    return map;
  }

  /** 讲解证据 → 渲染锚点所需的证据项（带 t:/b: 编号与 start_ms；旧版裸编号补前缀） */
  function noteEvidenceItems(note) {
    const out = [];
    for (const row of note?.evidence || []) {
      if (!row) continue;
      const id = normalizeEvidenceRef(row.ref, row.kind);
      if (!id) continue;
      out.push({
        id,
        kind: id.slice(0, 1),
        startMs: Number(row.startMs) || 0,
        endMs: Number(row.endMs ?? row.startMs) || Number(row.startMs) || 0,
        text: row.quote || ''
      });
    }
    return out;
  }

  /**
   * 讲解 → 渲染用的 section。
   * 讲解段末统一挂证据编号（每段至少 1 条）；易错每条也带编号，就地变脚注。
   */
  function sectionFromNote(kp, note, evidence, subject) {
    const items = noteEvidenceItems(note);
    const ids = items.slice(0, 4).map((item) => `[${item.id}]`).join('');
    const explanation = String(note?.explanation || '').trim();
    return {
      // 学习计划只读 steps；用原始要点兜底，不再额外调模型
      steps: (kp.points || []).slice(),
      explanation: `${explanation}${ids ? ` ${ids}` : ''}`.trim(),
      explanationText: explanation,
      example: note?.exampleKind && note.exampleKind !== 'none' ? String(note.exampleText || '') : null,
      exampleKind: note?.exampleKind || 'none',
      pitfalls: (note?.pitfalls || []).map((row) => {
        const ref = normalizeEvidenceRef(row.evidence, row.kind);
        return ref ? `${row.text} [${ref}]` : row.text;
      }),
      links: (note?.links || []).map((row) => ({ ...row })),
      evidence: items,
      code: subject === 'algorithm' ? extractCode(evidence) : null,
      complexity: subject === 'algorithm' ? extractComplexity(evidence) : null
    };
  }

  /** 深度版的要素覆盖：讲解（≥80 字）/ 例子 / 易错 / 关联 / 证据 */
  function coverageOfNotes(sections, kps) {
    const elements = ['explanation', 'example', 'pitfalls', 'links', 'evidence'];
    const per = kps.map((kp) => {
      const sec = sections.get(kp.id) || {};
      const explanation = String(sec.explanationText || '').trim();
      const hit = [
        explanation.length >= 80 ? 'explanation' : null,
        sec.example ? 'example' : null,
        (sec.pitfalls || []).length ? 'pitfalls' : null,
        (sec.links || []).length ? 'links' : null,
        (sec.evidence || []).length ? 'evidence' : null
      ].filter(Boolean);
      const bullets =
        (explanation ? 1 : 0) + (sec.example ? 1 : 0) + (sec.pitfalls || []).length + (sec.links || []).length;
      return {
        kpId: kp.id,
        elements: hit,
        coverage: hit.length / elements.length,
        bullets,
        tagged: (sec.pitfalls || []).length + (sec.evidence || []).length,
        evidenceRate: sec.evidence?.length ? 1 : 0,
        explainedChars: explanation.length,
        hasExample: Boolean(sec.example)
      };
    });
    const avg = per.length ? per.reduce((n, row) => n + row.coverage, 0) / per.length : 0;
    const bullets = per.reduce((n, row) => n + row.bullets, 0);
    const tagged = per.reduce((n, row) => n + row.tagged, 0);
    return {
      subject: 'detail',
      template: elements,
      kps: per.length,
      elementCoverage: Math.round(avg * 1000) / 1000,
      bullets,
      tagged,
      evidenceRate: bullets ? Math.round((tagged / bullets) * 1000) / 1000 : 0,
      explained: {
        total: per.length,
        ge80: per.filter((row) => row.explainedChars >= 80).length,
        withExample: per.filter((row) => row.hasExample).length
      },
      per
    };
  }

  function countNoteChars(sections, kps) {
    let n = 0;
    for (const kp of kps) {
      const sec = sections.get(kp.id) || {};
      n += String(kp.title || '').length;
      n += String(sec.explanationText || '').length;
      n += String(sec.example || '').length;
      for (const row of sec.pitfalls || []) n += String(row).length;
      for (const row of sec.links || []) n += String(row.reason || '').length;
      for (const row of sec.evidence || []) n += String(row.quote || '').length;
    }
    return n;
  }

  /**
   * @param {boolean} withBuffer 是否需要 docx 成稿
   * @param {{ detailed?: boolean }} [options] detailed：即使不出成稿也走 kp_note 讲解管线
   *   （apkg / Markdown 导出只要内容，不要 docx，但必须和详细版 Word 同源）
   */
  async function buildNotes(course, groups, kps, meta, withBuffer, layout, { detailed: forceDetailed = false } = {}) {
    const subject = subjectOf(course);
    // 只生成计划时不需要成稿，走原来的轻量分组即可，避免为计划多付一份讲解成本
    const detailed = forceDetailed || (layout.id === 'detailed' && withBuffer);
    const sections = new Map();
    const anchorsByKp = new Map();
    const anchorCtx = {
      courseUrl: course.url,
      durationMs: meta.durationMs,
      reliable: courseReliable(course)
    };
    const noteStats = {
      batches: 0,
      calls: 0,
      cached: 0,
      failed: 0,
      partial: 0,
      promptTokens: 0,
      completionTokens: 0,
      costCny: 0,
      ms: 0
    };
    let done = 0;

    for (const group of groups) {
      const evidenceByKp = new Map();
      for (const kp of group.kps) {
        const evidence = evidenceOf(course.id, kp);
        evidenceByKp.set(kp.id, evidence);
        anchorsByKp.set(kp.id, anchorMapOf(evidence, anchorCtx));
      }
      if (detailed) {
        // 深度讲解：批大小 4，按 source_hash 命中缓存时 0 次调用
        const result = await notes.ensureGroup({
          course,
          kps: group.kps,
          evidenceByKp,
          neighborsByKp: neighborsOf(kps, group.kps),
          template: 'detailed'
        });
        for (const kp of group.kps) {
          const note = result.notes.get(kp.id) || null;
          sections.set(kp.id, sectionFromNote(kp, note, evidenceByKp.get(kp.id), subject));
          // 讲解证据可能少于字幕证据：渲染锚点以 kp_note 里校验过的证据为准
          const items = noteEvidenceItems(note);
          if (items.length) anchorsByKp.set(kp.id, anchorMapOf({ items }, anchorCtx));
        }
        noteStats.batches += 1;
        noteStats.calls += result.stats.calls;
        noteStats.cached += result.stats.cached;
        noteStats.failed += result.stats.failed;
        noteStats.partial += result.stats.partial;
        noteStats.promptTokens += result.stats.promptTokens;
        noteStats.completionTokens += result.stats.completionTokens;
        noteStats.costCny += result.stats.costCny;
        noteStats.ms += result.stats.ms;
      } else {
        let list = [];
        try {
          const payload = group.kps.map((kp) => ({
            ...kpInput(kp),
            evidence: evidenceByKp
              .get(kp.id)
              .items.map((item) => ({ id: item.id, time: item.time, kind: item.kind, text: item.text.slice(0, 200) }))
          }));
          const res = await llmJson(notesSystemPrompt(subject), JSON.stringify({ knowledgePoints: payload }), 2400);
          list = Array.isArray(res.sections) ? res.sections : [];
        } catch (err) {
          log('pack', '知识点分组整理失败，改用证据兜底', {
            group: group.index,
            error: String((err && err.message) || err).slice(0, 160)
          });
        }
        for (const kp of group.kps) {
          const hit = list.find((item) => Number(item && item.kpId) === Number(kp.id));
          sections.set(kp.id, validateSection(hit, kp, evidenceByKp.get(kp.id), subject));
        }
        log('pack', '知识点分组笔记完成', { group: group.index, kps: group.kps.length, subject });
      }

      done += group.kps.length;
      emit(EVENTS.P4_PACK_PROGRESS, {
        courseId: course.id,
        phase: 'notes',
        done,
        total: kps.length,
        percent: Math.round((done / Math.max(1, kps.length)) * 100),
        calls: noteStats.calls,
        cached: noteStats.cached,
        message: detailed ? `正在生成讲解 ${done}/${kps.length}` : `正在整理笔记 ${done}/${kps.length}`
      });
    }

    const chapters = groups.map((group) => ({
      index: group.index,
      fromMs: group.fromMs,
      toMs: group.toMs,
      range: group.range,
      kps: group.kps,
      points: group.kps.flatMap((kp) => (sections.get(kp.id) || {}).steps || []),
      sections: group.kps.map((kp) => ({ kpId: kp.id, ...(sections.get(kp.id) || {}) }))
    }));

    const coverage = detailed ? coverageOfNotes(sections, kps) : coverageOf(sections, kps, subject);
    const usedSegs = new Set();
    // 算法课里没拿到可信代码的知识点，用板书原图顶上；同一张图不再在末尾重复
    const inlineImages = withBuffer ? await inlineBoardImages(course.id, kps, usedSegs) : new Map();
    const boardBlocks = withBuffer ? await boardImageBlocks(course.id, usedSegs) : [];
    const buffer = withBuffer
      ? await toDocx(
          notesModel(course, kps, sections, meta, {
            subject,
            boardBlocks,
            inlineImages,
            anchorsByKp,
            layout
          })
        )
      : null;
    return {
      buffer,
      chapters,
      sections,
      anchorsByKp,
      chars: detailed ? countNoteChars(sections, kps) : countSectionChars(sections, kps, subject),
      coverage,
      noteStats
    };
  }

  async function buildPlan(course, chapters, meta, layout) {
    const system = `你是学习规划助手。根据课程内容与知识点安排分次学习，输出严格 JSON：
{"sessions":[{"title":"本次目标，一句话","fromSec":0,"toSec":600,"minutes":40,"goals":["可检验的具体目标"],"kpIds":[1,2]}]}
要求：sessions 数量 3-6，时间段连续覆盖全片且不重叠，kpIds 必须来自输入。`;
    const payload = {
      course: { title: course.title, durationSec: Math.round(meta.durationMs / 1000) },
      chapters: chapters.map((c) => ({
        range: c.range,
        fromSec: Math.round(c.fromMs / 1000),
        toSec: Math.round(c.toMs / 1000),
        points: (c.points || []).slice(0, 6),
        kpIds: c.kps.map((kp) => kp.id)
      }))
    };
    const res = await llmJson(system, JSON.stringify(payload), 2000);
    const sessions = (res.sessions || []).filter(
      (s) => Number.isFinite(Number(s.fromSec)) && Number.isFinite(Number(s.toSec))
    );
    if (!sessions.length) throw new Error('模型没有给出有效的学习分次');

    const kpById = new Map(activeKps(course.id).map((kp) => [kp.id, kp]));
    const blocks = [
      {
        type: 'intro',
        text: `生成于 ${new Date().toLocaleString('zh-CN')}；总时长 ${displayTime(meta.durationMs)}，${meta.kpCount} 个知识点，分 ${sessions.length} 次学习。`
      },
      {
        type: 'table',
        headers: ['次序', '时间范围', '预计时长', '目标', '对应知识点'],
        rows: sessions.map((s, i) => {
          const kpNames = (s.kpIds || [])
            .map((id) => kpById.get(Number(id)))
            .filter(Boolean)
            .map((kp) => `${kp.title}(${displayTime(kp.startMs)})`)
            .join('；');
          return [
            `第 ${i + 1} 次`,
            `${displayTime(Number(s.fromSec) * 1000)}–${displayTime(Number(s.toSec) * 1000)}`,
            `${Number(s.minutes) || Math.max(10, Math.round((Number(s.toSec) - Number(s.fromSec)) / 60))} 分钟`,
            s.title || '',
            truncateAtLine(kpNames, 80)
          ];
        })
      },
      { type: 'heading', level: 2, text: '每次学习的具体安排' }
    ];
    sessions.forEach((s, i) => {
      blocks.push({
        type: 'heading',
        level: 3,
        text: `第 ${i + 1} 次 · ${displayTime(Number(s.fromSec) * 1000)}–${displayTime(Number(s.toSec) * 1000)}`
      });
      if (s.title) blocks.push({ type: 'paragraph', text: `目标：${s.title}` });
      if ((s.goals || []).length) blocks.push({ type: 'bullets', items: s.goals });
    });

    return {
      model: {
        title: `学习计划：${courseTitleOf(course)}`,
        template: layout.id,
        meta: {
          courseTitle: courseTitleOf(course),
          durationMs: meta.durationMs,
          kpCount: meta.kpCount,
          generatedAt: Date.now()
        },
        blocks
      },
      sessions
    };
  }

  async function buildReview(course, kps, meta, layout) {
    const system = `你是复习助手。为每个知识点出 1 道自测题，输出严格 JSON：
{"items":[{"kpId":1,"question":"问题","answer":"参考答案","level":"easy|medium|hard"}]}
items 必须覆盖输入的每一个知识点，kpId 原样返回。`;
    const payload = kps.map((kp) => ({
      id: kp.id,
      time: displayTime(kp.startMs),
      title: kp.title,
      points: (kp.points || []).slice(0, 5)
    }));
    // 一次输出 30 题会超 token 上限被截断，按 10 个一批出题再合并
    const items = [];
    for (let i = 0; i < payload.length; i += 10) {
      const batch = payload.slice(i, i + 10);
      const res = await llmJson(system, JSON.stringify({ knowledgePoints: batch }), 1600);
      items.push(...(res.items || []));
      log('pack', '复习题批次完成', { from: i, count: (res.items || []).length });
    }
    const schedRes = await llmJson(
      '你是复习规划助手。根据课程时长与知识点数量给出间隔重复安排，输出严格 JSON：{"schedule":[{"day":"D+1","focus":"复习内容","minutes":15}]}，覆盖 D+1 / D+3 / D+7 三天。',
      JSON.stringify({ course: course.title, duration: displayTime(meta.durationMs), kpCount: kps.length }),
      600
    );

    const kpById = new Map(kps.map((kp) => [kp.id, kp]));
    const blocks = [
      {
        type: 'intro',
        text: `生成于 ${new Date().toLocaleString('zh-CN')}；覆盖 ${items.length} 个知识点。`
      },
      { type: 'heading', level: 2, text: '复习清单' },
      {
        type: 'table',
        headers: ['时间', '知识点', '复习要点'],
        rows: items
          .map((item) => kpById.get(Number(item.kpId)))
          .filter(Boolean)
          .map((kp) => [
            displayTime(kp.startMs),
            kp.title,
            truncateAtLine((kp.points || []).join('；'), 70)
          ])
      },
      { type: 'heading', level: 2, text: '自测问题' }
    ];
    items.forEach((item, i) => {
      const kp = kpById.get(Number(item.kpId));
      blocks.push({ type: 'heading', level: 3, text: `Q${i + 1} · ${kp ? kp.title : '知识点'}` });
      blocks.push({ type: 'paragraph', text: item.question });
      blocks.push({
        type: 'meta',
        text: `参考答案：${item.answer}${item.level ? `（难度：${item.level}）` : ''}`
      });
    });
    blocks.push({ type: 'heading', level: 2, text: '间隔重复安排' });
    blocks.push({
      type: 'table',
      headers: ['时间', '重点', '预计用时'],
      rows: (schedRes.schedule || []).map((s) => [s.day, s.focus || '', `${Number(s.minutes) || 15} 分钟`])
    });

    return {
      model: {
        title: `复习计划：${courseTitleOf(course)}`,
        template: layout.id,
        meta: {
          courseTitle: courseTitleOf(course),
          durationMs: meta.durationMs,
          kpCount: meta.kpCount,
          generatedAt: Date.now()
        },
        blocks
      },
      items,
      schedule: schedRes.schedule || []
    };
  }

  /** 读取上次生成的章节摘要（rev 一致才复用，避免生成计划时重复跑知识点整理） */
  function cachedChapters(file, rev) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.rev === rev && data.version === PACK_VERSION && Array.isArray(data.chapters)) {
        return data.chapters;
      }
    } catch {
      /* 缓存缺失或损坏时重新生成 */
    }
    return null;
  }

  /**
   * @param {{courseId:number, kinds?:('notes'|'plan'|'review')[], force?:boolean, template?:'concise'|'detailed'}} input
   */
  async function build({ courseId, kinds = ['notes', 'plan', 'review'], force = false, template = DEFAULT_TEMPLATE }) {
    const course = courseOf(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const kps = activeKps(courseId);
    if (!kps.length) return { ok: false, reason: 'no-knowledge-points' };
    const sig = signature(courseId);
    const layout = templateOf(template);
    const rev = artifactRev(sig, layout);
    const key = String(courseId);
    if (running.has(key)) return { ok: false, reason: 'busy' };
    running.add(key);
    try {
      const paths = dirsOf(course);
      const meta = {
        durationMs: Number(course.totalDurationMs || 0),
        kpCount: kps.length,
        slideCount: (store.listSlidePages ? store.listSlidePages(courseId) : store.listSlides(courseId)).length,
        boardCount: store.listBoardFrames ? store.listBoardFrames(courseId).length : 0,
        subject: subjectOf(course),
        generatedAt: Date.now()
      };
      // 幂等：已生成且签名未变时直接复用，除非显式 force
      const ready = kinds.every((kind) => {
        const artifact = store.getArtifact(courseId, PACK_KINDS[kind]);
        return (
          artifact &&
          artifact.base_rev === rev &&
          /\.docx$/i.test(String(artifact.path || '')) &&
          fs.existsSync(artifact.path)
        );
      });
      if (ready && !force) {
        return {
          ok: true,
          reused: true,
          rev,
          template: layout.id,
          files: kinds.map((kind) => store.getArtifact(courseId, PACK_KINDS[kind]).path)
        };
      }

      const groups = groupsOf(kps);
      const results = {};
      // 笔记是计划/复习的语义基础，先做；计划复用其知识点分组摘要
      let notes = null;
      if (kinds.includes('notes') || kinds.includes('plan')) {
        // 只做计划时复用上次的分组摘要；同一轮前面刚生成的缓存也可直接复用
        const cached = kinds.includes('notes') ? null : cachedChapters(paths.data, sig.rev);
        if (cached) {
          notes = { buffer: null, chapters: cached, chars: 0 };
          log('pack', '复用知识点分组摘要', { courseId, groups: cached.length });
        } else {
          const withBuffer = kinds.includes('notes');
          notes = await buildNotes(course, groups, kps, meta, withBuffer, layout);
          fs.mkdirSync(paths.artifacts, { recursive: true });
          fs.writeFileSync(
            paths.data,
            JSON.stringify({ rev: sig.rev, version: PACK_VERSION, chapters: notes.chapters }, null, 1)
          );
        }
      }
      if (kinds.includes('notes')) {
        if (!notes || !notes.buffer) throw new Error('笔记文档未生成');
        const file = writeArtifactBuffer(paths.artifacts, 'notes', notes.buffer);
        results.notes = finish(
          {
            kind: 'notes',
            file,
            buffer: notes.buffer,
            chars: notes.chars,
            rev,
            coverage: notes.coverage,
            noteStats: notes.noteStats
          },
          courseId
        );
      }
      if (kinds.includes('plan')) {
        const plan = await buildPlan(course, notes.chapters, meta, layout);
        const buffer = await toDocx(plan.model);
        const file = writeArtifactBuffer(paths.artifacts, 'plan', buffer);
        results.plan = finish(
          { kind: 'plan', file, buffer, chars: modelChars(plan.model), rev },
          courseId
        );
      }
      if (kinds.includes('review')) {
        const review = await buildReview(course, kps, meta, layout);
        const buffer = await toDocx(review.model);
        const file = writeArtifactBuffer(paths.artifacts, 'review', buffer);
        results.review = finish(
          { kind: 'review', file, buffer, chars: modelChars(review.model), rev },
          courseId
        );
      }
      log('pack', '资料包生成完成', { courseId, rev, kinds, template: layout.id });
      emit(EVENTS.P4_PACK_PROGRESS, {
        courseId,
        phase: 'done',
        done: kps.length,
        total: kps.length,
        percent: 100,
        calls: notes?.noteStats?.calls || 0,
        cached: notes?.noteStats?.cached || 0,
        message: '资料包已生成'
      });
      return {
        ok: true,
        reused: false,
        rev,
        template: layout.id,
        files: results,
        noteStats: notes?.noteStats || null
      };
    } catch (err) {
      log('pack', '资料包生成失败', { courseId, error: String((err && err.message) || err) });
      return { ok: false, reason: 'error', error: String((err && err.message) || err) };
    } finally {
      running.delete(key);
    }
  }

  /**
   * 导出共用的 ExportModel：课程 + 有效知识点 + 已校验的笔记要素 + 每个知识点的锚点。
   * docx / apkg / Markdown 都从这里取内容，避免三种格式的内容漂移。
   * 笔记要素优先复用 pack.data.json 缓存；缓存缺失时才调用模型。
   */
  async function collect({ courseId, template = DEFAULT_TEMPLATE, force = false } = {}) {
    const course = courseOf(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const kps = activeKps(courseId);
    if (!kps.length) return { ok: false, reason: 'no-knowledge-points' };
    const sig = signature(courseId);
    const layout = templateOf(template);
    const paths = dirsOf(course);
    const meta = {
      durationMs: Number(course.totalDurationMs || 0),
      kpCount: kps.length,
      slideCount: (store.listSlidePages ? store.listSlidePages(courseId) : store.listSlides(courseId)).length,
      boardCount: store.listBoardFrames ? store.listBoardFrames(courseId).length : 0,
      subject: subjectOf(course),
      generatedAt: Date.now()
    };
    // 锚点是确定性推导，不走模型：缓存命中与否都能还原
    const anchorCtx = { courseUrl: course.url, durationMs: meta.durationMs, reliable: courseReliable(course) };
    const anchorsByKp = new Map();
    for (const kp of kps) anchorsByKp.set(kp.id, anchorMapOf(evidenceOf(courseId, kp), anchorCtx));

    const cached = force ? null : cachedChapters(paths.data, sig.rev);
    let sections = null;
    if (cached) {
      sections = new Map();
      for (const chapter of cached) {
        for (const sec of chapter.sections || []) {
          if (sec && sec.kpId != null) sections.set(Number(sec.kpId), sec);
        }
      }
      if (!sections.size) sections = null;
    }
    if (!sections) {
      // 详细版导出（apkg / Markdown）与 Word 同源：走 kp_note，只是不出 docx 成稿
      const notes = await buildNotes(course, groupsOf(kps), kps, meta, false, layout, {
        detailed: layout.id === 'detailed'
      });
      sections = notes.sections;
      fs.mkdirSync(paths.artifacts, { recursive: true });
      fs.writeFileSync(paths.data, JSON.stringify({ rev: sig.rev, version: PACK_VERSION, chapters: notes.chapters }, null, 1));
    }
    return { ok: true, course, kps, sections, anchorsByKp, meta, subject: meta.subject, sig, layout, reused: Boolean(cached) };
  }

  function finish(info, courseId) {
    store.saveArtifact({
      courseId,
      kind: PACK_KINDS[info.kind],
      path: info.file,
      baseRev: info.rev,
      bytes: info.buffer.length,
      sha256: sha256(info.buffer)
    });
    return {
      kind: info.kind,
      path: info.file,
      bytes: info.buffer.length,
      chars: info.chars,
      coverage: info.coverage || null,
      noteStats: info.noteStats || null
    };
  }

  /** 产物状态与 stale 标记：签名与 base_rev 不一致即过期，但不自动重建 */
  function status(courseId, template = DEFAULT_TEMPLATE) {
    const course = courseOf(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const sig = signature(courseId);
    const layout = templateOf(template);
    const rev = artifactRev(sig, layout);
    const items = {};
    for (const [kind, artifactKind] of Object.entries(PACK_KINDS)) {
      const artifact = store.getArtifact(courseId, artifactKind);
      // 旧版 Markdown 产物不再计入“已生成”，避免界面把 .md 当成 Word 文档
      const isDocx = /\.docx$/i.test(String(artifact?.path || ''));
      const exists = Boolean(artifact && isDocx && artifact.path && fs.existsSync(artifact.path));
      items[kind] = artifact
        ? {
            path: artifact.path,
            exists,
            legacy: !isDocx,
            bytes: Number(artifact.bytes || 0),
            generatedAt: Number(artifact.generated_at || 0),
            baseRev: artifact.base_rev,
            stale: artifact.base_rev !== rev || !exists
          }
        : { path: null, exists: false, stale: true };
    }
    // 导出产物（apkg / Markdown）单独一套 rev：只受知识点签名与版式影响
    for (const [format, artifactKind] of Object.entries(EXPORT_KINDS)) {
      const artifact = store.getArtifact(courseId, artifactKind);
      const exportRev = exportRevOf(sig, layout.id, format);
      let exists = false;
      if (artifact?.path) {
        try {
          // Markdown 产物登记的是文件夹，真正的入口是 index.md
          exists =
            format === 'markdown'
              ? fs.existsSync(path.join(artifact.path, 'index.md'))
              : /\.apkg$/i.test(String(artifact.path)) && fs.existsSync(artifact.path);
        } catch {
          exists = false;
        }
      }
      items[format] = artifact
        ? {
            path: artifact.path,
            exists,
            bytes: Number(artifact.bytes || 0),
            generatedAt: Number(artifact.generated_at || 0),
            baseRev: artifact.base_rev,
            stale: artifact.base_rev !== exportRev || !exists
          }
        : { path: null, exists: false, stale: true };
    }
    // 深度讲解的落库进度与已花成本：只读展示，不影响 stale 判定（避免生成后就地变 stale）
    let note = null;
    try {
      const stats = typeof store.kpNoteStats === 'function' ? store.kpNoteStats(courseId) : {};
      const seed = stats.seed || null;
      const detail = stats.detailed || null;
      note = {
        seed: seed ? { total: seed.total, ready: seed.ready } : null,
        detailed: detail
          ? {
              total: detail.total,
              ready: detail.ready,
              partial: detail.partial,
              failed: detail.failed,
              costCny: Math.round(detail.costCny * 10000) / 10000
            }
          : null,
        estimate: notes.estimate(sig.kps)
      };
    } catch {
      note = null;
    }
    return {
      ok: true,
      courseId,
      rev,
      contentRev: sig.rev,
      template: layout.id,
      kpCount: sig.kps,
      artifactsDir: dirsOf(course).artifacts,
      items,
      note
    };
  }

  return { build, collect, status, signature, dirsOf };
}
