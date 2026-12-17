/**
 * P2 编排：字幕入库归一化 → 知识点抽取（DeepSeek）→ 悬浮窗推送 → 对话与用量。
 * 约定：一份课件/一节课的 KP 生成是幂等的，可重复触发；用 job_item 记录进度，崩溃后从断点继续。
 */
import crypto from 'node:crypto';
import { EVENTS } from '@cc/shared';
import { normalizeSegments, coverageOf, granularityOf, buildBlocks, blockText, clockOf } from './subtitle.mjs';
import { assembleContext as assembleRagContext } from './retrieval.mjs';
import { BRAND } from './brand.mjs';

const MAX_KP_PER_COURSE = 80;
/**
 * 抽取提示词 v2：除了标题/一句话/要点，还要求留下「讲解草稿 / 例子 / 易错 / 原文摘录」。
 * 摘录必须是字幕原句，导出阶段按它回查证据，讲解才不是无源之水。
 */
const SYSTEM_KP = `你是一名严谨的课程助教，负责把课程字幕整理成知识点，并留下可供后续讲解引用的证据。
只输出 JSON 对象，不要 Markdown 代码块，不要解释。JSON 结构：
{"title":"不超过20字的知识点标题","summary":"一句话概括（不超过80字）","points":["要点1","要点2","要点3"],"tags":["标签1","标签2"],"code":"可选，若讲到代码则给出关键代码片段，否则为空字符串","explain":"讲解草稿 60-120 字","example":{"kind":"code|case|formula|none","text":"课程里真有的例题/代码/公式"},"pitfall":"0-1 条易错，带触发条件","quotes":["逐字摘录的字幕短句 2-3 条"]}
要求：
1. 忠于字幕原文，不添加字幕里没有的事实；字幕有口误时可依据上下文修正术语。
2. points 2-5 条，每条 10-40 字，写清"是什么/为什么/怎么做"。
3. explain 是给笔记用的讲解草稿：回答"为什么这样做、怎么一步步推出来、和前面哪个概念接得上"，不要重复 summary。
4. example 只在材料里真有例题/公式/代码时填写，没有就 kind 用 none、text 用空串，禁止自编题目；pitfall 只从"注意/易错/不能/边界/越界/溢出"等原话提炼，没有就空字符串。
5. quotes 必须是字幕里的原句片段（逐字复制，不要改写、不要补全），后续导出会按它回查证据；不要放寒暄与广告。
6. 分工：字幕回答“说了什么”，板书/课件 OCR 回答“写了什么”。概念、解释以字幕为准；题目、公式、代码只信 OCR 原图，code 字段优先用它，不要自己编代码。两者冲突时分别保留，不得用其中一方覆盖另一方。
7. 如果这段只是寒暄、广告、无信息量的过渡，返回 {"skip":true}。`;

const SYSTEM_CHAT = `你是这门课程的 AI 助教。回答要求：
1. 优先依据给出的课程资料作答；资料没有的内容可以补充通用知识，但要先写"课程资料未覆盖"，再明确写"以下是通用知识"，不要编造课程内容。
2. 引用规则：资料中的来源编号形如 [S1]；每个结论必须在句末标注至少一个 [S#] 来源编号，即使同时引用了知识点，也要保留 [S#]。引用知识点时同时标注 [kp:编号] 与视频时间 [mm:ss]，例如 [S1] [kp:12] [03:24]。来源编号必须来自资料，不得编造。
3. 用中文，条理清晰，可以使用 Markdown（标题、列表、表格）；代码必须放在带语言标注的围栏代码块里。
4. 先给结论再展开，避免空泛客套。
5. 不要声称"看过视频/图片"；图片内容只来自本地 OCR 文本。`;

/** 桌面客户端没有可靠时间轴：禁止把分秒写进回答 */
const SYSTEM_CHAT_DESKTOP = `你是这门课程的 AI 助教。回答要求：
1. 优先依据给出的课程资料作答；资料没有的内容可以补充通用知识，但要先写"课程资料未覆盖"，再明确写"以下是通用知识"，不要编造课程内容。
2. 引用规则：资料中的来源编号形如 [S1]；每个结论必须在句末标注至少一个 [S#]。引用知识点时只标注 [kp:编号] 和「第几段」。不要写具体时间，不要写分和秒，不要写「见某分某秒」。来源编号必须来自资料，不得编造。
3. 用中文，条理清晰，可以使用 Markdown（标题、列表、表格）；代码必须放在带语言标注的围栏代码块里。
4. 先给结论再展开，避免空泛客套。
5. 不要声称"看过视频/图片"；图片内容只来自本地 OCR 文本。`;

const SYSTEM_CHAT_GENERAL = `你是"${BRAND}"学习助手，面向学生提供通用问答与学习建议。要求：
1. 当前没有课程上下文，按通用知识回答；不要声称看过课程、视频或图片。
2. 用中文，条理清晰，可以使用 Markdown（标题、列表、表格）；代码必须放在带语言标注的围栏代码块里。
3. 不确定的内容要说明不确定性，不要编造事实。
4. 先给结论再展开，避免空泛客套。`;

/** 提示词版本：随回答落库，便于 A/B 与问题回溯 */
const PROMPT_VERSION = 'chat-v2';

export function courseTimeReliable(course) {
  return course?.platform !== 'bilibili_desktop';
}

/**
 * 只剥视频语境里的时间码。IP、钟点、比例、URL 原样保留。
 * 与 apps/desktop/src/renderer/src/course/helpers.ts 保持同一套规则。
 * 钟点本体：前面不能是点分数字，后面不能再接数字（否则会吃掉 127.0.0.1:17890）。
 */
const VIDEO_CLOCK = /(?<![\d.])\d{1,2}:\d{2}(?::\d{2})?(?!\d)/.source;
const VIDEO_SPAN = `${VIDEO_CLOCK}(?:\\s*[-–—~到至]\\s*${VIDEO_CLOCK})?`;

