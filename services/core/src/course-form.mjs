/**
 * 课程形态五型判定（多学科版 form-v3，纯本地规则，不调模型）。
 *
 * 五型按「用户要交付什么」定义，不是学科标签；多学科词库只负责给五型提供学科证据，
 * 避免把理科实验的“参数”、文科的“对象”、数学的“函数”、设计的“模块”误判成代码型。
 *
 * 代码型必须满足其一：
 * - 取到真实代码材料：knowledge_point.code_text、kp_note 的代码例子、代码型板书/课件、
 *   明确的代码语法或至少两条命令/接口调用；
 * - 课程/知识点明确处于编程语境：编程语言、框架、代码/编程/源码等强信号，且没有更强的
 *   非代码学科证据。
 * 单靠“参数、对象、接口、函数、模块、调用、实现、运行、标记”等泛词不再能把卡片判成“码”。
 */
import crypto from 'node:crypto';
import { FORM_TYPES } from '@cc/shared';
import { codeLikeOcr } from './pack.mjs';
import { isStepText } from './review-practice.mjs';

export const COURSE_FORM_VERSION = 'form-v3';

export const FORM_LIST = [
  FORM_TYPES.MEMORY,
  FORM_TYPES.CONCEPT,
  FORM_TYPES.DERIVATION,
  FORM_TYPES.PRACTICE,
  FORM_TYPES.CODE
];

const TITLE_RULES = {
  memory: {
    strong:
      /历史|人物|事件|定义|概览|导读|条文|单词|背诵|名词|时间线|串讲|大事记|古诗|诗词|文言|作家|作品|朝代|流派|法条|合同|词汇|语法|文学|文化|史料|考证/,
    weak: /介绍|认识|浅谈|通识|阅读|鉴赏|识记|默写/
  },
  concept: {
    strong:
      /原理|机制|本质|思想|模型|架构|对比|为什么|导论|概述|入门|辨析|区别|概念|理论|规律|关系|功能|影响|评价|分析|意义/,
    weak: /理解|思考|方法|作用|意义|特点|分类|结构|过程/
  },
  derivation: {
    strong:
      /推导|公式|计算|证明|复杂度|概率|状态转移|例题|数学|微积分|线性代数|统计|导数|微分|积分|矩阵|方程|不等式|数列|几何|极限|定理|极值|最值|单调性|受力|运动|能量|算法初步/,
    weak: /讲解|递推|算法分析|期望|矩阵|运算|求解|物理|化学|反应|函数/
  },
  practice: {
    strong:
      /实战|部署|配置|安装|使用|工具|命令|环境|排错|搭建|运维|上手|操作|流程|实验|测量|滴定|制图|装配|焊接|检测|护理|输液|注射|给药|无菌|消毒|设计|版式|构图|写作|翻译|口语|听力|演奏|绘画|临摹|练习|训练/,
    weak: /项目|案例|步骤|制作|绘制|示范|演练|查体|读数|称量|观察/
  },
  code: {
    strong:
      /代码|编程|源码|编程语言|软件开发|程序设计|程序员|数据结构|算法(?!初步)|leetcode|java|python|c\+\+|javascript|typescript|\bjs\b|\bgo\b|rust|kotlin|swift|php|ruby|sql|html|css|spring|springboot|webmvc|mybatis|hibernate|react|vue|node\.?js|django|flask|mysql|redis|git|docker|linux/i,
    weak: /实现|项目|框架|前端|后端|全栈|开发|手写|接口|函数|模块|编译|调试|递归|动态规划|链表|二叉树|图论|双向广搜|数据库/
  }
};

const CAPS = { code: 12, cli: 8, api: 10, math: 8, causal: 6, def: 10, proc: 8, subject: 10 };
const NOTE_WEIGHT = { detailed: 1, concise: 0.5, seed: 0.5 };

