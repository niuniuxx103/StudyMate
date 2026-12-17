import { app } from 'electron';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import WebSocket from 'ws';
import { WS_URL, WS_PORT, ROLES, PAIRING_CODE } from '@cc/shared';
import { ENDPOINT_FILE, log } from './logger';

export interface PageSnapshot {
  /** 允许扩展透传额外字段；FullscreenTracker 按普通对象读取 */
  [key: string]: unknown;
  tabId?: number | null;
  url: string;
  title: string;
  playing: boolean;
  currentTime: number;
  duration?: number;
  videoRect?: { x: number; y: number; width: number; height: number } | null;
  viewport?: { width: number; height: number } | null;
  screen?: { x: number; y: number; dpr: number } | null;
  fullscreen?: boolean;
  playerMode?: string | null;
  zone?: string | null;
  upName?: string | null;
  /** 采集合集信息：只有采集端明确提供时才存在，桌面窗口采集通常为 null */
  seasonId?: string | null;
  seasonTitle?: string | null;
  pages?: Array<{ page: number | null; cid: number | null; part: string; duration: number }>;
  hasDanmaku?: boolean;
  hasVideo?: boolean;
  /** 桌面客户端窗口采集字段（浏览器扩展不会带） */
  platform?: string | null;
  aid?: number | null;
  cid?: number | null;
  hwnd?: number | null;
  timeAnchor?: { ms: number; source: string; confidence: string } | null;
  source?: 'extension' | 'desktop';
  updatedAt?: number;
}

export interface P1Status {
  scene: {
    candidate: boolean;
    verdict: string;
    confidence: number;
    reason: string;
    signals: string[];
    fingerprint: string;
    title: string;
    normalizedUrl: string;
    rulesVersion: string;
  } | null;
  /** 进入课程页时由 core 发起的一次性询问；null 表示当前不该弹授权窗 */
  ask?: {
    id: string;
    fingerprint: string;
    title: string;
    confidence: number;
    at: number;
  } | null;
  consent: { state: string; source: string; suppressUntil: number | null };
  course: {
    id: number;
    fingerprint: string;
    title: string;
    upName: string | null;
    zone: string | null;
    url?: string;
    autoPolicy: string;
    suppressUntil: number | null;
    sceneConfidence: number | null;
    source?: 'auto' | 'manual';
    platform?: string | null;
    /** false 表示这门课的时间点不能当成分秒展示或跳转 */
    timeReliable?: boolean;
  } | null;
  session: {
    id: number;
    courseId: number;
    startedAt: number;
    mode: string;
    source?: 'auto' | 'manual';
  } | null;
  capture: {
    active: boolean;
    slides: number;
    transcripts?: number;
    chars?: number;
    coverage?: Array<[number, number]>;
    coverageMs?: number;
    dropped?: Record<string, number>;
    last?: unknown;
    lastAt?: number | null;
    /** 抓帧暂停原因：未识别到课程 / 未开启伴学 / 未授权 / 视频未播放 */
    paused?: { reason: string; message: string } | null;
    lastSkip?: { reason: string; at: number } | null;
  };
  subtitle?: {
    pulled: boolean;
    at: number | null;
    source: string | null;
    lang: string | null;
    error: string | null;
  };
  rulesVersion?: string;
  thresholds?: { ask: number; keyword: number; suppressHours: number };
  dataDir?: string;
}

export interface KnowledgePoint {
  id: number;
  courseId: number;
  seq: number;
  title: string;
  summary: string | null;
  points: string[];
  tags: string[];
  codeText: string | null;
  startMs: number;
  endMs: number;
  slideId: number | null;
  relatedKpId: number | null;
  /** auto = 模型生成，manual = 用户速记 */
  origin?: string;
  state: string;
  noteKind?: 'key' | 'question' | 'review';
  pinned?: boolean;
  sourceKind?: string;
  sourceRef?: number | null;
  sourceLabel?: string | null;
  createdAt: number;
  updatedAt?: number;
}

