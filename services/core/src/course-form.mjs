/**
 * 课程形态五型判定（课程级，纯本地正则，不调模型）。
 *
 * 信号只取现有数据：标题、字幕、板书 OCR、课件页标题、knowledge_point.points_json，
 * 以及 v20 的 kp_note（讲解 / 例子 / 易错）。没有的字段不假装有：
 * - knowledge_point.steps_json 不存在，步骤比例用 points_json 的动词开头条目代理；
 * - slide.is_code 是死字段，课件代码型只看 title_text；
 * - 代码缺失只降低置信度，不把课程推向记忆型。
 */
import crypto from 'node:crypto';
import { FORM_TYPES } from '@cc/shared';
import { codeLikeOcr } from './pack.mjs';
import { isStepText } from './review-practice.mjs';

export const FORM_LIST = [
  FORM_TYPES.MEMORY,
  FORM_TYPES.CONCEPT,
  FORM_TYPES.DERIVATION,
  FORM_TYPES.PRACTICE,
  FORM_TYPES.CODE
];

const TITLE_RULES = {
  memory: {
    strong: /历史|人物|事件|定义|概览|导读|条文|单词|背诵|名词|时间线|串讲|大事记/,
    weak: /介绍|认识|浅谈|通识/
  },
  concept: {
    strong: /原理|机制|本质|思想|模型|架构|对比|为什么|导论|概述|入门|辨析|区别|概念|理论/,
    weak: /理解|分析|思考|方法/
  },
  derivation: {
    strong: /推导|公式|计算|证明|复杂度|概率|状态转移|例题|数学|微积分|线性代数|统计/,
    weak: /讲解|递推|算法分析|期望|矩阵/
  },
  practice: {
    strong: /实战|部署|配置|安装|使用|工具|命令|环境|排错|搭建|运维|上手|操作|流程/,
    weak: /项目|案例|练习/
  },
  code: {
    strong:
      /代码|编程|实现|算法|数据结构|源码|leetcode|项目|框架|前端|后端|数据库|sql|java|python|c\+\+|javascript|typescript|\bjs\b|\bgo\b|rust|开发|手写|双向广搜|动态规划|递归|链表|二叉树|图论/,
    weak: /接口|函数|类|模块|编译|调试/
  }
};

const CAPS = { code: 12, cli: 8, api: 10, math: 8, causal: 6, def: 10 };