const PATTERNS = {
  /** 明确的编程/计算机词，不包含“参数、对象、函数、模块”等跨学科泛词 */
  codeStrong:
    /代码|编程|源码|编程语言|程序开发|软件工程|代码块|代码片段|函数调用|前端开发|后端开发|全栈开发|数据结构|链表|二叉树|递归|动态规划|leetcode|java|python|javascript|typescript|c\+\+|c#|php|ruby|kotlin|swift|golang|\brust\b|sql|html|css|springboot|spring|webmvc|mybatis|hibernate|react|vue|node\.?js|django|flask|mysql|redis|docker|kubernetes/gi,
  /** 代码相关但跨学科常见的泛词：只有在代码语境成立时才计入代码密度 */
  codeSoft:
    /变量|参数|对象|接口|函数|模块|调用|实现|运行|标记|指针|数组|队列|栈|哈希|排序|查找|遍历|节点|数据库|复杂度|状态转移|入队|出队|编译|调试/gi,
  codeSyntax:
    /function\s+[A-Za-z_$]|def\s+[A-Za-z_]|class\s+[A-Za-z_$]|(?:const|let|var)\s+[A-Za-z_$]|return\s+[^;；\n]{0,80}[;；]|import\s+[\w{*"']|from\s+['"][\w./@-]+['"]|#include\s*[<"]|public\s+static|System\.out|console\.log|for\s*\(|while\s*\(|if\s*\(|SELECT\s+[\s\S]{0,80}\s+FROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|=>/gi,
  codeCall: /[A-Za-z_$][\w$]*\.[\w$]+\s*\(/g,
  codeSymbols: /[{};]|\b[a-zA-Z_$][\w$]*\s*\(/g,
  cli: /(?:^|[\s;|`])(?:npm|pnpm|yarn|pip|conda|git|docker|kubectl|mvn|gradle|go|cargo|node|python|java|javac|ssh|curl|wget|make|apt|brew|npx)\b|(?:^|\s)--[a-z][\w-]*/gi,
  api: /[A-Za-z_$][\w$]*\.[\w$]+\s*\(|\b(?:GET|POST|PUT|DELETE|PATCH)\s+\/[^\s]*/gi,
  math: /公式|推导|证明|概率|矩阵|向量|积分|微分|导数|函数|方程|不等式|数列|极限|几何|代数|定理|性质|单调性|极值|最值|定义域|值域|复数|期望|方差|分布|统计|复杂度|状态转移|递推|O\(|∑|∫|√|≈|≠|≤|≥|→/g,
  causal: /因为|所以|因此|为什么|本质|区别|机制|原理|由于|导致|取决于|对比|换句话说|也就是说/g,
  def: /是指|定义|称为|记住|概念|术语|含义|特点|类型|分类|特征|功能/g,
  procedure:
    /实验|操作|步骤|流程|测量|读数|制备|滴定|观察|记录|绘制|作图|演奏|绘画|临摹|写作|翻译|朗读|背诵|练习|训练|查体|护理|输液|注射|给药|消毒|安装|配置|部署|调试|检测|装配|焊接|制图|清洗|称量|过滤|蒸发|冷却|加热/g
};

/** 多学科词库：仅用于提供学科证据与五型加分，不改变五型标签体系 */
const SUBJECT_RULES = {
  math: {
    label: '数学',
    cap: 10,
    lexicon:
      /数学|高等数学|线性代数|概率论|数理统计|离散数学|微积分|几何|代数|三角|函数|导数|微分|积分|极限|级数|向量|矩阵|行列式|特征值|概率|期望|方差|分布|统计|证明|定理|引理|公式|推导|求解|方程|不等式|数列|复数|解析几何|单调性|极值|最值|计算|算法初步|程序框图|流程图|循环结构|顺序结构|条件结构/gi,
    forms: { derivation: 0.12, concept: 0.04 }
  },
  science: {
    label: '自然科学',
    cap: 10,
    lexicon:
      /物理|化学|生物|地理|天文|地质|气象|气候|季风|洋流|板块|岩石|土壤|生态|海洋|环境|大气|力学|电磁|光学|热学|声学|原子|分子|离子|反应|溶液|酸碱|滴定|氧化还原|试剂|催化剂|指示剂|实验|测量|读数|仪器|显微镜|细胞|基因|遗传|蛋白质|酶|光合作用|呼吸作用|生态系统|神经|免疫|代谢|浓度|温度|电流|电压|电阻|电路|能量|受力|沉淀|气体/gi,
    forms: { concept: 0.08, derivation: 0.07, practice: 0.10 }
  },
  medicine: {
    label: '医学护理',
    cap: 10,
    lexicon:
      /医学|临床|护理|药学|中药|中医|方剂|针灸|推拿|康复|公共卫生|流行病|解剖|生理|病理|药理|诊断|治疗|症状|体征|病因|预防|医嘱|无菌|消毒|输液|注射|给药|剂量|不良反应|禁忌|适应证|血压|心率|血常规|影像|查体|急救|静脉|肌肉|口服|换药|吸氧|手术/gi,
    forms: { memory: 0.09, practice: 0.10, concept: 0.06 }
  },
  humanities: {
    label: '人文',
    cap: 10,
    lexicon:
      /语文|文学|历史|哲学|政治|伦理|逻辑|古代|古诗|文言|诗词|文章|作者|作品|朝代|人物|思想|文化|宗教|美学|阅读|鉴赏|意象|意境|修辞|文本|史料|考古|流派|创作|变法|革命|运动|条约|制度/gi,
    forms: { memory: 0.10, concept: 0.07 }
  },
  social: {
    label: '经管社教',
    cap: 10,
    lexicon:
      /经济|金融|会计|审计|财务|管理|营销|市场|供需|价格|成本|利润|资产|负债|报表|流动比率|资产负债率|教育|教学|课程|评价|心理|认知|人格|情绪|社会|群体|组织|制度|政策|公共管理|财政|税收|贸易|分配|消费|生产|新闻|传播|传媒|媒介|舆论|出版|编辑/gi,
    forms: { concept: 0.10, memory: 0.06, practice: 0.03 }
  },
  law: {
    label: '法学',
    cap: 10,
    lexicon:
      /法律|法学|宪法|民法|刑法|行政法|经济法|商法|诉讼法|法条|合同|权利|义务|责任|诉讼|法治|司法|判例|物权|债权|侵权|婚姻家庭|继承|犯罪|刑罚|法理/gi,
    forms: { memory: 0.10, concept: 0.08, practice: 0.02 }
  },
  language: {
    label: '语言学习',
    cap: 10,
    lexicon:
      /英语|日语|韩语|法语|德语|俄语|西班牙语|外语|单词|词汇|语法|时态|从句|句型|音标|发音|听力|口语|写作|翻译|完形填空|阅读理解|句型转换|词性|短语|读音/gi,
    forms: { memory: 0.10, practice: 0.05 }
  },
  art_design: {
    label: '艺术设计',
    cap: 10,
    lexicon:
      /设计|美术|绘画|音乐|舞蹈|体育|摄影|影视|版式|构图|色彩|配色|字体|排版|视觉|网格|留白|素描|水彩|油画|雕塑|乐理|和声|音程|和弦|调式|曲式|乐谱|视唱|练耳|声乐|器乐|节奏|旋律|镜头|剪辑|动画|书法|篆刻|国画|透视|工业设计|服装设计|视觉传达|平面设计|海报|标志/gi,
    forms: { practice: 0.09, concept: 0.08 }
  },
  engineering: {
    label: '工程技术',
    cap: 10,
    lexicon:
      /机械|电气|电子|通信|自动化|土木|建筑|测绘|水利|交通|车辆|化工|材料|能源|制造|工艺|加工|施工|图纸|制图|CAD|公差|装配|焊接|机床|传感器|控制系统|自动控制|PLC|单片机|模具|检测|荷载|混凝土|数控|车削|铣削|液压|气动|轴承|螺栓|金属|热处理|电工/gi,
    forms: { practice: 0.09, derivation: 0.08, concept: 0.04 }
  }
};

const SUBJECT_LABELS = { code: '计算机/编程', ...Object.fromEntries(Object.entries(SUBJECT_RULES).map(([key, rule]) => [key, rule.label])) };

const CODE_SUBJECT_LEXICON =
  /代码|编程|源码|编程语言|软件开发|程序设计|程序员|数据结构|算法(?!初步)|leetcode|java|python|javascript|typescript|c\+\+|c#|php|ruby|kotlin|swift|golang|\brust\b|sql|html|css|springboot|spring|webmvc|mybatis|hibernate|react|vue|node\.?js|django|flask|mysql|redis|git|docker|linux/gi;

/** 泛化的做法/实验词：只给实践型加分，不参与代码判定 */
const PROCEDURE_TEXT = PATTERNS.procedure;

function countOf(text, re) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const matches = String(text || '').match(new RegExp(re.source, flags));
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
 * 多学科证据：把标题、课程名、字幕与知识点要点合在一起做词库命中，
 * 返回每个学科的 0–1 归一化分数；它只作为证据，不直接把课程映射成学科名。
 */
function subjectScoresOf({ courseTitle, title, transcriptText, kps }) {
  const kpText = (Array.isArray(kps) ? kps : [])
    .map((kp) => (Array.isArray(kp?.points) ? kp.points.join(' ') : ''))
    .join(' ');
  const corpus = [courseTitle, title, transcriptText, kpText].filter(Boolean).join('\n');
  const heading = [courseTitle, title].filter(Boolean).join('\n');
  const out = {};
  if (!corpus.trim()) return out;
  for (const [key, rule] of Object.entries(SUBJECT_RULES)) {
    const hits = countOf(corpus, rule.lexicon);
    if (!hits) continue;
    const titleHits = countOf(heading, rule.lexicon);
    const densityScore = density(corpus, hits, rule.cap || CAPS.subject);
    const titleBoost = titleHits ? Math.min(0.35, 0.2 + 0.05 * Math.min(3, titleHits)) : 0;
    out[key] = Number(Math.min(1, densityScore * 0.7 + Math.min(0.3, hits / 20) + titleBoost).toFixed(3));
  }
  const codeHits = countOf(corpus, CODE_SUBJECT_LEXICON);
  if (codeHits) {
    const codeTitleHits = countOf(heading, CODE_SUBJECT_LEXICON);
    const densityScore = density(corpus, codeHits, CAPS.subject);
    const titleBoost = codeTitleHits ? Math.min(0.35, 0.2 + 0.05 * Math.min(3, codeTitleHits)) : 0;
    out.code = Number(Math.min(1, densityScore * 0.7 + Math.min(0.3, codeHits / 20) + titleBoost).toFixed(3));
  }
  return out;
}

/**
 * @param {{
 *   title?: string,
 *   courseTitle?: string,
 *   transcriptText?: string,
 *   boards?: {ocrText?: string}[],
 *   slides?: {titleText?: string}[],
 *   kps?: {id?: number, points?: string[], codeText?: string, summary?: string}[],
 *   notes?: {kpId?: number, template?: string, exampleKind?: string, explanation?: string, pitfalls?: string[], state?: string}[],
 *   hashSeed?: string
 * }} input
 */
export function classifyCourseForm(input = {}) {
  const title = String(input.title || '');
  const courseTitle = String(input.courseTitle || '');
  const transcriptText = String(input.transcriptText || '');
  const boards = Array.isArray(input.boards) ? input.boards : [];
  const slides = Array.isArray(input.slides) ? input.slides : [];
  const kps = Array.isArray(input.kps) ? input.kps : [];
  const notes = Array.isArray(input.notes) ? input.notes : [];

  const t = {};
  const titleHits = [];
  for (const type of FORM_LIST) {
    const result = titleScore(title, type);
    t[type] = result.score;
    if (result.hit) titleHits.push({ type, hit: result.hit, score: result.score });
  }
  const courseTitleCodeHit = titleScore(courseTitle, 'code').score;

  const ocrBoards = boards.filter((board) => String(board?.ocrText || '').trim());
  const bCode = ocrBoards.length
    ? ocrBoards.filter((board) => codeLikeOcr(String(board.ocrText))).length / ocrBoards.length
    : 0;
  // 代码型板书里的 '=' 是赋值，不是数学推导；避免同一块板书同时拉高 b_code 与 b_math。
  const nonCodeBoards = ocrBoards.filter((board) => !codeLikeOcr(String(board.ocrText)));
  const bMathRaw = nonCodeBoards.length
    ? nonCodeBoards.filter((board) => /[=≈≠≤≥∑∫√→+\-*/^πΔ]/.test(String(board.ocrText))).length / nonCodeBoards.length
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
  let kpCodeCount = 0;
  for (const kp of kps) {
    const noteHit = noteByKp.get(Number(kp.id));
    const exampleCode = noteHit?.note?.exampleKind === 'code' && noteHit.note?.state !== 'failed';
    if (exampleCode) noteCodeCount += 1;
    const hasCode = Boolean(String(kp?.codeText || '').trim());
    if (hasCode) kpCodeCount += 1;
    const codeWeight = Math.max(exampleCode ? noteHit.weight : 0, hasCode ? 0.5 : 0);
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

  const dCli = density(transcriptText, countOf(transcriptText, PATTERNS.cli), CAPS.cli);
  const dApi = density(transcriptText, countOf(transcriptText, PATTERNS.api), CAPS.api);
  const dMath = density(transcriptText, countOf(transcriptText, PATTERNS.math), CAPS.math);
  const dCausal = density(transcriptText, countOf(transcriptText, PATTERNS.causal), CAPS.causal);
  const dDef = density(transcriptText, countOf(transcriptText, PATTERNS.def), CAPS.def);
  const dProc = density(transcriptText, countOf(transcriptText, PROCEDURE_TEXT), CAPS.proc);

  const codeSyntaxHits = countOf(transcriptText, PATTERNS.codeSyntax);
  const codeCallHits = countOf(transcriptText, PATTERNS.codeCall);
  const cliHits = countOf(transcriptText, PATTERNS.cli);
  const actualCodeSources = [];
  if (kpCodeCount) actualCodeSources.push('kp_code');
  if (noteCodeCount) actualCodeSources.push('note_example');
  if (bCode > 0) actualCodeSources.push('board');
  if (sCode > 0) actualCodeSources.push('slide');
  if (codeSyntaxHits || codeCallHits) actualCodeSources.push('syntax');
  if (cliHits >= 2) actualCodeSources.push('cli');
  const hasActualCode = actualCodeSources.length > 0;

  const subjectScores = subjectScoresOf({ courseTitle, title, transcriptText, kps });
  const subjectRanked = Object.entries(subjectScores)
    .map(([id, score]) => ({ id, label: SUBJECT_LABELS[id] || id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const codeSubjectScore = Number(subjectScores.code || 0);
  const topNonCodeSubject = subjectRanked.find((item) => item.id !== 'code') || { id: null, label: '', score: 0 };
  const nonCodeSubjectScore = Number(topNonCodeSubject.score || 0);

  // 只有真实代码材料、明确编程学科（须明显强于非代码学科），或标题强编程词且没有非代码学科时才承认代码语境。
  const codeContextAllowed =
    hasActualCode ||
    (codeSubjectScore >= 0.45 &&
      (nonCodeSubjectScore < 0.2 || codeSubjectScore >= nonCodeSubjectScore + 0.15)) ||
    (t.code >= 1 && courseTitleCodeHit >= 1 && nonCodeSubjectScore < 0.45);
  // 代码语境未成立时，不把 code 当作学科结论展示；否则非代码课程会出现“学科：计算机/编程”的矛盾信号。
  const reportedSubjects = codeContextAllowed ? subjectRanked : subjectRanked.filter((item) => item.id !== 'code');
  const topReportedSubject = reportedSubjects[0] || null;

  const codeStrongHits = countOf(transcriptText, PATTERNS.codeStrong);
  const codeSoftHits = countOf(transcriptText, PATTERNS.codeSoft);
  const codeSymbolHits = countOf(transcriptText, PATTERNS.codeSymbols);
  const codeHitCount =
    codeStrongHits + (codeContextAllowed ? codeSoftHits : 0) + (codeContextAllowed ? codeSymbolHits : 0);
  let dCode = density(transcriptText, codeHitCount, CAPS.code);
  // 非代码语境里，泛词只留极弱的痕迹，不能凭“参数/对象/函数”把代码型顶上来。
  if (!codeContextAllowed) dCode = Math.min(0.15, dCode * 0.15);
  const codePenalty = dCode;
  const bMath = bMathRaw;

  const domainFactor = codeContextAllowed ? 0.25 : 1;
  const scores = {
    memory: Number(
      (0.45 * dDef + 0.35 * t.memory + 0.2 * (1 - Math.max(codePenalty, dMath, dCli))).toFixed(3)
    ),
    concept: Number(
      (
        0.3 * dCausal +
        0.25 * dDef +
        0.2 * t.concept +
        0.15 * kStepRatio +
        0.1 * (1 - Math.max(codePenalty, dCli))
      ).toFixed(3)
    ),
    derivation: Number(
      (0.45 * dMath + 0.2 * bMath + 0.2 * t.derivation + 0.15 * kStepRatio).toFixed(3)
    ),
    practice: Number(
      (
        0.4 * dCli +
        0.2 * dApi +
        0.25 * kStepRatio +
        0.15 * t.practice +
        0.18 * dProc * (codeContextAllowed ? 0.2 : 1)
      ).toFixed(3)
    ),
    code: Number(
      (0.3 * dCode + 0.25 * bCode + 0.1 * sCode + 0.1 * kCodeRatio + 0.25 * t.code).toFixed(3)
    )
  };
  if (!codeContextAllowed) scores.code = 0;

  // 多学科证据给对应形态加分：非代码学科完整生效，代码语境下只做弱修正，避免把算法课翻成纯数学。
  for (const subject of subjectRanked) {
    if (subject.id === 'code' || subject.score < 0.2) continue;
    const rule = SUBJECT_RULES[subject.id];
    if (!rule) continue;
    for (const [form, weight] of Object.entries(rule.forms)) {
      scores[form] = Number(Math.min(1, scores[form] + weight * subject.score * domainFactor).toFixed(3));
    }
  }
  if (codeContextAllowed && codeSubjectScore >= 0.2) {
    const strongCode = hasActualCode || t.code >= 1 || courseTitleCodeHit >= 1;
    scores.code = Number(
      Math.min(1, scores.code + (strongCode ? 0.18 : 0.06) * codeSubjectScore).toFixed(3)
    );
  }

  const { top, second } = topTwo(scores);
  const margin = Math.max(0, top.score - second.score);
  const families = [
    maxOf(FORM_LIST.map((type) => t[type])),
    maxOf([dCode, dCli, dApi, dMath, dCausal, dDef, dProc]),
    maxOf([bCode, bMath, sCode]),
    maxOf([kCodeRatio, kStepRatio]),
    notes.length ? maxOf([noteCodeCount ? 0.5 : 0, kPitfall ? 0.3 : 0, kStep ? 0.2 : 0]) : 0,
    reportedSubjects.length ? reportedSubjects[0].score : 0
  ];
  const familyCount = families.filter((value) => value >= 0.2).length;
  let confidence = 0.45 + 0.3 * Math.min(1, margin / 0.25) + 0.05 * familyCount;
  // 只有一个证据族时，不能判成高置信：必须压到低置信阈值以下，走概念理解型回退。
  if (familyCount < 2) confidence = Math.min(confidence, 0.5);
  if (familyCount === 0) confidence = Math.min(confidence, 0.5);
  confidence = Math.min(1, Math.max(0, confidence));
  confidence = Math.round(confidence * 100) / 100;

  const lowConfidence = confidence < 0.55;
  const autoPrimary = top.type;
  const primary = lowConfidence ? FORM_TYPES.CONCEPT : autoPrimary;
  const secondary =
    lowConfidence && autoPrimary !== FORM_TYPES.CONCEPT ? autoPrimary : second.type === primary ? null : second.type;

  const signals = [];
  if (topReportedSubject && topReportedSubject.score >= 0.2) {
    signals.push({
      key: 'subject',
      text: `学科信号：${topReportedSubject.label} ${Math.round(topReportedSubject.score * 100)}%`,
      weight: topReportedSubject.score
    });
  }
  if (titleHits.length) {
    const best = titleHits.slice().sort((a, b) => b.score - a.score)[0];
    signals.push({
      key: 'title',
      text: `标题命中「${best.hit}」`,
      weight: best.score
    });
  }
  if (dCode || dCli || dApi || dMath || dCausal || dDef || dProc) {
    const features = [
      ['代码词', dCode],
      ['命令词', dCli],
      ['接口调用', dApi],
      ['数学/复杂度', dMath],
      ['因果/机制', dCausal],
      ['定义/术语', dDef],
      ['操作/实验', dProc]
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
        courseTitle,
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
      note: families[4],
      subject: families[5]
    },
    subject: topReportedSubject,
    subjectDomains: reportedSubjects.filter((item) => item.score >= 0.2).slice(0, 3),
    codeEvidence: {
      actual: hasActualCode,
      allowed: codeContextAllowed,
      sources: actualCodeSources
    },
    version: COURSE_FORM_VERSION,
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