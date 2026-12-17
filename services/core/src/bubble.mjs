/**
 * 桌宠气泡生成（话痨模式）。
 * 铁律：
 * - 内容型只能用 active 知识点 ±60s 字幕窗口内的材料，输出必须带 kpId 与时间点；
 *   任一项校验失败直接丢弃（VALIDATION_DROPPED），绝不降级成自由发挥。
 * - 元话型只能使用系统查出的 facts，模型只负责措辞，不得编造学习记录。
 * - 复习到期由复习计划产物 generated_at + D+1/D+3/D+7 推算，锚点来源必须可回溯。
 *
 * 反重复（与 AI 对话的「上下文提示词 + RAG」同一思路）：
 * - 后端维护最近气泡历史（文本 + 角度 + 时间），同时接收渲染端传来的 recentTexts；
 * - 生成前按「角度冷却」筛掉刚说过的角度，作为 allowedAngles 注入提示词，模型只能在这些角度里选；
 * - 生成后做文本相似度校验，和最近气泡太像就换角度重试一次，仍重复直接丢弃；
 * - rest（久坐提醒）、复习提醒等角度有硬冷却，避免「学了多久该休息」反复出现。
 *
 * 专业层与情绪层（按天配额 + 状态落盘）：
 * - joke：从精选笑话库挑一条原文，低频出现，不用模型现编；
 * - enrich：上课时围绕当前知识点做一句材料外的扩展/趋势补充，必须提到知识点关键词；
 * - importance：依据当前知识点的讲解时长、要点数量给一句分量提醒，level 必须是枚举值；
 * - recall：没在上课时跨课程挑一个 3 天内没提过的旧知识点，提醒回顾。
 * 配额/已用笑话/已回顾知识点写入 bubble-state.json（失败降级内存态，14 天自动清理）。
 */
import fs from 'node:fs';
import path from 'node:path';

const REVIEW_OFFSETS = [1, 3, 7];
const WINDOW_MS = 60000;
const MAX_TEXT = 60;
/** 后端保留多少条近期气泡用于去重 */
const HISTORY_LIMIT = 16;
/** 提示词里最多列几条 recent，避免上下文过长 */
const PROMPT_RECENT_LIMIT = 6;
/** 视为重复的相似度阈值（bigram Jaccard + 同开头加权） */
const DUPLICATE_THRESHOLD = 0.62;
const MAX_ATTEMPTS = 2;

/** 新增角度的每日上限：到量后当天不再出现在 allowedAngles 里 */
const DAILY_QUOTA = { joke: 3, recall: 4, enrich: 6, importance: 4 };
/** 状态文件只保留 14 天，避免无限增长 */
const STATE_RETENTION_MS = 14 * 86400000;
/** 同一个知识点 3 天内不重复拿来做「回顾」 */
const RECALL_DEDUPE_MS = 3 * 86400000;
/** 同一条笑话 7 天内不重复 */
const JOKE_DEDUPE_MS = 7 * 86400000;
const JOKE_MAX = 50;
/** 各角度文案长度上限；提示词写 26 字，这里只做兜底，不误杀自然表达 */
const ANGLE_MAX_TEXT = { joke: JOKE_MAX, enrich: 55, importance: 46, recall: 46, weekly: 46, default: 46 };
const IMPORTANCE_LEVELS = new Set(['must', 'focus', 'normal', 'optional']);

/**
 * 精选短笑话：由后端直接选定原文，模型只负责挑 id，避免它现场编一个不好笑的。
 * 全部不带阿拉伯数字，防止触发数字校验。
 */
const JOKE_LIBRARY = [
  { id: 'j01', text: '问：为什么代码能跑？答：因为它不敢停下来。' },
  { id: 'j02', text: '今天的知识：进脑子了，但只进了个门。' },
  { id: 'j03', text: '学习像烧水，火太小就一直温吞。' },
  { id: 'j04', text: '问：笔记最怕什么？答：主人只看不复习。' },
  { id: 'j05', text: '脑子说懂了，手说：你来写。' },
  { id: 'j06', text: '注意力出门散步了，记得喊它回来。' },
  { id: 'j07', text: '看点书吧，至少书不会嫌你慢。' },
  { id: 'j08', text: '今天的努力，未来会假装没看见，但真的有用。' },
  { id: 'j09', text: '问：拖延症什么时候治？答：明天。' },
  { id: 'j10', text: '错题不是敌人，是来提醒你的老朋友。' },
  { id: 'j11', text: '学一会儿歇一会儿，主打一个循环。' },
  { id: 'j12', text: '别怕慢，怕的是原地刷手机。' }
];

/** 各角度的硬冷却：同角度在冷却期内不再出现 */
const ANGLE_COOLDOWN_MS = {
  rest: 45 * 60_000,
  progress: 10 * 60_000,
  kp: 5 * 60_000,
  review: 3 * 60 * 60_000,
  review_plan: 3 * 60 * 60_000,
  plan: 30 * 60_000,
  notes: 30 * 60_000,
  deck: 30 * 60_000,
  time: 60 * 60_000,
  idle: 4 * 60_000,
  encourage: 8 * 60_000,
  joke: 90 * 60_000,
  recall: 90 * 60_000,
  enrich: 12 * 60_000,
  importance: 20 * 60_000,
  // 周报一句：一周最多一次，避免变成打卡播报
  weekly: 7 * 86400_000
};
/** 这些角度命中冷却就直接丢弃，交给渲染端本地语料兜底 */
const HARD_ANGLES = new Set([
  'rest',
  'progress',
  'kp',
  'review',
  'review_plan',
  'plan',
  'notes',
  'time',
  'joke',
  'recall',
  'enrich',
  'importance',
  'weekly'
]);

