/**
 * 复习专用本地上下文（RAG-lite）：
 * - 只按课程 + 知识点取材料，绝不跨课程；
 * - 优先用 kp_citation 指向的字幕原句，没有引用时退回知识点时间窗内的字幕；
 * - 附带相邻知识点摘要与开放薄弱点，供出题/线索/导图/费曼共用；
 * - 纯 SQLite 查询，无网络、无向量服务。
 */
import crypto from 'node:crypto';
import { tokenize } from './retrieval.mjs';

export const REVIEW_CONTEXT_VERSION = 'review-ctx-v1';

const DEFAULT_QUOTE_CHARS = 120;
const MAX_QUOTES_PER_KP = 2;
const MAX_WEAK = 2;

function clockOf(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function clean(text, max = 500) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function parseJson(value, fallback) {
  try {
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function hashText(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex');
}

/** 只取 active 且属于该课程的知识点，防止跨课程污染 */
export function loadKps(store, courseId, kpIds = []) {
  const db = store.db;
  const wanted = [...new Set((kpIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  let rows;
  if (wanted.length) {
    const marks = wanted.map(() => '?').join(',');
    rows = db
      .prepare(
        `SELECT id, seq, title, summary, points_json, start_ms, end_ms, code_text, slide_id
         FROM knowledge_point
         WHERE course_id = ? AND state = 'active' AND id IN (${marks})
         ORDER BY seq ASC`
      )
      .all(courseId, ...wanted);
  } else {
    rows = db
      .prepare(
        `SELECT id, seq, title, summary, points_json, start_ms, end_ms, code_text, slide_id
         FROM knowledge_point
         WHERE course_id = ? AND state = 'active'
         ORDER BY seq ASC`
      )
      .all(courseId);
  }
  return rows.map((row) => ({
    id: Number(row.id),
    seq: Number(row.seq || 0),
    title: clean(row.title, 80),
    summary: clean(row.summary, 240),
    points: parseJson(row.points_json, []).map((p) => clean(p, 160)).filter(Boolean),
    startMs: Number(row.start_ms || 0),
    endMs: Number(row.end_ms || 0),
    codeText: String(row.code_text || ''),
    slideId: row.slide_id == null ? null : Number(row.slide_id)
  }));
}

/**
 * 取知识点对应的字幕原句。
 * kp_citation 往往只落在时间段首尾，直接取会拿到“好同学们好啊”这类过场句；
 * 因此在知识点时间窗内把相邻短句拼成候选段，用标题/摘要/要点的 bigram 重合度挑最相关的 1–2 段。
 */
function kpQuotes(db, courseId, kp, limit = MAX_QUOTES_PER_KP) {
  const rows = db
    .prepare(
      `SELECT id, start_ms AS startMs, end_ms AS endMs, text
       FROM transcript_segment
       WHERE course_id = ? AND start_ms < ? AND end_ms > ?
       ORDER BY start_ms ASC, id ASC
       LIMIT 160`
    )
    .all(courseId, kp.endMs + 2000, kp.startMs - 2000);
  if (!rows.length) return { quotes: [], citedHit: false };
  const cited = new Set(
    db
      .prepare('SELECT segment_id FROM kp_citation WHERE kp_id = ?')
      .all(kp.id)
      .map((row) => Number(row.segment_id))
  );
  const queryTokens = new Set(tokenize(`${kp.title} ${kp.summary} ${kp.points.join(' ')}`));
  const candidates = [];
  for (let i = 0; i < rows.length; i += 1) {
    let text = '';
    let startMs = rows[i].startMs;
    let endMs = rows[i].endMs;
    const ids = [];
    for (let j = i; j < rows.length && j < i + 8; j += 1) {
      if (j > i && rows[j].startMs - rows[j - 1].endMs > 6000) break;
      text += rows[j].text;
      ids.push(Number(rows[j].id));
      endMs = rows[j].endMs;
      if (text.length >= 110) break;
    }
    if (text.length < 8) continue;
    const tokens = new Set(tokenize(text));
    let hit = 0;
    for (const token of queryTokens) if (tokens.has(token)) hit += 1;
    let score = hit / Math.max(1, queryTokens.size);
    if (text.length < 20 && /^(好|嗯|啊|那么|然后|我们|这个|那个|就是|其实|对吧|好吧)/.test(text)) score -= 0.15;
    candidates.push({ text: clean(text, DEFAULT_QUOTE_CHARS), startMs, endMs, ids, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  const usedIds = new Set();
  for (const candidate of candidates) {
    if (candidate.score <= 0 && picked.length) break;
    if (candidate.ids.some((id) => usedIds.has(id))) continue;
    picked.push(candidate);
    for (const id of candidate.ids) usedIds.add(id);
    if (picked.length >= limit) break;
  }
  picked.sort((a, b) => a.startMs - b.startMs);
  return {
    quotes: picked.map((item) => ({
      segmentId: item.ids[0],
      startMs: item.startMs,
      endMs: item.endMs,
      text: item.text,
      score: Math.round(item.score * 1000) / 1000
    })),
    citedHit: picked.some((item) => item.ids.some((id) => cited.has(id)))
  };
}

function slideText(db, kp) {
  if (!kp.slideId) return '';
  const row = db.prepare('SELECT ocr_text AS ocr, page_no AS pageNo FROM slide WHERE id = ?').get(kp.slideId);
  const text = clean(row?.ocr, 180);
  return text ? `[课件 p${row.pageNo}] ${text}` : '';
}

function weakPoints(db, courseId, kp) {
  const rows = db
    .prepare(
      `SELECT text, kp_id AS kpId
       FROM review_weak_point
       WHERE course_id = ? AND status = 'open' AND (kp_id = ? OR kp_id IS NULL)
       ORDER BY CASE WHEN kp_id = ? THEN 0 ELSE 1 END, id DESC
       LIMIT 6`
    )
    .all(courseId, kp.id, kp.id);
  const picked = [];
  for (const row of rows) {
    const text = clean(row.text, 100);
    if (!text) continue;
    if (row.kpId == null && !text.includes(kp.title.slice(0, 4))) continue;
    if (picked.includes(text)) continue;
    picked.push(text);
    if (picked.length >= MAX_WEAK) break;
  }
  return picked;
}

/**
 * 组装复习上下文。
 * @param {object} store
 * @param {number} courseId
 * @param {{kpIds?:number[], kpLimit?:number, budgetChars?:number, includeAdjacent?:boolean, anchorKpId?:number}} opts
 */
export function buildReviewContext(
  store,
  courseId,
  { kpIds = [], kpLimit = 8, budgetChars = 1600, includeAdjacent = true, quotesPerKp = MAX_QUOTES_PER_KP } = {}
) {
  const db = store.db;
  const course = store.getCourseById(courseId);
  if (!course) return null;
  let kps = loadKps(store, courseId, kpIds);
  if (!kps.length) return null;
  if (kps.length > kpLimit) {
    // 保持顺序稳定：优先保留调用方给定的前 kpLimit 个（通常已按轮次/薄弱点排过）
    kps = kps.slice(0, kpLimit);
  }
  const all = loadKps(store, courseId, []);
  const bySeq = new Map(all.map((kp) => [kp.seq, kp]));
  const blocks = [];
  const seenQuotes = new Set();
  let used = 0;
  let citationKps = 0;
  let quoteKps = 0;
  let quoteCount = 0;

  for (const kp of kps) {
    const quoteInfo = kpQuotes(db, courseId, kp, quotesPerKp);
    if (quoteInfo.citedHit) citationKps += 1;
    let quotes = quoteInfo.quotes;
    if (quotes.length) quoteKps += 1;
    quotes = quotes.filter((q) => {
      const h = hashText(q.text);
      if (seenQuotes.has(h)) return false;
      seenQuotes.add(h);
      return true;
    });
    quoteCount += quotes.length;
    const weak = weakPoints(db, courseId, kp);
    const adjacent = [];
    if (includeAdjacent) {
      for (const seq of [kp.seq - 1, kp.seq + 1]) {
        const near = bySeq.get(seq);
        if (near && near.id !== kp.id) {
          adjacent.push({ id: near.id, title: near.title, summary: clean(near.summary, 80) });
        }
      }
    }
    const slide = slideText(db, kp);
    const limit = Math.min(360, Math.max(180, budgetChars - used));
    const buildBlock = ({ withAdjacent = true, withQuotes = true } = {}) => {
      const lines = [`[kp:${kp.id}] ${kp.title}（${clockOf(kp.startMs)}–${clockOf(kp.endMs)}）`];
      if (withQuotes) {
        for (const q of quotes) lines.push(`原文 ${clockOf(q.startMs)}：“${q.text}”`);
      }
      if (slide) lines.push(slide);
      if (withAdjacent && adjacent.length) {
        lines.push(`相邻：${adjacent.map((a) => `kp:${a.id} ${a.title}（${a.summary}）`).join('；')}`);
      }
      if (weak.length) lines.push(`易错：${weak.join('；')}`);
      return lines.join('\n');
    };
    let block = buildBlock();
    if (block.length > limit) block = buildBlock({ withAdjacent: false });
    if (block.length > limit) block = buildBlock({ withAdjacent: false, withQuotes: false });
    if (block.length > limit) block = `${block.slice(0, Math.max(0, limit - 1))}…`;
    if (used + block.length + 2 > budgetChars && blocks.length) break;
    blocks.push({
      kpId: kp.id,
      title: kp.title,
      startMs: kp.startMs,
      endMs: kp.endMs,
      quotes,
      adjacent,
      weak,
      text: block,
      chars: block.length
    });
    used += block.length + 2;
  }

  if (!blocks.length) return null;
  const header = `课程：${course.title || '未命名'}（只使用本课程材料）`;
  return {
    version: REVIEW_CONTEXT_VERSION,
    context: `${header}\n\n${blocks.map((b) => b.text).join('\n\n')}`.trim(),
    blocks: blocks.map((b) => ({
      kpId: b.kpId,
      title: b.title,
      startMs: b.startMs,
      endMs: b.endMs,
      quoteCount: b.quotes.length,
      adjacent: b.adjacent,
      weak: b.weak,
      chars: b.chars
    })),
    kpIds: blocks.map((b) => b.kpId),
    chars: used,
    budgetChars,
    quoteCount,
    citationKps,
    quoteKps,
    truncated: used >= budgetChars - 60
  };
}

/** 选择本轮要覆盖的知识点：薄弱点优先，其余按课程顺序均匀取样，避免每次都是开头几个。 */
export function pickReviewKps(store, courseId, { limit = 8, weakFirst = true } = {}) {
  const all = loadKps(store, courseId, []);
  if (!all.length) return [];
  const weakIds = new Set(
    store.db
      .prepare("SELECT DISTINCT kp_id FROM review_weak_point WHERE course_id = ? AND status = 'open' AND kp_id IS NOT NULL")
      .all(courseId)
      .map((row) => Number(row.kp_id))
  );
  const picked = [];
  if (weakFirst) {
    for (const kp of all) {
      if (weakIds.has(kp.id)) picked.push(kp);
      if (picked.length >= Math.min(3, limit)) break;
    }
  }
  const rest = all.filter((kp) => !picked.some((p) => p.id === kp.id));
  const need = Math.max(0, limit - picked.length);
  if (need > 0 && rest.length) {
    const step = Math.max(1, Math.floor(rest.length / need));
    for (let i = 0; i < rest.length && picked.length < limit; i += step) picked.push(rest[i]);
    for (const kp of rest) {
      if (picked.length >= limit) break;
      if (!picked.some((p) => p.id === kp.id)) picked.push(kp);
    }
  }
  return picked.slice(0, limit);
}
