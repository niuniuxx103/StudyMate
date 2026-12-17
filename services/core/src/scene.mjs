/**
 * 场景判定（P1 规则版）与授权决策。
 * 设计文档 7.1：粗筛 → 课程特征打分；7.2：阈值与授权语义；7.3：误判成本。
 * 规则版不调模型，输出与模型版保持同一结构，P1 之后可无痛替换第二级。
 */
import crypto from 'node:crypto';

export const RULES_VERSION = 'rules-1';

export const SCENE_DEFAULTS = {
  /** 时长硬门槛：低于该值直接判非课程 */
  minDurationSec: 90,
  /** 高置信阈值：达到即询问 */
  askThreshold: 0.75,
  /** 命中关键词时降到该阈值 */
  keywordThreshold: 0.5,
  /** "本次不再询问" 的抑制时长 */
  suppressMs: 24 * 60 * 60 * 1000
};

const COURSE_KEYWORDS = [
  '课程', '网课', '公开课', '教程', '教学', '讲解', '精讲', '串讲', '导学', '试听', '讲座',
  '第.讲', '第.课', '第.章', '第.节', '课时', '章节',
  '入门', '零基础', '从零', '系统课', '系统学习', '速成', '进阶', '基础', '实战', '全套', '合集', '全集',
  '考研', '期末', '高考', '中考', '专升本', '自考', '四六级', '托福', '雅思', '真题', '考点', '习题',
  '数据结构', '算法', '计算机网络', '操作系统', '编译原理', '数据库', '机器学习', '深度学习', '人工智能',
  '高等数学', '高数', '线性代数', '线代', '概率论', '离散数学', '大学物理', '电路', '数据结构与算法',
  '神经网络', '自然语言处理', 'NLP', 'Transformer', 'seq2seq', '编码器', '解码器', '注意力机制',
  '强化学习', '计算机视觉', '大模型', 'LLM', 'PyTorch', 'TensorFlow', '反向传播', '梯度下降', '损失函数',
  '决策树', '随机森林', '支持向量机', '朴素贝叶斯', '集成学习', '特征工程', '过拟合', '交叉验证',
  '线性回归', '逻辑回归', '聚类', '降维', '数据挖掘', 'sklearn', 'NumPy', 'Pandas', 'Matplotlib',
  '编程', 'Python', 'Java', 'C\\+\\+', 'JavaScript', '前端', '后端', '微服务', 'Linux',
  'lecture', 'course', 'tutorial', 'lesson', 'crash course'
];

const NEGATIVE_KEYWORDS = [
  '游戏', '实况', '通关', '攻略', '解说', '鬼畜', '音乐', 'MV', '翻唱', '舞蹈', '宅舞',
  'vlog', '日常', '探店', '美食', '开箱', '测评', '抽卡', '手办', 'cosplay',
  '电影', '影视', '混剪', '剪辑', '综艺', '电视剧', '番剧', '动画', '搞笑', '沙雕',
  '直播回放', '挑战', '整活', '梗'
];

const EDU_ZONES = ['知识', '教育', '校园学习', '校园', '技术', '计算机技术', '编程', '数学', '英语', '考研', '公开课', '职业职场'];
const FUN_ZONES = ['游戏', '音乐', '影视', '动画', '鬼畜', '舞蹈', '生活', '美食', '时尚', '娱乐', '搞笑'];

// B 站会按浏览器语言把地址重写成带语言前缀的路径（如 /zh-Hans/video/BV…/?p=36），
// 视频页/直播页判定必须兼容这层可选前缀，否则真实页面上会被当成“不是 B 站视频页”。
const BILI_LOCALE_PREFIX = '(?:\\/[A-Za-z]{2,5}(?:-[A-Za-z]{2,4})?)?';
const BILI_VIDEO_PATH = new RegExp(`^${BILI_LOCALE_PREFIX}\\/(video|bangumi\\/play)\\/`);
const LIVE_PATH = new RegExp(`^${BILI_LOCALE_PREFIX}\\/live\\/`);

const COURSE_KEYWORD_RES = COURSE_KEYWORDS.map((k) => new RegExp(k, 'i'));
const NEGATIVE_KEYWORD_RES = NEGATIVE_KEYWORDS.map((k) => new RegExp(k, 'i'));

