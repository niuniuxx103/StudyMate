/**
 * 从桌面端本机 SQLite（cc.db）导出 Web 版需要的本地样本。
 *
 * 只读：Open 时 readOnly，不写回任何桌面端数据。
 * 用法：node apps/web/tools/export-sample.mjs <cc.db 路径> [输出 json 路径]
 * 说明：WAL 数据库需要可写的 -shm，若源库在只读目录下，先复制 cc.db 到可写目录再运行。
 *
 * 导出物只留在本地（sample.json 已被 .gitignore 忽略），仓库里内置的是
 * 完全虚构的 sample.demo.json。导出时会把家目录替换成占位符，避免把
 * 用户名带进任何后续要分享的文件。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbPath = process.argv[2];
const outPath = process.argv[3] || path.resolve('apps/web/src/data/sample.json');
if (!dbPath || !fs.existsSync(dbPath)) {
  console.error('用法：node export-sample.mjs <cc.db> [out.json]');
  process.exit(1);
}

const HOME = os.homedir();
/** 课程目录根：默认放在家目录下的 CourseCompanion，可用 CC_COURSES_ROOT 覆盖。 */
const COURSES_ROOT = process.env.CC_COURSES_ROOT || path.join(HOME, 'Documents', 'CourseCompanion', 'courses');
/** 路径脱敏：把家目录及其下的产品目录替换成占位符。 */
const maskPath = (value) => {
  let out = String(value ?? '');
  out = out.split(path.join(HOME, 'Documents', 'CourseCompanion')).join('<userData>');
  out = out.split(path.join(HOME, 'AppData', 'Roaming', 'CourseCompanion')).join('<userData>');
  out = out.split(HOME).join('<user>');
  return out;
};
const envIds = (name) =>
  String(process.env[name] || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item > 0);

const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (sql, ...params) => db.prepare(sql).all(...params);
const one = (sql, ...params) => db.prepare(sql).get(...params);

/** Web 演示的“今天”：固定成导出时的本机日期，保证轮次到期状态可复现。 */
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** 要导出的课程 id：默认取最近打开的两门，可用 CC_REVIEW_IDS / CC_LIBRARY_IDS 覆盖。 */
const REVIEW_COURSES = envIds('CC_REVIEW_IDS');
const LIBRARY_ONLY = envIds('CC_LIBRARY_IDS');
const ACTIVE_KPS = `(SELECT count(*) FROM knowledge_point k WHERE k.course_id=c.id AND k.state='active')`;

