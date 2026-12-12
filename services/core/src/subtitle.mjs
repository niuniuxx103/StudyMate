/**
 * 字幕清洗与切分（P2）。
 * 铁律：不改写原文，只做清洗（空白/零宽/语气词）、断句合并与时间轴校正。
 */
const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/g;
const FILLER_ONLY = /^(啊|嗯|呃|额|哦|噢|唉|哈+|嘿|那个|然后呢|对吧|是吧|好|好的)+[。，,.！!？?]*$/;
const END_PUNCT = /[。！？!?；;…]$/;

export function normalizeSegments(raw, fallbackSource = 'official_sub') {
  const allowed = new Set(['official_sub', 'ai_sub', 'asr', 'manual_note']);
  const cleaned = [];
  for (const item of raw || []) {
    const text = String(item?.text ?? '')
      .replace(ZERO_WIDTH, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || FILLER_ONLY.test(text)) continue;
    let startMs = Math.max(0, Math.round(Number(item?.startMs) || 0));
    let endMs = Math.round(Number(item?.endMs) || startMs);
    if (endMs <= startMs) endMs = startMs + 400;
    cleaned.push({
      startMs,
      endMs,
      text,
      source: allowed.has(item?.source) ? item.source : fallbackSource,
      lang: item?.lang ? String(item.lang) : null,
      confidence: Number.isFinite(Number(item?.confidence)) ? Number(item.confidence) : null
    });
  }

  cleaned.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged = [];
  for (const cue of cleaned) {
    const prev = merged[merged.length - 1];
    // 完全重复的 cue（接口重放）只留一条，必须先于合并判断
    if (prev && prev.text === cue.text && cue.startMs - prev.startMs < 3000) continue;
    if (
      prev &&
      cue.startMs - prev.endMs < 300 &&
      !END_PUNCT.test(prev.text) &&
      prev.text.length + cue.text.length <= 14 &&
      prev.lang === cue.lang
    ) {
      prev.text = `${prev.text}${cue.text}`;
      prev.endMs = Math.max(prev.endMs, cue.endMs);
      continue;
    }
    merged.push({ ...cue });
  }
  return merged;
}

/** 覆盖统计：按并集算，回看不重复计 */
export function coverageOf(segments, durationMs = 0) {
  const spans = (segments || [])
    .map((s) => [Math.max(0, s.startMs), Math.max(s.startMs, s.endMs)])
    .sort((a, b) => a[0] - b[0]);
  const union = [];
  for (const [s, e] of spans) {
    const last = union[union.length - 1];
    if (last && s <= last[1] + 1000) last[1] = Math.max(last[1], e);
    else union.push([s, e]);
  }
  const coveredMs = union.reduce((sum, [s, e]) => sum + (e - s), 0);
  return {
    coveredMs,
    coverage: union,
    ratio: durationMs > 0 ? Math.min(1, coveredMs / durationMs) : null
  };
}

export function granularityOf(segments) {
  const durs = (segments || []).map((s) => Math.max(0, s.endMs - s.startMs)).sort((a, b) => a - b);
  if (!durs.length) return { medianMs: null, p90Ms: null };
  return {
    medianMs: durs[Math.floor(durs.length / 2)],
    p90Ms: durs[Math.min(durs.length - 1, Math.floor(durs.length * 0.9))]
  };
}

/**
 * 切分为知识点候选段。
 * 优先在课件翻页处切（若有 slide 时间点），其次长停顿，最后按最大时长兜底。
 */
export function buildBlocks(segments, { maxMs = 180000, minMs = 45000, gapCutMs = 12000, slideTurns = [] } = {}) {
  const list = (segments || []).slice().sort((a, b) => a.startMs - b.startMs);
  if (!list.length) return [];
  const turns = (slideTurns || []).slice().sort((a, b) => a - b);
  const blocks = [];
  let current = null;
  let turnIdx = 0;

  const flush = () => {
    if (current && current.segments.length) blocks.push(current);
    current = null;
  };

  for (const seg of list) {
    if (!current) {
      current = { startMs: seg.startMs, endMs: seg.endMs, segments: [seg] };
      continue;
    }
    while (turnIdx < turns.length && turns[turnIdx] <= current.startMs) turnIdx += 1;
    const gap = seg.startMs - current.endMs;
    const span = seg.endMs - current.startMs;
    const turn = turnIdx < turns.length && turns[turnIdx] <= seg.startMs ? turns[turnIdx] : null;
    const canCut = current.endMs - current.startMs >= minMs;
    if (gap > gapCutMs && canCut) {
      flush();
      current = { startMs: seg.startMs, endMs: seg.endMs, segments: [seg] };
      continue;
    }
    if (turn != null && canCut) {
      flush();
      turnIdx += 1;
      current = { startMs: seg.startMs, endMs: seg.endMs, segments: [seg] };
      continue;
    }
    if (span >= maxMs) {
      flush();
      current = { startMs: seg.startMs, endMs: seg.endMs, segments: [seg] };
      continue;
    }
    current.segments.push(seg);
    current.endMs = Math.max(current.endMs, seg.endMs);
  }
  flush();

  // 过短合并：并入后一段；最后一段并入前一段
  for (let i = 0; i < blocks.length - 1; i++) {
    if (blocks[i].endMs - blocks[i].startMs < minMs) {
      const next = blocks[i + 1];
      next.startMs = Math.min(next.startMs, blocks[i].startMs);
      next.segments = blocks[i].segments.concat(next.segments);
      blocks.splice(i, 1);
      i -= 1;
    }
  }
  while (blocks.length > 1 && blocks[blocks.length - 1].endMs - blocks[blocks.length - 1].startMs < minMs) {
    const last = blocks.pop();
    const prev = blocks[blocks.length - 1];
    prev.endMs = Math.max(prev.endMs, last.endMs);
    prev.segments = prev.segments.concat(last.segments);
  }
  return blocks.map((b) => ({ startMs: b.startMs, endMs: b.endMs, segments: b.segments }));
}

export function blockText(block, maxChars = 1500) {
  const parts = (block?.segments || []).map((s) => s.text);
  let text = parts.join('');
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
  return text;
}

export function clockOf(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}
