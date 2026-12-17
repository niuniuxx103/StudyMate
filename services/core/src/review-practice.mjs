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

const CODE_LANG_RULES = [
  ['python', /(^|\n)\s*(def\s+\w+\s*\(|class\s+\w+\s*[:(]|import\s+\w+|from\s+\w+\s+import)|print\s*\(/],
  ['java', /\b(public|private|protected)\s+(static\s+)?(void|int|boolean|String|class)\b|System\.out\./],
  ['typescript', /\b(interface|type)\s+\w+\s*[={]|:\s*(string|number|boolean)\b/],
  ['javascript', /\b(function|const|let|var)\b|=>|console\.log\s*\(/],
  ['cpp', /#include\s*<|\bstd::|printf\s*\(/],
  ['c', /\b(int|void)\s+main\s*\(|\bprintf\s*\(/],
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
  const text = `${title}\n${code}`;
  for (const [lang, rule] of CODE_LANG_RULES) {
    if (rule.test(code)) return lang;
  }
  if (/python/i.test(text)) return 'python';
  if (/java\b/i.test(text)) return 'java';
  if (/sql/i.test(text)) return 'sql';
  if (/javascript|typescript|\bjs\b/i.test(text)) return 'javascript';
  return 'text';
}

/**
 * 代码健全性检查：4–30 行、括号配对、至少 2 行关键字、OCR 单字符噪声不过高。
 * 不通过就当作「没有可信代码」，不出代码补全。
 */
export function analyzeCodeMaterial(code, title = '') {
  const text = textOf(code).replace(/\r\n/g, '\n').trim();
  if (!text) return { ok: false, reason: 'no_code', lang: null, lines: [] };
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length < CODE_MIN_LINES) return { ok: false, reason: 'code_too_short', lang: null, lines };
  if (lines.length > CODE_MAX_LINES) return { ok: false, reason: 'code_too_long', lang: null, lines };
  if (!balanced(text)) return { ok: false, reason: 'unbalanced_brackets', lang: null, lines };
  const keywordLines = lines.filter((line) => CODE_KEYWORD_LINE.test(line)).length;
  if (keywordLines < 2) return { ok: false, reason: 'not_code_like', lang: null, lines };
  const tokens = text.split(/\s+/).filter(Boolean);
  const singles = tokens.filter((token) => /^[A-Za-z0-9]$/.test(token)).length;
  if (tokens.length >= 12 && singles / tokens.length > 0.35) {
    return { ok: false, reason: 'ocr_noise', lang: null, lines };
  }
  const garbled = (text.match(/[�□]/g) || []).length;
  if (garbled / Math.max(1, text.length) > 0.01) {
    return { ok: false, reason: 'garbled', lang: null, lines };
  }
  return { ok: true, reason: null, lang: inferCodeLang(text, title), lines };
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

function lineCandidates(line, lineIndex) {
  const out = [];
  const add = (start, end, kind, hint) => {
    const answer = line.slice(start, end).trim();
    if (!answer || answer.length > 40) return;
    out.push({ lineIndex, start, end, answer, kind, hint });
  };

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
  const assignMatch = /^(\s*)([\w.[\]'"]+)\s*=\s*(true|false|null|None|NULL|0|1|-1|\d+)\s*;?\s*$/.exec(line);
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

/**
 * 从代码生成 3–5 个空。挖在循环条件、判断条件、返回值、赋值、比较符等
 * 「决定行为」的位置，不挖变量名；同一行最多一个空。
 */
export function buildCodeCloze({
  kpId,
  kpTitle = '',
  codeText = '',
  source = 'kp_note_example',
  sourceLabel = '通用标准实现，非课上原话',
  seed = 1,
  roundNo = 2
} = {}) {
  const analysis = analyzeCodeMaterial(codeText, kpTitle);
  if (!analysis.ok) return { question: null, reason: analysis.reason, lang: analysis.lang };
  const lines = textOf(codeText).replace(/\r\n/g, '\n').split('\n');
  const candidates = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    // 导入、包声明和整行注释不承载流程，挖空没有学习价值
    if (/^\s*(#include|import|from|package|using|require)\b/.test(line)) return;
    if (/^\s*(\/\/|#|\/\*|\*)/.test(line)) return;
    for (const candidate of lineCandidates(line, index)) candidates.push(candidate);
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
      stem: `补全下面这段${analysis.lang === 'text' ? '' : `${analysis.lang} `}代码中的关键位置，使「${cleanInline(kpTitle, 60)}」的流程成立。`,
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
  const expected = Array.isArray(truth.blanks) ? truth.blanks : [];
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
