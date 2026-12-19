/**
 * 复习系统：计划、4 轮串行、打卡/补卡、题目、导图、费曼与清理。
 * 规则见 docs/复习功能-需求分析与设计.md 的 §0.0（D1–D8）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FORM_TYPE_LABELS, FORM_TYPES, QUESTION_SUBTYPES } from '@cc/shared';
import { buildReviewContext, pickReviewKps, REVIEW_CONTEXT_VERSION } from './review-context.mjs';
import { tokenize } from './retrieval.mjs';
import {
  classifyCourseForm,
  coarseKindOf,
  formFromLegacyKind,
  isFormType,
  sampleTranscriptText,
  titleOnlyForm
} from './course-form.mjs';
import {
  analyzeCodeMaterial,
  buildBugHunt,
  buildCaseApply,
  buildCodeCloze,
  buildFormulaCloze,
  buildStepOrder,
  gradeBugHunt,
  gradeCaseApply,
  gradeCodeCloze,
  gradeFormulaCloze,
  gradeStepOrder,
  normalizeLanguageTag,
  stepCandidates
} from './review-practice.mjs';
import {
  DESIRED_RETENTION,
  FSRS_VERSION,
  parseParamsJson,
  ratingFromScore,
  schedule as fsrsSchedule
} from './fsrs.mjs';

const DAY_MS = 86400000;
/** 提示词/上下文版本：参与 review_ai_cache 签名，升级后旧缓存自动失效。 */
const REVIEW_PROMPT_VERSION = 'review-v2-rag';
/** 单次出题/线索最多保留多少个知识点，避免把整门课塞进 prompt。 */
const MAX_QUESTION_KPS = 8;
const MAX_CLUE_KPS = 8;
export const ROUND_OFFSETS = [1, 3, 7, 15];
const ROUND_TASKS = {
  1: ['inference', 'mindmap', 'feynman'],
  2: ['mindmap', 'exercise'],
  3: ['mindmap', 'exercise'],
  4: ['inference', 'mindmap', 'feynman', 'exercise', 'summary']
};
const TASK_LABELS = {
  inference: '线索推理',
  mindmap: '思维导图',
  feynman: '费曼讲解',
  exercise: '专项练习',
  summary: '总结复盘'
};
/** D8：存量课程只让这三门进入；其他存量笔记课程不进入。 */
const D8_ALLOWLIST = new Set([19, 38, 45]);
const MAX_LLM_KPS = 18;
/**
 * 线索推理的多轮拆分：
 * - 知识点越少，轮数越少；2–4 轮，避免一次平铺太多气泡；
 * - 每轮 4–6 条成立线索 + 2–3 条同课程干扰项，整轮阅读与判断约 3–5 分钟；
 * - 轮数只由知识点数量决定，暂停重进时按已点对线索反推当前轮次。
 */
const CLUE_ROUND_VALID = {
  2: [4, 5],
  3: [4, 5, 5],
  4: [4, 4, 5, 6]
};

function clueRoundTotal(kpCount) {
  const n = Number(kpCount) || 0;
  if (n <= 6) return 2;
  if (n <= 12) return 3;
  return 4;
}

function cluePlan(roundIndex, totalRounds) {
  const plan = CLUE_ROUND_VALID[Number(totalRounds)] || CLUE_ROUND_VALID[4];
  const index = Math.max(0, Math.min(plan.length - 1, Number(roundIndex) || 0));
  return { valid: plan[index], distractors: index === Number(totalRounds) - 1 ? 3 : 2 };
}
const WRONG_CLUE_HINTS = [
  '这条线索还差一点，再回原文里核对一下。',
  '先别急着下结论，它可能来自别的知识点。',
  '这条线索有点飘，看看它和本节核心是不是同一件事。',
  '慢一点，成立与否要看它能不能被本节内容直接支撑。'
];

/**
 * 线索推理合成玩法（M1）：
 * - 合成台是默认且唯一的用户路径，没有全局开关；已完成任务只保留经典只读回放；
 * - 判定分「结构性错误」（self/blocked/dup，免费）与「判断性错误」（invalid/foreign，扣体力）；
 * - 体力归零不结束游戏：自动回血 2 点并记一次提示，保证任何时候都有可行路径。
 */
const INFER_MODES = { CLASSIC: 'classic', SYNTHESIS: 'synthesis' };
const INFER_STAMINA_MAX = 5;
const INFER_STAMINA_REFILL = 2;
const INFER_HINT_COST = { 1: 1, 2: 2, 3: 3 };
const INFER_HINT_COOLDOWN_SEC = { 1: 0, 2: 10, 3: 20 };
/** 合成判定的六种结果；前三种免费，后两种扣体力，softfail 表示服务侧异常不计代价。 */
const INFER_FREE_RESULTS = new Set(['dup', 'self', 'blocked']);

/**
 * 手牌稀有度分布（只影响卡面展示，不参与判分 / 难度 / 复习调度）。
 * 可在 setting 表用 key = review.rarity.tuning 覆盖，值为 JSON：
 * {"silverPerHand":1,"goldRate":0.15,"goldPerRoundMax":1,"rainbowPerGame":0}
 * 默认值理由：
 * - silverPerHand 1：6 张首批手牌里稳定有 1 张银，玩家一眼能看到「高稀有度常驻」，
 *   又不至于整排发亮；手牌少于 4 张时不出银，避免小台面全高稀有度。
 * - goldRate 0.15：约每 7 张给定卡出 1 张金（6 张手牌命中率 ~62%），比银再稀一档。
 * - goldPerRoundMax 1：单轮最多 1 金，防止 AI 生成 10 张卡时满屏亮箔。
 * - rainbowPerGame 0：手牌不出炫彩，炫彩只留给终局配方产出，保住「最稀」。
 */
export const INFER_RARITY_TUNING = {
  silverPerHand: 1,
  goldRate: 0.15,
  goldPerRoundMax: 1,
  rainbowPerGame: 0
};

/** 卡面文本硬上限：给定卡 120 字、合成结论 110 字（与生成侧 clean 保持一致）。 */
const INFER_TEXT_MAX = 120;
/** 合成链最大层数：超过后不再允许生成更深配方（validate 直接退回本地兜底）。 */
const INFER_MAX_DEPTH = 5;

export function dateKeyOf(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysKey(key, delta) {
  const [y, m, d] = String(key).split('-').map(Number);
  return dateKeyOf(new Date(y, m - 1, d + delta));
}

function utcOf(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function diffDays(from, to) {
  return Math.round((utcOf(to) - utcOf(from)) / DAY_MS);
}

export function monthStartKey(key) {
  return `${String(key).slice(0, 7)}-01`;
}

function monthEndKey(key) {
  const [y, m] = String(key).split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${String(key).slice(0, 7)}-${String(last).padStart(2, '0')}`;
}

export function computeStreak(days, today) {
  const set = new Set(days);
  const start = monthStartKey(today);
  let cursor = set.has(today) ? today : addDaysKey(today, -1);
  let current = 0;
  while (cursor >= start && set.has(cursor)) {
    current += 1;
    cursor = addDaysKey(cursor, -1);
  }
  let longest = 0;
  let run = 0;
  for (let day = start; day <= today; day = addDaysKey(day, 1)) {
    if (set.has(day)) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  return { current, longest };
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function parseJson(value, fallback) {
  try {
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function clean(text, max = 160) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s，。；、：！？,.;:!?（）()"'“”‘’《》<>\[\]{}`~|/\\_-]+/g, '');
}

/**
 * 课程形态（五型）投影。优先读课程级判定缓存；旧人工值 memory/skill 与标题
 * 冷启动都映射到五型。未命中任何标题强信号时默认概念理解型，不再默认记忆型。
 */
function guessKind(course) {
  if (isFormType(course?.form_type)) return course.form_type;
  if (isFormType(course?.formType)) return course.formType;
  const legacy = formFromLegacyKind(course?.reviewKind || course?.review_kind);
  if (legacy) return legacy;
  return titleOnlyForm(course?.title);
}

/** 纯函数：进入条件只看 notes；D8 的存量白名单在 syncEnrollment 里叠加。 */
export function isReviewEligible({ hasNotesArtifact, activeKpCount = 0 }) {
  return { eligible: Boolean(hasNotesArtifact), canGenerate: Number(activeKpCount) > 0 };
}

