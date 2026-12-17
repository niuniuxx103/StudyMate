/**
 * window.cc 的浏览器适配层。
 *
 * 桌面端 window.cc 由 preload 通过 IPC 转发到 Electron 主进程；Web 版没有主进程，
 * 这里用同一套方法签名在浏览器里实现：
 * - 数据：sample.demo.json（自撰的虚构样本，不含真实学习记录）
 * - 持久化：sessionStorage（主题、进度、对话、笔记、图片；关掉标签页即回到初始样本）
 * - 事件：onState 推送与主进程同形状的 Snapshot
 * 唯一性约束：签名/字段保持与 apps/desktop/src/renderer/src/env.d.ts 一致，
 * 渲染层组件一行不改就能跑。
 */
import { buildReply } from './chat';
import {
  answerSubmit,
  bootstrap as reviewBootstrap,
  clearReview,
  clueSubmit,
  feynmanFinish,
  feynmanMessage,
  feynmanStart,
  mindmapExport,
  mindmapGet,
  pause,
  refreshRounds,
  seedReview,
  setKind,
  startRound,
  taskComplete,
  taskGet,
  todayOf
} from './review';
import { clip, sampleReady, stripBilibili, type SampleData } from './sample';
import { notify, persist, state, subscribe } from './store';

const APP_VERSION = '0.6.43';
/** Web 版没有可配置的模型密钥，对话与知识点都由随包样本知识库应答。 */
const WEB_LLM_MODEL = 'StudyMate 内置知识库';
const nowSec = () => Math.round(Date.now() / 1000);

let sample: SampleData | null = null;
let samplePromise: Promise<SampleData> | null = null;
const listeners = new Set<(snapshot: unknown) => void>();
let emitScheduled = false;
let currentThreadId: number | null = null;
let streaming: {
  requestId: string;
  threadId: number | null;
  text: string;
  done: boolean;
  error: string | null;
  errorCode: string | null;
  full?: string;
  timer?: number;
  refs?: unknown;
} | null = null;
let requestSeq = 0;

function scheduleEmit() {
  if (emitScheduled) return;
  emitScheduled = true;
  window.setTimeout(() => {
    emitScheduled = false;
    emitNow();
  }, 16);
}

function emitNow() {
  if (!sample) return;
  const snapshot = buildSnapshot(sample);
  for (const listener of [...listeners]) {
    try {
      listener(snapshot);
    } catch {
      /* 单个订阅者异常不影响其他人 */
    }
  }
}

/** 桌面客户端课程的时间点不可靠：与桌面端 core 下发的 message.timeReliable 保持一致 */
function timeReliableOf(data: SampleData, courseId: number | null | undefined) {
  const course = courseOf(data, courseId ?? null);
  return course ? course.platform !== 'bilibili_desktop' : true;
}

/** 首次访问时把真实样本里的对话/复习状态落到本地。 */
function seed(data: SampleData) {
  if (!state.chat.threads.length && data.chats.threads.length) {
    state.chat.threads = data.chats.threads.map((thread) => ({ ...thread }));
    for (const [threadId, messages] of Object.entries(data.chats.messages)) {
      const threadCourseId = data.chats.threads.find((thread) => String(thread.id) === threadId)?.courseId ?? null;
      state.chat.messages[threadId] = messages.map((message) => ({
        id: message.id,
        threadId: message.threadId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        anchorMs: message.anchorMs ?? null,
        model: message.model ?? null,
        tokensIn: message.tokensIn ?? null,
        tokensOut: message.tokensOut ?? null,
        latencyMs: message.latencyMs ?? null,
        refs: message.refs ?? null,
        /** 保留桌面课程标记，避免 Web 端把「这段」显示成可跳转的时间码 */
        timeReliable: timeReliableOf(data, threadCourseId)
      }));
    }
    const maxId = Math.max(
      0,
      ...state.chat.threads.map((thread) => thread.id),
      ...Object.values(state.chat.messages).flatMap((list) => list.map((message) => message.id))
    );
    state.chat.nextId = maxId + 1;
  }
  /** 旧版本 localStorage 没有 timeReliable：按线程所属课程补齐，避免桌面课程继续显示时间码 */
  for (const thread of state.chat.threads) {
    const reliable = timeReliableOf(data, thread.courseId);
    const list = state.chat.messages[String(thread.id)] || [];
    let changed = false;
    for (const message of list) {
      if (message.timeReliable === undefined) {
        message.timeReliable = reliable;
        changed = true;
      }
    }
    if (changed) state.chat.messages[String(thread.id)] = list;
  }
  if (state.selectedCourseId == null) {
    state.selectedCourseId = data.review.plans[0]?.courseId ?? data.courses[0]?.id ?? null;
  }
  seedReview(data);
  persist();
}

function ready() {
  if (!samplePromise) {
    samplePromise = sampleReady.then((data) => {
      sample = data;
      seed(data);
      refreshRounds(data);
      emitNow();
      return data;
    });
  }
  return samplePromise;
}

function courseOf(data: SampleData, courseId: number | null) {
  if (courseId == null) return null;
  return data.courses.find((course) => course.id === courseId) || null;
}

function currentCourseId(data: SampleData) {
  return state.selectedCourseId ?? data.review.plans[0]?.courseId ?? data.courses[0]?.id ?? null;
}

function noteRows(data: SampleData, courseId: number | null) {
  if (courseId == null) return [] as Array<Record<string, unknown>>;
  const course = courseOf(data, courseId);
  const base = (data.kps[String(courseId)] || []).map((kp) => ({
    id: kp.id,
    courseId,
    seq: kp.seq,
    title: kp.title || `片段 ${kp.seq + 1}`,
    summary: kp.summary || null,
    points: kp.points || [],
    tags: kp.tags || [],
    codeText: null,
    startMs: kp.startMs,
    endMs: kp.endMs,
    slideId: null,
    relatedKpId: null,
    origin: 'auto',
    state: 'active',
    noteKind: 'key' as const,
    pinned: false,
    createdAt: course?.createdAt || Date.now(),
    updatedAt: course?.lastSeenAt || Date.now()
  }));
  const manual = (state.notes[String(courseId)] || []).map((note) => ({
    ...note,
    origin: 'manual',
    state: 'active',
    summary: note.summary
  }));
  return [...manual, ...base] as Array<Record<string, unknown>>;
}

