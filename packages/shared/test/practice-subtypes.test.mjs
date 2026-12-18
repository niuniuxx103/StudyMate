/**
 * 专项练习题型契约：批次 1.5 新增 formula_cloze / case_apply，
 * 并确认 bug_hunt 仍沿用已预留的常量（三端只从 @cc/shared 取）。
 * 运行：npm run test:shared
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { QUESTION_SUBTYPE_LABELS, QUESTION_SUBTYPES } from '../src/index.js';

test('题型常量：三类新题型齐全，标签可用于导出与界面', () => {
  assert.equal(QUESTION_SUBTYPES.FORMULA_CLOZE, 'formula_cloze');
  assert.equal(QUESTION_SUBTYPES.BUG_HUNT, 'bug_hunt');
  assert.equal(QUESTION_SUBTYPES.CASE_APPLY, 'case_apply');
  assert.equal(QUESTION_SUBTYPE_LABELS.formula_cloze, '公式填空');
  assert.equal(QUESTION_SUBTYPE_LABELS.bug_hunt, '错误定位');
  assert.equal(QUESTION_SUBTYPE_LABELS.case_apply, '案例判断');
});

test('题型常量：批次 1 已落地的 step_order / code_cloze 不回归', () => {
  assert.equal(QUESTION_SUBTYPES.STEP_ORDER, 'step_order');
  assert.equal(QUESTION_SUBTYPES.CODE_CLOZE, 'code_cloze');
  assert.equal(QUESTION_SUBTYPE_LABELS.step_order, '步骤排序');
  assert.equal(QUESTION_SUBTYPE_LABELS.code_cloze, '代码补全');
  for (const value of Object.values(QUESTION_SUBTYPES)) {
    assert.equal(typeof QUESTION_SUBTYPE_LABELS[value], 'string');
  }
});
