/**
 * FSRS 复习排程：纯本地纯函数，不联网、不调用模型。
 *
 * 口径（docs/截图去重-系列标识-周报与FSRS-方案.md §4）：
 * - 版本固定 FSRS-4.5（17 个权重），权重从 fsrs_param 读，缺失/损坏时用本文件默认值；
 * - 评分 1–4：1 重来 / 2 困难 / 3 良好 / 4 容易；
 * - 记忆状态 (stability, difficulty)，到期由目标保留率反推间隔；
 * - 第一版只做影子模式：本模块只被 review.mjs 的后台影子链路调用，
 *   四轮排班、打卡、清理与用户可见行为完全不受影响。
 *
 * 纪律：schedule/preview 不读系统时间，now 由调用方传入，同一输入必得同一输出。
 */

export const FSRS_VERSION = 'fsrs-4.5';

/** FSRS-4.5 默认权重（w[0..16]），顺序与 py-fsrs 4.5 一致。 */
export const DEFAULT_PARAMS = Object.freeze([
  0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246,
  1.587, 0.2272, 2.8755
]);

/** 遗忘曲线常数：R(t,S) = (1 + FACTOR * t / S) ^ DECAY */
export const FACTOR = 19 / 81;
export const DECAY = -0.5;

/** 目标保留率：与 FSRS 默认一致，0.9 */
export const DESIRED_RETENTION = 0.9;

/** 评分口径：1 重来 / 2 困难 / 3 良好 / 4 容易 */
export const RATINGS = Object.freeze({ AGAIN: 1, HARD: 2, GOOD: 3, EASY: 4 });
export const RATING_LABELS = Object.freeze({ 1: '重来', 2: '困难', 3: '良好', 4: '容易' });

export const DAY_SEC = 86400;
/** 同一张卡最短 10 分钟后才可能再次到期，避免“重来”把间隔压到 0 */
export const MIN_INTERVAL_SEC = 600;
/** 最长间隔 100 年，防止损坏权重把 due_at 推到不可表示的时间 */
export const MAX_INTERVAL_DAYS = 36500;

const PARAM_COUNT = DEFAULT_PARAMS.length;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 评分归一到 1–4；非法值按 3（良好）处理，避免脏数据把卡片带偏。 */
export function normalizeRating(rating) {
  const n = Math.round(Number(rating));
  if (!Number.isFinite(n)) return RATINGS.GOOD;
  return clamp(n, RATINGS.AGAIN, RATINGS.EASY);
}

/**
 * 题目得分 → 评分（保守映射）：蒙对不轻易算“容易”。
 * score 为 0–1 的判分结果，缺失时不计分（调用方跳过）。
 */
export function ratingFromScore(score) {
  if (score == null || score === '') return null;
  const n = Number(score);
  if (!Number.isFinite(n)) return null;
  if (n >= 0.9) return RATINGS.EASY;
  if (n >= 0.75) return RATINGS.GOOD;
  if (n >= 0.6) return RATINGS.HARD;
  return RATINGS.AGAIN;
}

/** 只接受 17 个有限数的数组；其余一律退回默认权重 */
export function normalizeParams(params) {
  if (!Array.isArray(params) || params.length !== PARAM_COUNT) return [...DEFAULT_PARAMS];
  const clean = params.map((item) => num(item));
  if (clean.some((item) => item == null)) return [...DEFAULT_PARAMS];
  return clean;
}

/** fsrs_param.params_json → 权重数组；JSON 损坏时用默认值 */
export function parseParamsJson(text) {
  if (!text) return [...DEFAULT_PARAMS];
  try {
    return normalizeParams(JSON.parse(text));
  } catch {
    return [...DEFAULT_PARAMS];
  }
}

/** 首次稳定性 S0(G) = w[G-1] */
export function initialStability(rating, params) {
  const w = normalizeParams(params);
  return Math.max(w[normalizeRating(rating) - 1], 0.1);
}

/** 首次难度 D0(G) = w[4] - exp(w[5] * (G-1)) + 1，clamp 1..10 */
export function initialDifficulty(rating, params) {
  const w = normalizeParams(params);
  const g = normalizeRating(rating);
  return clamp(w[4] - Math.exp(w[5] * (g - 1)) + 1, 1, 10);
}

/** 可提取率 R(t,S) */
export function retrievability(elapsedDays, stability) {
  const s = num(stability);
  const t = num(elapsedDays);
  if (s == null || s <= 0 || t == null || t <= 0) return 1;
  return clamp((1 + FACTOR * (t / s)) ** DECAY, 0, 1);
}

