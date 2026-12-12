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
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';

const ROOT_DIR =
  process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion');
/** 产物类型 → artifact.kind（必须是 artifact 表 CHECK 约束允许的既有值） */
export const PACK_KINDS = { notes: 'notes', plan: 'study_plan', review: 'review_plan' };
const FILE_NAMES = { notes: '结构化笔记.docx', plan: '学习计划.docx', review: '复习计划.docx' };
/** 2：Word 产物 + 按知识点编排；同时用于让旧 Markdown 产物自动过期 */
const PACK_VERSION = 4;
const FORMAT_REV = 'docx-kp-v4';
/** 每次送给模型的知识点数量（只影响分批，不影响标题结构） */
const KP_PER_GROUP = 8;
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

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '微软雅黑' };
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: '微软雅黑' };
const MUTED = '5B6B7A';
const CELL_BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'D9E2EA' };
/** 单个文档最多内联多少张「代码/板书原图」，避免 docx 体积失控 */
const INLINE_BOARD_LIMIT = 10;

function pad(num, len) {
  return String(num).padStart(len, '0');
}

function clockOf(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  return `${pad(Math.floor(s / 60), 2)}:${pad(s % 60, 2)}`;
}

function kpRange(kp) {
  return `${clockOf(kp.startMs)}–${clockOf(kp.endMs)}`;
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

/** Word 里不需要 Markdown 标记，统一抹掉，避免正文出现 ** 与反引号 */
function plain(text) {
  return String(text ?? '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .trim();
}

function para(text, opts = {}) {
  return new Paragraph({
    spacing: opts.spacing,
    alignment: opts.alignment,
    children: [
      new TextRun({
        text: plain(text),
        bold: opts.bold,
        color: opts.color,
        size: opts.size || 21,
        italics: opts.italics,
        font: opts.font
      })
    ]
  });
}

function bulletOf(text, boldPrefix) {
  const children = boldPrefix
    ? [
        new TextRun({ text: `${plain(boldPrefix)}：`, bold: true, size: 21 }),
        new TextRun({ text: plain(text), size: 21 })
      ]
    : [new TextRun({ text: plain(text), size: 21 })];
  return new Paragraph({ children, bullet: { level: 0 }, spacing: { after: 60 } });
}

function cellOf(text, bold) {
  return new TableCell({
    margins: { top: 80, bottom: 80, left: 110, right: 110 },
    children: [new Paragraph({ children: [new TextRun({ text: plain(text), bold, size: 19 })] })]
  });
}

function tableOf(headers, rows) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: CELL_BORDER,
      bottom: CELL_BORDER,
      left: CELL_BORDER,
      right: CELL_BORDER,
      insideHorizontal: CELL_BORDER,
      insideVertical: CELL_BORDER
    },
    rows: [
      new TableRow({ tableHeader: true, children: headers.map((h) => cellOf(h, true)) }),
      ...rows.map((row) => new TableRow({ children: row.map((c) => cellOf(c, false)) }))
    ]
  });
}

/** 代码块：等宽字体 + 浅底 + 左缩进；清理全角空格与多余空行，避免 Word 里出现大段空白 */
function codeParagraphs(text) {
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
        spacing: { before: 0, after: 0, line: 260 },
        indent: { left: 200 },
        shading: { fill: 'F4F6F8' },
        children: [new TextRun({ text: line || ' ', font: MONO, size: 18 })]
      })
    );
  }
  return out.length ? out : [new Paragraph({ children: [new TextRun({ text: ' ', font: MONO, size: 18 })] })];
}

