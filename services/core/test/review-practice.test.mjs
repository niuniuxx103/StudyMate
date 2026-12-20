/** 实践类课程复现题型 P0：分型、步骤排序、代码补全、空态、迁移与导出。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, SCHEMA_VERSION, migrate, rollbackV21, rollbackV22 } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';
import { createExport } from '../src/export.mjs';
import { classifyCourseForm } from '../src/course-form.mjs';
import {
  analyzeCodeMaterial,
  buildBugHunt,
  buildCaseApply,
  buildCodeCloze,
  buildFormulaCloze,
  buildStepOrder,
  bugPitfallsOf,
  detectCourseLanguage,
  extractCodeVariants,
  gradeBugHunt,
  gradeCaseApply,
  gradeCodeCloze,
  gradeFormulaCloze,
  gradeStepOrder,
  normalizeLanguageTag,
  stepCandidates
} from '../src/review-practice.mjs';

const CODE = `function bfs(start, target) {
  const queue = [start];
  const visited = new Set([start]);
  while (queue.length) {
    const node = queue.shift();
    if (node === target) return true;
    for (const next of node.next) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}`;

const PY_CODE = `def bfs(graph, start):
    queue = [start]
    visited = set([start])
    while queue:
        node = queue.pop(0)
        if node not in visited:
            print(node)
        for nxt in graph[node]:
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)
    return visited`;

const C_CODE = `#include <stdio.h>

int main() {
  int n = 3;
  int sum = 0;
  for (int i = 1; i <= n; i++) {
    sum = sum + i;
    if (sum > 5) {
      printf("%d", sum);
    }
    if (n > 0) {
      printf("%d", n);
    }
  }
  return sum;
}`;

const JAVA_CODE = `public class Sum {
  public static void main(String[] args) {
    int n = 3;
    int total = 0;
    for (int i = 1; i <= n; i++) {
      total = total + i;
    }
    if (total > 5) {
      System.out.println(total);
    } else {
      System.out.println(0);
    }
    if (n > 0) {
      System.out.println(n);
    }
  }
}`;

const UNKNOWN_CODE = `alpha = 7
beta = 9
gamma = alpha + beta
if gamma > 3
    delta = 5
return delta`;

const STEPS = [
  '初始化两个队列并标记起点终点',
  '每次选择元素较少的一侧扩展一层',
  '扩展时遇到另一侧已访问节点说明相遇',
  '从相遇点向两端回溯拼接路径'
];

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function columnsOf(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function seedPracticePlan(
  db,
  {
    courseId = 19,
    title = '算法讲解063【必备】双向广搜',
    withKps = true,
    exampleText = CODE,
    formType = 'code',
    formSource = 'auto',
    exampleKind = 'code',
    kpCount = 2,
    explanation = '先初始化队列；然后标记已访问；接着扩展一层；最后回溯路径。',
    pitfalls = '["忘记标记已访问"]'
  } = {}
) {
  const ts = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at, form_type, form_confidence, form_source)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?, ?, 0.88, ?)`
  ).run(courseId, `fp-${courseId}`, title, `https://example.com/${courseId}`, ts, ts, formType, formSource);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (?, 'notes', ?, 0, 1024, 'sha', ?, 'ready')`
  ).run(courseId, `C:/courses/${courseId}/artifacts/notes.docx`, ts);
  db.prepare(
    `INSERT INTO review_plan
       (id, course_id, generation, status, kind, anchor_date, first_due_date, source, enrolled_at, created_at, updated_at)
     VALUES (?, ?, 1, 'active', 'skill', '2026-12-01', '2026-12-02', 'notes', ?, ?, ?)`
  ).run(courseId, courseId, ts, ts, ts);
  db.prepare(
    `INSERT INTO review_round
       (id, plan_id, course_id, round_no, offset_days, due_date, status, created_at, updated_at)
     VALUES (?, ?, ?, 2, 3, '2026-12-04', 'available', ?, ?)`
  ).run(courseId, courseId, courseId, ts, ts);
  db.prepare(
    `INSERT INTO review_task (id, round_id, course_id, kind, day_key, status, created_at, updated_at)
     VALUES (?, ?, ?, 'exercise', '2026-12-04', 'in_progress', ?, ?)`
  ).run(courseId, courseId, courseId, ts, ts);
  if (!withKps) return { ts, kpIds: [] };
  const kpIds = [];
  for (let i = 1; i <= kpCount; i += 1) {
    const info = db
      .prepare(
        `INSERT INTO knowledge_point
           (course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        courseId,
        i,
        `双向广搜 ${i}`,
        `第 ${i} 个知识点的摘要`,
        JSON.stringify(STEPS),
        i * 1000,
        i * 1000 + 900,
        `hash-${courseId}-${i}`,
        ts,
        ts
      );
    kpIds.push(Number(info.lastInsertRowid));
  }
  db.prepare(
    `INSERT INTO kp_note
       (course_id, kp_id, template, prompt_version, explanation, example_text, example_kind,
        pitfalls_json, links_json, evidence_json, source_hash, state, created_at, updated_at)
     VALUES (?, ?, 'detailed', 'test-v1', ?, ?, ?, ?, '[]', '["原文摘录"]', 'sh', 'ready', ?, ?)`
  ).run(courseId, kpIds[0], explanation, exampleText, exampleKind, pitfalls, ts, ts);
  return { ts, kpIds };
}

const MODEL_CODE = {
  Java: {
    code: `public class Sum {
  public static void main(String[] args) {
    int n = 3;
    int total = 0;
    for (int i = 1; [[1]]; i++) {
      total = total + i;
    }
    if ([[2]]) {
      System.out.println(total);
    }
    if ([[3]]) {
      System.out.println(n);
    }
  }
}`,
    answers: [
      { hint: '循环条件', answer: 'i <= n' },
      { hint: '判断条件', answer: 'total > 5' },
      { hint: '判断条件', answer: 'n > 0' }
    ]
  },
  Python: {
    code: `def total_of(n):
    total = 0
    for i in range(1, n + 1):
        [[1]]
    if total > 5:
        print(total)
    while [[2]]:
        total = total - 1
    return [[3]]`,
    answers: [
      { hint: '循环体', answer: 'total = total + i' },
      { hint: '循环条件', answer: 'total > 0' },
      { hint: '返回值', answer: 'total' }
    ]
  },
  C: {
    code: `#include <stdio.h>

int main() {
  int n = 3;
  int total = 0;
  for (int i = 1; [[1]]; i++) {
    total = total + i;
  }
  if ([[2]]) {
    printf("%d", total);
  }
  if ([[3]]) {
    printf("%d", n);
  }
  return 0;
}`,
    answers: [
      { hint: '循环条件', answer: 'i <= n' },
      { hint: '判断条件', answer: 'total > 5' },
      { hint: '判断条件', answer: 'n > 0' }
    ]
  }
};

function fakeCodeLlm() {
  const state = { calls: 0, fail: false };
  return {
    state,
    keyInfo: () => ({ ready: true, model: 'fake-code' }),
    jsonChat: async ({ messages }) => {
      state.calls += 1;
      if (state.fail) throw new Error('fake model failure');
      const text = messages?.map((item) => item.content).join('\n') || '';
      const lang = /语言 (Python|C|Java)/.exec(text)?.[1] || 'Java';
      const sample = MODEL_CODE[lang] || MODEL_CODE.Java;
      return {
        content: JSON.stringify({
          stem: `补全下面这段 ${lang} 代码中的关键位置，使「双向广搜」的流程成立。`,
          code: sample.code,
          answers: sample.answers,
          explanation: '模型生成'
        }),
        usage: { promptTokens: 10, completionTokens: 10 },
        model: 'fake-code',
        ms: 1
      };
    }
  };
}

// ── 1. 分型 ────────────────────────────────────────────────────────────

test('五型分型：063 判为代码实现型（副：计算推导型），置信度与证据齐全', () => {
  const transcript = `${'我们来实现双向广搜，代码里用队列和访问标记，每次扩展一层，判断是否访问过。'.repeat(200)}${'复杂度是 O(n)，可以用状态转移和概率推导。'.repeat(3)}`;
  const boards = [
    ...Array.from({ length: 5 }, () => ({ ocrText: 'function bfs() { return 1; }' })),
    ...Array.from({ length: 3 }, () => ({ ocrText: '复杂度 O(n) 推导 ∑ i = n 概率 P(A)' })),
    { ocrText: '双向广搜示意图 起点 终点' },
    { ocrText: '队列与访问标记示意' }
  ];
  const slides = [
    ...Array.from({ length: 5 }, () => ({ titleText: '双向广搜 BFS 算法实现' })),
    ...Array.from({ length: 5 }, () => ({ titleText: '课程概念概述' }))
  ];
  const kps = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    points: STEPS,
    codeText: index < 2 ? CODE : '',
    summary: '双向广搜'
  }));
  const notes = Array.from({ length: 5 }, (_, index) => ({
    kpId: index + 1,
    template: 'detailed',
    exampleKind: 'code',
    explanation: '先初始化队列；然后标记已访问；接着扩展一层；最后回溯路径。',
    pitfalls: ['忘记标记已访问'],
    state: 'ready'
  }));
  const form = classifyCourseForm({
    title: '算法讲解063【必备】双向广搜',
    transcriptText: transcript,
    boards,
    slides,
    kps,
    notes,
    hashSeed: '063'
  });
  assert.equal(form.primary, 'code');
  assert.equal(form.secondary, 'derivation');
  assert.ok(form.confidence >= 0.75, `置信度应 ≥0.75，实际 ${form.confidence}`);
  assert.equal(form.lowConfidence, false);
  assert.ok(form.signals.some((item) => item.key === 'title' && item.text.includes('算法')));
  assert.ok(form.signals.some((item) => item.key === 'board' && item.text.includes('板书代码型')));
  assert.ok(form.signals.some((item) => item.key === 'kp' && item.text.includes('步骤型知识点')));
});

test('五型分型：没有信号时低置信默认概念理解型，不再默认记忆型', () => {
  const form = classifyCourseForm({ title: '第 3 讲', hashSeed: 'blank' });
  assert.equal(form.primary, 'concept');
  assert.equal(form.lowConfidence, true);
  assert.ok(form.confidence < 0.55);
  assert.equal(form.autoPrimary, 'memory');
});

// ── 2. 步骤排序 ────────────────────────────────────────────────────────

test('步骤排序：去序数词、3–6 步、按 seed 稳定、相邻对部分分', () => {
  const candidates = stepCandidates({
    points: [],
    explanations: ['首先初始化队列；然后标记已访问；接着扩展一层；最后回溯路径。']
  });
  assert.ok(candidates.length >= 3);
  assert.ok(candidates.every((item) => !/^(首先|然后|接着|最后)/.test(item.text)));

  const built = buildStepOrder({ kpId: 1, kpTitle: '双向广搜', steps: candidates, seed: 42, roundNo: 2 });
  assert.ok(built.question);
  const question = built.question;
  assert.equal(question.subtype, 'step_order');
  assert.ok(question.payload.steps.length >= 3 && question.payload.steps.length <= 6);
  assert.ok(!JSON.stringify(question.payload).includes(JSON.stringify(question.answer.order)));

  const again = buildStepOrder({ kpId: 1, kpTitle: '双向广搜', steps: candidates, seed: 42, roundNo: 2 });
  assert.deepEqual(again.question.payload.steps, question.payload.steps, '同 seed 顺序必须稳定');

  const exact = gradeStepOrder(question.answer, question.answer.order);
  assert.equal(exact.score, 1);
  assert.equal(exact.isCorrect, true);

  const swapped = [...question.answer.order];
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const partial = gradeStepOrder(question.answer, swapped);
  assert.ok(partial.score > 0 && partial.score < 1, `应得部分分，实际 ${partial.score}`);
  assert.equal(partial.isCorrect, false);
  assert.ok(partial.feedback.includes('相邻步骤'));

  assert.equal(gradeStepOrder(question.answer, []).score, 0);
});

test('步骤排序：少于 3 条不出题', () => {
  const built = buildStepOrder({ kpId: 1, kpTitle: '只有两步', steps: ['初始化', '返回'], seed: 1 });
  assert.equal(built.question, null);
  assert.equal(built.reason, 'too_few_steps');
});

// ── 3. 代码补全 ────────────────────────────────────────────────────────

test('代码补全：3–5 个空、payload 不含答案、归一化与关键 token 顺序判分', () => {
  const built = buildCodeCloze({ kpId: 1, kpTitle: '双向广搜', codeText: CODE, seed: 7, roundNo: 2 });
  assert.ok(built.question, built.reason);
  const question = built.question;
  assert.equal(question.subtype, 'code_cloze');
  assert.ok(question.payload.blanks.length >= 3 && question.payload.blanks.length <= 5);
  const payloadText = JSON.stringify(question.payload);
  for (const answer of question.answer.blanks) assert.ok(!payloadText.includes(`"${answer}"`), `payload 泄漏答案 ${answer}`);
  assert.ok(!payloadText.includes('"answer"'));
  assert.ok(question.payload.template.includes('[[1]]'));

  const exact = gradeCodeCloze(question.answer, question.answer.blanks);
  assert.equal(exact.score, 1);
  assert.equal(exact.isCorrect, true);

  const wrong = [...question.answer.blanks];
  wrong[0] = 'definitely_wrong';
  const partial = gradeCodeCloze(question.answer, { blanks: wrong });
  assert.equal(partial.score, 0.75);
  assert.equal(partial.isCorrect, true, '4 空错 1 空按设计 ≥0.75 判过');
  assert.deepEqual(partial.wrongBlanks, [1]);
  assert.ok(partial.feedback.includes('第 1 空'));

  // 全角符号、引号与行尾分号归一化后应判对
  assert.equal(gradeCodeCloze({ blanks: ['node === target'] }, ['node ＝＝＝ target；']).score, 1);
  // 关键 token 顺序检查：缺 ! 只能拿部分分
  const orderPartial = gradeCodeCloze({ blanks: ['!visited.has(next)'] }, ['visited.has(next)']);
  assert.ok(orderPartial.score > 0 && orderPartial.score < 1);
});

test('代码补全：无代码 / 行数不足 / 括号不配对 / OCR 噪声都返回明确空态', () => {
  assert.equal(buildCodeCloze({ codeText: '' }).reason, 'no_code');
  assert.equal(buildCodeCloze({ codeText: 'if (x) {\n  return 1;\n' }).reason, 'code_too_short');
  const unbalanced = 'function a() {\n  if (x) {\n    return 1;\n  }\n';
  assert.equal(buildCodeCloze({ codeText: unbalanced }).reason, 'unbalanced_brackets');
  const noise = 'f u n c t i o n  a  ( )  {\n  r e t u r n  1 ;\n  i f  ( x )  {\n    r e t u r n  2 ;\n  }\n}';
  const analyzed = analyzeCodeMaterial(noise);
  assert.equal(analyzed.ok, false);
});

// ── 3b. 多语言代码补全 ─────────────────────────────────────────────────

test('Python 正例：语言标记优先，def/print/缩进规则通过并可判分', () => {
  const code = `\`\`\`python\n${PY_CODE}\n\`\`\``;
  const built = buildCodeCloze({ kpId: 1, kpTitle: '广度优先搜索', codeText: code, seed: 11, roundNo: 2 });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'python');
  assert.ok(built.question.payload.blankCount >= 3);
  assert.equal(built.question.answer.blanks.length, built.question.payload.blankCount);
  const exact = gradeCodeCloze(built.question.answer, built.question.answer.blanks);
  assert.equal(exact.isCorrect, true);
  assert.equal(exact.score, 1);
});

test('C 正例：识别 #include/printf，分号与括号校验通过', () => {
  const code = `\`\`\`c\n${C_CODE}\n\`\`\``;
  const built = buildCodeCloze({ kpId: 2, kpTitle: 'C 语言求和', codeText: code, seed: 12, roundNo: 2 });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'c');
  assert.ok(built.question.payload.blankCount >= 3);
  assert.equal(gradeCodeCloze(built.question.answer, built.question.answer.blanks).isCorrect, true);
});

test('Java 正例：识别 public static void main / System.out，分号与括号校验通过', () => {
  const code = `\`\`\`java\n${JAVA_CODE}\n\`\`\``;
  const built = buildCodeCloze({ kpId: 3, kpTitle: 'Java 求和', codeText: code, seed: 13, roundNo: 2 });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'java');
  assert.ok(built.question.payload.blankCount >= 3);
  assert.equal(gradeCodeCloze(built.question.answer, built.question.answer.blanks).isCorrect, true);
});

test('语言识别失败：标 unknown 仍可出题，但不套用语言关键字规则', () => {
  const analysis = analyzeCodeMaterial(UNKNOWN_CODE, '通用伪代码');
  assert.equal(analysis.ok, true, analysis.reason);
  assert.equal(analysis.lang, 'unknown');
  const built = buildCodeCloze({ kpId: 4, kpTitle: '通用伪代码', codeText: UNKNOWN_CODE, seed: 14, roundNo: 2 });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'unknown');
  assert.ok(built.question.payload.blankCount >= 3);
  assert.equal(gradeCodeCloze(built.question.answer, built.question.answer.blanks).isCorrect, true);
  assert.equal(analyzeCodeMaterial('print(1)\nprint(2)\nprint(3)\nprint(4)', '裸代码', 'python').lang, 'python');
});

test('语言标记：优先于语法特征，不生成多语言变体', () => {
  assert.equal(normalizeLanguageTag('python'), 'python');
  assert.equal(normalizeLanguageTag('c'), 'c');
  assert.equal(normalizeLanguageTag('java'), 'java');
  assert.equal(normalizeLanguageTag('plain'), null);
  const variants = extractCodeVariants(`\`\`\`python\nprint(1)\n\`\`\`\n\`\`\`c\nprintf("x");\n\`\`\``);
  assert.deepEqual(variants.map((item) => item.tag), ['python', 'c']);

  // 标记优先于语法特征：#include 在 Python 里是注释，不能被误判成 C。
  const taggedPython = `\`\`\`python\n#include <stdio.h>\nvalues = [1, 2, 3]\ntotal = len(values)\nfor value in range(3):\n    total = total + value\nif total > 3:\n    print(total)\nreturn total\n\`\`\``;
  const tagged = buildCodeCloze({ kpId: 6, kpTitle: '语言标记', codeText: taggedPython, seed: 16, roundNo: 2 });
  assert.ok(tagged.question, tagged.reason);
  assert.equal(tagged.question.codeLang, 'python');

  const multi = `\`\`\`java\n${JAVA_CODE}\n\`\`\`\n\n\`\`\`python\n${PY_CODE}\n\`\`\``;
  assert.equal(detectCourseLanguage({ title: 'Python 算法课', codeTexts: [multi] }), 'python');
  const built = buildCodeCloze({ kpId: 5, kpTitle: '双向广搜', codeText: multi, seed: 15, roundNo: 2 });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'java', '按素材顺序取第一份，不做课程语言排序');
  assert.equal(built.question.payload.variants, undefined);
  assert.equal(built.question.answer.variants, undefined);
});

test('C/Java 语言规则拒绝缺少分号与关键字不匹配的代码', () => {
  const badC = '#include <stdio.h>\nint main() {\n  int n = 3\n  printf("%d", n);\n  return 0;\n}';
  assert.equal(analyzeCodeMaterial(badC, 'C 语言', 'c').reason, 'missing_semicolon');
  const badJava = 'public void run() {\n  int n = 1;\n  n = n + 1;\n  return;\n}';
  assert.equal(analyzeCodeMaterial(badJava, 'Java', 'java').reason, 'language_keyword_missing');
});

// ── 3c. 批次 1.5：公式填空 ─────────────────────────────────────────────

test('公式填空：挖 1–3 槽、payload 不含答案、数值容差 1% 与单位缺失判错', () => {
  const built = buildFormulaCloze({
    kpId: 1,
    kpTitle: '流速换算',
    exampleText: 'v = 100 mL/min',
    exampleKind: 'formula',
    seed: 3,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.subtype, 'formula_cloze');
  assert.equal(built.question.type, 'fill');
  assert.ok(built.question.payload.slotCount >= 1 && built.question.payload.slotCount <= 3);
  const payloadText = JSON.stringify(built.question.payload);
  for (const slot of built.question.answer.slots) {
    assert.ok(!payloadText.includes(`"${slot.accept[0]}"`), `payload 泄漏答案 ${slot.accept[0]}`);
  }

  const truth = {
    slots: [
      { index: 1, kind: 'numeric', accept: ['100'], tolerance: 0.01 },
      { index: 2, kind: 'unit', accept: ['mL/min'] },
      { index: 3, kind: 'formula', accept: ['C1*V1'] }
    ]
  };
  // 101 相对误差 1%：容差内；101.5 超差
  assert.equal(gradeFormulaCloze(truth, ['101', 'mL/min', 'V1 × C1']).isCorrect, true);
  const outside = gradeFormulaCloze(truth, ['101.5', 'ml/min', 'C1*V1']);
  assert.equal(outside.isCorrect, false);
  assert.deepEqual(outside.wrongSlots, [1]);
  // 单位槽留空：该槽判错，总分不足 0.8
  const missingUnit = gradeFormulaCloze(truth, ['100', '', 'C1*V1']);
  assert.equal(missingUnit.isCorrect, false);
  assert.deepEqual(missingUnit.missingUnits, [2]);
  assert.ok(missingUnit.feedback.includes('缺单位'));
  // 单位大小写与全半角归一化
  assert.equal(gradeFormulaCloze({ slots: [truth.slots[1]] }, ['ＭＬ／ＭＩＮ']).score, 1);
  // 除法不适用交换律
  assert.equal(gradeFormulaCloze({ slots: [{ index: 1, kind: 'formula', accept: ['s/t'] }] }, ['t/s']).score, 0);
});

test('公式填空：无公式素材 / 素材不可信都不出题，讲解公式句可兜底', () => {
  assert.equal(buildFormulaCloze({ exampleKind: 'none', explanations: ['这一段只是口头说明。'] }).reason, 'no_formula_material');
  const unreliable = buildFormulaCloze({ exampleText: '这是一句话，不是公式', exampleKind: 'formula' });
  assert.equal(unreliable.question, null);
  assert.equal(unreliable.reason, 'formula_not_reliable');
  const fromExplanation = buildFormulaCloze({
    kpId: 2,
    kpTitle: '稀释',
    exampleKind: 'none',
    explanations: ['稀释公式是 C1 × V1 = C2 × V2，记得先换算单位。']
  });
  assert.ok(fromExplanation.question, fromExplanation.reason);
  assert.equal(fromExplanation.question.payload.source, 'kp_note_explanation');
  // 下标变量与全角等号不能被拆成半个 token
  const subscript = buildFormulaCloze({
    kpId: 3,
    kpTitle: '稀释',
    exampleText: 'C₁ × V₁ ＝ C₂ × V₂',
    exampleKind: 'formula',
    seed: 2
  });
  assert.ok(subscript.question, subscript.reason);
  assert.equal(subscript.question.answer.slots.length, 1);
  assert.equal(subscript.question.answer.slots[0].accept[0], 'C₂ × V₂');
  assert.equal(
    gradeFormulaCloze(subscript.question.answer, ['V₂ × C₂']).score,
    1,
    '乘法交换律等价写法应判对'
  );
});

// ── 3d. 批次 1.5：错误定位 ─────────────────────────────────────────────

const BUG_STEPS = ['先核对患者身份', '然后准备给药器具', '接着按医嘱配药', '最后在给药前再次核对'];

test('错误定位：两步作答、定位 0.4 + 纠正 0.6、等价写法与定位错封顶', () => {
  const built = buildBugHunt({
    kpId: 1,
    kpTitle: '给药流程',
    steps: BUG_STEPS,
    pitfalls: ['不要先配药再核对身份，否则容易给错人'],
    seed: 5,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.subtype, 'bug_hunt');
  assert.equal(built.question.payload.mode, 'step');
  assert.ok(built.question.payload.lines.length >= 3);
  const payloadText = JSON.stringify(built.question.payload);
  assert.ok(!payloadText.includes(built.question.answer.value), 'payload 不能下发正确做法');
  assert.ok(!payloadText.includes('"locate"'));

  const truth = built.question.answer;
  const both = gradeBugHunt(truth, { locate: truth.locate, value: truth.value });
  assert.equal(both.isCorrect, true);
  assert.equal(both.score, 1);
  // 定位对但纠正错：只有 0.4
  const locateOnly = gradeBugHunt(truth, { locate: truth.locate, value: '不知道' });
  assert.equal(locateOnly.isCorrect, false);
  assert.equal(locateOnly.score, 0.4);
  // 定位错但纠正对：封顶 0.6，仍判错
  const wrongLocate = gradeBugHunt(truth, { locate: 99, value: truth.value });
  assert.equal(wrongLocate.isCorrect, false);
  assert.equal(wrongLocate.score, 0.6);
  // 等价写法：-r 与 --recursive 视为同一答案
  const flagTruth = { locate: 2, value: 'grep -r foo .', keywords: [] };
  assert.equal(gradeBugHunt(flagTruth, { locate: 2, value: 'grep --recursive foo .' }).score, 1);
  assert.equal(gradeBugHunt(flagTruth, { locate: 2, value: 'grep  --recursive   foo .' }).score, 1);
});

test('错误定位：易错句与步骤不足都不硬编，代码只做单处符号改写兜底', () => {
  assert.equal(buildBugHunt({ steps: BUG_STEPS, pitfalls: [] }).reason, 'no_pitfall_material');
  assert.equal(buildBugHunt({ steps: ['一步', '两步'], pitfalls: ['不要先做这个'] }).reason, 'too_few_steps');
  assert.equal(buildBugHunt({ steps: BUG_STEPS, pitfalls: ['不要先配药再核对身份'], codeText: '' }).question !== null, true);
  assert.equal(bugPitfallsOf(['不要先配药再核对身份，否则容易给错人'])[0].text, '先配药再核对身份');
  const fromCode = buildBugHunt({ kpId: 9, kpTitle: 'C 求和', steps: [], pitfalls: [], codeText: C_CODE, seed: 2 });
  assert.ok(fromCode.question, fromCode.reason);
  assert.equal(fromCode.question.payload.mode, 'code');
  const codeTruth = fromCode.question.answer;
  assert.equal(gradeBugHunt(codeTruth, { locate: codeTruth.locate, value: codeTruth.value }).score, 1);
  // 无任何素材：不出题
  assert.equal(buildBugHunt({ steps: [], pitfalls: [], codeText: '' }).reason, 'too_few_steps');
});

// ── 3e. 批次 1.5：案例判断 ─────────────────────────────────────────────

function caseDistractors() {
  return [
    { title: '给药核对', explanation: '给药前应核对患者姓名与药名。' },
    { title: '医疗废物', explanation: '医疗废物应按类别投放并登记。' }
  ];
}

test('案例判断：3–5 个选项、干扰项来自同课、漏选按比例与错选为零', () => {
  const built = buildCaseApply({
    kpId: 1,
    kpTitle: '无菌操作',
    explanation: '进行无菌操作时应先洗手并戴无菌手套。操作中手臂不得跨越无菌区。',
    pitfalls: ['不要用手直接接触无菌敷料'],
    points: [],
    distractors: caseDistractors(),
    seed: 7,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.subtype, 'case_apply');
  assert.ok(built.question.payload.optionCount >= 3 && built.question.payload.optionCount <= 5);
  assert.equal(built.question.payload.options.length, built.question.payload.optionCount);
  const texts = built.question.payload.options.map((option) => option.text);
  for (const item of caseDistractors()) {
    assert.ok(texts.some((text) => text.includes(item.title) || item.explanation.includes(text)));
  }
  assert.equal(JSON.stringify(built.question.payload).includes('"value"'), false);

  const truth = built.question.answer;
  const full = gradeCaseApply(truth, { indexes: truth.value });
  assert.equal(full.isCorrect, true);
  assert.equal(full.score, 1);
  if (truth.value.length > 1) {
    const partial = gradeCaseApply(truth, { indexes: truth.value.slice(0, 1) });
    assert.equal(partial.isCorrect, false);
    assert.ok(partial.score > 0 && partial.score < 1);
  }
  const wrong = gradeCaseApply(truth, { indexes: [0, 1, 2, 3, 4].slice(0, truth.value.length + 1) });
  assert.equal(wrong.score, 0);
  assert.equal(wrong.isCorrect, false);
  // 单选只认一个下标
  assert.equal(gradeCaseApply({ value: [2] }, { index: 2 }).score, 1);
  assert.equal(gradeCaseApply({ value: [2] }, { index: 1 }).score, 0);
});

test('案例判断：没有场景 / 选项不够 / 没有规则句都不出题', () => {
  assert.equal(
    buildCaseApply({
      kpTitle: '无菌操作',
      explanation: '进行无菌操作时应先洗手。',
      distractors: caseDistractors()
    }).reason,
    'no_case_material'
  );
  assert.equal(
    buildCaseApply({
      kpTitle: '无菌操作',
      explanation: '进行无菌操作时应先洗手。',
      pitfalls: ['不要用手直接接触伤口'],
      distractors: []
    }).reason,
    'no_distractors'
  );
  assert.equal(
    buildCaseApply({
      kpTitle: '无菌操作',
      explanation: '进行无菌操作时应先洗手。',
      pitfalls: ['不要用手直接接触伤口'],
      distractors: [caseDistractors()[0]]
    }).reason,
    'too_few_distractors'
  );
});

// ── 3f. 批次 1.5：路由与集成 ───────────────────────────────────────────

test('题型路由：概念→案例判断、计算→公式填空、实践→错误定位', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });

  seedPracticePlan(db, {
    courseId: 31,
    title: '护理操作规范',
    formType: 'concept',
    formSource: 'manual',
    kpCount: 3,
    exampleKind: 'none',
    exampleText: '',
    explanation: '进行无菌操作时应先洗手并戴无菌手套。操作中手臂不得跨越无菌区。',
    pitfalls: '["不要用手直接接触无菌敷料"]'
  });
  seedPracticePlan(db, {
    courseId: 32,
    title: '会计基础·折旧计算',
    formType: 'derivation',
    formSource: 'manual',
    kpCount: 2,
    exampleKind: 'formula',
    exampleText: 'S = a × b',
    explanation: '先确定原值；然后确定使用年限；接着计算年折旧额；最后登记入账。',
    pitfalls: '["不要忘记扣除残值"]'
  });
  seedPracticePlan(db, {
    courseId: 33,
    title: '护理给药操作',
    formType: 'practice',
    formSource: 'manual',
    kpCount: 2,
    exampleKind: 'none',
    exampleText: '',
    explanation: '先核对患者身份；然后准备给药器具；接着按医嘱配药；最后在给药前再次核对。',
    pitfalls: '["不要先配药再核对身份，否则容易给错人"]'
  });

  const concept = await review.taskGet({ taskId: 31 });
  assert.ok(concept.questions.some((question) => question.subtype === 'case_apply'), '概念型应出案例判断');
  assert.equal(concept.practice.caseApply.available, true);

  const derivation = await review.taskGet({ taskId: 32 });
  assert.ok(derivation.questions.some((question) => question.subtype === 'formula_cloze'), '计算型应出公式填空');
  assert.equal(derivation.practice.formulaCloze.available, true);

  const practice = await review.taskGet({ taskId: 33 });
  assert.ok(practice.questions.some((question) => question.subtype === 'bug_hunt'), '实践型应出错误定位');
  assert.equal(practice.practice.bugHunt.available, true);

  // 三类判分都能落库并写 judge_source
  const caseQuestion = concept.questions.find((question) => question.subtype === 'case_apply');
  const caseTruth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(caseQuestion.id).answer_json);
  const caseResult = await review.answerSubmit({
    questionId: caseQuestion.id,
    answer: { indexes: caseTruth.value },
    today: '2026-12-08',
    durationMs: 8888,
    pasted: true
  });
  assert.equal(caseResult.isCorrect, true);
  assert.equal(caseResult.score, 1);

  const formulaQuestion = derivation.questions.find((question) => question.subtype === 'formula_cloze');
  const formulaTruth = JSON.parse(
    db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(formulaQuestion.id).answer_json
  );
  const formulaResult = await review.answerSubmit({
    questionId: formulaQuestion.id,
    answer: { slots: formulaTruth.slots.map((slot) => slot.accept[0]) },
    today: '2026-12-08',
    durationMs: 1200
  });
  assert.equal(formulaResult.isCorrect, true);

  const bugQuestion = practice.questions.find((question) => question.subtype === 'bug_hunt');
  const bugTruth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(bugQuestion.id).answer_json);
  const bugResult = await review.answerSubmit({
    questionId: bugQuestion.id,
    answer: { locate: bugTruth.locate, value: bugTruth.value },
    today: '2026-12-08'
  });
  assert.equal(bugResult.isCorrect, true);

  const answerRow = db
    .prepare('SELECT judge_source, pasted, duration_ms FROM review_answer WHERE question_id = ? ORDER BY id DESC LIMIT 1')
    .get(caseQuestion.id);
  assert.equal(answerRow.judge_source, 'local');
  assert.equal(Number(answerRow.pasted), 1);
  assert.equal(Number(answerRow.duration_ms), 8888);
  db.close();
});

test('未出题空态：概念型缺案例素材时说明缺哪种素材，不静默退回简答', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  seedPracticePlan(db, {
    courseId: 34,
    title: '空白概念课',
    formType: 'concept',
    formSource: 'manual',
    withKps: false
  });
  const data = await review.taskGet({ taskId: 34 });
  assert.equal(data.questionTotal, 0);
  assert.equal(data.practice.caseApply.available, false);
  assert.equal(data.practice.caseApply.reason, 'no_case_material');
  assert.equal(data.emptyState.code, 'NO_PRACTICE_MATERIAL');
  assert.ok(data.emptyState.message.includes('案例'));
  db.close();
});

// ── 4. 迁移 ────────────────────────────────────────────────────────────

test('迁移 21/22/23/24：加列建缓存表、幂等、可回滚再升级', () => {
  const { db } = openDatabase({ file: ':memory:' });
  assert.equal(SCHEMA_VERSION, 24);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 24);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'review_code_lang_cache'").get());
  for (const column of ['form_type', 'form_confidence', 'form_signals_json', 'form_source', 'form_decided_at', 'form_prompted_at']) {
    assert.ok(columnsOf(db, 'course').includes(column), `course 缺列 ${column}`);
  }
  for (const column of ['subtype', 'payload_json', 'rubric_json', 'variant_seed', 'code_lang']) {
    assert.ok(columnsOf(db, 'review_question').includes(column), `review_question 缺列 ${column}`);
  }
  for (const column of ['duration_ms', 'judge_source', 'pasted']) {
    assert.ok(columnsOf(db, 'review_answer').includes(column), `review_answer 缺列 ${column}`);
  }
  for (const column of ['subtype', 'question_id', 'meta_json']) {
    assert.ok(columnsOf(db, 'review_log').includes(column), `review_log 缺列 ${column}`);
  }
  assert.deepEqual(migrate(db).applied, [], '重复 migrate 不应再应用迁移');

  const ts = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (1, 'fp', 'bilibili', '算法课', 'https://x', ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (1, 'notes', 'notes.docx', 0, 1, 's', ?, 'ready')`
  ).run(ts);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (1, 'review_markdown', 'practice', 0, 1, 's', ?, 'ready')`
  ).run(ts);
  // 测试只关心列与迁移：临时关掉外键，避免为 review_question 造整条任务链
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO review_question (task_id, course_id, seq, type, stem, answer_json, subtype, created_at)
     VALUES (1, 1, 1, 'fill', '题干', '{}', 'step_order', ?)`
  ).run(ts);
  db.exec('PRAGMA foreign_keys = ON');

  const rolledV22 = rollbackV22(db);
  assert.equal(rolledV22.rolledBack, true);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 21);
  const kinds = db.prepare('SELECT kind FROM artifact WHERE course_id = 1').all().map((row) => row.kind);
  assert.deepEqual(kinds, ['notes'], '回滚 v22 只删复习产物，笔记产物保留');

  const rolledV21 = rollbackV21(db);
  assert.equal(rolledV21.to, 20);
  assert.ok(!columnsOf(db, 'review_question').includes('subtype'));
  assert.ok(!columnsOf(db, 'course').includes('form_type'));

  const redone = migrate(db);
  assert.ok(redone.applied.includes('course-form-practice-questions'));
  assert.ok(redone.applied.includes('artifact-review-kinds'));
  assert.ok(redone.applied.includes('review-code-lang-cache'));
  assert.ok(redone.applied.includes('review-infer-deck-rules'));
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  db.close();
});

// ── 5. review 集成 ─────────────────────────────────────────────────────

test('代码课专项练习：生成步骤排序 + 代码补全，作答前不下发答案，判分写 review_log', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  seedPracticePlan(db);

  const data = await review.taskGet({ taskId: 19 });
  assert.equal(data.ok, true);
  const subtypes = data.questions.map((question) => question.subtype);
  assert.ok(subtypes.includes('step_order'));
  assert.ok(subtypes.includes('code_cloze'));
  assert.equal(data.questionTotal, data.questions.length);
  for (const question of data.questions) {
    assert.ok(question.payload, '新题型必须带 payload');
    assert.equal(Object.prototype.hasOwnProperty.call(question, 'answer_json'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(question, 'rubric_json'), false);
  }
  assert.equal(data.practice.stepOrder.available, true);
  assert.equal(data.practice.codeCloze.available, true);

  const step = data.questions.find((question) => question.subtype === 'step_order');
  const stepTruth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(step.id).answer_json);
  const swapped = [...stepTruth.order];
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const stepResult = await review.answerSubmit({
    questionId: step.id,
    answer: swapped,
    today: '2026-12-08',
    durationMs: 1234
  });
  assert.ok(stepResult.score > 0 && stepResult.score < 1);
  assert.equal(stepResult.isCorrect, false);
  assert.equal(Object.prototype.hasOwnProperty.call(stepResult, 'correctAnswer'), false);

  const cloze = data.questions.find((question) => question.subtype === 'code_cloze');
  const truth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(cloze.id).answer_json);
  const wrong = [...truth.blanks];
  wrong[0] = 'definitely_wrong';
  const clozeResult = await review.answerSubmit({
    questionId: cloze.id,
    answer: { blanks: wrong },
    today: '2026-12-08',
    durationMs: 2400,
    pasted: true
  });
  assert.equal(clozeResult.score, 0.75);
  assert.ok(clozeResult.feedback.includes('第 1 空'));
  assert.equal(Object.prototype.hasOwnProperty.call(clozeResult, 'correctAnswer'), false);

  // 重新进入任务时，上一轮的错空提示也要能恢复，而不是只剩「答错」。
  const refreshed = await review.taskGet({ taskId: 19 });
  const refreshedCloze = refreshed.questions.find((question) => question.id === cloze.id);
  assert.ok(refreshedCloze.lastFeedback.includes('第 1 空'));
  assert.deepEqual(refreshedCloze.lastAnswer.blanks, wrong);

  const answerRow = db.prepare('SELECT judge_source, pasted FROM review_answer WHERE question_id = ?').get(cloze.id);
  assert.equal(answerRow.judge_source, 'local');
  assert.equal(Number(answerRow.pasted), 1);
  const logRow = db
    .prepare('SELECT subtype, question_id, duration_ms FROM review_log WHERE question_id = ? ORDER BY id DESC LIMIT 1')
    .get(step.id);
  assert.equal(logRow.subtype, 'step_order');
  assert.equal(Number(logRow.question_id), step.id);
  assert.equal(Number(logRow.duration_ms), 1234);

  const manual = review.setKind({ courseId: 19, formType: 'derivation' });
  assert.equal(manual.ok, true);
  assert.equal(manual.formType, 'derivation');
  assert.equal(manual.kind, 'skill');
  const course = db.prepare('SELECT form_type, form_source, form_decided_at, review_kind FROM course WHERE id = 19').get();
  assert.equal(course.form_type, 'derivation');
  assert.equal(course.form_source, 'manual');
  assert.ok(Number(course.form_decided_at) > 0);
  assert.equal(course.review_kind, 'skill');
  const plan = db.prepare("SELECT kind FROM review_plan WHERE course_id = 19 AND status = 'active'").get();
  assert.equal(plan.kind, 'skill');
  db.close();
});

test('代码课无素材：practice 返回明确空态，代码补全不硬造', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  seedPracticePlan(db, { withKps: false });
  const data = await review.taskGet({ taskId: 19 });
  assert.equal(data.questionTotal, 0);
  assert.equal(data.emptyState.code, 'NO_PRACTICE_MATERIAL');
  assert.equal(data.practice.stepOrder.available, false);
  assert.equal(data.practice.stepOrder.reason, 'too_few_steps');
  assert.equal(data.practice.codeCloze.available, false);
  assert.equal(data.practice.codeCloze.reason, 'no_code_material');
  assert.ok(data.emptyState.message.includes('代码'));
  db.close();
});

test('代码题默认 Java：切 Python 生成一次，同语言再切命中缓存，旧作答保留', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const llm = fakeCodeLlm();
  const review = createReview({ store, pack: null, llm });
  seedPracticePlan(db, { exampleText: `\`\`\`c\n${C_CODE}\n\`\`\`` });

  const data = await review.taskGet({ taskId: 19 });
  const code = data.questions.find((question) => question.subtype === 'code_cloze');
  assert.ok(code, '应生成代码补全题');
  assert.equal(code.codeLang, 'java', '默认按 Java 出题');
  assert.equal(llm.state.calls, 1, '本地素材不是 Java，应调一次模型');
  assert.equal(code.payload.fallbackNotice, null);

  const truth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(code.id).answer_json);
  await review.answerSubmit({
    questionId: code.id,
    answer: { blanks: truth.blanks },
    today: '2026-12-08'
  });
  const answersBefore = Number(
    db.prepare('SELECT COUNT(*) AS n FROM review_answer WHERE question_id = ?').get(code.id).n
  );
  assert.equal(answersBefore, 1);

  const py = await review.codeLangGenerate({ questionId: code.id, lang: 'python' });
  assert.equal(py.ok, true);
  assert.equal(py.question.codeLang, 'python');
  assert.equal(py.cacheHit, false);
  assert.equal(llm.state.calls, 2, '切 Python 只触发一次生成');

  const pyAgain = await review.codeLangGenerate({ questionId: code.id, lang: 'python' });
  assert.equal(pyAgain.ok, true);
  assert.equal(pyAgain.cacheHit, true);
  assert.equal(pyAgain.question.codeLang, 'python');
  assert.equal(llm.state.calls, 2, '同语言再次切换命中缓存，不再调模型');

  const backToJava = await review.codeLangGenerate({ questionId: code.id, lang: 'java' });
  assert.equal(backToJava.cacheHit, true, '默认 Java 结果也应进入缓存');
  assert.equal(backToJava.question.codeLang, 'java');
  assert.equal(llm.state.calls, 2);

  const answersAfter = Number(
    db.prepare('SELECT COUNT(*) AS n FROM review_answer WHERE question_id = ?').get(code.id).n
  );
  assert.equal(answersAfter, answersBefore, '切换语言不能删除已有作答记录');
  db.close();
});

test('模型生成失败：回退该知识点已有素材并标注，不静默换语言', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const llm = fakeCodeLlm();
  const review = createReview({ store, pack: null, llm });
  seedPracticePlan(db, { exampleText: `\`\`\`c\n${C_CODE}\n\`\`\`` });
  const data = await review.taskGet({ taskId: 19 });
  const code = data.questions.find((question) => question.subtype === 'code_cloze');
  assert.equal(code.codeLang, 'java');
  assert.equal(llm.state.calls, 1);

  llm.state.fail = true;
  const result = await review.codeLangGenerate({ questionId: code.id, lang: 'python' });
  assert.equal(result.ok, true);
  assert.equal(result.fallback, true);
  assert.equal(result.question.codeLang, 'c', '回退到已有 C 素材，不静默换语言');
  assert.equal(result.question.payload.requestedLang, 'python');
  assert.equal(result.question.payload.fallbackNotice, '已回退，模型未生成该语言题目');
  assert.equal(llm.state.calls, 2);
  db.close();
});

test('旧 review.primary_lang 启动时清理，且不再影响出题语言', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const ts = Math.floor(Date.now() / 1000);
  db.prepare("INSERT INTO setting (key, value, updated_at) VALUES ('review.primary_lang', 'java', ?)").run(ts);
  const review = createReview({ store, pack: null, llm: null });
  assert.equal(db.prepare("SELECT value FROM setting WHERE key = 'review.primary_lang'").get(), undefined);
  seedPracticePlan(db, { exampleText: `\`\`\`c\n${C_CODE}\n\`\`\`` });
  const data = await review.taskGet({ taskId: 19 });
  const code = data.questions.find((question) => question.subtype === 'code_cloze');
  assert.equal(code.codeLang, 'c', '旧设置是 java，但没有模型时仍按已有 C 素材出题');
  assert.equal(code.payload.fallbackNotice, '已回退，模型未生成该语言题目');
  db.close();
});

// ── 6. 导出 ────────────────────────────────────────────────────────────

async function readApkgFrontBack(file) {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const buffer = await zip.file('collection.anki2').async('nodebuffer');
  const dir = tmpDir('cc-review-apkg-');
  const target = path.join(dir, 'collection.anki2');
  fs.writeFileSync(target, buffer);
  const db = new DatabaseSync(target);
  try {
    return db.prepare('SELECT flds FROM notes ORDER BY id').all().map((row) => String(row.flds).split('\x1f'));
  } finally {
    db.close();
  }
}

test('导出 scope=review：review_markdown / review_apkg 两种产物，Front 不含答案，重复导出复用', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  const { kpIds } = seedPracticePlan(db);
  const task = await review.taskGet({ taskId: 19 });
  const code = task.questions.find((question) => question.subtype === 'code_cloze');
  const truth = JSON.parse(db.prepare('SELECT answer_json FROM review_question WHERE id = ?').get(code.id).answer_json);
  const hiddenAnswer = truth.blanks[0];

  const artifacts = tmpDir('cc-review-export-');
  const exporter = createExport({
    store,
    pack: { dirsOf: () => ({ artifacts }) }
  });
  const result = await exporter.run({ courseId: 19, scope: 'review', formats: ['markdown', 'apkg'] });
  assert.equal(result.ok, true, result.error || result.reason);
  assert.equal(result.files.markdown.kind, 'review_markdown');
  assert.equal(result.files.apkg.kind, 'review_apkg');
  assert.ok(fs.existsSync(path.join(artifacts, '实践题', 'index.md')));
  assert.ok(fs.existsSync(path.join(artifacts, '实践题', '第2轮.md')));
  assert.ok(fs.existsSync(path.join(artifacts, '实践题', '实践题.apkg')));

  const markdown = fs.readFileSync(path.join(artifacts, '实践题', '第2轮.md'), 'utf8');
  const frontPart = markdown.replace(/<details>[\s\S]*?<\/details>/g, '');
  assert.ok(!frontPart.includes(hiddenAnswer), 'Markdown 题干区不能出现代码答案');
  assert.ok(markdown.includes('<details>'), '答案必须折叠在后面');

  const fields = await readApkgFrontBack(result.files.apkg.path);
  assert.ok(fields.length > 0);
  assert.ok(fields.every((row) => !row[0].includes(hiddenAnswer)), 'Anki Front 不能出现答案');
  assert.ok(
    fields.some((row) => row[1].includes(hiddenAnswer)),
    'Anki Back 必须包含答案'
  );

  const artifactKinds = db
    .prepare("SELECT kind FROM artifact WHERE course_id = 19 AND kind LIKE 'review%' ORDER BY kind")
    .all()
    .map((row) => row.kind);
  assert.deepEqual(artifactKinds, ['review_apkg', 'review_markdown']);

  const again = await exporter.run({ courseId: 19, scope: 'review', formats: ['markdown', 'apkg'] });
  assert.equal(again.ok, true);
  assert.equal(again.reused, true, '未变化时应复用，而不是重复写产物');
  assert.ok(kpIds.length > 0);
  db.close();
});