export function createReview({ store, pack, llm, weekly = null, log = () => {} }) {
  const db = store.db;

  // v2 起玩法开关废弃：启动时清掉老版本留下的配置行，避免库里躺着一个永远不生效的死键。
  db.prepare("DELETE FROM setting WHERE key = 'review.inference.mode'").run();
  // 主语言偏好已废弃：语言改挂在代码框上，启动时清掉旧 setting 行。
  db.prepare("DELETE FROM setting WHERE key = 'review.primary_lang'").run();

  function tx(fn) {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function settingValue(key, fallback = null) {
    const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  function enrollAfter() {
    return Number(settingValue('review.enroll_after', 0)) || 0;
  }

  /**
   * 任务级模式：
   * - 已有台面节点的任务（含完成态）留在合成台，完成后镜像写 review_clue 也不会翻回经典；
   * - 其余未完成任务一律走合成台（升级前已点过经典线索的老任务也在这里升级）；
   * - 只有「没有台面节点的已完成任务」保留经典只读回放；台面生成不出来时由 taskGet 回退经典。
   */
  function inferModeForTask(task) {
    if (!task) return INFER_MODES.CLASSIC;
    const infer = db.prepare('SELECT 1 AS hit FROM review_infer_node WHERE task_id = ? LIMIT 1').get(task.id);
    if (infer) return INFER_MODES.SYNTHESIS;
    return task.status === 'done' ? INFER_MODES.CLASSIC : INFER_MODES.SYNTHESIS;
  }

  function llmModel() {
    return llm?.keyInfo?.().model || 'local';
  }

  function notesArtifact(courseId) {
    return (
      db
        .prepare(
          `SELECT path, generated_at FROM artifact
           WHERE course_id = ? AND kind = 'notes' AND state <> 'failed'
           ORDER BY generated_at DESC LIMIT 1`
        )
        .get(courseId) || null
    );
  }

  function activeKpCount(courseId) {
    return Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM knowledge_point WHERE course_id = ? AND state = 'active'")
        .get(courseId)?.n || 0
    );
  }

  function activeKps(courseId) {
    return db
      .prepare(
        `SELECT id, seq, title, summary, points_json, code_text
         FROM knowledge_point WHERE course_id = ? AND state = 'active'
         ORDER BY seq ASC`
      )
      .all(courseId)
      .map((row) => ({
        id: Number(row.id),
        seq: Number(row.seq || 0),
        title: clean(row.title, 80),
        summary: clean(row.summary, 240),
        points: parseJson(row.points_json, []).map((p) => clean(p, 160)).filter(Boolean),
        codeText: String(row.code_text || '')
      }));
  }

  function courseRow(courseId) {
    return db.prepare('SELECT * FROM course WHERE id = ? AND deleted_at IS NULL').get(courseId) || null;
  }

  // ---------------------------------------------------------------------------
  // 课程五型分型（v21）：课程级、纯本地正则，结果缓存进 course.form_*。
  // 人工值优先；自动值只在内容签名变化时重算；低置信默认概念理解型。
  // ---------------------------------------------------------------------------

  function formHashOf(course) {
    const kp = db
      .prepare(
        "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM knowledge_point WHERE course_id = ? AND state = 'active'"
      )
      .get(course.id);
    const tr = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS t FROM transcript_segment WHERE course_id = ?')
      .get(course.id);
    const board = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM board_frame WHERE course_id = ?')
      .get(course.id);
    const slide = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(created_at), 0) AS t FROM slide WHERE course_id = ?')
      .get(course.id);
    const note = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS t FROM kp_note WHERE course_id = ?')
      .get(course.id);
    return [
      String(course.rev || 0),
      `${kp.n}:${kp.t}`,
      `${tr.n}:${tr.t}`,
      `${board.n}:${board.t}`,
      `${slide.n}:${slide.t}`,
      `${note.n}:${note.t}`,
      String(course.title || '')
    ].join('|');
  }

  /** 每个知识点取一版最深的 kp_note：detailed > concise > seed；failed 不参与出题 */
  function kpNoteMap(courseId) {
    const map = new Map();
    const weight = { seed: 1, concise: 2, detailed: 3 };
    for (const template of ['seed', 'concise', 'detailed']) {
      let list = [];
      try {
        list = typeof store.listKpNotes === 'function' ? store.listKpNotes(courseId, template) : [];
      } catch {
        list = [];
      }
      for (const note of list) {
        const prev = map.get(note.kpId);
        if (!prev || (weight[note.template] || 0) >= (weight[prev.template] || 0)) map.set(note.kpId, note);
      }
    }
    return map;
  }

  function formInputOf(course, hash) {
    const kps = activeKps(course.id);
    const notes = [...kpNoteMap(course.id).values()];
    let transcript = [];
    try {
      transcript = typeof store.allTranscript === 'function' ? store.allTranscript(course.id) : [];
    } catch {
      transcript = [];
    }
    let boards = [];
    try {
      boards = typeof store.listBoardFrames === 'function' ? store.listBoardFrames(course.id) : [];
    } catch {
      boards = [];
    }
    let slides = [];
    try {
      slides = typeof store.listSlidePages === 'function' ? store.listSlidePages(course.id) : [];
    } catch {
      slides = [];
    }
    return {
      title: course.title,
      transcriptText: sampleTranscriptText(transcript),
      boards: boards.filter((board) => String(board.ocrText || '').trim()).slice(0, 10),
      slides: slides.filter((slide) => String(slide.titleText || '').trim()).slice(0, 20),
      kps,
      notes,
      hashSeed: hash
    };
  }

  function manualFormPayload(course, formType) {
    const stored = parseJson(course.form_signals_json, null);
    if (stored && typeof stored === 'object') {
      return {
        ...stored,
        primary: formType,
        autoPrimary: stored.autoPrimary || formType,
        confidence: 1,
        manual: true,
        lowConfidence: false,
        signals: [
          { key: 'manual', text: `人工设定为${FORM_TYPE_LABELS[formType] || formType}`, weight: 1 },
          ...(Array.isArray(stored.signals) ? stored.signals.slice(0, 4) : [])
        ]
      };
    }
    return {
      primary: formType,
      secondary: null,
      autoPrimary: formType,
      lowConfidence: false,
      manual: true,
      confidence: 1,
      scores: Object.fromEntries(Object.values(FORM_TYPES).map((type) => [type, type === formType ? 1 : 0])),
      signals: [{ key: 'manual', text: `人工设定为${FORM_TYPE_LABELS[formType] || formType}`, weight: 1 }],
      version: 'form-v2',
      inputHash: null
    };
  }

  /** 人工值优先；否则按内容签名缓存；签名变化才重算。 */
  function ensureCourseForm(course, { force = false } = {}) {
    if (!course?.id) return null;
    if (isFormType(course.form_type) && course.form_source === 'manual') {
      return manualFormPayload(course, course.form_type);
    }
    // 旧版 setKind 只写 course.review_kind；非空即人工值，按五型投影后视为人工。
    if (!isFormType(course.form_type)) {
      const legacy = formFromLegacyKind(course.review_kind);
      if (legacy) {
        const payload = manualFormPayload(course, legacy);
        db.prepare(
          "UPDATE course SET form_type = ?, form_confidence = 1, form_signals_json = ?, form_source = 'manual', form_decided_at = COALESCE(form_decided_at, ?), review_kind = ? WHERE id = ?"
        ).run(legacy, JSON.stringify(payload), nowSec(), coarseKindOf(legacy), course.id);
        return payload;
      }
    }
    const hash = formHashOf(course);
    const stored = parseJson(course.form_signals_json, null);
    if (!force && stored && stored.inputHash === hash && isFormType(course.form_type)) return stored;
    const result = classifyCourseForm(formInputOf(course, hash));
    db.prepare(
      "UPDATE course SET form_type = ?, form_confidence = ?, form_signals_json = ?, form_source = 'auto' WHERE id = ?"
    ).run(result.primary, result.confidence, JSON.stringify(result), course.id);
    return result;
  }

  function saveManualForm(course, formType) {
    const payload = manualFormPayload(course, formType);
    const coarse = coarseKindOf(formType);
    db.prepare(
      "UPDATE course SET form_type = ?, form_confidence = 1, form_signals_json = ?, form_source = 'manual', form_decided_at = ?, review_kind = ? WHERE id = ?"
    ).run(formType, JSON.stringify(payload), nowSec(), coarse, course.id);
    db.prepare("UPDATE review_plan SET kind = ?, updated_at = ? WHERE course_id = ? AND status = 'active'").run(
      coarse,
      nowSec(),
      course.id
    );
    return { ...payload, inputHash: payload.inputHash || null };
  }

  function mapForm(form) {
    if (!form) return null;
    return {
      primary: form.primary,
      secondary: form.secondary || null,
      autoPrimary: form.autoPrimary || form.primary,
      label: FORM_TYPE_LABELS[form.primary] || form.primary,
      secondaryLabel: form.secondary ? FORM_TYPE_LABELS[form.secondary] || form.secondary : null,
      confidence: form.confidence == null ? null : Number(form.confidence),
      lowConfidence: Boolean(form.lowConfidence),
      manual: Boolean(form.manual),
      scores: form.scores || null,
      signals: Array.isArray(form.signals) ? form.signals : [],
      version: form.version || 'form-v2'
    };
  }

  function courseInfo(course) {
    const form = ensureCourseForm(course);
    const formType = form?.primary || guessKind(course);
    return {
      id: Number(course.id),
      title: course.title,
      reviewKind: coarseKindOf(formType),
      formType,
      form: mapForm(form),
      kpCount: activeKpCount(course.id)
    };
  }

  function syncPlanKinds() {
    const plans = db.prepare("SELECT * FROM review_plan WHERE status = 'active'").all();
    for (const plan of plans) {
      const course = courseRow(plan.course_id);
      if (!course) continue;
      const form = ensureCourseForm(course);
      const coarse = coarseKindOf(form?.primary || guessKind(course));
      if (plan.kind !== coarse) {
        db.prepare('UPDATE review_plan SET kind = ?, updated_at = ? WHERE id = ?').run(coarse, nowSec(), plan.id);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // FSRS 影子排程（v19）：只算“今天到期哪些卡、建议复习什么”，供与四轮对照。
  // 线程纪律：不读也不写 review_plan/review_round/review_task 的排期字段，
  // 不改变打卡口径与清理语义；卡片与日志只挂 course/kp，第 4 轮清理后仍在。
  // ---------------------------------------------------------------------------

  /** 权重从 fsrs_param 读（固定版本），缺失或损坏时退回 FSRS-4.5 默认值 */
  function fsrsParams() {
    const row = db.prepare('SELECT params_json FROM fsrs_param WHERE version = ?').get(FSRS_VERSION);
    return parseParamsJson(row?.params_json);
  }

  function fsrsCard(courseId, kpId) {
    return (
      db
        .prepare('SELECT * FROM review_card WHERE course_id = ? AND kp_id = ?')
        .get(Number(courseId), Number(kpId)) || null
    );
  }

  function ensureCard(courseId, kpId, seededFrom = 'plan') {
    const existing = fsrsCard(courseId, kpId);
    if (existing) return existing;
    const ts = nowSec();
    db.prepare(
      `INSERT OR IGNORE INTO review_card
         (course_id, kp_id, state, due_at, reps, lapses, elapsed_days, scheduled_days, seeded_from, created_at, updated_at)
       VALUES (?, ?, 'new', ?, 0, 0, 0, 0, ?, ?, ?)`
    ).run(Number(courseId), Number(kpId), ts, seededFrom, ts, ts);
    return fsrsCard(courseId, kpId);
  }

  /** 补齐一门课的卡片：只补 active 知识点，已有卡不动（幂等） */
  function seedCards(courseId, seededFrom = 'plan') {
    const kps = db
      .prepare("SELECT id FROM knowledge_point WHERE course_id = ? AND state = 'active'")
      .all(Number(courseId));
    for (const kp of kps) ensureCard(courseId, kp.id, seededFrom);
    return kps.length;
  }

  /**
   * 记一次评分：同一事务写 review_card + review_log，只更新记忆状态。
   * 返回本次排程结果；知识点不存在/已删时返回 null。
   */
  function rateCard({
    courseId,
    kpId,
    rating,
    source = 'task',
    roundId = null,
    taskId = null,
    durationMs = null,
    subtype = null,
    questionId = null,
    metaJson = null,
    now = nowSec()
  }) {
    const kp = db
      .prepare("SELECT id FROM knowledge_point WHERE id = ? AND course_id = ? AND state = 'active'")
      .get(Number(kpId), Number(courseId));
    if (!kp || rating == null) return null;
    return tx(() => {
      const before = ensureCard(courseId, kpId, source === 'seed' ? 'seed' : 'task');
      const next = fsrsSchedule({ card: before, rating, now, params: fsrsParams() });
      db.prepare(
        `UPDATE review_card
            SET state = ?, stability = ?, difficulty = ?, due_at = ?, last_review_at = ?,
                reps = ?, lapses = ?, elapsed_days = ?, scheduled_days = ?, retrievability = ?, updated_at = ?
          WHERE id = ?`
      ).run(
        next.state,
        next.stability,
        next.difficulty,
        next.dueAt,
        now,
        next.reps,
        next.lapses,
        next.elapsedDays,
        next.scheduledDays,
        next.retrievability,
        now,
        before.id
      );
      db.prepare(
        `INSERT INTO review_log
           (card_id, course_id, kp_id, rating, state_before, stability_before, difficulty_before,
            stability_after, difficulty_after, due_before, due_after, reviewed_at, duration_ms,
            source, round_id, task_id, subtype, question_id, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        before.id,
        Number(courseId),
        Number(kpId),
        next.rating,
        before.state,
        before.stability,
        before.difficulty,
        next.stability,
        next.difficulty,
        before.due_at,
        next.dueAt,
        now,
        durationMs == null ? null : Number(durationMs),
        source,
        roundId == null ? null : Number(roundId),
        taskId == null ? null : Number(taskId),
        subtype || null,
        questionId == null ? null : Number(questionId),
        metaJson || null,
        now
      );
      return next;
    });
  }

  /** 题目判分后写影子评分；kp_id 为空或判分失败直接跳过，任何异常都不影响作答 */
  function shadowRateQuestion(question, task, graded, durationMs = null) {
    if (!question?.kp_id || graded?.score == null) return null;
    const rating = ratingFromScore(graded.score);
    if (rating == null) return null;
    try {
      return rateCard({
        courseId: question.course_id,
        kpId: question.kp_id,
        rating,
        source: 'task',
        roundId: task?.round_id ?? null,
        taskId: task?.id ?? null,
        durationMs,
        subtype: question.subtype || null,
        questionId: question.id,
        metaJson:
          question.subtype === QUESTION_SUBTYPES.STEP_ORDER && graded.correctPairs != null
            ? JSON.stringify({ correctPairs: graded.correctPairs, totalPairs: graded.totalPairs })
            : question.subtype === QUESTION_SUBTYPES.CODE_CLOZE && graded.blankTotal
              ? JSON.stringify({ blankHit: graded.blankHit, blankTotal: graded.blankTotal })
              : null
      });
    } catch (err) {
      log('review', 'FSRS 影子评分失败（不影响作答）', {
        questionId: question.id,
        message: clean(err.message, 120)
      });
      return null;
    }
  }

  /** 活跃计划课程的卡片补齐；已有卡片的课程跳过，避免每次 bootstrap 全表写 */
  function seedShadowCards() {
    const rows = db.prepare("SELECT DISTINCT course_id FROM review_plan WHERE status = 'active'").all();
    for (const row of rows) {
      const courseId = Number(row.course_id);
      const hit = db.prepare('SELECT 1 AS hit FROM review_card WHERE course_id = ? LIMIT 1').get(courseId);
      if (hit) continue;
      try {
        seedCards(courseId, 'plan');
      } catch (err) {
        log('review', 'FSRS 补卡失败（不阻断复习）', { courseId, message: clean(err.message, 120) });
      }
    }
  }

  /** 今天到期哪些卡：按 due_at 升序，只统计未暂停且知识点仍 active 的卡 */
  function fsrsSnapshot(today) {
    const dueBefore = Math.floor(utcOf(today) / 1000) + 86399;
    const rows = db
      .prepare(
        `SELECT rc.id AS card_id, rc.course_id, rc.kp_id, rc.state, rc.due_at, rc.stability, rc.difficulty,
                kp.title AS kp_title, c.title AS course_title
           FROM review_card rc
           JOIN knowledge_point kp ON kp.id = rc.kp_id AND kp.state = 'active'
           JOIN course c ON c.id = rc.course_id AND c.deleted_at IS NULL
          WHERE rc.state <> 'suspended' AND rc.due_at IS NOT NULL AND rc.due_at <= ?
          ORDER BY rc.due_at ASC, rc.id ASC`
      )
      .all(dueBefore);
    const dueItems = rows.slice(0, 5).map((row) => ({
      cardId: Number(row.card_id),
      courseId: Number(row.course_id),
      courseTitle: row.course_title,
      kpId: Number(row.kp_id),
      title: clean(row.kp_title, 80),
      state: row.state,
      dueAt: Number(row.due_at),
      overdueDays: Math.max(0, diffDays(dateKeyOf(new Date(Number(row.due_at) * 1000)), today)),
      stability: row.stability == null ? null : Number(row.stability),
      difficulty: row.difficulty == null ? null : Number(row.difficulty)
    }));
    const counts = { new: 0, learning: 0, review: 0, relearning: 0, suspended: 0 };
    for (const row of db.prepare('SELECT state, COUNT(*) AS n FROM review_card GROUP BY state').all()) {
      if (row.state in counts) counts[row.state] = Number(row.n);
    }
    return {
      version: FSRS_VERSION,
      mode: 'shadow',
      desiredRetention: DESIRED_RETENTION,
      dueCount: rows.length,
      dueItems,
      suggestedKps: dueItems.map((item) => ({ kpId: item.kpId, courseId: item.courseId, title: item.title })),
      counts
    };
  }

  function activePlan(courseId) {
    return db.prepare("SELECT * FROM review_plan WHERE course_id = ? AND status = 'active'").get(courseId) || null;
  }

  function planRounds(planId) {
    return db.prepare('SELECT * FROM review_round WHERE plan_id = ? ORDER BY round_no ASC').all(planId);
  }

  function taskRows(roundId) {
    return db.prepare('SELECT * FROM review_task WHERE round_id = ? ORDER BY id ASC').all(roundId);
  }

  function mapTask(row) {
    return {
      id: Number(row.id),
      roundId: Number(row.round_id),
      courseId: Number(row.course_id),
      kind: row.kind,
      label: TASK_LABELS[row.kind] || row.kind,
      dayKey: row.day_key,
      status: row.status,
      required: Boolean(row.required),
      completedAt: row.completed_at == null ? null : Number(row.completed_at),
      score: row.score == null ? null : Number(row.score),
      progress: parseJson(row.progress_json, null)
    };
  }

  function mapRound(row, tasks = []) {
    const total = tasks.filter((t) => Number(t.required)).length;
    const done = tasks.filter((t) => Number(t.required) && t.status === 'done').length;
    return {
      id: Number(row.id),
      planId: Number(row.plan_id),
      roundNo: Number(row.round_no),
      offsetDays: Number(row.offset_days),
      dueDate: row.due_date,
      status: row.status,
      score: row.score == null ? null : Number(row.score),
      startedAt: row.started_at == null ? null : Number(row.started_at),
      completedAt: row.completed_at == null ? null : Number(row.completed_at),
      currentTaskId: row.current_task_id == null ? null : Number(row.current_task_id),
      taskTotal: total,
      taskDone: done,
      tasks: tasks.map(mapTask)
    };
  }

  function refreshPlan(planId, today) {
    const rounds = planRounds(planId);
    let prevDone = true;
    for (const round of rounds) {
      if (round.status === 'completed') {
        prevDone = true;
        continue;
      }
      let next = 'locked';
      if (prevDone) {
        if (round.due_date <= today) next = round.status === 'in_progress' ? 'in_progress' : 'available';
        else next = 'locked';
      }
      if (next !== round.status) {
        db.prepare('UPDATE review_round SET status = ?, updated_at = ? WHERE id = ?').run(next, nowSec(), round.id);
      }
      prevDone = false;
    }
  }

  function refreshAll(today) {
    const plans = db.prepare("SELECT id FROM review_plan WHERE status = 'active'").all();
    for (const plan of plans) refreshPlan(Number(plan.id), today);
  }

  /** D2/D8：有 notes 的课程进入；存量只认 19/38/45；清空/完成后需新的 notes 才重新进入。 */
  function syncEnrollment(today) {
    const cutoff = enrollAfter();
    const rows = db
      .prepare(
        `SELECT c.*,
                (SELECT MAX(a.generated_at) FROM artifact a
                  WHERE a.course_id = c.id AND a.kind = 'notes' AND a.state <> 'failed') AS notes_at
         FROM course c
         WHERE c.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM artifact a
                       WHERE a.course_id = c.id AND a.kind = 'notes' AND a.state <> 'failed')
           AND NOT EXISTS (SELECT 1 FROM review_plan p
                           WHERE p.course_id = c.id AND p.status = 'active')`
      )
      .all();
    let created = 0;
    for (const row of rows) {
      const courseId = Number(row.id);
      const notesAt = Number(row.notes_at || 0);
      const history = db
        .prepare(
          `SELECT COUNT(*) AS n,
                  MAX(COALESCE(cleared_at, completed_at, 0)) AS ended
           FROM review_plan WHERE course_id = ?`
        )
        .get(courseId);
      const completion = db
        .prepare('SELECT completed_at FROM review_completion WHERE course_id = ?')
        .get(courseId);
      const hasHistory = Number(history?.n || 0) > 0 || Boolean(completion);
      const historyEnded = Math.max(Number(history?.ended || 0), Number(completion?.completed_at || 0));
      if (hasHistory) {
        if (!(notesAt > historyEnded)) continue;
      } else if (!D8_ALLOWLIST.has(courseId) && !(notesAt >= cutoff)) {
        continue;
      }
      const anchor =
        !hasHistory && D8_ALLOWLIST.has(courseId)
          ? today
          : dateKeyOf(new Date(notesAt * 1000));
      const generation = Number(
        db.prepare('SELECT COALESCE(MAX(generation), 0) AS n FROM review_plan WHERE course_id = ?').get(courseId).n || 0
      ) + 1;
      const ts = nowSec();
      const form = ensureCourseForm(row);
      const kind = coarseKindOf(form?.primary || guessKind(row));
      const firstDue = addDaysKey(anchor, 1);
      const info = db
        .prepare(
          `INSERT INTO review_plan
             (course_id, generation, status, kind, anchor_date, first_due_date, source,
              enrolled_at, created_at, updated_at)
           VALUES (?, ?, 'active', ?, ?, ?, 'notes', ?, ?, ?)`
        )
        .run(courseId, generation, kind, anchor, firstDue, ts, ts, ts);
      const planId = Number(info.lastInsertRowid);
      const insertRound = db.prepare(
        `INSERT INTO review_round
           (plan_id, course_id, round_no, offset_days, due_date, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      ROUND_OFFSETS.forEach((offset, index) => {
        const due = addDaysKey(anchor, offset);
        const status = index === 0 && due <= today ? 'available' : 'locked';
        insertRound.run(planId, courseId, index + 1, offset, due, status, ts, ts);
      });
      created += 1;
      // FSRS 影子：课程进入复习时补齐新卡（幂等，不覆盖已有记忆状态，不影响排期）。
      try {
        seedCards(courseId, 'plan');
      } catch (err) {
        log('review', 'FSRS 补卡失败（不阻断入组）', { courseId, message: clean(err.message, 120) });
      }
      log('review', '课程进入复习计划', {
        courseId,
        planId,
        anchor,
        firstDue,
        kind,
        formType: form?.primary || null,
        formConfidence: form?.confidence ?? null,
        generation
      });
    }
    return created;
  }

  function ensureTasks(round) {
    const kinds = ROUND_TASKS[Number(round.round_no)] || [];
    const ts = nowSec();
    const insert = db.prepare(
      `INSERT OR IGNORE INTO review_task
         (round_id, course_id, kind, day_key, status, required, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 1, ?, ?)`
    );
    for (const kind of kinds) insert.run(round.id, round.course_id, kind, round.due_date, ts, ts);
    return taskRows(round.id);
  }

  function purgeOldCheckins(today) {
    const before = monthStartKey(today);
    // 周报要跨月复算打卡率：删除前先把即将消失的打卡日写进 append-only 归档。
    try {
      weekly?.archiveCheckinsBefore?.(before);
    } catch (err) {
      log('review', '打卡归档失败（不阻断清理）', { message: clean(err.message, 120) });
    }
    db.prepare('DELETE FROM review_checkin WHERE day < ?').run(before);
  }

  function monthCalendar(today) {
    const start = monthStartKey(today);
    const end = monthEndKey(today);
    const rows = db.prepare('SELECT day, backfilled, source FROM review_checkin WHERE day >= ? AND day <= ?').all(start, end);
    const map = new Map(rows.map((row) => [row.day, row]));
    // 复习功能启用前 / 课程进入计划前的日期不算缺卡，避免月初一片红。
    const firstPlan = db.prepare("SELECT MIN(anchor_date) AS day FROM review_plan WHERE status = 'active'").get();
    const activeFrom = firstPlan?.day || today;
    const days = [];
    for (let day = start; day <= end; day = addDaysKey(day, 1)) {
      const hit = map.get(day);
      const beforeStart = day < activeFrom;
      days.push({
        day,
        checked: Boolean(hit),
        backfilled: Boolean(Number(hit?.backfilled || 0)),
        source: hit?.source || null,
        future: day > today,
        today: day === today,
        beforeStart,
        missed: day < today && day >= activeFrom && !hit
      });
    }
    const checkedDays = rows.map((row) => row.day);
    const streak = computeStreak(checkedDays, today);
    return {
      month: today.slice(0, 7),
      start,
      end,
      today,
      days,
      activeFrom,
      checkedCount: rows.length,
      backfillCount: rows.filter((row) => Number(row.backfilled || 0)).length,
      streak
    };
  }

  /** D4/D7：day_key 当天全部必做任务完成才打卡；同月历史日期补卡。 */
  function evaluateCheckin(dayKey, today, taskId = null, courseId = null) {
    if (!dayKey || dayKey < monthStartKey(today)) return null;
    // 以“已排班的轮次”为准：任务壳可能还没生成，不能因为没任务行就误判完成。
    const dueRounds = db
      .prepare(
        `SELECT r.id, r.round_no FROM review_round r
         JOIN review_plan p ON p.id = r.plan_id AND p.status = 'active'
         JOIN course c ON c.id = r.course_id AND c.deleted_at IS NULL
         WHERE r.due_date = ?
           AND (
             r.status IN ('available','in_progress','completed')
             OR (
               r.status = 'locked'
               AND NOT EXISTS (
                 SELECT 1 FROM review_round prev
                 WHERE prev.plan_id = r.plan_id AND prev.round_no < r.round_no AND prev.status <> 'completed'
               )
             )
           )
         ORDER BY r.id`
      )
      .all(dayKey);
    if (!dueRounds.length) return null;
    for (const round of dueRounds) {
      const kinds = ROUND_TASKS[Number(round.round_no)] || [];
      for (const kind of kinds) {
        const task = db
          .prepare('SELECT status FROM review_task WHERE round_id = ? AND kind = ?')
          .get(round.id, kind);
        if (!task || task.status !== 'done') return null;
      }
    }
    const existing = db.prepare('SELECT * FROM review_checkin WHERE day = ?').get(dayKey);
    if (existing) return { ...existing, existed: true };
    const backfilled = dayKey < today ? 1 : 0;
    db.prepare(
      `INSERT OR IGNORE INTO review_checkin
         (day, course_id, task_id, source, backfilled, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(dayKey, courseId, taskId, backfilled ? 'backfill' : 'auto', backfilled, nowSec(), nowSec());
    return db.prepare('SELECT * FROM review_checkin WHERE day = ?').get(dayKey);
  }

  function roundScore(roundId) {
    const row = db
      .prepare(
        `SELECT AVG(a.score) AS score FROM review_answer a
         JOIN review_question q ON q.id = a.question_id
         JOIN review_task t ON t.id = q.task_id
         WHERE t.round_id = ?`
      )
      .get(roundId);
    const practice = row?.score == null ? null : Number(row.score);
    // 线索推理也要计分：练习 60% + 推理 40%，任一缺失时只取存在的那一项。
    const infer = db
      .prepare(
        `SELECT AVG(score) AS score FROM review_task
         WHERE round_id = ? AND kind = 'inference' AND score IS NOT NULL`
      )
      .get(roundId);
    const reasoning = infer?.score == null ? null : Number(infer.score);
    if (practice == null && reasoning == null) return null;
    if (practice == null) return Math.round(reasoning * 10) / 10;
    if (reasoning == null) return Math.round(practice * 10) / 10;
    return Math.round((practice * 0.6 + reasoning * 0.4) * 10) / 10;
  }

  function finalizePlan(planId, roundId, score, today) {
    const plan = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(planId);
    if (!plan) return null;
    const course = courseRow(plan.course_id);
    const note = notesArtifact(plan.course_id);
    const mind = db
      .prepare('SELECT path FROM review_mindmap WHERE course_id = ? ORDER BY generated_at DESC LIMIT 1')
      .get(plan.course_id);
    const ts = nowSec();
    db.prepare(
      `INSERT INTO review_completion
         (course_id, completed_at, rounds, last_score, mindmap_path, note_path, created_at)
       VALUES (?, ?, 4, ?, ?, ?, ?)
       ON CONFLICT(course_id) DO UPDATE SET
         completed_at = excluded.completed_at, rounds = 4, last_score = excluded.last_score,
         mindmap_path = excluded.mindmap_path, note_path = excluded.note_path, created_at = excluded.created_at`
    ).run(plan.course_id, ts, score, mind?.path || null, note?.path || null, ts);
    // 第 4 轮清理会级联删除任务、薄弱点与低分作答：周报在删除前先归档，跨周后仍能复算。
    try {
      weekly?.archivePlan?.(planId);
    } catch (err) {
      log('review', '复习明细归档失败（不阻断清理）', { planId, message: clean(err.message, 120) });
    }
    db.prepare('DELETE FROM review_weak_point WHERE course_id = ?').run(plan.course_id);
    // FSRS 卡片与日志不随计划清理：它们只挂 course/kp，review_log.round_id/task_id 走 SET NULL，
    // 这样第 4 轮之后长期记忆状态不断档，后续共存/切换才有依据（本版只影子对照）。
    db.prepare('DELETE FROM review_plan WHERE id = ?').run(planId);
    log('review', '第 4 轮完成，复习数据已清理', { courseId: plan.course_id, title: course?.title, score });
    return db.prepare('SELECT * FROM review_completion WHERE course_id = ?').get(plan.course_id);
  }

  function completeTask(taskId, today, opts = {}) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(taskId);
    if (!task) return { ok: false, message: '任务不存在' };
    if (task.status === 'done') {
      return { ok: true, replayed: true, task: mapTask(task) };
    }
    const ts = nowSec();
    // 推理台任务：先结算本轮得分并把结论链镜像回 review_clue，再走原有完成任务流程。
    let inferScore = null;
    if (task.kind === 'inference' && inferModeForTask(task) === INFER_MODES.SYNTHESIS) {
      inferScore = inferScoreOf(task.id);
      try {
        mirrorInferChain(task);
      } catch (err) {
        log('review', '结论链镜像失败（不影响完成）', { taskId: task.id, message: clean(err.message, 120) });
      }
      if (inferScore != null) {
        db.prepare('UPDATE review_task SET score = ?, updated_at = ? WHERE id = ?').run(inferScore, ts, taskId);
      }
    }
    db.prepare(
      "UPDATE review_task SET status = 'done', completed_at = ?, updated_at = ?, last_error = NULL WHERE id = ?"
    ).run(ts, ts, taskId);
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const tasks = taskRows(task.round_id);
    const required = tasks.filter((row) => Number(row.required));
    const allDone = required.every((row) => row.status === 'done');
    let roundCompleted = false;
    let completion = null;
    let score = null;
    if (allDone && round && round.status !== 'completed') {
      roundCompleted = true;
      score = roundScore(round.id);
      db.prepare(
        "UPDATE review_round SET status = 'completed', completed_at = ?, score = ?, updated_at = ? WHERE id = ?"
      ).run(ts, score, ts, round.id);
      // 先结算打卡，再做第 4 轮清理；清理会级联删除任务行。
      const dayCheckin = evaluateCheckin(round.due_date, today, taskId, task.course_id);
      if (Number(round.round_no) === 4) {
        completion = tx(() => finalizePlan(round.plan_id, round.id, score, today));
      } else {
        refreshPlan(round.plan_id, today);
      }
      const after = db.prepare('SELECT * FROM review_task WHERE id = ?').get(taskId);
      return {
        ok: true,
        task: after ? mapTask(after) : { id: Number(taskId), roundId: Number(round.id), courseId: Number(task.course_id), kind: task.kind, label: TASK_LABELS[task.kind] || task.kind, dayKey: task.day_key, status: 'done', required: true, completedAt: ts, progress: null },
        roundCompleted,
        roundNo: Number(round.round_no),
        score,
        completion,
        checkin: dayCheckin
          ? { day: dayCheckin.day, backfilled: Boolean(Number(dayCheckin.backfilled || 0)), source: dayCheckin.source }
          : null
      };
    }
    const checkin = evaluateCheckin(round?.due_date, today, taskId, task.course_id);
    return {
      ok: true,
      task: mapTask(db.prepare('SELECT * FROM review_task WHERE id = ?').get(taskId)),
      roundCompleted,
      roundNo: round ? Number(round.round_no) : null,
      score,
      completion,
      checkin: checkin
        ? { day: checkin.day, backfilled: Boolean(Number(checkin.backfilled || 0)), source: checkin.source }
        : null,
      ...opts
    };
  }

  function sanitizeQuestion(row) {
    const payload = row.payload_json ? parseJson(row.payload_json, null) : null;
    // variants 只留在库里供后端选语言；一次只向前端下发已选中的那一份。
    if (payload && typeof payload === 'object') delete payload.variants;
    return {
      id: Number(row.id),
      seq: Number(row.seq),
      type: row.type,
      subtype: row.subtype || null,
      stem: row.stem,
      options: parseJson(row.options_json, []),
      // payload 只含渲染安全数据（模板、乱序步骤、语言、空位提示），绝不含答案。
      payload,
      codeLang: row.code_lang || null,
      difficulty: row.difficulty || null
    };
  }

  function localGrade(row, answer) {
    const truth = parseJson(row.answer_json, {});
    const type = row.type;
    if (type === 'single') {
      const picked = Number(Array.isArray(answer) ? answer[0] : answer?.index ?? answer);
      const ok = picked === Number(truth.value);
      return { isCorrect: ok, score: ok ? 1 : 0 };
    }
    if (type === 'multi') {
      const picked = (Array.isArray(answer) ? answer : answer?.indexes || []).map(Number).sort((a, b) => a - b);
      const right = (truth.value || []).map(Number).sort((a, b) => a - b);
      const ok = picked.length === right.length && picked.every((v, i) => v === right[i]);
      return { isCorrect: ok, score: ok ? 1 : 0 };
    }
    const text = normalizeText(typeof answer === 'string' ? answer : answer?.text);
    const keywords = (truth.keywords || []).map(normalizeText).filter(Boolean);
    if (keywords.length) {
      const hit = keywords.filter((word) => text.includes(word)).length;
      const ratio = hit / keywords.length;
      return { isCorrect: ratio >= 0.6, score: Math.round(ratio * 100) / 100 };
    }
    const target = normalizeText(truth.value);
    const ok = Boolean(target) && (text === target || text.includes(target) || target.includes(text && text.length >= 4 ? text : '\u0000'));
    return { isCorrect: ok, score: ok ? 1 : 0 };
  }

  /**
   * 作答判定：单选/多选仍用确定性下标比对；填空/简答/代码用 AI 判语义，
   * 失败或离线时退回关键词规则，保证不阻塞复习。
   */
  async function gradeQuestion(row, answer, courseId) {
    // 新题型先用确定性规则判分，不调模型、不执行代码。
    if (row.subtype === QUESTION_SUBTYPES.CODE_CLOZE) {
      return { ...gradeCodeCloze(row.answer_json, answer), source: 'local' };
    }
    if (row.subtype === QUESTION_SUBTYPES.STEP_ORDER) {
      return { ...gradeStepOrder(row.answer_json, answer), source: 'local' };
    }
    if (row.subtype === QUESTION_SUBTYPES.FORMULA_CLOZE) {
      return { ...gradeFormulaCloze(row.answer_json, answer), source: 'local' };
    }
    if (row.subtype === QUESTION_SUBTYPES.BUG_HUNT) {
      return { ...gradeBugHunt(row.answer_json, answer), source: 'local' };
    }
    if (row.subtype === QUESTION_SUBTYPES.CASE_APPLY) {
      return { ...gradeCaseApply(row.answer_json, answer), source: 'local' };
    }
    const local = localGrade(row, answer);
    if (row.type === 'single' || row.type === 'multi') return { ...local, source: 'local' };
    const student = clean(typeof answer === 'string' ? answer : answer?.text, 1200);
    if (!student) return { ...local, source: 'local' };
    if (!llm?.keyInfo?.().ready) return { ...local, source: 'local' };
    const truth = parseJson(row.answer_json, {});
    const kpId = Number(row.kp_id);
    const context = Number.isFinite(kpId) && kpId > 0
      ? buildReviewContext(store, courseId, { kpIds: [kpId], kpLimit: 1, budgetChars: 650, quotesPerKp: 1, includeAdjacent: false })
      : null;
    try {
      const result = await llm.jsonChat({
        messages: [
          {
            role: 'system',
            content:
              '你是判分器。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
              '根据参考答案和材料判断学生答案是否表达了同一个意思：同义改写算对；关键词碰巧出现但语义相反、条件被换掉、数量级说反算错；空答案算错；不要求逐字一致。\n' +
              '不评价表达风格；材料只用于核对术语，不要引入材料外的知识。\n' +
              'JSON 形状：{"correct":true|false,"score":0到1,"reason":"不超过30字"}'
          },
          {
            role: 'user',
            content:
              `题目：${row.stem}\n题型：${row.type}\n参考答案：${truth.value || ''}\n关键词：${(truth.keywords || []).join('、')}\n` +
              `材料：\n${context?.context || '（无）'}\n学生答案：${student}`
          }
        ],
        maxTokens: 220,
        temperature: 0.1
      });
      recordUsage(courseId, 'chat', result);
      const parsed = parseJson(result.content, null);
      if (typeof parsed?.correct === 'boolean') {
        const score = Number(parsed.score);
        return {
          isCorrect: parsed.correct,
          score: Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : parsed.correct ? 1 : 0,
          feedback: clean(parsed.reason, 120) || null,
          source: 'ai',
          promptTokens: result.usage?.promptTokens ?? null,
          ms: result.ms ?? null
        };
      }
    } catch (err) {
      log('review', 'AI 判分失败，退回关键词规则', { questionId: row.id, message: clean(err.message, 120) });
    }
    return { ...local, source: 'local' };
  }

  async function submitAnswer({ questionId, answer, today = dateKeyOf(), durationMs = null, pasted = false }) {
    const question = db.prepare('SELECT * FROM review_question WHERE id = ?').get(Number(questionId));
    if (!question) return { ok: false, message: '题目不存在' };
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(question.task_id);
    const graded = await gradeQuestion(question, answer, task?.course_id);
    log('review', '作答判定', {
      questionId: question.id,
      type: question.type,
      subtype: question.subtype || null,
      source: graded.source || 'local',
      isCorrect: graded.isCorrect,
      score: graded.score,
      promptTokens: graded.promptTokens ?? null,
      ms: graded.ms ?? null
    });
    const attempt = Number(
      db.prepare('SELECT COALESCE(MAX(attempt), 0) AS n FROM review_answer WHERE question_id = ?').get(question.id).n || 0
    ) + 1;
    const elapsed = durationMs == null ? null : Math.max(0, Math.min(30 * 60 * 1000, Number(durationMs) || 0));
    db.prepare(
      `INSERT INTO review_answer
         (question_id, attempt, answer_json, is_correct, score, feedback, created_at, duration_ms, judge_source, pasted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      question.id,
      attempt,
      JSON.stringify(answer ?? null),
      graded.isCorrect ? 1 : 0,
      graded.score,
      graded.feedback || null,
      nowSec(),
      elapsed,
      graded.source || 'local',
      pasted ? 1 : 0
    );
    // FSRS 影子：判分后顺手记一次评分；只写卡片/日志，不影响题目、任务与四轮排期。
    shadowRateQuestion(question, task, graded, elapsed);
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM review_question WHERE task_id = ?').get(task.id).n || 0);
    const answered = Number(
      db
        .prepare('SELECT COUNT(DISTINCT question_id) AS n FROM review_answer WHERE question_id IN (SELECT id FROM review_question WHERE task_id = ?)')
        .get(task.id).n || 0
    );
    let completed = null;
    if (task.status !== 'done' && total > 0 && answered >= total) {
      completed = completeTask(task.id, today);
    }
    return {
      ok: true,
      isCorrect: graded.isCorrect,
      score: graded.score,
      feedback: graded.feedback || null,
      explanation: question.explanation || null,
      answered,
      total,
      ...(task.status === 'done' && answered >= total ? { correctAnswer: parseJson(question.answer_json, null) } : {}),
      completion: completed
    };
  }

  function signatureOf(courseId, roundNo, kind) {
    const kps = db
      .prepare("SELECT id, updated_at FROM knowledge_point WHERE course_id = ? AND state = 'active' ORDER BY id")
      .all(courseId);
    const form = guessKind(courseRow(courseId));
    return crypto
      .createHash('sha256')
      .update(`${REVIEW_PROMPT_VERSION}|${REVIEW_CONTEXT_VERSION}|${form}|${courseId}|${roundNo}|${kind}|${kps.map((kp) => `${kp.id}:${kp.updated_at}`).join(',')}`)
      .digest('hex')
      .slice(0, 40);
  }

  function cachedPayload(planId, roundNo, kind, signature) {
    const row = db
      .prepare(
        'SELECT payload_json, model FROM review_ai_cache WHERE plan_id = ? AND round_no = ? AND task_kind = ? AND signature = ?'
      )
      .get(planId, roundNo, kind, signature);
    return row ? { payload: parseJson(row.payload_json, null), model: row.model } : null;
  }

  function saveCache(planId, courseId, roundNo, kind, signature, payload, model) {
    db.prepare(
      `INSERT OR REPLACE INTO review_ai_cache
         (course_id, plan_id, round_no, task_kind, signature, payload_json, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(courseId, planId, roundNo, kind, signature, JSON.stringify(payload), model, nowSec());
  }

  function recordUsage(courseId, kind, result) {
    if (!result) return;
    try {
      store.insertUsage({
        ts: nowSec(),
        courseId,
        kind,
        model: result.model,
        promptTokens: result.usage?.promptTokens,
        cachedTokens: result.usage?.cachedTokens,
        completionTokens: result.usage?.completionTokens,
        costCny: result.costCny,
        priceVersion: result.priceVersion,
        estimated: result.estimated,
        requestId: result.requestId
      });
    } catch (err) {
      log('review', '用量记录失败（不影响复习）', { message: err.message });
    }
  }

  function briefOf(kp) {
    return {
      id: kp.id,
      title: kp.title,
      summary: kp.summary,
      points: kp.points.slice(0, 3),
      code: kp.codeText ? clean(kp.codeText, 240) : undefined
    };
  }

  function kpBrief(courseId, list = null, limit = MAX_LLM_KPS) {
    const source = list || activeKps(courseId);
    return source.slice(0, limit).map(briefOf);
  }

  function openWeakTexts(courseId, limit = 6) {
    return db
      .prepare(
        `SELECT text, kp_id AS kpId FROM review_weak_point
         WHERE course_id = ? AND status = 'open'
         ORDER BY id DESC LIMIT ?`
      )
      .all(courseId, limit)
      .map((row) => ({ kpId: row.kpId == null ? null : Number(row.kpId), text: clean(row.text, 120) }))
      .filter((item) => item.text);
  }

  /** 出题落在材料范围内的客观指标：题目文本的 bigram 有多少能在“知识点+原文”里找到。 */
  function groundedRatio(text, source) {
    const q = new Set(tokenize(text));
    if (!q.size) return 0;
    const s = new Set(tokenize(source));
    let hit = 0;
    for (const token of q) if (s.has(token)) hit += 1;
    return Math.round((hit / q.size) * 1000) / 1000;
  }

  // ---------------------------------------------------------------------------
  // 实践题型（v21）：步骤排序 + 代码补全。素材只读 kp_note / knowledge_point，
  // 不执行用户代码；没有素材就返回空态，不硬造。
  // ---------------------------------------------------------------------------

  /** 一个知识点可能有笔记示例 + 抽取代码两份素材，每份还可能含多个围栏代码块。 */
  function codeMaterialsOf(kp, note) {
    const materials = [];
    const seen = new Set();
    const push = (codeText, source, sourceLabel) => {
      const text = String(codeText || '').trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      materials.push({ codeText: text, source, sourceLabel });
    };
    if (note && note.state !== 'failed' && note.exampleKind === 'code') {
      push(
        note.exampleText,
        note.template === 'detailed' ? 'kp_note_detailed' : 'kp_note_draft',
        '通用标准实现，非课上原话'
      );
    }
    push(kp?.codeText, 'kp_code', '知识点代码（已过健全性检查）');
    return materials;
  }

  function practiceInventory(course, roundNo, form = null) {
    const kps = activeKps(course.id);
    const notes = kpNoteMap(course.id);
    const primary = form || guessKind(course);
    const stepSlots = [];
    const codeSlots = [];
    const formulaSlots = [];
    const bugSlots = [];
    const caseSlots = [];
    const codeReasons = new Set();
    const formulaReasons = new Set();
    const bugReasons = new Set();
    const caseReasons = new Set();
    const materialsByKp = new Map();
    const wantCode = primary === FORM_TYPES.CODE || primary === FORM_TYPES.PRACTICE;
    const wantFormula = primary === FORM_TYPES.DERIVATION;
    const wantBug = primary === FORM_TYPES.PRACTICE;
    const wantCase = primary === FORM_TYPES.CONCEPT;
    for (const kp of kps) {
      const note = notes.get(kp.id) || null;
      const noteOk = Boolean(note && note.state !== 'failed');
      const explanations = noteOk ? [note.explanation] : [];
      const steps = stepCandidates({ points: kp.points, explanations });
      if (steps.length >= 3) stepSlots.push({ kp, steps });
      const materials = codeMaterialsOf(kp, note);
      if (materials.length) materialsByKp.set(kp.id, materials);

      if (wantFormula) {
        const built = buildFormulaCloze({
          kpId: kp.id,
          kpTitle: kp.title,
          exampleText: noteOk ? note.exampleText : '',
          exampleKind: noteOk ? note.exampleKind : 'none',
          explanations,
          seed: Number(course.id) * 1009 + Number(roundNo) * 37 + Number(kp.id),
          roundNo
        });
        if (built.question) formulaSlots.push(built.question);
        else if (built.reason) formulaReasons.add(built.reason);
      }

      if (wantBug) {
        const built = buildBugHunt({
          kpId: kp.id,
          kpTitle: kp.title,
          steps,
          pitfalls: noteOk ? note.pitfalls : [],
          codeText: materials[0]?.codeText || '',
          langHint: materials[0]?.langHint || null,
          seed: Number(course.id) * 1009 + Number(roundNo) * 37 + Number(kp.id),
          roundNo
        });
        if (built.question) bugSlots.push(built.question);
        else if (built.reason) bugReasons.add(built.reason);
      }

      if (wantCase) {
        const distractors = kps
          .filter((other) => other.id !== kp.id)
          .map((other) => {
            const otherNote = notes.get(other.id) || null;
            return {
              title: other.title,
              explanation: otherNote && otherNote.state !== 'failed' ? otherNote.explanation : ''
            };
          });
        const built = buildCaseApply({
          kpId: kp.id,
          kpTitle: kp.title,
          explanation: noteOk ? note.explanation : '',
          pitfalls: noteOk ? note.pitfalls : [],
          exampleText: noteOk ? note.exampleText : '',
          exampleKind: noteOk ? note.exampleKind : 'none',
          points: kp.points,
          distractors,
          seed: Number(course.id) * 1009 + Number(roundNo) * 37 + Number(kp.id),
          roundNo
        });
        if (built.question) caseSlots.push(built.question);
        else if (built.reason) caseReasons.add(built.reason);
      }
    }
    let codeMaterialCount = 0;
    for (const kp of kps) {
      const materials = materialsByKp.get(kp.id);
      if (!materials?.length) continue;
      codeMaterialCount += 1;
      if (!wantCode) continue;
      const built = buildCodeCloze({
        kpId: kp.id,
        kpTitle: kp.title,
        codeText: materials[0].codeText,
        source: materials[0].source,
        sourceLabel: materials[0].sourceLabel,
        alternates: materials.slice(1),
        seed: Number(course.id) * 1009 + Number(roundNo) * 37 + Number(kp.id),
        roundNo
      });
      if (built.question) codeSlots.push(built.question);
      else if (built.reason) codeReasons.add(built.reason);
    }
    return {
      kps,
      notes,
      primary,
      stepSlots,
      codeSlots,
      formulaSlots,
      bugSlots,
      caseSlots,
      codeMaterialCount,
      codeReasons,
      formulaReasons,
      bugReasons,
      caseReasons
    };
  }

  function firstReason(set, fallback) {
    for (const reason of set) return reason;
    return fallback;
  }

  function practiceAvailabilityOf(inventory) {
    const primary = inventory.primary;
    const stepAvailable = inventory.stepSlots.length > 0;
    const codeAvailable = inventory.codeSlots.length > 0;
    const formulaAvailable = inventory.formulaSlots.length > 0;
    const bugAvailable = inventory.bugSlots.length > 0;
    const caseAvailable = inventory.caseSlots.length > 0;
    return {
      stepOrder: {
        available: stepAvailable,
        candidates: inventory.stepSlots.length,
        reason: stepAvailable ? null : 'too_few_steps',
        applicable: true
      },
      codeCloze: {
        available: codeAvailable,
        candidates: inventory.codeSlots.length,
        reason: codeAvailable
          ? null
          : inventory.primary === FORM_TYPES.CODE || inventory.primary === FORM_TYPES.PRACTICE
            ? inventory.codeMaterialCount
              ? 'code_not_reliable'
              : 'no_code_material'
            : 'not_applicable',
        applicable: primary === FORM_TYPES.CODE || primary === FORM_TYPES.PRACTICE
      },
      formulaCloze: {
        available: formulaAvailable,
        candidates: inventory.formulaSlots.length,
        reason: formulaAvailable
          ? null
          : inventory.primary === FORM_TYPES.DERIVATION
            ? firstReason(inventory.formulaReasons, 'no_formula_material')
            : 'not_applicable',
        applicable: primary === FORM_TYPES.DERIVATION
      },
      bugHunt: {
        available: bugAvailable,
        candidates: inventory.bugSlots.length,
        reason: bugAvailable
          ? null
          : inventory.primary === FORM_TYPES.PRACTICE
            ? firstReason(inventory.bugReasons, 'no_error_material')
            : 'not_applicable',
        applicable: primary === FORM_TYPES.PRACTICE
      },
      caseApply: {
        available: caseAvailable,
        candidates: inventory.caseSlots.length,
        reason: caseAvailable
          ? null
          : inventory.primary === FORM_TYPES.CONCEPT
            ? firstReason(inventory.caseReasons, 'no_case_material')
            : 'not_applicable',
        applicable: primary === FORM_TYPES.CONCEPT
      }
    };
  }

  /**
   * 题型路由（沿用五型，不新增分类器）：
   * - 概念理解型 → 案例判断；素材不足才回到通用出题；
   * - 计算推导型 → 公式填空 + 步骤排序；
   * - 实践操作型 → 错误定位 + 步骤排序 + 代码补全；
   * - 代码实现型 → 步骤排序 + 代码补全（批次 1 行为不变）。
   */
  function practiceQuota(form, roundNo) {
    if (form === FORM_TYPES.CONCEPT) {
      return { caseApply: roundNo >= 3 ? 2 : 3, formulaCloze: 0, bugHunt: 0, stepOrder: 0, codeCloze: 0 };
    }
    if (form === FORM_TYPES.DERIVATION) {
      return { caseApply: 0, formulaCloze: roundNo === 2 ? 2 : 1, bugHunt: 0, stepOrder: roundNo === 2 ? 2 : 1, codeCloze: 0 };
    }
    if (form === FORM_TYPES.PRACTICE) {
      return { caseApply: 0, formulaCloze: 0, bugHunt: roundNo === 2 ? 2 : 1, stepOrder: roundNo === 2 ? 2 : 1, codeCloze: 1 };
    }
    return {
      caseApply: 0,
      formulaCloze: 0,
      bugHunt: 0,
      stepOrder: roundNo === 2 ? 3 : 1,
      codeCloze: roundNo === 2 ? 1 : roundNo === 3 ? 2 : 1
    };
  }

  function buildPracticeQuestions(course, roundNo, form = null) {
    const primary = form || guessKind(course);
    const inventory = practiceInventory(course, roundNo, primary);
    const quota = practiceQuota(primary, roundNo);
    const stepQuestions = [];
    for (const slot of inventory.stepSlots.slice(0, quota.stepOrder)) {
      const built = buildStepOrder({
        kpId: slot.kp.id,
        kpTitle: slot.kp.title,
        steps: slot.steps,
        seed: Number(course.id) * 1009 + Number(roundNo) * 37 + Number(slot.kp.id),
        roundNo
      });
      if (built.question) stepQuestions.push(built.question);
    }
    const codeQuestions = inventory.codeSlots.slice(0, quota.codeCloze);
    const formulaQuestions = inventory.formulaSlots.slice(0, quota.formulaCloze);
    const bugQuestions = inventory.bugSlots.slice(0, quota.bugHunt);
    const caseQuestions = inventory.caseSlots.slice(0, quota.caseApply);
    let questions;
    if (primary === FORM_TYPES.CONCEPT) {
      questions = caseQuestions;
    } else if (primary === FORM_TYPES.DERIVATION) {
      questions = [...formulaQuestions, ...stepQuestions];
    } else if (primary === FORM_TYPES.PRACTICE) {
      questions = [...bugQuestions, ...stepQuestions, ...codeQuestions];
    } else {
      questions = roundNo === 3 ? [...codeQuestions, ...stepQuestions] : [...stepQuestions, ...codeQuestions];
    }
    return { questions: questions.slice(0, 5), availability: practiceAvailabilityOf(inventory), inventory };
  }

  // ---------------------------------------------------------------------------
  // 代码补全按用户选中的语言走模型重出；缓存键是「知识点 + 语言」。
  // 只做静态解析与校验，绝不执行模型或用户代码。
  // ---------------------------------------------------------------------------
  const CODE_LANG_LABELS = { python: 'Python', c: 'C', java: 'Java' };

  function normalizeCodeLang(value) {
    const lang = normalizeLanguageTag(value);
    return lang && CODE_LANG_LABELS[lang] ? lang : null;
  }

  function codeLangLabel(lang) {
    return CODE_LANG_LABELS[lang] || '代码';
  }

  function codeLangCacheGet(courseId, kpId, lang) {
    const row = db
      .prepare('SELECT payload_json, answer_json FROM review_code_lang_cache WHERE course_id = ? AND kp_id = ? AND lang = ?')
      .get(Number(courseId), Number(kpId), lang);
    if (!row) return null;
    const question = parseJson(row.payload_json, null);
    const answer = parseJson(row.answer_json, null);
    if (!question?.payload?.template || !Array.isArray(answer?.blanks)) return null;
    return { ...question, answer };
  }

  function codeLangCacheSave(courseId, kpId, lang, question) {
    db.prepare(
      `INSERT INTO review_code_lang_cache (course_id, kp_id, lang, payload_json, answer_json, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(course_id, kp_id, lang) DO UPDATE SET
         payload_json = excluded.payload_json,
         answer_json = excluded.answer_json,
         model = excluded.model,
         created_at = excluded.created_at`
    ).run(
      Number(courseId),
      Number(kpId),
      lang,
      JSON.stringify(question),
      JSON.stringify(question.answer),
      llmModel(),
      nowSec()
    );
  }

  function stripCodeFence(code) {
    return String(code || '')
      .replace(/\r\n/g, '\n')
      .trim()
      .replace(/^```[a-zA-Z0-9+#-]*\s*\n?/, '')
      .replace(/\n?```\s*$/, '')
      .trim();
  }

  function generatedCodeQuestion(parsed, { kpId, kpTitle, lang, difficulty }) {
    const code = stripCodeFence(parsed?.code);
    if (!code || code.includes('```') || code.length > 4000) return null;
    const rawAnswers = Array.isArray(parsed?.answers) ? parsed.answers : [];
    if (rawAnswers.length < 3 || rawAnswers.length > 5) return null;
    const placeholders = [...code.matchAll(/\[\[(\d+)\]\]/g)];
    if (placeholders.length !== rawAnswers.length) return null;
    if (placeholders.some((match, index) => Number(match[1]) !== index + 1)) return null;
    if (code.replace(/\[\[\d+\]\]/g, '').includes('[[')) return null;
    const blanks = rawAnswers.map((entry, index) => {
      const item = typeof entry === 'string' ? { answer: entry } : entry || {};
      const answer = clean(item.answer, 120);
      if (!answer) return null;
      return {
        index: index + 1,
        answer,
        hint: clean(item.hint, 30) || `第 ${index + 1} 空`
      };
    });
    if (blanks.some((blank) => !blank)) return null;
    const filled = code.replace(/\[\[(\d+)\]\]/g, (match, num) => blanks[Number(num) - 1]?.answer || match);
    const analysis = analyzeCodeMaterial(filled, kpTitle, lang);
    if (!analysis.ok) return null;
    return {
      kpId: Number(kpId) || null,
      type: 'code',
      subtype: QUESTION_SUBTYPES.CODE_CLOZE,
      stem:
        clean(parsed?.stem, 300) ||
        `补全下面这段 ${codeLangLabel(lang)} 代码中的关键位置，使「${clean(kpTitle, 60)}」的流程成立。`,
      options: [],
      payload: {
        instruction: '逐空填写；只看空位附近的提示，不要改动空位以外的代码。',
        template: code,
        lang,
        source: 'code_lang_model',
        sourceLabel: `模型生成 · ${codeLangLabel(lang)}`,
        blanks: blanks.map((blank) => ({ index: blank.index, hint: blank.hint })),
        blankCount: blanks.length,
        fallbackNotice: null
      },
      answer: { blanks: blanks.map((blank) => blank.answer) },
      rubric: { perBlank: 1, pass: 0.75 },
      codeLang: lang,
      explanation: `完整参考代码：\n${filled}`,
      difficulty: difficulty || '基础'
    };
  }

  async function generateCodeForKp(course, kp, lang, { difficulty = '基础' } = {}) {
    const cached = codeLangCacheGet(course.id, kp.id, lang);
    if (cached) return { question: cached, cacheHit: true };
    if (!llm?.keyInfo?.().ready) return { question: null, cacheHit: false, reason: 'llm_not_ready' };
    const note = kpNoteMap(course.id).get(kp.id) || null;
    const sourceCode =
      note && note.state !== 'failed' && note.exampleKind === 'code' ? note.exampleText : kp.codeText || '';
    const material = [
      `知识点：${kp.title}`,
      kp.summary ? `摘要：${kp.summary}` : '',
      (kp.points || []).slice(0, 4).join('\n'),
      sourceCode ? `已有示例（可参考，不必照抄）：\n${String(sourceCode).slice(0, 1800)}` : ''
    ]
      .filter(Boolean)
      .join('\n');
    const system =
      '你是代码补全出题器。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
      '规则：\n' +
      `1. 只出 ${codeLangLabel(lang)} 代码；代码必须语法完整、可读，但不要执行。\n` +
      '2. 用 [[1]]、[[2]]… 在原位标记 3–5 个空，序号必须连续；空要落在循环/判断/返回值/赋值等关键位置。\n' +
      '3. answers 与占位序号一一对应，每项是 {"hint":"短提示","answer":"精确答案"}；答案必须在代码中唯一。\n' +
      '4. 题目只考给定知识点，不引入新材料；stem 用中文，可包含知识点名。\n' +
      'JSON 形状：{"stem":"...","code":"... [[1]] ...","answers":[{"hint":"...","answer":"..."}],"explanation":"..."}';
    const user = `${material}\n\n只输出 JSON，语言 ${codeLangLabel(lang)}。`;
    try {
      const used = await llm.jsonChat({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        maxTokens: 1800,
        temperature: 0.3
      });
      recordUsage(course.id, 'pack_gen', used);
      const parsed = parseJson(used?.content, null);
      const question = generatedCodeQuestion(parsed, {
        kpId: kp.id,
        kpTitle: kp.title,
        lang,
        difficulty
      });
      if (!question) return { question: null, cacheHit: false, reason: 'invalid_model_output' };
      codeLangCacheSave(course.id, kp.id, lang, question);
      return { question, cacheHit: false };
    } catch (err) {
      log('review', '代码题按语言生成失败', { courseId: course.id, kpId: kp.id, lang, message: clean(err.message, 120) });
      return { question: null, cacheHit: false, reason: 'llm_failed' };
    }
  }

  function fallbackCodeForKp(course, kp) {
    const note = kpNoteMap(course.id).get(kp.id) || null;
    const materials = codeMaterialsOf(kp, note);
    if (!materials.length) return null;
    return buildCodeCloze({
      kpId: kp.id,
      kpTitle: kp.title,
      codeText: materials[0].codeText,
      source: materials[0].source,
      sourceLabel: materials[0].sourceLabel,
      alternates: materials.slice(1),
      seed: Number(course.id) * 1009 + Number(kp.id),
      roundNo: 2
    });
  }

  function saveQuestionContent(row, question, sourceModel) {
    db.prepare(
      `UPDATE review_question
       SET stem = ?, payload_json = ?, answer_json = ?, code_lang = ?, difficulty = ?, source_model = ?
       WHERE id = ?`
    ).run(
      question.stem,
      JSON.stringify(question.payload || {}),
      JSON.stringify(question.answer || {}),
      question.codeLang || null,
      question.difficulty || row.difficulty || null,
      sourceModel,
      row.id
    );
    return db.prepare('SELECT * FROM review_question WHERE id = ?').get(row.id);
  }

  /** 默认代码题按 Java 出；本地素材已是 Java 就缓存复用，否则调模型生成。 */
  async function upgradeDefaultCodeQuestion(course, built) {
    const index = built.questions.findIndex((question) => question.subtype === QUESTION_SUBTYPES.CODE_CLOZE);
    if (index < 0) return built;
    const current = built.questions[index];
    const kp = db.prepare('SELECT * FROM knowledge_point WHERE id = ?').get(Number(current.kpId));
    if (!kp) return built;
    if (current.codeLang === 'java') {
      if (!codeLangCacheGet(course.id, kp.id, 'java')) codeLangCacheSave(course.id, kp.id, 'java', current);
      return built;
    }
    const generated = await generateCodeForKp(course, kp, 'java', { difficulty: current.difficulty });
    if (generated.question) {
      built.questions[index] = generated.question;
    } else {
      current.payload = {
        ...current.payload,
        requestedLang: 'java',
        fallbackNotice: '已回退，模型未生成该语言题目'
      };
    }
    return built;
  }

  async function codeLangGenerate({ questionId, lang } = {}) {
    const row = db.prepare('SELECT * FROM review_question WHERE id = ?').get(Number(questionId));
    if (!row || row.subtype !== QUESTION_SUBTYPES.CODE_CLOZE) {
      return { ok: false, message: '题目不存在或不是代码补全' };
    }
    const target = normalizeCodeLang(lang);
    if (!target) return { ok: false, message: '语言只能是 Python / C / Java' };
    const course = courseRow(row.course_id);
    const kp = db.prepare('SELECT * FROM knowledge_point WHERE id = ?').get(Number(row.kp_id));
    if (!course || !kp) return { ok: false, message: '知识点不存在' };
    const generated = await generateCodeForKp(course, kp, target, {
      difficulty: row.difficulty || '基础'
    });
    if (generated.question) {
      const updated = saveQuestionContent(row, generated.question, 'ai-code-lang');
      return {
        ok: true,
        question: sanitizeQuestion(updated),
        cacheHit: Boolean(generated.cacheHit),
        fallback: false,
        lang: target
      };
    }
    // 模型失败：回退到该知识点已有素材，题面明确标注，不静默换语言。
    const fallback = fallbackCodeForKp(course, kp);
    let question;
    if (fallback?.question) {
      question = fallback.question;
      question.difficulty = row.difficulty || question.difficulty;
    } else {
      question = {
        kpId: row.kp_id,
        type: 'code',
        subtype: QUESTION_SUBTYPES.CODE_CLOZE,
        stem: row.stem,
        payload: parseJson(row.payload_json, {}) || {},
        answer: parseJson(row.answer_json, {}) || {},
        codeLang: row.code_lang || 'unknown',
        difficulty: row.difficulty || '基础'
      };
    }
    question.payload = {
      ...question.payload,
      requestedLang: target,
      fallbackNotice: '已回退，模型未生成该语言题目'
    };
    const updated = saveQuestionContent(row, question, 'local-code-fallback');
    return {
      ok: true,
      question: sanitizeQuestion(updated),
      cacheHit: false,
      fallback: true,
      lang: target,
      message: '模型未生成该语言题目，已回退到已有素材'
    };
  }

  /** 未出题时必须说清缺哪族素材，不静默退回简答。 */
  function emptyPracticeState(course, roundNo, form = null) {
    const primary = form || guessKind(course);
    const inventory = practiceInventory(course, roundNo, primary);
    const availability = practiceAvailabilityOf(inventory);
    const reasons = [];
    const label = FORM_TYPE_LABELS[primary] || '当前';
    if (primary === FORM_TYPES.CONCEPT) {
      if (!availability.caseApply.available) {
        if (availability.caseApply.reason === 'no_case_material') reasons.push('缺少可用的案例场景（案例例子/易错句/条件句）');
        else if (availability.caseApply.reason === 'no_rule_material') reasons.push('缺少可用的讲解或规则句');
        else reasons.push('同课程其他知识点不足，凑不出 3 个选项');
      }
    } else if (primary === FORM_TYPES.DERIVATION) {
      if (!availability.formulaCloze.available) {
        reasons.push(
          availability.formulaCloze.reason === 'no_formula_material'
            ? '没有可信公式素材（笔记公式或讲解中的公式句）'
            : '公式素材未通过可信度检查'
        );
      }
      if (!availability.stepOrder.available) reasons.push('步骤不足 3 条');
    } else if (primary === FORM_TYPES.PRACTICE) {
      if (!availability.bugHunt.available) {
        if (availability.bugHunt.reason === 'no_pitfall_material') reasons.push('没有可用易错素材');
        else if (availability.bugHunt.reason === 'too_few_steps') reasons.push('步骤不足 3 条');
        else reasons.push('没有可改写的可信代码行');
      }
      if (!availability.stepOrder.available) reasons.push('步骤不足 3 条');
      if (!availability.codeCloze.available) {
        reasons.push(
          availability.codeCloze.reason === 'no_code_material' ? '没有可信代码行' : '代码素材未通过健全性检查'
        );
      }
    } else {
      if (!availability.stepOrder.available) reasons.push('步骤不足 3 条');
      if (!availability.codeCloze.available) {
        reasons.push(
          availability.codeCloze.reason === 'no_code_material' ? '没有可信代码行' : '代码素材未通过健全性检查'
        );
      }
    }
    return {
      availability,
      emptyState: {
        code: 'NO_PRACTICE_MATERIAL',
        message: `本课暂未生成${label}专项题：${[...new Set(reasons)].join('；') || '缺少可用素材'}。补充笔记或深度讲解后再试。`
      }
    };
  }

  function fallbackQuestions(course, roundNo, kind) {
    const kps = activeKps(course.id);
    const questions = [];
    if (!kps.length) return questions;
    const pool = [];
    for (const kp of kps) {
      for (const point of kp.points.length ? kp.points : [kp.summary]) {
        if (point) pool.push(point);
      }
    }
    const uniq = [...new Set(pool)];
    if (kind === 'inference') {
      const limit = roundNo === 4 ? Math.min(10, kps.length) : Math.min(7, kps.length);
      for (let i = 0; i < limit; i += 1) {
        const kp = kps[i % kps.length];
        const correct = kp.points[0] || kp.summary || kp.title;
        const wrong = uniq.filter((item) => item !== correct).slice(i, i + 3);
        while (wrong.length < 3) wrong.push(`与本节无关的表述 ${wrong.length + 1}`);
        const options = [correct, ...wrong.slice(0, 3)];
        const shift = i % options.length;
        const rotated = options.slice(shift).concat(options.slice(0, shift));
        questions.push({
          kpId: kp.id,
          type: 'single',
          stem: `关于「${kp.title}」，下列哪项最符合本节内容？`,
          options: rotated,
          answer: { value: rotated.indexOf(correct) },
          explanation: `本节要点：${clean(correct, 100)}`,
          difficulty: '基础'
        });
      }
      if (kps.length >= 4) {
        const kp = kps[0];
        const right = kp.points.slice(0, 2);
        const wrong = uniq.filter((item) => !right.includes(item)).slice(0, 2);
        if (right.length === 2 && wrong.length === 2) {
          const options = [...right, ...wrong];
          questions.push({
            kpId: kp.id,
            type: 'multi',
            stem: `以下哪些属于「${kp.title}」的要点？（多选）`,
            options,
            answer: { value: [0, 1] },
            explanation: `正确选项：${right.join('；')}`,
            difficulty: '基础'
          });
        }
      }
      return questions;
    }
    const limit = roundNo === 4 ? Math.min(6, kps.length) : Math.min(6, Math.max(5, kps.length));
    for (let i = 0; i < limit; i += 1) {
      const kp = kps[i % kps.length];
      const point = kp.points[0] || kp.summary || kp.title;
      const form = guessKind(course);
      const isCode =
        Boolean(kp.codeText) &&
        (form === FORM_TYPES.CODE || form === FORM_TYPES.PRACTICE) &&
        analyzeCodeMaterial(kp.codeText, kp.title).ok;
      questions.push({
        kpId: kp.id,
        type: isCode ? 'code' : 'short',
        stem: isCode
          ? `请写出「${kp.title}」的关键代码步骤或核心实现。`
          : `请用自己的话复述「${kp.title}」的核心要点。`,
        options: [],
        answer: { value: point, keywords: [point] },
        explanation: `参考：${clean(point, 120)}`,
        difficulty: i >= limit - 2 ? '提高' : '基础'
      });
    }
    return questions;
  }

  async function aiQuestions(course, roundNo, kind) {
    if (!llm?.keyInfo?.().ready) return null;
    const picked = pickReviewKps(store, course.id, { limit: MAX_QUESTION_KPS });
    if (!picked.length) return null;
    const kps = kpBrief(course.id, picked, MAX_QUESTION_KPS);
    const allowed = new Set(kps.map((kp) => Number(kp.id)));
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: MAX_QUESTION_KPS,
      budgetChars: 1500,
      quotesPerKp: 1,
      includeAdjacent: kind !== 'inference'
    });
    const isInference = kind === 'inference';
    const want = isInference ? (roundNo === 4 ? 9 : 7) : roundNo === 4 ? 5 : 6;
    const typeRule = isInference
      ? '2. 只允许 single / multi；每题 4 个选项；干扰项必须是同课程、同知识点的合理错误（概念混淆、条件对调、因果倒置、漏掉限定），禁止“以上都不对”和无关项。\n' +
        '3. answer.value：单选为选项下标数字，多选为下标数组（2 项）；正确答案必须唯一。\n'
      : '2. 只允许 fill / short / code；禁止 single / multi，禁止输出 options 字段。\n' +
        '3. fill 用 ____ 表示空位；short/code 必须给出参考答案 answer.value 与可判分的 answer.keywords，keywords 必须是材料中的术语，不要用“正确”“理解”这类空词。\n';
    const shape = isInference
      ? '{"questions":[{"kpId":1,"type":"single|multi","stem":"...","options":["..."],"answer":{"value":0},"explanation":"...","difficulty":"基础|进阶"}]}'
      : '{"questions":[{"kpId":1,"type":"fill|short|code","stem":"...","answer":{"value":"参考答案","keywords":["术语1","术语2"]},"explanation":"...","difficulty":"基础|进阶"}]}';
    const system =
      '你是课程复习出题器。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
      '题目只能依据【知识点】与【原始材料】出，不得引入材料外的知识或数字；原文是 ASR 转写，可能有同音错字，以知识点摘要/要点为准。\n' +
      '规则：\n' +
      '1. 每题 kpId 必须取给定知识点 id；一道题只考一个知识点。\n' +
      typeRule +
      '4. explanation 只复述材料依据，不扩写；不要照抄整段原文当题干。\n' +
      `JSON 形状：${shape}`;
    const weak = openWeakTexts(course.id);
    const material = context?.context || '（本课程暂无可用原文，只能依据知识点出题）';
    const baseUser =
      `${JSON.stringify({
        course: course.title,
        reviewKind: guessKind(course),
        round: roundNo,
        task: kind,
        count: want,
        allowedTypes: isInference ? ['single', 'multi'] : ['fill', 'short', 'code'],
        forbiddenTypes: isInference ? ['fill', 'short', 'code'] : ['single', 'multi'],
        knowledgePoints: kps
      })}\n\n【原始材料】\n${material}\n\n【历史易错】\n${
        weak.length ? weak.map((item) => `- ${item.text}`).join('\n') : '（无）'
      }\n\n只输出 JSON，数量 ${want}。`;
    const sourceText = `${context?.context || ''}\n${kps
      .map((kp) => `${kp.title} ${kp.summary} ${(kp.points || []).join(' ')}`)
      .join('\n')}`;
    const grounded = [];
    let returned = 0;
    let dropped = 0;
    const valid = [];
    const seen = new Set();
    const collect = (content) => {
      const parsed = parseJson(content, null);
      const list = Array.isArray(parsed?.questions) ? parsed.questions : [];
      returned += list.length;
      for (const item of list) {
        const type = String(item?.type || '');
        if (isInference && !['single', 'multi'].includes(type)) {
          dropped += 1;
          continue;
        }
        if (!isInference && !['fill', 'short', 'code'].includes(type)) {
          dropped += 1;
          continue;
        }
        const stem = clean(item?.stem, 300);
        const kpId = Number(item?.kpId);
        if (!stem || !allowed.has(kpId)) {
          dropped += 1;
          continue;
        }
        const key = normalizeText(stem);
        if (seen.has(key)) continue;
        const options =
          type === 'single' || type === 'multi' ? (item.options || []).map((o) => clean(o, 120)).filter(Boolean) : [];
        const answer = item.answer || {};
        if (type === 'single' || type === 'multi') {
          if (options.length < 3 || options.length > 5) {
            dropped += 1;
            continue;
          }
          if (type === 'multi') {
            if (!Array.isArray(answer.value) || answer.value.length < 2) {
              dropped += 1;
              continue;
            }
            if (answer.value.some((v) => !Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) >= options.length)) {
              dropped += 1;
              continue;
            }
            answer.value = [...new Set(answer.value.map(Number))].sort((a, b) => a - b);
          } else if (!Number.isInteger(Number(answer.value)) || Number(answer.value) < 0 || Number(answer.value) >= options.length) {
            dropped += 1;
            continue;
          } else {
            answer.value = Number(answer.value);
          }
        } else {
          const keywords = Array.isArray(answer.keywords) ? answer.keywords.map((w) => clean(w, 40)).filter(Boolean) : [];
          const value = clean(answer.value, 300);
          if (!value) {
            dropped += 1;
            continue;
          }
          answer.keywords = keywords.length ? [...new Set(keywords)] : [value];
          answer.value = value;
        }
        seen.add(key);
        const explanation = clean(item.explanation, 300);
        const ratio = groundedRatio(`${stem} ${options.join(' ')} ${explanation} ${answer.value}`, sourceText);
        grounded.push(ratio);
        valid.push({
          kpId,
          type,
          stem,
          options,
          answer,
          explanation,
          difficulty: clean(item.difficulty, 20)
        });
      }
    };
    let used = null;
    let retried = false;
    try {
      used = await llm.jsonChat({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: baseUser }
        ],
        maxTokens: isInference ? 1800 : 1600,
        temperature: 0.35
      });
      recordUsage(course.id, 'pack_gen', used);
      collect(used.content);
      if (valid.length < want && (dropped > 0 || returned === 0)) {
        retried = true;
        const retry = await llm.jsonChat({
          messages: [
            { role: 'system', content: system },
            {
              role: 'user',
              content:
                `${baseUser}\n\n注意：上一次有 ${dropped} 道题因类型或字段不合规被丢弃。` +
                (isInference
                  ? '这次只输出 single/multi，不要 fill/short/code。'
                  : '这次只输出 fill/short/code，绝对不要 single/multi，也不要输出 options。') +
                `严格输出 ${want} 道。`
            }
          ],
          maxTokens: isInference ? 1800 : 1600,
          temperature: 0.3
        });
        recordUsage(course.id, 'pack_gen', retry);
        collect(retry.content);
      }
      log('review', 'AI 出题完成', {
        courseId: course.id,
        round: roundNo,
        kind,
        promptTokens: used.usage?.promptTokens,
        ms: used.ms,
        retried,
        returned,
        kept: valid.length,
        dropped,
        groundedAvg: grounded.length
          ? Math.round((grounded.reduce((sum, n) => sum + n, 0) / grounded.length) * 1000) / 1000
          : null,
        materialChars: context?.chars || 0,
        quotes: context?.quoteCount || 0
      });
      return valid.length >= 2 ? valid.slice(0, want) : null;
    } catch (err) {
      log('review', 'AI 出题失败，使用本地模板', { courseId: course.id, message: clean(err.message, 120) });
      return null;
    }
  }

  function insertQuestionList(task, course, list, model, ts) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO review_question
         (task_id, course_id, kp_id, seq, type, stem, options_json, answer_json, explanation, difficulty,
          source_model, subtype, payload_json, rubric_json, variant_seed, code_lang, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    list.forEach((item, index) => {
      stmt.run(
        task.id,
        course.id,
        item.kpId || null,
        index + 1,
        item.type,
        item.stem,
        JSON.stringify(item.options || []),
        JSON.stringify(item.answer || {}),
        item.explanation || null,
        item.difficulty || null,
        model,
        item.subtype || null,
        item.payload ? JSON.stringify(item.payload) : null,
        item.rubric ? JSON.stringify(item.rubric) : null,
        item.variantSeed == null ? null : Number(item.variantSeed),
        item.codeLang || null,
        ts
      );
    });
  }

  async function ensureQuestions(task) {
    const existing = db.prepare('SELECT * FROM review_question WHERE task_id = ? ORDER BY seq').all(task.id);
    if (existing.length) return existing;
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const plan = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(round.plan_id);
    const course = courseRow(task.course_id);
    if (!course) return [];
    const form = ensureCourseForm(course);
    // ensureCourseForm 可能刚写入缓存；让后面的 fallback / AI 分支看到最新形态
    if (form?.primary) course.form_type = form.primary;
    const roundNo = Number(round.round_no);
    // 概念型 / 计算推导型 / 实践操作型 / 代码实现型的专项练习由本地确定性生成，
    // 不再回落到「请写出关键代码步骤」这类无法验证的作文题。
    if (
      task.kind === 'exercise' &&
      [FORM_TYPES.CONCEPT, FORM_TYPES.DERIVATION, FORM_TYPES.PRACTICE, FORM_TYPES.CODE].includes(form?.primary)
    ) {
      let built = buildPracticeQuestions(course, roundNo, form?.primary);
      // 代码补全默认 Java：本地素材不是 Java 时按 Java 让模型重出，失败则保留本地素材并标注回退。
      built = await upgradeDefaultCodeQuestion(course, built);
      if (built.questions.length) {
        insertQuestionList(task, course, built.questions, 'local-practice', nowSec());
        return db.prepare('SELECT * FROM review_question WHERE task_id = ? ORDER BY seq').all(task.id);
      }
      // 概念型没有案例素材、计算/实践型没有公式/易错素材时都不硬造，退回通用出题；
      // taskGet 仍会返回 practice 空态说明哪一族素材缺失。
    }
    const sig = signatureOf(course.id, roundNo, task.kind);
    let payload = cachedPayload(plan.id, roundNo, task.kind, sig);
    let model = payload?.model || null;
    if (!payload?.payload) {
      const ai = await aiQuestions(course, roundNo, task.kind);
      payload = {
        payload: ai || fallbackQuestions(course, roundNo, task.kind),
        model: ai ? llmModel() : 'local'
      };
      model = payload.model;
      saveCache(plan.id, course.id, roundNo, task.kind, sig, payload.payload, model);
    }
    const list = Array.isArray(payload.payload) ? payload.payload : [];
    insertQuestionList(task, course, list, model, nowSec());
    return db.prepare('SELECT * FROM review_question WHERE task_id = ? ORDER BY seq').all(task.id);
  }

  function seededOrder(list, seed) {
    const arr = [...list];
    let state = seed >>> 0;
    for (let i = arr.length - 1; i > 0; i -= 1) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const j = state % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /** 线索池：优先使用知识点要点，不足时退回标题/摘要；文本去重。 */
  function cluePool(course) {
    const pool = [];
    const seen = new Set();
    for (const kp of activeKps(course.id)) {
      const points = kp.points.length ? kp.points : [kp.summary || kp.title];
      for (const point of points) {
        const text = clean(point, 120);
        const key = normalizeText(text);
        if (!text || seen.has(key)) continue;
        seen.add(key);
        pool.push({ kp, point: text });
      }
    }
    return pool;
  }

  /** 每轮只看本轮的知识点切片，避免 AI 在相邻轮重复造同一条线索。 */
  function kpsForRound(course, roundIndex, totalRounds) {
    const all = kpBrief(course.id);
    if (!all.length) return [];
    const per = Math.max(2, Math.ceil(all.length / Math.max(1, totalRounds)));
    const start = Math.min(all.length - 1, (Number(roundIndex) || 0) * per);
    return all.slice(start, start + per);
  }

  /** 本地线索：成立线索来自本节要点；干扰线索借用同课程其他知识点，看似相关但归错门。 */
  function fallbackClues(course, reviewRoundNo, roundIndex, totalRounds, plan, usedTexts) {
    const pool = cluePool(course);
    if (!pool.length) return [];
    // 只取未在前几轮用过的要点；剩余不够时宁可本轮少几条，也不重复同一句话。
    const fresh = pool.filter((item) => {
      const candidate = clean(`「${item.kp.title}」的核心在于${item.point}。`, 220);
      return !usedTexts.has(normalizeText(candidate)) && !usedTexts.has(normalizeText(item.point));
    });
    if (!fresh.length) return [];
    const candidates = seededOrder(
      fresh,
      Number(course.id) * 97 + Number(reviewRoundNo) * 31 + Number(roundIndex) * 131
    );
    const validItems = candidates.slice(0, plan.valid).map((item, index) => ({
      kpId: item.kp.id,
      text: clean(`「${item.kp.title}」的核心在于${item.point}。`, 220),
      valid: true,
      reason: `本节要点：${item.point}`,
      chain: index + 1
    }));
    if (!validItems.length) return [];
    const validTexts = new Set(validItems.map((item) => normalizeText(item.text)));
    const owners = candidates.slice(0, plan.valid);
    const distractors = [];
    for (let i = 0; i < plan.distractors; i += 1) {
      const owner = owners[i % owners.length];
      if (!owner) break;
      const others = candidates.filter((item) => Number(item.kp.id) !== Number(owner.kp.id));
      const source = others[i % Math.max(1, others.length)];
      if (!source) continue;
      const text = clean(`「${owner.kp.title}」主要依靠${source.point}来完成。`, 220);
      if (validTexts.has(normalizeText(text)) || usedTexts.has(normalizeText(text))) continue;
      distractors.push({
        kpId: source.kp.id,
        text,
        valid: false,
        chain: null,
        reason: `这属于「${source.kp.title}」的要点，不能直接支撑「${owner.kp.title}」。`
      });
    }
    return seededOrder(
      [...validItems, ...distractors],
      Number(course.id) * 97 + Number(reviewRoundNo) * 31 + (Number(roundIndex) + 1) * 131
    );
  }

  async function aiClues(course, reviewRoundNo, roundIndex, totalRounds, plan, usedTexts = new Set()) {
    if (!llm?.keyInfo?.().ready) return null;
    const kps = kpsForRound(course, roundIndex, totalRounds);
    if (!kps.length) return null;
    const allowed = new Set(kps.map((kp) => Number(kp.id)));
    const courseKpIds = new Set(activeKps(course.id).map((kp) => kp.id));
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: MAX_CLUE_KPS,
      budgetChars: 1500,
      quotesPerKp: 1,
      includeAdjacent: true
    });
    const system =
      '你是课程复习的线索推理出题器。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
      '材料是唯一依据；原文是 ASR 转写，可能有同音错字，以知识点摘要/要点为准。\n' +
      '规则：\n' +
      '1. valid=true 的线索必须能被本轮材料直接支持；一条线索只对应一个要点，不同线索不得重复同一句话。\n' +
      '2. valid=false 的干扰线索必须来自同一门课的合理错误：借用相邻知识点、替换条件、倒置因果、漏掉限定；禁止无中生有或明显荒谬。\n' +
      '3. 每条线索 18–60 字；reason 必须写出依据的 kpId 或原文关键词，不超过 40 字。\n' +
      '4. 不要使用【已出现过】的线索或它的改写。\n' +
      'JSON 形状：{"clues":[{"text":"...","valid":true,"reason":"...","kpId":1,"chain":1}]}';
    const usedList = [...usedTexts].slice(0, 12);
    try {
      const result = await llm.jsonChat({
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content:
              JSON.stringify({
                course: course.title,
                round: Number(reviewRoundNo),
                roundIndex: Number(roundIndex) + 1,
                totalRounds,
                validCount: plan.valid,
                distractorCount: plan.distractors,
                knowledgePoints: kps
              }) +
              `\n\n【本轮原始材料】\n${context?.context || '（暂无原文，只能依据知识点）'}` +
              `\n\n【已出现过】\n${usedList.length ? usedList.map((t) => `- ${t}`).join('\n') : '（无）'}` +
              `\n\n成立线索 ${plan.valid} 条，chain 从 1 连续编号；干扰线索 ${plan.distractors} 条，chain 为 null。只输出 JSON。`
          }
        ],
        maxTokens: 1800,
        temperature: 0.35
      });
      recordUsage(course.id, 'pack_gen', result);
      const parsed = parseJson(result.content, null);
      const list = Array.isArray(parsed?.clues) ? parsed.clues : [];
      const valid = [];
      const invalid = [];
      const seen = new Set();
      const grounded = [];
      let dropped = 0;
      for (const item of list) {
        const text = clean(item?.text, 220);
        const kpId = Number(item?.kpId);
        if (!text || !courseKpIds.has(kpId)) {
          dropped += 1;
          continue;
        }
        const key = normalizeText(text);
        if (seen.has(key) || usedTexts.has(key)) {
          dropped += 1;
          continue;
        }
        seen.add(key);
        if (item?.valid === true) {
          if (!allowed.has(kpId)) {
            dropped += 1;
            continue;
          }
          const kp = kps.find((k) => Number(k.id) === kpId);
          grounded.push(groundedRatio(text, `${kp?.title || ''} ${kp?.summary || ''} ${(kp?.points || []).join(' ')} ${context?.context || ''}`));
          valid.push({
            kpId,
            text,
            valid: true,
            reason: clean(item.reason, 220) || null,
            chain: valid.length + 1
          });
        } else {
          invalid.push({
            kpId,
            text,
            valid: false,
            reason: clean(item.reason, 220) || null,
            chain: null
          });
        }
      }
      log('review', 'AI 线索完成', {
        courseId: course.id,
        round: reviewRoundNo,
        roundIndex,
        promptTokens: result.usage?.promptTokens,
        ms: result.ms,
        returned: list.length,
        valid: valid.length,
        invalid: invalid.length,
        dropped,
        groundedAvg: grounded.length
          ? Math.round((grounded.reduce((sum, n) => sum + n, 0) / grounded.length) * 1000) / 1000
          : null,
        materialChars: context?.chars || 0,
        quotes: context?.quoteCount || 0
      });
      if (valid.length < plan.valid || invalid.length < plan.distractors) return null;
      const picked = [...valid.slice(0, plan.valid), ...invalid.slice(0, plan.distractors)];
      return seededOrder(
        picked,
        Number(course.id) * 97 + Number(reviewRoundNo) * 31 + (Number(roundIndex) + 1) * 131
      );
    } catch (err) {
      log('review', 'AI 线索生成失败，使用本地线索', { courseId: course.id, message: clean(err.message, 120) });
      return null;
    }
  }

  function clueState(taskId) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    const totalRounds = clueRoundTotal(task ? activeKpCount(task.course_id) : 0);
    const rows = db
      .prepare('SELECT * FROM review_clue WHERE task_id = ? ORDER BY round_index ASC, seq ASC')
      .all(Number(taskId));
    const solved = new Set(
      db
        .prepare('SELECT DISTINCT clue_id FROM review_clue_attempt WHERE task_id = ? AND is_correct = 1')
        .all(Number(taskId))
        .map((row) => Number(row.clue_id))
    );
    const byRound = new Map();
    for (const row of rows) {
      const index = Number(row.round_index || 0);
      if (!byRound.has(index)) byRound.set(index, []);
      byRound.get(index).push(row);
    }
    const roundRows = (index) => byRound.get(index) || [];
    const validRows = (index) => roundRows(index).filter((row) => Number(row.is_valid) === 1);
    const solvedCount = (list) => list.filter((row) => solved.has(Number(row.id))).length;

    // 当前轮 = 第一条还没有把成立线索全部点对的轮次；旧数据没有 round_index，自然落在第一轮。
    let roundIndex = 0;
    while (roundIndex < totalRounds) {
      const valid = validRows(roundIndex);
      if (!valid.length) break;
      if (solvedCount(valid) < valid.length) break;
      roundIndex += 1;
    }
    const rounds = Array.from({ length: totalRounds }, (_, index) => {
      const valid = validRows(index);
      return {
        roundIndex: index,
        validTotal: valid.length || cluePlan(index, totalRounds).valid,
        validDone: solvedCount(valid)
      };
    });
    const currentRows = roundIndex < totalRounds ? roundRows(roundIndex) : [];
    const currentValid = currentRows.filter((row) => Number(row.is_valid) === 1);
    const chainRows = rows
      .filter((row) => Number(row.is_valid) === 1 && solved.has(Number(row.id)))
      .sort(
        (a, b) =>
          Number(a.round_index || 0) - Number(b.round_index || 0) ||
          Number(a.chain_index || 9999) - Number(b.chain_index || 9999) ||
          Number(a.seq) - Number(b.seq)
      );
    return {
      clues: currentRows.map((row) => ({
        id: Number(row.id),
        seq: Number(row.seq),
        roundIndex: Number(row.round_index || 0),
        text: row.text,
        kpId: row.kp_id == null ? null : Number(row.kp_id),
        solved: solved.has(Number(row.id))
      })),
      clueTotal: rounds.reduce((sum, item) => sum + item.validTotal, 0),
      clueSolved: chainRows.length,
      roundIndex,
      roundTotal: totalRounds,
      roundValid: roundIndex < totalRounds ? currentValid.length || cluePlan(roundIndex, totalRounds).valid : 0,
      roundSolved: solvedCount(currentValid),
      rounds,
      chain: chainRows.map((row) => ({
        id: Number(row.id),
        text: row.text,
        roundIndex: Number(row.round_index || 0),
        chainIndex: row.chain_index == null ? null : Number(row.chain_index),
        seq: Number(row.seq)
      }))
    };
  }

  /** 只生成当前轮；下一轮在 taskGet 推进时再生成，避免一次生成过多气泡。 */
  async function ensureClueRound(task, roundIndex) {
    const index = Math.max(0, Number(roundIndex) || 0);
    const existing = db
      .prepare('SELECT id FROM review_clue WHERE task_id = ? AND round_index = ? LIMIT 1')
      .get(task.id, index);
    if (existing) return;
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    if (!round) return;
    const planRow = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(round.plan_id);
    if (!planRow) return;
    const course = courseRow(task.course_id);
    if (!course) return;
    const totalRounds = clueRoundTotal(activeKpCount(course.id));
    const plan = cluePlan(index, totalRounds);
    const usedValid = Number(
      db.prepare('SELECT COUNT(*) AS n FROM review_clue WHERE task_id = ? AND is_valid = 1').get(task.id).n || 0
    );
    const usedTexts = new Set(
      db
        .prepare('SELECT text FROM review_clue WHERE task_id = ?')
        .all(task.id)
        .map((row) => normalizeText(row.text))
    );
    const sig = signatureOf(course.id, round.round_no, `clue-r${index}`);
    const cached = cachedPayload(planRow.id, round.round_no, `clue-r${index}`, sig);
    let list = Array.isArray(cached?.payload) ? cached.payload : null;
    let model = cached?.model || null;
    if (!list?.length) {
      const ai = await aiClues(course, Number(round.round_no), index, totalRounds, plan, usedTexts);
      const aiValid = ai ? ai.filter((item) => item.valid).length : 0;
      const aiOk = Boolean(ai && aiValid >= plan.valid && ai.every((item) => !usedTexts.has(normalizeText(item.text))));
      list = aiOk ? ai : fallbackClues(course, Number(round.round_no), index, totalRounds, plan, usedTexts);
      model = aiOk ? llmModel() : 'local';
      if (list?.length) saveCache(planRow.id, course.id, round.round_no, `clue-r${index}`, sig, list, model);
    }
    if (!list?.length) return;
    const validKpIds = new Set(activeKps(course.id).map((kp) => kp.id));
    const chainMap = new Map();
    list
      .filter((item) => item.valid)
      .sort((a, b) => Number(a.chain || 0) - Number(b.chain || 0))
      .forEach((item, order) => chainMap.set(item, usedValid + order + 1));
    const ts = nowSec();
    list.forEach((item, seqIndex) => {
      db.prepare(
        `INSERT OR IGNORE INTO review_clue
           (task_id, course_id, kp_id, seq, chain_index, text, is_valid, reason, source_model, created_at, round_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        task.id,
        course.id,
        validKpIds.has(Number(item.kpId)) ? Number(item.kpId) : null,
        index * 100 + seqIndex + 1,
        item.valid ? chainMap.get(item) || null : null,
        clean(item.text, 220),
        item.valid ? 1 : 0,
        clean(item.reason, 220) || null,
        model,
        ts,
        index
      );
    });
  }

  /* ---------- 线索推理合成（M1）：推理台底座 ---------- */

  function inferProgressRow(taskId, { create = true } = {}) {
    const id = Number(taskId);
    let row = db.prepare('SELECT * FROM review_infer_progress WHERE task_id = ?').get(id);
    if (!row && create) {
      const ts = nowSec();
      db.prepare(
        `INSERT OR IGNORE INTO review_infer_progress
           (task_id, stamina, stamina_max, hints_used, wrong_count, last_hint_at, score, updated_at)
         VALUES (?, ?, ?, 0, 0, NULL, NULL, ?)`
      ).run(id, INFER_STAMINA_MAX, INFER_STAMINA_MAX, ts);
      row = db.prepare('SELECT * FROM review_infer_progress WHERE task_id = ?').get(id);
    }
    return row || null;
  }

  function inferRecipesOf(taskId, roundIndex) {
    return db
      .prepare('SELECT * FROM review_infer_recipe WHERE task_id = ? AND round_index = ? ORDER BY id ASC')
      .all(Number(taskId), Number(roundIndex));
  }

  function inferNodesOf(taskId, roundIndex) {
    return db
      .prepare(
        `SELECT n.*, kp.title AS kp_title, kp.summary AS kp_summary, kp.points_json AS kp_points,
                kp.code_text AS kp_code, kp.start_ms AS kp_start_ms
           FROM review_infer_node n
           LEFT JOIN knowledge_point kp ON kp.id = n.kp_id
          WHERE n.task_id = ? AND n.round_index = ?
          ORDER BY COALESCE(n.slot, 9999) ASC, n.id ASC`
      )
      .all(Number(taskId), Number(roundIndex));
  }

  /**
   * 卡面属性：线索所属知识点的五型分型（与课程级判定同一套规则，只换输入粒度）。
   * 纯本地正则、无模型调用；同一 kp 在一轮里只算一次。
   */
  function inferFormOf(course, row, cache) {
    const fallback = guessKind(course);
    if (!row || row.kp_id == null) return { form: fallback, formAlt: null, title: '' };
    const key = Number(row.kp_id);
    if (cache.has(key)) return cache.get(key);
    const points = parseJson(row.kp_points, []);
    const form = classifyCourseForm({
      title: row.kp_title || '',
      transcriptText: `${row.kp_summary || ''} ${Array.isArray(points) ? points.join(' ') : ''}`,
      kps: [{ points: Array.isArray(points) ? points : [], codeText: row.kp_code || '' }],
      hashSeed: `kp:${key}`
    });
    const payload = {
      form: isFormType(form.primary) ? form.primary : fallback,
      formAlt: isFormType(form.secondary) ? form.secondary : null,
      title: clean(row.kp_title, 24)
    };
    cache.set(key, payload);
    return payload;
  }

  /** 合成深度：给定卡 0；每合一次 +1；require 前置链也算一层。 */
  function inferDepths(nodes, recipes, produced) {
    const depth = new Map(nodes.map((node) => [String(node.node_key), 0]));
    for (const recipe of recipes) {
      const key = String(recipe.recipe_key);
      if (!produced.has(key)) continue;
      const a = depth.get(String(recipe.in_a)) ?? 0;
      const b = depth.get(String(recipe.in_b)) ?? 0;
      const req = recipe.require_key ? depth.get(String(recipe.require_key)) ?? 0 : 0;
      depth.set(key, Math.max(a, b, req) + 1);
    }
    return depth;
  }

  /** 稀有度参数：默认值 + setting 覆盖（review.rarity.tuning，JSON）。 */
  function inferRarityTuning() {
    const raw = settingValue('review.rarity.tuning', '');
    if (!raw) return INFER_RARITY_TUNING;
    try {
      const parsed = JSON.parse(String(raw));
      const clamp = (value, min, max, fallback) => {
        const num = Number(value);
        return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
      };
      return {
        silverPerHand: clamp(parsed.silverPerHand, 0, 6, INFER_RARITY_TUNING.silverPerHand),
        goldRate: clamp(parsed.goldRate, 0, 1, INFER_RARITY_TUNING.goldRate),
        goldPerRoundMax: clamp(parsed.goldPerRoundMax, 0, 6, INFER_RARITY_TUNING.goldPerRoundMax),
        rainbowPerGame: clamp(parsed.rainbowPerGame, 0, 1, INFER_RARITY_TUNING.rainbowPerGame)
      };
    } catch {
      return INFER_RARITY_TUNING;
    }
  }

  /** 稳定哈希：[0,1) 的确定性取值，保证同一局同一轮稀有度不随刷新变化。 */
  function hashUnit(text) {
    let hash = 2166136261;
    const source = String(text);
    for (let i = 0; i < source.length; i += 1) {
      hash ^= source.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return ((hash >>> 0) % 100000) / 100000;
  }

  /** 展示文本截断：超长时保留 1 个省略号，避免卡面被撑破。 */
  function clipDisplay(text, max = INFER_TEXT_MAX) {
    const value = String(text || '').trim();
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }

  /**
   * 给定卡的展示稀有度：确定性分布，只读不改库。
   * 银固定名额 → 金按概率（单轮封顶）→ 炫彩默认不出（留给终局产出）。
   */
  function inferHandRarity(givenKeys, taskId, roundIndex, tuning) {
    const rarity = new Map();
    const keys = givenKeys.map(String);
    if (keys.length < 4) return rarity;
    const seed = `${taskId}:${roundIndex}`;
    const shuffled = seededOrder(keys, Number(taskId) * 31 + Number(roundIndex) + 17);
    const silverCount = Math.min(tuning.silverPerHand, keys.length - 2);
    for (let i = 0; i < silverCount; i += 1) rarity.set(shuffled[i], 'silver');
    let gold = 0;
    for (const key of shuffled) {
      if (gold >= tuning.goldPerRoundMax) break;
      if (rarity.has(key)) continue;
      if (hashUnit(`${seed}:gold:${key}`) < tuning.goldRate) {
        rarity.set(key, 'gold');
        gold += 1;
      }
    }
    if (tuning.rainbowPerGame > 0 && hashUnit(`${seed}:rainbow`) < 0.2) {
      const spare = shuffled.find((key) => !rarity.has(key));
      if (spare) rarity.set(spare, 'rainbow');
    }
    return rarity;
  }

  /** 终局配方：必做配方里不再被其它必做配方 require 的那一条（按 id 取最后一条）。 */
  function inferFinalKey(recipes) {
    const required = recipes.filter((row) => !Number(row.optional));
    if (!required.length) return null;
    const asRequire = new Set(required.map((row) => String(row.require_key || '')).filter(Boolean));
    const sinks = required.filter((row) => !asRequire.has(String(row.recipe_key)));
    return String((sinks[sinks.length - 1] || required[required.length - 1]).recipe_key);
  }

  function inferEdgesOf(taskId, roundIndex) {
    return db
      .prepare('SELECT * FROM review_infer_edge WHERE task_id = ? AND round_index = ? ORDER BY id ASC')
      .all(Number(taskId), Number(roundIndex));
  }

  function inferProducedKeys(taskId, roundIndex) {
    return new Set(
      db
        .prepare("SELECT node_key FROM review_infer_node WHERE task_id = ? AND round_index = ? AND origin = 'derived'")
        .all(Number(taskId), Number(roundIndex))
        .map((row) => String(row.node_key))
    );
  }

  /** 本轮「必做配方」是否都已产出；没有配方视为未完成（等待生成）。 */
  function inferRoundReady(taskId, roundIndex) {
    const recipes = inferRecipesOf(taskId, roundIndex);
    if (!recipes.length) return false;
    const required = recipes.filter((row) => !Number(row.optional));
    if (!required.length) return false;
    const produced = inferProducedKeys(taskId, roundIndex);
    return required.every((row) => produced.has(String(row.recipe_key)));
  }

  function inferScoreOf(taskId) {
    const recipes = db.prepare('SELECT recipe_key, optional FROM review_infer_recipe WHERE task_id = ?').all(Number(taskId));
    if (!recipes.length) return null;
    const produced = new Set(
      db
        .prepare("SELECT node_key FROM review_infer_node WHERE task_id = ? AND origin = 'derived'")
        .all(Number(taskId))
        .map((row) => String(row.node_key))
    );
    const done = recipes.filter((row) => produced.has(String(row.recipe_key))).length;
    const progress = inferProgressRow(taskId, { create: false });
    const wrong = Number(progress?.wrong_count || 0);
    const hints = Number(progress?.hints_used || 0);
    const raw = Math.round((100 * done) / recipes.length) - 6 * Math.max(0, wrong - 1) - 5 * hints;
    return Math.max(0, Math.min(100, raw));
  }

  function inferBoard(taskId) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    const totalRounds = clueRoundTotal(activeKpCount(task.course_id));
    let roundIndex = 0;
    while (roundIndex < totalRounds) {
      const recipes = inferRecipesOf(task.id, roundIndex);
      if (!recipes.length) break;
      if (!inferRoundReady(task.id, roundIndex)) break;
      roundIndex += 1;
    }
    const current = roundIndex < totalRounds ? roundIndex : totalRounds - 1;
    const nodes = inferNodesOf(task.id, current);
    const edges = inferEdgesOf(task.id, current);
    const recipes = inferRecipesOf(task.id, current);
    const produced = inferProducedKeys(task.id, current);
    const progress = inferProgressRow(task.id);
    const required = recipes.filter((row) => !Number(row.optional));
    const course = courseRow(task.course_id);
    const formCache = new Map();
    const depths = inferDepths(nodes, recipes, produced);
    const finalKey = inferFinalKey(recipes);
    const givenKeys = nodes.filter((row) => row.origin !== 'derived').map((row) => String(row.node_key));
    const handRarity = inferHandRarity(givenKeys, task.id, current, inferRarityTuning());
    /** 已经参与过判定（打出去过）的给定卡：重进时仍在手牌里，避免补牌丢失。 */
    const attemptedKeys = [
      ...new Set(
        db
          .prepare('SELECT in_a, in_b FROM review_infer_attempt WHERE task_id = ? AND round_index = ?')
          .all(task.id, current)
          .flatMap((row) => [String(row.in_a), String(row.in_b)])
      )
    ].filter((key) => givenKeys.includes(key));
    const chainRows = db
      .prepare(
        `SELECT node_key, text, round_index FROM review_infer_node
         WHERE task_id = ? AND origin = 'derived'
         ORDER BY round_index ASC, COALESCE(slot, 9999) ASC, id ASC`
      )
      .all(task.id);
    return {
      ok: true,
      roundIndex,
      roundTotal: totalRounds,
      nodes: nodes.map((row) => {
        const meta = inferFormOf(course, row, formCache);
        const key = String(row.node_key);
        return {
          key,
          kind: row.kind,
          text: clipDisplay(row.text),
          slot: row.slot == null ? 0 : Number(row.slot),
          state: row.state,
          title: clipDisplay(meta.title || (row.kp_id == null ? '' : clean(row.kp_title, 24)), 24),
          form: meta.form,
          formAlt: meta.formAlt,
          at: row.kp_start_ms == null ? null : Math.round(Number(row.kp_start_ms) / 1000),
          depth: depths.get(key) ?? 0,
          final: finalKey != null && key === finalKey && produced.has(key),
          /** 展示用稀有度：给定卡按分布下发，合成卡为 null（前端按 depth 推导）。 */
          rarity: handRarity.get(key) || null
        };
      }),
      attemptedKeys,
      edges: edges.map((row) => ({ from: row.from_key, to: row.to_key, relation: row.relation })),
      stamina: Number(progress?.stamina ?? INFER_STAMINA_MAX),
      staminaMax: Number(progress?.stamina_max ?? INFER_STAMINA_MAX),
      hintsUsed: Number(progress?.hints_used || 0),
      wrongCount: Number(progress?.wrong_count || 0),
      lastHintAt: progress?.last_hint_at == null ? null : Number(progress.last_hint_at),
      score: progress?.score == null ? null : Number(progress.score),
      discovered: recipes.filter((row) => produced.has(String(row.recipe_key))).length,
      total: recipes.length,
      requiredTotal: required.length,
      requiredDone: required.filter((row) => produced.has(String(row.recipe_key))).length,
      roundDone: roundIndex >= totalRounds,
      chain: chainRows.map((row) => ({ key: String(row.node_key), text: row.text, roundIndex: Number(row.round_index) }))
    };
  }

  function inferKpTitle(kpId) {
    if (kpId == null) return '';
    return clean(db.prepare('SELECT title FROM knowledge_point WHERE id = ?').get(Number(kpId))?.title, 40);
  }

  /* ----- 生成：AI 主路径 + 本地兜底 ----- */

  function normalizeInferPlan(raw) {
    const nodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
    const recipes = Array.isArray(raw?.recipes) ? raw.recipes : [];
    return {
      nodes: nodes
        .map((item, index) => ({
          key: clean(item?.key, 12) || `c${index + 1}`,
          kind: ['fact', 'condition', 'claim', 'distractor'].includes(item?.kind) ? item.kind : 'fact',
          text: clean(item?.text, 120),
          kpId: Number(item?.kpId) || null
        }))
        .filter((item) => item.text),
      recipes: recipes
        .map((item, index) => ({
          key: clean(item?.key, 12) || `r${index + 1}`,
          in: Array.isArray(item?.in) && item.in.length >= 2 ? [clean(item.in[0], 12), clean(item.in[1], 12)] : [],
          outKind: item?.outKind === 'claim' ? 'claim' : 'derived',
          outText: clean(item?.outText, 120),
          require: clean(item?.require, 12) || null,
          reason: clean(item?.reason, 80),
          evidence: clean(item?.evidence, 80),
          optional: Boolean(item?.optional)
        }))
        .filter((item) => item.in.length === 2 && item.outText),
      conclusionKey: clean(raw?.conclusionKey, 12) || null
    };
  }

  /**
   * 三道校验：schema（结构/无环）、归属（kpId 属于本轮、非自证）、守恒（主干可达结论 + 有支线）。
   * 任何一条不过就整体退回本地兜底，绝不下发半成品。
   */
  function validateInferPlan(plan, kps, contextText) {
    if (!plan || !plan.nodes.length || !plan.recipes.length) return 'empty';
    if (plan.nodes.length < 5 || plan.nodes.length > 11) return 'node-count';
    if (plan.recipes.length < 2 || plan.recipes.length > 6) return 'recipe-count';
    const allowed = new Set(kps.map((kp) => Number(kp.id)));
    const keys = plan.nodes.map((item) => item.key);
    if (new Set(keys).size !== keys.length) return 'dup-key';
    const keySet = new Set(keys);
    for (const node of plan.nodes) {
      if (node.text.length < 6) return 'node-text';
      if (node.kind === 'distractor') {
        if (node.kpId && allowed.has(node.kpId)) return 'distractor-inside';
        continue;
      }
      if (!node.kpId || !allowed.has(node.kpId)) return 'node-kp';
    }
    const order = new Map(plan.recipes.map((item, index) => [item.key, index]));
    if (order.size !== plan.recipes.length) return 'dup-recipe';
    for (const recipe of plan.recipes) {
      if (!keySet.has(recipe.in[0]) || !keySet.has(recipe.in[1])) return 'recipe-input';
      if (recipe.in[0] === recipe.in[1]) return 'recipe-self';
      if (recipe.reason.length < 6) return 'recipe-reason';
      if (recipe.require) {
        const at = order.get(recipe.require);
        if (at == null || at >= order.get(recipe.key)) return 'recipe-cycle';
      }
    }
    if (!plan.conclusionKey || !order.has(plan.conclusionKey)) return 'conclusion';
    // 合成链层数上限：沿 require 链最多 INFER_MAX_DEPTH 层，过深直接退回本地兜底。
    const chainDepth = new Map();
    const depthAt = (key) => {
      if (chainDepth.has(key)) return chainDepth.get(key);
      const item = plan.recipes.find((recipe) => recipe.key === key);
      const value = item?.require ? depthAt(item.require) + 1 : 1;
      chainDepth.set(key, value);
      return value;
    };
    for (const recipe of plan.recipes) {
      if (depthAt(recipe.key) > INFER_MAX_DEPTH) return 'too-deep';
    }
    // 主干必须可达结论（沿 require 链全部是 required）
    let cursor = plan.recipes.find((item) => item.key === plan.conclusionKey);
    const seen = new Set();
    while (cursor) {
      if (cursor.optional) return 'conclusion-optional';
      if (seen.has(cursor.key)) return 'recipe-cycle';
      seen.add(cursor.key);
      cursor = cursor.require ? plan.recipes.find((item) => item.key === cursor.require) : null;
    }
    const required = plan.recipes.filter((item) => !item.optional);
    if (!required.length) return 'no-required';
    if (!plan.recipes.some((item) => item.optional)) return 'no-optional';
    // 证据重合：产出文本必须能在材料里找到落点
    for (const recipe of plan.recipes) {
      const node = plan.nodes.find((item) => item.key === recipe.in[0]);
      const kp = kps.find((item) => Number(item.id) === Number(node?.kpId));
      const source = `${kp?.title || ''} ${kp?.summary || ''} ${(kp?.points || []).join(' ')} ${contextText}`;
      if (groundedRatio(recipe.outText, source) < 0.15) return 'ungrounded';
      if (recipe.outText.length > 80) return 'too-long';
    }
    return null;
  }

  /** 本地兜底：同一知识点的两条要点合成该节结论；跨知识点再串一条主干。零成本、零幻觉。 */
  function fallbackInfer(course, roundIndex, kps) {
    if (!kps.length) return null;
    const nodes = [];
    const recipes = [];
    const push = (key, kind, text, kpId) => nodes.push({ key, kind, text: clean(text, 110), kpId });
    const slice = kps.slice(0, 3);
    slice.forEach((kp, index) => {
      const points = (kp.points.length ? kp.points : [kp.summary || kp.title]).map((p) => clean(p, 90));
      push(`c${index}a`, 'fact', points[0] || kp.title, kp.id);
      push(`c${index}b`, 'condition', points[1] || clean(kp.summary, 90) || kp.title, kp.id);
      if (index === 0 && points[2]) push(`c${index}c`, 'condition', points[2], kp.id);
      recipes.push({
        key: `r${index}`,
        in: [`c${index}a`, `c${index}b`],
        outKind: 'derived',
        outText: clean(`「${kp.title}」的核心：${clean(kp.summary, 70) || points[0]}`, 110),
        require: null,
        reason: `这一节把「${points[0]}」和「${points[1] || kp.title}」放在一起才成立。`,
        evidence: clean(kp.summary, 70) || points[0],
        // 第 3 节起是支线：可跳过，只影响分数，不影响通过
        optional: index >= 2
      });
    });
    // 跨知识点主干：两节的原始依据可以连起来，但要先有第一节的中间结论（require 制造「缺前置」）
    if (slice.length >= 2) {
      const [a, b] = slice;
      recipes.push({
        key: 'rm',
        in: ['c0a', 'c1a'],
        outKind: 'claim',
        outText: clean(`本节把「${a.title}」与「${b.title}」连成同一条思路`, 110),
        require: 'r0',
        reason: `「${a.title}」的结论是「${b.title}」的前提。`,
        evidence: clean(`${a.summary} ${b.summary}`, 70),
        optional: false
      });
      // 第二条主干输入必须也已就绪：r1 不是 optional 才不会被卡住
      recipes[1].optional = false;
    } else if (nodes.some((item) => item.key === 'c0c')) {
      recipes.push({
        key: 's0',
        in: ['c0c', 'c0a'],
        outKind: 'claim',
        outText: clean(`「${slice[0].title}」的完整结论要把第三个条件也算进去`, 110),
        require: 'r0',
        reason: '先有中间结论，才能把第三个条件接上去。',
        evidence: clean(slice[0].summary, 70),
        optional: false
      });
    }
    const roundIds = new Set(slice.map((kp) => Number(kp.id)));
    const others = activeKps(course.id).filter((kp) => !roundIds.has(Number(kp.id)));
    others.slice(0, 2).forEach((kp, index) => {
      const point = clean(kp.points[0] || kp.summary || kp.title, 80);
      push(`d${index + 1}`, 'distractor', `「${kp.title}」的要点：${point}`, kp.id);
    });
    const conclusionKey = slice.length >= 2 ? 'rm' : nodes.some((item) => item.key === 'c0c') ? 's0' : 'r0';
    return { nodes, recipes, conclusionKey };
  }

  async function aiInfer(course, reviewRoundNo, roundIndex, totalRounds, kps) {
    if (!llm?.keyInfo?.().ready) return null;
    if (!kps.length) return null;
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: MAX_CLUE_KPS,
      budgetChars: 1500,
      quotesPerKp: 1,
      includeAdjacent: true
    });
    const system =
      '你是课程复习的线索推理出题器，负责把本节材料拆成一张「线索合成图」。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
      '材料是唯一依据；原文是 ASR 转写，可能有同音错字，以知识点摘要/要点为准。\n' +
      '规则：\n' +
      '1. 给定线索节点 3–7 个，kind 只能是 fact（材料直接陈述）、condition（前提或限定）、claim（待验证主张）；每条 16–60 字，kpId 必须来自本轮知识点。\n' +
      '2. 干扰线索 1–3 个，kind=distractor，必须来自本轮之外的同课程知识点，看起来相关但归错门。\n' +
      '3. 配方输入两条、输出一条：key 用 r1/r2…；两条输入必须是不同节点；require 只能指向更早的配方，禁止成环。\n' +
      '4. 至少一条 optional=false 的主干链，最终汇成 conclusionKey；至少保留 1 条 optional=true 的支线。\n' +
      '5. derived/claim 的 outText 必须能在材料里找到依据，不得引入材料外的新概念。\n' +
      'JSON 形状：{"nodes":[{"key":"c1","kind":"fact","text":"...","kpId":1}],"recipes":[{"key":"r1","in":["c1","c2"],"outKind":"derived","outText":"...","require":null,"reason":"...","evidence":"...","optional":false}],"conclusionKey":"r3"}';
    try {
      const result = await llm.jsonChat({
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content:
              JSON.stringify({
                course: course.title,
                round: Number(reviewRoundNo),
                roundIndex: Number(roundIndex) + 1,
                totalRounds,
                knowledgePoints: kps
              }) + `\n\n【本轮原始材料】\n${context?.context || '（暂无原文，只能依据知识点）'}\n\n只输出 JSON。`
          }
        ],
        maxTokens: 1500,
        temperature: 0.3
      });
      recordUsage(course.id, 'pack_gen', result);
      const plan = normalizeInferPlan(parseJson(result.content, null));
      const problem = validateInferPlan(plan, kps, context?.context || '');
      log('review', 'AI 合成图校验', {
        courseId: course.id,
        round: reviewRoundNo,
        roundIndex,
        problem: problem || 'ok',
        nodes: plan.nodes.length,
        recipes: plan.recipes.length,
        promptTokens: result.usage?.promptTokens,
        ms: result.ms
      });
      return problem ? null : plan;
    } catch (err) {
      log('review', 'AI 合成图失败，使用本地配方', { courseId: course.id, message: clean(err.message, 120) });
      return null;
    }
  }

  function insertInferPlan(task, roundIndex, plan, source) {
    const ts = nowSec();
    const keys = plan.nodes.map((item) => item.key);
    const dealt = seededOrder(keys, Number(task.id) * 7919 + Number(roundIndex) * 613);
    const slotOf = new Map(dealt.map((key, index) => [key, index]));
    const insertNode = db.prepare(
      `INSERT OR IGNORE INTO review_infer_node
         (task_id, round_index, node_key, kind, text, kp_id, origin, state, slot, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'given', 'raw', ?, ?, ?)`
    );
    for (const node of plan.nodes) {
      insertNode.run(
        task.id,
        Number(roundIndex),
        node.key,
        node.kind,
        node.text,
        node.kpId == null ? null : Number(node.kpId),
        slotOf.get(node.key) ?? 0,
        source,
        ts
      );
    }
    const insertRecipe = db.prepare(
      `INSERT OR IGNORE INTO review_infer_recipe
         (task_id, round_index, recipe_key, in_a, in_b, out_kind, out_text, require_key, reason, evidence, optional, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const recipe of plan.recipes) {
      insertRecipe.run(
        task.id,
        Number(roundIndex),
        recipe.key,
        recipe.in[0],
        recipe.in[1],
        recipe.outKind,
        recipe.outText,
        recipe.require || null,
        recipe.reason || '这一步由两条线索共同支撑。',
        recipe.evidence || null,
        recipe.optional ? 1 : 0,
        source
      );
    }
    inferProgressRow(task.id);
  }

  /** 只生成当前轮；进入下一页时再按需生成下一轮（与经典线索一致）。 */
  async function ensureInferRound(task, roundIndex) {
    const index = Math.max(0, Number(roundIndex) || 0);
    const existing = db
      .prepare('SELECT id FROM review_infer_node WHERE task_id = ? AND round_index = ? LIMIT 1')
      .get(task.id, index);
    if (existing) return;
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    if (!round) return;
    const planRow = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(round.plan_id);
    if (!planRow) return;
    const course = courseRow(task.course_id);
    if (!course) return;
    const totalRounds = clueRoundTotal(activeKpCount(course.id));
    const kps = kpsForRound(course, index, totalRounds);
    const kind = `infer-r${index}`;
    const sig = signatureOf(course.id, round.round_no, kind);
    const cached = cachedPayload(planRow.id, round.round_no, kind, sig);
    let plan = cached?.payload && Array.isArray(cached.payload.nodes) ? cached.payload : null;
    let model = cached?.model || null;
    if (!plan) {
      plan = await aiInfer(course, Number(round.round_no), index, totalRounds, kps);
      if (!plan) {
        plan = fallbackInfer(course, index, kps);
        model = 'local';
      } else {
        model = llmModel();
      }
      if (plan) saveCache(planRow.id, course.id, round.round_no, kind, sig, plan, model);
    }
    if (!plan?.nodes?.length || !plan?.recipes?.length) return;
    insertInferPlan(task, index, plan, model || 'local');
  }

  /* ----- 判定：六种结果 ----- */

  function inferMessageFor(kind, nodeA, nodeB, recipe) {
    if (kind === 'dup') return '这一对已经合成过了，直接用台面上的新线索继续。';
    if (kind === 'self') return '同一张依据不能证明它自己，换一条线索试试。';
    if (kind === 'blocked') {
      const need = recipe?.require_key ? inferNodeText(nodeA.task_id, nodeA.round_index, recipe.require_key) : '';
      return need ? `还缺一条中间结论：「${clean(need, 16)}」。` : '还缺一条中间结论，先把更基础的线索合成出来。';
    }
    if (kind === 'foreign') {
      const source = nodeA.kind === 'distractor' ? nodeA : nodeB;
      const title = inferKpTitle(source.kp_id);
      return title
        ? `「${clean(source.text, 14)}」属于「${title}」，不在本节推理范围内。`
        : `「${clean(source.text, 14)}」不是本节材料里的依据。`;
    }
    if (kind === 'invalid') {
      const sameKp = nodeA.kp_id != null && nodeA.kp_id === nodeB.kp_id;
      if (sameKp) {
        const title = inferKpTitle(nodeA.kp_id);
        return `「${title}」里的这两条依据之间没有推导关系，再找一条能接上的。`;
      }
      const titleA = inferKpTitle(nodeA.kp_id);
      const titleB = inferKpTitle(nodeB.kp_id);
      return titleA && titleB
        ? `「${titleA}」和「${titleB}」之间没有可成立的推理，先找同一节里的两条。`
        : '这两条线索之间没有可成立的推理，先找同一节里的两条。';
    }
    return '这一步还不成立。';
  }

  function inferNodeText(taskId, roundIndex, key) {
    return db
      .prepare('SELECT text FROM review_infer_node WHERE task_id = ? AND round_index = ? AND node_key = ?')
      .get(Number(taskId), Number(roundIndex), String(key))?.text || '';
  }

  function inferCombine({ taskId, a, b }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    if (task.kind !== 'inference') return { ok: false, message: '该任务不是线索推理' };
    if (inferModeForTask(task) !== INFER_MODES.SYNTHESIS) return { ok: false, message: '当前为经典线索模式' };
    const before = inferBoard(task.id);
    if (task.status === 'done' || before.roundDone) {
      return { ok: true, result: 'ok', alreadyDone: true, message: '本轮已完成', ...before };
    }
    const round = before.roundIndex;
    const keyA = String(a || '');
    const keyB = String(b || '');
    const nodeA = db
      .prepare('SELECT * FROM review_infer_node WHERE task_id = ? AND round_index = ? AND node_key = ?')
      .get(task.id, round, keyA);
    const nodeB = db
      .prepare('SELECT * FROM review_infer_node WHERE task_id = ? AND round_index = ? AND node_key = ?')
      .get(task.id, round, keyB);
    if (!nodeA || !nodeB) return { ...before, ok: false, message: '线索不存在或不属于本轮' };

    const progress = inferProgressRow(task.id);
    const recipes = inferRecipesOf(task.id, round);
    const produced = inferProducedKeys(task.id, round);
    const recipe =
      recipes.find((row) => (row.in_a === keyA && row.in_b === keyB) || (row.in_a === keyB && row.in_b === keyA)) ||
      null;

    const sameText =
      nodeA.kp_id != null && nodeA.kp_id === nodeB.kp_id && normalizeText(nodeA.text) === normalizeText(nodeB.text);
    let result = null;
    let message = '';
    let recipeKey = null;
    let nearMiss = false;

    if (keyA === keyB || sameText) {
      result = 'self';
    } else if (recipe) {
      recipeKey = String(recipe.recipe_key);
      if (produced.has(recipeKey)) {
        result = 'dup';
      } else if (recipe.require_key && !produced.has(String(recipe.require_key))) {
        result = 'blocked';
      } else {
        result = 'ok';
      }
    } else {
      result = nodeA.kind === 'distractor' || nodeB.kind === 'distractor' ? 'foreign' : 'invalid';
      nearMiss = recipes.some(
        (row) => !produced.has(String(row.recipe_key)) && (row.in_a === keyA || row.in_b === keyA || row.in_a === keyB || row.in_b === keyB)
      );
    }
    message = result === 'ok' ? '' : inferMessageFor(result, nodeA, nodeB, recipe);

    const ts = nowSec();
    let stamina = Number(progress?.stamina ?? INFER_STAMINA_MAX);
    const staminaMax = Number(progress?.stamina_max ?? INFER_STAMINA_MAX);
    let wrong = Number(progress?.wrong_count || 0);
    let hints = Number(progress?.hints_used || 0);
    let refilled = false;

    if (result === 'ok') {
      const nextSlot = Number(
        db
          .prepare('SELECT COUNT(*) AS n FROM review_infer_node WHERE task_id = ? AND round_index = ?')
          .get(task.id, round).n || 0
      );
      db.prepare(
        `INSERT OR IGNORE INTO review_infer_node
           (task_id, round_index, node_key, kind, text, kp_id, origin, state, slot, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'derived', 'derived', ?, 'recipe', ?)`
      ).run(
        task.id,
        round,
        recipeKey,
        recipe.out_kind,
        recipe.out_text,
        nodeA.kp_id ?? nodeB.kp_id ?? null,
        nextSlot,
        ts
      );
      const insertEdge = db.prepare(
        `INSERT OR IGNORE INTO review_infer_edge
           (task_id, round_index, from_key, to_key, relation, recipe_key, created_at)
         VALUES (?, ?, ?, ?, 'combine', ?, ?)`
      );
      insertEdge.run(task.id, round, keyA, recipeKey, recipeKey, ts);
      insertEdge.run(task.id, round, keyB, recipeKey, recipeKey, ts);
      db.prepare(
        `UPDATE review_infer_node SET state = 'used'
         WHERE task_id = ? AND round_index = ? AND node_key IN (?, ?) AND origin = 'given'`
      ).run(task.id, round, keyA, keyB);
      stamina = Math.min(staminaMax, stamina + 1);
    } else if (!INFER_FREE_RESULTS.has(result)) {
      stamina -= 1;
      wrong += 1;
      if (stamina <= 0) {
        stamina = INFER_STAMINA_REFILL;
        hints += 1;
        refilled = true;
      }
    }

    db.prepare(
      `INSERT INTO review_infer_attempt
         (task_id, round_index, in_a, in_b, result, recipe_key, stamina_after, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(task.id, round, keyA, keyB, result, recipeKey, stamina, ts);

    const liveScore = inferScoreOf(task.id);
    db.prepare(
      `UPDATE review_infer_progress
         SET stamina = ?, wrong_count = ?, hints_used = ?, score = ?, updated_at = ?
       WHERE task_id = ?`
    ).run(stamina, wrong, hints, liveScore, ts, task.id);

    let completion = null;
    let roundAdvanced = false;
    if (result === 'ok') {
      const ready = inferRoundReady(task.id, round);
      const next = inferBoard(task.id);
      roundAdvanced = ready && next.roundIndex > round;
      if (ready && next.roundIndex >= next.roundTotal) {
        completion = completeTask(task.id);
      }
    }
    const after = inferBoard(task.id);
    return {
      ok: true,
      result,
      message,
      nearMiss,
      recipeKey,
      staminaDelta: result === 'ok' ? 1 : INFER_FREE_RESULTS.has(result) ? 0 : -1,
      refilled,
      roundAdvanced,
      taskCompleted: Boolean(completion),
      completion,
      score: liveScore,
      ...after
    };
  }

  /* ----- 提示与回看原文 ----- */

  function inferHint({ taskId, level = 1 }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    if (inferModeForTask(task) !== INFER_MODES.SYNTHESIS) return { ok: false, message: '当前为经典线索模式' };
    const board = inferBoard(task.id);
    if (board.roundDone) return { ok: true, hint: '本轮已经推完了。', ...board };
    const lv = Math.min(3, Math.max(1, Number(level) || 1));
    const progress = inferProgressRow(task.id);
    const now = nowSec();
    const last = progress?.last_hint_at == null ? 0 : Number(progress.last_hint_at);
    const cooldown = INFER_HINT_COOLDOWN_SEC[lv] || 0;
    if (cooldown && now - last < cooldown) {
      return { ...board, ok: false, message: `提示还在冷却，${cooldown - (now - last)} 秒后再用` };
    }
    const stamina = Number(progress?.stamina ?? INFER_STAMINA_MAX);
    const cost = INFER_HINT_COST[lv] || 1;
    if (stamina < cost) {
      return { ...board, ok: false, message: '推演力不够了，先回看原文（免费）再继续' };
    }
    const recipes = inferRecipesOf(task.id, board.roundIndex);
    const produced = inferProducedKeys(task.id, board.roundIndex);
    const pending = recipes.filter((row) => !produced.has(String(row.recipe_key)));
    const main = pending.find((row) => !Number(row.optional)) || pending[0] || null;
    if (!main) return { ok: true, hint: '本轮已经推完了。', ...board };
    const textA = inferNodeText(task.id, board.roundIndex, main.in_a);
    const textB = inferNodeText(task.id, board.roundIndex, main.in_b);
    const hint =
      lv === 1
        ? `本轮还要做 ${pending.filter((row) => !Number(row.optional)).length} 次合成，先把同一知识点里的两条依据放在一起。`
        : lv === 2
          ? `「${clean(textA, 18)}」还能和台面上另一张卡合成，优先找和它同一节的。`
          : `试试把「${clean(textA, 20)}」和「${clean(textB, 20)}」放进合成槽。`;
    const nextStamina = stamina - cost;
    db.prepare(
      `UPDATE review_infer_progress SET stamina = ?, hints_used = ?, last_hint_at = ?, updated_at = ? WHERE task_id = ?`
    ).run(nextStamina, Number(progress?.hints_used || 0) + 1, now, now, task.id);
    return {
      ok: true,
      level: lv,
      hint,
      cost,
      ...inferBoard(task.id)
    };
  }

  function inferSource({ taskId }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    const course = courseRow(task.course_id);
    if (!course) return { ok: false, message: '课程不存在' };
    const board = inferBoard(task.id);
    const totalRounds = clueRoundTotal(activeKpCount(course.id));
    const kps = kpsForRound(course, Math.min(board.roundIndex, totalRounds - 1), totalRounds);
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: MAX_CLUE_KPS,
      budgetChars: 1600,
      quotesPerKp: 2,
      includeAdjacent: true
    });
    const produced = inferProducedKeys(task.id, board.roundIndex);
    const derived = inferRecipesOf(task.id, board.roundIndex)
      .filter((row) => produced.has(String(row.recipe_key)))
      .map((row) => ({ text: row.out_text, reason: row.reason || '', evidence: row.evidence || '' }));
    return {
      ok: true,
      context: context?.context || '',
      kpTitles: kps.map((kp) => kp.title),
      derived
    };
  }

  /** 推理台的结论链镜像回 review_clue，导图「线索链」与费曼上下文零改动即可复用。 */
  function mirrorInferChain(task) {
    const rows = db
      .prepare(
        `SELECT n.node_key, n.text, n.round_index, r.reason, n.source
         FROM review_infer_node n
         LEFT JOIN review_infer_recipe r
           ON r.task_id = n.task_id AND r.round_index = n.round_index AND r.recipe_key = n.node_key
         WHERE n.task_id = ? AND n.origin = 'derived'
         ORDER BY n.round_index ASC, COALESCE(n.slot, 9999) ASC, n.id ASC`
      )
      .all(task.id);
    if (!rows.length) return 0;
    const seen = new Set(
      db
        .prepare('SELECT text FROM review_clue WHERE task_id = ?')
        .all(task.id)
        .map((row) => normalizeText(row.text))
    );
    const ts = nowSec();
    let chain = Number(db.prepare('SELECT COUNT(*) AS n FROM review_clue WHERE task_id = ?').get(task.id).n || 0);
    let added = 0;
    for (const row of rows) {
      const key = normalizeText(row.text);
      if (seen.has(key)) continue;
      seen.add(key);
      chain += 1;
      db.prepare(
        `INSERT OR IGNORE INTO review_clue
           (task_id, course_id, kp_id, seq, chain_index, text, is_valid, reason, source_model, created_at, round_index)
         VALUES (?, ?, NULL, ?, ?, ?, 1, ?, ?, ?, ?)`
      ).run(
        task.id,
        task.course_id,
        8000 + chain,
        chain,
        clean(row.text, 220),
        clean(row.reason, 220) || '由两条线索合成',
        row.source || 'recipe',
        ts,
        Number(row.round_index || 0)
      );
      added += 1;
    }
    return added;
  }

  function submitClue({ clueId, today = dateKeyOf() }) {
    const clue = db.prepare('SELECT * FROM review_clue WHERE id = ?').get(Number(clueId));
    if (!clue) return { ok: false, message: '线索不存在' };
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(clue.task_id);
    if (!task) return { ok: false, message: '任务不存在' };
    if (task.status === 'done') {
      return { ok: true, isCorrect: true, alreadyDone: true, ...clueState(task.id) };
    }
    const solved = db
      .prepare('SELECT 1 AS hit FROM review_clue_attempt WHERE clue_id = ? AND is_correct = 1 LIMIT 1')
      .get(clue.id);
    if (solved) return { ok: true, isCorrect: true, already: true, ...clueState(task.id) };
    const before = clueState(task.id);
    const isCorrect = Number(clue.is_valid) === 1;
    db.prepare(
      `INSERT INTO review_clue_attempt (clue_id, task_id, choice, is_correct, created_at)
       VALUES (?, ?, 'valid', ?, ?)`
    ).run(clue.id, task.id, isCorrect ? 1 : 0, nowSec());
    let state = clueState(task.id);
    if (!isCorrect) {
      const wrong = Number(
        db
          .prepare('SELECT COUNT(*) AS n FROM review_clue_attempt WHERE clue_id = ? AND is_correct = 0')
          .get(clue.id).n || 0
      );
      return {
        ok: true,
        isCorrect: false,
        hint: WRONG_CLUE_HINTS[Math.max(0, wrong - 1) % WRONG_CLUE_HINTS.length],
        ...state
      };
    }
    let completion = null;
    if (state.roundIndex >= state.roundTotal) {
      completion = completeTask(task.id, today);
      state = clueState(task.id);
    }
    return {
      ok: true,
      isCorrect: true,
      ...state,
      roundAdvanced: !completion && state.roundIndex > before.roundIndex,
      taskCompleted: Boolean(completion),
      completion,
      roundCompleted: Boolean(completion?.roundCompleted),
      checkin: completion?.checkin || null
    };
  }

  function mindmapPath(course) {
    const dir = pack?.status(course.id)?.artifactsDir || null;
    return dir ? path.join(dir, `复习导图-第${course.roundNo}轮.json`) : null;
  }

  function clueBranchNodes(roundId) {
    const clues = db
      .prepare(
        `SELECT c.id, c.text, c.chain_index, c.round_index
         FROM review_clue c
         JOIN review_task t ON t.id = c.task_id
         WHERE t.round_id = ? AND c.is_valid = 1
         ORDER BY c.round_index ASC, c.chain_index ASC, c.seq ASC`
      )
      .all(roundId);
    if (!clues.length) return [];
    const nodes = [{ id: 'clue-root', label: '线索链', parent: 'root', kind: 'branch', weak: false, order: 1000 }];
    clues.forEach((clue, index) => {
      nodes.push({
        id: `clue-${clue.id}`,
        label: clean(clue.text, 60),
        parent: 'clue-root',
        kind: 'clue',
        weak: false,
        order: index
      });
    });
    return nodes;
  }

  function localMindmap(course, round, weakKps) {
    const kps = activeKps(course.id).slice(0, 12);
    const nodes = [{ id: 'root', label: clean(course.title, 60), parent: null, kind: 'root', weak: false }];
    kps.forEach((kp, index) => {
      const id = `kp-${kp.id}`;
      nodes.push({
        id,
        label: kp.title,
        parent: 'root',
        kind: 'branch',
        weak: weakKps.has(kp.id),
        order: index
      });
      kp.points.slice(0, 3).forEach((point, pointIndex) => {
        nodes.push({
          id: `pt-${kp.id}-${pointIndex}`,
          label: clean(point, 60),
          parent: id,
          kind: 'point',
          weak: false,
          order: pointIndex
        });
      });
    });
    // 线索推理产出的成立线索按 chain_index 落成导图的一支，保证后续复习有据可依。
    nodes.push(...clueBranchNodes(round.id));
    const edges = nodes.filter((node) => node.parent).map((node) => ({ from: node.parent, to: node.id }));
    return {
      version: 1,
      courseId: course.id,
      round: Number(round.round_no),
      generatedAt: new Date().toISOString(),
      title: course.title,
      source: 'local',
      nodes,
      edges
    };
  }

  /** AI 导图：只允许使用给定知识点与材料；结构不合法时整张退回本地树。 */
  async function aiMindmap(course, round, weakKps) {
    if (!llm?.keyInfo?.().ready) return null;
    if (process.env.CC_REVIEW_MINDMAP_AI !== '1') return null;
    const picked = pickReviewKps(store, course.id, { limit: 10 });
    if (!picked.length) return null;
    const kps = kpBrief(course.id, picked, 10);
    const allowed = new Set(kps.map((kp) => Number(kp.id)));
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: 10,
      budgetChars: 1600,
      quotesPerKp: 1,
      includeAdjacent: false
    });
    const clues = clueBranchNodes(round.id)
      .filter((node) => node.kind === 'clue')
      .map((node) => node.label);
    const weak = [...weakKps].map((id) => {
      const kp = activeKps(course.id).find((item) => item.id === id);
      return kp ? `kp:${id} ${kp.title}` : `kp:${id}`;
    });
    const system =
      '你是复习导图生成器。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
      '结构：root 是课程主题；branch 是知识点（label 用知识点标题）；point 是材料中的要点或原文结论；weak 是易错点。\n' +
      '只能使用给定 kpId 和材料中的内容，不得发明新知识点、新数字或新材料。\n' +
      '节点 id 唯一，parent 必须指向已存在的节点；root 的 parent 为 null。weak=true 只能标在给定薄弱知识点或易错点节点上。\n' +
      '节点总数 8–40：一级 branch 最多 8 个，每个 branch 最多 3 个 point；label 不超过 30 字。\n' +
      '不要输出 edges，系统会根据 parent 自动生成。\n' +
      'JSON 形状：{"title":"课程主题","nodes":[{"id":"root","label":"...","parent":null,"kind":"root","weak":false,"order":0}]}';
    const user = JSON.stringify({ course: course.title, round: Number(round.round_no), knowledgePoints: kps });
    try {
      const result = await llm.jsonChat({
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content:
              `${user}\n\n【原始材料】\n${context?.context || '（暂无原文）'}\n\n【薄弱知识点】\n${
                weak.length ? weak.join('\n') : '（无）'
              }\n\n【线索链】\n${clues.length ? clues.map((text) => `- ${text}`).join('\n') : '（无）'}\n\n只输出 JSON。`
          }
        ],
        maxTokens: 2200,
        temperature: 0.3
      });
      recordUsage(course.id, 'pack_gen', result);
      const parsed = parseJson(result.content, null);
      const rawNodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
      if (rawNodes.length < 4 || rawNodes.length > 80) return null;
      const nodes = [];
      const ids = new Set();
      for (const item of rawNodes) {
        const id = clean(item?.id, 40);
        const label = clean(item?.label, 60);
        if (!id || !label || ids.has(id)) return null;
        const kind = ['root', 'branch', 'point', 'clue', 'weak'].includes(item?.kind) ? item.kind : 'point';
        const parent = item?.parent == null ? null : clean(item.parent, 40);
        nodes.push({
          id,
          label,
          parent,
          kind,
          weak: Boolean(item?.weak),
          order: Number(item?.order) || 0
        });
        ids.add(id);
      }
      if (nodes.filter((node) => node.parent == null).length !== 1) return null;
      for (const node of nodes) {
        if (node.parent && !ids.has(node.parent)) return null;
        let cursor = node;
        let guard = 0;
        while (cursor.parent) {
          if (guard > nodes.length) return null;
          cursor = nodes.find((item) => item.id === cursor.parent);
          if (!cursor) return null;
          guard += 1;
        }
      }
      for (const node of nodes) {
        const match = /^kp-(\d+)$/.exec(node.id);
        if (match && !allowed.has(Number(match[1]))) return null;
      }
      const branches = nodes.filter((node) => node.kind === 'branch').length;
      const points = nodes.filter((node) => node.kind === 'point' || node.kind === 'weak').length;
      if (branches < 4 || points < 4) return null;
      for (const node of nodes) {
        const match = /^kp-(\d+)$/.exec(node.id);
        if (match && weakKps.has(Number(match[1]))) node.weak = true;
      }
      const extraClues = clueBranchNodes(round.id).filter((node) => !ids.has(node.id));
      nodes.push(...extraClues);
      const edges = nodes.filter((node) => node.parent).map((node) => ({ from: node.parent, to: node.id }));
      const depthMap = new Map(nodes.map((node) => [node.id, node]));
      let depth = 0;
      for (const node of nodes) {
        let d = 0;
        let cursor = node;
        while (cursor.parent && d < 20) {
          cursor = depthMap.get(cursor.parent);
          if (!cursor) break;
          d += 1;
        }
        if (d > depth) depth = d;
      }
      const sourceText = `${context?.context || ''}\n${kps
        .map((kp) => `${kp.title} ${kp.summary} ${(kp.points || []).join(' ')}`)
        .join('\n')}`;
      const grounded = nodes.map((node) => groundedRatio(node.label, sourceText));
      log('review', 'AI 导图完成', {
        courseId: course.id,
        round: round.round_no,
        promptTokens: result.usage?.promptTokens,
        ms: result.ms,
        nodes: nodes.length,
        branches,
        points,
        depth,
        weakMarked: nodes.filter((node) => node.weak).length,
        groundedAvg: Math.round((grounded.reduce((sum, n) => sum + n, 0) / grounded.length) * 1000) / 1000,
        materialChars: context?.chars || 0
      });
      return {
        version: 1,
        courseId: course.id,
        round: Number(round.round_no),
        generatedAt: new Date().toISOString(),
        title: clean(parsed?.title, 60) || course.title,
        source: 'ai',
        nodes,
        edges
      };
    } catch (err) {
      log('review', 'AI 导图失败，使用本地树', { courseId: course.id, message: clean(err.message, 120) });
      return null;
    }
  }

  async function ensureMindmap(task) {
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const course = courseRow(task.course_id);
    const existing = db.prepare('SELECT * FROM review_mindmap WHERE round_id = ?').get(round.id);
    if (existing) {
      let data = null;
      try {
        data = JSON.parse(fs.readFileSync(existing.path, 'utf8'));
      } catch {
        data = null;
      }
      if (data) return { path: existing.path, mindmap: data, cached: true };
    }
    const weakKps = new Set(
      db
        .prepare("SELECT kp_id FROM review_weak_point WHERE course_id = ? AND status = 'open' AND kp_id IS NOT NULL")
        .all(course.id)
        .map((row) => Number(row.kp_id))
    );
    let payload = localMindmap(course, round, weakKps);
    let model = 'local';
    const ai = await aiMindmap(course, round, weakKps);
    if (ai) {
      payload = ai;
      model = llmModel();
    }
    log('review', '导图生成完成', {
      courseId: course.id,
      round: round.round_no,
      source: payload.source || 'local',
      model,
      nodes: payload.nodes.length,
      weak: payload.nodes.filter((node) => node.weak).length
    });
    const file = mindmapPath({ id: course.id, roundNo: round.round_no });
    if (file) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
      } catch (err) {
        log('review', '导图落盘失败（仅影响资料目录）', { courseId: course.id, message: err.message });
      }
    }
    const sha = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const ts = nowSec();
    if (existing) {
      db.prepare('UPDATE review_mindmap SET path = ?, sha256 = ?, model = ?, generated_at = ? WHERE id = ?').run(
        file || existing.path,
        sha,
        model,
        ts,
        existing.id
      );
    } else {
      const info = db
        .prepare(
          `INSERT INTO review_mindmap (course_id, round_id, path, format, sha256, model, generated_at)
           VALUES (?, ?, ?, 'json', ?, ?, ?)`
        )
        .run(course.id, round.id, file || '', sha, model, ts);
      db.prepare('UPDATE review_round SET mindmap_id = ?, updated_at = ? WHERE id = ?').run(
        Number(info.lastInsertRowid),
        ts,
        round.id
      );
    }
    return { path: file, mindmap: payload, cached: false };
  }

  const FEYNMAN_GAP_TYPES = new Set(['concept', 'logic', 'condition', 'example']);
  const FEYNMAN_STRUCTURES = new Set(['what', 'why', 'how', 'pitfall']);
  /** 一轮费曼最多问这么多次（含开场），到点就收尾：够判断薄弱点，又不会把人问烦。 */
  const FEYNMAN_MAX_TURNS = 3;
  const GAVE_UP_RE = /(不会|不知道|不清楚|不懂|没学过|没听懂|记不清|忘了|跳过|说不好|讲不清|答不上来)/;

  /** 老师这句话是不是明确表示“这块我不会”，用来立刻停止追问。 */
  function teacherGaveUp(text) {
    const value = String(text || '').trim();
    if (!value || value.length > 60) return false;
    return GAVE_UP_RE.test(value);
  }

  /** 本轮已问到哪：次数、问过的缺口/角度、老师已覆盖的结构点、是否已经收尾。 */
  function feynmanSession(threadId) {
    const messages = threadMessages(threadId);
    const userMessages = messages.filter((msg) => msg.role === 'user');
    const assistant = messages.filter((msg) => msg.role === 'assistant');
    const askedGaps = [];
    const askedTypes = [];
    const covered = new Set();
    let wrapped = false;
    let focusKpId = null;
    for (const msg of assistant) {
      const refs = msg.refs || {};
      if (refs.gap) askedGaps.push(String(refs.gap).slice(0, 40));
      if (refs.gapType) askedTypes.push(String(refs.gapType));
      if (refs.wrap) wrapped = true;
      if (!focusKpId && refs.focusKpId != null) focusKpId = Number(refs.focusKpId);
      if (Array.isArray(refs.hits)) for (const hit of refs.hits) covered.add(String(hit));
    }
    return {
      messages,
      turns: userMessages.length,
      lastTeacher: userMessages.length ? String(userMessages[userMessages.length - 1].content || '') : '',
      askedGaps,
      askedTypes,
      covered,
      wrapped,
      focusKpId
    };
  }

  function feynmanFocus(course, threadId = null) {
    const kps = activeKps(course.id);
    if (!kps.length) return null;
    const weakIds = new Set(
      db
        .prepare("SELECT kp_id FROM review_weak_point WHERE course_id = ? AND status = 'open' AND kp_id IS NOT NULL")
        .all(course.id)
        .map((row) => Number(row.kp_id))
    );
    const weakKps = kps.filter((kp) => weakIds.has(kp.id));
    const pool = weakKps.length ? [...weakKps, ...kps.filter((kp) => !weakIds.has(kp.id))] : kps;
    const asked = threadId
      ? Number(
          db.prepare("SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = ? AND role = 'assistant'").get(threadId).n || 0
        )
      : 0;
    return pool[asked % pool.length];
  }

  function feynmanContext(course, focus) {
    if (!focus) return { context: '', weak: [] };
    const ctx = buildReviewContext(store, course.id, {
      kpIds: [focus.id],
      kpLimit: 1,
      budgetChars: 800,
      quotesPerKp: 2,
      includeAdjacent: true
    });
    const weak = openWeakTexts(course.id, 4).filter(
      (item) => item.kpId === focus.id || (item.kpId == null && item.text.includes(focus.title.slice(0, 4)))
    );
    return { context: ctx?.context || '', weak };
  }

  const FEYNMAN_GAP_LABEL = {
    concept: '概念/是什么',
    logic: '因果/为什么',
    condition: '条件/什么时候不成立',
    example: '例子/怎么用'
  };

  function feynmanSystem(course, round, focus, material, weak, plan = {}) {
    const focusLine = focus
      ? `本轮聚焦：[kp:${focus.id}] ${focus.title}\n摘要：${focus.summary}\n要点：${focus.points.slice(0, 3).join('；')}`
      : '本轮还没有可用知识点。';
    const weakLine = weak.length ? `历史易错：${weak.map((item) => item.text).join('；')}` : '历史易错：（无）';
    const maxTurns = FEYNMAN_MAX_TURNS;
    const turns = Number(plan.turns || 0);
    const mustWrap = Boolean(plan.mustWrap);
    const askedTypes = (plan.askedTypes || []).filter((item) => FEYNMAN_GAP_LABEL[item]);
    const askedTypesText = askedTypes.length
      ? [...new Set(askedTypes)].map((item) => FEYNMAN_GAP_LABEL[item]).join('、')
      : '（还没有问过）';
    const askedGaps = (plan.askedGaps || []).slice(-4);
    const askedGapsText = askedGaps.length ? askedGaps.map((item, index) => `${index + 1}. ${item}`).join('\n') : '（无）';
    const covered = [...(plan.covered || [])].filter((item) => FEYNMAN_STRUCTURES.has(item));
    const coveredText = covered.length ? covered.join('、') : '（老师还没展开）';
    const wrapRule = mustWrap
      ? '【本次必须收尾】不要再提问，reply 里不要出现问号。用 1–2 句结束：先说出你从老师刚才那段里真正听懂的一个点（用他的话），再说哪一点你会当成待复习，语气平和，不要替老师总结整节。wrap 必须填 true。'
      : '【本次只问一个问题】wrap 必须填 false，reply 只能有 1 个问号，不要连问。';
    return (
      `你是正在学习「${course.title}」的学生，用户是你的老师。这是第 ${round.round_no} 轮复习。\n` +
      `${focusLine}\n${weakLine}\n` +
      `【提问额度】本轮最多问 ${maxTurns} 次，老师已经讲了 ${turns} 次。\n` +
      `【已经问过的角度】${askedTypesText}；【已经问过的具体缺口】\n${askedGapsText}\n` +
      `【老师已经讲到的】${coveredText}\n` +
      '【怎么问】\n' +
      '1. 一次只问一个点，一句话问完，不要连问、不要反问多个层面。\n' +
      '2. 整轮要覆盖四个角度：是什么、为什么、什么时候不成立、怎么用/会错在哪；优先问这一轮还没覆盖的角度，其次问老师这句话里最明显的漏点。\n' +
      '3. 不重复：同一个角度不问第二遍，同一个缺口不换个说法再问，老师刚讲过的细节不再追问。\n' +
      '4. 像同学请教，不像考官：不评价、不纠正语气、不施压；老师讲得对就先认可再问下一层。\n' +
      '5. 老师如果说“不会 / 不知道 / 跳过 / 忘了”，立刻停止追问这一点，用一句“那这块我先记下来”收住，不要再逼问。\n' +
      '材料只用于理解课程，不要照读原文；原文是 ASR 转写，可能有同音错字。\n' +
      '只输出一个 JSON 对象，不要代码块、不要多余文字。字段如下：\n' +
      '{"reply":"你作为学生接下来说的话（1–2 句，最多一个问号）",' +
      '"gapType":"concept|logic|condition|example",' +
      '"gap":"对方讲解里最具体的缺口，12–30 字，必须指向这句话里的某个点",' +
      '"quoted":"触发这个缺口的老师原话短句",' +
      '"targets":["被追问的知识点或要点"],' +
      '"hits":["what","why","how","pitfall"],' +
      '"wrap":false}\n' +
      'gapType 只能选：concept=概念没定义，logic=因果没接上，condition=漏了条件，example=例子不成立。\n' +
      'quoted 必须逐字来自老师最近一句话（至少 6 个字），不要编造；targets 只能取给定知识点标题或要点。\n' +
      'hits 表示老师这句话真正讲到了哪几个结构点：what=是什么，why=为什么，how=怎么用，pitfall=易错点；按语义判断，不要按字数。\n' +
      `${wrapRule}\n` +
      `【课程材料】\n${material || '（暂无原文）'}`
    );
  }

  function extractJsonObject(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  /** 模型没按 JSON 返回时退化为纯文本；缺口类型仍给出一个可解释的保守值。 */
  function parseFeynmanReply(content, userText = '') {
    const parsed = extractJsonObject(content);
    if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      const gapType = FEYNMAN_GAP_TYPES.has(String(parsed.gapType)) ? String(parsed.gapType) : 'logic';
      const reply = clean(parsed.reply, 500);
      // 带了问号就不算收尾，否则统计轮次和“已问角度”会错位。
      const wrap = parsed.wrap === true && !/[?？]/.test(reply);
      return {
        reply,
        wrap,
        gapType,
        gap: clean(parsed.gap, 80),
        quoted: clean(parsed.quoted, 120),
        targets: Array.isArray(parsed.targets) ? parsed.targets.map((item) => clean(item, 40)).filter(Boolean).slice(0, 3) : [],
        hits: Array.isArray(parsed.hits)
          ? parsed.hits.map((item) => String(item)).filter((item) => FEYNMAN_STRUCTURES.has(item)).slice(0, 4)
          : []
      };
    }
    const text = String(content || '').trim();
    const gapType = /定义|是什么|概念|本质|指/.test(userText)
      ? /条件|前提|如果|当.*时|边界/.test(userText)
        ? /例子|比如|例如|场景/.test(userText)
          ? 'example'
          : 'logic'
        : 'condition'
      : 'concept';
    const gaps = {
      concept: '概念本身还没有被定义清楚',
      logic: '前后的因果关系还差一步',
      condition: '结论成立的条件没有交代',
      example: '例子还不足以支撑这一步'
    };
    return {
      reply: clean(text, 500),
      wrap: false,
      gapType,
      gap: gaps[gapType],
      quoted: '',
      targets: [],
      hits: []
    };
  }

  /** 本地收尾语：模型还在追问、或老师已经讲了上限时兜底，保证不再问。 */
  function feynmanWrapText(course, focus, session) {
    const kpTitle = focus?.title || activeKps(course.id)[0]?.title || '这一节';
    const last = clean(session?.lastTeacher || '', 60).replace(/\s+/g, ' ');
    const heard = last ? `你讲的「${last.slice(0, 24)}」我先记下了` : '你刚才这段我先记下了';
    return `好，那这块先不硬啃了——${heard}；「${kpTitle}」我标成待复习，回头自己再顺一遍。点「讲完了」，我把这轮接进导图。`;
  }

  function fallbackOpening(course, focus = null) {
    const kp = focus || activeKps(course.id)[0];
    return kp
      ? `老师，我从「${kp.title}」开始有点没底：你能用自己的话讲讲它到底解决什么问题吗？`
      : '老师，这一节我还有点模糊，你能先用自己的话讲一遍核心思路吗？';
  }

  function threadMessages(threadId) {
    return store.listChatMessages(threadId, 40);
  }

  async function ensureFeynman(task) {
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const course = courseRow(task.course_id);
    if (round.feynman_thread_id) {
      const thread = store.getThread(round.feynman_thread_id);
      if (thread) return { thread, messages: threadMessages(thread.id) };
    }
    const thread = store.createThread(course.id, `复习费曼 · ${clean(course.title, 30)}`, 'review');
    db.prepare("UPDATE chat_thread SET kind = 'review_feynman', updated_at = ? WHERE id = ?").run(nowSec(), thread.id);
    db.prepare('UPDATE review_round SET feynman_thread_id = ?, updated_at = ? WHERE id = ?').run(
      thread.id,
      nowSec(),
      round.id
    );
    const focus = feynmanFocus(course);
    const { context, weak } = feynmanContext(course, focus);
    let opening = {
      reply: fallbackOpening(course, focus),
      gapType: 'concept',
      gap: '还没听到你对核心概念的定义',
      quoted: '',
      targets: [],
      hits: []
    };
    let used = null;
    if (llm?.keyInfo?.().ready) {
      try {
        const result = await llm.jsonChat({
          messages: [
            { role: 'system', content: feynmanSystem(course, round, focus, context, weak, { turns: 0, mustWrap: false }) },
            { role: 'user', content: '（开始：请向老师提出第一个问题）' }
          ],
          maxTokens: 350,
          temperature: 0.5
        });
        used = result;
        recordUsage(course.id, 'chat', result);
        if (result.content?.trim()) opening = parseFeynmanReply(result.content);
        // 开场时老师还没说话，quoted/targets 必须为空，避免模型编造“老师原话”。
        opening.quoted = '';
        opening.targets = [];
      } catch (err) {
        log('review', '费曼开场 AI 失败，使用本地提问', { message: clean(err.message, 120) });
      }
    }
    log('review', '费曼开场完成', {
      courseId: course.id,
      focusKpId: focus?.id || null,
      promptTokens: used?.usage?.promptTokens ?? null,
      ms: used?.ms ?? null,
      gapType: opening.gapType,
      quotedPresent: Boolean(opening.quoted)
    });
    const message = store.addChatMessage({
      threadId: thread.id,
      role: 'assistant',
      content: opening.reply,
      model: llmModel(),
      refs: {
        gapType: opening.gapType,
        gap: opening.gap,
        quoted: opening.quoted,
        targets: opening.targets,
        hits: opening.hits,
        wrap: false,
        focusKpId: focus?.id ?? null,
        from: 'opening'
      }
    });
    return { thread: store.getThread(thread.id), messages: [message] };
  }

  async function feynmanMessage({ taskId, message }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    const text = String(message || '').trim();
    if (!text) return { ok: false, message: '请输入讲解内容' };
    const state = await ensureFeynman(task);
    const recentUser = threadMessages(state.thread.id)
      .filter((msg) => msg.role === 'user')
      .slice(-1)[0];
    // 失败重试时同一条讲解不重复入库。
    const retrySame =
      recentUser && recentUser.content === text && Date.now() - Number(recentUser.createdAt || 0) < 120000;
    if (!retrySame) store.addChatMessage({ threadId: state.thread.id, role: 'user', content: text });
    const course = courseRow(task.course_id);
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const session = feynmanSession(state.thread.id);
    const sessionKp = session.focusKpId ? activeKps(course.id).find((kp) => Number(kp.id) === Number(session.focusKpId)) : null;
    const focus = sessionKp || feynmanFocus(course, state.thread.id);
    const { context, weak } = feynmanContext(course, focus);
    // 已经问满额度，或老师明确说不会：这一条必须是收尾，不再发问。
    const gaveUp = teacherGaveUp(text);
    const mustWrap = session.wrapped || session.turns >= FEYNMAN_MAX_TURNS || gaveUp;
    const plan = {
      turns: session.turns,
      mustWrap,
      gaveUp,
      askedGaps: session.askedGaps,
      askedTypes: session.askedTypes,
      covered: [...session.covered]
    };
    let reply = null;
    let used = null;
    // 已经收过尾了：老师还在补充，就只点头，不再发问，也不再调模型。
    if (session.wrapped) {
      reply = parseFeynmanReply(
        JSON.stringify({ reply: '嗯，这条我也记下了。这一轮不再追问，点「讲完了」我把薄弱点接进导图。', wrap: true }),
        text
      );
    }
    if (!reply && llm?.keyInfo?.().ready) {
      const history = threadMessages(state.thread.id).slice(-10).map((msg) => ({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content
      }));
      try {
        const messages = [
          { role: 'system', content: feynmanSystem(course, round, focus, context, weak, plan) },
          ...history
        ];
        let result = await llm.chat({ messages, maxTokens: 450, temperature: 0.5 });
        recordUsage(course.id, 'chat', result);
        if (!result.content?.trim()) {
          // 偶发空响应：降低温度重试一次，避免直接落到通用兜底问题。
          log('review', '费曼追问空响应，重试一次', { courseId: course.id });
          result = await llm.chat({ messages, maxTokens: 450, temperature: 0.3 });
          recordUsage(course.id, 'chat', result);
        }
        used = result;
        if (result.content?.trim()) {
          reply = parseFeynmanReply(result.content, text);
          if (!extractJsonObject(result.content)) {
            // 模型偶尔只回一句自然语言：保留这句追问，再用一次小调用补齐 gap 字段。
            try {
              const label = await llm.jsonChat({
                messages: [
                  {
                    role: 'system',
                    content:
                      '你是复习追问标注器。只输出 JSON：{"reply":"原样保留学生追问","gapType":"concept|logic|condition|example","gap":"12–30字，指出老师这句话的具体缺口","quoted":"老师原话中触发缺口的短句","targets":["知识点或要点"],"hits":["what","why","how","pitfall"]}。\n' +
                      'quoted 必须逐字出现在老师最近一句话里，找不到就填空字符串；不要改写 reply。'
                  },
                  {
                    role: 'user',
                    content: JSON.stringify({
                      teacher: text,
                      question: reply.reply,
                      focus: focus ? { id: focus.id, title: focus.title, points: focus.points.slice(0, 3) } : null
                    })
                  }
                ],
                maxTokens: 320,
                temperature: 0.1
              });
              recordUsage(course.id, 'chat', label);
              if (extractJsonObject(label.content)) {
                const merged = parseFeynmanReply(label.content, text);
                if (merged.reply) reply = merged;
              }
            } catch (err) {
              log('review', '费曼追问标注失败，保留纯文本追问', { message: clean(err.message, 120) });
            }
          }
        }
      } catch (err) {
        log('review', '费曼回复 AI 失败', { message: clean(err.message, 120) });
      }
    }
    if (!reply) {
      const kp = focus || activeKps(course.id)[0];
      const plain = kp
        ? `老师，那「${kp.title}」这里呢？如果条件反过来，还成立吗？`
        : '老师，能再举一个具体例子吗？我想确认自己有没有理解偏。';
      reply = parseFeynmanReply(plain, text);
    }
    if (mustWrap) {
      // 模型没按规矩收尾（还在问、或者干脆答不上）时，用本地收尾语替换，保证“不会一直问”。
      if (!reply.wrap) {
        const wrapped = parseFeynmanReply(JSON.stringify({ reply: feynmanWrapText(course, focus, session), wrap: true }), text);
        reply = {
          ...wrapped,
          gapType: reply.gapType,
          gap: reply.gap,
          targets: reply.targets,
          hits: reply.hits
        };
      }
      reply.wrap = true;
      reply.quoted = '';
    }
    log('review', '费曼追问完成', {
      courseId: course.id,
      focusKpId: focus?.id || null,
      turns: session.turns,
      promptTokens: used?.usage?.promptTokens ?? null,
      ms: used?.ms ?? null,
      gapType: reply.gapType,
      wrap: Boolean(reply.wrap),
      mustWrap,
      gaveUp,
      quotedPresent: Boolean(reply.quoted),
      quotedInTeacher: reply.quoted ? normalizeText(text).includes(normalizeText(reply.quoted).slice(0, 6)) : false,
      targets: reply.targets.length,
      hits: reply.hits.length
    });
    const saved = store.addChatMessage({
      threadId: state.thread.id,
      role: 'assistant',
      content: reply.reply,
      model: llmModel(),
      refs: {
        gapType: reply.gapType,
        gap: reply.gap,
        quoted: reply.quoted,
        targets: reply.targets,
        hits: reply.hits,
        wrap: Boolean(reply.wrap),
        focusKpId: focus?.id ?? null,
        from: reply.wrap ? 'wrap' : 'followup'
      }
    });
    return {
      ok: true,
      wrap: Boolean(reply.wrap),
      turns: session.turns,
      maxTurns: FEYNMAN_MAX_TURNS,
      message: saved,
      threadId: state.thread.id,
      messages: threadMessages(state.thread.id)
    };
  }

  async function feynmanFinish({ taskId, today = dateKeyOf() }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    const state = await ensureFeynman(task);
    const course = courseRow(task.course_id);
    const round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const all = threadMessages(state.thread.id);
    const userText = all.filter((msg) => msg.role === 'user').map((msg) => msg.content).join('\n');
    const picked = pickReviewKps(store, course.id, { limit: 8 });
    const kps = kpBrief(course.id, picked, 8);
    const allowed = new Set(kps.map((kp) => Number(kp.id)));
    const context = buildReviewContext(store, course.id, {
      kpIds: kps.map((kp) => kp.id),
      kpLimit: 8,
      budgetChars: 1200,
      quotesPerKp: 1,
      includeAdjacent: false
    });
    const conversation = all.slice(-16).map((msg) => ({
      role: msg.role,
      content: clean(msg.content, 500)
    }));
    let summary = null;
    let used = null;
    if (llm?.keyInfo?.().ready) {
      try {
        const result = await llm.jsonChat({
          messages: [
            {
              role: 'system',
              content:
                '你是复习助教。只输出一个 JSON 对象，不要 Markdown、不要解释。\n' +
                '只评价用户（老师）的讲解，不评价 AI 学生的提问；不要把学生的问题当成用户的观点，也不要编造用户没说过的话。\n' +
                'clear=用户讲清楚的点；stuck=被追问后没答上/答非所问；unclear=表述含糊或条件缺失；weak=需要复习的知识点或要点。\n' +
                'weak 的 kpId 只能取给定知识点 id；severity 只能选 high|medium|low。没有对应知识点时 kpId 用 null。\n' +
                'JSON 形状：{"clear":["..."],"stuck":["..."],"unclear":["..."],"weak":[{"kpId":1,"text":"...","severity":"high|medium|low"}]}'
            },
            {
              role: 'user',
              content:
                `${JSON.stringify({ course: course.title, knowledgePoints: kps })}\n\n【原始材料】\n${
                  context?.context || '（暂无原文）'
                }\n\n【对话】\n${JSON.stringify(conversation)}\n\n只输出 JSON。`
            }
          ],
          maxTokens: 1000,
          temperature: 0.25
        });
        used = result;
        recordUsage(course.id, 'pack_gen', result);
        summary = parseJson(result.content, null);
      } catch (err) {
        log('review', '费曼总结 AI 失败，使用规则归纳', { message: clean(err.message, 120) });
      }
    }
    if (summary) {
      summary.clear = Array.isArray(summary.clear) ? summary.clear.map((t) => clean(t, 120)).filter(Boolean) : [];
      summary.stuck = Array.isArray(summary.stuck) ? summary.stuck.map((t) => clean(t, 120)).filter(Boolean) : [];
      summary.unclear = Array.isArray(summary.unclear) ? summary.unclear.map((t) => clean(t, 120)).filter(Boolean) : [];
      summary.weak = Array.isArray(summary.weak)
        ? summary.weak
            .map((item) => ({
              kpId: allowed.has(Number(item?.kpId)) ? Number(item.kpId) : null,
              text: clean(item?.text, 200),
              severity: ['high', 'medium', 'low'].includes(String(item?.severity)) ? String(item.severity) : 'medium'
            }))
            .filter((item) => item.text)
        : [];
      log('review', '费曼总结完成', {
        courseId: course.id,
        promptTokens: used?.usage?.promptTokens ?? null,
        ms: used?.ms ?? null,
        clear: summary.clear.length,
        stuck: summary.stuck.length,
        unclear: summary.unclear.length,
        weak: summary.weak.length,
        weakWithKp: summary.weak.filter((item) => item.kpId).length
      });
      if (!summary.clear.length && !summary.stuck.length && !summary.unclear.length && !summary.weak.length) summary = null;
    }
    if (!summary) {
      const mentioned = activeKps(course.id).filter((kp) => normalizeText(userText).includes(normalizeText(kp.title)));
      const missing = activeKps(course.id).filter((kp) => !mentioned.some((item) => item.id === kp.id));
      summary = {
        clear: mentioned.map((kp) => kp.title).slice(0, 5),
        stuck: userText.length < 30 ? ['讲解内容较少，还没有展开'] : [],
        unclear: [],
        weak: missing.slice(0, 4).map((kp) => ({ kpId: kp.id, text: `「${kp.title}」还没有讲清楚`, severity: 'medium' }))
      };
    }
    const followed = all
      .filter((msg) => msg.role === 'assistant' && msg.refs && msg.refs.gap)
      .map((msg) => ({
        gapType: msg.refs.gapType || 'logic',
        gap: clean(msg.refs.gap, 80),
        quoted: clean(msg.refs.quoted, 120),
        targets: Array.isArray(msg.refs.targets) ? msg.refs.targets : []
      }))
      .filter((item) => item.gap);
    if (!Array.isArray(summary.weak)) summary.weak = [];
    const weakTexts = new Set(summary.weak.map((item) => clean(item?.text || '', 200)).filter(Boolean));
    for (const item of followed) {
      if (!weakTexts.has(item.gap)) {
        summary.weak.push({ kpId: null, text: item.gap, severity: 'medium' });
        weakTexts.add(item.gap);
      }
    }
    const record = {
      questioned: followed,
      supplements: all.filter((msg) => msg.role === 'user').slice(1).map((msg) => clean(msg.content, 200)),
      structures: Array.isArray(summary.hits) ? summary.hits : []
    };
    const ts = nowSec();
    const openExisting = new Set(
      db
        .prepare("SELECT text FROM review_weak_point WHERE course_id = ? AND status = 'open'")
        .all(course.id)
        .map((row) => row.text)
    );
    for (const item of Array.isArray(summary.weak) ? summary.weak : []) {
      const text = clean(item?.text || '', 200);
      if (!text || openExisting.has(text)) continue;
      db.prepare(
        `INSERT INTO review_weak_point (course_id, plan_id, round_id, kp_id, source, text, status, created_at)
         VALUES (?, ?, ?, ?, 'feynman', ?, 'open', ?)`
      ).run(course.id, round.plan_id, round.id, Number(item.kpId) || null, text, ts);
      openExisting.add(text);
    }
    const completion = completeTask(task.id, today);
    return { ok: true, summary, record, ...completion };
  }

  function buildSummary(round) {
    const plan = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(round.plan_id);
    const rounds = planRounds(plan.id).map((row) => ({
      roundNo: Number(row.round_no),
      status: row.status,
      score: row.score == null ? null : Number(row.score)
    }));
    const weak = db
      .prepare("SELECT text FROM review_weak_point WHERE course_id = ? AND status = 'open' ORDER BY id DESC LIMIT 8")
      .all(round.course_id)
      .map((row) => row.text);
    return {
      rounds,
      weak,
      text:
        weak.length > 0
          ? `四轮复习已完成。仍建议回看：${weak.slice(0, 4).join('；')}。`
          : '四轮复习已完成，当前没有遗留薄弱点，笔记与导图已保留。'
    };
  }

  async function taskGet({ taskId }) {
    let task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    let round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(task.round_id);
    const course = courseRow(task.course_id);
    if (!course) return { ok: false, message: '课程不存在' };
    // 记住当前步骤；暂停后重新进入能直接回到这里。
    if (round.status !== 'completed' && task.status !== 'done') {
      const ts = nowSec();
      if (Number(round.current_task_id) !== Number(task.id)) {
        db.prepare('UPDATE review_round SET current_task_id = ?, updated_at = ? WHERE id = ?').run(task.id, ts, round.id);
      }
      if (task.status === 'pending') {
        db.prepare("UPDATE review_task SET status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?")
          .run(ts, ts, task.id);
        task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(task.id);
      }
      round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(round.id);
    }
    const base = {
      ok: true,
      task: mapTask(task),
      round: mapRound(round, taskRows(round.id)),
      course: courseInfo(course),
      inferMode: inferModeForTask(task),
      startedAt: task.started_at == null ? null : Number(task.started_at) * 1000
    };
    if (task.kind === 'inference') {
      if (base.inferMode === INFER_MODES.SYNTHESIS) {
        let board = inferBoard(task.id);
        if (task.status !== 'done' && !board.roundDone) {
          await ensureInferRound(task, board.roundIndex);
          board = inferBoard(task.id);
        }
        // 老数据 / 知识点不足时合成台可能为空：回退经典只读盘面，不让用户卡在空白页。
        if (board.nodes.length > 0 && board.total > 0) return { ...base, infer: board };
      }
      let state = clueState(task.id);
      if (task.status !== 'done' && state.roundIndex < state.roundTotal) {
        await ensureClueRound(task, state.roundIndex);
        state = clueState(task.id);
      }
      return { ...base, inferMode: INFER_MODES.CLASSIC, ...state };
    }
    if (task.kind === 'mindmap') {
      const map = await ensureMindmap(task);
      return { ...base, mindmap: map.mindmap, mindmapPath: map.path };
    }
    if (task.kind === 'feynman') {
      const state = await ensureFeynman(task);
      const chain = db
        .prepare(
          `SELECT c.id, c.text, c.round_index, c.chain_index, c.seq
           FROM review_clue c
           JOIN review_task t ON t.id = c.task_id
           WHERE t.round_id = ? AND t.kind = 'inference' AND c.chain_index IS NOT NULL
           ORDER BY c.round_index ASC, c.chain_index ASC`
        )
        .all(round.id)
        .map((row) => ({
          id: Number(row.id),
          text: clean(row.text, 200),
          roundIndex: Number(row.round_index || 0),
          chainIndex: Number(row.chain_index || 0)
        }));
      return {
        ...base,
        threadId: state.thread.id,
        messages: state.messages,
        maxTurns: FEYNMAN_MAX_TURNS,
        kps: activeKps(course.id).map((kp) => ({
          id: kp.id,
          title: kp.title,
          summary: kp.summary,
          points: kp.points
        })),
        clues: chain,
        notesPath: notesArtifact(course.id)?.path || null
      };
    }
    if (task.kind === 'summary') {
      return { ...base, summary: buildSummary(round) };
    }
    const rows = await ensureQuestions(task);
    const latestRows = db
      .prepare(
        `SELECT a.question_id, a.answer_json, a.is_correct, a.feedback
         FROM review_answer a
         JOIN (
           SELECT question_id, MAX(attempt) AS max_attempt
           FROM review_answer
           WHERE question_id IN (SELECT id FROM review_question WHERE task_id = ?)
           GROUP BY question_id
         ) last ON last.question_id = a.question_id AND last.max_attempt = a.attempt`
      )
      .all(task.id);
    const latest = new Map(latestRows.map((row) => [Number(row.question_id), row]));
    const form = ensureCourseForm(course);
    const practiceForm = [FORM_TYPES.CONCEPT, FORM_TYPES.DERIVATION, FORM_TYPES.PRACTICE, FORM_TYPES.CODE].includes(form?.primary);
    const practiceInfo =
      task.kind === 'exercise' && practiceForm ? emptyPracticeState(course, round.round_no, form?.primary) : null;
    return {
      ...base,
      questions: rows.map((row) => {
        const hit = latest.get(Number(row.id));
        return {
          ...sanitizeQuestion(row),
          answered: Boolean(hit),
          lastCorrect: hit ? Boolean(Number(hit.is_correct)) : null,
          lastAnswer: hit ? parseJson(hit.answer_json, null) : null,
          lastFeedback: hit ? hit.feedback || null : null,
          explanation: hit ? row.explanation || null : null
        };
      }),
      questionTotal: rows.length,
      answered: latest.size,
      ...(practiceInfo ? { practice: practiceInfo.availability } : {}),
      ...(practiceInfo && !rows.length ? { emptyState: practiceInfo.emptyState } : {})
    };
  }

  function startRound({ courseId, roundId, today = dateKeyOf() }) {
    let round = null;
    if (roundId) {
      round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(Number(roundId));
    } else if (courseId) {
      const plan = activePlan(Number(courseId));
      if (plan) {
        refreshPlan(plan.id, today);
        round = db
          .prepare(
            `SELECT * FROM review_round WHERE plan_id = ? AND status <> 'completed'
             ORDER BY round_no ASC LIMIT 1`
          )
          .get(plan.id);
      }
    }
    if (!round) return { ok: false, message: '没有可开始的复习轮次' };
    const courseBrief = () => courseInfo(courseRow(round.course_id));
    if (round.status === 'completed') {
      return { ok: true, completed: true, round: mapRound(round, taskRows(round.id)), course: courseBrief() };
    }
    const plan = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(round.plan_id);
    if (!plan || plan.status !== 'active') return { ok: false, message: '复习计划已结束' };
    const prior = db
      .prepare('SELECT COUNT(*) AS n FROM review_round WHERE plan_id = ? AND round_no < ? AND status <> ?')
      .get(round.plan_id, round.round_no, 'completed');
    if (Number(prior?.n || 0) > 0) return { ok: false, message: '前一轮还未完成，暂时不能开始这一轮' };
    if (round.due_date > today) return { ok: false, message: '这一轮还没到复习日期' };
    const tasks = ensureTasks(round);
    if (round.status !== 'in_progress') {
      db.prepare("UPDATE review_round SET status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?")
        .run(nowSec(), nowSec(), round.id);
      round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(round.id);
    }
    // 恢复上次停留的步骤；若那一步已完成，则顺延到下一个未完成任务。
    let currentTaskId = round.current_task_id == null ? null : Number(round.current_task_id);
    const currentRow = currentTaskId
      ? db.prepare('SELECT * FROM review_task WHERE id = ? AND round_id = ?').get(currentTaskId, round.id)
      : null;
    if (!currentRow || currentRow.status === 'done') {
      currentTaskId = tasks.find((task) => task.status !== 'done')?.id ?? null;
      if (currentTaskId) {
        db.prepare('UPDATE review_round SET current_task_id = ?, updated_at = ? WHERE id = ?').run(
          currentTaskId,
          nowSec(),
          round.id
        );
        round = db.prepare('SELECT * FROM review_round WHERE id = ?').get(round.id);
      }
    }
    return { ok: true, round: mapRound(round, tasks), currentTaskId, course: courseBrief() };
  }

  function bootstrap({ today = dateKeyOf() } = {}) {
    const created = syncEnrollment(today);
    purgeOldCheckins(today);
    refreshAll(today);
    // 五型分型：自动值变化时同步旧界面的粗粒度 kind；人工值不回写。
    try {
      syncPlanKinds();
    } catch (err) {
      log('review', '课程分型同步失败（不影响复习）', { message: clean(err.message, 120) });
    }
    // FSRS 影子：只补卡与统计，不参与上面的四轮刷新与今日计划。
    try {
      seedShadowCards();
    } catch (err) {
      log('review', 'FSRS 影子补卡失败（不阻断 bootstrap）', { message: clean(err.message, 120) });
    }
    const fsrs = fsrsSnapshot(today);
    const calendar = monthCalendar(today);
    const plans = db.prepare("SELECT * FROM review_plan WHERE status = 'active' ORDER BY updated_at DESC").all();
    const todayPlan = [];
    const fullPlan = [];
    for (const plan of plans) {
      const course = courseRow(plan.course_id);
      if (!course) continue;
      const rounds = planRounds(plan.id);
      const mapped = rounds.map((round) => mapRound(round, taskRows(round.id)));
      const kpCount = activeKpCount(course.id);
      const form = mapForm(ensureCourseForm(course));
      fullPlan.push({
        courseId: Number(course.id),
        title: course.title,
        kind: plan.kind,
        formType: form?.primary || null,
        formConfidence: form?.confidence ?? null,
        lowConfidence: Boolean(form?.lowConfidence),
        form,
        anchorDate: plan.anchor_date,
        kpCount,
        canGenerate: kpCount > 0,
        rounds: mapped
      });
      // 今日计划列出所有已到期且前序已完成的轮次，不再只取第一条。
      for (const round of mapped) {
        if (round.status === 'completed' || round.status === 'locked') continue;
        if ((round.status !== 'available' && round.status !== 'in_progress') || round.dueDate > today) continue;
        todayPlan.push({
          courseId: Number(course.id),
          title: course.title,
          kind: plan.kind,
          formType: form?.primary || null,
          formConfidence: form?.confidence ?? null,
          lowConfidence: Boolean(form?.lowConfidence),
          form,
          kpCount,
          canGenerate: kpCount > 0,
          planId: Number(plan.id),
          roundId: round.id,
          roundNo: round.roundNo,
          dueDate: round.dueDate,
          overdueDays: Math.max(0, diffDays(round.dueDate, today)),
          status: round.status,
          currentTaskId: round.currentTaskId,
          taskTotal: round.taskTotal,
          taskDone: round.taskDone,
          // 整天复习控制在 10–20 分钟：第 1 轮熟悉流程给 18 分钟，其余 12–18 分钟。
          estimatedMin: Math.min(20, round.roundNo === 1 ? 18 : round.roundNo === 4 ? 18 : 12)
        });
      }
    }
    todayPlan.sort((a, b) => b.overdueDays - a.overdueDays || a.courseId - b.courseId);
    const completions = db
      .prepare(
        `SELECT rc.*, c.title FROM review_completion rc
         JOIN course c ON c.id = rc.course_id AND c.deleted_at IS NULL
         ORDER BY rc.completed_at DESC LIMIT 50`
      )
      .all()
      .map((row) => ({
        courseId: Number(row.course_id),
        title: row.title,
        completedAt: Number(row.completed_at),
        lastScore: row.last_score == null ? null : Number(row.last_score),
        mindmapPath: row.mindmap_path || null,
        notePath: row.note_path || null
      }));
    return {
      ok: true,
      today,
      created,
      calendar,
      todayPlan,
      fullPlan,
      completions,
      // FSRS 影子：仅供对照，四轮计划与打卡口径不受影响。
      fsrs,
      fsrsDue: { count: fsrs.dueCount, items: fsrs.dueItems },
      fsrsSuggestedKps: fsrs.suggestedKps,
      canGenerateAny: todayPlan.some((item) => item.canGenerate)
    };
  }

  function clearAll() {
    const plans = db.prepare("SELECT id, course_id FROM review_plan WHERE status = 'active'").all();
    if (!plans.length) return { ok: true, cleared: 0 };
    const ts = nowSec();
    const cleared = tx(() => {
      let n = 0;
      for (const plan of plans) {
        db.prepare("UPDATE review_plan SET status = 'cleared', cleared_at = ?, updated_at = ? WHERE id = ?").run(
          ts,
          ts,
          plan.id
        );
        n += 1;
      }
      const marks = plans.map(() => '?').join(',');
      db.prepare(`DELETE FROM review_round WHERE plan_id IN (${marks})`).run(...plans.map((plan) => plan.id));
      db.prepare(`DELETE FROM review_ai_cache WHERE plan_id IN (${marks})`).run(...plans.map((plan) => plan.id));
      return n;
    });
    log('review', '清空复习计划', { cleared, keep: ['notes', 'checkin', 'weak_points', 'mindmap_files'] });
    return { ok: true, cleared };
  }

  /** 人工改型：五型；保留旧 memory / skill 别名，plan.kind 同步为粗粒度投影。 */
  function setKind({ courseId, kind, formType }) {
    const course = courseRow(Number(courseId));
    if (!course) return { ok: false, message: '课程不存在' };
    const raw = String(formType || kind || '');
    const want = isFormType(raw) ? raw : formFromLegacyKind(raw);
    if (!want) return { ok: false, message: '未知课程形态' };
    const form = saveManualForm(course, want);
    return {
      ok: true,
      kind: coarseKindOf(want),
      formType: want,
      formLabel: FORM_TYPE_LABELS[want] || want,
      form: mapForm(form)
    };
  }

  function pause({ taskId }) {
    const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
    if (!task) return { ok: false, message: '任务不存在' };
    const ts = nowSec();
    db.prepare('UPDATE review_round SET current_task_id = ?, updated_at = ? WHERE id = ?').run(
      task.id,
      ts,
      task.round_id
    );
    if (task.status === 'pending') {
      db.prepare("UPDATE review_task SET status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?")
        .run(ts, ts, task.id);
    }
    return { ok: true, taskId: Number(task.id), roundId: Number(task.round_id) };
  }

  function complete({ taskId, today = dateKeyOf() }) {
    return completeTask(Number(taskId), today);
  }

  return {
    bootstrap,
    startRound,
    taskGet,
    answerSubmit: submitAnswer,
    clueSubmit: submitClue,
    inferGet: ({ taskId }) => inferBoard(Number(taskId)),
    inferCombine,
    inferHint,
    inferSource,
    pause,
    taskComplete: complete,
    feynmanStart: async ({ taskId }) => {
      const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
      if (!task) return { ok: false, message: '任务不存在' };
      const state = await ensureFeynman(task);
      return { ok: true, threadId: state.thread.id, messages: state.messages, maxTurns: FEYNMAN_MAX_TURNS };
    },
    feynmanMessage,
    feynmanFinish,
    mindmapGet: async ({ taskId }) => {
      const task = db.prepare('SELECT * FROM review_task WHERE id = ?').get(Number(taskId));
      if (!task) return { ok: false, message: '任务不存在' };
      const map = await ensureMindmap(task);
      return { ok: true, mindmap: map.mindmap, path: map.path };
    },
    clearAll,
    setKind,
    syncEnrollment,
    codeLangGenerate
  };
}