export interface P2State {
  key: { ready: boolean; origin: string | null; model: string };
  courseId: number | null;
  /** 课程库手动切换的当前课程；null 表示沿用采集场景 */
  selectedCourseId?: number | null;
  selectedAt?: number | null;
  /** 课程名：未开播但已绑定课程时胶囊也能显示真实课程名 */
  courseTitle?: string | null;
  subtitle: {
    segments: number;
    chars: number;
    durationMs: number;
    firstMs: number;
    lastMs: number;
    coveredMs: number;
    coverageRatio: number | null;
    medianCueMs: number | null;
    p90CueMs: number | null;
    lang: string | null;
    langs: Array<{ lang: string | null; segments: number }>;
  } | null;
  degraded: { kind: string; message: string } | null;
  pipeline: { state: string; done: number; total: number; error: string | null; message: string | null; lastAt: number | null };
  kps: KnowledgePoint[];
  lastKp: KnowledgePoint | null;
  usageToday: { requests: number; promptTokens: number; completionTokens: number; costCny: number };
}

export interface ChatImageRef {
  id: number;
  name: string;
  path: string;
  ocrChars: number;
  /** 主进程按需补上的缩略图 dataURL；聊天记录本身不存图 */
  thumb?: string | null;
}

export interface ChatRef {
  /** RAG 来源编号，例如 S1 */
  sourceId?: string;
  kind?: 'kp' | 'transcript';
  kpId: number | null;
  title: string;
  startMs: number;
  endMs?: number | null;
  /** 桌面客户端为 false：界面不展示时间码、不按时间跳转 */
  timeReliable?: boolean;
}

export interface ChatMessage {
  id: number;
  threadId: number;
  role: string;
  content: string;
  createdAt: number;
  anchorMs?: number | null;
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs?: number | null;
  images?: ChatImageRef[];
  refs?: ChatRef[] | null;
  promptVersion?: string | null;
  /** 0/false：桌面端课程，展示时剥视频时间码。缺省视为可靠 */
  timeReliable?: boolean;
}

export interface ChatThreadRow {
  id: number;
  courseId: number | null;
  courseTitle?: string | null;
  title: string;
  contextOff: boolean;
  source: 'workbench' | 'float';
  preview: string;
  firstUser?: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface BridgeState {
  coreConnected: boolean;
  page: PageSnapshot | null;
  extension: { version: string | null; browser: string | null } | null;
  clients: { desktop: number; extension: number };
  lastAck: unknown;
  p1: P1Status | null;
  p2: P2State | null;
  chat: {
    threadId: number | null;
    messages: ChatMessage[];
    streaming: {
      requestId: string;
      threadId: number | null;
      text: string;
      done: boolean;
      error: string | null;
      errorCode: string | null;
      timeReliable?: boolean;
    } | null;
  };
  /** 资料包生成进度（evt.p4.pack.progress）：主进程只转述，不猜 */
  packProgress: {
    courseId: number | null;
    phase: string;
    done: number;
    total: number;
    percent: number;
    calls: number;
    cached: number;
    message: string | null;
    at: number;
  } | null;
}

const state: BridgeState = {
  coreConnected: false,
  page: null,
  extension: null,
  clients: { desktop: 0, extension: 0 },
  lastAck: null,
  p1: null,
  p2: null,
  chat: { threadId: null, messages: [], streaming: null },
  packProgress: null
};

type Listener = (snapshot: BridgeState) => void;

let listener: Listener | null = null;
let ws: WebSocket | null = null;
let coreProc: ChildProcess | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let attempts = 0;
let stopped = false;

const pending = new Map<string, { resolve: (v: unknown) => void; timer: NodeJS.Timeout }>();

export function getBridgeState(): BridgeState {
  return state;
}

/** 诊断：core 子进程 pid（未启动时为 null） */
export function getCorePid(): number | null {
  return coreProc?.pid ?? null;
}

export function pushChatMessage(message: ChatMessage) {
  state.chat.messages = [...state.chat.messages.filter((m) => m.id !== message.id), message];
  state.chat.threadId = message.threadId;
  emit();
}

export function setChatMessages(threadId: number | null, messages: ChatMessage[]) {
  state.chat.threadId = threadId;
  state.chat.messages = messages;
  emit();
}

export function clearChatStreaming() {
  state.chat.streaming = null;
  emit();
}

export function subscribe(cb: Listener) {
  listener = cb;
  cb(state);
}

function emit() {
  listener?.(state);
}

function readEndpoint(): { port: number; token: string } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(ENDPOINT_FILE, 'utf8'));
    if (typeof raw.token === 'string' && Number(raw.port) > 0) return raw;
  } catch {
    /* 不存在或损坏 */
  }
  return null;
}