/** 板书 OCR 是否像代码：OCR 会插空格，先去掉空白再匹配关键词 */
function codeLikeOcr(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (s.length < 16) return false;
  return /(publicstatic|class[A-Za-z_]|void[A-Za-z_]|return[;A-Za-z(]|for\(|while\(|if\(|function[A-Za-z_]|def[A-Za-z_]|import[A-Za-z_]|package[A-Za-z_]|int[A-Za-z_]|String\[|char\[|System\.out|console\.log|\{|\}|;)/.test(
    s
  );
}

/** 把一张板书帧转成 Word 图片块；文件不存在或读取失败时返回 null */
function imageBlockOf(board, { width = 560, caption } = {}) {
  const abs = board?.imagePath && fs.existsSync(board.imagePath) ? board.imagePath : null;
  if (!abs) return null;
  try {
    const data = fs.readFileSync(abs);
    const height = board.width && board.height ? Math.round((width * board.height) / board.width) : 315;
    return {
      type: 'image',
      data,
      width,
      height: Math.min(400, height),
      caption: caption || `板书 #${board.segmentNo} · ${clockOf(board.firstMs)}–${clockOf(board.lastMs)}`
    };
  } catch {
    return null;
  }
}

function renderBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === 'intro') {
      out.push(
        new Paragraph({
          spacing: { after: 200 },
          children: [new TextRun({ text: plain(b.text), color: MUTED, size: 19 })]
        })
      );
    } else if (b.type === 'heading') {
      out.push(
        new Paragraph({
          text: plain(b.text),
          heading:
            b.level === 1 ? HeadingLevel.HEADING_1 : b.level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2,
          spacing: { before: 240, after: 100 }
        })
      );
    } else if (b.type === 'meta') {
      out.push(
        new Paragraph({
          spacing: { after: 120 },
          children: [new TextRun({ text: plain(b.text), color: MUTED, size: 18 })]
        })
      );
    } else if (b.type === 'label') {
      out.push(
        new Paragraph({
          spacing: { before: 160, after: 60 },
          children: [new TextRun({ text: plain(b.text), bold: true, size: 21 })]
        })
      );
    } else if (b.type === 'paragraph') {
      out.push(para(b.text, { spacing: { after: 100 } }));
    } else if (b.type === 'bullets') {
      for (const item of b.items || []) out.push(bulletOf(item));
    } else if (b.type === 'kv') {
      for (const item of b.items || []) out.push(bulletOf(item.explain, item.name));
    } else if (b.type === 'code') {
      out.push(...codeParagraphs(b.text));
    } else if (b.type === 'table') {
      out.push(tableOf(b.headers, b.rows));
      out.push(new Paragraph({ text: '' }));
    } else if (b.type === 'image') {
      out.push(
        new Paragraph({
          spacing: { before: 120, after: 40 },
          children: [
            new ImageRun({
              type: 'png',
              data: b.data,
              transformation: { width: b.width || 560, height: b.height || 315 }
            })
          ]
        })
      );
      if (b.caption) {
        out.push(
          new Paragraph({
            spacing: { after: 140 },
            children: [new TextRun({ text: plain(b.caption), color: MUTED, size: 17 })]
          })
        );
      }
    } else if (b.type === 'spacer') {
      out.push(new Paragraph({ text: '' }));
    }
  }
  return out;
}

async function toDocx(model) {
  const doc = new Document({
    styles: {
      default: {
        document: {
          run: { font: FONT, size: 21 },
          paragraph: { spacing: { line: 300 } }
        }
      }
    },
    sections: [
      {
        properties: {
          // 2cm 页边距，避免长代码行/表格贴边
          page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } }
        },
        children: renderBlocks(model.blocks)
      }
    ]
  });
  return Packer.toBuffer(doc);
}

function modelChars(model) {
  let n = 0;
  for (const b of model.blocks) {
    if (b.text) n += String(b.text).length;
    if (b.items) {
      for (const item of b.items) {
        n += typeof item === 'string' ? item.length : (item.name || '').length + (item.explain || '').length;
      }
    }
    if (b.rows) for (const row of b.rows) for (const cell of row) n += String(cell).length;
  }
  return n;
}

export function createPack({ store, llm, log = () => {} }) {
  const running = new Set();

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
        range: `${clockOf(fromMs)}–${clockOf(toMs)}`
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
      .map((s) => ({ id: `t:${s.id}`, kind: 't', time: clockOf(s.startMs), text: String(s.text || '') }))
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
        time: clockOf(b.firstMs),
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
  function boardImageBlocks(courseId, usedSegs = new Set()) {
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    if (!boards.length) return [];
    const blocks = [{ type: 'heading', level: 2, text: '板书与代码配图' }];
    for (const b of boards.slice(0, 24)) {
      if (usedSegs.has(Number(b.segmentNo))) continue; // 已作为代码原图内联，避免重复占版面
      const block = imageBlockOf(b, {
        width: 560,
        caption: `板书 #${b.segmentNo} · ${clockOf(b.firstMs)}–${clockOf(b.lastMs)} · 墨迹 ${(Number(b.inkScore || 0) * 100).toFixed(1)}%（证据 b:${b.segmentNo}）`
      });
      if (block) blocks.push(block);
    }
    return blocks.length > 1 ? blocks : [];
  }

  /**
   * 为没有可信代码的知识点挑一张板书原图（按墨迹量优先），
   * 返回 kpId → 图片块；跳过的 segment 记入 usedSegs，末尾配图区不再重复。
   */
  function inlineBoardImages(courseId, kps, usedSegs = new Set()) {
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
      const block = imageBlockOf(hit, { width: 520 });
      if (!block) continue;
      usedSegs.add(Number(hit.segmentNo));
      map.set(kp.id, {
        data: block.data,
        width: block.width,
        height: block.height,
        seg: hit.segmentNo,
        range: `${clockOf(hit.firstMs)}–${clockOf(hit.lastMs)}`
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

  function stripTags(text) {
    return String(text || '').replace(/\s*\[[tb]:\d+\]/g, '').trim();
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

  /** 笔记结构：目录 + 每个知识点一个标题；时间只出现在标题下方与末尾索引里 */
  function notesModel(course, kps, sections, meta, extra = {}) {
    const subject = extra.subject || 'general';
    const template = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES.general;
    const blocks = [
      {
        type: 'intro',
        text: `生成于 ${new Date().toLocaleString('zh-CN')}；共 ${meta.kpCount} 个知识点 / ${meta.slideCount} 页课件 / ${meta.boardCount || 0} 段板书 / 课程时长 ${clockOf(meta.durationMs)}。按${template.title}编排；每条结论后的 [t:字幕片段] 或 [b:板书段] 是可回溯的证据编号。`
      },
      { type: 'heading', level: 2, text: '知识点目录' },
      {
        type: 'table',
        headers: ['序号', '知识点', '视频位置', '要素覆盖'],
        rows: kps.map((kp, i) => {
          const sec = sections.get(kp.id) || {};
          const hit = template.elements.filter((el) => {
            const v = sec[el];
            return Array.isArray(v) ? v.length > 0 : Boolean(v);
          }).length;
          return [String(i + 1), kp.title, kpRange(kp), `${hit}/${template.elements.length}`];
        })
      }
    ];

    for (const kp of kps) {
      const sec = sections.get(kp.id) || {};
      blocks.push({ type: 'heading', level: 2, text: kp.title });
      blocks.push({ type: 'meta', text: `视频位置 ${kpRange(kp)} · 知识点 #${kp.id} · 模板 ${template.title}` });
      for (const el of template.elements) {
        const value = sec[el];
        const empty = Array.isArray(value) ? !value.length : !value;
        if (el === 'code' && empty) {
          // 没有可信的字幕代码：插入对应板书原图，避免把 OCR 文本当代码写进来
          const img = extra.inlineImages?.get(kp.id);
          if (img) {
            blocks.push({ type: 'label', text: template.labels[el] });
            blocks.push({
              type: 'image',
              data: img.data,
              width: img.width,
              height: img.height,
              caption: `代码见板书原图（b:${img.seg} · ${img.range}）；OCR 识别误差较大，不转写为文本。`
            });
          }
          continue;
        }
        if (empty) continue;
        blocks.push({ type: 'label', text: template.labels[el] });
        if (Array.isArray(value)) {
          blocks.push({ type: 'bullets', items: value });
        } else if (el === 'code') {
          blocks.push({ type: 'code', text: stripTags(value) });
          const tags = tagsOf(value);
          if (tags.length) blocks.push({ type: 'meta', text: `代码证据：${tags.join(' ')}` });
        } else {
          blocks.push({ type: 'paragraph', text: String(value) });
        }
      }
      blocks.push({ type: 'spacer' });
    }

    blocks.push({ type: 'heading', level: 2, text: '知识点时间索引' });
    blocks.push({
      type: 'table',
      headers: ['时间', '知识点', '摘要'],
      rows: kps.map((kp) => [
        kpRange(kp),
        kp.title,
        truncateAtLine(String(kp.summary || ''), 60)
      ])
    });

    if (extra.boardBlocks && extra.boardBlocks.length) blocks.push(...extra.boardBlocks);
    return { title: `课程笔记：${course.title}`, blocks };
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

  async function buildNotes(course, groups, kps, meta, withBuffer) {
    const subject = subjectOf(course);
    const sections = new Map();

    for (const group of groups) {
      const evidenceByKp = new Map();
      for (const kp of group.kps) evidenceByKp.set(kp.id, evidenceOf(course.id, kp));
      let list = [];
      try {
        const payload = group.kps.map((kp) => ({
          ...kpInput(kp),
          evidence: evidenceByKp
            .get(kp.id)
            .items.map((item) => ({ id: item.id, time: item.time, kind: item.kind, text: item.text.slice(0, 200) }))
        }));
        const res = await llmJson(notesSystemPrompt(subject), JSON.stringify({ knowledgePoints: payload }), 4200);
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

    const chapters = groups.map((group) => ({
      index: group.index,
      fromMs: group.fromMs,
      toMs: group.toMs,
      range: group.range,
      kps: group.kps,
      points: group.kps.flatMap((kp) => (sections.get(kp.id) || {}).steps || []),
      sections: group.kps.map((kp) => ({ kpId: kp.id, ...(sections.get(kp.id) || {}) }))
    }));

    const coverage = coverageOf(sections, kps, subject);
    const usedSegs = new Set();
    // 算法课里没拿到可信代码的知识点，用板书原图顶上；同一张图不再在末尾重复
    const inlineImages = withBuffer ? inlineBoardImages(course.id, kps, usedSegs) : new Map();
    const boardBlocks = withBuffer ? boardImageBlocks(course.id, usedSegs) : [];
    const buffer = withBuffer
      ? await toDocx(notesModel(course, kps, sections, meta, { subject, boardBlocks, inlineImages }))
      : null;
    return { buffer, chapters, chars: countSectionChars(sections, kps, subject), coverage };
  }

  async function buildPlan(course, chapters, meta) {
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
        text: `生成于 ${new Date().toLocaleString('zh-CN')}；总时长 ${clockOf(meta.durationMs)}，${meta.kpCount} 个知识点，分 ${sessions.length} 次学习。`
      },
      {
        type: 'table',
        headers: ['次序', '时间范围', '预计时长', '目标', '对应知识点'],
        rows: sessions.map((s, i) => {
          const kpNames = (s.kpIds || [])
            .map((id) => kpById.get(Number(id)))
            .filter(Boolean)
            .map((kp) => `${kp.title}(${clockOf(kp.startMs)})`)
            .join('；');
          return [
            `第 ${i + 1} 次`,
            `${clockOf(Number(s.fromSec) * 1000)}–${clockOf(Number(s.toSec) * 1000)}`,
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
        text: `第 ${i + 1} 次 · ${clockOf(Number(s.fromSec) * 1000)}–${clockOf(Number(s.toSec) * 1000)}`
      });
      if (s.title) blocks.push({ type: 'paragraph', text: `目标：${s.title}` });
      if ((s.goals || []).length) blocks.push({ type: 'bullets', items: s.goals });
    });

    return { model: { title: `学习计划：${course.title}`, blocks }, sessions };
  }

  async function buildReview(course, kps, meta) {
    const system = `你是复习助手。为每个知识点出 1 道自测题，输出严格 JSON：
{"items":[{"kpId":1,"question":"问题","answer":"参考答案","level":"easy|medium|hard"}]}
items 必须覆盖输入的每一个知识点，kpId 原样返回。`;
    const payload = kps.map((kp) => ({
      id: kp.id,
      time: clockOf(kp.startMs),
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
      JSON.stringify({ course: course.title, duration: clockOf(meta.durationMs), kpCount: kps.length }),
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
            clockOf(kp.startMs),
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

    return { model: { title: `复习计划：${course.title}`, blocks }, items, schedule: schedRes.schedule || [] };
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
   * @param {{courseId:number, kinds?:('notes'|'plan'|'review')[], force?:boolean}} input
   */
  async function build({ courseId, kinds = ['notes', 'plan', 'review'], force = false }) {
    const course = courseOf(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const kps = activeKps(courseId);
    if (!kps.length) return { ok: false, reason: 'no-knowledge-points' };
    const sig = signature(courseId);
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
        subject: subjectOf(course)
      };
      // 幂等：已生成且签名未变时直接复用，除非显式 force
      const ready = kinds.every((kind) => {
        const artifact = store.getArtifact(courseId, PACK_KINDS[kind]);
        return (
          artifact &&
          artifact.base_rev === sig.rev &&
          /\.docx$/i.test(String(artifact.path || '')) &&
          fs.existsSync(artifact.path)
        );
      });
      if (ready && !force) {
        return {
          ok: true,
          reused: true,
          rev: sig.rev,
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
          notes = await buildNotes(course, groups, kps, meta, withBuffer);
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
          { kind: 'notes', file, buffer: notes.buffer, chars: notes.chars, rev: sig.rev, coverage: notes.coverage },
          courseId
        );
      }
      if (kinds.includes('plan')) {
        const plan = await buildPlan(course, notes.chapters, meta);
        const buffer = await toDocx(plan.model);
        const file = writeArtifactBuffer(paths.artifacts, 'plan', buffer);
        results.plan = finish(
          { kind: 'plan', file, buffer, chars: modelChars(plan.model), rev: sig.rev },
          courseId
        );
      }
      if (kinds.includes('review')) {
        const review = await buildReview(course, kps, meta);
        const buffer = await toDocx(review.model);
        const file = writeArtifactBuffer(paths.artifacts, 'review', buffer);
        results.review = finish(
          { kind: 'review', file, buffer, chars: modelChars(review.model), rev: sig.rev },
          courseId
        );
      }
      log('pack', '资料包生成完成', { courseId, rev: sig.rev, kinds });
      return { ok: true, reused: false, rev: sig.rev, files: results };
    } catch (err) {
      log('pack', '资料包生成失败', { courseId, error: String((err && err.message) || err) });
      return { ok: false, reason: 'error', error: String((err && err.message) || err) };
    } finally {
      running.delete(key);
    }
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
      coverage: info.coverage || null
    };
  }

  /** 产物状态与 stale 标记：签名与 base_rev 不一致即过期，但不自动重建 */
  function status(courseId) {
    const course = courseOf(courseId);
    if (!course) return { ok: false, reason: 'no-course' };
    const sig = signature(courseId);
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
            stale: artifact.base_rev !== sig.rev || !exists
          }
        : { path: null, exists: false, stale: true };
    }
    return {
      ok: true,
      courseId,
      rev: sig.rev,
      kpCount: sig.kps,
      artifactsDir: dirsOf(course).artifacts,
      items
    };
  }

  return { build, status, signature, dirsOf };
}