/** 文案关键词 → 角度。顺序有意义：rest 最先命中，避免「学了 30 分钟」被当成进度 */
const ANGLE_RULES = [
  ['weekly', /本周|这周|这一周|上周|一周(?:里|内)?/],
  ['rest', /休息|歇一?会|歇歇|眼睛|喝水|起身|站起来|起来(?:活动|走|动|歇)|久坐|肩膀|放松|活动一下|走两步|走两圈|动一动|伸个?懒腰/],
  ['review_plan', /复习计划/],
  ['recall', /还记得|忘了没|上次|之前那|以前学|学过的|回顾一下|翻回去|再想想/],
  ['review', /复习|回顾|自测|间隔|第[一二三123]遍|该重看/],
  ['importance', /重点|必考|核心|关键|主要掌握|要掌握|了解即可|次要|常考/],
  ['enrich', /延伸|扩展|补充|背景|趋势|前沿|换个角度|再往深|连起来/],
  ['kp', /知识点|讲到|这段|记下|归档|板书|「[^」]+」/],
  ['plan', /学习计划|分[两三三四]次|计划里|安排到/],
  ['notes', /资料包|笔记|文档|整理成/],
  ['deck', /课件|幻灯片|幻灯片/],
  ['progress', /进度|看了|学到|还剩|完成|百分之|%/],
  ['time', /早上|上午|中午|下午|晚上|深夜|周末|今天/],
  ['encourage', /加油|慢(慢)?来|别急|听懂|坚持|开头/]
];

import { BRAND } from './brand.mjs';

const CONTENT_SYSTEM = `你是桌宠"${BRAND}"。只根据给定材料说一句不超过28个汉字的旁白。
规则：
1. 只能使用材料中出现的内容，不得补充材料外的结论、数字、例子或学习记录。
2. 必须输出 JSON：{"kind":"content","kpId":<给定id>,"startMs":<材料内时间>,"endMs":<材料内时间>,"text":"..."}
3. startMs/endMs 必须落在材料字幕的时间范围内，且 endMs 大于 startMs。
4. 材料不足以支撑一句自然的话时，输出 {"skip":true}。
5. 不使用"你刚刚学过/你已经掌握"等未经证实的表述。
6. 像路过随口一提，不要复述字幕原句；同一句式不要连着用。`;

const META_SYSTEM = `你是桌宠"${BRAND}"，坐在学生书桌边陪学。现在要冒一句气泡，不超过26个汉字（joke 可放宽到40字），像真人顺口一提，不是打卡播报。

输出严格 JSON：
{"kind":"meta","angle":"<allowedAngles 里的一个>","text":"...","factsUsed":["progress.percent"],"jokeId":"<angle=joke 时必填>","level":"<angle=importance 时必填 must|focus|normal|optional>"}

【硬规则】
1. 事实只能来自 facts：数字、进度、时长、复习状态、回忆对象的年龄都必须能在 facts 里找到；文案里出现的每个数字都要来自 facts。
2. angle 必须从 allowedAngles 里选，并按该角度说话：
   - rest：坐得有点久了，轻提醒起身/看远处/喝水，不要报时长；
   - progress：只说当前进度，不预测剩余时间；
   - kp：回扣最近一个知识点，不要展开课程内容；
   - review：只有 review.status 为 due/overdue 才能说到期；scheduled 只能说计划已就绪、还没到点；
   - plan/notes：资料已生成，提醒可以翻看；
   - idle：没在看课，做一句轻量启动建议或闲聊；
   - time：按时段（早上/深夜等）说一句；
   - encourage：泛鼓励，别喊口号；
   - joke：从 jokes 里挑一条，jokeId 填它的 id，text 原样照抄；不要改写、不要加学习建议，也别连着开两次玩笑；
   - enrich：围着 kps.current 补充一句材料之外的背景或近年趋势，帮学生把概念连起来；只能泛化描述，不得编造年份、版本号、论文名、产品名或材料外的具体数字；
   - importance：依据 kps.current.talkMin、pointsCount 等课程内信号，判断这个点的分量（level=must/focus/normal/optional），一句话说明值不值得多花时间；不要编造考试大纲或考频；
   - recall：idle 时才可以，用 recall.kpTitle 里的关键词轻轻提醒回顾以前学过的内容；不要报具体日期，除非 recall.ageDays 存在；
   - weekly：只有 facts.weekly 存在时才可以，用一句话概括本周学习（学习天数、时长、打卡天数里挑一个说），不评价效果、不预测下周、不列清单。
3. recent 是刚说过的气泡：意思相同、句式相同、关键词相同都算重复，必须换角度和说法。
4. 不要每句都用"你已经/该/记得/别"开头；不要连续感叹；一次只讲一件事。
5. intent=idle 时不要提进度、知识点、复习到期；factsUsed 允许为空。
6. 宁可朴素也不许编造；facts 撑不起这个角度就换 allowedAngles 里的另一个。`;