function httpHealth(timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: WS_PORT, path: '/health', timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * P1 的 SQLite 用 node:sqlite，需 Node >= 22.5。
 * Electron 32 内置 Node 20 不满足，因此优先用系统 node 启动本地服务。
 */
function detectSystemNode(): string | null {
  const candidate = process.env.CC_NODE || 'node';
  try {
    const version = execFileSync(candidate, ['-p', 'process.versions.node'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true
    }).trim();
    const [major, minor] = version.split('.').map((n) => Number(n));
    if (major > 22 || (major === 22 && minor >= 5)) return candidate;
    log('core', '系统 node 版本过低，无法使用 node:sqlite', { version });
  } catch {
    log('core', '未找到系统 node，P1 数据库能力不可用', { candidate });
  }
  return null;
}

let systemNode: string | null | undefined;

/**
 * 打包后 core 与自带 Node 运行时随安装包分发（extraResources）：
 * - core/index.cjs 由 tools/package.mjs 预打包，避免运行时解析 workspace 依赖
 * - node/node.exe 提供 node:sqlite（Electron 32 内置 Node 20 不满足）
 */
function packagedCore(): { script: string; node: string } | null {
  if (!app.isPackaged) return null;
  const base = process.resourcesPath;
  const script = path.join(base, 'core', 'index.cjs');
  const node =
    process.platform === 'win32' ? path.join(base, 'node', 'node.exe') : path.join(base, 'node', 'node');
  return fs.existsSync(script) && fs.existsSync(node) ? { script, node } : null;
}

function spawnCore() {
  if (coreProc) return;
  const packaged = packagedCore();
  const script = packaged?.script || path.join(app.getAppPath(), '..', '..', 'services', 'core', 'src', 'index.mjs');
  if (!fs.existsSync(script)) {
    log('core', '本地服务脚本不存在，跳过自启动', { script, packaged: Boolean(packaged) });
    return;
  }
  let exe: string;
  let useSystem: boolean;
  if (packaged) {
    exe = packaged.node;
    useSystem = true;
  } else {
    if (systemNode === undefined) systemNode = detectSystemNode();
    useSystem = Boolean(systemNode);
    exe = useSystem ? (systemNode as string) : process.execPath;
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  // core 是独立 Node 进程，拿不到 Electron 的 userData 路径；
  // 设置页写入的 llm.json 在 userData 下，这里显式告诉它去哪读。
  env.CC_USERDATA = app.getPath('userData');
  if (useSystem) delete env.ELECTRON_RUN_AS_NODE;
  else env.ELECTRON_RUN_AS_NODE = '1';
  log('core', '启动本地服务', { script, node: exe, system: useSystem, bundled: Boolean(packaged) });
  coreProc = spawn(exe, [script], {
    cwd: path.dirname(script),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  coreProc.stdout?.on('data', (buf) => log('core.out', String(buf).trim()));
  coreProc.stderr?.on('data', (buf) => log('core.err', String(buf).trim()));
  coreProc.on('exit', (code) => {
    log('core', '本地服务退出', { code });
    coreProc = null;
    state.coreConnected = false;
    emit();
    if (!stopped) scheduleReconnect();
  });
}

async function ensureCore(): Promise<{ port: number; token: string } | null> {
  if (await httpHealth()) {
    const ep = readEndpoint();
    if (ep) return ep;
  }
  spawnCore();
  for (let i = 0; i < 40; i++) {
    await wait(250);
    if (await httpHealth()) {
      const ep = readEndpoint();
      if (ep) return ep;
    }
  }
  return null;
}

function scheduleReconnect() {
  if (stopped) return;
  if (reconnectTimer) return;
  attempts += 1;
  const delay = Math.min(5000, 500 * 2 ** Math.min(attempts, 4));
  log('ws', '安排重连', { delay, attempts });
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    const ep = await ensureCore();
    if (ep) connectCore(ep);
  }, delay);
}

export function connectCore(endpoint: { port: number; token: string }) {
  if (stopped) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  log('ws', '连接本地服务', { url: WS_URL });
  const socket = new WebSocket(WS_URL, { origin: `http://127.0.0.1:${WS_PORT}` });
  ws = socket;

  socket.on('open', () => {
    socket.send(
      JSON.stringify({
        type: 'auth',
        token: endpoint.token,
        role: ROLES.DESKTOP,
        version: app.getVersion()
      })
    );
  });

  socket.on('message', (raw) => {
    let msg: any;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (msg.type === 'auth.ok') {
      state.coreConnected = true;
      attempts = 0;
      log('ws', '鉴权通过');
      emit();
      void requestCore('p1.status', {}, 3000).then((res) => {
        if (res && res.result) {
          state.p1 = res.result as P1Status;
          emit();
        }
      });
      void requestCore('p2.status', {}, 3000).then((res) => {
        if (res && res.result && !res.error) {
          state.p2 = res.result as P2State;
          emit();
        }
      });
      return;
    }

    if (msg.type === 'res' && msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id)!;
      clearTimeout(item.timer);
      pending.delete(msg.id);
      item.resolve(msg);
      return;
    }

    if (msg.type === 'evt') {
      if (msg.method === 'evt.page.state') {
        state.page = msg.params as PageSnapshot;
        emit();
      } else if (msg.method === 'evt.connection') {
        state.clients = {
          desktop: Number(msg.params?.desktop || 0),
          extension: Number(msg.params?.extension || 0)
        };
        const info = msg.params?.extInfo;
        state.extension = info
          ? { version: info.extVersion || null, browser: info.browser || null }
          : null;
        emit();
      } else if (msg.method === 'evt.command.ack') {
        state.lastAck = msg.params;
        emit();
      } else if (msg.method === 'evt.scene.state') {
        state.p1 = msg.params as P1Status;
        emit();
      } else if (msg.method === 'evt.capture.state') {
        state.p1 = { ...(state.p1 || {}), capture: msg.params } as P1Status;
        emit();
      } else if (msg.method === 'evt.p1.state') {
        state.p1 = msg.params as P1Status;
        emit();
      } else if (msg.method === 'evt.p2.state') {
        state.p2 = msg.params as P2State;
        emit();
      } else if (msg.method === 'evt.kp.created') {
        const kp = msg.params?.kp as KnowledgePoint | undefined;
        if (kp && state.p2 && (state.p2.courseId == null || state.p2.courseId === kp.courseId)) {
          const exists = state.p2.kps.some((k) => k.id === kp.id);
          state.p2 = {
            ...state.p2,
            kps: exists ? state.p2.kps : [kp, ...state.p2.kps].slice(0, 6),
            lastKp: kp
          };
          emit();
        }
      } else if (msg.method === 'evt.chat.delta') {
        const p = msg.params || {};
        if (!state.chat.streaming || state.chat.streaming.requestId !== p.requestId) {
          state.chat.streaming = {
            requestId: String(p.requestId),
            threadId: p.threadId == null ? null : Number(p.threadId),
            text: '',
            done: false,
            error: null,
            errorCode: null,
            timeReliable: typeof p.timeReliable === 'boolean' ? p.timeReliable : undefined
          };
        }
        // 增量协议：中间事件只带 delta，直接追加；兼容旧版仍回传全量 text 的情况
        const delta = String(p.delta || '');
        if (typeof p.text === 'string' && p.text.length > 0) {
          state.chat.streaming.text = p.text;
        } else if (delta) {
          state.chat.streaming.text += delta;
        }
        if (p.done && !state.chat.streaming.text) {
          state.chat.streaming.text = String(p.text || '');
        }
        if (typeof p.timeReliable === 'boolean') state.chat.streaming.timeReliable = p.timeReliable;
        state.chat.streaming.done = Boolean(p.done);
        state.chat.streaming.error = p.error ? String(p.error) : null;
        state.chat.streaming.errorCode = p.errorCode ? String(p.errorCode) : null;
        emit();
      } else if (msg.method === 'evt.chat.message') {
        const message = msg.params?.message as ChatMessage | undefined;
        if (message) {
          state.chat.messages = [...state.chat.messages.filter((m) => m.id !== message.id), message];
          state.chat.threadId = message.threadId;
          emit();
        }
      } else if (msg.method === 'evt.p4.pack.progress') {
        // 长任务进度：只更新快照，具体文案由主进程按当前生成任务决定是否展示
        const params = msg.params || {};
        state.packProgress = {
          courseId: params.courseId == null ? null : Number(params.courseId),
          phase: String(params.phase || ''),
          done: Number(params.done || 0),
          total: Number(params.total || 0),
          percent: Number(params.percent || 0),
          calls: Number(params.calls || 0),
          cached: Number(params.cached || 0),
          message: params.message ? String(params.message) : null,
          at: Date.now()
        };
        emit();
      } else if (msg.method === 'evt.usage.updated') {
        void requestCore('p2.status', {}, 2500).then((res) => {
          if (res && res.result && !res.error) {
            state.p2 = res.result as P2State;
            emit();
          }
        });
      }
    }
  });

  socket.on('close', (code) => {
    state.coreConnected = false;
    emit();
    log('ws', '连接断开', { code });
    ws = null;
    scheduleReconnect();
  });

  socket.on('error', (err) => {
    log('ws', '连接错误', { message: err.message });
  });
}

export async function startCore() {
  const ep = await ensureCore();
  if (!ep) {
    log('core', `本地服务启动失败：请检查 ${WS_PORT} 端口与日志`);
    scheduleReconnect();
    return;
  }
  connectCore(ep);
}

export function requestCore(method: string, params: unknown = {}, timeoutMs = 8000): Promise<any> {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      resolve({ error: { code: 'CORE_OFFLINE', message: '本地服务未连接' } });
      return;
    }
    const id = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ error: { code: 'TIMEOUT', message: '请求超时' } });
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ v: 1, id, type: 'req', method, params, ts: Date.now() }));
  });
}