export function normalizeUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ''));
    // 分 P 序号是同一 BV 不同集的区分依据，不能丢（?p=47 → 保留）
    const p = Number(url.searchParams.get('p') || 0);
    const pageSuffix = Number.isFinite(p) && p > 1 ? `?p=${Math.floor(p)}` : '';
    const bv = url.pathname.match(/\/(BV[0-9A-Za-z]+)/);
    if (bv) return `${url.origin}/video/${bv[1]}${pageSuffix}`;
    const av = url.pathname.match(/\/(av\d+)/i);
    if (av) return `${url.origin}/video/${av[1].toLowerCase()}${pageSuffix}`;
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(rawUrl || '');
  }
}

/** 课程指纹：sha256(platform|normalized_url|title)，与设计文档 13.1 一致 */
export function fingerprintOf(page) {
  const platform = page && page.platform === 'bilibili_desktop' ? 'bilibili_desktop' : 'bilibili';
  const key = `${platform}|${normalizeUrl(page.url)}|${String(page.title || '').trim()}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}

function matchKeywords(text, regexps) {
  const hits = [];
  for (const re of regexps) {
    const m = text.match(re);
    if (m) hits.push(m[0]);
  }
  return hits;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 场景判定
 * @returns {{
 *   candidate:boolean, verdict:'course'|'course_weak'|'not_course'|'uncertain',
 *   confidence:number, reason:string, signals:string[], fingerprint:string,
 *   courseKey:string|null, title:string, normalizedUrl:string, rulesVersion:string
 * }}
 */
export function judgeScene(page, options = {}) {
  const opts = { ...SCENE_DEFAULTS, ...options };
  const url = normalizeUrl(page && page.url);
  const title = String((page && page.title) || '');
  const zone = String((page && page.zone) || '');
  const durationSec = Number((page && page.duration) || 0);
  const fingerprint = fingerprintOf(page);

  const signals = [];
  let score = 0.08;

  const isBili = /(^|\.)bilibili\.com$/.test(safeHost(page && page.url)) || /(^|\.)b23\.tv$/.test(safeHost(page && page.url));
  const path = safePath(page && page.url);
  const live = LIVE_PATH.test(path) || /直播中/.test(title);

  if (!isBili || !BILI_VIDEO_PATH.test(path)) {
    return {
      candidate: false,
      verdict: 'not_course',
      confidence: 0,
      reason: isBili ? '不是 B 站视频页' : '不在支持的站点',
      signals: [isBili ? 'path-not-video' : 'host-unsupported'],
      fingerprint,
      courseKey: null,
      title,
      normalizedUrl: url,
      rulesVersion: RULES_VERSION
    };
  }
  if (live) {
    return {
      candidate: false,
      verdict: 'not_course',
      confidence: 0,
      reason: '直播不在 P1 采集范围',
      signals: ['live'],
      fingerprint,
      courseKey: null,
      title,
      normalizedUrl: url,
      rulesVersion: RULES_VERSION
    };
  }

  if (durationSec < opts.minDurationSec) {
    signals.push('duration-short');
    return {
      candidate: false,
      verdict: 'not_course',
      confidence: 0.05,
      reason: `时长 ${Math.round(durationSec)}s 低于 ${opts.minDurationSec}s`,
      signals,
      fingerprint,
      courseKey: null,
      title,
      normalizedUrl: url,
      rulesVersion: RULES_VERSION
    };
  }

  if (durationSec >= 600) {
    score += 0.25;
    signals.push('duration>=10min');
  } else {
    signals.push('duration>=90s');
  }
  if (durationSec >= 1800) {
    score += 0.1;
    signals.push('duration>=30min');
  }

  // 关键词匹配前去掉分集序号前缀（"036-配合…" → "配合…"）；《合集》《全集》这类不含数字前缀的标题不受影响
  const titleForMatch = title.replace(/^\s*0*[0-9]{1,3}\s*[-_.、．]\s*(?=\S)/, '');
  const keywordHits = matchKeywords(titleForMatch, COURSE_KEYWORD_RES);
  if (keywordHits.length) {
    score += Math.min(0.45, 0.18 * keywordHits.length);
    signals.push(`keyword:${keywordHits.slice(0, 3).join('/')}`);
  }

  // 多分 P 视频通常是系列课；单个视频不计分。扩展没解析到 parts 时用 URL 的 ?p= 兜底
  const parts = Number((page && page.parts) || 0);
  let urlP = 0;
  try {
    urlP = Number(new URL(String((page && page.url) || '')).searchParams.get('p') || 0) || 0;
  } catch {
    urlP = 0;
  }
  const multiPart = parts > 1 || urlP > 1;
  if (parts > 1) {
    score += 0.12;
    signals.push(`parts:${parts}`);
  } else if (urlP > 1) {
    score += 0.12;
    signals.push(`url-p:${Math.floor(urlP)}`);
  }

  const negativeHits = matchKeywords(titleForMatch, NEGATIVE_KEYWORD_RES);
  if (negativeHits.length) {
    score -= Math.min(0.6, 0.3 * negativeHits.length);
    signals.push(`negative:${negativeHits.slice(0, 3).join('/')}`);
  }

  let funZone = false;
  if (zone) {
    if (EDU_ZONES.some((z) => zone.includes(z))) {
      score += 0.25;
      signals.push(`zone-edu:${zone}`);
    } else if (FUN_ZONES.some((z) => zone.includes(z))) {
      score -= 0.35;
      funZone = true;
      signals.push(`zone-fun:${zone}`);
    }
  }

  const confidence = Math.round(clamp(score, 0.02, 0.98) * 100) / 100;
  const hasKeyword = keywordHits.length > 0;
  let verdict = 'uncertain';
  let candidate = false;
  let reason = '课程特征不足';

  if (confidence >= opts.askThreshold) {
    verdict = 'course';
    candidate = true;
    reason = keywordHits.length ? `命中课程特征「${keywordHits[0]}」` : '时长与分区符合课程特征';
  } else if (confidence >= opts.keywordThreshold && hasKeyword) {
    verdict = 'course_weak';
    candidate = true;
    reason = `置信度中等，但命中「${keywordHits[0]}」`;
  } else if (confidence < opts.keywordThreshold) {
    verdict = 'not_course';
    reason = negativeHits.length ? `命中娱乐特征「${negativeHits[0]}」` : '课程特征不足';
  }
  // 多 P 视频（URL 带 ?p=N 或扩展上报 parts>1）且是长视频、无娱乐特征：
  // 分集标题往往不含「课程/入门」等关键词（0.43 < 0.5），按系列分集兜底为候选。
  if (!candidate && !negativeHits.length && !funZone && multiPart && durationSec >= 600) {
    candidate = true;
    verdict = 'course_weak';
    reason = `多 P 视频分集（第 ${Math.floor(parts > 1 ? parts : urlP)} P）`;
    signals.push('multi-part-episode');
  } else if (!candidate && !negativeHits.length && !funZone && opts.knownBvid) {
    // 同一 BV 已有确认过的课程（身份由 identity.mjs/store 判定后传入）：后续分集直接继承候选资格
    candidate = true;
    verdict = 'course_weak';
    reason = '同一视频已确认课程的后续分集';
    signals.push('known-bvid');
  }

  return {
    candidate,
    verdict,
    confidence,
    reason,
    signals,
    fingerprint,
    courseKey: candidate ? fingerprint : null,
    title,
    normalizedUrl: url,
    rulesVersion: RULES_VERSION
  };
}

function safeHost(url) {
  try {
    return new URL(String(url || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function safePath(url) {
  try {
    return new URL(String(url || '')).pathname;
  } catch {
    return '';
  }
}

/**
 * 授权决策：结合课程策略、抑制时间与本次会话状态。
 * @returns {{state:'allowed'|'denied'|'suppressed'|'unknown', source:string, suppressUntil:number|null}}
 */
export function decideConsent({ autoPolicy = 'ask', suppressUntil = null, sessionActive = false, dismissedAt = null }, now = Date.now()) {
  if (sessionActive) return { state: 'allowed', source: 'session', suppressUntil: suppressUntil || null };
  if (autoPolicy === 'always') return { state: 'allowed', source: 'auto_policy', suppressUntil: suppressUntil || null };
  if (autoPolicy === 'never') return { state: 'denied', source: 'auto_policy', suppressUntil: suppressUntil || null };
  if (suppressUntil && suppressUntil > now) {
    return { state: 'suppressed', source: 'suppress_until', suppressUntil };
  }
  if (dismissedAt) return { state: 'denied', source: 'session_dismiss', suppressUntil: suppressUntil || null };
  return { state: 'unknown', source: 'policy_ask', suppressUntil: suppressUntil || null };
}
