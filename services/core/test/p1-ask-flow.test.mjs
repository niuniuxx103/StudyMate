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
    /* v15 系列身份：内存桩只保持与真实 store 同名同签名，供 p1 走同一条链路 */
    coursesByCanonical(canonicalKey) {
      return [...courses.values()].filter((c) => c.canonicalKey === canonicalKey);
    },
    setCourseIdentity(courseId, identity) {
      const course = courses.get(courseId);
      if (!course) return null;
      const next = {
        ...course,
        canonicalKey: identity.canonicalKey,
        courseIdentity: identity.layer,
        episodeNo: identity.episodeNo ?? null
      };
      courses.set(courseId, next);
      return next;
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
  assert.equal(started.course.platform, 'bilibili_desktop');
  assert.equal(started.course.timeReliable, false);
  assert.equal(p1.status().course.timeReliable, false);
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

test('桌面端提问不把时间码交给模型，浏览器来源仍标记时间可用', async () => {
  const { openDatabase } = await import('../src/db.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { createP2 } = await import('../src/p2.mjs');
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const prompts = [];
  const llm = {
    keyInfo: () => ({ ready: true }),
    chatStream: async ({ messages }) => {
      prompts.push(messages.map((item) => item.content).join('\n'));
      return {
        content: '从两端一起找（见 12:34），也可以看 [03:20]。',
        model: 'test',
        usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1 },
        costCny: 0,
        priceVersion: 't',
        estimated: false
      };
    }
  };
  const p2 = createP2({ store, llm });
  const p1 = createP1({ store, dataDir: os.tmpdir() });

  const started = p1.desktopStart({ title: '桌面算法课', aid: 123 });
  assert.equal(started.ok, true);
  const desktopId = started.courseId;
  store.addTranscriptSegments(desktopId, null, [
    { startMs: 200000, endMs: 206000, text: '双向广搜从两端一起找', source: 'official_sub' }
  ]);
  store.addKnowledgePoint({
    courseId: desktopId,
    seq: 1,
    title: '双向广搜',
    summary: '从两端一起找',
    points: ['两端同时扩展'],
    spans: [[200000, 240000]],
    contentHash: 'desk-kp-1'
  });

  const desk = await p2.chatSend({ courseId: desktopId, message: '双向广搜怎么找' });
  assert.equal(desk.ok, true);
  assert.ok(desk.refs.length > 0);
  assert.ok(desk.refs.every((ref) => ref.timeReliable === false && ref.startMs === 200000));
  assert.equal(/\d{1,2}:\d{2}/.test(prompts.at(-1) || ''), false, prompts.at(-1));

  let saved = null;
  for (let i = 0; i < 20 && !saved; i += 1) {
    saved = store.listChatMessages(desk.thread.id, 10).find((item) => item.role === 'assistant');
    if (!saved) await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.ok(saved, '回答应落库');
  const rawAnswer = '从两端一起找（见 12:34），也可以看 [03:20]。';
  assert.equal(saved.content, rawAnswer);
  assert.equal(saved.timeReliable, false);
  const row = db.prepare('SELECT content, time_reliable FROM chat_message WHERE id = ?').get(saved.id);
  assert.equal(row.content, rawAnswer);
  assert.equal(row.time_reliable, 0);
  const { stripVideoClocks } = await import('../src/p2.mjs');
  assert.equal(stripVideoClocks(saved.content), '从两端一起找，也可以看。');
  const kept = db.prepare('SELECT start_ms FROM knowledge_point WHERE course_id = ?').get(desktopId);
  assert.equal(kept.start_ms, 200000);

  const web = store.upsertCourse({
    fingerprint: 'fp-web-time',
    platform: 'bilibili',
    title: '网页算法课',
    url: 'https://www.bilibili.com/video/BV1web',
    totalDurationMs: 600000
  });
  store.addTranscriptSegments(web.id, null, [
    { startMs: 10000, endMs: 16000, text: '网页里可以直接跳到那一秒', source: 'official_sub' }
  ]);
  store.addKnowledgePoint({
    courseId: web.id,
    seq: 1,
    title: '时间跳转',
    summary: '点一下就到',
    points: ['使用播放器时间'],
    spans: [[10000, 16000]],
    contentHash: 'web-kp-1'
  });
  const webSent = await p2.chatSend({ courseId: web.id, message: '怎么跳转' });
  assert.equal(webSent.ok, true);
  assert.ok(webSent.refs.every((ref) => ref.timeReliable === true));
  let webSaved = null;
  for (let i = 0; i < 20 && !webSaved; i += 1) {
    webSaved = store.listChatMessages(webSent.thread.id, 10).find((item) => item.role === 'assistant');
    if (!webSaved) await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.equal(webSaved?.content, rawAnswer);
  assert.equal(webSaved?.timeReliable, true);
});

test('stripVideoClocks 保留 IP、钟点、比例和 URL', async () => {
  const { stripVideoClocks, kpTextForStore } = await import('../src/p2.mjs');
  const cases = [
    ['127.0.0.1:17890', '127.0.0.1:17890'],
    ['明天 10:30 开会', '明天 10:30 开会'],
    ['画幅 16:9', '画幅 16:9'],
    ['https://example.com/watch?t=12:34', 'https://example.com/watch?t=12:34'],
    ['（12:34-13:05）', ''],
    ['这段在 3:20 处讲了 IOC', '这段讲了 IOC'],
    // 剥完不能留空格：中文里多一格很显眼
    ['那一页他讲到这里 12:34 才收尾', '那一页他讲到这里才收尾'],
    ['第 12 分钟 03:20 讲到公式', '第 12 分钟讲到公式'],
    ['引用 [kp:743] [20:11–21:30] 两处', '引用 [kp:743] 两处'],
    ['在 3:20 处讲了 IOC', '讲了 IOC']
  ];
  for (const [input, expected] of cases) {
    assert.equal(stripVideoClocks(input), expected, input);
  }
  assert.equal(cases.slice(0, 4).every(([input, expected]) => stripVideoClocks(input) === expected), true);
  assert.equal(kpTextForStore('（12:34）', '第1段'), '第1段');
  assert.equal(kpTextForStore('这段在 3:20 处讲了 IOC', '第1段'), '这段讲了 IOC');
  assert.throws(() => kpTextForStore('（12:34）', '  '), /剥离后为空/);
});

test('历史桌面端对话按课程回填 time_reliable，正文保持原文', async () => {
  const { openDatabase, migrate } = await import('../src/db.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const desk = store.upsertCourse({
    fingerprint: 'fp-old-desk',
    platform: 'bilibili_desktop',
    title: '旧桌面课',
    url: 'bilibili-desktop://window/old'
  });
  const web = store.upsertCourse({
    fingerprint: 'fp-old-web',
    platform: 'bilibili',
    title: '旧网页课',
    url: 'https://www.bilibili.com/video/BV1old'
  });
  const deskThread = store.createThread(desk.id, '旧桌面对话');
  const webThread = store.createThread(web.id, '旧网页对话');
  const loose = store.createThread(null, '通用对话');
  const insert = db.prepare(`
    INSERT INTO chat_message (thread_id, role, content, time_reliable, created_at)
    VALUES (?, 'assistant', ?, 1, 1)
  `);
  const deskText = '这段在 3:20 处讲了 IOC';
  const webText = '见 12:34 可以跳转';
  insert.run(deskThread.id, deskText);
  insert.run(webThread.id, webText);
  insert.run(loose.id, '明天 10:30 开会');
  db.exec('ALTER TABLE chat_message DROP COLUMN time_reliable');
  db.exec('PRAGMA user_version = 13');
  migrate(db);
  const rows = db.prepare(`
    SELECT thread_id, content, time_reliable FROM chat_message ORDER BY id
  `).all();
  assert.deepEqual(
    rows.map((row) => [row.thread_id, row.content, row.time_reliable]),
    [
      [deskThread.id, deskText, 0],
      [webThread.id, webText, 1],
      [loose.id, '明天 10:30 开会', 1]
    ]
  );
});