/** 由稳定性与目标保留率反推间隔（天） */
export function intervalDaysFor(stability, retention = DESIRED_RETENTION) {
  const s = num(stability);
  const r = clamp(num(retention) ?? DESIRED_RETENTION, 0.7, 0.99);
  if (s == null || s <= 0) return 0;
  return clamp((s / FACTOR) * (r ** (1 / DECAY) - 1), 0, MAX_INTERVAL_DAYS);
}

/** 难度更新：先按评分线性调整，再向初始难度均值回归 */
function nextDifficulty(difficulty, rating, params) {
  const w = normalizeParams(params);
  const d = num(difficulty) ?? initialDifficulty(RATINGS.GOOD, w);
  const g = normalizeRating(rating);
  const next = d - w[6] * (g - 3);
  return clamp(w[7] * w[4] + (1 - w[7]) * next, 1, 10);
}

/** 遗忘后的稳定性：lapse 单独下降，不直接清零 */
function forgetStability(difficulty, stability, r, params) {
  const w = normalizeParams(params);
  return Math.max(
    w[11] * difficulty ** -w[12] * ((stability + 1) ** w[13] - 1) * Math.exp((1 - r) * w[14]),
    0.01
  );
}

/** 成功回忆后的稳定性；困难打折、容易加成 */
function recallStability(difficulty, stability, r, rating, params) {
  const w = normalizeParams(params);
  const g = normalizeRating(rating);
  const hardPenalty = g === RATINGS.HARD ? w[15] : 1;
  const easyBonus = g === RATINGS.EASY ? w[16] : 1;
  return Math.max(
    stability *
      (1 +
        Math.exp(w[8]) *
          (11 - difficulty) *
          stability ** -w[9] *
          (Math.exp((1 - r) * w[10]) - 1) *
          hardPenalty *
          easyBonus),
    0.01
  );
}

/**
 * 计算一次评分后的卡片状态。
 * @param {object} input
 * @param {object} [input.card] review_card 行或其等价对象（可为新卡）
 * @param {number} input.rating 1–4
 * @param {number} input.now epoch 秒
 * @param {number[]} [input.params] 权重，缺省用默认值
 */
export function schedule({ card = null, rating, now, params } = {}) {
  const w = normalizeParams(params);
  const g = normalizeRating(rating);
  const nowSec = Math.floor(num(now) ?? 0);
  const prevStability = num(card?.stability);
  const isNew = prevStability == null || prevStability <= 0 || Number(card?.reps || 0) === 0;

  const lastReview = num(card?.last_review_at);
  const elapsedDays = lastReview == null || lastReview <= 0 ? 0 : Math.max(0, (nowSec - lastReview) / DAY_SEC);
  const difficultyBefore = num(card?.difficulty);

  let stability;
  let difficulty;
  if (isNew) {
    stability = initialStability(g, w);
    difficulty = initialDifficulty(g, w);
  } else {
    const r = retrievability(elapsedDays, prevStability);
    difficulty = nextDifficulty(difficultyBefore, g, w);
    stability =
      g === RATINGS.AGAIN
        ? forgetStability(difficultyBefore ?? difficulty, prevStability, r, w)
        : recallStability(difficultyBefore ?? difficulty, prevStability, r, g, w);
  }

  const intervalDays = intervalDaysFor(stability);
  const intervalSec = Math.max(MIN_INTERVAL_SEC, Math.round(intervalDays * DAY_SEC));
  const dueAt = nowSec + intervalSec;
  const state =
    g === RATINGS.AGAIN
      ? isNew
        ? 'learning'
        : 'relearning'
      : intervalDays >= 1
        ? 'review'
        : 'learning';

  return {
    rating: g,
    state,
    stability: round(stability, 6),
    difficulty: round(difficulty, 6),
    dueAt,
    intervalDays: round(intervalDays, 2),
    scheduledDays: clamp(Math.round(intervalDays), 1, MAX_INTERVAL_DAYS),
    elapsedDays: Math.round(elapsedDays),
    reps: Number(card?.reps || 0) + 1,
    lapses: Number(card?.lapses || 0) + (g === RATINGS.AGAIN ? 1 : 0),
    retrievability: round(retrievability(elapsedDays, prevStability), 4),
    dueBefore: num(card?.due_at)
  };
}

/** 四种评分各自的下次间隔（UI 按钮预览用；不落库） */
export function preview({ card = null, now, params } = {}) {
  const out = {};
  for (const rating of [RATINGS.AGAIN, RATINGS.HARD, RATINGS.GOOD, RATINGS.EASY]) {
    const next = schedule({ card, rating, now, params });
    out[rating] = {
      rating,
      label: RATING_LABELS[rating],
      intervalDays: next.intervalDays,
      dueAt: next.dueAt,
      state: next.state
    };
  }
  return out;
}