export function stopCoreClient(timeoutMs = 2500): Promise<void> {
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const child = coreProc;
  const exited = child
    ? new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      })
    : Promise.resolve();

  // 先通过已有 WS 请求 core 优雅退出（Windows 下 kill 只能强杀，无法触发 SIGTERM 处理）
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ v: 1, id: 'quit', type: 'req', method: 'core.shutdown', params: {}, ts: Date.now() }));
      log('core', '请求本地服务优雅退出', { pid: child?.pid ?? null });
    }
  } catch {
    /* 走强杀兜底 */
  }

  return exited.then(async () => {
    if (child && child.exitCode == null) {
      log('core', '本地服务未在超时内退出，强制结束', { pid: child.pid, timeoutMs });
      try {
        child.kill('SIGTERM');
      } catch {
        /* 忽略 */
      }
      await wait(600);
      if (child.exitCode == null) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 忽略 */
        }
      }
    }
    try {
      ws?.close();
    } catch {
      /* 忽略 */
    }
    ws = null;
    coreProc = null;
  });
}

/** 退出时断开状态订阅，避免窗口销毁后仍回调 broadcast */
export function unsubscribe() {
  listener = null;
}

/**
 * 仅用于 smoke 截图：以扩展身份注入一条页面状态，让 P1 界面在未打开浏览器时可渲染。
 * 走真实鉴权与 page.tick 通道，不直接改内存状态；不作为场景判定准确率的证据。
 */
