/**
 * 实践类课程复现题型（P0）：步骤排序与代码补全。
 *
 * 边界（与 docs/实践类课程-复现任务设计.md 一致）：
 * - 绝不执行用户代码；代码补全只做字符串归一化 + 关键 token 必含 + 顺序检查；
 * - 代码素材优先读 kp_note.example_text（example_kind='code'），没有就不硬造；
 * - 步骤素材优先读 kp_note.explanation，其次 knowledge_point.points_json；
 * - 步骤少于 3 条、代码不足 3 个空或代码健全性检查不通过时返回明确空态。
 */
import crypto from 'node:crypto';
import { QUESTION_SUBTYPES } from '@cc/shared';

const MAX_STEP_CHARS = 24;
const MIN_STEPS = 3;
const MAX_STEPS = 6;
const MIN_CLOZE_BLANKS = 3;
const MAX_CLOZE_BLANKS = 5;
const CODE_MIN_LINES = 4;
const CODE_MAX_LINES = 30;

const STEP_VERBS =
  /^(先|然后|接着|最后|首先|其次|再者|再|初始化|遍历|比较|交换|更新|返回|标记|入队|出队|选择|计算|判断|检查|创建|读取|写入|调用|设置|构建|加载|排序|递归|扩展|合并|拆分|统计|输出|输入|定义|声明|分配|释放|移动|复制|删除|插入|查找|压入|弹出|记录|回溯|划分|累加|去重|切分|扫描|定位|连接|启动|停止|保存|提交|校验|解析|转换|映射|过滤|聚合|捕获|抛出|重试|回滚|安装|配置|部署|执行|编译|运行|根据|把|将|用|对|从|向)/;

const ORDINAL_PREFIX =
  /^(?:第[一二三四五六七八九十百0-9]+步[：:、.．\s]*|步骤[一二三四五六七八九十0-9]+[：:、.．\s]*|首先[，,：:]?|然后[，,：:]?|接着[，,：:]?|最后[，,：:]?|其次[，,：:]?|再者[，,：:]?|下一步[，,：:]?|[（(]?\d+[)）][、.．\s]*|\d+[、.．)）]\s*|[①-⑳]\s*|[-*•·]\s*)/;

const CODE_KEYWORD_LINE =
  /\b(function|def|class|for|while|if|else|elif|return|const|let|var|import|from|public|private|protected|static|void|int|float|double|char|string|new|try|catch|throw|switch|case|break|continue|SELECT|FROM|WHERE|JOIN|INSERT|UPDATE|DELETE)\b/i;

const PY_KEYWORD_LINE =
  /\b(def|class|import|from|for|while|if|elif|else|return|print|input|range|len|append|open|with|try|except)\b/;
const C_KEYWORD_LINE =
  /#\s*include|\b(int|void|char|float|double|struct|typedef|return|if|else|for|while|switch|case|printf|scanf|malloc|free|sizeof)\b/;
const JAVA_KEYWORD_LINE =
  /\b(public|private|protected|class|interface|static|void|int|String|boolean|return|if|else|for|while|new|System|out|println)\b/;

/** 语言标记归一化：只认已知语言，未知标记返回 null，交给语法特征判断。 */
const LANGUAGE_LABELS = {
  python: 'Python',
  c: 'C',
  java: 'Java',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  cpp: 'C++',
  sql: 'SQL',
  go: 'Go',
  rust: 'Rust',
  shell: 'Shell'
};

function languageLabelOf(lang) {
  if (!lang || lang === 'unknown') return '通用代码';
  return LANGUAGE_LABELS[lang] || lang;
}

const LANG_ALIASES = {
  python: 'python',
  py: 'python',
  python3: 'python',
  c: 'c',
  java: 'java',
  javascript: 'javascript',
  js: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  cpp: 'cpp',
  'c++': 'cpp',
  sql: 'sql',
  go: 'go',
  rust: 'rust',
  shell: 'shell',
  sh: 'shell',
  bash: 'shell'
};

export function normalizeLanguageTag(tag) {
  const key = textOf(tag)
    .trim()
    .toLowerCase()
    .split(/\s+/)[0]
    .replace(/^language[-_]?/, '');
  return LANG_ALIASES[key] || null;
}