const text = (value, max = 400) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** 页面标题常带平台后缀，渲染层多处也会再剥一次；导出时统一去掉，避免复习执行器标题截断。 */
const courseTitle = (value) => String(value ?? '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
const parseJson = (value, fallback) => {
  try {
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
};

/* ---------- 课程库 ---------- */
const courseRows = all(
  `SELECT c.id, c.fingerprint, c.platform, c.title, c.up_name, c.zone, c.url, c.total_duration_ms,
          c.created_at, c.last_seen_at, c.series_id, c.series_order, c.season_id, c.season_title,
          ${ACTIVE_KPS} AS kps,
          (SELECT count(*) FROM transcript_segment t WHERE t.course_id=c.id) AS segs,
          (SELECT count(*) FROM slide s WHERE s.course_id=c.id) AS slides
     FROM course c
    WHERE c.deleted_at IS NULL
    ORDER BY c.last_seen_at DESC`
).filter((row) => {
  // 去掉自测夹具（E2E 换课测试 / QA 验证课 / 压测占位），线上不出现开发痕迹。
  const title = courseTitle(row.title);
  if (!title || title === 'undefined') return false;
  return !/^(E2E\s|QA\s*验证课|哔哩哔哩\s*-\s*内存压测)/i.test(title);
});

if (!REVIEW_COURSES.length && courseRows[0]) REVIEW_COURSES.push(Number(courseRows[0].id));
if (!LIBRARY_ONLY.length && courseRows[1]) LIBRARY_ONLY.push(Number(courseRows[1].id));

const seriesRows = all('SELECT * FROM series ORDER BY sort_order ASC, id ASC');

const courses = courseRows.map((row) => ({
  id: Number(row.id),
  fingerprint: row.fingerprint,
  platform: row.platform,
  title: courseTitle(row.title),
  upName: row.up_name,
  zone: row.zone,
  url: row.url,
  totalDurationMs: Number(row.total_duration_ms || 0),
  createdAt: Number(row.created_at) * 1000,
  lastSeenAt: Number(row.last_seen_at) * 1000,
  source: 'capture',
  seriesId: row.series_id == null ? null : Number(row.series_id),
  seriesOrder: row.series_order == null ? null : Number(row.series_order),
  seasonId: row.season_id,
  seasonTitle: row.season_title,
  pages: []
}));

const series = seriesRows.map((row) => ({
  id: Number(row.id),
  title: row.title,
  kind: row.kind,
  origin: row.origin,
  sortOrder: Number(row.sort_order),
  createdAt: Number(row.created_at) * 1000,
  updatedAt: Number(row.updated_at) * 1000
}));

const sessions = {};
for (const row of all(
  `SELECT course_id, count(*) sessions, min(started_at) first, max(coalesce(ended_at, started_at)) last,
          sum(max(0, coalesce(ended_at, started_at) - started_at)) dur
     FROM session GROUP BY course_id`
)) {
  sessions[String(row.course_id)] = {
    sessions: Number(row.sessions),
    firstStartedAt: Number(row.first) * 1000,
    lastEndedAt: Number(row.last) * 1000,
    durationMs: Number(row.dur || 0) * 1000
  };
}

const counts = {};
for (const row of courseRows) {
  counts[String(row.id)] = { kps: Number(row.kps || 0), transcripts: Number(row.segs || 0), slides: Number(row.slides || 0) };
}

const artifacts = {};
for (const row of all(
  "SELECT course_id, kind, path, state, generated_at FROM artifact WHERE state <> 'failed' ORDER BY generated_at ASC"
)) {
  const id = String(row.course_id);
  artifacts[id] = artifacts[id] || {};
  const item = {
    exists: true,
    stale: false,
    path: maskPath(row.path),
    generatedAt: Number(row.generated_at) * 1000
  };
  if (row.kind === 'slides_pdf') artifacts[id].deck = item;
  if (row.kind === 'notes') artifacts[id].notes = item;
  if (row.kind === 'study_plan') artifacts[id].plan = item;
  if (row.kind === 'review_plan') artifacts[id].review = item;
}
for (const id of Object.keys(artifacts)) {
  artifacts[id].artifactsDir = null;
  for (const kind of ['deck', 'notes', 'plan', 'review']) {
    artifacts[id][kind] = artifacts[id][kind] || { exists: false, stale: false, path: null };
  }
}

/* ---------- 课程目录（资料页目录聚合） ---------- */
const coursesRoot = COURSES_ROOT;
const dirs = [];
if (fs.existsSync(coursesRoot)) {
  for (const name of fs.readdirSync(coursesRoot)) {
    const full = path.join(coursesRoot, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    let files = 0;
    let sizeBytes = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const next = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(next);
        else {
          files += 1;
          try {
            sizeBytes += fs.statSync(next).size;
          } catch {
            /* 忽略单文件失败 */
          }
        }
      }
    };
    let artifactsList = [];
    try {
      const artDir = path.join(full, 'artifacts');
      if (fs.existsSync(artDir)) artifactsList = fs.readdirSync(artDir).slice(0, 24);
      walk(full);
    } catch {
      /* 忽略无权限目录 */
    }
    dirs.push({ name, mtimeMs: stat.mtimeMs, artifacts: artifactsList, sizeBytes, files });
  }
}

/* ---------- 知识点 / 字幕 ---------- */
const kps = {};
const transcripts = {};
for (const courseId of [...REVIEW_COURSES, ...LIBRARY_ONLY]) {
  const rows = all(
    `SELECT id, seq, title, summary, points_json, tags_json, start_ms, end_ms
       FROM knowledge_point WHERE course_id = ? AND state='active' ORDER BY seq ASC LIMIT 24`,
    courseId
  );
  kps[String(courseId)] = rows.map((row) => ({
    id: Number(row.id),
    seq: Number(row.seq),
    title: text(row.title, 80),
    summary: text(row.summary, 600),
    points: parseJson(row.points_json, []).map((item) => text(item, 200)),
    tags: parseJson(row.tags_json, []),
    startMs: Number(row.start_ms || 0),
    endMs: Number(row.end_ms || 0)
  }));

  const official = one("SELECT count(*) n FROM transcript_segment WHERE course_id=? AND source='official_sub'", courseId);
  const source = Number(official?.n || 0) > 0 ? 'official_sub' : 'asr';
  const segRows = all(
    `SELECT start_ms, end_ms, text FROM transcript_segment
      WHERE course_id = ? AND source = ? AND length(text) > 4
      ORDER BY start_ms ASC LIMIT 120`,
    courseId,
    source
  );
  transcripts[String(courseId)] = segRows.map((row) => ({
    startMs: Number(row.start_ms),
    endMs: Number(row.end_ms),
    text: text(row.text, 220)
  }));
}

/* ---------- 对话 ---------- */
const threadRows = all(
  `SELECT t.id, t.course_id, t.title, t.source, t.kind, t.created_at, t.updated_at,
          (SELECT count(*) FROM chat_message m WHERE m.thread_id=t.id) n,
          (SELECT content FROM chat_message m WHERE m.thread_id=t.id ORDER BY m.id ASC LIMIT 1) first
     FROM chat_thread t
    WHERE t.kind = 'normal' OR t.kind = 'review_feynman'
    ORDER BY t.updated_at DESC LIMIT 12`
);
const threads = [];
const threadMessages = {};
for (const row of threadRows) {
  const msgs = all(
    'SELECT id, role, content, created_at, anchor_ms, model, tokens_in, tokens_out, latency_ms, refs_json FROM chat_message WHERE thread_id=? ORDER BY id ASC LIMIT 40',
    row.id
  );
  if (!msgs.length) continue;
  threads.push({
    id: Number(row.id),
    courseId: row.course_id == null ? null : Number(row.course_id),
    courseTitle: row.course_id == null ? null : text(courseRows.find((c) => Number(c.id) === Number(row.course_id))?.title, 80),
    title: text(row.title, 120),
    contextOff: false,
    source: row.source === 'float' ? 'float' : 'workbench',
    preview: text(msgs[msgs.length - 1]?.content, 80),
    firstUser: text(msgs.find((m) => m.role === 'user')?.content, 80),
    messageCount: Number(row.n || msgs.length),
    createdAt: Number(row.created_at) * 1000,
    updatedAt: Number(row.updated_at) * 1000
  });
  threadMessages[String(row.id)] = msgs.map((m) => ({
    id: Number(m.id),
    threadId: Number(row.id),
    role: m.role,
    content: m.content,
    createdAt: Number(m.created_at) * 1000,
    anchorMs: m.anchor_ms == null ? null : Number(m.anchor_ms),
    model: m.model,
    tokensIn: m.tokens_in == null ? null : Number(m.tokens_in),
    tokensOut: m.tokens_out == null ? null : Number(m.tokens_out),
    latencyMs: m.latency_ms == null ? null : Number(m.latency_ms),
    refs: parseJson(m.refs_json, null)
  }));
}

/* ---------- 用量 ---------- */
const usage = all(
  `SELECT ts, course_id, kind, model, prompt_tokens, cached_tokens, completion_tokens, cost_cny
     FROM usage_event ORDER BY ts ASC`
).map((row) => ({
  ts: Number(row.ts) * 1000,
  courseId: row.course_id == null ? null : Number(row.course_id),
  kind: row.kind,
  model: row.model,
  promptTokens: Number(row.prompt_tokens || 0),
  cachedTokens: Number(row.cached_tokens || 0),
  completionTokens: Number(row.completion_tokens || 0),
  costCny: Number(row.cost_cny || 0)
}));

/* ---------- 复习：计划 / 轮次 / 任务 ---------- */
const ROUND_TASKS = {
  1: ['inference', 'exercise', 'feynman', 'mindmap'],
  2: ['mindmap', 'exercise'],
  3: ['mindmap', 'exercise'],
  4: ['inference', 'mindmap', 'feynman', 'exercise', 'summary']
};
const TASK_LABELS = {
  inference: '线索推理',
  mindmap: '思维导图',
  feynman: '费曼讲解',
  exercise: '专项练习',
  summary: '总结复盘'
};

const plans = [];
const rounds = [];
const tasks = [];
const clues = {};
const questions = {};
const mindmaps = {};
const feynman = {};

const planRows = all(
  `SELECT * FROM review_plan WHERE status='active' AND course_id IN (${REVIEW_COURSES.join(',')}) ORDER BY id ASC`
);
for (const plan of planRows) {
  const courseId = Number(plan.course_id);
  const course = courseRows.find((c) => Number(c.id) === courseId);
  if (!course) continue;
  plans.push({
    id: Number(plan.id),
    courseId,
    kind: plan.kind,
    anchorDate: plan.anchor_date,
    status: 'active'
  });
  const roundRows = all('SELECT * FROM review_round WHERE plan_id=? ORDER BY round_no ASC', plan.id);
  roundRows.forEach((round, index) => {
    const roundId = Number(round.id);
    const dueDate = round.due_date;
    const priorOpen = roundRows.slice(0, index).some((prev) => prev.due_date <= today);
    const status = dueDate <= today && !priorOpen ? 'available' : 'locked';
    rounds.push({
      id: roundId,
      planId: Number(plan.id),
      courseId,
      roundNo: Number(round.round_no),
      offsetDays: Number(round.offset_days),
      dueDate,
      status,
      taskTotal: 0,
      taskDone: 0,
      tasks: []
    });
    for (const kind of ROUND_TASKS[Number(round.round_no)] || []) {
      const taskId = roundId * 10 + (['inference', 'exercise', 'feynman', 'mindmap', 'summary'].indexOf(kind) + 1);
      tasks.push({
        id: taskId,
        roundId,
        courseId,
        kind,
        label: TASK_LABELS[kind],
        dayKey: dueDate,
        status: 'pending',
        required: true
      });
    }
  });
}

/** 真实线索：直接沿用 review_clue（按新任务 id 重新挂载，只取第 1 轮线索任务）。 */
const courseKpsOf = (courseId) => kps[String(courseId)] || [];
for (const task of tasks.filter((item) => item.kind === 'inference')) {
  const realTaskId = all(
    `SELECT t.id FROM review_task t JOIN review_round r ON r.id=t.round_id
      WHERE r.course_id=? AND r.round_no=? AND t.kind='inference'`,
    task.courseId,
    rounds.find((r) => r.id === task.roundId)?.roundNo
  )[0];
  const rows = realTaskId
    ? all('SELECT * FROM review_clue WHERE task_id=? ORDER BY round_index, seq', realTaskId.id)
    : [];
  if (rows.length) {
    clues[String(task.id)] = rows.map((row, index) => ({
      id: task.id * 1000 + index + 1,
      seq: Number(row.seq),
      roundIndex: Number(row.round_index || 0),
      text: text(row.text, 220),
      isCorrect: Number(row.is_valid) === 1,
      chainIndex: row.chain_index == null ? null : Number(row.chain_index),
      kpId: row.kp_id == null ? null : Number(row.kp_id)
    }));
    continue;
  }
  // 没有真实线索的课程：用本课真实知识点造三轮线索（成立项取要点原句，干扰项取别处要点）。
  const list = courseKpsOf(task.courseId);
  const built = [];
  const plan = [
    [4, 2],
    [4, 2],
    [5, 3]
  ];
  let seq = 1;
  let chain = 1;
  plan.forEach(([valid, wrong], roundIndex) => {
    for (let i = 0; i < valid; i += 1) {
      const kp = list[(roundIndex * 4 + i) % list.length];
      const point = kp?.points?.[(roundIndex + i) % Math.max(1, kp.points.length)] || kp?.summary || kp?.title;
      built.push({
        id: task.id * 1000 + seq,
        seq: roundIndex * 100 + i * 2 + 1,
        roundIndex,
        text: text(point, 200),
        isCorrect: true,
        chainIndex: chain++,
        kpId: kp?.id ?? null
      });
      seq += 1;
    }
    for (let i = 0; i < wrong; i += 1) {
      const kp = list[(roundIndex * 5 + i + 7) % list.length];
      built.push({
        id: task.id * 1000 + seq,
        seq: roundIndex * 100 + i * 2 + 2,
        roundIndex,
        text: text(kp?.points?.[i] || kp?.summary || '与本轮核心无关的说法', 200),
        isCorrect: false,
        chainIndex: null,
        kpId: kp?.id ?? null
      });
      seq += 1;
    }
  });
  clues[String(task.id)] = built;
}

/** 真实导图：读取 review_mindmap 指向的 JSON；没有的课程按真实知识点 + 线索链现搭一棵。 */
for (const task of tasks.filter((item) => item.kind === 'mindmap')) {
  const row = one(
    `SELECT m.path FROM review_mindmap m JOIN review_round r ON r.id=m.round_id WHERE r.course_id=? ORDER BY r.round_no ASC LIMIT 1`,
    task.courseId
  );
  let payload = null;
  if (row?.path && fs.existsSync(row.path)) {
    payload = JSON.parse(fs.readFileSync(row.path, 'utf8'));
  }
  if (!payload) {
    const course = courseRows.find((c) => Number(c.id) === task.courseId);
    const list = courseKpsOf(task.courseId).slice(0, 12);
    const nodes = [{ id: 'root', label: text(course?.title, 60), parent: null, kind: 'root', weak: false }];
    list.forEach((kp, index) => {
      const id = `kp-${kp.id}`;
      nodes.push({ id, label: kp.title, parent: 'root', kind: 'branch', weak: index % 5 === 3, order: index });
      (kp.points || []).slice(0, 3).forEach((point, pointIndex) => {
        nodes.push({ id: `pt-${kp.id}-${pointIndex}`, label: text(point, 60), parent: id, kind: 'point', weak: false, order: pointIndex });
      });
    });
    payload = {
      version: 1,
      courseId: task.courseId,
      round: rounds.find((r) => r.id === task.roundId)?.roundNo || 1,
      generatedAt: new Date().toISOString(),
      title: text(course?.title, 60),
      source: 'local',
      nodes,
      edges: nodes.filter((node) => node.parent).map((node) => ({ from: node.parent, to: node.id }))
    };
  }
  payload = { ...payload, courseId: task.courseId, round: rounds.find((r) => r.id === task.roundId)?.roundNo || 1 };
  mindmaps[String(task.id)] = payload;
}

/** 出题：从真实知识点派生单选 / 多选 / 填空 / 简答，答案留在导出侧，不下发渲染层。 */
for (const task of tasks.filter((item) => item.kind === 'exercise')) {
  const list = courseKpsOf(task.courseId).filter((kp) => kp.points.length >= 2);
  if (list.length < 4) continue;
  const kpA = list[0];
  const kpB = list[1];
  const kpC = list[2];
  const kpD = list[3];
  const options = [kpA.points[0], kpB.points[1] || kpB.points[0], kpC.points[0], kpD.points[kpD.points.length - 1]];
  const multi = [kpB.points[0], kpB.points[1] || kpB.summary, kpD.points[0], kpC.points[1] || kpC.summary];
  const fillKeywords = (kpC.title.match(/[\u4e00-\u9fa5]{2,4}/g) || []).slice(0, 2);
  const shortKeywords = (kpA.points[0] || kpA.summary)
    .split(/[，。、；：:,.()（）]/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 3)
    .slice(0, 3);
  questions[String(task.id)] = [
    {
      id: task.id * 100 + 1,
      seq: 1,
      type: 'single',
      stem: `下列哪一条最贴近「${kpA.title}」的核心结论？`,
      options,
      answer: { value: 0 },
      explanation: `原文：${text(kpA.points[0], 120)}`,
      kpId: kpA.id
    },
    {
      id: task.id * 100 + 2,
      seq: 2,
      type: 'multi',
      stem: `关于「${kpB.title}」，下列说法正确的是？（多选）`,
      options: multi,
      answer: { value: [0, 1] },
      explanation: `「${kpB.title}」的要点见第 1、2 项；其余两项来自别的知识点。`,
      kpId: kpB.id
    },
    {
      id: task.id * 100 + 3,
      seq: 3,
      type: 'fill',
      stem: `填空：${text(kpC.summary, 120)}（能概括这段内容的关键词是？）`,
      options: [],
      answer: { keywords: fillKeywords.length ? fillKeywords : [kpC.title.slice(0, 4)] },
      explanation: `参考答案关键词：${fillKeywords.join(' / ')}`,
      kpId: kpC.id
    },
    {
      id: task.id * 100 + 4,
      seq: 4,
      type: 'short',
      stem: `用自己的话说明「${kpA.title}」解决什么问题、怎么做。`,
      options: [],
      answer: { keywords: shortKeywords.length ? shortKeywords : [kpA.title.slice(0, 4)] },
      explanation: `评分看这些关键词是否讲清楚：${shortKeywords.join(' / ')}`,
      kpId: kpA.id
    }
  ];
}

/** 费曼：优先用真实复习对话；没有的课程给一条真实知识点引出的开场。 */
for (const task of tasks.filter((item) => item.kind === 'feynman')) {
  const round = all('SELECT feynman_thread_id FROM review_round WHERE id=?', task.roundId)[0];
  const msgs = round?.feynman_thread_id ? threadMessages[String(round.feynman_thread_id)] : null;
  if (msgs?.length) {
    feynman[String(task.id)] = msgs;
    continue;
  }
  const kp = courseKpsOf(task.courseId)[0];
  feynman[String(task.id)] = [
    {
      id: task.id * 1000 + 1,
      threadId: task.taskId || 0,
      role: 'assistant',
      content: kp
        ? `老师，我从「${kp.title}」开始有点没底：你能用自己的话讲讲它到底解决什么问题吗？`
        : '老师，这一节我还有点模糊，你能先用自己的话讲一遍核心思路吗？',
      createdAt: Date.now(),
      refs: { gapType: 'concept', gap: '还没听到你对核心概念的定义', quoted: '', targets: [], hits: [], from: 'opening' }
    }
  ];
}

/** 打卡：真实库为空，按“前几天复习过”的演示状态播几条；今天到期的那一轮留空，完成后会走补卡。 */
const checkins = [
  { day: '2026-12-07', backfilled: false },
  { day: '2026-12-09', backfilled: false },
  { day: '2026-12-11', backfilled: false }
].filter((item) => item.day <= today);

const sample = {
  generatedAt: new Date().toISOString(),
  source: {
    db: path.basename(dbPath),
    schemaVersion: Number(one('PRAGMA user_version')?.user_version || 0),
    today,
    reviewCourses: REVIEW_COURSES
  },
  today,
  courses,
  series,
  sessions,
  counts,
  artifacts,
  dirs,
  kps,
  transcripts,
  chats: { threads, messages: threadMessages },
  usage,
  review: { plans, rounds, tasks, clues, questions, mindmaps, feynman, checkins }
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(sample), 'utf8');
console.log(
  `导出完成 ${outPath}\n课程 ${courses.length} / 系列 ${series.length} / 计划 ${plans.length} / 轮次 ${rounds.length} / 任务 ${tasks.length} / 题目 ${Object.keys(questions).length} / 线索任务 ${Object.keys(clues).length} / 导图 ${Object.keys(mindmaps).length} / 对话 ${threads.length} / 字幕课程 ${Object.keys(transcripts).length}`
);
