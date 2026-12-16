/**
 * 复习流程的浏览器实现。
 *
 * 契约与 services/core/src/review.mjs 的 IPC 返回保持一致（字段名照抄），
 * 只是把 SQLite 换成 sample.json + sessionStorage：
 * - 计划/轮次/任务/线索/题目/导图来自真实库导出；
 * - 进度（任务状态、点对线索、作答判定、费曼对话、打卡）写进 WebState.review。
 */
import { clip, sampleReady, type SampleClue, type SampleData, type SampleKp, type SampleQuestion } from './sample';
import { notify, persist, state } from './store';

const DAY_MS = 86400000;
const TASK_STATUS = {
  pending: 'pending',
  in_progress: 'in_progress',
  done: 'done'
} as const;
const WRONG_CLUE_HINTS = [
  '这条线索还差一点，再回原文里核对一下。',
  '先别急着下结论，它可能来自别的知识点。',
  '这条线索有点飘，看看它和本节核心是不是同一件事。',
  '慢一点，成立与否要看它能不能被本节内容直接支撑。'
];

export const todayOf = (sample: SampleData) => sample.today;

function addDays(key: string, delta: number) {
  const date = new Date(`${key}T00:00:00`);
  date.setDate(date.getDate() + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const monthStart = (key: string) => `${key.slice(0, 7)}-01`;
function monthEnd(key: string) {
  const date = new Date(`${monthStart(key)}T00:00:00`);
  date.setMonth(date.getMonth() + 1);
  date.setDate(0);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 首次访问：把样本里的轮次状态、打卡与对话落到本地状态。 */
export function seedReview(sample: SampleData) {
  const review = state.review;
  for (const round of sample.review.rounds) {
    if (!review.rounds[String(round.id)]) {
      review.rounds[String(round.id)] = { status: round.status as never, currentTaskId: null };
    }
  }
  if (!state.seeded) {
    for (const item of sample.review.checkins) {
      review.checkins[item.day] = { backfilled: item.backfilled, at: Date.now() };
    }
    state.seeded = true;
  }
  refreshRounds(sample);
}

export function taskRows(sample: SampleData, roundId: number) {
  return sample.review.tasks.filter((task) => task.roundId === roundId).sort((a, b) => a.id - b.id);
}

function taskById(sample: SampleData, taskId: number) {
  return sample.review.tasks.find((task) => task.id === taskId) || null;
}

export function roundById(sample: SampleData, roundId: number) {
  return sample.review.rounds.find((round) => round.id === roundId) || null;
}

function taskStatus(taskId: number): 'pending' | 'in_progress' | 'done' {
  return state.review.tasks[String(taskId)]?.status || 'pending';
}

function roundStatus(roundId: number) {
  return state.review.rounds[String(roundId)]?.status || 'locked';
}

export function mapTask(sample: SampleData, taskId: number) {
  const task = taskById(sample, taskId);
  if (!task) return null;
  const progress = state.review.tasks[String(task.id)];
  return {
    id: task.id,
    roundId: task.roundId,
    courseId: task.courseId,
    kind: task.kind,
    label: task.label,
    dayKey: task.dayKey,
    status: taskStatus(task.id),
    required: true,
    completedAt: progress?.completedAt ? Math.round(progress.completedAt / 1000) : null,
    progress: null
  };
}

export function mapRound(sample: SampleData, roundId: number) {
  const round = roundById(sample, roundId);
  if (!round) return null;
  const tasks = taskRows(sample, roundId).map((task) => mapTask(sample, task.id)!)!;
  const total = tasks.filter((task) => task.required).length;
  const done = tasks.filter((task) => task.required && task.status === 'done').length;
  const progress = state.review.rounds[String(roundId)];
  return {
    id: round.id,
    planId: round.planId,
    roundNo: round.roundNo,
    offsetDays: round.offsetDays,
    dueDate: round.dueDate,
    status: progress?.status || round.status,
    score: progress?.score ?? null,
    startedAt: progress?.startedAt ? Math.round(progress.startedAt / 1000) : null,
    completedAt: progress?.completedAt ? Math.round(progress.completedAt / 1000) : null,
    currentTaskId: progress?.currentTaskId ?? null,
    taskTotal: total,
    taskDone: done,
    tasks
  };
}

/** 与 core 的 refreshPlan 同规则：前一轮完成才解锁下一轮，到日子才变成可复习。 */
export function refreshRounds(sample: SampleData) {
  const today = todayOf(sample);
  for (const plan of sample.review.plans) {
    const rounds = sample.review.rounds.filter((round) => round.planId === plan.id).sort((a, b) => a.roundNo - b.roundNo);
    let prevDone = true;
    for (const round of rounds) {
      const current = state.review.rounds[String(round.id)] || {
        status: round.status as never,
        currentTaskId: null
      };
      let next = current.status;
      if (current.status === 'completed') {
        prevDone = true;
        state.review.rounds[String(round.id)] = current;
        continue;
      }
      if (prevDone) {
        next = round.dueDate <= today ? (current.status === 'in_progress' ? 'in_progress' : 'available') : 'locked';
      } else {
        next = 'locked';
      }
      state.review.rounds[String(round.id)] = { ...current, status: next as never };
      prevDone = false;
    }
  }
}

function activeFrom(sample: SampleData) {
  const anchors = sample.review.plans.map((plan) => plan.anchorDate).sort();
  return anchors[0] || todayOf(sample);
}

function monthCalendar(sample: SampleData) {
  const today = todayOf(sample);
  const start = monthStart(today);
  const end = monthEnd(today);
  const from = activeFrom(sample);
  const days: Array<Record<string, unknown>> = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    const hit = state.review.checkins[day];
    days.push({
      day,
      checked: Boolean(hit),
      backfilled: Boolean(hit?.backfilled),
      source: hit ? (hit.backfilled ? 'backfill' : 'auto') : null,
      future: day > today,
      today: day === today,
      beforeStart: day < from,
      missed: day < today && day >= from && !hit
    });
  }
  const checkedDays = Object.keys(state.review.checkins).filter((day) => day >= start && day <= end);
  // 连续打卡：从今天（或昨天）往前数。
  let cursor = state.review.checkins[today] ? today : addDays(today, -1);
  let current = 0;
  while (state.review.checkins[cursor]) {
    current += 1;
    cursor = addDays(cursor, -1);
  }
  let longest = 0;
  let run = 0;
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (state.review.checkins[day]) {
      run += 1;
      longest = Math.max(longest, run);
    } else run = 0;
  }
  return {
    month: today.slice(0, 7),
    start,
    end,
    today,
    days,
    activeFrom: from,
    checkedCount: checkedDays.length,
    backfillCount: checkedDays.filter((day) => state.review.checkins[day]?.backfilled).length,
    streak: { current, longest }
  };
}

function kpCount(sample: SampleData, courseId: number) {
  return sample.counts[String(courseId)]?.kps || 0;
}

function guessKind(sample: SampleData, courseId: number) {
  const plan = sample.review.plans.find((item) => item.courseId === courseId);
  return plan?.kind || 'memory';
}

function courseBrief(sample: SampleData, courseId: number) {
  const course = sample.courses.find((item) => item.id === courseId);
  return {
    id: courseId,
    title: course?.title || `#${courseId}`,
    reviewKind: guessKind(sample, courseId),
    kpCount: kpCount(sample, courseId)
  };
}

export async function bootstrap(): Promise<Record<string, unknown>> {
  const sample = await sampleReady;
  refreshRounds(sample);
  const today = todayOf(sample);
  const calendar = monthCalendar(sample);
  const todayPlan: Array<Record<string, unknown>> = [];
  const fullPlan: Array<Record<string, unknown>> = [];
  for (const plan of sample.review.plans) {
    const rounds = sample.review.rounds
      .filter((round) => round.planId === plan.id)
      .sort((a, b) => a.roundNo - b.roundNo)
      .map((round) => mapRound(sample, round.id)!)
      .filter(Boolean);
    const course = courseBrief(sample, plan.courseId);
    fullPlan.push({
      courseId: plan.courseId,
      title: course.title,
      kind: plan.kind,
      anchorDate: plan.anchorDate,
      kpCount: course.kpCount,
      canGenerate: course.kpCount > 0,
      rounds
    });
    for (const round of rounds) {
      if (round.status === 'completed' || round.status === 'locked') continue;
      if (round.dueDate > today) continue;
      todayPlan.push({
        courseId: plan.courseId,
        title: course.title,
        kind: plan.kind,
        kpCount: course.kpCount,
        canGenerate: course.kpCount > 0,
        planId: plan.id,
        roundId: round.id,
        roundNo: round.roundNo,
        dueDate: round.dueDate,
        overdueDays: Math.max(
          0,
          Math.round((new Date(`${today}T00:00:00`).getTime() - new Date(`${round.dueDate}T00:00:00`).getTime()) / DAY_MS)
        ),
        status: round.status,
        currentTaskId: round.currentTaskId,
        taskTotal: round.taskTotal,
        taskDone: round.taskDone,
        estimatedMin: Math.min(20, round.roundNo === 1 ? 18 : round.roundNo === 4 ? 18 : 12)
      });
    }
  }
  todayPlan.sort(
    (a, b) => Number(b.overdueDays) - Number(a.overdueDays) || Number(a.courseId) - Number(b.courseId)
  );
  return {
    ok: true,
    today,
    created: 0,
    calendar,
    todayPlan,
    fullPlan,
    completions: state.review.completions,
    canGenerateAny: todayPlan.some((item) => item.canGenerate)
  };
}

export async function startRound(payload: { courseId?: number; roundId?: number }) {
  const sample = await sampleReady;
  const today = todayOf(sample);
  refreshRounds(sample);
  let round = null;
  if (payload.roundId) round = roundById(sample, Number(payload.roundId));
  else if (payload.courseId) {
    const plan = sample.review.plans.find((item) => item.courseId === Number(payload.courseId));
    if (plan) {
      round =
        sample.review.rounds
          .filter((item) => item.planId === plan.id && roundStatus(item.id) !== 'completed')
          .sort((a, b) => a.roundNo - b.roundNo)[0] || null;
    }
  }
  if (!round) return { ok: false, message: '没有可开始的复习轮次' };
  const course = courseBrief(sample, round.courseId);
  if (roundStatus(round.id) === 'completed') {
    return { ok: true, completed: true, round: mapRound(sample, round.id), course };
  }
  const priorOpen = sample.review.rounds.some(
    (item) =>
      item.planId === round!.planId && item.roundNo < round!.roundNo && roundStatus(item.id) !== 'completed'
  );
  if (priorOpen) return { ok: false, message: '前一轮还未完成，暂时不能开始这一轮' };
  if (round.dueDate > today) return { ok: false, message: '这一轮还没到复习日期' };
  const progress = state.review.rounds[String(round.id)] || { status: 'available', currentTaskId: null };
  const tasks = taskRows(sample, round.id);
  let currentTaskId = progress.currentTaskId;
  const currentRow = tasks.find((task) => task.id === currentTaskId);
  if (!currentRow || taskStatus(currentRow.id) === 'done') {
    currentTaskId = tasks.find((task) => taskStatus(task.id) !== 'done')?.id ?? null;
  }
  state.review.rounds[String(round.id)] = {
    ...progress,
    status: 'in_progress',
    startedAt: progress.startedAt || Date.now(),
    currentTaskId
  };
  persist();
  notify();
  return { ok: true, round: mapRound(sample, round.id), currentTaskId, course };
}

function clueState(sample: SampleData, taskId: number) {
  const rows: SampleClue[] = sample.review.clues[String(taskId)] || [];
  const totalRounds = rows.length ? Math.max(...rows.map((row) => row.roundIndex)) + 1 : 0;
  const solved = new Set(state.review.cluesSolved[String(taskId)] || []);
  const byRound = new Map<number, SampleClue[]>();
  for (const row of rows) {
    const list = byRound.get(row.roundIndex) || [];
    list.push(row);
    byRound.set(row.roundIndex, list);
  }
  const validOf = (index: number) => (byRound.get(index) || []).filter((row) => row.isCorrect);
  let roundIndex = 0;
  while (roundIndex < totalRounds) {
    const valid = validOf(roundIndex);
    if (!valid.length) break;
    if (valid.filter((row) => solved.has(row.id)).length < valid.length) break;
    roundIndex += 1;
  }
  const rounds = Array.from({ length: totalRounds }, (_, index) => {
    const valid = validOf(index);
    return {
      roundIndex: index,
      validTotal: valid.length,
      validDone: valid.filter((row) => solved.has(row.id)).length
    };
  });
  const currentRows = roundIndex < totalRounds ? byRound.get(roundIndex) || [] : [];
  const currentValid = currentRows.filter((row) => row.isCorrect);
  const chainRows = rows
    .filter((row) => row.isCorrect && solved.has(row.id))
    .sort(
      (a, b) =>
        a.roundIndex - b.roundIndex ||
        Number(a.chainIndex ?? 9999) - Number(b.chainIndex ?? 9999) ||
        a.seq - b.seq
    );
  return {
    clues: currentRows.map((row) => ({
      id: row.id,
      seq: row.seq,
      roundIndex: row.roundIndex,
      text: row.text,
      kpId: row.kpId,
      solved: solved.has(row.id)
    })),
    clueTotal: rounds.reduce((sum, item) => sum + item.validTotal, 0),
    clueSolved: chainRows.length,
    roundIndex,
    roundTotal: totalRounds,
    roundValid: currentValid.length,
    roundSolved: currentValid.filter((row) => solved.has(row.id)).length,
    rounds,
    chain: chainRows.map((row) => ({
      id: row.id,
      text: row.text,
      roundIndex: row.roundIndex,
      chainIndex: row.chainIndex,
      seq: row.seq
    }))
  };
}

/** 导图 = 真实导图节点 + 本轮已点对的线索链（这一步让导图“长”出证据分支）。 */
function mindmapOf(sample: SampleData, taskId: number, roundId: number) {
  const base = sample.review.mindmaps[String(taskId)];
  const round = roundById(sample, roundId);
  if (!base) return null;
  const inference = round ? taskRows(sample, roundId).find((task) => task.kind === 'inference') : null;
  const chain = inference
    ? (sample.review.clues[String(inference.id)] || [])
        .filter((row) => row.isCorrect && (state.review.cluesSolved[String(inference.id)] || []).includes(row.id))
        .sort((a, b) => Number(a.chainIndex ?? 9999) - Number(b.chainIndex ?? 9999))
    : [];
  const nodes = [...(base.nodes as Array<Record<string, unknown>>)];
  if (chain.length) {
    nodes.push({ id: 'clue-root', label: '线索链', parent: 'root', kind: 'clueRoot', weak: false });
    chain.forEach((row, index) => {
      nodes.push({
        id: `clue-${row.id}`,
        label: clip(row.text, 58),
        parent: 'clue-root',
        kind: 'clue',
        weak: false,
        order: index,
        meta: row.kpId ? { kpId: row.kpId, clueId: row.id, chainIndex: row.chainIndex } : { clueId: row.id }
      });
    });
  }
  const edges = [...((base.edges as Array<Record<string, unknown>>) || [])];
  if (chain.length) {
    edges.push({ from: 'root', to: 'clue-root' });
    chain.forEach((row, index) => {
      edges.push({ from: 'clue-root', to: `clue-${row.id}` });
      if (index > 0) edges.push({ from: `clue-${chain[index - 1].id}`, to: `clue-${row.id}`, kind: 'evidence' });
    });
  }
  return { ...base, nodes, edges };
}

function sanitizeQuestion(question: SampleQuestion) {
  return {
    id: question.id,
    seq: question.seq,
    type: question.type,
    stem: question.stem,
    options: question.options,
    difficulty: null as string | null
  };
}

function answeredIds(sample: SampleData, taskId: number) {
  return questionRows(sample, taskId)
    .map((q) => q.id)
    .filter((id) => state.review.answers[String(id)]);
}

function questionRows(sample: SampleData, taskId: number): SampleQuestion[] {
  return sample.review.questions[String(taskId)] || [];
}

function summaryOf(sample: SampleData, roundId: number) {
  const round = roundById(sample, roundId);
  const rounds = sample.review.rounds
    .filter((item) => item.planId === round?.planId)
    .sort((a, b) => a.roundNo - b.roundNo)
    .map((item) => ({
      roundNo: item.roundNo,
      status: roundStatus(item.id),
      score: state.review.rounds[String(item.id)]?.score ?? null
    }));
  const weak = state.review.weak.slice(0, 8);
  return {
    rounds,
    weak,
    text:
      weak.length > 0
        ? `四轮复习已完成。仍建议回看：${weak.slice(0, 4).join('；')}。`
        : '四轮复习已完成，当前没有遗留薄弱点，笔记与导图已保留。'
  };
}

export async function taskGet(payload: { taskId: number }) {
  const sample = await sampleReady;
  const task = taskById(sample, Number(payload.taskId));
  if (!task) return { ok: false, message: '任务不存在' };
  const round = roundById(sample, task.roundId);
  if (!round) return { ok: false, message: '轮次不存在' };
  if (roundStatus(round.id) !== 'completed' && taskStatus(task.id) !== 'done') {
    const progress = state.review.rounds[String(round.id)] || { status: 'in_progress', currentTaskId: null };
    if (progress.currentTaskId !== task.id) {
      state.review.rounds[String(round.id)] = { ...progress, currentTaskId: task.id };
    }
    if (taskStatus(task.id) === 'pending') {
      state.review.tasks[String(task.id)] = { status: 'in_progress', startedAt: Date.now() };
    }
    persist();
  }
  const base = {
    ok: true,
    task: mapTask(sample, task.id),
    round: mapRound(sample, round.id),
    course: courseBrief(sample, task.courseId),
    // Web 预览只有经典线索流程，合成台是桌面端能力。
    inferMode: 'classic',
    startedAt: taskStatus(task.id) === 'in_progress' ? Date.now() : null
  };
  if (task.kind === 'inference') {
    return { ...base, ...clueState(sample, task.id) };
  }
  if (task.kind === 'mindmap') {
    return {
      ...base,
      mindmap: mindmapOf(sample, task.id, round.id),
      mindmapPath: `memory://复习导图/第${round.roundNo}轮`
    };
  }
  if (task.kind === 'feynman') {
    const threadId = 900000 + task.id;
    const stored = state.review.feynman[String(task.id)];
    const kps = (sample.kps[String(task.courseId)] || []).slice(0, 8).map((kp) => ({
      id: kp.id,
      title: kp.title,
      summary: kp.summary,
      points: kp.points
    }));
    const inference = taskRows(sample, round.id).find((item) => item.kind === 'inference');
    const chain = inference
      ? (sample.review.clues[String(inference.id)] || [])
          .filter((row) => row.isCorrect && (state.review.cluesSolved[String(inference.id)] || []).includes(row.id))
          .sort((a, b) => a.roundIndex - b.roundIndex || Number(a.chainIndex ?? 9999) - Number(b.chainIndex ?? 9999))
          .map((row) => ({ id: row.id, text: clip(row.text, 200), roundIndex: row.roundIndex, chainIndex: Number(row.chainIndex || 0) }))
      : [];
    return {
      ...base,
      threadId,
      messages: stored?.messages?.length ? stored.messages : sample.review.feynman[String(task.id)] || [],
      kps,
      clues: chain,
      notesPath: null
    };
  }
  if (task.kind === 'summary') {
    return { ...base, summary: summaryOf(sample, round.id) };
  }
  const rows = questionRows(sample, task.id);
  const answered = answeredIds(sample, task.id);
  return {
    ...base,
    questions: rows.map((row) => {
      const hit = state.review.answers[String(row.id)];
      return {
        ...sanitizeQuestion(row),
        answered: Boolean(hit),
        lastCorrect: hit ? hit.isCorrect : null,
        lastAnswer: hit ? (hit.answer as Record<string, unknown>) : null,
        explanation: hit ? row.explanation : null
      };
    }),
    questionTotal: rows.length,
    answered: answered.length
  };
}

function completeTask(sample: SampleData, taskId: number) {
  const task = taskById(sample, taskId);
  if (!task) return { ok: false, message: '任务不存在' };
  if (taskStatus(taskId) === 'done') {
    return { ok: true, replayed: true, task: mapTask(sample, taskId) };
  }
  state.review.tasks[String(taskId)] = { status: 'done', startedAt: state.review.tasks[String(taskId)]?.startedAt, completedAt: Date.now() };
  const round = roundById(sample, task.roundId)!;
  const tasks = taskRows(sample, round.id);
  const allDone = tasks.every((item) => taskStatus(item.id) === 'done');
  let roundCompleted = false;
  let score: number | null = null;
  let checkin: Record<string, unknown> | null = null;
  if (allDone && roundStatus(round.id) !== 'completed') {
    roundCompleted = true;
    const answers = tasks
      .flatMap((item) => questionRows(sample, item.id))
      .map((q) => state.review.answers[String(q.id)])
      .filter(Boolean);
    score = answers.length
      ? Math.round((answers.filter((item) => item.isCorrect).length / answers.length) * 5 * 10) / 10
      : null;
    const progress = state.review.rounds[String(round.id)] || { status: 'in_progress', currentTaskId: null };
    state.review.rounds[String(round.id)] = { ...progress, status: 'completed', completedAt: Date.now(), score };
    checkin = evaluateCheckin(sample, round.dueDate) as Record<string, unknown> | null;
    const plan = sample.review.plans.find((item) => item.id === round.planId);
    if (round.roundNo === 4 && plan) {
      const course = courseBrief(sample, round.courseId);
      state.review.completions = [
        { courseId: round.courseId, title: course.title, completedAt: Date.now(), lastScore: score },
        ...state.review.completions.filter((item) => item.courseId !== round.courseId)
      ];
    }
    refreshRounds(sample);
  } else {
    checkin = evaluateCheckin(sample, round.dueDate) as Record<string, unknown> | null;
  }
  persist();
  notify();
  return {
    ok: true,
    task: mapTask(sample, taskId),
    roundCompleted,
    roundNo: round.roundNo,
    score,
    completion: roundCompleted && round.roundNo === 4 ? { courseId: round.courseId, completed: true } : null,
    checkin
  };
}

function evaluateCheckin(sample: SampleData, dayKey: string) {
  const today = todayOf(sample);
  if (!dayKey || dayKey < monthStart(today)) return null;
  const dueRounds = sample.review.rounds.filter(
    (round) =>
      round.dueDate === dayKey &&
      ['available', 'in_progress', 'completed'].includes(roundStatus(round.id))
  );
  if (!dueRounds.length) return null;
  for (const round of dueRounds) {
    for (const task of taskRows(sample, round.id)) {
      if (taskStatus(task.id) !== 'done') return null;
    }
  }
  const existing = state.review.checkins[dayKey];
  if (existing) return { day: dayKey, backfilled: existing.backfilled, existed: true, source: existing.backfilled ? 'backfill' : 'auto' };
  const backfilled = dayKey < today;
  state.review.checkins[dayKey] = { backfilled, at: Date.now() };
  return { day: dayKey, backfilled, source: backfilled ? 'backfill' : 'auto' };
}

export async function clueSubmit(payload: { clueId: number }) {
  const sample = await sampleReady;
  const taskId = Math.floor(Number(payload.clueId) / 1000);
  const task = taskById(sample, taskId);
  if (!task) return { ok: false, message: '线索不存在' };
  const rows = sample.review.clues[String(taskId)] || [];
  const clue = rows.find((row) => row.id === Number(payload.clueId));
  if (!clue) return { ok: false, message: '线索不存在' };
  const solvedList = state.review.cluesSolved[String(taskId)] || [];
  const before = clueState(sample, taskId);
  if (taskStatus(taskId) === 'done') {
    return { ok: true, isCorrect: true, alreadyDone: true, ...clueState(sample, taskId) };
  }
  if (solvedList.includes(clue.id)) {
    return { ok: true, isCorrect: true, already: true, ...clueState(sample, taskId) };
  }
  if (!clue.isCorrect) {
    const wrongCount = 1 + (clue.id % 2);
    return {
      ok: true,
      isCorrect: false,
      hint: WRONG_CLUE_HINTS[(wrongCount - 1) % WRONG_CLUE_HINTS.length],
      ...before
    };
  }
  state.review.cluesSolved[String(taskId)] = [...solvedList, clue.id];
  let next = clueState(sample, taskId);
  let completion: Record<string, unknown> | null = null;
  if (next.roundIndex >= next.roundTotal) {
    completion = completeTask(sample, taskId) as Record<string, unknown>;
    next = clueState(sample, taskId);
  }
  persist();
  notify();
  return {
    ok: true,
    isCorrect: true,
    ...next,
    roundAdvanced: !completion && next.roundIndex > before.roundIndex,
    taskCompleted: Boolean(completion),
    completion,
    roundCompleted: Boolean(completion?.roundCompleted),
    checkin: completion?.checkin || null
  };
}

function normalizeText(value: unknown) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s，。、；：,.!?！？()（）【】]/g, '');
}

