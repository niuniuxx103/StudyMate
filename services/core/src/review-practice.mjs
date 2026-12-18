/**
 * 实践类课程复现题型：步骤排序、代码补全，以及批次 1.5 的
 * 公式填空（formula_cloze）、错误定位（bug_hunt）、案例判断（case_apply）。
 *
 * 边界（与 docs/非计算机专业实践操作题型设计-v0.2.md 一致，以当前实现为准）：
 * - 绝不执行用户代码/命令/公式；所有判分只做字符串归一化、token 比对与数值容差；
 * - 公式素材优先 kp_note.example_text（example_kind='formula'），其次讲解中的公式句，素材不可信就不出；
 * - 错误定位素材优先 kp_note.pitfalls_json + 讲解步骤，代码只做单处符号改写的兜底；
 * - 案例判断的干扰项只从同课程其他知识点取，不凭空编造；
 * - 步骤少于 3 条、代码不足 3 个空、公式/易错/案例素材不足时返回明确空态。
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
 * 多语言素材：按传入顺序取第一份可验证的代码；语言切换由独立的模型生成接口负责。
 */
export function buildCodeCloze({
  kpId,
  kpTitle = '',
  codeText = '',
  source = 'kp_note_example',
  sourceLabel = '通用标准实现，非课上原话',
  alternates = [],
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
  let firstReason = null;
  let firstLang = null;
  let built = null;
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
    built = { ...result, source: item.source, sourceLabel: item.sourceLabel };
    break;
  }
  if (!built) {
    return { question: null, reason: firstReason || 'no_code', lang: firstLang };
  }
  const question = built.question;
  question.payload = {
    ...question.payload,
    source: built.source,
    sourceLabel: built.sourceLabel
  };
  question.answer = { blanks: question.answer.blanks };
  question.variantSeed = variantSeedOf(
    seed,
    `cloze:${kpId}:${roundNo}:${question.codeLang}:${question.payload.template.length}`
  );
  return {
    question,
    reason: null,
    lang: question.codeLang,
    blankCount: question.answer.blanks.length
  };
}

// ── 公式填空（计算型） ────────────────────────────────────────────────

const MIN_FORMULA_CHARS = 5;
const MAX_FORMULA_CHARS = 120;
const MAX_FORMULA_SLOTS = 3;
const FORMULA_TOLERANCE = 0.01;

/** 公式里不当变量挖空的函数名与关键字 */
const FORMULA_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'lg', 'exp',
  'sqrt', 'max', 'min', 'abs', 'avg', 'mean', 'sum', 'round', 'floor', 'ceil', 'lim', 'mod'
]);

/** 单字母单位白名单：只有这些单字母才当单位，避免把普通变量误判成单位 */
const SINGLE_LETTER_UNITS = new Set(['m', 's', 'g', 'l', 'v', 'a', 'w', 'j', 'n', 'h', 'd', 't']);

/** 多字母单位白名单（小写比对） */
const MULTI_LETTER_UNITS = new Set([
  'cm', 'mm', 'km', 'um', 'μm', 'nm', 'kg', 'mg', 'ug', 'μg', 'ms', 'min',
  'ml', 'dl', 'μl', 'mol', 'mmol', 'mol/l', 'ml/min', 'ml/h', 'g/l', 'kg/m3',
  'kg/m³', 'pa', 'kpa', 'mpa', 'kj', 'kw', 'mv', 'ma', 'ω', 'hz', 'nm', '℃', '°c'
]);

const CHINESE_UNITS = new Set([
  '元', '万元', '个', '次', '人', '件', '台', '米', '厘米', '毫米', '千米', '克',
  '千克', '毫克', '微克', '升', '毫升', '摩尔', '毫摩尔', '秒', '分钟', '小时',
  '天', '年', '焦', '千焦', '瓦', '千瓦', '伏', '毫伏', '安', '毫安', '欧', '帕',
  '千帕', '赫兹', '牛', '度'
]);

const FULLWIDTH_OFFSET = 0xfee0;

function toHalfWidth(text) {
  return textOf(text).replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - FULLWIDTH_OFFSET));
}

/** 单位是否可信：单字母白名单 / 多字母白名单 / 中文单位 / 带斜杠或点的复合单位 */
export function isKnownUnit(value) {
  const text = textOf(value).trim();
  if (!text) return false;
  if (CHINESE_UNITS.has(text)) return true;
  const lower = text.toLowerCase();
  if (lower.length === 1) return SINGLE_LETTER_UNITS.has(lower);
  if (MULTI_LETTER_UNITS.has(lower)) return true;
  if (['%', '‰'].includes(text)) return true;
  // mol/L、mL/min、g·L-1 这类复合单位：必须带斜杠/点且每段都是单位词
  if (/[\/·]/.test(text)) {
    return text.split(/[\/·]/).every((part) => {
      const key = part.trim().toLowerCase();
      return key && (MULTI_LETTER_UNITS.has(key) || CHINESE_UNITS.has(part.trim()) || SINGLE_LETTER_UNITS.has(key));
    });
  }
  return false;
}