const PATTERNS = {
  code: /代码|函数|变量|数组|指针|递归|循环|遍历|节点|队列|栈|哈希|链表|二叉树|排序|查找|实现|编程|参数|返回值|对象|接口|调用|调试|运行|编译|导入|模块|数据库|SQL|Python|Java|JavaScript|TypeScript|C\+\+|算法|复杂度|动态规划|状态转移|标记|入队|出队/gi,
  codeSymbols: /[{};]|\b[a-zA-Z_$][\w$]*\s*\(/g,
  cli: /\b(?:npm|pnpm|yarn|pip|conda|git|docker|kubectl|mvn|gradle|go|cargo|node|python|java|javac|ssh|curl|wget|make|apt|brew|npx)\b|--[a-z][\w-]*/gi,
  api: /[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\s*\(|\b(?:GET|POST|PUT|DELETE|PATCH)\b|https?:\/\//g,
  math: /公式|推导|证明|概率|矩阵|向量|积分|导数|复杂度|状态转移|递推|期望|方差|O\(|∑|∫|√|≈|≠|≤|≥|→/g,
  causal: /因为|所以|因此|为什么|本质|区别|机制|原理|由于|导致|取决于|对比|换句话说|也就是说/g,
  def: /是指|定义|称为|分为|包括|记住|概念|术语|含义|特点|类型|分类|属于|构成/g
};

const MATH_SYMBOL = /[=≈≠≤≥∑∫√→+\-*/^πΔ]/;
const NOTE_WEIGHT = { detailed: 1, concise: 0.5, seed: 0.5 };

function countOf(text, re) {
  const matches = String(text || '').match(re);
  return matches ? matches.length : 0;
}

/** 每千字命中次数 → 饱和归一化到 0–1，避免长课天然占优 */
function density(text, hits, cap) {
  const chars = String(text || '').length;
  if (!chars) return 0;
  const perK = (hits * 1000) / chars;
  return Math.min(1, perK / cap);
}

/** 按时间均匀抽最多 maxChars 字，避免只取开场白 */
export function sampleTranscriptText(cues = [], maxChars = 20000) {
  const texts = (Array.isArray(cues) ? cues : []).map((cue) => String(cue?.text ?? cue ?? '')).filter(Boolean);
  if (!texts.length) return '';
  const joined = texts.join('\n');
  if (joined.length <= maxChars) return joined;
  const windows = Math.max(1, Math.ceil(maxChars / 240));
  const size = Math.ceil(joined.length / windows);
  const parts = [];
  for (let i = 0; i < windows; i += 1) {
    const start = Math.min(joined.length - 1, Math.floor((i * joined.length) / windows));
    parts.push(joined.slice(start, start + size));
  }
  return parts.join('\n').slice(0, maxChars);
}

function titleScore(title, type) {
  const rule = TITLE_RULES[type];
  if (!title || !rule) return { score: 0, hit: null };
  const strong = rule.strong.exec(title);
  if (strong) return { score: 1, hit: strong[0] };
  const weak = rule.weak.exec(title);
  if (weak) return { score: 0.5, hit: weak[0] };
  return { score: 0, hit: null };
}

function maxOf(values) {
  return values.reduce((max, value) => Math.max(max, Number(value) || 0), 0);
}

function topTwo(scores) {
  const list = FORM_LIST.map((type) => ({ type, score: Number(scores[type]) || 0 })).sort(
    (a, b) => b.score - a.score || FORM_LIST.indexOf(a.type) - FORM_LIST.indexOf(b.type)
  );
  return { top: list[0], second: list[1], list };
}

/**
 * @param {{
 *   title?: string,
 *   transcriptText?: string,
 *   boards?: {ocrText?: string}[],
 *   slides?: {titleText?: string}[],
 *   kps?: {points?: string[], codeText?: string, summary?: string}[],
 *   notes?: {template?: string, exampleKind?: string, explanation?: string, pitfalls?: string[]}[],
 *   hashSeed?: string
 * }} input
 */
export function classifyCourseForm(input = {}) {
  const title = String(input.title || '');
  const transcriptText = String(input.transcriptText || '');
  const boards = Array.isArray(input.boards) ? input.boards : [];
  const slides = Array.isArray(input.slides) ? input.slides : [];
  const kps = Array.isArray(input.kps) ? input.kps : [];
  const notes = Array.isArray(input.notes) ? input.notes : [];

  const dCode = density(
    transcriptText,
    countOf(transcriptText, PATTERNS.code) + countOf(transcriptText, PATTERNS.codeSymbols),
    CAPS.code
  );
  const dCli = density(transcriptText, countOf(transcriptText, PATTERNS.cli), CAPS.cli);
  const dApi = density(transcriptText, countOf(transcriptText, PATTERNS.api), CAPS.api);
  const dMath = density(transcriptText, countOf(transcriptText, PATTERNS.math), CAPS.math);
  const dCausal = density(transcriptText, countOf(transcriptText, PATTERNS.causal), CAPS.causal);
  const dDef = density(transcriptText, countOf(transcriptText, PATTERNS.def), CAPS.def);

  const ocrBoards = boards.filter((board) => String(board?.ocrText || '').trim());
  const bCode = ocrBoards.length
    ? ocrBoards.filter((board) => codeLikeOcr(String(board.ocrText))).length / ocrBoards.length
    : 0;
  // 代码型板书里的 '=' 是赋值，不是数学推导；避免同一块板书同时拉高 b_code 与 b_math。
  const nonCodeBoards = ocrBoards.filter((board) => !codeLikeOcr(String(board.ocrText)));
  const bMath = nonCodeBoards.length
    ? nonCodeBoards.filter((board) => MATH_SYMBOL.test(String(board.ocrText))).length / nonCodeBoards.length
    : 0;

  const textSlides = slides.filter((slide) => String(slide?.titleText || '').trim());
  const sCode = textSlides.length
    ? textSlides.filter((slide) => codeLikeOcr(String(slide.titleText))).length / textSlides.length
    : 0;

  const noteByKp = new Map();
  for (const note of notes) {
    const kpId = Number(note?.kpId);
    if (!kpId) continue;
    const prev = noteByKp.get(kpId);
    const weight = NOTE_WEIGHT[note.template] || 0;
    if (!prev || weight > prev.weight) noteByKp.set(kpId, { note, weight });
  }

  let kCode = 0;
  let kStep = 0;
  let kPitfall = 0;
  let noteCodeCount = 0;
  let stepKpCount = 0;
  for (const kp of kps) {
    const noteHit = noteByKp.get(Number(kp.id));
    const exampleCode = noteHit?.note?.exampleKind === 'code' && noteHit.note?.state !== 'failed';
    if (exampleCode) noteCodeCount += 1;
    const codeWeight = Math.max(
      exampleCode ? noteHit.weight : 0,
      String(kp?.codeText || '').trim() ? 0.5 : 0
    );
    kCode += codeWeight;
    const points = Array.isArray(kp?.points) ? kp.points : [];
    const stepPoints = points.filter((point) => isStepText(point)).length;
    const explanationSteps = noteHit?.note?.explanation
      ? String(noteHit.note.explanation)
          .split(/[；;。！？!?\n]+|→|->/)
          .filter((sentence) => isStepText(sentence)).length
      : 0;
    if (stepPoints >= 3 || explanationSteps >= 3) {
      kStep += 1;
      stepKpCount += 1;
    }
    if (Array.isArray(noteHit?.note?.pitfalls) && noteHit.note.pitfalls.length) kPitfall += 1;
  }
  const kpCount = kps.length;
  const kCodeRatio = kpCount ? kCode / kpCount : 0;
  const kStepRatio = kpCount ? kStep / kpCount : 0;

  const t = {};
  const titleHits = [];
  for (const type of FORM_LIST) {
    const result = titleScore(title, type);
    t[type] = result.score;
    if (result.hit) titleHits.push({ type, hit: result.hit, score: result.score });
  }

  const scores = {
    memory: Number(
      (0.45 * dDef + 0.35 * t.memory + 0.2 * (1 - Math.max(dCode, dMath, dCli))).toFixed(3)
    ),
    concept: Number(
      (
        0.3 * dCausal +
        0.25 * dDef +
        0.2 * t.concept +
        0.15 * kStepRatio +
        0.1 * (1 - Math.max(dCode, dCli))
      ).toFixed(3)
    ),
    derivation: Number((0.45 * dMath + 0.2 * bMath + 0.2 * t.derivation + 0.15 * kStepRatio).toFixed(3)),
    practice: Number((0.4 * dCli + 0.2 * dApi + 0.25 * kStepRatio + 0.15 * t.practice).toFixed(3)),
    code: Number(
      (0.3 * dCode + 0.25 * bCode + 0.1 * sCode + 0.1 * kCodeRatio + 0.25 * t.code).toFixed(3)
    )
  };

  const { top, second } = topTwo(scores);
  const margin = Math.max(0, top.score - second.score);
  const families = [
    maxOf(FORM_LIST.map((type) => t[type])),
    maxOf([dCode, dCli, dApi, dMath, dCausal, dDef]),
    maxOf([bCode, bMath, sCode]),
    maxOf([kCodeRatio, kStepRatio]),
    notes.length ? maxOf([noteCodeCount ? 0.5 : 0, kPitfall ? 0.3 : 0, kStep ? 0.2 : 0]) : 0
  ];
  const familyCount = families.filter((value) => value >= 0.2).length;
  let confidence = 0.45 + 0.3 * Math.min(1, margin / 0.25) + 0.05 * familyCount;
  if (familyCount < 2) confidence = Math.min(confidence, 0.6);
  // 完全没有证据时不能靠「记忆型」的反向项捡漏：直接压到低置信，走概念理解型默认。
  if (familyCount === 0) confidence = Math.min(confidence, 0.5);
  confidence = Math.min(1, Math.max(0, confidence));
  confidence = Math.round(confidence * 100) / 100;

  const lowConfidence = confidence < 0.55;
  const autoPrimary = top.type;
  const primary = lowConfidence ? FORM_TYPES.CONCEPT : autoPrimary;
  const secondary =
    lowConfidence && autoPrimary !== FORM_TYPES.CONCEPT ? autoPrimary : second.type === primary ? null : second.type;

  const signals = [];
  if (titleHits.length) {
    const best = titleHits.slice().sort((a, b) => b.score - a.score)[0];
    signals.push({
      key: 'title',
      text: `标题命中「${best.hit}」`,
      weight: best.score
    });
  }
  if (dCode || dCli || dApi || dMath || dCausal || dDef) {
    const features = [
      ['代码词', dCode],
      ['命令词', dCli],
      ['接口调用', dApi],
      ['数学/复杂度', dMath],
      ['因果/机制', dCausal],
      ['定义/术语', dDef]
    ].sort((a, b) => b[1] - a[1]);
    signals.push({
      key: 'transcript',
      text: `字幕最强信号：${features[0][0]} ${Math.round(features[0][1] * 100)}%`,
      weight: features[0][1]
    });
  }
  if (ocrBoards.length) {
    signals.push({
      key: 'board',
      text: `板书代码型 ${Math.round(bCode * ocrBoards.length)}/${ocrBoards.length} 段`,
      weight: bCode
    });
  }
  if (textSlides.length) {
    signals.push({
      key: 'slide',
      text: `课件代码型 ${Math.round(sCode * textSlides.length)}/${textSlides.length} 页`,
      weight: sCode
    });
  }
  if (kpCount) {
    signals.push({
      key: 'kp',
      text: `步骤型知识点 ${stepKpCount}/${kpCount}`,
      weight: kStepRatio
    });
  }
  if (notes.length) {
    signals.push({
      key: 'note',
      text: `深度笔记代码例子 ${noteCodeCount}/${notes.length} 条`,
      weight: noteCodeCount ? 0.5 : 0
    });
  }
  if (!kCodeRatio) {
    signals.push({
      key: 'code_text',
      text: '未取到可信代码，代码补全将降级为步骤排序或空态',
      weight: 0
    });
  }

  const inputHash = crypto
    .createHash('sha256')
    .update(
      [
        String(input.hashSeed || ''),
        title,
        kpCount,
        notes.length,
        transcriptText.length,
        ocrBoards.length,
        textSlides.length,
        FORM_LIST.map((type) => t[type]).join(',')
      ].join('|')
    )
    .digest('hex')
    .slice(0, 32);

  return {
    primary,
    secondary: secondary || null,
    autoPrimary,
    lowConfidence,
    scores,
    confidence,
    manual: false,
    signals,
    families: {
      title: families[0],
      transcript: families[1],
      board: families[2],
      kp: families[3],
      note: families[4]
    },
    version: 'form-v2',
    inputHash
  };
}

export function isFormType(value) {
  return FORM_LIST.includes(String(value || ''));
}

/** 五型 → 旧界面的粗粒度 kind：记忆/概念 → memory，其余 → skill */
export function coarseKindOf(formType) {
  return formType === FORM_TYPES.MEMORY || formType === FORM_TYPES.CONCEPT ? 'memory' : 'skill';
}

/** 旧人工值（memory/skill）投影成五型；skill 没有更多信息，按实践操作型处理 */
export function formFromLegacyKind(kind) {
  if (kind === 'memory') return FORM_TYPES.MEMORY;
  if (kind === 'skill') return FORM_TYPES.PRACTICE;
  return null;
}

/** 只按标题的冷启动投影：未命中任何强信号时默认概念理解型，不再默认记忆型 */
export function titleOnlyForm(title) {
  const ranked = FORM_LIST.map((type) => ({ type, score: titleScore(String(title || ''), type).score })).sort(
    (a, b) => b.score - a.score || FORM_LIST.indexOf(a.type) - FORM_LIST.indexOf(b.type)
  );
  return ranked[0].score > 0 ? ranked[0].type : FORM_TYPES.CONCEPT;
}