export function stripVideoClocks(text) {
  const urls = [];
  let s = String(text || '').replace(/https?:\/\/[^\s]+/gi, (url) => {
    urls.push(url);
    return `\uE000${urls.length - 1}\uE001`;
  });
  s = s.replace(new RegExp(`[（(]\\s*(?:见\\s*)?${VIDEO_SPAN}\\s*[)）]`, 'g'), '');
  s = s.replace(new RegExp(`\\[\\s*${VIDEO_SPAN}\\s*\\]`, 'g'), '');
  // 尾部 \s* 要把被删片段后面的空格一起吃掉，否则中文里会留一格（“讲到这里 才收尾”）
  s = s.replace(
    new RegExp(`(这段|视频|讲到这里|第\\s*\\d+\\s*分(?:钟)?)\\s*(?:[在于见]\\s*)?${VIDEO_SPAN}(?:\\s*处)?\\s*`, 'g'),
    '$1'
  );
  s = s.replace(new RegExp(`见\\s*${VIDEO_SPAN}(?:\\s*处)?\\s*`, 'g'), '');
  s = s.replace(new RegExp(`(?:在|于)\\s*${VIDEO_SPAN}\\s*处\\s*`, 'g'), '');
  s = s.replace(/\uE000(\d+)\uE001/g, (_, index) => urls[Number(index)]);
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/[ \t]+([，。！？、；])/g, '$1');
  return s.trim();
}

/** 桌面端知识点标题/摘要写入前调用。剥完不能是空串，纯时间则退回 fallback。 */
export function kpTextForStore(text, fallback) {
  const next = stripVideoClocks(text).trim();
  if (next) return next;
  const safe = String(fallback ?? '').trim();
  if (!safe) throw new Error('知识点文本剥离后为空');
  return safe;
}
/** 课程上下文注入预算（字符），约 1.5 字/token */
const CHAT_CONTEXT_CHARS = Number(process.env.CC_CHAT_CONTEXT_CHARS || 3200);
/** RAG 开关：off 时退回原来的字面 bigram 加权重排 */
const RAG_MODE = process.env.CC_RAG_MODE || 'lexical';
/** 单个知识点块的最大长度，超出按行边界截断 */
const KP_BLOCK_CHARS = 360;

function truncateLine(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const nl = cut.lastIndexOf('\n');
  return (nl > limit * 0.5 ? cut.slice(0, nl) : cut) + '…';
}

/** 校验模型回答里的来源编号与知识点编号，防止引用不存在的资料 */
function validateCitations(content, sources, kpIds) {
  const text = String(content || '');
  const validSources = new Set((sources || []).map((s) => s.sourceId));
  const sourceCites = [...new Set([...text.matchAll(/\[S(\d+)\]/g)].map((m) => `S${m[1]}`))];
  const kpCites = [...new Set([...text.matchAll(/\[kp:(\d+)\]/g)].map((m) => Number(m[1])))];
  return {
    citedSources: sourceCites.length,
    citedKps: kpCites.length,
    invalidSources: sourceCites.filter((id) => !validSources.has(id)),
    invalidKps: kpCites.filter((id) => !kpIds.has(id))
  };
}