const REPEAT_RULE = `
【重试】上一版和 recent 太像了。换一个完全不同的角度（仍在 allowedAngles 里），换新的开头和意象，禁止复用上一版的任何短语。`;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function startOfLocalDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function ymd(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 复习到期纯函数。
 * 锚点只来自复习计划产物的 generated_at（秒 -> 毫秒）。
 * @returns {{status:string, anchorSource:string, anchorAt?:number, dueN?:number,
 *   dueDate?:string, nextDueN?:number, nextDueOffset?:number,
 *   nextDueDate?:string, overdueDays?:number}}
 */
export function computeReviewDue({ now = Date.now(), generatedAt = 0, exists = true, stale = false } = {}) {
  if (!exists) return { status: 'missing', anchorSource: 'artifact-missing' };
  const at = Number(generatedAt) || 0;
  if (!Number.isFinite(at) || at <= 0 || at > now + 86400000 || at < now - 5 * 365 * 86400000) {
    return { status: 'invalid', anchorSource: 'artifact-invalid' };
  }
  if (stale) return { status: 'stale', anchorSource: 'artifact-stale', anchorAt: at };

  const anchorDay = startOfLocalDay(at);
  const today = startOfLocalDay(now);
  const days = Math.round((today - anchorDay) / 86400000);
  const anchor = { anchorAt: at, anchorSource: 'artifact.generated_at' };

  const hitIndex = REVIEW_OFFSETS.findIndex((offset) => days === offset);
  if (hitIndex >= 0) {
    return { status: 'due', dueN: hitIndex + 1, dueDate: ymd(anchorDay + REVIEW_OFFSETS[hitIndex] * 86400000), ...anchor };
  }
  if (days < 0) {
    // 生成时间落在未来一天内时按 invalid 处理，避免说"今天该复习"
    return { status: 'invalid', anchorSource: 'artifact-invalid' };
  }
  if (days < 7) {
    const nextIndex = REVIEW_OFFSETS.findIndex((offset) => offset > days);
    if (nextIndex >= 0) {
      return {
        status: 'scheduled',
        nextDueN: nextIndex + 1,
        nextDueOffset: REVIEW_OFFSETS[nextIndex],
        nextDueDate: ymd(anchorDay + REVIEW_OFFSETS[nextIndex] * 86400000),
        ...anchor
      };
    }
  }
  // 已过 D+7：按最近一遍（第 3 遍）给可回溯表述
  const lastOffset = REVIEW_OFFSETS[REVIEW_OFFSETS.length - 1];
  return {
    status: 'overdue',
    dueN: REVIEW_OFFSETS.length,
    dueDate: ymd(anchorDay + lastOffset * 86400000),
    overdueDays: days - lastOffset,
    ...anchor
  };
}

/** 提取文案里的数字（含小数），用于校验不得出现 facts/材料外的数字 */
function numbersIn(text) {
  return [...String(text || '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

function sameNumberSet(text, material) {
  const allow = new Set(numbersIn(material));
  return numbersIn(text).every((n) => allow.has(n));
}

function parseJson(raw) {
  let text = String(raw || '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) text = text.slice(start, end + 1);
  return JSON.parse(text);
}

function intersect(aStart, aEnd, bStart, bEnd) {
  return Math.max(aStart, bStart) <= Math.min(aEnd, bEnd);
}

/** 去空白与标点后的规范文本，用于判重 */
function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:：""''“”‘’（）()【】\[\]{}—…~～·]/g, '');
}

function bigrams(text) {
  const s = normalizeText(text);
  const set = new Set();
  if (s.length <= 2) {
    if (s) set.add(s);
    return set;
  }
  for (let i = 0; i + 1 < s.length; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

/** 文案与素材共享多少个 bigram，用于「必须围绕当前知识点」的接地校验 */
function keywordOverlap(text, source) {
  const a = bigrams(text);
  const b = bigrams(source);
  let hit = 0;
  for (const token of a) if (b.has(token)) hit += 1;
  return hit;
}

/** enrich / importance / recall 必须真的提到素材主题，而不是泛泛而谈 */
function mentionsTitle(text, title) {
  const s = normalizeText(title);
  if (!s) return false;
  const t = normalizeText(text);
  if (s.length <= 4) return t.includes(s) || keywordOverlap(text, title) >= 1;
  return keywordOverlap(text, title) >= 2;
}

/** 按当前播放时间找正在讲的知识点；没有命中窗口就取最近的已讲点 */
export function currentKpOf(kps, currentSec) {
  const active = (kps || []).filter((kp) => kp?.state === 'active');
  if (!active.length) return null;
  const ms = Math.max(0, Number(currentSec) || 0) * 1000;
  const inWindow = active.find(
    (kp) => ms >= Number(kp.startMs) - WINDOW_MS && ms <= Number(kp.endMs) + WINDOW_MS
  );
  if (inWindow) return inWindow;
  const before = active.filter((kp) => Number(kp.startMs) <= ms);
  return before[before.length - 1] || active[active.length - 1];
}

/**
 * 气泡行为状态：按天配额 + 已用笑话/已回顾知识点。
 * 有 statePath 时落盘（失败降级为内存态），没有时纯内存，方便单测。
 */
function createStateStore({ filePath = null, log = () => {} } = {}) {
  const fallbackDay = () => ymd(Date.now());
  let state = { version: 1, day: fallbackDay(), counts: {}, recent: [], recalled: [] };
  let warned = false;

  const prune = (now) => {
    const floor = now - STATE_RETENTION_MS;
    state.recent = (state.recent || []).filter((item) => Number(item.at) >= floor).slice(-300);
    state.recalled = (state.recalled || []).filter((item) => Number(item.at) >= floor).slice(-300);
  };

  const rollDay = (now) => {
    const day = ymd(now);
    if (state.day !== day) {
      state.day = day;
      state.counts = {};
    }
  };

  const persist = () => {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, filePath);
    } catch (err) {
      if (!warned) {
        warned = true;
        log('bubble.state.save_fail', { message: String(err?.message || err).slice(0, 160) });
      }
    }
  };

  if (filePath) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        state = {
          version: 1,
          day: typeof raw.day === 'string' ? raw.day : fallbackDay(),
          counts: raw.counts && typeof raw.counts === 'object' ? raw.counts : {},
          recent: Array.isArray(raw.recent) ? raw.recent : [],
          recalled: Array.isArray(raw.recalled) ? raw.recalled : []
        };
        prune(Date.now());
        rollDay(Date.now());
      }
    } catch {
      // 首次运行或文件损坏：保持内存态，下一次成功写入会自动修复
    }
  }

  return {
    quotaLeft(angle, now) {
      const limit = DAILY_QUOTA[angle];
      if (limit == null) return Infinity;
      rollDay(now);
      return Math.max(0, limit - Number(state.counts[angle] || 0));
    },
    recentlyRecalled(courseId, kpId, now) {
      return (state.recalled || []).some(
        (item) =>
          Number(item.courseId) === Number(courseId) &&
          Number(item.kpId) === Number(kpId) &&
          now - Number(item.at || 0) < RECALL_DEDUPE_MS
      );
    },
    usedJokeIds(now) {
      const used = new Set();
      for (const item of state.recent || []) {
        if (item.angle === 'joke' && now - Number(item.at || 0) < JOKE_DEDUPE_MS) {
          used.add(String(item.key || ''));
        }
      }
      return used;
    },
    record(angle, { now = Date.now(), key = null, text = '', courseId = null, kpId = null } = {}) {
      rollDay(now);
      state.counts[angle] = Number(state.counts[angle] || 0) + 1;
      state.recent.push({ angle, key, text: String(text || '').slice(0, 80), at: now });
      if (angle === 'recall') state.recalled.push({ courseId, kpId, at: now });
      prune(now);
      persist();
    },
    snapshot(now = Date.now()) {
      rollDay(now);
      return { day: state.day, counts: { ...state.counts }, recent: state.recent.slice(-20) };
    }
  };
}