export async function answerSubmit(payload: { questionId: number; answer: unknown }) {
  const sample = await sampleReady;
  const questionId = Number(payload.questionId);
  const taskId = Math.floor(questionId / 100);
  const task = taskById(sample, taskId);
  if (!task) return { ok: false, message: '题目不存在' };
  const question = (sample.review.questions[String(taskId)] || []).find((row) => row.id === questionId);
  if (!question) return { ok: false, message: '题目不存在' };
  const answer = payload.answer as { index?: number; indexes?: number[]; text?: string };
  let isCorrect = false;
  if (question.type === 'single') {
    isCorrect = Number(answer?.index) === Number(question.answer.value);
  } else if (question.type === 'multi') {
    const picked = (answer?.indexes || []).map(Number).sort((a, b) => a - b);
    const right = (question.answer.value as number[]).map(Number).sort((a, b) => a - b);
    isCorrect = picked.length === right.length && picked.every((value, index) => value === right[index]);
  } else {
    const text = normalizeText(answer?.text);
    const keywords = (question.answer.keywords || []).map(normalizeText).filter(Boolean);
    const hit = keywords.filter((word) => text.includes(word)).length;
    isCorrect = keywords.length ? hit / keywords.length >= 0.6 : text.length >= 12;
  }
  state.review.answers[String(questionId)] = { answer: answer || {}, isCorrect, at: Date.now() };
  const total = (sample.review.questions[String(taskId)] || []).length;
  const answered = answeredIds(sample, taskId).length;
  let completion: Record<string, unknown> | null = null;
  if (taskStatus(taskId) !== 'done' && total > 0 && answered >= total) {
    completion = completeTask(sample, taskId) as Record<string, unknown>;
  }
  persist();
  notify();
  return {
    ok: true,
    isCorrect,
    score: isCorrect ? 1 : 0,
    explanation: question.explanation,
    answered,
    total,
    completion
  };
}