const CODE_LANG_RULES = [
  ['python', /(^|\n)\s*(def\s+\w+\s*\(|class\s+\w+\s*[:(]|import\s+\w+|from\s+\w+\s+import)|print\s*\(/],
  ['java', /\b(public|private|protected)\s+(static\s+)?(void|int|boolean|String|class)\b|System\.(out|err)\./],
  ['typescript', /\b(interface|type)\s+\w+\s*[={]|:\s*(string|number|boolean)\b/],
  ['javascript', /\b(function|const|let|var)\b|=>|console\.log\s*\(/],
  ['c', /#\s*include\s*<(stdio|stdlib|string|math|stdbool|ctype|time)\.h>|\b(printf|scanf)\s*\(|\bint\s+main\s*\(/],
  ['cpp', /#\s*include\s*<(iostream|vector|string|algorithm|map|set)>|\bstd::|\bcout\s*<</],
  ['sql', /\b(SELECT|FROM|WHERE|GROUP\s+BY|ORDER\s+BY|JOIN)\b/i],
  ['go', /\bpackage\s+\w+|\bfunc\s+\w+\s*\(|fmt\./],
  ['rust', /\bfn\s+\w+\s*\(|\blet\s+mut\b|println!\s*\(/],
  ['shell', /(^|\n)\s*(npm|pnpm|yarn|pip|git|docker|kubectl|mvn|gradle|go|cargo|node|python|java|javac|ssh|curl|wget|make|apt|brew|npx)\b/]
];

function textOf(value) {
  return String(value == null ? '' : value).replace(/\r\n/g, '\n');
}

function cleanInline(text, max = MAX_STEP_CHARS) {
  return textOf(text)
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[，,。；;：:、.\s]+|[，,。；;：:、.\s]+$/g, '')
    .slice(0, max)
    .trim();
}

/** 去掉「首先/然后/第一步/1.」等会直接送顺序的序数词 */
export function stripOrdinalPrefix(text) {
  let value = textOf(text).trim();
  for (let i = 0; i < 4; i += 1) {
    const next = value.replace(ORDINAL_PREFIX, '').trim();
    if (next === value) break;
    value = next;
  }
  return value;
}

export function isStepText(text) {
  const value = stripOrdinalPrefix(text);
  if (!value || value.length < 2) return false;
  return STEP_VERBS.test(value) || /→|->/.test(value);
}

function splitSentences(text) {
  return textOf(text)
    .split(/[；;。！？!?\n]+|→|->/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 步骤素材：kp_note.explanation 优先，points_json 兜底。
 * 只保留动作句；不足 3 条时用原始要点补足（标注 points），仍然不足就返回空。
 */
export function stepCandidates({ points = [], explanations = [] } = {}) {
  const out = [];
  const seen = new Set();
  const push = (raw, kind) => {
    const text = cleanInline(stripOrdinalPrefix(raw));
    if (!text || text.length < 2) return;
    const key = text.replace(/[\s，。；、：！？,.;:!?]/g, '').toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ text, kind });
  };

  for (const explanation of explanations) {
    for (const sentence of splitSentences(explanation)) {
      if (isStepText(sentence)) push(sentence, 'explanation');
    }
  }
  const stepLikePoints = [];
  const plainPoints = [];
  for (const point of points) {
    const value = textOf(point).trim();
    if (!value) continue;
    if (isStepText(value)) stepLikePoints.push(value);
    else plainPoints.push(value);
  }
  for (const point of stepLikePoints) push(point, 'points');
  if (out.length < MIN_STEPS) {
    // 要点本身是名词短语时，顺序仍然可能承载课程结构；只在不足 3 条时兜底，
    // 并让题目带「要点顺序」标记，避免被误当成严格操作步骤。
    for (const point of plainPoints) push(point, 'points-plain');
  }
  return out.slice(0, MAX_STEPS);
}

function seededShuffle(list, seed) {
  const arr = [...list];
  let state = (Number(seed) || 1) >>> 0;
  for (let i = arr.length - 1; i > 0; i -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function variantSeedOf(seed, extra = '') {
  const source = `${seed == null ? '' : seed}|${extra}`;
  return Number.parseInt(crypto.createHash('sha1').update(source).digest('hex').slice(0, 8), 16) || 1;
}

export function buildStepOrder({ kpId, kpTitle = '', steps = [], seed = 1, roundNo = 2 } = {}) {
  const clean = [];
  const seen = new Set();
  for (const item of steps) {
    const text = typeof item === 'string' ? item : item?.text;
    const value = cleanInline(stripOrdinalPrefix(text));
    const key = value.replace(/[\s，。；、：！？,.;:!?]/g, '');
    if (!value || key.length < 2 || seen.has(key)) continue;
    seen.add(key);
    clean.push({ text: value, kind: typeof item === 'string' ? 'points' : item.kind || 'points' });
  }
  if (clean.length < MIN_STEPS) {
    return { question: null, reason: 'too_few_steps', count: clean.length };
  }
  const picked = clean.slice(0, MAX_STEPS);
  const variantSeed = variantSeedOf(seed, `step:${kpId}:${roundNo}:${picked.map((s) => s.text).join('|')}`);
  const shuffled = seededShuffle(picked, variantSeed);
  const ids = ['A', 'B', 'C', 'D', 'E', 'F'];
  const display = shuffled.map((item, index) => ({ id: ids[index], text: item.text, kind: item.kind }));
  const idByText = new Map(display.map((item) => [item.text, item.id]));
  const order = picked.map((item) => idByText.get(item.text));
  const correctText = picked.map((item) => item.text);
  return {
    question: {
      kpId: Number(kpId) || null,
      type: 'fill',
      subtype: QUESTION_SUBTYPES.STEP_ORDER,
      stem: `把「${cleanInline(kpTitle, 60)}」的步骤排成正确顺序。`,
      options: [],
      payload: {
        instruction: '拖动或点击步骤排序；不要按序号词猜顺序。',
        steps: display,
        stepCount: display.length
      },
      answer: { order, texts: correctText },
      rubric: { mode: 'adjacent', base: 0.4, pass: 0.8 },
      variantSeed,
      codeLang: null,
      explanation: `正确顺序：${correctText.join(' → ')}`,
      difficulty: roundNo >= 3 ? '进阶' : '基础'
    },
    reason: null,
    count: picked.length
  };
}

function stripStrings(code) {
  return textOf(code)
    .replace(/`[^`]*`/g, '``')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

function balanced(code) {
  const text = stripStrings(code).replace(/\/\/.*$/gm, '').replace(/#.*$/gm, '');
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const stack = [];
  for (const ch of text) {
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0;
}

export function inferCodeLang(code, title = '') {
  for (const [lang, rule] of CODE_LANG_RULES) {
    if (rule.test(code)) return lang;
  }
  const text = `${title}\n${code}`;
  if (/python/i.test(text)) return 'python';
  if (/java\b/i.test(text)) return 'java';
  if (/sql/i.test(text)) return 'sql';
  if (/javascript|typescript|\bjs\b/i.test(text)) return 'javascript';
  return 'unknown';
}

function titleLanguageOf(title) {
  const text = textOf(title);
  if (/python|\bpy\b/i.test(text)) return 'python';
  if (/java(?!script)/i.test(text)) return 'java';
  if (/c\+\+|\bcpp\b/i.test(text)) return 'cpp';
  if (/c\s*语言|\bc\s*(程序|代码|实现)\b/i.test(text)) return 'c';
  return null;
}

/**
 * 从笔记/知识点文本里提取代码块：有 ``` 标记时只取围栏内内容，
 * 语言标记优先；没有标记时整段作为一个代码块，交给语法特征判断。
 */
export function extractCodeVariants(source) {
  const text = textOf(source);
  const out = [];
  const fence = /```([^\n`]*)\n([\s\S]*?)```/g;
  let match;
  while ((match = fence.exec(text))) {
    const tag = normalizeLanguageTag(match[1]);
    const code = match[2].trim();
    if (code) out.push({ code, tag, start: match.index, end: fence.lastIndex });
  }
  if (out.length) return out;
  const code = text.trim();
  return code ? [{ code, tag: null, start: 0, end: text.length }] : [];
}

/** 课程语言：标题里的语言名优先，其次统计代码素材里出现最多的已知语言。 */
export function detectCourseLanguage({ title = '', codeTexts = [] } = {}) {
  const titleLang = titleLanguageOf(title);
  if (titleLang) return titleLang;
  const counts = new Map();
  for (const text of codeTexts) {
    for (const variant of extractCodeVariants(text)) {
      const lang = variant.tag || inferCodeLang(variant.code, title);
      if (lang === 'unknown') continue;
      counts.set(lang, (counts.get(lang) || 0) + 1);
    }
  }
  let best = null;
  let bestCount = 0;
  for (const [lang, count] of counts) {
    if (count > bestCount) {
      best = lang;
      bestCount = count;
    }
  }
  return best;
}

function indentWidth(line) {
  const lead = (line.match(/^[ \t]*/) || [''])[0];
  let width = 0;
  for (const ch of lead) width += ch === '\t' ? 4 : 1;
  return width;
}

/** Python 缩进：不混用 tab/空格；if/for/def 等冒号块下一行必须更深。 */
function pythonIndentIssue(text) {
  const lines = text.split('\n');
  let sawSpace = false;
  let sawTab = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    const lead = (line.match(/^[ \t]*/) || [''])[0];
    if (lead.includes(' ')) sawSpace = true;
    if (lead.includes('\t')) sawTab = true;
  }
  if (sawSpace && sawTab) return 'mixed_indentation';
  const blockHead = /^\s*(if|elif|else|for|while|def|class|try|except|finally|with)\b.*:\s*(?:#.*)?$/;
  for (let i = 0; i < lines.length; i += 1) {
    if (!blockHead.test(lines[i])) continue;
    let next = i + 1;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next >= lines.length) continue;
    if (indentWidth(lines[next]) <= indentWidth(lines[i])) return 'bad_indentation';
  }
  return null;
}

/** C/Java 语句结束：明显的返回/调用/赋值行必须以 ; 结尾。 */
function missingStatementEnd(text) {
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/\/\/.*$/, '')
      .replace(/\/\*.*?\*\//g, '')
      .trim();
    if (!line) continue;
    if (/^(#|\/\/|\/\*|\*|\}|{|else\b|if\b.*\{$|for\b.*\{$|while\b.*\{$|switch\b.*\{$|case\b.*:|default\s*:)/.test(line)) continue;
    if (/[;{}:,]$/.test(line)) continue;
    if (/[+*/%&|,(]$/.test(line)) continue;
    const statementLike =
      /\b(return|printf|scanf|puts|gets|System\.(out|err)|cout|printf)\b|^[^=;{}]+=[^=]|^[\w$.\[\]]+\s*\(/.test(line);
    if (statementLike) return true;
  }
  return false;
}

/**
 * 代码健全性检查：4–30 行、括号配对、至少 2 行关键字、OCR 单字符噪声不过高。
 * Python/C/Java 追加各自的语言规则；语言未知时只做通用检查，仍可出题。
 * 不通过就当作「没有可信代码」，不出代码补全。
 */
export function analyzeCodeMaterial(code, title = '', langHint = null) {
  const text = textOf(code).replace(/\r\n/g, '\n').trim();
  if (!text) return { ok: false, reason: 'no_code', lang: null, lines: [] };
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length < CODE_MIN_LINES) return { ok: false, reason: 'code_too_short', lang: null, lines };
  if (lines.length > CODE_MAX_LINES) return { ok: false, reason: 'code_too_long', lang: null, lines };
  if (!balanced(text)) return { ok: false, reason: 'unbalanced_brackets', lang: null, lines };
  const lang = normalizeLanguageTag(langHint) || inferCodeLang(text, title);
  const keywordRule =
    lang === 'python' ? PY_KEYWORD_LINE : lang === 'c' ? C_KEYWORD_LINE : lang === 'java' ? JAVA_KEYWORD_LINE : CODE_KEYWORD_LINE;
  const keywordLines = lines.filter((line) => keywordRule.test(line)).length;
  if (keywordLines < 2) return { ok: false, reason: 'not_code_like', lang, lines };
  const tokens = text.split(/\s+/).filter(Boolean);
  const singles = tokens.filter((token) => /^[A-Za-z0-9]$/.test(token)).length;
  if (tokens.length >= 12 && singles / tokens.length > 0.35) {
    return { ok: false, reason: 'ocr_noise', lang, lines };
  }
  const garbled = (text.match(/[�□]/g) || []).length;
  if (garbled / Math.max(1, text.length) > 0.01) {
    return { ok: false, reason: 'garbled', lang, lines };
  }
  if (lang === 'python') {
    if (!/^\s*(def|class)\s+\w+/m.test(text) && !/\b(print|input|range|len)\s*\(/.test(text) && !/^\s*(import|from)\s+/m.test(text)) {
      return { ok: false, reason: 'language_keyword_missing', lang, lines };
    }
    if (pythonIndentIssue(text)) return { ok: false, reason: 'bad_indentation', lang, lines };
  }
  if (lang === 'c') {
    if (!/#\s*include|\b(int|void)\s+main\s*\(|\b(printf|scanf|malloc|free|sizeof)\b/.test(text)) {
      return { ok: false, reason: 'language_keyword_missing', lang, lines };
    }
    if (missingStatementEnd(text)) return { ok: false, reason: 'missing_semicolon', lang, lines };
  }
  if (lang === 'java') {
    if (!/\bclass\s+\w+|\bpublic\s+static\s+void\s+main\b|\bSystem\.(out|err)\b/.test(text)) {
      return { ok: false, reason: 'language_keyword_missing', lang, lines };
    }
    if (missingStatementEnd(text)) return { ok: false, reason: 'missing_semicolon', lang, lines };
  }
  return { ok: true, reason: null, lang, lines };
}

/** 从 openIndex 的 '(' 开始找配对的 ')'，返回括号内区间（忽略字符串里的括号是 P0 可接受误差） */
function parenBodyAt(line, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < line.length; i += 1) {
    if (line[i] === '(') depth += 1;
    else if (line[i] === ')') {
      depth -= 1;
      if (depth === 0) return { start: openIndex + 1, end: i };
    }
  }
  return null;
}

function lineCandidates(line, lineIndex, lang = 'unknown') {
  const out = [];
  const add = (start, end, kind, hint) => {
    const answer = line.slice(start, end).trim();
    if (!answer || answer.length > 40) return;
    out.push({ lineIndex, start, end, answer, kind, hint });
  };

  if (lang === 'python') {
    const defMatch = /^\s*def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
    if (defMatch) {
      const start = line.indexOf(defMatch[1], defMatch.index);
      add(start, start + defMatch[1].length, 'function', '函数名');
    }
    const forIn = /^\s*for\s+(.+?)\s+in\s+(.+?)\s*:\s*(?:#.*)?$/.exec(line);
    if (forIn) {
      const start = line.indexOf(forIn[2], line.indexOf(' in '));
      add(start, start + forIn[2].length, 'loop', '循环范围');
    }
    const cond = /^\s*(if|elif|while)\s+(.+?)\s*:\s*(?:#.*)?$/.exec(line);
    if (cond) {
      const start = line.indexOf(cond[2], cond.index + cond[1].length);
      add(start, start + cond[2].length, 'condition', '判断条件');
    }
    const builtin = /^\s*(print|input|len|range|int|str|float|list|dict|set|sorted|sum|min|max)\s*\(/.exec(line);
    if (builtin) {
      const start = line.indexOf(builtin[1], builtin.index);
      add(start, start + builtin[1].length, 'builtin', '内置函数');
    }
  }

  const forMatch = /\bfor\s*\(/.exec(line);
  if (forMatch) {
    const body = parenBodyAt(line, forMatch.index + forMatch[0].length - 1);
    if (body) {
      const inner = line.slice(body.start, body.end);
      const parts = inner.split(';');
      if (parts.length >= 3 && parts[1].trim()) {
        const start = body.start + parts[0].length + 1;
        add(start, start + parts[1].length, 'loop', '循环条件');
      }
    }
  }
  const whileMatch = /\bwhile\s*\(/.exec(line);
  if (whileMatch) {
    const body = parenBodyAt(line, whileMatch.index + whileMatch[0].length - 1);
    if (body) add(body.start, body.end, 'condition', '循环条件');
  }
  const ifMatch = /\bif\s*\(/.exec(line);
  if (ifMatch && !forMatch) {
    const body = parenBodyAt(line, ifMatch.index + ifMatch[0].length - 1);
    if (body) add(body.start, body.end, 'condition', '判断条件');
  }
  const returnMatch = /^(\s*)return\s+(.+?);?\s*$/.exec(line);
  if (returnMatch && returnMatch[2].trim() && !/^[;{}]/.test(returnMatch[2].trim())) {
    const start = line.indexOf(returnMatch[2], returnMatch.index);
    add(start, start + returnMatch[2].length, 'return', '返回值');
  }
  const assignMatch = /^(\s*)([\w.[\]'"]+)\s*=\s*(true|false|True|False|null|None|NULL|0|1|-1|\d+)\s*;?\s*$/.exec(line);
  if (assignMatch) {
    const start = line.indexOf(assignMatch[3], assignMatch.index + assignMatch[0].indexOf('='));
    add(start, start + assignMatch[3].length, 'assign', '赋值');
  }
  if (!forMatch && !whileMatch && !ifMatch) {
    const comparison = /(===|!==|==|!=|<=|>=|<|>)/g;
    let hit = null;
    let count = 0;
    let match;
    while ((match = comparison.exec(line))) {
      count += 1;
      hit = match;
    }
    if (hit && count === 1) add(hit.index, hit.index + hit[0].length, 'operator', '比较/关系');
  }
  return out;
}

function occurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(needle, index)) >= 0) {
    count += 1;
    index += needle.length;
  }
  return count;
}

function buildClozeFromText({
  kpId,
  kpTitle,
  codeText,
  langHint,
  source,
  sourceLabel,
  seed,
  roundNo
}) {
  const analysis = analyzeCodeMaterial(codeText, kpTitle, langHint);
  if (!analysis.ok) return { question: null, reason: analysis.reason, lang: analysis.lang };
  const lines = textOf(codeText).replace(/\r\n/g, '\n').split('\n');
  const candidates = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    // 导入、包声明和整行注释不承载流程，挖空没有学习价值
    if (/^\s*(#include|import|from|package|using|require)\b/.test(line)) return;
    if (/^\s*(\/\/|#|\/\*|\*)/.test(line)) return;
    for (const candidate of lineCandidates(line, index, analysis.lang)) candidates.push(candidate);
  });
  if (candidates.length < MIN_CLOZE_BLANKS) {
    return { question: null, reason: 'too_few_blanks', lang: analysis.lang, candidateCount: candidates.length };
  }
  const variantSeed = variantSeedOf(seed, `cloze:${kpId}:${roundNo}:${analysis.lang}:${codeText.length}`);
  const shuffled = seededShuffle(candidates, variantSeed);
  const selected = [];
  const usedLines = new Set();
  const usedAnswers = new Set();
  const goal = Math.min(MAX_CLOZE_BLANKS, Math.max(MIN_CLOZE_BLANKS, Math.round(lines.length / 6) + 3));
  for (const candidate of shuffled) {
    if (selected.length >= goal) break;
    if (usedLines.has(candidate.lineIndex) || usedAnswers.has(candidate.answer)) continue;
    if (occurrences(textOf(codeText), candidate.answer) !== 1) continue;
    selected.push(candidate);
    usedLines.add(candidate.lineIndex);
    usedAnswers.add(candidate.answer);
  }
  if (selected.length < MIN_CLOZE_BLANKS) {
    return { question: null, reason: 'too_few_blanks', lang: analysis.lang, candidateCount: candidates.length };
  }
  selected.sort((a, b) => a.lineIndex - b.lineIndex || a.start - b.start);
  const blanks = [];
  for (const candidate of selected) {
    const line = lines[candidate.lineIndex];
    const index = blanks.length + 1;
    const placeholder = `[[${index}]]`;
    lines[candidate.lineIndex] = `${line.slice(0, candidate.start)}${placeholder}${line.slice(candidate.end)}`;
    blanks.push({
      index,
      answer: candidate.answer,
      kind: candidate.kind,
      hint: candidate.hint,
      line: candidate.lineIndex + 1
    });
  }
  const template = lines.join('\n');
  const answers = blanks.map((blank) => blank.answer);
  const filled = template.replace(/\[\[(\d+)\]\]/g, (match, num) => answers[Number(num) - 1] ?? match);
  return {
    question: {
      kpId: Number(kpId) || null,
      type: 'code',
      subtype: QUESTION_SUBTYPES.CODE_CLOZE,
      stem: `补全下面这段代码中的关键位置，使「${cleanInline(kpTitle, 60)}」的流程成立。`,
      options: [],
      payload: {
        instruction: '逐空填写；只看空位附近的提示，不要改动空位以外的代码。',
        template,
        lang: analysis.lang,
        source,
        sourceLabel,
        blanks: blanks.map((blank) => ({ index: blank.index, hint: blank.hint, line: blank.line, kind: blank.kind })),
        blankCount: blanks.length
      },
      answer: { blanks: answers },
      rubric: { perBlank: 1, pass: 0.75 },
      variantSeed,
      codeLang: analysis.lang,
      explanation: `完整参考代码：\n${filled}`,
      difficulty: roundNo >= 3 ? '进阶' : '基础'
    },
    reason: null,
    lang: analysis.lang,
    blankCount: blanks.length
  };
}

/**
 * 从代码生成 3–5 个空。挖在循环条件、判断条件、返回值、赋值、比较符等
 * 「决定行为」的位置，不挖变量名；同一行最多一个空。
 * 多语言示例：优先课程语言，其余作为 payload.variants 的「换语言再练一次」。
 */
export function buildCodeCloze({
  kpId,
  kpTitle = '',
  codeText = '',
  source = 'kp_note_example',
  sourceLabel = '通用标准实现，非课上原话',
  alternates = [],
  courseLang = null,
  preferredLang = 'auto',
  seed = 1,
  roundNo = 2
} = {}) {
  const inputs = [{ codeText, source, sourceLabel }, ...(Array.isArray(alternates) ? alternates : [])]
    .filter((item) => String(item?.codeText || '').trim());
  const expanded = [];
  for (const item of inputs) {
    for (const variant of extractCodeVariants(item.codeText)) {
      const lang = variant.tag || inferCodeLang(variant.code, kpTitle);
      expanded.push({
        codeText: variant.code,
        langHint: variant.tag,
        lang,
        source: item.source || source,
        sourceLabel: item.sourceLabel || sourceLabel,
        order: expanded.length
      });
    }
  }
  const seenCode = new Set();
  const unique = expanded.filter((item) => {
    const key = normalizeCodeText(item.codeText);
    if (!key || seenCode.has(key)) return false;
    seenCode.add(key);
    return true;
  });
  // 用户主语言优先；没有该语言素材时回退课程语言，再不行才用第一份可用素材。
  const preferred = normalizeLanguageTag(preferredLang);
  unique.sort((a, b) => {
    const score = (item) => {
      let value = 0;
      if (preferred && item.lang === preferred) value -= 30;
      if (courseLang && item.lang === courseLang) value -= 20;
      if (item.lang === 'unknown') value += 5;
      return value;
    };
    return score(a) - score(b) || a.order - b.order;
  });

  const built = [];
  let firstReason = null;
  let firstLang = null;
  for (const item of unique) {
    const result = buildClozeFromText({
      kpId,
      kpTitle,
      codeText: item.codeText,
      langHint: item.langHint,
      source: item.source,
      sourceLabel: item.sourceLabel,
      seed,
      roundNo
    });
    if (!result.question) {
      if (!firstReason) firstReason = result.reason;
      if (!firstLang) firstLang = result.lang;
      continue;
    }
    // 同一语言只保留一份；课程语言排在最前，其余是可选变体。
    if (built.some((entry) => entry.question.codeLang === result.question.codeLang)) continue;
    built.push({ ...result, source: item.source, sourceLabel: item.sourceLabel });
    if (built.length >= 3) break;
  }
  if (!built.length) {
    return { question: null, reason: firstReason || 'no_code', lang: firstLang };
  }
  const primary = built[0];
  const variants = built.slice(1);
  const question = primary.question;
  let languageNotice = null;
  if (preferred && primary.question.codeLang !== preferred) {
    languageNotice =
      courseLang && primary.question.codeLang === courseLang
        ? `本课示例为 ${languageLabelOf(primary.question.codeLang)}，已按课程语言出题。`
        : `本知识点没有 ${languageLabelOf(preferred)} 示例，已改用 ${languageLabelOf(primary.question.codeLang)}。`;
  }
  question.payload = {
    ...question.payload,
    source: primary.source,
    sourceLabel: primary.sourceLabel,
    requestedLang: preferred || 'auto',
    languageNotice,
    variants: variants.map((entry) => ({
      lang: entry.question.codeLang,
      template: entry.question.payload.template,
      source: entry.source,
      sourceLabel: entry.sourceLabel,
      blanks: entry.question.payload.blanks,
      blankCount: entry.question.payload.blankCount
    }))
  };
  question.answer = {
    blanks: primary.question.answer.blanks,
    variants: variants.map((entry) => ({
      lang: entry.question.codeLang,
      blanks: entry.question.answer.blanks
    }))
  };
  question.variantSeed = variantSeedOf(
    seed,
    `cloze:${kpId}:${roundNo}:${built.map((entry) => `${entry.question.codeLang}:${entry.question.payload.template.length}`).join('|')}`
  );
  return {
    question,
    reason: null,
    lang: primary.question.codeLang,
    blankCount: primary.question.answer.blanks.length,
    variantCount: variants.length
  };
}

// ── 判分（纯确定性，不调模型、不执行代码） ─────────────────────────────

const FULLWIDTH_OFFSET = 0xfee0;

export function normalizeCodeText(value) {
  return textOf(value)
    .replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - FULLWIDTH_OFFSET))
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/。$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[;；]+$/g, '')
    .trim();
}

export function codeTokens(value) {
  return (
    normalizeCodeText(value).match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|===|!==|==|!=|<=|>=|\+\+|--|\+=|-=|\*=|\/=|&&|\|\||[^\s]/g) ||
    []
  );
}

function keyTokensOf(value) {
  return codeTokens(value).filter((token) => ![';', ',', '(', ')', '{', '}'].includes(token));
}

/** 每空：完全一致 1；关键 token 顺序齐全 0.7；token 覆盖 ≥60% 0.4；否则 0 */
export function gradeCodeCloze(answerJson, answer) {
  const truth = typeof answerJson === 'string' ? safeJson(answerJson, {}) : answerJson || {};
  const variants = Array.isArray(truth.variants) ? truth.variants : [];
  const variantIndex = Array.isArray(answer) ? 0 : Math.max(0, Math.min(variants.length, Number(answer?.variantIndex) || 0));
  const expected =
    variantIndex > 0 && Array.isArray(variants[variantIndex - 1]?.blanks)
      ? variants[variantIndex - 1].blanks
      : Array.isArray(truth.blanks)
        ? truth.blanks
        : [];
  const given = Array.isArray(answer) ? answer : Array.isArray(answer?.blanks) ? answer.blanks : [];
  const wrongBlanks = [];
  let total = 0;
  expected.forEach((item, index) => {
    const target = normalizeCodeText(item);
    const submitted = normalizeCodeText(given[index]);
    let score = 0;
    if (submitted && submitted === target) {
      score = 1;
    } else if (submitted) {
      const expectedTokens = keyTokensOf(target);
      const submittedTokens = codeTokens(submitted);
      let cursor = 0;
      let ordered = true;
      for (const token of expectedTokens) {
        const hit = submittedTokens.indexOf(token, cursor);
        if (hit < 0) {
          ordered = false;
          break;
        }
        cursor = hit + 1;
      }
      if (expectedTokens.length && ordered) score = 0.7;
      else if (expectedTokens.length) {
        const hit = expectedTokens.filter((token) => submittedTokens.includes(token)).length;
        if (hit / expectedTokens.length >= 0.6) score = 0.4;
      }
    }
    if (score < 1) wrongBlanks.push(index + 1);
    total += score;
  });
  const score = expected.length ? Math.round((total / expected.length) * 100) / 100 : 0;
  return {
    isCorrect: expected.length > 0 && score >= 0.75,
    score,
    wrongBlanks,
    blankTotal: expected.length,
    blankHit: expected.length - wrongBlanks.length,
    feedback: wrongBlanks.length ? `第 ${wrongBlanks.join('、')} 空还不对，先只看这些空再试一次。` : null
  };
}

/** 相邻对部分分：全对 1.0；否则 0.4 + 0.6 × 正确相邻对 / 总相邻对，≥0.8 判过 */
export function gradeStepOrder(answerJson, answer) {
  const truth = typeof answerJson === 'string' ? safeJson(answerJson, {}) : answerJson || {};
  const expected = Array.isArray(truth.order) ? truth.order.map(String) : [];
  const given = Array.isArray(answer) ? answer.map(String) : Array.isArray(answer?.order) ? answer.order.map(String) : [];
  if (!expected.length || given.length !== expected.length) {
    return {
      isCorrect: false,
      score: 0,
      correctPairs: 0,
      totalPairs: Math.max(0, expected.length - 1),
      feedback: '步骤数量不对，请把所有步骤都排进去。'
    };
  }
  const totalPairs = expected.length - 1;
  let correctPairs = 0;
  for (let i = 0; i < totalPairs; i += 1) {
    if (given[i] === expected[i] && given[i + 1] === expected[i + 1]) correctPairs += 1;
  }
  const ratio = totalPairs ? correctPairs / totalPairs : 1;
  const score = ratio === 1 ? 1 : Math.round((0.4 + 0.6 * ratio) * 100) / 100;
  return {
    isCorrect: score >= 0.8,
    score,
    correctPairs,
    totalPairs,
    feedback: ratio === 1 ? null : `有 ${totalPairs - correctPairs} 处相邻步骤顺序不对。`
  };
}

function safeJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export const PRACTICE_LIMITS = {
  MIN_STEPS,
  MAX_STEPS,
  MIN_CLOZE_BLANKS,
  MAX_CLOZE_BLANKS,
  CODE_MIN_LINES,
  CODE_MAX_LINES
};
