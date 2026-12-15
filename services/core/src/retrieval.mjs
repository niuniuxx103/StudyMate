/**
 * 本地 RAG 检索（阶段 2：词法混合）
 * - 中文按 bigram 切词，英文/数字按词；FTS5 BM25 召回
 * - 元数据加权：命中知识点标题、接近当前播放时间
 * - 去重 + Jaccard 多样性 + 字符预算拼装
 * - 索引按课程惰性重建：字幕/知识点签名变化时自动重跑
 */
import crypto from 'node:crypto';

const CHUNK_TARGET_CHARS = 300;
const CHUNK_MIN_CHARS = 40;
const CHUNK_OVERLAP_CHARS = 70;
const CHUNK_GAP_MS = 15000;
const MAX_QUERY_TOKENS = 24;
const CONTEXT_DEFAULT = Number(process.env.CC_CHAT_CONTEXT_CHARS || 3200);
const MAX_BLOCK_CHARS = 520;

export function tokenize(text) {
  const source = String(text || '').toLowerCase();
  const out = [];
  for (const run of source.match(/[\u4e00-\u9fa5]+/g) || []) {
    if (run.length === 1) out.push(run);
    for (let i = 0; i < run.length - 1; i += 1) out.push(run.slice(i, i + 2));
  }
  for (const word of source.match(/[a-z0-9_+#.]{2,}/g) || []) out.push(word);
  return out;
}

export function tokensOf(text) {
  return tokenize(text).join(' ');
}

function queryTokens(question) {
  const seen = new Set();
  const out = [];
  for (const token of tokenize(question)) {
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= MAX_QUERY_TOKENS) break;
  }
  return out;
}

function clockOf(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function hashOf(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

function signatureOf(store, courseId) {
  const tr = store.db
    .prepare(
      'SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS maxId, COALESCE(SUM(LENGTH(text)), 0) AS chars FROM transcript_segment WHERE course_id = ?'
    )
    .get(courseId);
  const kp = store.db
    .prepare(
      "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM knowledge_point WHERE course_id = ? AND state = 'active'"
    )
    .get(courseId);
  return `t${Number(tr.n)}:${Number(tr.maxId)}:${Number(tr.chars)}|k${Number(kp.n)}:${Number(kp.t)}`;
}

function kpBlocks(kps) {
  return kps.map((kp) => {
    const body = [kp.summary || '', ...(kp.points || []).map((p) => `- ${p}`)]
      .filter(Boolean)
      .join('\n');
    const code = kp.codeText ? `\n代码：\n${kp.codeText}` : '';
    return {
      source: 'kp',
      refId: kp.id,
      startMs: kp.startMs,
      endMs: kp.endMs,
      kpId: kp.id,
      kpTitle: kp.title,
      text: `${body}${code}`.trim(),
      tokens: tokensOf(`${kp.title}\n${body}${code}`)
    };
  });
}

function transcriptBlocks(segments, kps, slideTurns) {
  const blocks = [];
  let current = [];
  let chars = 0;
  let nextSlide = 0;

  const flush = (keepOverlap = true) => {
    if (!current.length) return;
    const text = current
      .map((s) => s.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length >= CHUNK_MIN_CHARS) {
      const startMs = current[0].startMs;
      const endMs = current[current.length - 1].endMs;
      let kpId = null;
      let kpTitle = null;
      let best = 0;
      for (const kp of kps) {
        const overlap = Math.min(endMs, kp.endMs) - Math.max(startMs, kp.startMs);
        if (overlap > best) {
          best = overlap;
          kpId = kp.id;
          kpTitle = kp.title;
        }
      }
      blocks.push({
        source: 'transcript',
        refId: current[0].id,
        startMs,
        endMs,
        kpId,
        kpTitle,
        text,
        tokens: tokensOf(text)
      });
    }
    // 保留一小段重叠，避免答案刚好跨在切分点上；遇到长停顿/切页则不重叠
    const tail = current[current.length - 1];
    const canKeep = keepOverlap && current.length > 1 && tail && tail.text.length <= CHUNK_OVERLAP_CHARS;
    current = canKeep ? [tail] : [];
    chars = canKeep ? tail.text.length : 0;
  };

  for (const seg of segments) {
    while (nextSlide < slideTurns.length && slideTurns[nextSlide] <= seg.startMs) {
      nextSlide += 1;
      if (current.length) flush(false);
    }
    const last = current[current.length - 1];
    const gap = last ? seg.startMs - last.endMs : 0;
    if (current.length && (chars + seg.text.length > CHUNK_TARGET_CHARS || gap > CHUNK_GAP_MS)) {
      flush(gap <= CHUNK_GAP_MS);
    }
    current.push(seg);
    chars += seg.text.length;
  }
  flush();
  return blocks;
}

function rebuildIndex(store, courseId, log = () => {}) {
  const db = store.db;
  const signature = signatureOf(store, courseId);
  const kps = store
    .listKnowledgePoints(courseId)
    .filter((kp) => kp.state === 'active')
    .sort((a, b) => a.startMs - b.startMs);
  const segments = db
    .prepare(
      'SELECT id, start_ms AS startMs, end_ms AS endMs, text FROM transcript_segment WHERE course_id = ? ORDER BY start_ms, id'
    )
    .all(courseId);
  const slideTurns = db
    .prepare('SELECT first_ms AS firstMs FROM slide WHERE course_id = ? ORDER BY first_ms')
    .all(courseId)
    .map((row) => Number(row.firstMs));
  const blocks = [...kpBlocks(kps), ...transcriptBlocks(segments, kps, slideTurns)];
  const now = Math.floor(Date.now() / 1000);
  let inserted = 0;

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM doc_chunk WHERE course_id = ?').run(courseId);
    const ins = db.prepare(`
      INSERT OR IGNORE INTO doc_chunk
        (course_id, source, ref_id, start_ms, end_ms, kp_id, kp_title, text, tokens, content_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const block of blocks) {
      const hash = hashOf(`${courseId}|${block.source}|${block.refId}|${block.startMs}|${block.text}`);
      const res = ins.run(
        courseId,
        block.source,
        block.refId == null ? null : Math.round(block.refId),
        block.startMs == null ? null : Math.round(block.startMs),
        block.endMs == null ? null : Math.round(block.endMs),
        block.kpId == null ? null : Math.round(block.kpId),
        block.kpTitle || null,
        block.text,
        block.tokens,
        hash,
        now
      );
      inserted += Number(res.changes || 0);
    }
    db.prepare(`
      INSERT INTO index_state (course_id, signature, chunks, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(course_id) DO UPDATE SET
        signature = excluded.signature, chunks = excluded.chunks, updated_at = excluded.updated_at
    `).run(courseId, signature, inserted, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  log('rag', '索引重建完成', { courseId, chunks: inserted, kps: kps.length, segments: segments.length });
  return { courseId, chunks: inserted, signature };
}

export function ensureIndex(store, courseId, log = () => {}) {
  if (!courseId) return null;
  const signature = signatureOf(store, courseId);
  const row = store.db.prepare('SELECT signature, chunks FROM index_state WHERE course_id = ?').get(courseId);
  if (row && row.signature === signature) {
    return { courseId, chunks: Number(row.chunks || 0), signature, rebuilt: false };
  }
  const out = rebuildIndex(store, courseId, log);
  return { ...out, rebuilt: true };
}

export function reindex(store, courseId, log = () => {}) {
  return rebuildIndex(store, courseId, log);
}

function jaccard(a, b) {
  let hit = 0;
  for (const token of a) if (b.has(token)) hit += 1;
  return hit / Math.max(1, a.size + b.size - hit);
}

/**
 * 检索课程内的字幕/知识点分块。
 * @returns {Array<{source:string, text:string, startMs:number, endMs:number, kpId:number|null,
 *   kpTitle:string|null, score:number, blockId:number}>}
 */
export function search(store, courseId, question, { anchorMs = null, limit = 10, log = () => {} } = {}) {
  if (!courseId) return [];
  ensureIndex(store, courseId, log);
  const tokens = queryTokens(question);
  if (!tokens.length) return [];
  const match = tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
  let rows = [];
  try {
    rows = store.db
      .prepare(`
        SELECT c.id, c.source, c.text, c.start_ms AS startMs, c.end_ms AS endMs,
               c.kp_id AS kpId, c.kp_title AS kpTitle, c.tokens,
               bm25(doc_chunk_fts) AS rank
        FROM doc_chunk_fts
        JOIN doc_chunk c ON c.id = doc_chunk_fts.rowid
        WHERE doc_chunk_fts MATCH ? AND c.course_id = ?
        ORDER BY rank
        LIMIT 40
      `)
      .all(match, courseId);
  } catch (err) {
    log('rag', 'FTS 查询失败，回退空结果', { courseId, error: String(err?.message || err).slice(0, 160) });
    return [];
  }
  if (!rows.length) return [];

  const maxRank = Math.max(...rows.map((row) => -Number(row.rank || 0)), 1e-6);
  const qSet = new Set(tokens);
  const scored = rows.map((row) => {
    const rankScore = Math.max(0, -Number(row.rank || 0)) / maxRank;
    let score = rankScore;
    if (row.kpTitle) {
      const titleTokens = new Set(tokenize(row.kpTitle));
      let hit = 0;
      for (const token of titleTokens) if (qSet.has(token)) hit += 1;
      if (hit) score += 0.35 * Math.min(1, hit / Math.max(1, qSet.size));
    }
    if (row.source === 'kp') score += 0.08;
    if (anchorMs != null && row.startMs != null && row.endMs != null) {
      const anchor = Number(anchorMs);
      const dist =
        anchor >= row.startMs && anchor <= row.endMs
          ? 0
          : Math.min(Math.abs(anchor - row.startMs), Math.abs(anchor - row.endMs));
      if (dist < 180000) score += 0.3 * (1 - dist / 180000);
    }
    return { ...row, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const picked = [];
  const pickedTokens = new Set();
  for (const row of scored) {
    const tokenSet = new Set(String(row.tokens || '').split(' ').filter(Boolean));
    let duplicate = false;
    for (const chosen of pickedTokens) {
      if (jaccard(tokenSet, chosen) > 0.82) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;
    picked.push(row);
    pickedTokens.add(tokenSet);
    if (picked.length >= limit) break;
  }
  return picked;
}

function truncateText(text, limit) {
  const value = String(text || '');
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  const nl = cut.lastIndexOf('\n');
  return `${(nl > limit * 0.5 ? cut.slice(0, nl) : cut).trim()}…`;
}

/**
 * 拼装带来源编号的上下文。返回的 sources 会随回答落库，用于界面展示与跳转。
 */
export function assembleContext(store, courseId, question, { anchorMs = null, budgetChars = CONTEXT_DEFAULT, log = () => {} } = {}) {
  const course = store.getCourseById(courseId);
  if (!course) return null;
  const kps = store.listKnowledgePoints(courseId).filter((kp) => kp.state === 'active');
  const hits = search(store, courseId, question, { anchorMs, limit: 10, log });
  if (!hits.length) return null;

  const reliable = course.platform !== 'bilibili_desktop';
  const header = reliable
    ? `课程：${course.title || '未命名'}（时长 ${clockOf(course.durationSec ? Number(course.durationSec) * 1000 : course.totalDurationMs)}，共 ${kps.length} 个知识点）`
    : `课程：${course.title || '未命名'}（共 ${kps.length} 个知识点）`;
  const blocks = [];
  const sources = [];
  let used = header.length;
  for (const hit of hits) {
    const sourceId = `S${sources.length + 1}`;
    const seg = `第${sources.length + 1}段`;
    const label = reliable
      ? hit.source === 'kp'
        ? `[${sourceId}] [kp:${hit.kpId}] [${clockOf(hit.startMs)}–${clockOf(hit.endMs)}] ${hit.kpTitle || ''}`
        : `[${sourceId}] [字幕 ${clockOf(hit.startMs)}–${clockOf(hit.endMs)}]`
      : hit.source === 'kp'
        ? `[${sourceId}] [kp:${hit.kpId}] ${seg} ${hit.kpTitle || ''}`
        : `[${sourceId}] [字幕 ${seg}]`;
    const block = `${label}\n${truncateText(hit.text, MAX_BLOCK_CHARS)}`;
    if (used + block.length + 2 > budgetChars) break;
    blocks.push(block);
    sources.push({
      sourceId,
      kind: hit.source,
      kpId: hit.kpId == null ? null : Number(hit.kpId),
      title: hit.source === 'kp' ? hit.kpTitle || `知识点 #${hit.kpId}` : '课程原话',
      startMs: Number(hit.startMs || 0),
      endMs: Number(hit.endMs || 0),
      timeReliable: reliable
    });
    used += block.length + 2;
  }
  if (!blocks.length) return null;

  const context = [header, '', ...blocks].join('\n');
  const refs = sources.map((source) => ({
    sourceId: source.sourceId,
    kind: source.kind,
    kpId: source.kpId,
    title: source.title,
    startMs: source.startMs,
    endMs: source.endMs,
    timeReliable: source.timeReliable
  }));
  return {
    context,
    sources,
    refs,
    chars: context.length,
    budgetChars,
    picked: blocks.length,
    truncated: used >= budgetChars - 80,
    injected: true
  };
}

export function stats(store) {
  const rows = store.db
    .prepare(`
      SELECT s.course_id AS courseId, s.chunks, s.updated_at AS updatedAt, c.title
      FROM index_state s LEFT JOIN course c ON c.id = s.course_id
      ORDER BY s.updated_at DESC
    `)
    .all();
  const totals = store.db
    .prepare('SELECT COUNT(*) AS chunks, COUNT(DISTINCT course_id) AS courses FROM doc_chunk')
    .get();
  return {
    ok: true,
    totalChunks: Number(totals.chunks || 0),
    courses: Number(totals.courses || 0),
    items: rows.map((row) => ({
      courseId: Number(row.courseId),
      title: row.title || `#${row.courseId}`,
      chunks: Number(row.chunks || 0),
      updatedAt: Number(row.updatedAt || 0) * 1000
    }))
  };
}