/** 取数字后面的单位（允许空格），不是可信单位就返回 null */
function unitAfter(text, end) {
  const rest = text.slice(end);
  const match = /^\s*([A-Za-zμΩ°%‰℃][A-Za-z0-9μΩ°%‰℃]*(?:\s*[\/·]\s*[A-Za-z0-9μΩ°%‰℃]+)?|[\u4e00-\u9fa5]{1,3})/.exec(rest);
  if (!match) return null;
  const unit = match[1].trim();
  if (!isKnownUnit(unit)) return null;
  const start = end + match.index + match[0].indexOf(match[1]);
  return { unit, start, end: start + match[1].length };
}

export function normalizeFormula(value) {
  return toHalfWidth(value)
    .replace(/[×·⋅∗]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\s+/g, '')
    .replace(/[。；;，,]+$/g, '');
}

/** 公式素材是否可信：有等号、有变量、长度合理、无问句和乱码 */
export function analyzeFormulaMaterial(text) {
  const value = textOf(text).trim();
  if (!value) return { ok: false, reason: 'no_formula_material' };
  if (value.length < MIN_FORMULA_CHARS) return { ok: false, reason: 'formula_not_reliable' };
  if (value.length > MAX_FORMULA_CHARS) return { ok: false, reason: 'formula_not_reliable' };
  if (!/[=＝]/.test(value)) return { ok: false, reason: 'formula_not_reliable' };
  if (/[？?]/.test(value)) return { ok: false, reason: 'formula_not_reliable' };
  if (/[�□]/.test(value)) return { ok: false, reason: 'formula_not_reliable' };
  if (!/[A-Za-z\u0391-\u03c9]/.test(toHalfWidth(value))) return { ok: false, reason: 'formula_not_reliable' };
  return { ok: true, reason: null };
}

/** 公式候选：example_kind='formula' 的笔记优先，其次讲解里带等号的短句 */
export function formulaCandidates({ exampleText = '', exampleKind = 'none', explanations = [] } = {}) {
  const out = [];
  const seen = new Set();
  const push = (text, source, sourceLabel) => {
    const value = textOf(text).trim().replace(/^[-*•·]\s*/, '');
    const key = normalizeFormula(value);
    if (!key || seen.has(key)) return;
    if (!analyzeFormulaMaterial(value).ok) return;
    seen.add(key);
    out.push({ text: value, source, sourceLabel });
  };
  if (exampleKind === 'formula') {
    for (const line of textOf(exampleText).split('\n')) push(line, 'kp_note_formula', '笔记公式（example_kind=formula）');
  }
  for (const explanation of explanations) {
    for (const sentence of splitSentences(explanation)) push(sentence, 'kp_note_explanation', '讲解中的公式');
  }
  return out;
}

/** 公式 token 化：数字、变量、运算符、等号、单位（紧跟在数字后） */
function formulaTokens(text) {
  const tokens = [];
  const pattern = /\d+(?:\.\d+)?|[A-Za-z_\u0391-\u03c9][A-Za-z0-9_\u0391-\u03c9\u2080-\u2089\u00b9\u00b2\u00b3\u2070\u2074-\u207f]*|[=＝]|[+\-−*/×÷·^()]/g;
  let match;
  while ((match = pattern.exec(text))) {
    const value = match[0];
    const token = { value, start: match.index, end: pattern.lastIndex, type: 'other' };
    if (/^\d/.test(value)) token.type = 'number';
    else if (/^[=＝]$/.test(value)) token.type = 'equals';
    else if (/^[A-Za-z_\u0391-\u03c9]/.test(value)) token.type = FORMULA_FUNCTIONS.has(value.toLowerCase()) ? 'function' : 'ident';
    else token.type = 'operator';
    tokens.push(token);
    if (token.type === 'number') {
      const unit = unitAfter(text, token.end);
      if (unit) tokens.push({ value: unit.unit, start: unit.start, end: unit.end, type: 'unit' });
    }
  }
  return tokens;
}

function occurrencesOfToken(tokens, value) {
  return tokens.filter((token) => token.value === value).length;
}

/**
 * 公式槽位：优先「数字+单位」，其次乘法/除法项（公式槽），再其次变量与运算符。
 * 每个槽位都是原文的连续区间，替换成 [[n]]；槽位之间不重叠，等号永不挖空。
 */