let smokePairingCode: string | null = null;

export async function injectSmokePage(page: Record<string, unknown>): Promise<boolean> {
  let endpoint: { port?: number };
  try {
    endpoint = JSON.parse(fs.readFileSync(ENDPOINT_FILE, 'utf8'));
  } catch {
    return false;
  }
  const port = Number(endpoint.port);
  if (!port) return false;
  return new Promise((resolve) => {
    const smokeOrigin = `chrome-extension://${'a'.repeat(32)}`;
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      origin: smokeOrigin
    });
    let settled = false;
    const timer = setTimeout(() => done(false), 6000);
    function done(ok: boolean) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.close();
      } catch {
        /* 忽略 */
      }
      resolve(ok);
    }
    client.on('open', () => {
      client.send(
        JSON.stringify({
          type: 'auth',
          role: ROLES.EXTENSION,
          token: smokePairingCode || PAIRING_CODE,
          origin: smokeOrigin,
          version: 'smoke'
        })
      );
    });
    client.on('message', (raw) => {
      let msg: { type?: string; id?: string; error?: unknown; pairingCode?: string };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === 'auth.ok') {
        if (msg.pairingCode) smokePairingCode = String(msg.pairingCode);
        client.send(
          JSON.stringify({
            v: 1,
            id: 'smoke-tick',
            type: 'req',
            method: 'page.tick',
            params: page
          })
        );
      } else if (msg.type === 'res' && msg.id === 'smoke-tick') {
        setTimeout(() => done(!msg.error), 400);
      }
    });
    client.on('error', () => done(false));
  });
}
