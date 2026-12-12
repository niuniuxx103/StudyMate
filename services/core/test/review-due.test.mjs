import test from 'node:test';
import assert from 'node:assert/strict';
import { computeReviewDue } from '../src/bubble.mjs';

const at = (y, m, d, h = 10) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();

test('D+0：未到期，返回下一次 D+1', () => {
  const anchor = at(2026, 11, 20);
  const due = computeReviewDue({ now: at(2026, 11, 20, 18), generatedAt: anchor, exists: true, stale: false });
  assert.equal(due.status, 'scheduled');
  assert.equal(due.nextDueN, 1);
  assert.equal(due.nextDueOffset, 1);
  assert.equal(due.anchorSource, 'artifact.generated_at');
});

test('D+1：第 1 遍到期', () => {
  const due = computeReviewDue({ now: at(2026, 11, 21, 9), generatedAt: at(2026, 11, 20), exists: true, stale: false });
  assert.equal(due.status, 'due');
  assert.equal(due.dueN, 1);
  assert.equal(due.dueDate, '2026-11-21');
});

test('D+3：第 2 遍到期', () => {
  const due = computeReviewDue({ now: at(2026, 11, 23, 9), generatedAt: at(2026, 11, 20), exists: true, stale: false });
  assert.equal(due.status, 'due');
  assert.equal(due.dueN, 2);
});

test('D+7：第 3 遍到期', () => {
  const due = computeReviewDue({ now: at(2026, 11, 27, 9), generatedAt: at(2026, 11, 20), exists: true, stale: false });
  assert.equal(due.status, 'due');
  assert.equal(due.dueN, 3);
});

test('D+2：未到期，下一次第 2 遍', () => {
  const due = computeReviewDue({ now: at(2026, 11, 22, 9), generatedAt: at(2026, 11, 20), exists: true, stale: false });
  assert.equal(due.status, 'scheduled');
  assert.equal(due.nextDueN, 2);
  assert.equal(due.nextDueOffset, 3);
});

test('D+10：已过期，按最近一遍第 3 遍并可回溯', () => {
  const due = computeReviewDue({ now: at(2026, 11, 30, 9), generatedAt: at(2026, 11, 20), exists: true, stale: false });
  assert.equal(due.status, 'overdue');
  assert.equal(due.dueN, 3);
  assert.equal(due.overdueDays, 3);
  assert.equal(due.anchorSource, 'artifact.generated_at');
});

test('缺失产物：弱表述锚点', () => {
  const due = computeReviewDue({ now: at(2026, 11, 21), generatedAt: 0, exists: false });
  assert.equal(due.status, 'missing');
  assert.equal(due.anchorSource, 'artifact-missing');
});

test('生成时间非法：弱表述锚点', () => {
  const due = computeReviewDue({ now: at(2026, 11, 21), generatedAt: 0, exists: true });
  assert.equal(due.status, 'invalid');
  assert.equal(due.anchorSource, 'artifact-invalid');
});

test('计划重新生成（stale）：弱表述锚点', () => {
  const due = computeReviewDue({ now: at(2026, 11, 21), generatedAt: at(2026, 11, 20), exists: true, stale: true });
  assert.equal(due.status, 'stale');
  assert.equal(due.anchorSource, 'artifact-stale');
});