function formulaSlotCandidates(text) {
  // 全角转半角是 1:1 字符替换，token 下标可直接用于原文切片。
  const normalized = toHalfWidth(text);
  const tokens = formulaTokens(normalized);
  const valueCounts = new Map();
  for (const token of tokens) valueCounts.set(token.value, (valueCounts.get(token.value) || 0) + 1);
  const candidates = [];

  tokens.forEach((token, index) => {
    if (token.type === 'number' && valueCounts.get(token.value) === 1) {
      const unit = tokens[index + 1]?.type === 'unit' ? tokens[index + 1] : null;
      candidates.push({
        kind: 'numeric',
        start: token.start,
        end: token.end,
        answer: token.value,
        priority: unit ? 0 : 3
      });
      if (unit && valueCounts.get(unit.value) === 1) {
        candidates.push({
          kind: 'unit',
          start: unit.start,
          end: unit.end,
          answer: unit.value,
          priority: 0
        });
      }
    }
  });

  // 按等号与加减号切项；一项里带乘除/幂等运算符时作为「公式槽」
  const termRanges = [];
  let startIndex = 0;
  for (let i = 0; i <= tokens.length; i += 1) {
    const isBreak = i === tokens.length || tokens[i].type === 'equals' || (tokens[i].type === 'operator' && /^[+\-−]$/.test(tokens[i].value));
    if (!isBreak) continue;
    if (i > startIndex) termRanges.push(tokens.slice(startIndex, i));
    startIndex = i + 1;
  }
  for (const range of termRanges) {
    const content = range.filter((token) => token.type !== 'function');
    if (!content.length) continue;
    const start = range[0].start;
    const end = range[range.length - 1].end;
    const raw = text.slice(start, end);
    if (raw.length > 24) continue;
    const hasVariable = content.some((token) => token.type === 'ident');
    const hasOperator = content.some((token) => token.type === 'operator');
    if (!hasVariable) continue;
    if (!hasOperator && content.length !== 1) continue;
    if (occurrences(text, raw) !== 1) continue;
    candidates.push({
      kind: hasOperator ? 'formula' : 'symbol',
      start,
      end,
      answer: raw,
      priority: hasOperator ? 1 : 2
    });
  }

  tokens.forEach((token) => {
    if (token.type !== 'operator') return;
    if (/^[()]$/.test(token.value)) return;
    if (valueCounts.get(token.value) !== 1) return;
    candidates.push({ kind: 'operator', start: token.start, end: token.end, answer: token.value, priority: 4 });
  });

  return candidates;
}

const FORMULA_SLOT_HINTS = {
  numeric: '数值',
  unit: '单位',
  formula: '公式片段',
  symbol: '变量',
  operator: '运算符'
};

/**
 * 公式填空：挖 1–3 个槽（数值/单位/公式片段/变量/运算符），payload 不含答案。
 * 素材优先 example_kind='formula' 的笔记，其次讲解里的公式句；都不可信就不出题。
 */
export function buildFormulaCloze({
  kpId,
  kpTitle = '',
  formulaText = '',
  exampleText = '',
  exampleKind = 'none',
  explanations = [],
  source = null,
  sourceLabel = null,
  seed = 1,
  roundNo = 2
} = {}) {
  const candidates = [];
  const direct = analyzeFormulaMaterial(formulaText);
  if (direct.ok) {
    candidates.push({ text: textOf(formulaText).trim(), source: source || 'kp_note_formula', sourceLabel: sourceLabel || '公式素材' });
  }
  candidates.push(...formulaCandidates({ exampleText, exampleKind, explanations }));
  if (!candidates.length) {
    const hadMaterial =
      (exampleKind === 'formula' && textOf(exampleText).trim()) ||
      explanations.some((item) => splitSentences(item).some((sentence) => /[=＝]/.test(sentence)));
    return { question: null, reason: hadMaterial ? 'formula_not_reliable' : 'no_formula_material' };
  }

  let reason = 'no_formula_material';
  for (const candidate of candidates) {
    const analysis = analyzeFormulaMaterial(candidate.text);
    if (!analysis.ok) {
      reason = analysis.reason;
      continue;
    }
    const tokenList = formulaTokens(candidate.text);
    if (!tokenList.length) {
      reason = 'formula_not_reliable';
      continue;
    }
    const slots = formulaSlotCandidates(candidate.text);
    if (!slots.length) {
      reason = 'formula_not_reliable';
      continue;
    }
    const variantSeed = variantSeedOf(seed, `formula:${kpId}:${roundNo}:${normalizeFormula(candidate.text)}`);
    const ordered = slots
      .map((slot, index) => ({ ...slot, tie: index }))
      .sort((a, b) => a.priority - b.priority || a.start - b.start || a.tie - b.tie);
    const selected = [];
    for (const slot of ordered) {
      if (selected.length >= MAX_FORMULA_SLOTS) break;
      if (selected.some((item) => slot.start < item.end && item.start < slot.end)) continue;
      selected.push(slot);
    }
    if (!selected.length) {
      reason = 'formula_not_reliable';
      continue;
    }
    // 至少留 2 个可见 token 作为上下文，避免把整条公式挖空只剩等号。
    const visibleTokenCount = () =>
      tokenList.filter((token) => !selected.some((slot) => token.start >= slot.start && token.end <= slot.end)).length;
    while (selected.length > 1 && visibleTokenCount() < 2) {
      let dropIndex = 0;
      selected.forEach((slot, index) => {
        if (slot.priority > selected[dropIndex].priority) dropIndex = index;
      });
      selected.splice(dropIndex, 1);
    }
    if (visibleTokenCount() < 2) {
      reason = 'formula_not_reliable';
      continue;
    }
    selected.sort((a, b) => a.start - b.start);
    const template = candidate.text.replace(/[=＝]/g, '=');
    let output = '';
    let cursor = 0;
    const blanks = [];
    selected.forEach((slot, index) => {
      output += template.slice(cursor, slot.start);
      output += `[[${index + 1}]]`;
      cursor = slot.end;
      blanks.push({
        index: index + 1,
        kind: slot.kind,
        hint: FORMULA_SLOT_HINTS[slot.kind] || '公式',
        line: 1
      });
    });
    output += template.slice(cursor);
    const visible = output.replace(/\[\[\d+\]\]/g, '').replace(/\s+/g, '');
    if (visible.length < 2) {
      reason = 'formula_not_reliable';
      continue;
    }
    const slotsAnswer = selected.map((slot, index) => {
      const accept = [slot.answer];
      if (slot.kind === 'formula') accept.push(slot.answer.replace(/[×·∗]/g, '*').replace(/\s+/g, ''));
      if (slot.kind === 'numeric') {
        accept.push(String(Number(slot.answer)));
      }
      return {
        index: index + 1,
        kind: slot.kind,
        accept: [...new Set(accept.filter(Boolean))],
        tolerance: slot.kind === 'numeric' ? FORMULA_TOLERANCE : null,
        unit: null
      };
    });
    return {
      question: {
        kpId: Number(kpId) || null,
        type: 'fill',
        subtype: QUESTION_SUBTYPES.FORMULA_CLOZE,
        stem: `补全「${cleanInline(kpTitle, 60)}」中的公式空位。`,
        options: [],
        payload: {
          instruction: '在空位填入缺失的变量、系数或运算符；单位单独成空时必须填写。',
          template: output,
          blanks,
          slotCount: blanks.length,
          source: candidate.source,
          sourceLabel: candidate.sourceLabel
        },
        answer: { slots: slotsAnswer },
        rubric: { pass: 0.8, tolerance: FORMULA_TOLERANCE },
        variantSeed,
        codeLang: null,
        explanation: `完整公式：${candidate.text}`,
        difficulty: roundNo >= 3 ? '进阶' : '基础'
      },
      reason: null,
      slotCount: blanks.length
    };
  }
  return { question: null, reason };
}

