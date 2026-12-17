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
  buildCodeCloze,
  buildStepOrder,
  detectCourseLanguage,
  extractCodeVariants,
  gradeCodeCloze,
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
  { courseId = 19, title = '算法讲解063【必备】双向广搜', withKps = true, exampleText = CODE } = {}
) {
  const ts = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at, form_type, form_confidence)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?, 'code', 0.88)`
  ).run(courseId, `fp-${courseId}`, title, `https://example.com/${courseId}`, ts, ts);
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
  for (let i = 1; i <= 2; i += 1) {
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
     VALUES (?, ?, 'detailed', 'test-v1', ?, ?, 'code', '["忘记标记已访问"]', '[]', '["原文摘录"]', 'sh', 'ready', ?, ?)`
  ).run(
    courseId,
    kpIds[0],
    '先初始化队列；然后标记已访问；接着扩展一层；最后回溯路径。',
    exampleText,
    ts,
    ts
  );
  return { ts, kpIds };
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

test('语言标记与多语言变体：课程语言优先，另一份作为换语言再练一次', () => {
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
  const built = buildCodeCloze({
    kpId: 5,
    kpTitle: '双向广搜',
    codeText: multi,
    courseLang: 'python',
    seed: 15,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'python');
  assert.equal(built.question.payload.variants.length, 1);
  assert.equal(built.question.payload.variants[0].lang, 'java');
  const variantAnswer = built.question.answer.variants[0].blanks;
  const graded = gradeCodeCloze(built.question.answer, { variantIndex: 1, blanks: variantAnswer });
  assert.equal(graded.isCorrect, true);
  assert.equal(graded.score, 1);
});

test('主语言命中：用户选 Java 时优先 Java 示例，不回退也不标注', () => {
  const multi = `\`\`\`python\n${PY_CODE}\n\`\`\`\n\n\`\`\`java\n${JAVA_CODE}\n\`\`\``;
  const built = buildCodeCloze({
    kpId: 7,
    kpTitle: '双向广搜',
    codeText: multi,
    courseLang: 'python',
    preferredLang: 'java',
    seed: 17,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'java');
  assert.equal(built.question.payload.languageNotice, null);
  assert.ok(built.question.payload.variants.some((item) => item.lang === 'python'));
});

test('主语言缺失：回退课程语言并标注「本课示例为 C」', () => {
  const built = buildCodeCloze({
    kpId: 8,
    kpTitle: 'C 语言求和',
    codeText: `\`\`\`c\n${C_CODE}\n\`\`\``,
    courseLang: 'c',
    preferredLang: 'java',
    seed: 18,
    roundNo: 2
  });
  assert.ok(built.question, built.reason);
  assert.equal(built.question.codeLang, 'c');
  assert.equal(built.question.payload.languageNotice, '本课示例为 C，已按课程语言出题。');
});

test('C/Java 语言规则拒绝缺少分号与关键字不匹配的代码', () => {
  const badC = '#include <stdio.h>\nint main() {\n  int n = 3\n  printf("%d", n);\n  return 0;\n}';
  assert.equal(analyzeCodeMaterial(badC, 'C 语言', 'c').reason, 'missing_semicolon');
  const badJava = 'public void run() {\n  int n = 1;\n  n = n + 1;\n  return;\n}';
  assert.equal(analyzeCodeMaterial(badJava, 'Java', 'java').reason, 'language_keyword_missing');
});

// ── 4. 迁移 ────────────────────────────────────────────────────────────

test('迁移 21/22：只加列、幂等、可回滚再升级', () => {
  const { db } = openDatabase({ file: ':memory:' });
  assert.equal(SCHEMA_VERSION, 22);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 22);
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
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 22);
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

test('代码课多语言示例：课程语言优先，Java 作为换语言变体随题目下发', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  seedPracticePlan(db, {
    title: 'Python 算法讲解063【必备】双向广搜',
    exampleText: `\`\`\`java\n${JAVA_CODE}\n\`\`\`\n\n\`\`\`python\n${PY_CODE}\n\`\`\``
  });
  const data = await review.taskGet({ taskId: 19 });
  const code = data.questions.find((question) => question.subtype === 'code_cloze');
  assert.ok(code, '应生成代码补全题');
  assert.equal(code.codeLang, 'python', '课程标题是 Python，应优先 Python 示例');
  // variants 留在库里供后端选，但下发给前端时只保留选中的一份。
  assert.equal(code.payload.variants, undefined);
  const stored = JSON.parse(
    db.prepare('SELECT payload_json FROM review_question WHERE id = ?').get(code.id).payload_json
  );
  assert.equal(stored.variants.length, 1);
  assert.equal(stored.variants[0].lang, 'java');
  assert.ok(stored.variants[0].blankCount >= 3);
  assert.equal(Object.prototype.hasOwnProperty.call(code, 'answer_json'), false);
  db.close();
});

test('切换主语言后旧代码题失效，按新偏好重出而不是复用 Python 题', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  seedPracticePlan(db, {
    title: 'Python 算法讲解063【必备】双向广搜',
    exampleText: `\`\`\`python\n${PY_CODE}\n\`\`\`\n\n\`\`\`java\n${JAVA_CODE}\n\`\`\``
  });
  const first = await review.taskGet({ taskId: 19 });
  const firstCode = first.questions.find((question) => question.subtype === 'code_cloze');
  assert.equal(firstCode.codeLang, 'python');

  const changed = review.codeLangSet({ primaryLang: 'java' });
  assert.equal(changed.ok, true);
  assert.equal(changed.primaryLang, 'java');
  assert.ok(changed.invalidated >= 1);

  const second = await review.taskGet({ taskId: 19 });
  const secondCode = second.questions.find((question) => question.subtype === 'code_cloze');
  assert.ok(secondCode, '切换偏好后应重新生成代码题');
  assert.equal(secondCode.codeLang, 'java');
  // SQLite 会复用被删行的 id，用题目内容确认是重出而不是复用旧题。
  assert.notEqual(secondCode.payload.template, firstCode.payload.template);
  assert.equal(review.codeLangGet().primaryLang, 'java');
  assert.equal(review.codeLangSet({ primaryLang: 'ruby' }).ok, false);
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