function bigrams(text) {
  const s = String(text || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
    .toLowerCase();
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function textOfKp(kp) {
  return `${kp.title}${(kp.points || []).join('')}${kp.summary || ''}`;
}

export function createP2({ store, log = () => {}, emit = () => {}, llm }) {
  const state = {
    courseId: null,
    /** 课程库手动切换的当前课程：优先于采集场景课程，直到再次切换 */
    selectedCourseId: null,
    selectedAt: null,
    jobId: null,
    running: false,
    pending: false,
    timer: null,
    pipeline: { state: 'idle', done: 0, total: 0, error: null, message: null, lastAt: null },
    degradations: new Map(),
    aborters: new Map()
  };

  function emitState() {
    emit(EVENTS.P2_STATE, status());
  }

  function subtitleSnapshot(courseId) {
    if (!courseId) return null;
    const stats = store.transcriptStats(courseId);
    const course = store.getCourseById(courseId);
    const cues = store.allTranscript(courseId);
    const cov = coverageOf(cues, Number(course?.totalDurationMs || 0));
    const gran = granularityOf(cues);
    const langs = stats.langs.filter((l) => l.lang).map((l) => l.lang);
    return {
      segments: stats.segments,
      chars: stats.chars,
      durationMs: Number(course?.totalDurationMs || 0),
      firstMs: stats.minStartMs,
      lastMs: stats.maxEndMs,
      coveredMs: cov.coveredMs,
      coverageRatio: cov.ratio,
      medianCueMs: gran.medianMs,
      p90CueMs: gran.p90Ms,
      lang: langs[0] || null,
      langs: stats.langs
    };
  }

  function degradationOf(courseId) {
    if (!courseId) return null;
    if (state.degradations.has(courseId)) return state.degradations.get(courseId);
    const stats = store.transcriptStats(courseId);
    if (stats.segments === 0) {
      return { kind: 'no_subtitle', message: '该课程没有可用字幕，已降级为只截课件；知识点与对话暂不可用。' };
    }
    const sub = subtitleSnapshot(courseId);
    if (sub.coverageRatio != null && sub.coverageRatio < 0.2) {
      return { kind: 'low_coverage', message: `字幕覆盖仅 ${(sub.coverageRatio * 100).toFixed(0)}%，知识点可能不完整。` };
    }
    return null;
  }

  function status(courseId = state.selectedCourseId ?? state.courseId) {
    const key = llm.keyInfo();
    const sub = subtitleSnapshot(courseId);
    const kps = courseId ? store.recentKnowledgePoints(courseId, 6) : [];
    const today = store.usageSummary({ fromMs: Date.now() - 86400000, toMs: Date.now() + 60000, courseId });
    const course = courseId ? store.getCourseById(courseId) : null;
    return {
      key,
      courseId,
      courseTitle: course?.title || null,
      selectedCourseId: state.selectedCourseId,
      selectedAt: state.selectedAt,
      subtitle: sub,
      degraded: degradationOf(courseId),
      pipeline: state.pipeline,
      kps,
      lastKp: kps[0] || null,
      usageToday: {
        requests: today.totals.requests,
        promptTokens: today.totals.promptTokens,
        completionTokens: today.totals.completionTokens,
        costCny: today.totals.costCny
      }
    };
  }

  /** 课程库切换当前课程：只改对话/展示上下文，不碰采集会话与库内课程行 */
  function selectCourse(courseId) {
    const id = Number(courseId);
    const course = Number.isFinite(id) ? store.getCourseById(id) : null;
    if (!course) return { ok: false, error: { code: 'NO_COURSE', message: '课程不存在' } };
    state.selectedCourseId = course.id;
    state.selectedAt = Date.now();
    state.courseId = course.id;
    state.degradations.delete(course.id);
    emitState();
    log('course', '切换当前课程', { courseId: course.id, title: course.title });
    return { ok: true, ...status(course.id) };
  }

  function ingestSubtitles({ courseId, sessionId, segments, lang, source, note, late = false }) {
    // 迟到分片（切课后的 ASR 尾段）只入库和补知识点，不把当前课程上下文拉回旧课
    if (!late) state.courseId = courseId;
    if (String(note || '').startsWith('no-subtitle')) {
      state.degradations.set(courseId, {
        kind: 'no_subtitle',
        message: '该视频没有字幕轨（接口返回为空），已降级为只截课件；知识点与对话暂不可用。'
      });
    } else {
      state.degradations.delete(courseId);
    }
    const normalized = normalizeSegments(segments, source || 'official_sub').map((c) => ({ ...c, lang: c.lang || lang || null }));
    let replaced = 0;
    let unchanged = false;
    // 一次性拉到整段官方字幕时按覆盖范围替换旧字幕，避免清洗规则变化/重复拉取留下多套文本。
    // 但只有内容实质变化才替换：签名一致时跳过删除与作废，保证重复进课零模型调用。
    if (normalized.length >= 50) {
      const fromMs = Math.max(0, Math.min(...normalized.map((c) => c.startMs)) - 1000);
      const toMs = Math.max(...normalized.map((c) => c.endMs)) + 1000;
      const incoming = crypto
        .createHash('sha256')
        .update(
          normalized
            .filter((c) => c.source === 'official_sub' || c.source === 'ai_sub')
            .map((c) => `${Math.round(c.startMs)}:${String(c.text || '').trim()}`)
            .join('\n')
        )
        .digest('hex')
        .slice(0, 32);
      const existing = store.transcriptSignature(courseId, fromMs, toMs);
      unchanged = Boolean(existing) && existing === incoming;
      if (!unchanged) {
        replaced = store.replaceTranscriptRange(courseId, fromMs, toMs);
        if (replaced > 0) {
          // 只作废自动生成的知识点；manual 速记必须保持 active
          const superseded = store.supersedeKnowledgePoints(courseId, fromMs, toMs);
          log('subtitle', '字幕内容变化，旧自动知识点置为过期', { courseId, replaced, superseded });
        }
        const course = store.getCourseById(courseId);
        if (course?.totalDurationMs) {
          const beyond = Number(course.totalDurationMs) + 1000;
          if (store.trimTranscriptBeyond(courseId, beyond) > 0) {
            store.supersedeKnowledgePoints(courseId, beyond, Number.MAX_SAFE_INTEGER);
          }
        }
      } else {
        log('subtitle', '字幕内容未变化，跳过替换与重新生成', { courseId, segments: normalized.length });
      }
    }
    const inserted = normalized.length ? store.addTranscriptSegments(courseId, sessionId, normalized) : { inserted: 0 };
    const added = Number(inserted.inserted || 0);
    // 覆盖率：字幕覆盖时长 / 课程总时长。低于 60% 时桌面端保留 ASR 补洞，
    // 高于阈值则优先用字幕，不再重复转写。日志用于课后复盘每节课走的路径。
    const courseRow = store.getCourseById(courseId);
    const trackSource = normalized[0]?.source || source || null;
    // ASR 分片很频繁，不做全表覆盖统计；只有字幕轨入库时算一次覆盖率。
    let cov = { coveredMs: 0, ratio: null };
    if (trackSource !== 'asr' && courseRow) {
      const tracks = store
        .allTranscript(courseId)
        .filter((s) => s.source === 'official_sub' || s.source === 'ai_sub');
      cov = coverageOf(tracks, Number(courseRow.totalDurationMs || 0));
    }
    log('subtitle', '字幕入库', {
      courseId,
      incoming: (segments || []).length,
      normalized: normalized.length,
      replaced,
      unchanged,
      added,
      lang: lang || null,
      note: note || null,
      source: trackSource,
      coveredMs: cov.coveredMs,
      coverage: cov.ratio,
      route:
        trackSource === 'asr'
          ? 'asr'
          : cov.ratio != null && cov.ratio >= 0.6
            ? 'subtitle'
            : 'subtitle+asr'
    });
    if (!unchanged) {
      if (added > 0) {
        emitState();
        schedule(courseId);
      } else if (replaced > 0) {
        emitState();
        schedule(courseId);
      } else if (note) {
        emitState();
      }
    }
    return { added, normalized: normalized.length, unchanged, note: note || null };
  }

  const lastTouch = new Map();
  function touch(courseId) {
    if (!courseId) return { ok: false };
    const last = lastTouch.get(courseId) || 0;
    if (Date.now() - last < 60000) return { ok: true, throttled: true };
    lastTouch.set(courseId, Date.now());
    schedule(courseId);
    return { ok: true };
  }

  function schedule(courseId) {
    if (!courseId) return;
    if (state.running) {
      state.pending = true;
      return;
    }
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      run(courseId).catch((err) => {
        log('kp', '任务异常', { message: String(err?.message || err) });
        state.pipeline = { ...state.pipeline, state: 'error', error: String(err?.message || err), lastAt: Date.now() };
        emitState();
      });
    }, 4000);
  }

  function parseKp(raw, block) {
    let text = String(raw || '').trim();
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) text = fence[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) text = text.slice(start, end + 1);
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      return { fallback: true, reason: 'json_parse' };
    }
    if (obj?.skip) return { skip: true };
    const title = String(obj.title || '').trim().slice(0, 60);
    if (!title) return { fallback: true, reason: 'no_title' };
    const points = (Array.isArray(obj.points) ? obj.points : [])
      .map((p) => String(p || '').trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((p) => p.slice(0, 120));
    const tags = (Array.isArray(obj.tags) ? obj.tags : []).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 5);
    const code = String(obj.code || '').trim().slice(0, 2000);
    // 讲解草稿 / 例子 / 易错 / 原文摘录：只作为后续导出的材料，不写入 knowledge_point 的既有列
    const explain = String(obj.explain || '').trim().slice(0, 400) || null;
    const exampleRaw = obj.example && typeof obj.example === 'object' ? obj.example : {};
    let exampleKind = String(exampleRaw.kind || '').trim();
    if (!['code', 'case', 'formula', 'none'].includes(exampleKind)) exampleKind = exampleRaw.text ? 'case' : 'none';
    const exampleText = String(exampleRaw.text || '').trim().slice(0, 400);
    if (!exampleText) exampleKind = 'none';
    const pitfall = String(obj.pitfall || '').trim().slice(0, 120) || null;
    const quotes = (Array.isArray(obj.quotes) ? obj.quotes : [])
      .map((q) => String(q || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .map((q) => q.slice(0, 80));
    return {
      title,
      summary: String(obj.summary || '').trim().slice(0, 200) || null,
      points: points.length ? points : [String(obj.summary || title).slice(0, 60)],
      tags,
      codeText: code || null,
      explain,
      example: { kind: exampleKind, text: exampleKind === 'none' ? '' : exampleText },
      pitfall,
      quotes
    };
  }

  /** 原文摘录 → 字幕片段：先逐字包含，再按 bigram 重合度兜底；对不上的直接丢弃，不编证据 */
  function resolveQuotes(block, quotes) {
    const segments = block.segments || [];
    const out = [];
    for (const quote of quotes || []) {
      const clean = String(quote || '').replace(/\s+/g, '');
      if (!clean) continue;
      const probe = bigrams(clean);
      let best = null;
      for (const seg of segments) {
        const text = String(seg.text || '');
        if (!text) continue;
        let score = 0;
        if (text.replace(/\s+/g, '').includes(clean)) {
          score = 1;
        } else {
          const current = bigrams(text);
          if (!probe.size || !current.size) continue;
          let hit = 0;
          for (const gram of probe) if (current.has(gram)) hit += 1;
          score = hit / Math.min(probe.size, current.size);
        }
        if (score < 0.5) continue;
        if (!best || score > best.score) best = { seg, score };
      }
      if (!best) continue;
      const ref = `t:${best.seg.id}`;
      if (out.some((row) => row.ref === ref)) continue;
      out.push({
        kind: 't',
        ref,
        startMs: Number(best.seg.startMs || 0),
        endMs: Number(best.seg.endMs || best.seg.startMs || 0),
        quote: String(best.seg.text || '').slice(0, 120),
        confidence: Math.round(best.score * 100) / 100
      });
      if (out.length >= 3) break;
    }
    return out;
  }

  /**
   * 抽取阶段顺手落 kp_note(seed)：讲解草稿 + 可回查的原文摘录。
   * 成本已算在 kp_gen 那次调用里，这里不重复记账；写失败也不影响知识点入库。
   */
  function saveSeedNote({ course, kp, block, parsed, usage, blockHash }) {
    if (typeof store.upsertKpNote !== 'function') return;
    const evidence = resolveQuotes(block, parsed.quotes || []);
    const explain = String(parsed.explain || '').trim();
    if (!explain && !evidence.length) return;
    const pitfalls = parsed.pitfall ? [{ text: String(parsed.pitfall).slice(0, 80), evidence: evidence[0]?.ref || '' }] : [];
    try {
      store.upsertKpNote({
        courseId: course.id,
        kpId: kp.id,
        template: 'seed',
        promptVersion: 'kp-extract-v2',
        explanation: explain || null,
        exampleText: parsed.example?.text || null,
        exampleKind: parsed.example?.kind || 'none',
        pitfalls: pitfalls.filter((row) => row.evidence),
        links: [],
        evidence,
        sourceHash: blockHash,
        state: explain.length >= 60 ? 'ready' : 'partial',
        model: usage?.model || null,
        promptTokens: 0,
        completionTokens: 0,
        costCny: 0
      });
    } catch (err) {
      log('kp', '讲解草稿写入失败，不影响知识点', { kpId: kp.id, message: String(err?.message || err).slice(0, 160) });
    }
  }

  function fallbackKp(block) {
    const text = blockText(block, 400).replace(/\s+/g, '');
    const sentences = text.split(/[。！？!?；;]/).map((s) => s.trim()).filter((s) => s.length >= 6);
    const title = (sentences[0] || text.slice(0, 18) || '本段内容').slice(0, 20);
    return {
      title,
      summary: '（自动降级：模型未返回结构化结果，仅保留首句）',
      points: (sentences.slice(1, 4).length ? sentences.slice(1, 4) : [text.slice(0, 60)]).map((s) => s.slice(0, 80)),
      tags: ['自动降级'],
      codeText: null,
      explain: null,
      example: { kind: 'none', text: '' },
      pitfall: null,
      quotes: [],
      fallback: true
    };
  }

  /** 该时间段内的板书帧与课件页（OCR 文本），作为知识点生成的事实来源 */
  function visualContext(courseId, block, reliable = true) {
    const lines = [];
    const boards = store.listBoardFrames ? store.listBoardFrames(courseId) : [];
    for (const b of boards) {
      if (b.lastMs < block.startMs - 2000 || b.firstMs > block.endMs + 2000) continue;
      if (b.ocrText && b.ocrText.trim()) {
        const mark = reliable ? ` ${clockOf(b.firstMs)}` : '';
        lines.push(`[b:${b.segmentNo}${mark}] ${String(b.ocrText).slice(0, 400)}`);
      }
      if (lines.length >= 6) break;
    }
    const slides = store.listSlidePages ? store.listSlidePages(courseId) : [];
    for (const s of slides) {
      if (s.lastMs < block.startMs - 2000 || s.firstMs > block.endMs + 2000) continue;
      if (s.titleText && s.titleText.trim()) {
        const mark = reliable ? ` ${clockOf(s.firstMs)}` : '';
        lines.push(`[s:${s.pageNo}${mark}] ${String(s.titleText).slice(0, 200)}`);
      }
      if (lines.length >= 8) break;
    }
    return lines.join('\n');
  }

  async function generateBlock(course, block, key) {
    const text = blockText(block);
    const reliable = courseTimeReliable(course);
    const visual = visualContext(course.id, block, reliable);
    const when = reliable ? `时间：${clockOf(block.startMs)} - ${clockOf(block.endMs)}\n` : '';
    const prompt = `课程：${course.title}\n${when}字幕：\n${text}${
      visual ? `\n\n板书 / 课件 OCR：\n${visual}` : ''
    }`;
    let result = null;
    try {
      result = await llm.jsonChat({
        messages: [
          { role: 'system', content: SYSTEM_KP },
          { role: 'user', content: `${prompt}\n\n请输出 json。` }
        ],
        maxTokens: 1100,
        temperature: 0.2
      });
      store.insertUsage({
        ts: Math.floor(Date.now() / 1000),
        courseId: course.id,
        kind: 'kp_gen',
        model: result.model,
        promptTokens: result.usage.promptTokens,
        cachedTokens: result.usage.cachedTokens,
        completionTokens: result.usage.completionTokens,
        costCny: result.costCny,
        priceVersion: result.priceVersion,
        estimated: result.estimated,
        requestId: result.requestId
      });
      emit(EVENTS.USAGE_UPDATED, { courseId: course.id });
    } catch (err) {
      log('kp', '模型调用失败', { key, code: err.code, message: String(err.message).slice(0, 160) });
      if (err.code === 'NO_KEY') throw err;
      return { kp: fallbackKp(block), usage: null, error: err.code || 'LLM_FAILED' };
    }
    const parsed = parseKp(result.content, block);
    if (parsed.skip) return { skip: true, usage: result };
    if (parsed.fallback) return { kp: fallbackKp(block), usage: result, error: parsed.reason };
    return { kp: parsed, usage: result };
  }

  async function run(courseId) {
    if (state.running) {
      state.pending = true;
      return;
    }
    state.running = true;
    state.courseId = courseId;
    const course = store.getCourseById(courseId);
    const segments = store.allTranscript(courseId);
    if (!course || segments.length < 3) {
      state.running = false;
      state.pipeline = {
        state: 'waiting',
        done: 0,
        total: 0,
        error: null,
        message: segments.length ? '字幕太少，等待播放积累' : '暂无字幕',
        lastAt: Date.now()
      };
      emitState();
      return;
    }
    if (!llm.keyInfo().ready) {
      state.running = false;
      state.pipeline = { state: 'blocked', done: 0, total: 0, error: 'NO_KEY', message: '未配置 DEEPSEEK_API_KEY，知识点生成暂停', lastAt: Date.now() };
      const job = store.ensureJob(courseId, 'segment');
      store.setJobState(job.id, 'paused', { error: 'NO_KEY' });
      emitState();
      return;
    }

    const slides = store.listSlides(courseId);
    const blocks = buildBlocks(segments, { slideTurns: slides.map((s) => s.firstMs) });
    const job = store.ensureJob(courseId, 'segment');
    state.jobId = job.id;
    store.setJobState(job.id, 'running', { error: null });
    const allKps = store.listKnowledgePoints(courseId);
    // 只有 active 的知识点参与“已覆盖时间段”判断，superseded 的需要按新字幕重新生成
    const existing = allKps.filter((kp) => kp.state === 'active');
    // 字幕每录入一批都会重跑全量分块，已覆盖的时间段不能重复生成（既重复扣费，也会让悬浮窗刷屏）
    const coveredByKp = (startMs, endMs) =>
      existing.some((kp) => {
        const span = Math.min(endMs - startMs, kp.endMs - kp.startMs);
        if (span <= 0) return false;
        const overlap = Math.min(endMs, kp.endMs) - Math.max(startMs, kp.startMs);
        return overlap > 0 && overlap >= span * 0.5;
      });
    let done = 0;
    let inserted = 0;
    let failed = 0;
    state.pipeline = { state: 'running', done, total: blocks.length, error: null, message: '正在生成知识点', lastAt: Date.now() };
    emitState();

    try {
      for (const block of blocks) {
        const key = `b:${block.startMs}`;
        // 块内容哈希：同 bvid + 同范围 + 字幕未变时直接命中，跳过模型调用（杜绝重复烧钱）
        const blockHash = crypto
          .createHash('sha256')
          .update(
            `${courseId}|${block.startMs}|${block.segments
              .map((s) => String(s.text || '').trim())
              .join('\n')}`
          )
          .digest('hex')
          .slice(0, 32);
        const items = store.jobItems(job.id);
        const item = items.find((i) => i.itemKey === key);
        if (item && item.state === 'done') {
          done += 1;
          continue;
        }
        if (store.findDedupe(courseId, 'kp', blockHash)) {
          store.upsertJobItem(job.id, key, 'done');
          log('kp', '块内容哈希命中，跳过生成', { courseId, from: clockOf(block.startMs) });
          done += 1;
          continue;
        }
        if (coveredByKp(block.startMs, block.endMs)) {
          store.upsertJobItem(job.id, key, 'done');
          done += 1;
          continue;
        }
        if (existing.length + inserted >= MAX_KP_PER_COURSE) {
          log('kp', '达到单课知识点上限，停止', { courseId, cap: MAX_KP_PER_COURSE });
          break;
        }
        store.upsertJobItem(job.id, key, 'doing');
        const generated = await generateBlock(course, block, key);
        if (generated.skip) {
          store.recordDedupe({ courseId, kind: 'kp', hash: blockHash });
          store.upsertJobItem(job.id, key, 'done');
          done += 1;
          continue;
        }
        const kp = generated.kp;
        const seq = allKps.length + inserted + 1;
        let kpTitle = kp.title;
        let kpSummary = kp.summary;
        if (!courseTimeReliable(course)) {
          kpTitle = kpTextForStore(kp.title, `第${seq}段`);
          if (kp.summary != null && String(kp.summary).trim()) {
            kpSummary = kpTextForStore(kp.summary, kpTitle);
          }
        }
        const hash = crypto
          .createHash('sha256')
          .update(`${courseId}|${block.startMs}|${kpTitle}|${(kp.points || []).join('|')}`)
          .digest('hex')
          .slice(0, 32);
        const dup = store.findKnowledgePointByHash(courseId, hash);
        if (dup) {
          store.recordDedupe({ courseId, kind: 'kp', hash: blockHash, refId: dup.id });
          store.upsertJobItem(job.id, key, 'done');
          done += 1;
          continue;
        }
        try {
          // 知识点配帧：按视频时间点找覆盖它的课件页，让 knowledge_point.slide_id 真正连上
          const frame = store.slideAt(courseId, block.startMs);
          const saved = store.addKnowledgePoint({
            courseId,
            seq,
            title: kpTitle,
            summary: kpSummary,
            points: kp.points,
            spans: [[Math.max(0, block.startMs - 500), block.endMs]],
            slideId: frame?.id ?? null,
            codeText: kp.codeText,
            tags: kp.tags,
            contentHash: hash
          });
          const first = block.segments[0];
          const last = block.segments[block.segments.length - 1];
          store.addCitation(saved.id, first?.id);
          store.addCitation(saved.id, last?.id);
          // 讲解草稿 + 原文摘录：导出时作为深度讲解的输入与证据回查线索
          saveSeedNote({ course, kp: saved, block, parsed: kp, usage: generated.usage, blockHash });
          inserted += 1;
          store.recordDedupe({ courseId, kind: 'kp', hash: blockHash, refId: saved.id });
          store.upsertJobItem(job.id, key, 'done');
          emit(EVENTS.KP_CREATED, { courseId, kp: saved, tool: generated.usage ? 'llm' : 'fallback', note: generated.error || null });
          log('kp', '已生成知识点', { courseId, kpId: saved.id, title: saved.title, from: clockOf(block.startMs), to: clockOf(block.endMs), fallback: Boolean(generated.error) });
        } catch (err) {
          if (/UNIQUE|constraint/i.test(String(err.message))) {
            store.upsertJobItem(job.id, key, 'done');
          } else {
            failed += 1;
            store.upsertJobItem(job.id, key, 'failed', { error: String(err.message).slice(0, 160) });
          }
        }
        done += 1;
        state.pipeline = { ...state.pipeline, done, lastAt: Date.now() };
        emitState();
        await new Promise((r) => setTimeout(r, 250));
      }
      store.setJobState(job.id, failed === 0 ? 'done' : 'paused', { error: failed ? `${failed} 段失败` : null });
      state.pipeline = {
        state: failed === 0 ? 'done' : 'partial',
        done,
        total: blocks.length,
        error: failed ? `${failed} 段失败，可再次生成补齐` : null,
        message: `本次新增 ${inserted} 个知识点`,
        lastAt: Date.now()
      };
    } finally {
      state.running = false;
      emitState();
      if (state.pending) {
        state.pending = false;
        schedule(courseId);
      }
    }
  }

  /**
   * 课程上下文注入：按问题相关度取知识点，在字符预算内按块填充。
   * 规则（超出预算时）：
   *   1. 先保头部课程信息，永不被裁；
   *   2. 知识点按得分降序整块放入，放不下的整块丢弃，不切半；
   *   3. 单块超过 KP_BLOCK_CHARS 时按行边界截断；
   *   4. 无匹配知识点时退化为锚点附近的字幕片段（最多 1200 字）。
   */
  function buildChatContextLegacy(courseId, question, anchorMs, { useContext = true } = {}) {
    const budgetChars = CHAT_CONTEXT_CHARS;
    if (!useContext) {
      return { context: '', refs: [], chars: 0, budgetChars, injected: false, picked: 0, truncated: false };
    }
    const kps = store.listKnowledgePoints(courseId).filter((k) => k.state === 'active');
    const course = store.getCourseById(courseId);
    const q = bigrams(question);
    const scored = kps
      .map((kp) => {
        const b = bigrams(textOfKp(kp));
        let score = 0;
        for (const g of q) if (b.has(g)) score += 1;
        if (anchorMs != null && anchorMs >= kp.startMs - 30000 && anchorMs <= kp.endMs + 30000) score += 2;
        return { kp, score };
      })
      .sort((a, b) => b.score - a.score || b.kp.startMs - a.kp.startMs);
    const matched = scored[0]?.score > 0;
    const picked = (matched ? scored.filter((s) => s.score > 0).slice(0, 5) : scored.slice(0, 3)).map((s) => s.kp);

    const reliable = courseTimeReliable(course);
    const header = reliable
      ? `课程：${course?.title || '未命名'}（时长 ${clockOf(Number(course?.durationSec || 0) * 1000)}，共 ${kps.length} 个知识点）`
      : `课程：${course?.title || '未命名'}（共 ${kps.length} 个知识点）`;
    const blocks = [];
    let used = header.length;
    let truncated = false;
    for (let index = 0; index < picked.length; index += 1) {
      const kp = picked[index];
      const where = reliable ? `${clockOf(kp.startMs)}-${clockOf(kp.endMs)}` : `第${index + 1}段`;
      let block = `[kp:${kp.id}] ${where} ${kp.title}\n${(kp.points || [])
        .map((p) => `- ${p}`)
        .join('\n')}`;
      if (block.length > KP_BLOCK_CHARS) {
        block = truncateLine(block, KP_BLOCK_CHARS);
        truncated = true;
      }
      if (used + block.length + 2 > budgetChars) {
        truncated = true;
        break;
      }
      blocks.push(block);
      used += block.length + 2;
    }

    if (!blocks.length) {
      const cues = store.listTranscript(courseId, {
        fromMs: Math.max(0, (anchorMs || 0) - 60000),
        toMs: (anchorMs || 0) + 120000,
        limit: 80
      });
      const text = cues.map((c) => c.text).join('').slice(0, 1200);
      const near = reliable ? ` ${clockOf(anchorMs || 0)} 附近` : '';
      if (text) blocks.push(`[字幕片段${near}]\n${text}`);
    }

    const context = [header, ...blocks].join('\n\n').slice(0, budgetChars);
    return {
      context,
      refs: picked.map((kp) => ({
        kpId: kp.id,
        title: kp.title,
        startMs: kp.startMs,
        timeReliable: reliable
      })),
      chars: context.length,
      budgetChars,
      injected: true,
      picked: blocks.length,
      truncated
    };
  }

  /** RAG 优先，失败或无命中时回退原来的字面 bigram 匹配，保证对话可用 */
  function buildChatContext(courseId, question, anchorMs, { useContext = true } = {}) {
    if (!useContext) {
      return {
        context: '',
        refs: [],
        sources: [],
        chars: 0,
        budgetChars: CHAT_CONTEXT_CHARS,
        injected: false,
        picked: 0,
        truncated: false
      };
    }
    if (RAG_MODE !== 'off') {
      try {
        const rag = assembleRagContext(store, courseId, question, {
          anchorMs,
          budgetChars: CHAT_CONTEXT_CHARS,
          log
        });
        if (rag && rag.picked) {
          log('rag', '检索命中', {
            courseId,
            mode: RAG_MODE,
            picked: rag.picked,
            chars: rag.chars,
            sources: rag.sources?.length || 0
          });
          return rag;
        }
        log('rag', '检索无命中，回退字面匹配', { courseId });
      } catch (err) {
        log('rag', '检索失败，回退字面匹配', {
          courseId,
          error: String((err && err.message) || err).slice(0, 160)
        });
      }
    }
    const legacy = buildChatContextLegacy(courseId, question, anchorMs, { useContext });
    return {
      ...legacy,
      sources: (legacy.refs || []).map((ref, i) => ({
        sourceId: `S${i + 1}`,
        kind: 'kp',
        kpId: ref.kpId,
        title: ref.title,
        startMs: ref.startMs,
        endMs: ref.startMs,
        timeReliable: ref.timeReliable
      }))
    };
  }

  async function chatSend({
    courseId = state.selectedCourseId ?? state.courseId,
    message,
    anchorMs = null,
    threadId = null,
    useCourseContext = true,
    freshThread = false,
    threadSource = 'workbench',
    images = [],
    regenerateMessageId = null
  }) {
    const question = String(message || '').trim();
    if (!question) return { ok: false, error: { code: 'EMPTY', message: '问题不能为空' } };
    if (!llm.keyInfo().ready) return { ok: false, error: { code: 'NO_KEY', message: '未配置 DEEPSEEK_API_KEY，无法对话' } };

    const course = courseId == null ? null : store.getCourseById(courseId);
    if (courseId != null && !course) return { ok: false, error: { code: 'NO_COURSE', message: '当前课程不存在' } };
    // 工作台未开播时也能通过对话绑定当前课程：同步课程上下文，供胶囊与学习成果页使用
    if (course && state.courseId !== courseId) {
      state.courseId = courseId;
      emitState();
    }

    const thread = threadId
      ? store.getThread(threadId)
      : freshThread
        ? store.createThread(course ? courseId : null, question.slice(0, 24), threadSource)
        : ensureGeneralThread(course ? courseId : null, question.slice(0, 24));
    if (!thread) return { ok: false, error: { code: 'NO_THREAD', message: '会话不存在' } };

    // 会话内关闭上下文后，即使当前有课程也不再注入
    const useContext = Boolean(course) && useCourseContext !== false && !thread.contextOff;
    if (useContext) {
      const degraded = degradationOf(courseId);
      if (degraded?.kind === 'no_subtitle') {
        return { ok: false, error: { code: 'NO_SUBTITLE', message: degraded.message } };
      }
    }

    const requestedImages = (Array.isArray(images) ? images : [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id));
    const imagePairs = requestedImages.map((id) => [id, store.getChatImage(id)]);
    const missingImages = imagePairs.filter(([, row]) => !row).map(([id]) => id);
    // 图片已不存在时必须明确拒绝，不能静默丢图后照常发送
    if (missingImages.length) {
      return {
        ok: false,
        error: {
          code: 'IMAGE_MISSING',
          message: `有 ${missingImages.length} 张图片已经不存在，请移除后重新添加再发送`,
          missingIds: missingImages,
          detail: `缺失的图片 ID：${missingImages.join(', ')}`
        }
      };
    }
    const imageRows = imagePairs.map(([, row]) => row).filter(Boolean);
    const imageBlock = imageRows
      .map((img, idx) => {
        const label = img.name ? `「${img.name}」` : '';
        if (!img.ocrText) {
          return `[图片 ${idx + 1}${label}] 本地 OCR 未识别到文字。不要猜测图片内容，如需请让用户描述。`;
        }
        return `[图片 ${idx + 1}${label}] 模型未直接看到图片；以下为本地 OCR 提取的文字：\n${img.ocrText}`;
      })
      .join('\n\n');

    const boundCourse = (thread.courseId ? store.getCourseById(thread.courseId) : null) || course;
    const timeReliable = courseTimeReliable(boundCourse);

    let userMessage;
    if (regenerateMessageId) {
      userMessage = store.getChatMessage(thread.id, Number(regenerateMessageId));
      if (!userMessage) return { ok: false, error: { code: 'NO_MESSAGE', message: '找不到要重新生成的问题' } };
      store.clearAssistantAfter(thread.id, userMessage.id);
    } else {
      userMessage = store.addChatMessage({
        threadId: thread.id,
        role: 'user',
        content: question,
        anchorMs,
        images: imageRows,
        timeReliable
      });
    }

    const ctx = useContext
      ? buildChatContext(courseId, question, anchorMs, { useContext: true })
      : {
          context: '',
          refs: [],
          sources: [],
          injected: false,
          picked: 0,
          chars: 0,
          budgetChars: CHAT_CONTEXT_CHARS,
          truncated: false
        };
    const { context, refs, sources = [] } = ctx;
    const history = store
      .listChatMessages(thread.id, 8)
      .filter((m) => m.id !== userMessage.id)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));
    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    state.aborters.set(requestId, controller);
    const userForModel = imageBlock ? `${question}\n\n${imageBlock}` : question;
    const messages = [
      {
        role: 'system',
        content:
          useContext && course
            ? `${courseTimeReliable(course) ? SYSTEM_CHAT : SYSTEM_CHAT_DESKTOP}\n\n${context || '课程资料：（暂无资料）'}`
            : SYSTEM_CHAT_GENERAL
      },
      ...history,
      { role: 'user', content: userForModel }
    ];

    const startedAt = Date.now();
    log('chat', '开始对话', {
      courseId,
      threadId: thread.id,
      requestId,
      promptVersion: PROMPT_VERSION,
      ragMode: RAG_MODE,
      refs: refs.length,
      sources: sources.length,
      injected: ctx.injected,
      contextChars: ctx.chars,
      budgetChars: ctx.budgetChars,
      truncated: ctx.truncated,
      images: imageRows.length,
      imageChars: imageRows.reduce((sum, img) => sum + img.ocrChars, 0),
      regenerate: Boolean(regenerateMessageId)
    });

    (async () => {
      // 流式增量：按 80ms 合并增量片段，只发新增内容（不再每次回传全量文本）。
      // 长回答（1500+ 字）时把事件数从“逐 token”压到 ~12 次/秒，渲染层可增量追加。
      const STREAM_FLUSH_MS = 80;
      let pendingDelta = '';
      let flushTimer = null;
      let streamEmits = 0;
      let streamChars = 0;
      const flushDelta = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (!pendingDelta) return;
        const delta = pendingDelta;
        pendingDelta = '';
        streamEmits += 1;
        streamChars += delta.length;
        emit(EVENTS.CHAT_DELTA, {
          requestId,
          threadId: thread.id,
          courseId,
          delta,
          done: false,
          timeReliable
        });
      };
      const queueDelta = (delta) => {
        pendingDelta += String(delta || '');
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          flushDelta();
        }, STREAM_FLUSH_MS);
      };
      try {
        const result = await llm.chatStream({
          messages,
          maxTokens: 900,
          temperature: 0.4,
          signal: controller.signal,
          onDelta: (delta) => queueDelta(delta)
        });
        flushDelta();
        let citations = null;
        if (useContext && courseId) {
          try {
            const activeKpIds = new Set(store.listKnowledgePoints(courseId).map((kp) => kp.id));
            citations = validateCitations(result.content, sources, activeKpIds);
            if (citations.invalidSources.length || citations.invalidKps.length) {
              log('chat', '引用校验异常', { requestId, ...citations });
            }
          } catch {
            /* 校验失败不影响回答落库 */
          }
        }
        const answer = result.content;
        const assistant = store.addChatMessage({
          threadId: thread.id,
          role: 'assistant',
          content: answer,
          timeReliable,
          anchorMs,
          refs,
          model: result.model,
          tokensIn: result.usage.promptTokens,
          tokensOut: result.usage.completionTokens,
          requestId,
          promptVersion: PROMPT_VERSION,
          latencyMs: Date.now() - startedAt
        });
        store.insertUsage({
          ts: Math.floor(Date.now() / 1000),
          courseId,
          kind: 'chat',
          model: result.model,
          promptTokens: result.usage.promptTokens,
          cachedTokens: result.usage.cachedTokens,
          completionTokens: result.usage.completionTokens,
          costCny: result.costCny,
          priceVersion: result.priceVersion,
          estimated: result.estimated,
          requestId
        });
        emit(EVENTS.CHAT_DELTA, {
          requestId,
          threadId: thread.id,
          courseId,
          delta: '',
          text: answer,
          timeReliable,
          done: true,
          refs,
          promptVersion: PROMPT_VERSION,
          citations,
          context: {
            injected: ctx.injected,
            chars: ctx.chars,
            budgetChars: ctx.budgetChars,
            picked: ctx.picked,
            truncated: ctx.truncated
          }
        });
        emit(EVENTS.CHAT_MESSAGE, { threadId: thread.id, courseId, message: assistant });
        emit(EVENTS.USAGE_UPDATED, { courseId });
        log('chat', '对话完成', {
          requestId,
          ms: Date.now() - startedAt,
          tokens: result.usage.completionTokens,
          cost: Number(result.costCny.toFixed(6))
        });
      } catch (err) {
        const aborted = controller.signal.aborted;
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        pendingDelta = '';
        emit(EVENTS.CHAT_DELTA, {
          requestId,
          threadId: thread.id,
          courseId,
          delta: '',
          text: '',
          done: true,
          error: aborted ? '已取消' : err.code === 'NO_KEY' ? '未配置密钥' : String(err.message),
          errorCode: aborted ? 'ABORTED' : err.code || null
        });
        log('chat', '对话失败', { requestId, aborted, code: err.code, message: String(err.message).slice(0, 300) });
      } finally {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        state.aborters.delete(requestId);
        log('chat', '流式增量发送统计', {
          requestId,
          emits: streamEmits,
          chars: streamChars,
          flushMs: STREAM_FLUSH_MS,
          ms: Date.now() - startedAt
        });
      }
    })();

    return { ok: true, requestId, thread, userMessage, refs, contextUsed: useContext, images: imageRows.length };
  }

  /** 通用会话：没有课程时也不复用课程线程；同课程仍保持“一门课一个默认线程” */
  function ensureGeneralThread(courseId, title) {
    if (courseId == null) return store.createThread(null, title);
    return store.ensureThread(courseId, title);
  }

  function chatThreads({ search = '', source = '' } = {}) {
    const threads = store.listThreads(search);
    const want = source === 'float' || source === 'workbench' ? source : '';
    return { ok: true, threads: want ? threads.filter((t) => (t.source || 'workbench') === want) : threads };
  }

  function chatThreadCreate({ courseId = null, title = null, source = 'workbench' } = {}) {
    const thread = store.createThread(courseId == null ? null : Number(courseId), title || null, source);
    return { ok: true, thread };
  }

  function chatThreadRename({ threadId, title } = {}) {
    const thread = store.renameThread(Number(threadId), title);
    return thread ? { ok: true, thread } : { ok: false, error: { code: 'NO_THREAD', message: '会话不存在或标题为空' } };
  }

  function chatThreadDelete({ threadId } = {}) {
    return store.deleteThread(Number(threadId))
      ? { ok: true }
      : { ok: false, error: { code: 'NO_THREAD', message: '会话不存在' } };
  }

  function chatThreadContext({ threadId, off = false } = {}) {
    const thread = store.setThreadContextOff(Number(threadId), Boolean(off));
    return thread ? { ok: true, thread } : { ok: false, error: { code: 'NO_THREAD', message: '会话不存在' } };
  }

  function chatMessages({ threadId, limit = 100 } = {}) {
    const thread = store.getThread(Number(threadId));
    if (!thread) return { ok: false, error: { code: 'NO_THREAD', message: '会话不存在' } };
    return { ok: true, thread, messages: store.listChatMessages(thread.id, limit) };
  }

  function chatRegenerate({ threadId, courseId = null, useCourseContext = true } = {}) {
    const thread = store.getThread(Number(threadId));
    if (!thread) return { ok: false, error: { code: 'NO_THREAD', message: '会话不存在' } };
    const last = store.lastUserMessage(thread.id);
    if (!last) return { ok: false, error: { code: 'NO_MESSAGE', message: '还没有可重新生成的问题' } };
    return chatSend({
      courseId: courseId == null ? null : Number(courseId),
      message: last.content,
      anchorMs: last.anchorMs,
      threadId: thread.id,
      useCourseContext,
      images: (last.images || []).map((img) => img.id),
      regenerateMessageId: last.id
    });
  }

  function chatImageAdd({ path, name = '', mime = '', bytes = 0, ocrText = '' } = {}) {
    if (!path) return { ok: false, error: { code: 'BAD_IMAGE', message: '图片路径为空' } };
    return { ok: true, image: store.addChatImage({ path, name, mime, bytes, ocrText }) };
  }

  function chatCancel(requestId) {
    const controller = state.aborters.get(requestId);
    if (!controller) return { ok: false };
    controller.abort();
    return { ok: true };
  }

  function chatHistory({ courseId, threadId = null, limit = 50 }) {
    const thread = threadId ? store.getThread(threadId) : store.ensureThread(courseId);
    if (!thread) return { thread: null, messages: [] };
    return { thread, messages: store.listChatMessages(thread.id, limit) };
  }

  function rebuild(courseId) {
    if (!courseId) return { ok: false, error: { code: 'NO_COURSE', message: '当前没有课程' } };
    schedule(courseId);
    return { ok: true, scheduled: true };
  }

  return {
    ingestSubtitles,
    status,
    selectCourse,
    touch,
    chatSend,
    chatCancel,
    chatHistory,
    chatThreads,
    chatThreadCreate,
    chatThreadRename,
    chatThreadDelete,
    chatThreadContext,
    chatMessages,
    chatRegenerate,
    chatImageAdd,
    rebuild,
    usageSummary: (params) => store.usageSummary(params),
    runNow: (courseId) => run(courseId)
  };
}