// ── 错误定位与纠正（实践型） ──────────────────────────────────────────

const BUG_MIN_STEPS = 3;
const BUG_MAX_LINES = 5;
const BUG_MAX_PITFALL_CHARS = 60;
const BUG_CODE_MIN_LINES = 4;

const PITFALL_PREFIX = /^(?:请?不要|请?不能|不可|不得|禁止|避免|切勿|切忌|严禁|别|勿|小心|注意)\s*/;
const PITFALL_TAIL = /(?:[，,；;：:]\s*)?(?:否则|不然|以免|防止|从而|导致).*$/;

function pitfallTextOf(item) {
  if (typeof item === 'string') return item;
  return textOf(item?.text);
}

/** 易错句 -> 错误动作：去掉「不要/不能」等祈使前缀与「否则…」尾巴 */
export function bugPitfallsOf(pitfalls = []) {
  const out = [];
  const seen = new Set();
  for (const item of pitfalls) {
    const raw = cleanInline(pitfallTextOf(item), 100);
    if (!raw) continue;
    let text = raw.replace(PITFALL_PREFIX, '').replace(PITFALL_TAIL, '').trim();
    text = stripOrdinalPrefix(text).replace(/^[，,、：:\s]+|[，,、：:。\s]+$/g, '');
    if (text.length < 4 || text.length > BUG_MAX_PITFALL_CHARS) continue;
    if (/[？?]/.test(text)) continue;
    const key = text.replace(/[\s，。；、：！？,.;:!?]/g, '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ text, evidence: item?.evidence ?? null });
  }
  return out;
}

function bigramCoverage(expected, submitted) {
  const cleanText = (value) =>
    toHalfWidth(value)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}+*/=<>!&|.、-]/gu, '');
  const target = cleanText(expected);
  const given = cleanText(submitted);
  if (!target || !given) return 0;
  if (given.includes(target)) return 1;
  const grams = [];
  if (target.length <= 3) {
    for (const ch of target) grams.push(ch);
  } else {
    for (let i = 0; i < target.length - 1; i += 1) grams.push(target.slice(i, i + 2));
  }
  const hit = grams.filter((gram) => given.includes(gram)).length;
  return grams.length ? hit / grams.length : 0;
}