function subtitleStats(data: SampleData, courseId: number | null) {
  if (courseId == null) return null;
  const segments = data.transcripts[String(courseId)] || [];
  if (!segments.length) return null;
  const chars = segments.reduce((sum, segment) => sum + segment.text.length, 0);
  const covered = segments.reduce((sum, segment) => sum + Math.max(0, segment.endMs - segment.startMs), 0);
  const course = courseOf(data, courseId);
  return {
    segments: segments.length,
    chars,
    durationMs: course?.totalDurationMs || 0,
    firstMs: segments[0].startMs,
    lastMs: segments[segments.length - 1].endMs,
    coveredMs: covered,
    coverageRatio: course?.totalDurationMs ? covered / course.totalDurationMs : null,
    medianCueMs: 4200,
    p90CueMs: 9000,
    lang: 'zh-CN',
    langs: [{ lang: 'zh-CN', segments: segments.length }]
  };
}

function p1View(data: SampleData) {
  const courseId = currentCourseId(data);
  const course = courseOf(data, courseId);
  return {
    scene: null,
    ask: null,
    consent: { state: 'allowed', source: 'manual', suppressUntil: null },
    course: course
      ? {
          id: course.id,
          fingerprint: course.fingerprint,
          title: course.title,
          upName: course.upName,
          zone: course.zone,
          url: course.url,
          autoPolicy: 'manual',
          suppressUntil: null,
          sceneConfidence: null,
          source: 'manual' as const,
          /** 保留桌面课程标记：渲染层据此隐藏/降级时间码 */
          platform: course.platform ?? null,
          timeReliable: course.platform !== 'bilibili_desktop'
        }
      : null,
    session: session
      ? { id: 1, courseId: session.courseId, startedAt: session.startedAt, mode: 'manual', source: 'manual' as const }
      : null,
    capture: { active: Boolean(session), slides: data.counts[String(courseId)]?.slides || 0 },
    subtitle: { pulled: true, at: Date.now(), source: 'sample', lang: 'zh-CN', error: null },
    rulesVersion: 'web',
    thresholds: { ask: 0.6, keyword: 0.4, suppressHours: 12 },
    dataDir: '浏览器本地存储'
  };
}

let session: { courseId: number; startedAt: number } | null = null;

function p2View(data: SampleData) {
  const courseId = currentCourseId(data);
  const kps = noteRows(data, courseId);
  return {
    key: { ready: true, origin: 'builtin', model: WEB_LLM_MODEL },
    courseId,
    selectedCourseId: courseId,
    selectedAt: Date.now(),
    courseTitle: stripBilibili(courseOf(data, courseId)?.title || ''),
    subtitle: subtitleStats(data, courseId),
    degraded: null,
    pipeline: {
      state: 'idle',
      done: data.counts[String(courseId)]?.kps || 0,
      total: data.counts[String(courseId)]?.kps || 0,
      error: null,
      message: null,
      lastAt: Date.now()
    },
    kps,
    lastKp: kps[kps.length - 1] || null,
    usageToday: todayUsage(data)
  };
}

function todayUsage(data: SampleData) {
  const today = todayOf(data);
  const rows = data.usage.filter((row) => {
    const date = new Date(row.ts);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return key === today;
  });
  return {
    requests: rows.length,
    promptTokens: rows.reduce((sum, row) => sum + row.promptTokens, 0),
    completionTokens: rows.reduce((sum, row) => sum + row.completionTokens, 0),
    costCny: rows.reduce((sum, row) => sum + row.costCny, 0)
  };
}

function buildSnapshot(data: SampleData) {
  const courseId = currentCourseId(data);
  const messages = currentThreadId == null ? [] : state.chat.messages[String(currentThreadId)] || [];
  return {
    appVersion: APP_VERSION,
    coreConnected: true,
    page: null,
    extension: null,
    clients: { desktop: 1, extension: 0 },
    lastAck: null,
    p1: p1View(data),
    p2: p2View(data),
    chat: {
      threadId: currentThreadId,
      messages,
      streaming: streaming
        ? {
            requestId: streaming.requestId,
            threadId: streaming.threadId,
            text: streaming.text,
            done: streaming.done,
            error: streaming.error,
            errorCode: streaming.errorCode
          }
        : null
    },
    courseSwitch: null,
    capture: {
      geometry: { active: false, ratio: 0, reason: 'web', since: 0, durationMs: 0 },
      lastResult: null,
      lastShot: null
    },
    automation: {
      consentVersion: 1,
      capture: { consentAt: nowSec(), consentVersion: 1, auto: false, override: null, skip: {} },
      asr: { consentAt: nowSec(), consentVersion: 1, auto: false, override: null, skip: {}, modelPolicy: 'ask' }
    },
    automationDecision: null,
    pet: {
      muted: state.pet.muted,
      speechMode: state.pet.speechMode,
      speechConsentAt: state.pet.speechConsentAt,
      bubbleTarget: state.pet.bubbleTarget,
      downgradeReason: null,
      imageStyle: state.pet.imageStyle,
      appearance: state.pet.appearance,
      molingTheme: state.pet.molingTheme,
      molingAvatar: state.pet.molingAvatar,
      skin: state.pet.skin,
      paused: state.pet.paused,
      consentOpen: false,
      side: state.pet.side,
      job: null
    },
    windows: { workbenchFocused: true },
    paths: {
      logs: '浏览器控制台',
      mainLog: '',
      coreLog: '',
      endpoint: '静态部署 · 数据内置于页面'
    }
  };
}

function threadRow(threadId: number) {
  return state.chat.threads.find((item) => item.id === threadId) || null;
}

function touchThread(threadId: number, preview: string) {
  const thread = threadRow(threadId);
  if (!thread) return null;
  thread.preview = clip(preview, 80);
  thread.messageCount = (state.chat.messages[String(threadId)] || []).length;
  thread.updatedAt = Date.now();
  return thread;
}

function appendMessage(threadId: number, message: Parameters<typeof Array.prototype.push>[0] & Record<string, unknown>) {
  const list = state.chat.messages[String(threadId)] || [];
  list.push(message as never);
  state.chat.messages[String(threadId)] = list;
  return message;
}

