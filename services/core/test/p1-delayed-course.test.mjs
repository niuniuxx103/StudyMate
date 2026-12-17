/**
 * 回归：延迟建课 —— 浏览器候选页在用户点“允许开启伴学”之前不写 course 表。
 * 覆盖：
 *  - 只打开/停留候选页：有询问，但库里 0 门课，status.course 为 null
 *  - 暂不 / 本次不再询问：仍然不建课，也不重复弹窗
 *  - 允许：此时才落库，身份走 identity.mjs
 *  - 已存在的课程再次进入：复用原课程，不产生重复行
 *  - 手动开启：照旧可直接建课
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';

import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createP1 } from '../src/p1.mjs';

const BASE = {
  playing: true,
  currentTime: 3,
  duration: 1957,
  parts: 1,
  zone: null,
  tabId: 1,
  hasVideo: true
};
const PAGE_A = {
  ...BASE,
  url: 'https://www.bilibili.com/video/BV1ATPQz5ETB?p=36',
  title: '036-配合@Builder注解的@Singular注解_哔哩哔哩_bilibili',
  duration: 1284
};
const PAGE_B = {
  ...BASE,
  url: 'https://www.bilibili.com/video/BV1AnotherVideo1',
  title: 'Python 零基础入门教程_哔哩哔哩_bilibili',
  tabId: 2
};
const PAGE_C = {
  ...BASE,
  url: 'https://www.bilibili.com/video/BV1ManualStart01',
  title: 'Java 并发编程入门_哔哩哔哩_bilibili',
  tabId: 3
};

function makeP1() {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const p1 = createP1({
    store,
    dataDir: os.tmpdir(),
    log: () => {},
    emit: () => {},
    requestExtension: () => true
  });
  return { p1, store, db };
}

function courseCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM course').get().n);
}

test('候选页只询问不落库：未允许前 course 表 0 行，拒绝/静音也不建课', () => {
  const { p1, db } = makeP1();

  p1.onPageState(PAGE_A);
  assert.ok(p1.status().ask?.id, '候选页应发起询问');
  assert.equal(p1.status().course, null, '未允许前对外不暴露课程');
  assert.equal(courseCount(db), 0, '未允许前不应写 course 表');
  assert.equal(p1.status().capture.paused.reason, 'no-session');
  assert.match(p1.status().capture.paused.message, /等待确认/);

  // 同一页面持续上报（播放器每秒 tick）也不能偷偷建课
  p1.onPageState(PAGE_A);
  p1.onPageState(PAGE_A);
  assert.equal(courseCount(db), 0);

  // 暂不：不建课，也不再问
  assert.equal(p1.consent('deny').ok, true);
  assert.equal(courseCount(db), 0);
  p1.onPageState(PAGE_A);
  assert.equal(p1.status().ask, null);
  assert.equal(courseCount(db), 0);

  // 换另一门课：询问后选“本次不再询问”，同样不建课
  p1.onPageState(PAGE_B);
  assert.ok(p1.status().ask?.id, '换课应重新询问');
  assert.equal(p1.consent('mute').ok, true);
  assert.equal(courseCount(db), 0);
  p1.onPageState(PAGE_B);
  assert.equal(p1.status().ask, null, '静音后本轮不再询问');
  assert.equal(p1.status().consent.state, 'suppressed');
  assert.equal(courseCount(db), 0);
});

test('点允许后才建课；同一课程重复进入复用原行；手动开启照旧建课', () => {
  const { p1, db } = makeP1();

  p1.onPageState(PAGE_A);
  const allowed = p1.consent('allow');
  assert.equal(allowed.ok, true);
  assert.equal(courseCount(db), 1, '允许后落库 1 门课');
  const courseId = p1.status().course.id;
  assert.ok(courseId > 0);
  assert.equal(p1.status().course.canonicalKey, 'bvid:BV1ATPQz5ETB#p36');
  assert.ok(p1.status().session);
  assert.equal(p1.captureCheck({}).active, true);

  // 离开再回到同一集：复用已有课程，不新增行
  p1.onPageState({ ...BASE, url: 'https://www.bilibili.com/', title: '哔哩哔哩', hasVideo: false, duration: 0 });
  p1.onPageState(PAGE_A);
  assert.equal(courseCount(db), 1);
  assert.equal(p1.status().course.id, courseId);

  // 手工“开始伴学”仍按显式操作直接建课
  p1.onPageState(PAGE_C);
  const started = p1.manualStart();
  assert.equal(started.ok, true);
  assert.equal(courseCount(db), 2, '手动开启产生一门新课');
  assert.ok(p1.status().course?.id);
});