/** 从笑话库里挑几条没在 7 天内用过的候选，交给模型选 id */
function pickJokes(stateStore, now, count = 4) {
  const used = stateStore.usedJokeIds(now);
  const fresh = JOKE_LIBRARY.filter((joke) => !used.has(joke.id));
  const pool = (fresh.length >= count ? fresh : JOKE_LIBRARY).slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/** 两条气泡文案的相似度：完全相同 1；再按 bigram Jaccard，同开头额外加权 */
export function textSimilarity(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  for (const token of A) if (B.has(token)) inter += 1;
  const union = A.size + B.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  const sameOpening = na.length >= 4 && nb.length >= 4 && na.slice(0, 6) === nb.slice(0, 6) ? 0.25 : 0;
  return Math.min(1, jaccard + sameOpening);
}

/** 根据文案关键词判断角度；无法判断返回 null */
export function classifyMetaAngle(text) {
  const s = String(text || '');
  for (const [angle, re] of ANGLE_RULES) {
    if (re.test(s)) return angle;
  }
  return null;
}

/**
 * 依据 facts 与最近历史，算出本轮可用的角度。
 * 冷却期内的角度直接不出现，模型没有机会再讲一次「该休息了」。
 */
export function metaAngles(facts, history = [], now = Date.now()) {
  const lastAt = new Map();
  for (const item of history) {
    const angle = item?.angle;
    if (!angle) continue;
    lastAt.set(angle, Math.max(lastAt.get(angle) || 0, Number(item.at) || 0));
  }
  const fresh = (angle) => now - (lastAt.get(angle) || 0) >= (ANGLE_COOLDOWN_MS[angle] || 0);

  const out = [];
  const push = (angle) => {
    if (fresh(angle) && !out.includes(angle)) out.push(angle);
  };
  const f = facts || {};
  const intent = f.intent === 'idle' ? 'idle' : 'progress';
  const review = f.artifacts?.review?.status;
  const slots = f.slots || {};
  if (intent === 'progress') {
    if (Number(f.session?.elapsedMin) >= 20) push('rest');
    if (f.progress?.percent != null) push('progress');
    if (f.kps?.lastTitle) push('kp');
    if (review === 'due' || review === 'overdue') push('review');
    else if (review === 'scheduled') push('review_plan');
    if (f.artifacts?.plan?.exists) push('plan');
    if (f.artifacts?.notes?.exists) push('notes');
    // 上课时的专业层：扩展讲解与知识点分量
    if (f.kps?.current && slots.enrich) push('enrich');
    if (f.kps?.current && slots.importance) push('importance');
    if (slots.joke) push('joke');
  } else {
    // 没在看课时只能说轻量建议/闲聊：不提进度、知识点、复习到期
    push('idle');
    push('time');
    push('encourage');
    // 陪伴层：偶尔回顾以前的知识点、偶尔开个小玩笑
    if (f.recall && slots.recall) push('recall');
    // 周报只在周一首次 idle 由 metaFacts 注入；一周最多一句
    if (f.weekly) push('weekly');
    if (slots.joke) push('joke');
  }
  return out;
}

export function createBubble({ store, pack, llm, weekly = null, statePath = null, log = () => {} }) {
  const stats = {
    generated: 0,
    content: 0,
    meta: 0,
    dropped: 0,
    failed: 0,
    duplicates: 0,
    cooldown: 0,
    angles: {}
  };
  /** 最近气泡：{ text, angle, at, kind }，进程内有效；渲染端还会额外传 recentTexts */
  const history = [];
  /** 配额与已用素材：有 statePath 时跨重启生效 */
  const state = createStateStore({ filePath: statePath, log });

  function remember(entry) {
    history.push(entry);
    while (history.length > HISTORY_LIMIT) history.shift();
  }

  function lastAngleAt(angle, now = Date.now()) {
    let at = 0;
    for (const item of history) if (item.angle === angle) at = Math.max(at, Number(item.at) || 0);
    // 跨重启也守住冷却：已落盘的 recent 同样算数
    for (const item of state.snapshot(now).recent || []) {
      if (item.angle === angle) at = Math.max(at, Number(item.at) || 0);
    }
    return at;
  }

  function recentTextsOf(params) {
    const out = [];
    const push = (value) => {
      const text = String(value || '').trim();
      if (!text) return;
      if (out.some((prev) => textSimilarity(prev, text) >= 0.95)) return;
      out.push(text);
    };
    for (const item of history) push(item.text);
    const sent = Array.isArray(params.recentTexts) ? params.recentTexts : [];
    for (const text of sent.slice(-PROMPT_RECENT_LIMIT * 2)) push(text);
    return out.slice(-PROMPT_RECENT_LIMIT);
  }

  function isDuplicate(text, recent) {
    return recent.some((prev) => textSimilarity(text, prev) >= DUPLICATE_THRESHOLD);
  }

  function artifactFact(courseId, kind) {
    const status = pack?.status ? pack.status(courseId) : null;
    const item = status?.items?.[kind] || null;
    return {
      exists: Boolean(item?.exists),
      updatedAt: item?.generatedAt ? Number(item.generatedAt) * 1000 : null,
      stale: Boolean(item?.stale)
    };
  }

  function reviewFact(courseId, now) {
    const review = artifactFact(courseId, 'review');
    return computeReviewDue({
      now,
      exists: review.exists,
      generatedAt: review.updatedAt || 0,
      stale: review.stale
    });
  }

  /** 跨课程挑一个「以前学过、最近没提过」的知识点，供 idle 时回顾 */
  function pickRecall(params, now) {
    if (typeof store.recentDesktopCourses !== 'function') return null;
    let courses = [];
    try {
      courses = store.recentDesktopCourses(20) || [];
    } catch {
      courses = [];
    }
    const currentCourseId = Number(params.courseId) || 0;
    const pool = [];
    for (const course of courses) {
      const courseId = Number(course?.id);
      if (!courseId) continue;
      let kps = [];
      try {
        kps = store.listKnowledgePoints(courseId) || [];
      } catch {
        kps = [];
      }
      for (const kp of kps) {
        if (kp?.state !== 'active' || !kp.title) continue;
        if (String(kp.summary || '').trim().length < 8) continue;
        if (state.recentlyRecalled(courseId, kp.id, now)) continue;
        const seenAt = Number(course.lastSeenAt) || Number(kp.updatedAt) || 0;
        const ageDays = seenAt > 0 ? Math.max(0, Math.floor((now - seenAt) / 86400000)) : null;
        // 今天刚看的还热乎，不算「以前的知识点」
        if (ageDays != null && ageDays < 1) continue;
        pool.push({
          courseId,
          courseTitle: course.title || null,
          kpId: Number(kp.id),
          kpTitle: kp.title,
          kpSummary: String(kp.summary || '').slice(0, 120),
          ageDays,
          sameCourse: courseId === currentCourseId
        });
      }
    }
    if (!pool.length) return null;
    const fresh = pool.filter((item) => !item.sameCourse);
    const list = fresh.length ? fresh : pool;
    return list[Math.floor(Math.random() * list.length)];
  }

  function drop(reason, detail) {
    stats.dropped += 1;
    log('bubble.gen.drop', { reason, ...detail });
    return { ok: false, code: 'VALIDATION_DROPPED', reason, ...detail };
  }

  function contentMaterial(courseId, kpId) {
    const kps = typeof store.listKnowledgePoints === 'function' ? store.listKnowledgePoints(courseId) || [] : [];
    const kp = kps.find((k) => Number(k.id) === Number(kpId));
    if (!kp) return { error: 'KP_NOT_FOUND', detail: { courseId, kpId } };
    if (kp.state !== 'active') return { error: 'KP_NOT_ACTIVE', detail: { courseId, kpId, state: kp.state } };
    if (typeof store.listTranscript !== 'function') {
      return { error: 'NO_WINDOW', detail: { courseId, kpId, reason: 'transcript-unavailable' } };
    }
    const fromMs = Math.max(0, Number(kp.startMs) - WINDOW_MS);
    const toMs = Number(kp.endMs) + WINDOW_MS;
    const cues = store.listTranscript(courseId, { fromMs, toMs, limit: 80 }) || [];
    if (!cues.length) return { error: 'NO_WINDOW', detail: { courseId, kpId, fromMs, toMs } };
    return { kp, cues, fromMs, toMs };
  }

  async function generateContent({ courseId, kpId, courseTitle }) {
    const material = contentMaterial(courseId, kpId);
    if (material.error) return drop(material.error, material.detail);
    const { kp, cues, fromMs, toMs } = material;

    const payload = {
      courseTitle: courseTitle || null,
      kp: {
        id: kp.id,
        title: kp.title,
        summary: kp.summary,
        points: kp.points,
        startMs: kp.startMs,
        endMs: kp.endMs
      },
      transcript: cues.map((c) => ({ startMs: c.startMs, endMs: c.endMs, text: c.text }))
    };

    let result;
    try {
      result = await llm.jsonChat({
        messages: [
          { role: 'system', content: CONTENT_SYSTEM },
          { role: 'user', content: JSON.stringify(payload) }
        ],
        maxTokens: 320,
        temperature: 0.6,
        timeoutMs: 6000
      });
    } catch (err) {
      stats.failed += 1;
      log('bubble.gen.fail', { kind: 'content', courseId, kpId, code: err?.code || null, message: String(err?.message || err).slice(0, 160) });
      return { ok: false, code: err?.code || 'LLM_FAILED', kind: 'content', kpId };
    }

    let json;
    try {
      json = parseJson(result?.content);
    } catch {
      return drop('BAD_JSON', { courseId, kpId, draft: String(result?.content || '').slice(0, 200) });
    }
    if (json?.skip === true) return drop('MODEL_SKIP', { courseId, kpId });
    if (json?.kind && json.kind !== 'content') return drop('KIND_MISMATCH', { courseId, kpId, got: json.kind });

    const gotKpId = Number(json?.kpId);
    if (gotKpId !== Number(kp.id)) return drop('KP_MISMATCH', { courseId, kpId, gotKpId });

    const startMs = Number(json?.startMs);
    const endMs = Number(json?.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return drop('TIME_INVALID', { courseId, kpId, startMs: json?.startMs, endMs: json?.endMs });
    }
    if (startMs < fromMs || endMs > toMs) {
      return drop('TIME_OUT_OF_WINDOW', { courseId, kpId, startMs, endMs, fromMs, toMs });
    }
    const matchesCue = cues.some((c) => intersect(startMs, endMs, c.startMs, c.endMs));
    if (!matchesCue) return drop('TIME_NO_CUE', { courseId, kpId, startMs, endMs });

    const text = String(json?.text || '').trim();
    if (!text || text.length > MAX_TEXT) return drop('TEXT_INVALID', { courseId, kpId, text: text.slice(0, 100) });

    const materialText = `${kp.title}${kp.summary}${(kp.points || []).join('')}${cues.map((c) => c.text).join('')}`;
    if (!sameNumberSet(text, materialText)) {
      return drop('NUMBER_NOT_IN_MATERIAL', { courseId, kpId, text });
    }

    stats.generated += 1;
    stats.content += 1;
    remember({ text, angle: 'content', at: Date.now(), kind: 'content' });
    log('bubble.gen.ok', {
      kind: 'content',
      courseId,
      kpId,
      startMs,
      endMs,
      text,
      ms: result?.ms,
      attempts: result?.attempts
    });
    return {
      ok: true,
      kind: 'content',
      text,
      kpId: kp.id,
      startMs,
      endMs,
      trace: {
        courseId,
        kpId: kp.id,
        kpTitle: kp.title,
        window: [fromMs, toMs],
        cues: cues.length,
        model: result?.model,
        ms: result?.ms
      }
    };
  }

  function metaFacts(params, now) {
    const courseId = Number(params.courseId);
    const course = courseId && typeof store.getCourseById === 'function' ? store.getCourseById(courseId) : null;
    const kps =
      courseId && typeof store.listKnowledgePoints === 'function' ? store.listKnowledgePoints(courseId) || [] : [];
    const active = kps.filter((k) => k.state === 'active');
    const last = active[active.length - 1] || null;
    const durationSec = Math.max(0, Number(params.durationSec) || Number(course?.totalDurationMs || 0) / 1000);
    const currentSec = Math.max(0, Number(params.currentSec) || 0);
    const percent = durationSec > 0 ? Math.round((currentSec / durationSec) * 100) : null;
    const sessionStartedAt = Number(params.sessionStartedAt) || 0;
    const elapsedMin = sessionStartedAt > 0 ? Math.max(0, Math.round((now - sessionStartedAt) / 60000)) : null;
    const intent = params.intent === 'idle' ? 'idle' : 'progress';
    const current = currentKpOf(active, currentSec);
    const recall = intent === 'idle' ? pickRecall(params, now) : null;
    // 学习周报：只在周一首次 idle 注入；其他时间不出现，避免变成每天播报
    let weeklyFact = null;
    if (intent === 'idle' && new Date(now).getDay() === 1 && typeof weekly?.bubbleFacts === 'function') {
      try {
        weeklyFact = weekly.bubbleFacts(now);
      } catch {
        weeklyFact = null;
      }
    }
    return {
      intent,
      course: { id: courseId || null, title: course?.title || params.courseTitle || null },
      session: { elapsedMin },
      progress: { currentSec: Math.round(currentSec), durationSec: Math.round(durationSec), percent },
      kps: {
        total: active.length,
        lastTitle: last?.title || null,
        lastAt: last?.endMs ?? null,
        current: current
          ? {
              id: Number(current.id),
              title: current.title,
              summary: String(current.summary || '').slice(0, 100),
              pointsCount: Array.isArray(current.points) ? current.points.length : 0,
              talkMin: Math.max(0, Math.round((Number(current.endMs) - Number(current.startMs)) / 60000)),
              startMs: Number(current.startMs),
              endMs: Number(current.endMs)
            }
          : null
      },
      recall: recall
        ? {
            courseId: recall.courseId,
            courseTitle: recall.courseTitle,
            kpId: recall.kpId,
            kpTitle: recall.kpTitle,
            kpSummary: recall.kpSummary,
            ageDays: recall.ageDays
          }
        : null,
      weekly: weeklyFact,
      // 只暴露布尔值，避免模型在文案里念「今天还能说 3 个笑话」
      slots: {
        joke: state.quotaLeft('joke', now) > 0,
        recall: Boolean(recall) && state.quotaLeft('recall', now) > 0,
        enrich: Boolean(current) && state.quotaLeft('enrich', now) > 0,
        importance: Boolean(current) && state.quotaLeft('importance', now) > 0
      },
      artifacts: {
        notes: artifactFact(courseId, 'notes'),
        plan: artifactFact(courseId, 'plan'),
        review: reviewFact(courseId, now),
        deck: artifactFact(courseId, 'deck')
      },
      clock: { hour: new Date(now).getHours(), weekday: new Date(now).getDay() }
    };
  }

  /** 文案角度：优先按关键词判定，其次采用模型自报；都必须是本轮允许角度 */
  function resolveAngle(json, text, allowedAngles) {
    const byJson = typeof json?.angle === 'string' ? json.angle : null;
    // 笑话没有稳定关键词，模型自报优先，避免被文案里的「休息」等词误分类
    if (byJson === 'joke' && allowedAngles.includes('joke')) return 'joke';
    const byText = classifyMetaAngle(text);
    // 文案里带「知识点」引号时容易被泛分类成 kp；模型自报的更具体角度优先
    const specific = new Set(['enrich', 'importance', 'recall']);
    if (byText === 'kp' && byJson && specific.has(byJson) && allowedAngles.includes(byJson)) return byJson;
    if (byText && allowedAngles.includes(byText)) return byText;
    if (byJson && allowedAngles.includes(byJson)) return byJson;
    return null;
  }

  async function generateMeta(params) {
    const now = Date.now();
    const facts = metaFacts(params, now);
    const recent = recentTextsOf(params);
    const allowedAngles = metaAngles(facts, history, now);
    // 周报一句的冷却要跨重启生效：落盘的 recent 也参与判断，避免重启后又播一遍
    if (allowedAngles.includes('weekly') && now - lastAngleAt('weekly', now) < (ANGLE_COOLDOWN_MS.weekly || 0)) {
      allowedAngles.splice(allowedAngles.indexOf('weekly'), 1);
    }
    if (!allowedAngles.length) {
      stats.cooldown += 1;
      return drop('NO_FRESH_ANGLE', { courseId: params.courseId, kind: 'meta', intent: facts.intent });
    }

    const jokes = allowedAngles.includes('joke') ? pickJokes(state, now, 4) : [];
    const userContent = JSON.stringify({
      facts,
      allowedAngles,
      recent,
      jokes: jokes.map(({ id, text }) => ({ id, text }))
    });
    let failure = null;
    let duplicated = false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let result;
      try {
        result = await llm.jsonChat({
          messages: [
            {
              role: 'system',
              content: attempt === 1 ? META_SYSTEM : `${META_SYSTEM}\n${REPEAT_RULE}`
            },
            { role: 'user', content: userContent }
          ],
          maxTokens: 240,
          temperature: Math.min(1, 0.8 + (attempt - 1) * 0.1),
          timeoutMs: 6000
        });
      } catch (err) {
        stats.failed += 1;
        log('bubble.gen.fail', {
          kind: 'meta',
          courseId: params.courseId,
          code: err?.code || null,
          message: String(err?.message || err).slice(0, 160)
        });
        return { ok: false, code: err?.code || 'LLM_FAILED', kind: 'meta' };
      }

      let json;
      try {
        json = parseJson(result?.content);
      } catch {
        failure = {
          reason: 'BAD_JSON',
          detail: { courseId: params.courseId, kind: 'meta', draft: String(result?.content || '').slice(0, 200) }
        };
        break;
      }
      if (json?.skip === true) {
        failure = { reason: 'MODEL_SKIP', detail: { courseId: params.courseId, kind: 'meta' } };
        break;
      }
      const text = String(json?.text || '').trim();
      if (!text || text.length > MAX_TEXT) {
        failure = {
          reason: 'TEXT_INVALID',
          detail: { courseId: params.courseId, kind: 'meta', text: text.slice(0, 100) }
        };
        break;
      }

      const angle = resolveAngle(json, text, allowedAngles);
      if (!angle) {
        failure = {
          reason: 'ANGLE_NOT_ALLOWED',
          detail: { courseId: params.courseId, kind: 'meta', angle: json?.angle || null, text }
        };
        break;
      }

      // 笑话直接用库里的原文，模型只负责挑 id，避免现场编一个不好笑或带数字的
      if (angle === 'joke') {
        const chosen =
          jokes.find((joke) => joke.id === String(json?.jokeId || '')) ||
          jokes.find((joke) => textSimilarity(joke.text, text) >= 0.6) ||
          jokes[0] ||
          null;
        if (!chosen) {
          failure = { reason: 'NO_JOKE_CANDIDATE', detail: { courseId: params.courseId, kind: 'meta' } };
          break;
        }
        const jokeText = chosen.text;
        if (isDuplicate(jokeText, recent)) {
          duplicated = true;
          log('bubble.gen.repeat', { courseId: params.courseId, angle, text: jokeText, attempt });
          continue;
        }
        stats.generated += 1;
        stats.meta += 1;
        stats.angles.joke = (stats.angles.joke || 0) + 1;
        state.record('joke', { now, key: chosen.id, text: jokeText });
        remember({ text: jokeText, angle: 'joke', at: now, kind: 'meta' });
        log('bubble.gen.ok', {
          kind: 'meta',
          courseId: params.courseId,
          text: jokeText,
          angle,
          jokeId: chosen.id,
          modelText: text,
          attempts: attempt,
          ms: result?.ms
        });
        return {
          ok: true,
          kind: 'meta',
          text: jokeText,
          angle: 'joke',
          jokeId: chosen.id,
          factsUsed: [],
          review: facts.artifacts.review,
          trace: { courseId: params.courseId, model: result?.model, ms: result?.ms, attempts: attempt }
        };
      }

      const maxLen = ANGLE_MAX_TEXT[angle] || ANGLE_MAX_TEXT.default;
      if (text.length > maxLen) {
        failure = {
          reason: 'TEXT_TOO_LONG',
          detail: { courseId: params.courseId, kind: 'meta', angle, length: text.length, maxLen, text }
        };
        break;
      }
      if (!sameNumberSet(text, JSON.stringify(facts))) {
        failure = {
          reason: 'NUMBER_NOT_IN_FACTS',
          detail: { courseId: params.courseId, kind: 'meta', text }
        };
        break;
      }

      // 模型自报角度和文案关键词不一致时，以关键词为准；命中硬冷却立即丢弃
      if (HARD_ANGLES.has(angle)) {
        const cooldownMs = ANGLE_COOLDOWN_MS[angle] || 0;
        if (now - lastAngleAt(angle) < cooldownMs) {
          stats.cooldown += 1;
          failure = {
            reason: 'ANGLE_COOLDOWN',
            detail: { courseId: params.courseId, kind: 'meta', angle, text }
          };
          break;
        }
      }

      // 专业层必须有材料接地：扩展/重要度围绕当前知识点，回顾必须提到旧知识点标题
      let level = null;
      if (angle === 'enrich' || angle === 'importance') {
        const kp = facts.kps?.current;
        if (!kp) {
          failure = { reason: 'NO_CURRENT_KP', detail: { courseId: params.courseId, kind: 'meta' } };
          break;
        }
        const material = contentMaterial(Number(params.courseId), kp.id);
        if (material.error) {
          failure = { reason: material.error, detail: material.detail };
          break;
        }
        const sourceText = `${kp.title}${kp.summary || ''}${(material.kp.points || []).join('')}${material.cues
          .map((cue) => cue.text)
          .join('')}`;
        if (!mentionsTitle(text, kp.title) || keywordOverlap(text, sourceText) < 2) {
          failure = {
            reason: 'GROUNDING_WEAK',
            detail: { courseId: params.courseId, kind: 'meta', angle, kpTitle: kp.title, text }
          };
          break;
        }
        if (angle === 'importance') {
          level = String(json?.level || '').trim();
          if (!IMPORTANCE_LEVELS.has(level)) {
            failure = {
              reason: 'LEVEL_INVALID',
              detail: { courseId: params.courseId, kind: 'meta', level: json?.level || null, text }
            };
            break;
          }
        }
      }

      if (angle === 'weekly' && !facts.weekly) {
        failure = { reason: 'NO_WEEKLY_MATERIAL', detail: { courseId: params.courseId, kind: 'meta' } };
        break;
      }

      if (angle === 'recall') {
        const recall = facts.recall;
        if (!recall) {
          failure = { reason: 'NO_RECALL_MATERIAL', detail: { courseId: params.courseId, kind: 'meta' } };
          break;
        }
        if (!mentionsTitle(text, recall.kpTitle) || keywordOverlap(text, `${recall.kpTitle}${recall.kpSummary || ''}`) < 2) {
          failure = {
            reason: 'GROUNDING_WEAK',
            detail: { courseId: params.courseId, kind: 'meta', angle, kpTitle: recall.kpTitle, text }
          };
          break;
        }
      }

      if (isDuplicate(text, recent)) {
        duplicated = true;
        log('bubble.gen.repeat', { courseId: params.courseId, angle, text, attempt });
        continue;
      }

      stats.generated += 1;
      stats.meta += 1;
      stats.angles[angle] = (stats.angles[angle] || 0) + 1;
      state.record(angle, {
        now,
        text,
        courseId: angle === 'recall' ? facts.recall?.courseId : Number(params.courseId) || null,
        kpId: angle === 'recall' ? facts.recall?.kpId : facts.kps?.current?.id
      });
      remember({ text, angle, at: now, kind: 'meta' });
      log('bubble.gen.ok', {
        kind: 'meta',
        courseId: params.courseId,
        text,
        angle,
        level,
        factsUsed: Array.isArray(json?.factsUsed) ? json.factsUsed : [],
        reviewStatus: facts.artifacts.review.status,
        attempts: attempt,
        ms: result?.ms
      });
      return {
        ok: true,
        kind: 'meta',
        text,
        angle,
        level,
        factsUsed: Array.isArray(json?.factsUsed) ? json.factsUsed : [],
        review: facts.artifacts.review,
        trace: { courseId: params.courseId, model: result?.model, ms: result?.ms, attempts: attempt }
      };
    }

    if (duplicated) {
      stats.duplicates += 1;
      return drop('DUPLICATE_TEXT', { courseId: params.courseId, kind: 'meta', recent: recent.slice(-3) });
    }
    return drop(failure?.reason || 'LLM_FAILED', failure?.detail || { courseId: params.courseId, kind: 'meta' });
  }

  async function generate(params = {}) {
    const kind = params.kind === 'meta' ? 'meta' : 'content';
    if (kind === 'content') {
      const courseId = Number(params.courseId);
      const kpId = Number(params.kpId);
      if (!courseId || !kpId) return { ok: false, code: 'BAD_ARGS', message: '缺少 courseId 或 kpId' };
      return generateContent({ courseId, kpId, courseTitle: params.courseTitle });
    }
    return generateMeta(params);
  }

  return {
    generate,
    computeReviewDue,
    stats: () => ({ ...stats, angles: { ...stats.angles } }),
    history: () => history.map((item) => ({ ...item })),
    state: () => state.snapshot()
  };
}