export async function taskComplete(payload: { taskId: number }) {
  const sample = await sampleReady;
  return completeTask(sample, Number(payload.taskId));
}

export async function pause(payload: { taskId: number }) {
  const sample = await sampleReady;
  const task = taskById(sample, Number(payload.taskId));
  if (!task) return { ok: false, message: '任务不存在' };
  const progress = state.review.rounds[String(task.roundId)];
  if (progress) state.review.rounds[String(task.roundId)] = { ...progress, currentTaskId: task.id };
  persist();
  return { ok: true, currentTaskId: task.id };
}

export async function mindmapGet(payload: { taskId: number }) {
  const sample = await sampleReady;
  const task = taskById(sample, Number(payload.taskId));
  if (!task) return { ok: false, message: '任务不存在' };
  return { ok: true, mindmap: mindmapOf(sample, task.id, task.roundId), path: null };
}

export async function mindmapExport(payload: { courseId: number; roundNo: number; svg: string; json?: string }) {
  // 浏览器版不写本地目录：把 SVG 存成 Blob，返回可供「打开 SVG」使用的地址。
  const blob = new Blob([payload.svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  state.lastExport = { svg: url, json: payload.json || null };
  return { ok: true, path: url, bytes: blob.size };
}

export async function feynmanStart(payload: { taskId: number }) {
  return taskGet({ taskId: Number(payload.taskId) });
}

const GAP_TYPES: Array<{ type: string; prompt: (kp: SampleKp) => string }> = [
  { type: 'concept', prompt: (kp) => `「${kp.title}」里最关键的定义是什么？如果只能留一句话，你会怎么下定义？` },
  { type: 'logic', prompt: (kp) => `你说到了「${kp.title}」，那它和上一步之间的因果关系能再推一遍吗？` },
  { type: 'condition', prompt: (kp) => `「${kp.title}」成立需要什么前提？把前提抽掉，结论会变成什么样？` },
  { type: 'example', prompt: (kp) => `能不能给「${kp.title}」补一个具体例子，最好能对上本节的一个时间点？` }
];

export async function feynmanMessage(payload: { taskId: number; message: string }) {
  const sample = await sampleReady;
  const taskId = Number(payload.taskId);
  const task = taskById(sample, taskId);
  if (!task) return { ok: false, message: '任务不存在' };
  const kps = sample.kps[String(task.courseId)] || [];
  const current = state.review.feynman[String(taskId)] || {
    messages: (sample.review.feynman[String(taskId)] || []) as never,
    finished: false,
    turns: 0
  };
  const messages = [...current.messages];
  const userText = String(payload.message || '').trim();
  messages.push({ id: Date.now(), threadId: 900000 + taskId, role: 'user', content: userText, createdAt: Date.now() });
  const turns = current.turns + 1;
  const kp = kps[(turns - 1) % Math.max(1, kps.length)] || { title: '这一节', summary: '', points: [] };
  const gap = GAP_TYPES[(turns - 1) % GAP_TYPES.length];
  const quoted = clip(userText, 60);
  const covered = kps
    .filter((item) => normalizeText(userText).includes(normalizeText(item.title).slice(0, 4)))
    .map((item) => item.title)
    .slice(0, 2);
  const heard =
    covered.length > 0
      ? `我听到你讲到了「${covered.join('」「')}」，这部分是清楚的。`
      : userText.length > 40
        ? '你先讲了一段整体思路，我听懂了主线。'
        : '这段讲得比较短，我还没抓住核心。';
  const content = `${heard}\n\n**我还想追问**：${gap.prompt(kp as SampleKp)}\n\n> ${quoted}${
    quoted.length < userText.length ? '…' : ''
  }`;
  messages.push({
    id: Date.now() + 1,
    threadId: 900000 + taskId,
    role: 'assistant',
    content,
    createdAt: Date.now() + 1,
    refs: {
      gapType: gap.type,
      gap: gap.prompt(kp as SampleKp),
      quoted,
      targets: [kp.title],
      hits: turns % 2 === 0 ? ['what', 'why'] : ['what'],
      from: 'followup'
    }
  });
  state.review.feynman[String(taskId)] = { messages, finished: false, turns };
  persist();
  notify();
  return { ok: true, message: messages[messages.length - 1], threadId: 900000 + taskId, messages };
}

export async function feynmanFinish(payload: { taskId: number }) {
  const sample = await sampleReady;
  const taskId = Number(payload.taskId);
  const task = taskById(sample, taskId);
  if (!task) return { ok: false, message: '任务不存在' };
  const current = state.review.feynman[String(taskId)];
  const userText = (current?.messages || [])
    .filter((message) => message.role === 'user')
    .map((message) => message.content)
    .join('\n');
  const kps = sample.kps[String(task.courseId)] || [];
  const mentioned = kps.filter((kp) => normalizeText(userText).includes(normalizeText(kp.title).slice(0, 4)));
  const missing = kps.filter((kp) => !mentioned.some((item) => item.id === kp.id)).slice(0, 3);
  const summary = {
    clear: mentioned.map((kp) => kp.title).slice(0, 5),
    stuck: userText.length < 30 ? ['讲解内容较少，还没有展开'] : [],
    unclear: [],
    weak: missing.map((kp) => ({ kpId: kp.id, text: `「${kp.title}」还没有讲清楚`, severity: 'medium' }))
  };
  for (const item of summary.weak) {
    if (!state.review.weak.includes(item.text)) state.review.weak.push(item.text);
  }
  if (current) state.review.feynman[String(taskId)] = { ...current, finished: true };
  const completion = completeTask(sample, taskId);
  persist();
  return { ok: true, summary, record: { questioned: [], supplements: [], structures: [] }, ...completion };
}

export async function clearReview() {
  const sample = await sampleReady;
  const cleared = sample.review.plans.length;
  state.review = {
    rounds: {},
    tasks: {},
    cluesSolved: {},
    answers: {},
    feynman: {},
    checkins: { ...state.review.checkins },
    completions: state.review.completions,
    weak: []
  };
  persist(true);
  notify();
  return { ok: true, cleared };
}

export async function setKind(payload: { courseId: number; kind: 'memory' | 'skill' }) {
  const sample = await sampleReady;
  const plan = sample.review.plans.find((item) => item.courseId === Number(payload.courseId));
  const kind = payload.kind === 'skill' ? 'skill' : 'memory';
  if (plan) plan.kind = kind;
  persist();
  return { ok: true, kind };
}