function createThread(courseId: number | null, title: string, source: 'workbench' | 'float' = 'workbench') {
  const thread = {
    id: state.chat.nextId++,
    courseId,
    courseTitle: courseId == null ? null : clip(stripBilibili(courseOf(sample!, courseId)?.title || ''), 80),
    title: clip(title, 60) || '新对话',
    contextOff: false,
    source,
    preview: '',
    firstUser: null as string | null,
    messageCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  state.chat.threads = [thread, ...state.chat.threads];
  state.chat.messages[String(thread.id)] = [];
  return thread;
}

function stopStreaming(finalize: boolean) {
  if (!streaming) return;
  if (streaming.timer) window.clearInterval(streaming.timer);
  const active = streaming;
  streaming = null;
  if (finalize && active.threadId != null && active.text.trim()) {
    const message = {
      id: state.chat.nextId++,
      threadId: active.threadId,
      role: 'assistant',
      content: active.text,
      createdAt: Date.now(),
      model: 'StudyMate 内置知识库',
      tokensIn: Math.round(active.text.length * 0.4),
      tokensOut: Math.round(active.text.length * 1.2),
      latencyMs: 900,
      refs: active.refs || [],
      timeReliable: timeReliableOf(sample!, threadRow(active.threadId)?.courseId ?? currentCourseId(sample!))
    };
    appendMessage(active.threadId, message);
    touchThread(active.threadId, active.text);
  }
  persist();
  scheduleEmit();
}

function streamReply(payload: {
  threadId: number;
  courseId: number | null;
  prompt: string;
  anchorMs?: number | null;
  source?: 'workbench' | 'float';
}) {
  const data = sample!;
  const reply = buildReply(data, payload.courseId, payload.prompt);
  const requestId = `web-${++requestSeq}`;
  const thread = threadRow(payload.threadId);
  if (thread) thread.courseTitle = payload.courseId == null ? null : clip(stripBilibili(courseOf(data, payload.courseId)?.title || ''), 80);
  streaming = {
    requestId,
    threadId: payload.threadId,
    text: '',
    done: false,
    error: null,
    errorCode: null,
    full: reply.content,
    refs: reply.refs
  };
  const chars = [...reply.content];
  let index = 0;
  const timer = window.setInterval(() => {
    if (!streaming || streaming.requestId !== requestId) return;
    const step = Math.min(chars.length, index + 3 + Math.floor(Math.random() * 3));
    index = step;
    streaming.text = chars.slice(0, index).join('');
    if (index >= chars.length) {
      window.clearInterval(timer);
      streaming.done = true;
      streaming.text = reply.content;
      const finished = { ...streaming };
      streaming = null;
      const message = {
        id: state.chat.nextId++,
        threadId: payload.threadId,
        role: 'assistant',
        content: reply.content,
        createdAt: Date.now(),
        model: 'StudyMate 内置知识库',
        tokensIn: reply.tokensIn,
        tokensOut: reply.tokensOut,
        latencyMs: 900 + Math.round(reply.content.length * 2),
        refs: reply.refs,
        timeReliable: timeReliableOf(data, payload.courseId)
      };
      appendMessage(payload.threadId, message);
      touchThread(payload.threadId, reply.content);
      persist();
      streaming = finished;
      scheduleEmit();
      window.setTimeout(() => {
        if (streaming && streaming.requestId === requestId) {
          streaming = null;
          scheduleEmit();
        }
      }, 40);
      return;
    }
    scheduleEmit();
  }, 26);
  streaming.timer = timer;
  scheduleEmit();
  return {
    ok: true,
    requestId,
    thread: threadRow(payload.threadId),
    userMessage: (state.chat.messages[String(payload.threadId)] || []).slice(-1)[0],
    contextUsed: payload.courseId != null
  };
}

function addUserMessage(threadId: number, payload: { message: string; images?: number[]; anchorMs?: number }) {
  const images = (payload.images || []).map((id) => {
    const image = state.images[String(id)];
    return {
      id,
      name: image?.name || `图片 ${id}`,
      path: image?.dataUrl || '',
      ocrChars: 0,
      thumb: image?.dataUrl || null
    };
  });
  const message = {
    id: state.chat.nextId++,
    threadId,
    role: 'user',
    content: payload.message,
    createdAt: Date.now(),
    anchorMs: payload.anchorMs ?? null,
    images,
    refs: []
  };
  appendMessage(threadId, message);
  const thread = threadRow(threadId);
  if (thread) {
    thread.firstUser = thread.firstUser || payload.message;
    if (!thread.title || thread.title === '新对话') thread.title = clip(payload.message, 60);
  }
  return message;
}

async function loadImage(dataUrl: string) {
  return new Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void } | null>(
    (resolve) => {
      const image = new Image();
      image.onload = () =>
        resolve({
          width: image.naturalWidth,
          height: image.naturalHeight,
          draw: (ctx, w, h) => ctx.drawImage(image, 0, 0, w, h)
        });
      image.onerror = () => resolve(null);
      image.src = dataUrl;
    }
  );
}