/** 同一行代码里单处运算符改反，答案就是原始行；不执行任何代码 */
function mutateCodeLine(line) {
  if (/^\s*(\/\/|#|\/\*|\*|import|from|package|using|require)\b/.test(line)) return null;
  if (/["'`]/.test(line)) return null;
  const pattern = /<=|>=|===|!==|==|!=|\+=|-=|\*=|\/=|&&|\|\||[<>]|[+\-*/%]/g;
  const matches = [...line.matchAll(pattern)];
  if (matches.length !== 1) return null;
  const found = matches[0][0];
  const flip = {
    '<=': '>=',
    '>=': '<=',
    '==': '!=',
    '!=': '==',
    '===': '!==',
    '!==': '===',
    '+=': '-=',
    '-=': '+=',
    '*=': '/=',
    '/=': '*=',
    '&&': '||',
    '||': '&&',
    '<': '>',
    '>': '<',
    '+': '-',
    '-': '+',
    '*': '/',
    '/': '*'
  };
  const target = flip[found];
  if (!target) return null;
  const index = matches[0].index;
  return `${line.slice(0, index)}${target}${line.slice(index + found.length)}`;
}

function buildBugHuntFromSteps({ kpId, kpTitle, steps, pitfalls, seed, roundNo }) {
  const clean = [];
  const seen = new Set();
  for (const item of steps) {
    const text = cleanInline(stripOrdinalPrefix(typeof item === 'string' ? item : item?.text), 60);
    const key = text.replace(/[\s，。；、：！？,.;:!?]/g, '');
    if (!text || key.length < 2 || seen.has(key)) continue;
    seen.add(key);
    clean.push(text);
  }
  const wrongActions = bugPitfallsOf(pitfalls);
  if (clean.length < BUG_MIN_STEPS || !wrongActions.length) return null;

  const lineCount = Math.min(BUG_MAX_LINES, clean.length);
  const picked = clean.slice(0, lineCount);
  const variantSeed = variantSeedOf(seed, `bug:${kpId}:${roundNo}:step:${picked.join('|')}`);
  const position = variantSeed % lineCount;
  const wrong = wrongActions[variantSeed % wrongActions.length];
  if (!wrong?.text) return null;
  if (bigramCoverage(picked[position], wrong.text) >= 0.6) return null;
  const lines = picked.map((text, index) => ({ no: index + 1, text: index === position ? wrong.text : text }));
  return {
    question: {
      kpId: Number(kpId) || null,
      type: 'short',
      subtype: QUESTION_SUBTYPES.BUG_HUNT,
      stem: `下面这段「${cleanInline(kpTitle, 60)}」步骤有一处写错了：先指出错在第几步，再写出正确做法。`,
      options: [],
      payload: {
        instruction: '第一步只选错在第几步（不判对错）；第二步写出这一步应该怎么做。',
        mode: 'step',
        lines,
        lineCount: lines.length,
        source: 'kp_note_pitfall',
        sourceLabel: '易错提示 + 讲解步骤'
      },
      answer: {
        locate: position + 1,
        value: picked[position],
        keywords: picked[position].split(/[，,、；;]/).map((item) => item.trim()).filter(Boolean)
      },
      rubric: { locate: 0.4, correct: 0.6, pass: 0.8 },
      variantSeed,
      codeLang: null,
      explanation: `第 ${position + 1} 步应写成：${picked[position]}`,
      difficulty: roundNo >= 3 ? '进阶' : '基础'
    },
    reason: null
  };
}

function buildBugHuntFromCode({ kpId, kpTitle, codeText, langHint, seed, roundNo }) {
  const analysis = analyzeCodeMaterial(codeText, kpTitle, langHint);
  if (!analysis.ok) return { question: null, reason: analysis.reason };
  const text = textOf(codeText).replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  if (lines.length < BUG_CODE_MIN_LINES) return { question: null, reason: 'no_error_material' };
  const variantSeed = variantSeedOf(seed, `bug:${kpId}:${roundNo}:code:${text.length}`);
  const indexes = lines
    .map((line, index) => ({ line, index }))
    .filter((item) => item.line.trim() && item.line.length <= 80)
    .filter((item) => mutateCodeLine(item.line));
  if (!indexes.length) return { question: null, reason: 'no_error_material' };
  const target = indexes[variantSeed % indexes.length];
  const broken = mutateCodeLine(target.line);
  if (!broken) return { question: null, reason: 'no_error_material' };
  const display = lines.map((line, index) => ({ no: index + 1, text: index === target.index ? broken : line }));
  return {
    question: {
      kpId: Number(kpId) || null,
      type: 'short',
      subtype: QUESTION_SUBTYPES.BUG_HUNT,
      stem: `下面这段「${cleanInline(kpTitle, 60)}」代码有一行写错了：先指出错在第几行，再写出正确的这一行。`,
      options: [],
      payload: {
        instruction: '第一步只选错在第几行（不判对错）；第二步写出这一行原本应该怎么写。',
        mode: 'code',
        lang: analysis.lang,
        lines: display,
        lineCount: display.length,
        source: 'kp_code',
        sourceLabel: '知识点代码（单处符号改写，不执行）'
      },
      answer: {
        locate: target.index + 1,
        value: target.line.trim(),
        keywords: [target.line.trim()]
      },
      rubric: { locate: 0.4, correct: 0.6, pass: 0.8 },
      variantSeed,
      codeLang: analysis.lang,
      explanation: `第 ${target.index + 1} 行应为：${target.line.trim()}`,
      difficulty: roundNo >= 3 ? '进阶' : '基础'
    },
    reason: null
  };
}

/**
 * 错误定位：优先「易错句 + 讲解步骤」造题（错的是被替换的那一步），
 * 没有易错句时只对可信代码做单处符号改写；两者都没有就不出题。
 */
export function buildBugHunt({
  kpId,
  kpTitle = '',
  steps = [],
  pitfalls = [],
  codeText = '',
  langHint = null,
  seed = 1,
  roundNo = 2
} = {}) {
  const fromSteps = buildBugHuntFromSteps({ kpId, kpTitle, steps, pitfalls, seed, roundNo });
  if (fromSteps) return fromSteps;
  if (String(codeText || '').trim()) {
    return buildBugHuntFromCode({ kpId, kpTitle, codeText, langHint, seed, roundNo });
  }
  const reasons = [];
  if (steps.length < BUG_MIN_STEPS) reasons.push('too_few_steps');
  if (!bugPitfallsOf(pitfalls).length) reasons.push('no_pitfall_material');
  return { question: null, reason: reasons[0] || 'no_error_material' };
}

// ── 案例判断与规范适用（概念型） ──────────────────────────────────────

const CASE_MIN_RULE_CHARS = 6;
const CASE_MAX_RULE_CHARS = 70;

function sentencesOf(value) {
  return textOf(value)
    .split(/[。；;！？!?\n]+/)
    .map((item) => cleanInline(item, 90))
    .filter(Boolean);
}

/** 规则句：讲解里带「应/须/原则/规范/条件」的短句 */
export function caseRuleSentences(value) {
  return sentencesOf(value).filter(
    (sentence) =>
      sentence.length >= CASE_MIN_RULE_CHARS &&
      sentence.length <= CASE_MAX_RULE_CHARS &&
      /(应|须|必须|不得|不能|禁止|原则|规范|要求|标准|流程|条件|先|再|后)/.test(sentence)
  );
}

function caseSceneOf({ exampleText, exampleKind, pitfalls, explanation, kpTitle }) {
  if (exampleKind === 'case' && textOf(exampleText).trim()) {
    return cleanInline(exampleText, 160);
  }
  for (const item of pitfalls) {
    const raw = cleanInline(pitfallTextOf(item), 80);
    if (!raw) continue;
    const action = raw.replace(PITFALL_PREFIX, '').replace(PITFALL_TAIL, '').trim();
    if (action.length >= 4) return `${cleanInline(kpTitle, 40)}——有人${action}。`;
  }
  for (const sentence of sentencesOf(explanation)) {
    if (/(例如|比如|当|若|如果|一旦)/.test(sentence) && sentence.length >= 8) {
      return cleanInline(sentence, 120);
    }
  }
  return null;
}

function ruleKey(value) {
  return textOf(value).replace(/[\s，。；、：！？,.;:!?]/g, '').toLowerCase();
}

/**
 * 案例判断：场景来自案例例子/易错句/条件句，正确项来自本知识点讲解，
 * 干扰项只从同课程其他知识点的规则句或标题取；不够 3 个选项就不出题。
 */
export function buildCaseApply({
  kpId,
  kpTitle = '',
  explanation = '',
  pitfalls = [],
  exampleText = '',
  exampleKind = 'none',
  points = [],
  distractors = [],
  seed = 1,
  roundNo = 2
} = {}) {
  const rules = caseRuleSentences(explanation);
  const correctRules = [];
  for (const rule of [...rules, cleanInline(kpTitle, CASE_MAX_RULE_CHARS), ...points.map((point) => cleanInline(point, CASE_MAX_RULE_CHARS))]) {
    if (!rule || rule.length < 2) continue;
    if (correctRules.some((item) => ruleKey(item) === ruleKey(rule))) continue;
    correctRules.push(rule);
    if (correctRules.length >= 2) break;
  }
  if (!correctRules.length) return { question: null, reason: 'no_rule_material' };
  const scene = caseSceneOf({ exampleText, exampleKind, pitfalls, explanation, kpTitle });
  if (!scene) return { question: null, reason: 'no_case_material' };

  const pool = [];
  for (const other of distractors) {
    const rule = caseRuleSentences(other?.explanation)[0] || cleanInline(other?.title, CASE_MAX_RULE_CHARS);
    if (!rule || rule.length < 2) continue;
    if (correctRules.some((item) => ruleKey(item) === ruleKey(rule))) continue;
    if (pool.some((item) => ruleKey(item) === ruleKey(rule))) continue;
    pool.push(rule);
  }

  const multi = correctRules.length >= 2 && pool.length >= 2;
  const right = multi ? correctRules.slice(0, 2) : [correctRules[0]];
  if (pool.length < 2) return { question: null, reason: pool.length ? 'too_few_distractors' : 'no_distractors' };
  const wrong = pool.slice(0, multi ? 2 : Math.min(3, pool.length));
  const variantSeed = variantSeedOf(seed, `case:${kpId}:${roundNo}:${ruleKey(correctRules[0])}:${scene.length}`);
  const stemScene = /^案例[：:]/.test(scene) ? scene : `案例：${scene}`;
  const sceneLine = /[。！？]$/.test(stemScene) ? stemScene : `${stemScene}。`;
  const mixed = [
    ...right.map((text) => ({ text, correct: true })),
    ...wrong.map((text) => ({ text, correct: false }))
  ];
  const shuffled = seededShuffle(mixed, variantSeed);
  const ids = ['A', 'B', 'C', 'D', 'E'];
  const options = shuffled.map((item, index) => ({ id: ids[index], text: item.text }));
  const value = shuffled.map((item, index) => (item.correct ? index : -1)).filter((index) => index >= 0);
  return {
    question: {
      kpId: Number(kpId) || null,
      type: multi ? 'multi' : 'single',
      subtype: QUESTION_SUBTYPES.CASE_APPLY,
      stem: multi
        ? `${sceneLine}下列哪些做法符合「${cleanInline(kpTitle, 40)}」的规范？（多选）`
        : `${sceneLine}这应当依据下列哪一条规范/原则？`,
      options: options.map((option) => option.text),
      payload: {
        instruction: multi ? '选出所有符合的规范/原则；漏选按比例给分，错选不得分。' : '选出最符合的一条。',
        scene,
        options,
        optionCount: options.length,
        multi,
        sourceLabel: '讲解 · 易错 · 同课知识点'
      },
      answer: { value },
      rubric: { pass: 1, partial: 'missing' },
      variantSeed,
      codeLang: null,
      explanation: `正确选项：${options.filter((option) => value.includes(Number(option.id.charCodeAt(0) - 65))).map((option) => option.text).join('；')}`,
      difficulty: roundNo >= 3 ? '进阶' : '基础'
    },
    reason: null,
    optionCount: options.length
  };
}

// ── 判分（纯确定性，不调模型、不执行代码） ─────────────────────────────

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

// ── 公式填空判分：数值容差 1%、单位缺失判错、公式归一化与交换律 ────────

function parseNumberWithUnit(value) {
  const text = toHalfWidth(value).trim();
  const match = /^([+-]?\d[\d,，]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(text);
  if (!match) return null;
  const number = Number(match[1].replace(/[,，]/g, ''));
  if (!Number.isFinite(number)) return null;
  return { number, rest: match[2].trim() };
}

export function normalizeUnit(value) {
  return toHalfWidth(value)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[·⋅.]/g, '')
    .replace(/／/g, '/');
}

function numericClose(got, target, tolerance = FORMULA_TOLERANCE) {
  if (!Number.isFinite(got) || !Number.isFinite(target)) return false;
  if (target === 0) return Math.abs(got) <= 1e-9;
  return Math.abs(got - target) <= Math.abs(target) * tolerance + 1e-9;
}

function formulaVariants(value) {
  const normalized = normalizeFormula(value);
  return [...new Set([normalized, normalized.replace(/\*/g, '')].filter(Boolean))];
}

/** 公式槽等价：归一化后相等；纯乘法项允许交换律（按因子多重集比较） */
export function formulaEquivalent(given, accept) {
  const left = formulaVariants(given);
  const right = formulaVariants(accept);
  if (!left.length || !right.length) return false;
  if (left.some((item) => right.includes(item))) return true;
  const factors = (value) => value.split('*').filter(Boolean).sort();
  for (const a of left) {
    for (const b of right) {
      if (a === b) return true;
      if (/[+\-/^()]/.test(a) || /[+\-/^()]/.test(b)) continue;
      const fa = factors(a);
      const fb = factors(b);
      if (fa.length > 1 && fa.length === fb.length && fa.every((item, index) => item === fb[index])) return true;
    }
  }
  return false;
}

/** 分槽判分：数值按相对误差 1%，单位单独成槽（缺失即错），公式槽做归一化比对 */
export function gradeFormulaCloze(answerJson, answer) {
  const truth = typeof answerJson === 'string' ? safeJson(answerJson, {}) : answerJson || {};
  const slots = Array.isArray(truth.slots) ? truth.slots : [];
  const given = Array.isArray(answer) ? answer : Array.isArray(answer?.slots) ? answer.slots : [];
  const wrongSlots = [];
  const missingUnits = [];
  let total = 0;
  slots.forEach((slot, index) => {
    const slotNo = Number(slot.index) || index + 1;
    const raw = textOf(given[index]).trim();
    let ok = false;
    if (raw) {
      if (slot.kind === 'numeric') {
        const parsed = parseNumberWithUnit(raw);
        if (parsed) {
          const target = Number((slot.accept || [])[0]);
          const close = numericClose(parsed.number, target, Number(slot.tolerance) || FORMULA_TOLERANCE);
          if (slot.unit) {
            if (!parsed.rest) missingUnits.push(slotNo);
            else ok = close && normalizeUnit(parsed.rest) === normalizeUnit(slot.unit);
          } else {
            ok = close;
          }
        }
      } else if (slot.kind === 'unit') {
        ok = (slot.accept || []).some((item) => normalizeUnit(raw) === normalizeUnit(item));
      } else {
        ok = (slot.accept || []).some((item) => formulaEquivalent(raw, item));
      }
    } else if (slot.kind === 'unit') {
      missingUnits.push(slotNo);
    }
    if (!ok) wrongSlots.push(slotNo);
    total += ok ? 1 : 0;
  });
  const score = slots.length ? Math.round((total / slots.length) * 100) / 100 : 0;
  const parts = [];
  const otherWrong = wrongSlots.filter((item) => !missingUnits.includes(item));
  if (otherWrong.length) parts.push(`第 ${otherWrong.join('、')} 空还不对`);
  if (missingUnits.length) parts.push(`第 ${missingUnits.join('、')} 空缺单位`);
  return {
    isCorrect: slots.length > 0 && score >= 0.8,
    score,
    wrongSlots,
    missingUnits,
    slotTotal: slots.length,
    slotHit: slots.length - wrongSlots.length,
    feedback: parts.length ? `${parts.join('；')}。` : null
  };
}

// ── 错误定位判分：定位 0.4 + 纠正 0.6，纠正做归一化与等价写法比对 ──────

const FLAG_ALIASES = {
  '-r': 'recursive',
  '--recursive': 'recursive',
  '-f': 'force',
  '--force': 'force',
  '-v': 'verbose',
  '--verbose': 'verbose',
  '-q': 'quiet',
  '--quiet': 'quiet',
  '-i': 'interactive',
  '--interactive': 'interactive',
  '-n': 'dry-run',
  '--dry-run': 'dry-run',
  '-a': 'all',
  '--all': 'all',
  '-u': 'update',
  '--update': 'update',
  '-p': 'port',
  '--port': 'port'
};

export function normalizeCorrection(value) {
  return toHalfWidth(value)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。；;，,]+$/g, '');
}

function correctionTokens(value) {
  return normalizeCorrection(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => FLAG_ALIASES[token] || token);
}

/** 纠正等价：归一化后相同，或按空格切分后 token 一一对应（含 -r/--recursive 别名） */
export function correctionEquivalent(given, expected) {
  if (!textOf(given).trim() || !textOf(expected).trim()) return false;
  if (normalizeCorrection(given) === normalizeCorrection(expected)) return true;
  const left = correctionTokens(given);
  const right = correctionTokens(expected);
  return left.length > 0 && left.length === right.length && left.every((token, index) => token === right[index]);
}

function correctionCredit(expected, submitted) {
  if (!textOf(submitted).trim()) return 0;
  if (correctionEquivalent(submitted, expected)) return 1;
  const coverage = bigramCoverage(expected, submitted);
  if (coverage >= 0.8) return 0.8;
  if (coverage >= 0.5) return 0.4;
  return 0;
}

export function gradeBugHunt(answerJson, answer) {
  const truth = typeof answerJson === 'string' ? safeJson(answerJson, {}) : answerJson || {};
  const given = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : { value: answer };
  const locateOk = Number(given.locate) === Number(truth.locate) && Number(truth.locate) > 0;
  const expected = truth.value || (Array.isArray(truth.keywords) ? truth.keywords.join('，') : '');
  const credit = correctionCredit(expected, given.value ?? given.text);
  const score = Math.round(((locateOk ? 0.4 : 0) + 0.6 * credit) * 100) / 100;
  let feedback = null;
  if (!locateOk) feedback = `定位不对：错在第 ${truth.locate} 步。`;
  else if (!credit) feedback = '定位对了，但正确做法还没写出来。';
  else if (credit < 0.8) feedback = '定位对了，正确做法还缺关键信息。';
  else if (credit < 1) feedback = '定位对了，正确做法基本正确但表述有偏差。';
  return {
    isCorrect: locateOk && credit >= 0.8,
    score,
    locateCorrect: locateOk,
    correctionScore: credit,
    feedback
  };
}

// ── 案例判断判分：全对满分、漏选按比例、错选为零 ────────────────────

export function gradeCaseApply(answerJson, answer) {
  const truth = typeof answerJson === 'string' ? safeJson(answerJson, {}) : answerJson || {};
  const expected = (Array.isArray(truth.value) ? truth.value : []).map(Number).sort((a, b) => a - b);
  let picked = [];
  if (Array.isArray(answer)) picked = answer.map(Number);
  else if (Array.isArray(answer?.indexes)) picked = answer.indexes.map(Number);
  else if (answer?.index != null) picked = [Number(answer.index)];
  picked = [...new Set(picked.filter((item) => Number.isFinite(item)))].sort((a, b) => a - b);
  if (!expected.length) {
    return { isCorrect: false, score: 0, missingOptions: [], wrongOptions: [], feedback: '题目缺少标准答案。' };
  }
  const wrongOptions = picked.filter((item) => !expected.includes(item));
  if (wrongOptions.length) {
    return {
      isCorrect: false,
      score: 0,
      missingOptions: expected.filter((item) => !picked.includes(item)),
      wrongOptions,
      feedback: '选项里有不属于本题的规范，错选不得分。'
    };
  }
  const hit = expected.filter((item) => picked.includes(item)).length;
  const score = Math.round((hit / expected.length) * 100) / 100;
  const missingOptions = expected.filter((item) => !picked.includes(item));
  return {
    isCorrect: score === 1,
    score,
    missingOptions,
    wrongOptions: [],
    feedback: score === 1 ? null : `还漏了 ${missingOptions.length} 条正确规范，漏选按比例给分。`
  };
}

export const PRACTICE_LIMITS = {
  MIN_STEPS,
  MAX_STEPS,
  MIN_CLOZE_BLANKS,
  MAX_CLOZE_BLANKS,
  CODE_MIN_LINES,
  CODE_MAX_LINES,
  MAX_FORMULA_SLOTS,
  FORMULA_TOLERANCE,
  BUG_MIN_STEPS,
  BUG_MAX_LINES
};
