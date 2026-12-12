/**
 * P1 授权询问时机回归：
 * - 进入课程页发起一次询问
 * - 同页面 tick 不重复询问
 * - 开启/结束后撤回询问，且同一页面不再补弹
 * - 进入另一门课重新询问
 * - 桌面客户端采集（含结束）不走授权窗
 *
 * 运行：node --test services/core/test/p1-ask-flow.test.mjs
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';

import { createP1 } from '../src/p1.mjs';

function memoryStore() {
  const courses = new Map();
  const sessions = new Map();
  const jobs = new Map();
  let courseSeq = 0;
  let sessionSeq = 0;
  return {
    upsertCourse(input) {
      const existing = [...courses.values()].find((c) => c.fingerprint === input.fingerprint);
      const course = {
        id: existing ? existing.id : (courseSeq += 1),
        autoPolicy: 'ask',
        suppressUntil: null,
        totalDurationMs: input.totalDurationMs || 0,
        ...input
      };
      courses.set(course.id, course);
      return course;
    },
    openSessionOf(courseId) {
      return [...sessions.values()].find((s) => s.courseId === courseId) || null;
    },
    beginSession({ courseId, source }) {
      const id = (sessionSeq += 1);
      sessions.set(id, { id, courseId, startedAt: Date.now(), mode: 'text_only', source: source || 'auto' });
      return id;
    },
    getSession(id) {
      return sessions.get(id) || null;
    },
    endSession(id) {
      sessions.delete(id);
    },
    setJobState(jobId, state) {
      const job = { id: jobId, state, checkpoint: { coverage: [] } };
      jobs.set(jobId, job);
      return job;
    },
    ensureJob(courseId) {
      if (!jobs.has(courseId)) jobs.set(courseId, { id: courseId, state: 'running', checkpoint: { coverage: [] } });
      return jobs.get(courseId);
    },
    getIngestJob() {
      return { id: 1, state: 'running', checkpoint: { coverage: [] } };
    },
    updateCheckpoint() {},
    courseSummary() {
      return { slides: 0, coverage: [], transcript: { segments: 0, chars: 0 } };
    },
    transcriptStats() {
      return { segments: 0, chars: 0, minStartMs: 0, maxEndMs: 0, langs: [] };
    },
    allTranscript() {
      return [];
    },
    putSceneCache() {},
    getCourse(fp) {
      return [...courses.values()].find((c) => c.fingerprint === fp) || null;
    },
    getCourseById(id) {
      return courses.get(id) || null;
    },
    recentDesktopCourses() {
      return [];
    },
    recentDesktopTotal() {
      return 0;
    },
    setCoursePolicy(id, patch) {
      const course = courses.get(id);
      Object.assign(course, patch);
      return course;
    },
    setCourseDuration(id, ms) {
      const course = courses.get(id);
      if (course) course.totalDurationMs = ms;
      return course;
    },
    recoverInterrupted() {
      return { sessions: 0 };
    }
  };
}

function makeP1() {
  return createP1({
    store: memoryStore(),
    dataDir: os.tmpdir(),
    log: () => {},
    emit: () => {},
    requestExtension: () => true
  });
}

function biliPage(url, title, extra = {}) {
  return {
    url,
    title,
    playing: true,
    currentTime: 10,
    duration: 1200,
    parts: 1,
    zone: '知识',
    tabId: 1,
    hasVideo: true,
    ...extra
  };
}

const COURSE_A = biliPage(
  'https://www.bilibili.com/video/BV1xx411c7mD',
  '算法讲解069【必备】从递归入手三维动态规划_哔哩哔哩_bilibili'
);
const COURSE_B = biliPage(
  'https://www.bilibili.com/video/BV1yy411c7mE',
  '数据结构 第3讲 栈与队列_哔哩哔哩_bilibili'
);

test('进入课程页发起询问，同一页面不重复', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  const first = p1.status().ask;
  assert.ok(first && first.id, '进入课程后应有 ask');
  assert.match(first.title, /算法讲解069/);
  p1.onPageState({ ...COURSE_A, currentTime: 12 });
  assert.equal(p1.status().ask?.id, first.id, '同一页面 tick 不应换新 ask');
});

test('开启后撤回询问', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  const res = p1.consent('allow');
  assert.equal(res.ok, true);
  assert.ok(p1.status().session, '开启后应有会话');
  assert.equal(p1.status().ask, null, '开启后应撤回询问');
});

test('结束会话不补弹，同一页面 tick 也不补弹', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  p1.consent('allow');
  p1.endSession('no-window');
  assert.equal(p1.status().ask, null, '结束会话后不应有 ask');
  p1.onPageState({ ...COURSE_A, playing: false });
  assert.equal(p1.status().ask, null, '结束后同页面 tick 不应补 ask');
});

test('进入另一门课程重新询问', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  p1.consent('allow');
  p1.endSession('user');
  p1.onPageState(COURSE_B);
  assert.ok(p1.status().ask, '新课程应重新询问');
  assert.match(p1.status().ask.title, /数据结构/);
});

test('手动结束伴学后同一页面静默', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  p1.consent('allow');
  p1.manualStop('user_manual');
  assert.equal(p1.status().ask, null);
  p1.onPageState(COURSE_A);
  assert.equal(p1.status().ask, null, '手动结束后不应立刻弹回授权窗');
});

test('离开课程页撤回询问', () => {
  const p1 = makeP1();
  p1.onPageState(COURSE_A);
  assert.ok(p1.status().ask);
  p1.onPageState(
    biliPage('https://www.bilibili.com/', '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', {
      duration: 0,
      hasVideo: false,
      zone: ''
    })
  );
  assert.equal(p1.status().ask, null, '离开课程页后询问应撤回');
});

test('桌面客户端采集不走授权窗，结束后也不补弹', () => {
  const p1 = makeP1();
  const started = p1.desktopStart({ title: 'springboot(2026)从入门到精通' });
  assert.equal(started.ok, true);
  assert.equal(p1.status().ask, null, '桌面采集没有授权询问');

  p1.desktopStop('no-window');
  assert.equal(p1.status().scene, null, '关闭窗口后候选场景应清空');
  assert.equal(p1.status().ask, null);

  p1.onDesktopPageState({
    platform: 'bilibili_desktop',
    url: 'bilibili-desktop://window/springboot',
    title: 'springboot(2026)从入门到精通',
    playing: false,
    currentTime: 3000,
    duration: 3600
  });
  assert.equal(p1.status().ask, null, '桌面结束后 tick 不应补 ask');
});