/** 缩到 480px 以内再存，避免 sessionStorage 被大图撑爆。 */
async function shrinkImage(dataUrl: string) {
  const loaded = await loadImage(dataUrl);
  if (!loaded) return dataUrl;
  const scale = Math.min(1, 480 / Math.max(loaded.width, loaded.height));
  if (scale >= 1) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(loaded.width * scale));
  canvas.height = Math.max(1, Math.round(loaded.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  loaded.draw(ctx, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}

function artifactHtml(data: SampleData, courseId: number, kind: string) {
  const course = courseOf(data, courseId);
  const title = stripBilibili(course?.title || `课程 ${courseId}`);
  const kps = data.kps[String(courseId)] || [];
  const label = kind === 'deck' ? '课件' : kind === 'plan' ? '学习计划' : kind === 'review' ? '复习计划' : '课程笔记';
  const body = kps
    .map(
      (kp) => `<section><h2>${escapeHtml(kp.title)}</h2><p>${escapeHtml(kp.summary)}</p><ul>${kp.points
        .map((point) => `<li>${escapeHtml(point)}</li>`)
        .join('')}</ul><p class="meta">原片位置 ${Math.floor(kp.startMs / 60000)}:${String(
        Math.floor((kp.startMs % 60000) / 1000)
      ).padStart(2, '0')}</p></section>`
    )
    .join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)} · ${label}</title>
<style>body{margin:0;padding:48px 28px;background:#0b0f14;color:#e8ddc8;font:15px/1.8 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:820px;margin:0 auto}h1{font-size:24px;margin:0 0 6px}p.meta{color:#8b8375;font-size:12px}
section{border-top:1px solid rgba(216,178,106,.18);padding:22px 0}h2{font-size:17px;color:#e9c98a;margin:0 0 10px}
ul{margin:8px 0 0;padding-left:20px}li{margin:4px 0}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p class="meta">StudyMate · ${label} · 由课程知识点生成</p>${body}</main></body></html>`;
}

function escapeHtml(value: string) {
  return String(value || '').replace(/[&<>"']/g, (char) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string;
  });
}

function openBlobHtml(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener');
  return url;
}

/* ------------------------------- 对外 API ------------------------------- */

function localDayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 本地自然周（周一为首日），与桌面端 core 的口径一致 */
function currentWeekBounds() {
  const today = new Date();
  const offset = (today.getDay() + 6) % 7;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return { weekStart: localDayKey(start), weekEnd: localDayKey(end) };
}

/**
 * Web 预览没有本机 SQLite，也就没有周报；这里只按 core 的 facts 形状回一个空周
 * （hasData = false），卡片显示“本周还没有可统计的学习记录”，不伪造任何数字。
 */
function emptyWeeklyFacts(weekStart: string, weekEnd: string) {
  const none = { prev: null, delta: null };
  return {
    weekStart,
    weekEnd,
    days: 7,
    daysElapsed: 7,
    generatedAt: nowSec(),
    hasData: false,
    session: {
      onSiteSeconds: null,
      minutes: null,
      sessionCount: 0,
      includesIdle: true,
      label: '会话墙钟，含暂停/挂机'
    },
    study: { days: null, dayKeys: [], fromSessions: [], fromCheckins: [], fromTasks: [] },
    kp: { added: null, superseded: null },
    checkin: { days: null, total: 7, rate: null },
    task: { done: null, due: null, rate: null, partial: false },
    completion: { count: null, courses: [] },
    weak: [],
    artifacts: { total: null, byKind: {} },
    cost: { cny: null },
    compare: {
      weekStart,
      sessionSeconds: none,
      studyDays: none,
      kpAdded: none,
      checkinDays: none,
      completionCount: none,
      artifactTotal: none,
      costCny: none
    }
  };
}

const api = {
  /** 渲染层据此隐藏只有 Electron 才能提供的采集入口（不伪造桌面能力） */
  runtime: 'web' as const,
  async bootstrap() {
    const data = await ready();
    return buildSnapshot(data);
  },
  onState(cb: (snapshot: unknown) => void) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  onConsentReset() {
    return () => {};
  },
  setHit() {},
  async command() {
    return { ok: false, message: 'Web 版没有主进程命令通道' };
  },
  openWorkbench() {},
  toggleOverlay() {},

  async p1Status() {
    const data = await ready();
    return p1View(data);
  },
  async consent(action: 'allow' | 'deny' | 'mute') {
    const data = await ready();
    const view = p1View(data);
    return {
      result: {
        ok: true,
        consent: { state: action === 'allow' ? 'allowed' : action === 'deny' ? 'denied' : 'muted', source: 'manual', suppressUntil: null }
      },
      view
    };
  },
  async startManualSession() {
    const data = await ready();
    const courseId = currentCourseId(data);
    if (session) return { result: { ok: true, already: true } };
    if (courseId == null) return { result: { ok: false, error: { code: 'no-course', message: '还没有选择课程' } } };
    session = { courseId, startedAt: Date.now() };
    scheduleEmit();
    return { result: { ok: true, already: false } };
  },
  async endSession() {
    session = null;
    scheduleEmit();
    return { ok: true };
  },
  async captureTest() {
    return { ok: true, file: null, quality: { reason: 'Web 版不截屏，课程画面来自本机采集端' } };
  },
  async desktopStatus() {
    return {
      enabled: Boolean(session),
      state: session ? 'live' : 'idle',
      reason: 'web',
      since: session?.startedAt || 0,
      title: null,
      hwnd: null,
      courseId: session?.courseId ?? null,
      sessionId: session ? 1 : null,
      anchor: null,
      ocr: null,
      progress: null,
      nearEnd: null,
      lastFrame: null,
      probeDegraded: false
    };
  },
  async setDesktopCapture(enabled: boolean) {
    if (!enabled) session = null;
    return api.desktopStatus();
  },
  async automationStatus() {
    const data = await ready();
    return (buildSnapshot(data).automation as never);
  },
  async setAutomation() {
    const data = await ready();
    return { ok: true, view: buildSnapshot(data).automation as never };
  },
  async asrStatus() {
    const data = await ready();
    const courseId = currentCourseId(data);
    return {
      enabled: true,
      consentAt: nowSec(),
      model: { source: 'bundled', dir: null, bin: null, model: 'sample', tokens: null, state: 'ready', progress: null, error: null },
      capture: { state: session ? 'recording' : 'off', message: '', since: session?.startedAt || 0 },
      stats: {
        chunks: data.counts[String(courseId)]?.transcripts || 0,
        voicedChunks: data.counts[String(courseId)]?.transcripts || 0,
        silentChunks: 0,
        failedChunks: 0,
        transcripts: data.counts[String(courseId)]?.transcripts || 0,
        lastAt: Date.now(),
        lastText: (data.transcripts[String(courseId)] || []).slice(-1)[0]?.text || null,
        latencyMs: 1200
      },
      active: Boolean(session),
      courseId,
      lastError: null
    };
  },
  async setAsr(enabled: boolean) {
    const status = await api.asrStatus();
    return { ok: true, status: { ...status, enabled } as never };
  },
  async p2Status() {
    const data = await ready();
    return p2View(data) as never;
  },
  /**
   * 设置页「服务」一栏会同步调 llmState()（没有 .catch 兜底，缺方法会整树卸载成白屏）。
   * Web 版没有主进程、也没有本机密钥文件：对话与知识点由随包样本知识库应答，
   * 这里如实回答「没有落盘的密钥」，写操作一律拒绝并说明原因。
   */
  async llmState() {
    return {
      saved: false,
      masked: '',
      updatedAt: null,
      file: 'Web 版不读写本机密钥文件',
      envOverride: false,
      model: WEB_LLM_MODEL
    };
  },
  async llmSetKey() {
    return { ok: false, error: 'Web 版不保存密钥，对话由随包样本知识库应答' };
  },
  async llmTest() {
    return { ok: true, message: 'Web 版使用随包样本知识库，无需密钥' };
  },
  async llmClearKey() {
    return { ok: true, state: await api.llmState() };
  },
  async kpRebuild() {
    return { ok: true, reused: true, message: 'Web 版使用随包导出的知识点' };
  },
  async kpList(courseId: number) {
    const data = await ready();
    const id = Number(courseId);
    /** 与桌面端契约一致：{ kps, coursePlatform }，不是裸数组 */
    return {
      kps: noteRows(data, id) as never,
      coursePlatform: courseOf(data, id)?.platform ?? null
    };
  },
  async transcriptQuery(params: Record<string, unknown>) {
    const data = await ready();
    const courseId = Number(params?.courseId ?? currentCourseId(data));
    return { ok: true, segments: data.transcripts[String(courseId)] || [] };
  },
  async usageSummary(params: { fromMs?: number; toMs?: number; courseId?: number }) {
    const data = await ready();
    const from = Number(params?.fromMs || 0);
    const to = Number(params?.toMs || Date.now());
    const rows = data.usage.filter(
      (row) => row.ts >= from && row.ts <= to && (params?.courseId == null || row.courseId === Number(params.courseId))
    );
    const dayKey = (ts: number) => {
      const date = new Date(ts);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const byDay = new Map<string, Record<string, number | string>>();
    for (const row of rows) {
      const key = `${dayKey(row.ts)}|${row.model}`;
      const item = byDay.get(key) || {
        day: dayKey(row.ts),
        model: row.model,
        promptTokens: 0,
        cachedTokens: 0,
        completionTokens: 0,
        costCny: 0,
        requests: 0
      };
      item.promptTokens = Number(item.promptTokens) + row.promptTokens;
      item.cachedTokens = Number(item.cachedTokens) + row.cachedTokens;
      item.completionTokens = Number(item.completionTokens) + row.completionTokens;
      item.costCny = Number(item.costCny) + row.costCny;
      item.requests = Number(item.requests) + 1;
      byDay.set(key, item);
    }
    const byCourse = new Map<number | null, { courseId: number | null; title: string; tokens: number; costCny: number; requests: number }>();
    for (const row of rows) {
      const key = row.courseId;
      const item = byCourse.get(key) || {
        courseId: key,
        title: key == null ? '未绑定课程' : clip(stripBilibili(courseOf(data, key)?.title || `课程 ${key}`), 40),
        tokens: 0,
        costCny: 0,
        requests: 0
      };
      item.tokens += row.promptTokens + row.completionTokens;
      item.costCny += row.costCny;
      item.requests += 1;
      byCourse.set(key, item);
    }
    return {
      fromMs: from,
      toMs: to,
      totals: {
        requests: rows.length,
        promptTokens: rows.reduce((sum, row) => sum + row.promptTokens, 0),
        cachedTokens: rows.reduce((sum, row) => sum + row.cachedTokens, 0),
        completionTokens: rows.reduce((sum, row) => sum + row.completionTokens, 0),
        costCny: rows.reduce((sum, row) => sum + row.costCny, 0),
        estimated: 0
      },
      rows: [...byDay.values()].sort((a, b) => String(b.day).localeCompare(String(a.day))) as never,
      courses: [...byCourse.values()].sort((a, b) => b.tokens - a.tokens)
    };
  },
  /** 周报：Web 预览没有本机库，只回空周；资料页/复习页卡片据此显示“暂无记录”而不是报错 */
  async weeklyReportGet() {
    await ready();
    const { weekStart, weekEnd } = currentWeekBounds();
    return {
      ok: true,
      weekStart,
      weekEnd,
      facts: emptyWeeklyFacts(weekStart, weekEnd),
      narrative: `本周（${weekStart.slice(5)} 至 ${weekEnd.slice(5)}）还没有可统计的学习记录。`,
      template: '',
      model: null,
      cached: false,
      generatedAt: null,
      llm: { used: false, ok: true, reason: null }
    };
  },
  async weeklyReportGenerate() {
    return api.weeklyReportGet();
  },

  async chatSend(payload: {
    courseId?: number | null;
    message: string;
    anchorMs?: number;
    threadId?: number | null;
    useCourseContext?: boolean;
    freshThread?: boolean;
    threadSource?: 'workbench' | 'float';
    images?: number[];
  }) {
    const data = await ready();
    const courseId = payload.useCourseContext === false ? null : payload.courseId ?? currentCourseId(data);
    let threadId = payload.threadId ?? null;
    if (!threadId || payload.freshThread) {
      const thread = createThread(courseId, clip(payload.message, 40), payload.threadSource || 'workbench');
      threadId = thread.id;
    }
    currentThreadId = threadId;
    addUserMessage(threadId, payload);
    persist();
    const result = streamReply({ threadId, courseId, prompt: payload.message, anchorMs: payload.anchorMs, source: payload.threadSource });
    return result;
  },
  async chatCancel(requestId: string) {
    if (streaming && streaming.requestId === requestId) stopStreaming(true);
    return { ok: true };
  },
  async chatHistory(params: { courseId: number; limit?: number }) {
    const data = await ready();
    const thread = state.chat.threads.find((item) => item.courseId === Number(params.courseId)) || null;
    const messages = thread ? (state.chat.messages[String(thread.id)] || []).slice(-(params.limit || 40)) : [];
    return { thread: thread ? { id: thread.id } : null, messages: messages as never };
  },
  async chatThreads(params?: { search?: string; source?: 'workbench' | 'float' }) {
    await ready();
    const keyword = (params?.search || '').trim();
    const threads = state.chat.threads
      .filter((thread) => (params?.source ? thread.source === params.source : true))
      .filter((thread) =>
        keyword
          ? thread.title.includes(keyword) || thread.preview.includes(keyword) || (thread.firstUser || '').includes(keyword)
          : true
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { ok: true, threads: threads as never };
  },
  async chatThreadCreate(payload?: { courseId?: number | null; title?: string; source?: 'workbench' | 'float' }) {
    const data = await ready();
    const thread = createThread(
      payload?.courseId ?? currentCourseId(data),
      payload?.title || '新对话',
      payload?.source || 'workbench'
    );
    currentThreadId = thread.id;
    persist();
    scheduleEmit();
    return { ok: true, thread: thread as never };
  },
  async chatThreadRename(payload: { threadId: number; title: string }) {
    await ready();
    const thread = threadRow(Number(payload.threadId));
    if (!thread) return { ok: false, thread: null };
    thread.title = clip(payload.title, 60);
    thread.updatedAt = Date.now();
    persist();
    scheduleEmit();
    return { ok: true, thread: thread as never };
  },
  async chatThreadDelete(payload: { threadId: number }) {
    await ready();
    const threadId = Number(payload.threadId);
    state.chat.threads = state.chat.threads.filter((thread) => thread.id !== threadId);
    delete state.chat.messages[String(threadId)];
    if (currentThreadId === threadId) currentThreadId = null;
    persist();
    scheduleEmit();
    return { ok: true };
  },
  async chatThreadContext(payload: { threadId: number; off: boolean }) {
    await ready();
    const thread = threadRow(Number(payload.threadId));
    if (!thread) return { ok: false, thread: null };
    thread.contextOff = Boolean(payload.off);
    persist();
    scheduleEmit();
    return { ok: true, thread: thread as never };
  },
  async chatMessages(params: { threadId: number; limit?: number }) {
    await ready();
    const threadId = Number(params.threadId);
    const thread = threadRow(threadId);
    const messages = (state.chat.messages[String(threadId)] || []).slice(-(params.limit || 200));
    if (thread) currentThreadId = threadId;
    return { ok: true, thread: thread as never, messages: messages as never };
  },
  async chatRegenerate(payload: { threadId: number; courseId?: number | null; useCourseContext?: boolean }) {
    const data = await ready();
    const threadId = Number(payload.threadId);
    const list = state.chat.messages[String(threadId)] || [];
    while (list.length && list[list.length - 1].role !== 'user') list.pop();
    const prompt = list[list.length - 1]?.content || '';
    state.chat.messages[String(threadId)] = list;
    persist();
    return streamReply({
      threadId,
      courseId: payload.useCourseContext === false ? null : payload.courseId ?? currentCourseId(data),
      prompt
    });
  },
  async chatImagePick() {
    const file = await new Promise<File | null>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = false;
      input.onchange = () => resolve(input.files?.[0] || null);
      input.oncancel = () => resolve(null);
      input.click();
    });
    if (!file) return { ok: true, images: [] };
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
    const base64 = dataUrl.split(',')[1] || '';
    const saved = await api.chatImageSave({ name: file.name, mime: file.type || 'image/png', dataBase64: base64 });
    return { ok: true, images: [saved] };
  },
  async chatImageSave(payload: { name: string; mime: string; dataBase64: string }) {
    await ready();
    const raw = `data:${payload.mime || 'image/png'};base64,${payload.dataBase64}`;
    const dataUrl = await shrinkImage(raw);
    const id = state.chat.nextId++;
    state.images[String(id)] = { name: payload.name || '图片', mime: payload.mime || 'image/png', dataUrl };
    persist();
    return {
      ok: true,
      image: { id, path: dataUrl, name: payload.name || '图片', mime: payload.mime || 'image/png', bytes: Math.round(dataUrl.length * 0.75) },
      thumb: dataUrl,
      ocrChars: 0
    };
  },

  async uiSettings() {
    await ready();
    return state.ui;
  },
  async uiSettingsSet(patch: Record<string, unknown>) {
    await ready();
    Object.assign(state.ui, patch);
    persist(true);
    if (patch && 'backgroundTheme' in patch) {
      window.dispatchEvent(new CustomEvent('cc:background-theme', { detail: (patch as { backgroundTheme: string }).backgroundTheme }));
    }
    scheduleEmit();
    return state.ui;
  },
  uiReady() {},
  splashReady() {},
  splashRevealStarted() {},
  splashDone() {},
  onSplashReveal() {
    return () => {};
  },
  async openExternal(target: string) {
    const url = String(target || '');
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: '只支持 http(s) 链接' };
    window.open(url, '_blank', 'noopener');
    return { ok: true };
  },

  async productsStatus(courseId: number) {
    const data = await ready();
    const art = data.artifacts[String(courseId)] || {};
    const deck = art.deck as { exists?: boolean; path?: string; generatedAt?: number; sizeBytes?: number } | undefined;
    const notes = art.notes as { exists?: boolean; path?: string } | undefined;
    return {
      deck: {
        ok: true,
        exists: Boolean(deck?.exists),
        path: deck?.path || null,
        bytes: 0,
        pages: data.counts[String(courseId)]?.slides || null,
        sourcePages: data.counts[String(courseId)]?.slides || 0,
        stale: false
      },
      pack: {
        ok: true,
        courseId,
        kpCount: data.counts[String(courseId)]?.kps || 0,
        artifactsDir: null,
        items: {
          notes: { path: notes?.path || null, exists: Boolean(notes?.exists), stale: false },
          plan: { path: null, exists: false, stale: false },
          review: { path: null, exists: false, stale: false }
        }
      }
    } as never;
  },
  async buildDeck(courseId: number) {
    const data = await ready();
    return { ok: true, reused: true, path: '（Web 版不落盘）', pages: data.counts[String(courseId)]?.slides || 0, sourcePages: data.counts[String(courseId)]?.slides || 0 };
  },
  async buildPack(payload: { courseId: number }) {
    const data = await ready();
    return { ok: true, reused: true, path: '（Web 版不落盘）', pages: data.counts[String(payload.courseId)]?.kps || 0 };
  },
  async quickGenerate(courseId: number) {
    return { ok: true, deck: await api.buildDeck(courseId), pack: await api.buildPack({ courseId }) };
  },
  /** 导出在 Web 预览里不落盘：明确拒绝，避免点了导出把页面带崩 */
  async previewPack() {
    return { ok: false, reason: 'web-preview', error: '浏览器预览不写本地文件，请在桌面端导出' };
  },
  async exportPack() {
    return { ok: false, reason: 'web-preview', error: '浏览器预览不写本地文件，请在桌面端导出' };
  },
  async desktopRecent() {
    const data = await ready();
    const artifactOf = (courseId: number) => {
      const row = (data.artifacts[String(courseId)] || {}) as Record<string, { exists?: boolean; path?: string | null }>;
      const pick = (key: string) => ({ exists: Boolean(row[key]?.exists), stale: false, path: row[key]?.path || null });
      return { artifactsDir: null, deck: pick('deck'), notes: pick('notes'), plan: pick('plan'), review: pick('review') };
    };
    const courses = data.courses.slice(0, 6).map((course) => ({
      ...course,
      title: stripBilibili(course.title),
      lastSeenAt: course.lastSeenAt,
      totalDurationMs: course.totalDurationMs,
      sessions: data.sessions[String(course.id)]?.sessions || 0,
      segments: data.counts[String(course.id)]?.transcripts || 0,
      chars: (data.transcripts[String(course.id)] || []).reduce((sum, segment) => sum + segment.text.length, 0),
      kps: data.counts[String(course.id)]?.kps || 0,
      slides: data.counts[String(course.id)]?.slides || 0,
      artifacts: artifactOf(course.id)
    }));
    return { ok: true, courses, total: data.courses.length };
  },
  async openArtifact(payload: { courseId: number; kind: string }) {
    const data = await ready();
    const url = openBlobHtml(artifactHtml(data, Number(payload.courseId), payload.kind));
    return { ok: true, message: url };
  },
  async revealArtifacts(courseId: number) {
    return { ok: false, message: `Web 版不提供本地文件夹；课程 #${courseId} 的产物已在「资料」页可预览` };
  },

  async reviewBootstrap(payload?: { today?: string }) {
    await ready();
    return reviewBootstrap(payload);
  },
  async reviewStartRound(payload: { courseId?: number; roundId?: number }) {
    await ready();
    return startRound(payload);
  },
  async reviewTaskGet(payload: { taskId: number }) {
    await ready();
    return taskGet(payload);
  },
  async reviewAnswerSubmit(payload: { questionId: number; answer: unknown }) {
    await ready();
    return answerSubmit(payload);
  },
  async reviewClueSubmit(payload: { clueId: number }) {
    await ready();
    return clueSubmit(payload);
  },
  /** 合成台只在桌面端可用：Web 预览固定走经典线索流程，这里给出明确的降级答复。 */
  async reviewInferGet() {
    await ready();
    return { ok: false, mode: 'classic', message: 'Web 预览版暂不支持合成台' };
  },
  async reviewInferCombine() {
    await ready();
    return { ok: false, message: 'Web 预览版暂不支持合成台' };
  },
  async reviewInferHint() {
    await ready();
    return { ok: false, message: 'Web 预览版暂不支持合成台' };
  },
  async reviewInferSource() {
    await ready();
    return { ok: false, message: 'Web 预览版暂不支持合成台' };
  },
  async reviewInferMode() {
    await ready();
    return { ok: true, mode: 'classic' as const };
  },
  async reviewPause(payload: { taskId: number }) {
    await ready();
    return pause(payload);
  },
  async reviewTaskComplete(payload: { taskId: number }) {
    await ready();
    return taskComplete(payload);
  },
  async reviewMindmapGet(payload: { taskId: number }) {
    await ready();
    return mindmapGet(payload);
  },
  async reviewMindmapExport(payload: { courseId: number; roundNo: number; svg: string; json?: string }) {
    await ready();
    if (state.lastExport.svg) URL.revokeObjectURL(state.lastExport.svg);
    return mindmapExport(payload);
  },
  async reviewFeynmanStart(payload: { taskId: number }) {
    await ready();
    return feynmanStart(payload);
  },
  async reviewFeynmanMessage(payload: { taskId: number; message: string }) {
    await ready();
    return feynmanMessage(payload);
  },
  async reviewFeynmanFinish(payload: { taskId: number }) {
    await ready();
    return feynmanFinish(payload);
  },
  async reviewClear() {
    await ready();
    return clearReview();
  },
  async reviewSetKind(payload: { courseId: number; kind: 'memory' | 'skill' }) {
    await ready();
    return setKind(payload);
  },

  async libraryIndex() {
    const data = await ready();
    const series = (state.series || data.series) as never[];
    const courses = data.courses
      .filter((course) => !state.removedCourseIds.includes(course.id))
      .map((course) => ({ ...course, title: course.title }));
    const counts = Object.fromEntries(
      courses.map((course) => [
        course.id,
        data.counts[String(course.id)] || { kps: 0, transcripts: 0, slides: 0 }
      ])
    );
    const artifacts = Object.fromEntries(
      courses.map((course) => {
        const row = (data.artifacts[String(course.id)] || {}) as Record<string, { exists?: boolean; path?: string | null }>;
        const pick = (key: string) => ({
          exists: Boolean(row[key]?.exists),
          stale: false,
          path: row[key]?.path || null
        });
        return [
          course.id,
          { artifactsDir: null, deck: pick('deck'), notes: pick('notes'), plan: pick('plan'), review: pick('review') }
        ];
      })
    );
    return {
      ok: true,
      rootDir: '浏览器内课程库（真实样本）',
      coursesDir: '磁盘目录不随 Web 部署',
      series,
      courses,
      sessions: data.sessions,
      sessionRows: [],
      counts,
      artifacts,
      dirs: data.dirs,
      trashCount: state.removedCourseIds.length
    } as never;
  },
  async libraryRegister(dirName: string) {
    return { ok: false, message: `Web 版不扫描本地目录（${dirName}）` };
  },
  async libraryReveal() {
    return { ok: false, message: 'Web 版不提供本地路径' };
  },
  async courseSelect(courseId: number) {
    const data = await ready();
    const course = courseOf(data, Number(courseId));
    if (!course) return { ok: false, message: '课程不存在' };
    state.selectedCourseId = course.id;
    persist();
    scheduleEmit();
    return { ok: true, courseId: course.id, courseTitle: stripBilibili(course.title) };
  },
  async seriesCreate(payload: { title: string; kind?: 'up' | 'topic' }) {
    const data = await ready();
    const list = (state.series || data.series).slice();
    const id = Math.max(0, ...list.map((item) => item.id)) + 1;
    const series = {
      id,
      title: clip(payload.title, 40),
      kind: payload.kind || 'topic',
      origin: 'manual' as const,
      sortOrder: list.length,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    list.push(series);
    state.series = list;
    persist();
    scheduleEmit();
    return { ok: true, series: series as never, seriesList: list as never };
  },
  async seriesUpdate(payload: { id: number; title?: string; kind?: 'up' | 'topic' }) {
    const data = await ready();
    const list = (state.series || data.series).slice();
    const series = list.find((item) => item.id === Number(payload.id));
    if (!series) return { ok: false, message: '系列不存在', seriesList: list as never };
    if (payload.title) series.title = clip(payload.title, 40);
    if (payload.kind) series.kind = payload.kind;
    series.updatedAt = Date.now();
    state.series = list;
    persist();
    scheduleEmit();
    return { ok: true, series: series as never, seriesList: list as never };
  },
  async seriesAssign(payload: { seriesId: number | null; courseIds: number[] }) {
    const data = await ready();
    let changed = 0;
    for (const courseId of payload.courseIds) {
      const course = courseOf(data, Number(courseId));
      if (!course) continue;
      course.seriesId = payload.seriesId == null ? null : Number(payload.seriesId);
      course.seriesOrder = payload.seriesId == null ? null : course.seriesOrder ?? 0;
      changed += 1;
    }
    persist();
    scheduleEmit();
    return { ok: true, changed, seriesList: (state.series || data.series) as never };
  },
  async seriesReorder(payload: { orderedIds: number[] }) {
    const data = await ready();
    const list = (state.series || data.series).slice();
    payload.orderedIds.forEach((id, index) => {
      const series = list.find((item) => item.id === Number(id));
      if (series) series.sortOrder = index;
    });
    state.series = list;
    persist();
    scheduleEmit();
    return { ok: true, changed: payload.orderedIds.length, seriesList: list as never };
  },
  async seriesCoursesReorder(payload: { seriesId: number; orderedCourseIds: number[] }) {
    const data = await ready();
    payload.orderedCourseIds.forEach((id, index) => {
      const course = courseOf(data, Number(id));
      if (course) course.seriesOrder = index;
    });
    persist();
    return { ok: true, changed: payload.orderedCourseIds.length };
  },
  async courseTrashList() {
    return { ok: true, items: [] };
  },
  async courseTrashSoftDelete(payload: { courseIds: number[] }) {
    state.removedCourseIds = [...new Set([...state.removedCourseIds, ...payload.courseIds.map(Number)])];
    persist();
    scheduleEmit();
    return { ok: true, batch: `web-${Date.now()}`, deleted: payload.courseIds.length };
  },
  async courseTrashRestore(payload: { batch: string }) {
    return { ok: false, message: `Web 版不保留回收站（${payload.batch}）` };
  },
  async courseTrashPurge(payload: { batch: string }) {
    return { ok: false, message: `Web 版不保留回收站（${payload.batch}）` };
  },
  async openPath(target: string) {
    if (!target) return { ok: false, message: '没有可打开的目标' };
    if (/^(blob:|https?:)/i.test(target)) {
      window.open(target, '_blank', 'noopener');
      return { ok: true, message: target };
    }
    return { ok: false, message: 'Web 版不能打开本地路径' };
  },

  async petExpand(expanded: boolean) {
    return { side: state.pet.side, offsetX: expanded ? 0 : 0, offsetY: 0 };
  },
  petReveal() {},
  petDragStart() {},
  petDragMove() {},
  petDragEnd() {},
  petMenu() {},
  async petMute(muted: boolean) {
    state.pet.muted = Boolean(muted);
    persist();
    scheduleEmit();
    return { muted: state.pet.muted };
  },
  async petSpeechMode(mode: 'silent' | 'quiet' | 'talkative') {
    state.pet.speechMode = mode;
    persist();
    scheduleEmit();
    return { ok: true, settings: buildSnapshot(sample!).pet as never };
  },
  async petBubbleTarget(value: number) {
    state.pet.bubbleTarget = Math.max(0, Math.min(100, Number(value)));
    persist();
    scheduleEmit();
    return { ok: true, settings: buildSnapshot(sample!).pet as never };
  },
  async bubbleGenerate() {
    return { ok: false, reason: 'Web 版不弹桌宠气泡', code: 'web' };
  },
  async bubbleShow() {
    return { ok: false, reason: 'Web 版不弹桌宠气泡' };
  },
  onBubbleClosed() {
    return () => {};
  },
  onBubbleClicked() {
    return () => {};
  },
  onBubbleData() {
    return () => {};
  },
  bubbleHide() {},
  bubbleClick() {},
  bubbleReady() {},
  async petStyle(style: 'flat' | 'pseudo3d') {
    state.pet.imageStyle = style;
    persist(true);
    scheduleEmit();
    return { imageStyle: style };
  },
  async petSkin(skin: string) {
    state.pet.skin = skin;
    persist(true);
    scheduleEmit();
    return { skin };
  },
  async petAppearance(appearance: 'frog' | 'moling') {
    state.pet.appearance = appearance;
    persist(true);
    scheduleEmit();
    return { appearance };
  },
  async petMolingTheme(theme: 'basic' | 'moon' | 'pond') {
    state.pet.molingTheme = theme;
    persist(true);
    scheduleEmit();
    return { molingTheme: theme };
  },
  async petAvatar(avatar: 'momo' | 'planet') {
    state.pet.molingAvatar = avatar;
    persist(true);
    scheduleEmit();
    return { molingAvatar: avatar };
  },
  petHide() {},
  async petNoteAdd(payload: { courseId: number; text: string; atMs?: number }) {
    return api.noteAdd({ courseId: payload.courseId, text: payload.text, atMs: payload.atMs });
  },
  async floatNoteOpen() {
    return { ok: false };
  },
  async floatNoteClose() {
    return { ok: false };
  },
  async floatAiOpen() {
    return { ok: false, threadId: null };
  },
  async floatAiClose() {
    return { ok: false };
  },
  async floatAiBack() {
    return { ok: false };
  },
  async floatCapture() {
    return { ok: false };
  },
  onPanelOpen() {
    return () => {};
  },

  async noteList(payload?: { courseId?: number; filter?: 'all' | 'key' | 'question' | 'review'; search?: string }) {
    const data = await ready();
    const courseId = payload?.courseId ?? currentCourseId(data);
    let rows = noteRows(data, courseId);
    if (payload?.filter && payload.filter !== 'all') {
      rows = rows.filter((row) => row.noteKind === payload.filter);
    }
    if (payload?.search) {
      const keyword = payload.search.trim();
      rows = rows.filter((row) =>
        `${row.title}${row.summary || ''}${(row.points as string[]).join('')}`.includes(keyword)
      );
    }
    return { ok: true, notes: rows as never };
  },
  async noteAdd(payload: {
    courseId: number;
    text: string;
    kind?: 'key' | 'question' | 'review';
    atMs?: number;
    slideId?: number | null;
    relatedKpId?: number | null;
    sourceKind?: string;
    sourceRef?: number | null;
    sourceLabel?: string | null;
  }) {
    const data = await ready();
    const courseId = Number(payload.courseId);
    const id = Date.now() % 100000000;
    const note = {
      id,
      courseId,
      seq: (state.notes[String(courseId)] || []).length,
      title: clip(payload.text, 40),
      summary: payload.text,
      points: [],
      tags: [],
      codeText: null,
      startMs: Number(payload.atMs || 0),
      endMs: Number(payload.atMs || 0),
      slideId: payload.slideId ?? null,
      relatedKpId: payload.relatedKpId ?? null,
      origin: 'manual',
      state: 'active',
      noteKind: payload.kind || 'key',
      pinned: false,
      sourceKind: payload.sourceKind,
      sourceRef: payload.sourceRef ?? null,
      sourceLabel: payload.sourceLabel ?? null,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    state.notes[String(courseId)] = [note, ...(state.notes[String(courseId)] || [])];
    persist();
    scheduleEmit();
    return note as never;
  },
  async noteUpdate(payload: { id: number; text?: string; kind?: 'key' | 'question' | 'review'; pinned?: boolean }) {
    await ready();
    for (const [courseId, notes] of Object.entries(state.notes)) {
      const note = notes.find((item) => item.id === Number(payload.id));
      if (!note) continue;
      if (payload.text != null) {
        note.summary = payload.text;
        note.title = clip(payload.text, 40);
      }
      if (payload.kind) note.noteKind = payload.kind;
      if (payload.pinned != null) note.pinned = payload.pinned;
      note.updatedAt = Date.now();
      state.notes[courseId] = notes;
      persist();
      scheduleEmit();
      return { ok: true, note: note as never };
    }
    return { ok: false, message: '只支持修改自己记的笔记' };
  },
  async noteDelete(payload: { ids: number[] }) {
    await ready();
    let changed = 0;
    for (const [courseId, notes] of Object.entries(state.notes)) {
      const next = notes.filter((note) => !payload.ids.includes(note.id));
      changed += notes.length - next.length;
      state.notes[courseId] = next;
    }
    persist();
    scheduleEmit();
    return { ok: true, changed };
  },
  async noteRestore() {
    return { ok: true, changed: 0 };
  },
  async noteClear(payload?: { courseId?: number }) {
    await ready();
    const key = String(payload?.courseId ?? currentCourseId(sample!));
    const changed = (state.notes[key] || []).length;
    state.notes[key] = [];
    persist();
    scheduleEmit();
    return { ok: true, changed };
  },
  petCloseConsent() {},
  log() {}
};

export type WebBridge = typeof api;

export function installBridge() {
  if (typeof window === 'undefined') return;
  if ((window as unknown as { cc?: WebBridge }).cc) return;
  (window as unknown as { cc: WebBridge }).cc = api as unknown as WebBridge & { cc?: never };
  subscribe(() => scheduleEmit());
  void ready();
  // 暴露只读的调试入口，便于排查适配层问题（不污染全局 window.cc）。
  (window as unknown as { __studymate?: unknown }).__studymate = { sampleReady, state };
}
