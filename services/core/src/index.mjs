/**
 * 墨墨本地服务（P1 版）
 * - 固定端口 127.0.0.1:17890，提供 /ws 通道
 * - 首帧鉴权：桌面端用运行时 token，扩展用构建期配对码 + chrome-extension:// 来源校验
 * - 心跳：服务端 10s 一次 ping，两次无 pong 断开
 * - 落盘：%LOCALAPPDATA%\CourseCompanion\{runtime\endpoint.json, logs\core.log, data\cc.db}
 * - P1：场景判定 → 授权 → 会话 → 覆盖区间 → 课件页登记
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { BRAND } from './brand.mjs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import {
  PROTOCOL_VERSION,
  WS_PORT,
  WS_PATH,
  PAIRING_CODE,
  ROLES,
  METHODS,
  EVENTS,
  makeResponse,
  makeEvent,
  makeError
} from '@cc/shared';
import { openDatabase, SCHEMA_VERSION } from './db.mjs';
import { backfillIdentity } from './identity.mjs';
import { createStore } from './store.mjs';
import { createP1 } from './p1.mjs';
import { createP2 } from './p2.mjs';
import { createDeck } from './deck.mjs';
import { createPack } from './pack.mjs';
import { createExport } from './export.mjs';
import { createBubble } from './bubble.mjs';
import { createLibrary } from './library.mjs';
import { makeLlm } from './llm.mjs';
import { reindex as ragReindex, search as ragSearch, stats as ragStats } from './retrieval.mjs';
import { createReview } from './review.mjs';
import { createWeekly } from './weekly.mjs';

const APP_VERSION = '0.3.0-p2';
/** 自测可覆盖端口；默认仍为协议固定端口 */
const PORT = Number(process.env.CC_PORT || WS_PORT);
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const BASE_DIR = process.env.CC_BASE_DIR || path.join(LOCAL, 'CourseCompanion');
const LOG_DIR = path.join(BASE_DIR, 'logs');
const RUNTIME_DIR = path.join(BASE_DIR, 'runtime');
const DATA_DIR = process.env.CC_DATA_DIR || path.join(BASE_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'cc.db');
const LOG_FILE = path.join(LOG_DIR, 'core.log');
const ENDPOINT_FILE = path.join(RUNTIME_DIR, 'endpoint.json');
/** 可选：固定允许接入的扩展 ID（32 位 a-p）。存在该文件时不再接受其他扩展。 */
const EXTENSION_ALLOWLIST_FILE = path.join(BASE_DIR, 'config', 'extension-allowlist.json');
/** 一次性配对码：首次运行生成并写入本机配置；扩展首次用内置引导码换绑后即失效 */
const PAIRING_FILE = path.join(BASE_DIR, 'config', 'pairing.json');

function savePairingConfig(cfg) {
  fs.mkdirSync(path.dirname(PAIRING_FILE), { recursive: true });
  const tmp = `${PAIRING_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, PAIRING_FILE);
}

function loadPairingConfig() {
  fs.mkdirSync(path.dirname(PAIRING_FILE), { recursive: true });
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(PAIRING_FILE, 'utf8'));
  } catch {
    cfg = null;
  }
  if (!cfg || !/^[a-f0-9]{32}$/i.test(String(cfg.code || ''))) {
    cfg = {
      code: crypto.randomBytes(16).toString('hex'),
      createdAt: Date.now(),
      revoked: Boolean(cfg?.revoked),
      boundAt: null,
      boundOrigin: null
    };
    savePairingConfig(cfg);
  }
  return cfg;
}

const pairing = loadPairingConfig();

const runtimeToken = crypto.randomBytes(24).toString('hex');
const startedAt = Date.now();

const state = {
  latestPage: null,
  extInfo: null,
  desktop: new Set(),
  extension: new Set(),
  /** 同一扩展的重复连接：保留为备用，不参与下发，活动连接只认一条 */
  extensionStandby: new Set(),
  startedAt
};

let store = null;
let p1 = null;
let p2 = null;
let deck = null;
let pack = null;
let exporter = null;
let bubble = null;
let library = null;
let review = null;
let weekly = null;
let llm = null;
let db = null;
/** 由 main() 注入：桌面端请求退出时调用 */
let requestShutdown = null;

/**
 * seek 采样状态：内容脚本按固定间隔跳转，落定后通知 core，
 * core 在随后的一小段窗口内放行桌面端截帧（视频此时并非"播放中"，所以单独授权）。
 */
const seekSample = {
  active: false,
  courseId: null,
  startedAt: 0,
  armedUntil: 0,
  holdMs: 2600,
  seq: 0,
  timeMs: 0,
  settled: 0,
  skipped: 0,
  lastError: null,
  /** 最近一次 capture.check 的放行结果，用于排查"core 放行但桌面端没截" */
  lastCheck: null,
  /** 桌面端最后一次真正截帧的时间（slide.report 到达时刷新） */
  lastReportAt: 0,
  lastReport: null
};

function seekArmed() {
  return seekSample.active && seekSample.courseId != null && Date.now() < seekSample.armedUntil;
}

function ensureDirs() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  rotateCoreLog();
}

/**
 * 收紧数据目录 ACL：endpoint.json 里的运行时 token、cc.db、logger 都在这棵树下。
 * 去掉继承（避免 Users/Sandbox 组可读），只保留当前用户 + SYSTEM + Administrators。
 */
function hardenDataDir() {
  if (process.platform !== 'win32' || process.env.CC_SKIP_ACL === '1') return;
  try {
    let who = '';
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        who = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
          encoding: 'utf8',
          timeout: 3000 + attempt * 3000,
          windowsHide: true
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    const sid = (who.match(/(S-1-5-[\d-]+)/) || [])[1];
    if (!sid) throw new Error('无法解析当前用户 SID');
    execFileSync(
      'icacls',
      [BASE_DIR, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true }
    );
    log('security', '数据目录权限已收紧', { dir: BASE_DIR });
  } catch (err) {
    log('security', '数据目录权限收紧失败（不影响运行）', { message: err.message });
  }
}

/** 日志脱敏：密钥形态一律打码，避免任何异常分支把 Authorization 落盘 */
function redact(text) {
  return String(text)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***');
}

const MAX_CORE_LOG_BYTES = 8 * 1024 * 1024;
let coreStdoutBroken = false;
let coreLogWrites = 0;
function onCoreStreamError() {
  coreStdoutBroken = true;
}
try {
  process.stdout?.on?.('error', onCoreStreamError);
  process.stderr?.on?.('error', onCoreStreamError);
} catch {
  /* 非标准 stdio 忽略 */
}

function rotateCoreLog() {
  try {
    const stat = fs.statSync(LOG_FILE);
    if (stat.size < MAX_CORE_LOG_BYTES) return;
    if (stat.size > 64 * 1024 * 1024) {
      fs.unlinkSync(LOG_FILE);
      return;
    }
    const backup = `${LOG_FILE}.1`;
    if (fs.existsSync(backup)) {
      try {
        if (fs.statSync(backup).size > 32 * 1024 * 1024) fs.unlinkSync(backup);
        else fs.unlinkSync(`${backup}.2`);
      } catch {
        /* ignore */
      }
    }
    if (fs.existsSync(backup)) fs.unlinkSync(backup);
    fs.renameSync(LOG_FILE, backup);
  } catch {
    /* 轮转失败不影响运行 */
  }
}

function log(tag, message, extra) {
  try {
    const body = typeof message === 'string' ? message : JSON.stringify(message);
    const line = `${new Date().toISOString()} [${tag}] ${redact(body)}${
      extra ? ' ' + redact(JSON.stringify(extra)) : ''
    }`;
    if (!coreStdoutBroken) {
      try {
        console.log(line);
      } catch {
        coreStdoutBroken = true;
      }
    }
    try {
      fs.appendFileSync(LOG_FILE, line + '\n');
      coreLogWrites += 1;
      if (coreLogWrites % 250 === 0) rotateCoreLog();
    } catch {
      /* 日志失败不影响主流程 */
    }
  } catch {
    /* 日志本身不能影响主流程 */
  }
}

function writeEndpoint(port) {
  const payload = {
    port,
    token: runtimeToken,
    pairingCode: pairing.code,
    pid: process.pid,
    version: APP_VERSION,
    protocol: PROTOCOL_VERSION,
    startedAt
  };
  const tmp = `${ENDPOINT_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, ENDPOINT_FILE);
}

function removeEndpoint() {
  try {
    const cur = JSON.parse(fs.readFileSync(ENDPOINT_FILE, 'utf8'));
    if (cur.pid === process.pid) fs.unlinkSync(ENDPOINT_FILE);
  } catch {
    /* 文件不存在或已被替换 */
  }
}

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(targets, msg) {
  for (const ws of targets) send(ws, msg);
}

function connectionInfo() {
  return {
    desktop: state.desktop.size,
    extension: state.extension.size,
    coreReady: true,
    extInfo: state.extInfo
  };
}

function broadcastConnection() {
  const evt = makeEvent(EVENTS.CONNECTION, connectionInfo());
  broadcast(state.desktop, evt);
}

function handlePageState(ws, params) {
  const prev = state.latestPage;
  const next = {
    tabId: params.tabId ?? null,
    url: String(params.url || ''),
    title: String(params.title || ''),
    playing: Boolean(params.playing),
    currentTime: Number(params.currentTime || 0),
    duration: Number(params.duration || 0),
    videoRect: params.videoRect || null,
    viewport: params.viewport || null,
    screen: params.screen || null,
    fullscreen: Boolean(params.fullscreen),
    playerMode: params.playerMode || null,
    parts: Number(params.parts || 0),
    zone: params.zone || null,
    upName: params.upName || null,
    seasonId: params.seasonId == null ? null : String(params.seasonId).slice(0, 64),
    seasonTitle: params.seasonTitle == null ? null : String(params.seasonTitle).slice(0, 200),
    pages: Array.isArray(params.pages)
      ? params.pages
          .slice(0, 500)
          .map((part) => ({
            page: Number(part?.page) || null,
            cid: part?.cid == null ? null : Number(part.cid),
            part: part?.part == null ? '' : String(part.part).slice(0, 300),
            duration: Number(part?.duration) || 0
          }))
          .filter((part) => part.page || part.cid)
      : [],
    hasDanmaku: Boolean(params.hasDanmaku),
    hasVideo: Boolean(params.hasVideo),
    /** 桌面客户端窗口采集专用字段（浏览器扩展不会带） */
    platform: params.platform ? String(params.platform) : null,
    aid: params.aid == null ? null : Number(params.aid),
    cid: params.cid == null ? null : Number(params.cid),
    hwnd: params.hwnd == null ? null : Number(params.hwnd),
    timeAnchor: params.timeAnchor || null,
    source: params.source === 'desktop' ? 'desktop' : 'extension',
    updatedAt: Date.now()
  };
  state.latestPage = next;

  const changed =
    !prev ||
    prev.url !== next.url ||
    prev.playing !== next.playing ||
    prev.tabId !== next.tabId;
  if (changed) {
    log('page', `playing=${next.playing} t=${next.currentTime.toFixed(1)}`, {
      url: next.url,
      title: next.title
    });
  }
  broadcast(state.desktop, makeEvent(EVENTS.PAGE_STATE, next));
  try {
    p1?.onPageState(next);
  } catch (err) {
    log('error', 'P1 处理页面状态失败', { message: err.message });
  }
  try {
    const s = p1?.status();
    if (p2 && s?.session && s.course && (s.subtitle?.stats?.segments || 0) >= 3) {
      p2.touch(s.course.id);
    }
  } catch (err) {
    log('error', 'P2 触发失败', { message: err.message });
  }
  return { ok: true };
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** 扩展 ID 白名单：仅当用户放置 config/extension-allowlist.json 时生效 */
function extensionAllowlist() {
  try {
    const raw = JSON.parse(fs.readFileSync(EXTENSION_ALLOWLIST_FILE, 'utf8'));
    const ids = Array.isArray(raw) ? raw : raw?.ids;
    return Array.isArray(ids) ? ids.map(String).filter((id) => /^[a-p]{32}$/.test(id)) : [];
  } catch {
    return [];
  }
}

function authConnection(ws, msg) {
  const role = msg.role;
  const token = String(msg.token || '');
  // 只信任握手头里的 Origin：payload 自报的 origin 可被任意客户端伪造
  const origin = String(ws.ccOrigin || '');

  if (role !== ROLES.DESKTOP && role !== ROLES.EXTENSION) {
    return { ok: false, code: 'AUTH_ROLE', message: 'unknown role' };
  }

  if (role === ROLES.DESKTOP) {
    if (!safeEqual(token, runtimeToken)) {
      return { ok: false, code: 'AUTH_TOKEN', message: 'bad runtime token' };
    }
  } else {
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      return { ok: false, code: 'AUTH_ORIGIN', message: 'extension origin required' };
    }
    const allow = extensionAllowlist();
    if (allow.length && !allow.includes(origin.slice('chrome-extension://'.length))) {
      return { ok: false, code: 'AUTH_ORIGIN', message: 'extension id not in allowlist' };
    }
    if (pairing.revoked) {
      return { ok: false, code: 'AUTH_REVOKED', message: 'pairing revoked' };
    }
    // 已绑定到某个扩展 ID 后，其他来源即使拿到码也不能接入（防复制）
    if (pairing.boundOrigin && pairing.boundOrigin !== origin) {
      return { ok: false, code: 'AUTH_ORIGIN', message: 'pairing bound to another extension' };
    }
    const isBound = safeEqual(token, pairing.code);
    // 内置引导码：首次配对可用；已绑定时仅允许同一个扩展 ID 用它恢复。
    // 扩展重装/清空 storage 会丢掉一次性码，若不放开这条恢复路径，该扩展将永久无法重连。
    const sameOrigin = Boolean(pairing.boundOrigin && pairing.boundOrigin === origin);
    const isBootstrap = safeEqual(token, PAIRING_CODE) && (!pairing.boundAt || sameOrigin);
    if (!isBound && !isBootstrap) {
      return { ok: false, code: 'AUTH_TOKEN', message: 'bad pairing code' };
    }
    if (isBootstrap && !isBound) {
      const recovery = Boolean(pairing.boundAt);
      pairing.boundAt = Date.now();
      pairing.boundOrigin = origin;
      savePairingConfig(pairing);
      log('auth', recovery ? '同一扩展用引导码恢复配对' : '扩展完成一次性配对', { origin });
    }
  }

  ws.ccRole = role;
  ws.ccOrigin = origin;
  ws.isAlive = true;
  if (role === ROLES.DESKTOP) {
    state.desktop.add(ws);
  } else {
    // MV3 Service Worker 被唤醒/重启时可能残留旧 socket，同一扩展会出现多条已鉴权连接。
    // 不能直接 close 旧的：两端都还活着时会互相顶掉，形成每 2s 一次的鉴权重连风暴。
    // 做法是活动连接只保留最新一条，旧连接降级为备用（不断开），断开时再提升。
    for (const old of [...state.extension]) {
      state.extension.delete(old);
      if (old.readyState === 1) state.extensionStandby.add(old);
      else {
        try {
          old.terminate();
        } catch {
          /* 忽略 */
        }
      }
    }
    while (state.extensionStandby.size > 1) {
      const [oldest] = state.extensionStandby;
      state.extensionStandby.delete(oldest);
      try {
        oldest.terminate();
      } catch {
        /* 忽略 */
      }
    }
    state.extension.add(ws);
  }

  log('auth', `role=${role}`, { origin, version: msg.version || null });
  return { ok: true, pairingCode: role === ROLES.EXTENSION ? pairing.code : null };
}

const DESKTOP_ONLY = new Set([
  METHODS.CORE_HEALTH,
  METHODS.OVERLAY_COMMAND,
  METHODS.SCENE_JUDGE,
  METHODS.SCENE_CONSENT,
  METHODS.SESSION_START_MANUAL,
  METHODS.SESSION_END,
  METHODS.CAPTURE_CHECK,
  METHODS.SLIDE_REPORT,
  METHODS.PAGE_TICK_LOCAL,
  METHODS.DESKTOP_SESSION_START,
  METHODS.DESKTOP_SESSION_STOP,
  METHODS.DESKTOP_SUBTITLE_REPORT,
  METHODS.DESKTOP_RECENT,
  METHODS.DESKTOP_PROGRESS,
  METHODS.P1_STATUS,
  METHODS.DB_HEALTH,
  METHODS.P2_STATUS,
  METHODS.TRANSCRIPT_QUERY,
  METHODS.KP_LIST,
  METHODS.KP_REBUILD,
  METHODS.KP_ADD_MANUAL,
  METHODS.NOTE_LIST,
  METHODS.NOTE_ADD,
  METHODS.NOTE_UPDATE,
  METHODS.NOTE_DELETE,
  METHODS.NOTE_RESTORE,
  METHODS.NOTE_CLEAR,
  METHODS.P3_BUILD_SLIDES,
  METHODS.P3_DECK_STATUS,
  METHODS.P3_SEEK_START,
  METHODS.P3_SEEK_STOP,
  METHODS.P3_SEEK_STATUS,
  METHODS.P4_PACK_BUILD,
  METHODS.P4_PACK_STATUS,
  METHODS.P4_PACK_EXPORT,
  METHODS.P4_PACK_PREVIEW,
  METHODS.BUBBLE_GENERATE,
  METHODS.LIBRARY_INDEX,
  METHODS.LIBRARY_REGISTER,
  METHODS.REVIEW_BOOTSTRAP,
  METHODS.REVIEW_START_ROUND,
  METHODS.REVIEW_TASK_GET,
  METHODS.REVIEW_ANSWER_SUBMIT,
  METHODS.REVIEW_CLUE_SUBMIT,
  METHODS.REVIEW_INFER_GET,
  METHODS.REVIEW_INFER_COMBINE,
  METHODS.REVIEW_INFER_HINT,
  METHODS.REVIEW_INFER_SOURCE,
  METHODS.REVIEW_PAUSE,
  METHODS.REVIEW_TASK_COMPLETE,
  METHODS.REVIEW_MINDMAP_GET,
  METHODS.REVIEW_FEYNMAN_START,
  METHODS.REVIEW_FEYNMAN_MESSAGE,
  METHODS.REVIEW_FEYNMAN_FINISH,
  METHODS.REVIEW_CLEAR,
  METHODS.REVIEW_SET_KIND,
  METHODS.COURSE_SELECT,
  METHODS.CHAT_SEND,
  METHODS.CHAT_CANCEL,
  METHODS.CHAT_HISTORY,
  METHODS.CHAT_THREADS,
  METHODS.CHAT_THREAD_CREATE,
  METHODS.CHAT_THREAD_RENAME,
  METHODS.CHAT_THREAD_DELETE,
  METHODS.CHAT_THREAD_CONTEXT,
  METHODS.CHAT_MESSAGES,
  METHODS.CHAT_REGENERATE,
  METHODS.CHAT_IMAGE_ADD,
  METHODS.RAG_REINDEX,
  METHODS.RAG_STATS,
  METHODS.RAG_SEARCH,
  METHODS.USAGE_SUMMARY,
  METHODS.WEEKLY_REPORT_GET,
  METHODS.WEEKLY_REPORT_GENERATE,
  'core.shutdown',
  'core.pairing.rotate'
]);

const EXTENSION_ONLY = new Set([
  METHODS.APP_HELLO,
  METHODS.PAGE_CONTEXT,
  METHODS.PAGE_TICK,
  METHODS.PAGE_ACK,
  METHODS.SUBTITLE_REPORT,
  METHODS.SEEK_READY,
  METHODS.SEEK_DONE,
  METHODS.SEEK_SKIP
]);

function roleAllowed(role, method) {
  if (DESKTOP_ONLY.has(method)) return role === ROLES.DESKTOP;
  if (EXTENSION_ONLY.has(method)) return role === ROLES.EXTENSION;
  return true;
}

async function dispatch(ws, msg) {
  const method = msg.method;
  const params = msg.params || {};

  switch (method) {
    case 'core.shutdown': {
      // 桌面端退出时先请求优雅退出（Windows 下 kill 无法触发 SIGTERM 处理）
      setTimeout(() => {
        try {
          requestShutdown?.('desktop');
        } catch {
          process.exit(0);
        }
      }, 30);
      return makeResponse(msg.id, { ok: true });
    }
    case 'core.pairing.rotate': {
      pairing.code = crypto.randomBytes(16).toString('hex');
      pairing.revoked = false;
      pairing.boundAt = null;
      pairing.boundOrigin = null;
      savePairingConfig(pairing);
      log('auth', '配对码已轮换（扩展需重新配对）', {});
      return makeResponse(msg.id, { ok: true, pairingCode: pairing.code });
    }
    case METHODS.CORE_HEALTH: {
      return makeResponse(msg.id, {
        status: 'ok',
        version: APP_VERSION,
        protocol: PROTOCOL_VERSION,
        port: PORT,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        clients: connectionInfo(),
        latestPage: state.latestPage,
        extInfo: state.extInfo,
        logFile: LOG_FILE,
        db: dbHealth(),
        p1: p1 ? p1.status() : null
      });
    }
    case METHODS.APP_HELLO: {
      state.extInfo = {
        extVersion: params.extVersion || null,
        browser: params.browser || null,
        pageKind: params.pageKind || null,
        at: Date.now()
      };
      log('extension', 'hello', state.extInfo);
      broadcast(state.desktop, makeEvent(EVENTS.CONNECTION, connectionInfo()));
      return makeResponse(msg.id, { ok: true, serverVersion: APP_VERSION });
    }
    case METHODS.APP_PING:
      return makeResponse(msg.id, { ts: Date.now() });
    case METHODS.PAGE_CONTEXT:
    case METHODS.PAGE_TICK:
    case METHODS.PAGE_TICK_LOCAL:
      return makeResponse(msg.id, handlePageState(ws, params));
    case METHODS.DESKTOP_SESSION_START: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = p1.desktopStart(params);
      log('scene', '桌面客户端会话开启', {
        ok: result.ok,
        courseId: result.courseId || null,
        reused: Boolean(result.reused)
      });
      return makeResponse(msg.id, result);
    }
    case METHODS.DESKTOP_SESSION_STOP: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, p1.desktopStop(params.reason || 'desktop_stop'));
    }
    case METHODS.DESKTOP_SUBTITLE_REPORT: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, p1.desktopSubtitle(params));
    }
    case METHODS.DESKTOP_RECENT: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, p1.recentDesktopCourses(params.limit));
    }
    case METHODS.DESKTOP_PROGRESS: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, p1.desktopProgress(params));
    }
    case METHODS.PAGE_ACK:
      broadcast(state.desktop, makeEvent(EVENTS.COMMAND_ACK, params));
      return makeResponse(msg.id, { ok: true });
    case METHODS.OVERLAY_COMMAND: {
      const fwd = {
        v: PROTOCOL_VERSION,
        id: `cmd-${Date.now().toString(36)}`,
        type: 'req',
        method: params.command,
        params: params.args || {},
        ts: Date.now()
      };
      broadcast(state.extension, fwd);
      log('command', String(params.command), { forwarded: state.extension.size });
      return makeResponse(msg.id, { forwarded: state.extension.size, id: fwd.id });
    }
    case METHODS.SCENE_JUDGE: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const payload = params.page || state.latestPage;
      if (!payload) return makeResponse(msg.id, null, makeError('NO_PAGE', '还没有页面状态'));
      p1.onPageState(payload);
      return makeResponse(msg.id, p1.status());
    }
    case METHODS.SCENE_CONSENT: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = p1.consent(params.action, params);
      log('scene', '授权动作', { action: params.action, ok: result.ok });
      return makeResponse(msg.id, result);
    }
    case METHODS.SESSION_START_MANUAL: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = p1.manualStart({ extensionConnected: state.extension.size > 0 });
      log('scene', '手动开启伴学请求', { ok: result.ok, code: result.error?.code || null });
      return makeResponse(msg.id, result);
    }
    case METHODS.SESSION_END: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = params.manual
        ? p1.manualStop(params.reason || 'user_manual')
        : p1.endSession(params.reason || 'user');
      return makeResponse(msg.id, result);
    }
    case METHODS.CAPTURE_CHECK: {
      if (!p1) return makeResponse(msg.id, { active: false, reason: 'db-unavailable' });
      const armed = seekArmed();
      const res = p1.captureCheck({ allowPaused: armed });
      if (armed && res.active) {
        // 落定窗口很窄，必须立刻截，不能等常规的 2s 间隔
        res.intervalMs = 1;
        res.seek = { timeMs: seekSample.timeMs, seq: seekSample.seq };
      }
      seekSample.lastCheck = { active: Boolean(res.active), reason: res.reason || null, at: Date.now() };
      return makeResponse(msg.id, res);
    }
    case METHODS.SLIDE_REPORT: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      if (seekSample.active) {
        seekSample.lastReportAt = Date.now();
        seekSample.lastReport = {
          action: params.action || null,
          reason: params.reason || null,
          pageNo: params.pageNo || null,
          timeMs: params.timeMs || null
        };
      }
      return makeResponse(msg.id, p1.slideReport(params));
    }
    case METHODS.SUBTITLE_REPORT: {
      if (!p1) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, p1.subtitleReport(params));
    }
    case METHODS.P1_STATUS:
      return makeResponse(msg.id, p1 ? p1.status() : null);
    case METHODS.P2_STATUS: {
      // 未开播时 p1 没有课程，沿用 p2 已绑定的课程，避免工作台胶囊/学习成果页被刷成未关联
      const courseId = params.courseId || p1?.status()?.course?.id || undefined;
      return makeResponse(msg.id, p2 ? p2.status(courseId) : null);
    }
    case METHODS.TRANSCRIPT_QUERY: {
      if (!store || !params.courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(msg.id, store.listTranscript(params.courseId, params));
    }
    case METHODS.KP_LIST: {
      if (!store || !params.courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      const course = store.getCourseById(params.courseId);
      return makeResponse(msg.id, {
        kps: store.listKnowledgePoints(params.courseId),
        coursePlatform: course?.platform || null
      });
    }
    case METHODS.KP_REBUILD: {
      if (!p2) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id;
      // sync=true 用于一键生成前补齐尾段知识点：同步跑完增量，而不是只排个 4s 后的定时器
      if (params.sync) return makeResponse(msg.id, await p2.runNow(courseId));
      return makeResponse(msg.id, p2.rebuild(courseId));
    }
    case METHODS.KP_ADD_MANUAL: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = Number(params.courseId) || p1?.status()?.course?.id;
      const text = String(params.text || '').trim().slice(0, 200);
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      if (!text) return makeResponse(msg.id, null, makeError('EMPTY_NOTE', '速记内容为空'));
      const atMs = Math.max(0, Math.round(Number(params.atMs) || 0));
      const contentHash = crypto
        .createHash('sha256')
        .update(`${courseId}|manual|${atMs}|${text}`)
        .digest('hex')
        .slice(0, 32);
      // 幂等：重复点击速记命中同一条内容哈希时返回已存在记录，而不是抛 UNIQUE 冲突
      const existing = store.findKnowledgePointByHash(courseId, contentHash);
      if (existing) {
        log('kp', '速记重复提交，返回已存在记录', { courseId, kpId: existing.id, atMs });
        return makeResponse(msg.id, { ...existing, replayed: true });
      }
      const seq =
        store
          .listKnowledgePoints(courseId)
          .reduce((max, kp) => Math.max(max, Number(kp.seq) || 0), 0) + 1;
      const title = (text.split(/[。！？!?\n]/)[0] || text).trim().slice(0, 40) || '速记';
      const kp = store.addKnowledgePoint({
        courseId,
        seq,
        title,
        summary: text,
        points: [text],
        spans: [[atMs, atMs + 1000]],
        origin: 'manual',
        tags: ['速记'],
        contentHash
      });
      log('kp', '速记已入库（manual）', { courseId, kpId: kp.id, atMs });
      ragReindex(store, courseId, log);
      return makeResponse(msg.id, kp);
    }
    case METHODS.NOTE_LIST: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = Number(params.courseId) || p1?.status()?.course?.id;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      const notes = store.listNotes({
        courseId,
        filter: String(params.filter || 'all'),
        search: String(params.search || '')
      });
      return makeResponse(msg.id, { ok: true, notes });
    }
    case METHODS.NOTE_ADD: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = Number(params.courseId) || p1?.status()?.course?.id;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      const atMs =
        params.atMs != null
          ? Math.max(0, Math.round(Number(params.atMs) || 0))
          : Math.max(0, Math.round(Number(p1?.status()?.page?.currentTime || 0) * 1000));
      const note = store.addNote({
        courseId,
        text: params.text,
        kind: params.kind,
        atMs,
        slideId: params.slideId == null ? null : Number(params.slideId),
        relatedKpId: params.relatedKpId == null ? null : Number(params.relatedKpId),
        sourceKind: params.sourceKind || 'manual',
        sourceRef: params.sourceRef == null ? null : Number(params.sourceRef),
        sourceLabel: params.sourceLabel || null
      });
      if (!note) return makeResponse(msg.id, null, makeError('EMPTY_NOTE', '笔记内容为空'));
      if (!note.replayed) ragReindex(store, courseId, log);
      log('kp', '悬浮笔记已入库', { courseId, noteId: note.id, replayed: Boolean(note.replayed), atMs });
      return makeResponse(msg.id, note);
    }
    case METHODS.NOTE_UPDATE: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const note = store.updateNote({
        id: params.id,
        text: params.text,
        kind: params.kind,
        pinned: params.pinned
      });
      return note
        ? makeResponse(msg.id, { ok: true, note })
        : makeResponse(msg.id, null, makeError('NO_NOTE', '笔记不存在或已删除'));
    }
    case METHODS.NOTE_DELETE: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const ids = (Array.isArray(params.ids) ? params.ids : params.id != null ? [params.id] : []).map(Number).filter(Boolean);
      const courseIds = new Set(
        ids.map((id) => store.getKnowledgePoint(id)?.courseId).filter((cid) => Number.isFinite(cid))
      );
      const changed = store.deleteNotes(ids);
      courseIds.forEach((cid) => ragReindex(store, cid, log));
      log('kp', '悬浮笔记软删除', { ids, changed });
      return makeResponse(msg.id, { ok: true, changed });
    }
    case METHODS.NOTE_RESTORE: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const ids = (Array.isArray(params.ids) ? params.ids : params.id != null ? [params.id] : []).map(Number).filter(Boolean);
      const courseIds = new Set(
        ids.map((id) => store.getKnowledgePoint(id)?.courseId).filter((cid) => Number.isFinite(cid))
      );
      const changed = store.restoreNotes(ids);
      courseIds.forEach((cid) => ragReindex(store, cid, log));
      return makeResponse(msg.id, { ok: true, changed });
    }
    case METHODS.NOTE_CLEAR: {
      if (!store) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = Number(params.courseId) || p1?.status()?.course?.id;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      const changed = store.clearNotes(courseId);
      ragReindex(store, courseId, log);
      log('kp', '悬浮笔记清空（软删）', { courseId, changed });
      return makeResponse(msg.id, { ok: true, changed });
    }
    case METHODS.P3_BUILD_SLIDES: {
      if (!deck) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(msg.id, await deck.build(courseId, { force: Boolean(params.force) }));
    }
    case METHODS.P3_DECK_STATUS: {
      if (!deck) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(msg.id, deck.status(courseId));
    }
    case METHODS.P4_PACK_BUILD: {
      if (!pack) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(
        msg.id,
        await pack.build({
          courseId,
          kinds: params.kinds,
          force: Boolean(params.force),
          template: params.template
        })
      );
    }
    case METHODS.P4_PACK_STATUS: {
      if (!pack) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(msg.id, pack.status(courseId, params.template));
    }
    case METHODS.P4_PACK_EXPORT: {
      if (!exporter) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(
        msg.id,
        await exporter.run({
          courseId,
          formats: params.formats,
          template: params.template,
          force: Boolean(params.force),
          linkMode: params.linkMode,
          scope: params.scope === 'review' ? 'review' : 'notes'
        })
      );
    }
    case METHODS.P4_PACK_PREVIEW: {
      if (!exporter) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      return makeResponse(
        msg.id,
        exporter.preview({ courseId, formats: params.formats, template: params.template, linkMode: params.linkMode })
      );
    }
    case METHODS.BUBBLE_GENERATE: {
      if (!bubble) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await bubble.generate(params));
    }
    case METHODS.LIBRARY_INDEX: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, library.index());
    }
    case METHODS.LIBRARY_REGISTER: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.register(params.dirName);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('REGISTER_FAILED', result.message || '登记失败'));
    }
    case METHODS.REVIEW_BOOTSTRAP:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.bootstrap(params));
    case METHODS.REVIEW_CODE_LANG_GENERATE: {
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = await review.codeLangGenerate(params);
      return result.ok ? makeResponse(msg.id, result) : makeResponse(msg.id, null, makeError('REVIEW_FAILED', result.message));
    }
    case METHODS.REVIEW_START_ROUND: {
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = review.startRound(params);
      return result.ok ? makeResponse(msg.id, result) : makeResponse(msg.id, null, makeError('REVIEW_FAILED', result.message));
    }
    case METHODS.REVIEW_TASK_GET:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.taskGet(params));
    case METHODS.REVIEW_ANSWER_SUBMIT:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.answerSubmit(params));
    case METHODS.REVIEW_CLUE_SUBMIT:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.clueSubmit(params));
    case METHODS.REVIEW_INFER_GET:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.inferGet(params));
    case METHODS.REVIEW_INFER_COMBINE:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.inferCombine(params));
    case METHODS.REVIEW_INFER_DISCARD:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.inferDiscard(params));
    case METHODS.REVIEW_INFER_RESTART:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.inferRestart(params));
    case METHODS.REVIEW_INFER_HINT:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.inferHint(params));
    case METHODS.REVIEW_INFER_SOURCE:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.inferSource(params));
    case METHODS.REVIEW_PAUSE:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.pause(params));
    case METHODS.REVIEW_TASK_COMPLETE:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.taskComplete(params));
    case METHODS.REVIEW_MINDMAP_GET:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.mindmapGet(params));
    case METHODS.REVIEW_FEYNMAN_START:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.feynmanStart(params));
    case METHODS.REVIEW_FEYNMAN_MESSAGE:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.feynmanMessage(params));
    case METHODS.REVIEW_FEYNMAN_FINISH:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await review.feynmanFinish(params));
    case METHODS.REVIEW_CLEAR:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.clearAll());
    case METHODS.REVIEW_SET_KIND:
      if (!review) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, review.setKind(params));
    case METHODS.COURSE_SELECT: {
      if (!p2) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = p2.selectCourse(params.courseId);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError(result.error.code, result.error.message));
    }
    case METHODS.SERIES_CREATE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.createSeries(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('SERIES_FAILED', result.message || '创建系列失败'));
    }
    case METHODS.SERIES_UPDATE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.updateSeries(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('SERIES_FAILED', result.message || '更新系列失败'));
    }
    case METHODS.SERIES_ASSIGN: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.assignCourses(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('SERIES_FAILED', result.message || '课程归组失败'));
    }
    case METHODS.SERIES_REORDER: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.reorderSeries(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('SERIES_FAILED', result.message || '系列排序失败'));
    }
    case METHODS.SERIES_COURSES_REORDER: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.reorderCourses(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('SERIES_FAILED', result.message || '系列内排序失败'));
    }
    case METHODS.COURSE_TRASH_LIST: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, { ok: true, items: library.listTrash() });
    }
    case METHODS.COURSE_TRASH_SOFT_DELETE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.softDeleteCourses(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('TRASH_FAILED', result.message || '删除课程失败'));
    }
    case METHODS.COURSE_TRASH_RESTORE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.restoreTrash(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('TRASH_FAILED', result.message || '恢复课程失败'));
    }
    case METHODS.COURSE_TRASH_PREPARE_PURGE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.preparePurge(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('TRASH_FAILED', result.message || '准备彻底删除失败'));
    }
    case METHODS.COURSE_TRASH_FINISH_PURGE: {
      if (!library) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      const result = library.finishPurge(params);
      return result.ok
        ? makeResponse(msg.id, result)
        : makeResponse(msg.id, null, makeError('TRASH_FAILED', result.message || '彻底删除失败'));
    }
    case METHODS.P3_SEEK_START: {
      const courseId = params.courseId || p1?.status()?.course?.id || null;
      if (!courseId) return makeResponse(msg.id, null, makeError('NO_COURSE', '缺少 courseId'));
      const st = p1?.status();
      if (!st?.session) return makeResponse(msg.id, null, makeError('NO_SESSION', '当前没有进行中的会话'));
      const args = {
        fromSec: Number(params.fromSec ?? 0),
        toSec: params.toSec == null ? null : Number(params.toSec),
        intervalSec: Number(params.intervalSec || 5),
        settleMs: Number(params.settleMs || 700),
        holdMs: Number(params.holdMs || 2600)
      };
      broadcast(state.extension, {
        v: PROTOCOL_VERSION,
        id: `seek-${Date.now().toString(36)}`,
        type: 'req',
        method: 'page.seek.sample',
        params: args,
        ts: Date.now()
      });
      Object.assign(seekSample, {
        active: true,
        courseId,
        startedAt: Date.now(),
        armedUntil: 0,
        holdMs: args.holdMs,
        seq: 0,
        timeMs: 0,
        settled: 0,
        skipped: 0,
        lastError: null
      });
      log('seek', '开始 seek 采样', { courseId, args, forwarded: state.extension.size });
      return makeResponse(msg.id, { ok: true, forwarded: state.extension.size, args });
    }
    case METHODS.P3_SEEK_STOP: {
      broadcast(state.extension, {
        v: PROTOCOL_VERSION,
        id: `seek-${Date.now().toString(36)}`,
        type: 'req',
        method: 'page.seek.stop',
        params: {},
        ts: Date.now()
      });
      seekSample.active = false;
      seekSample.armedUntil = 0;
      log('seek', '停止 seek 采样', { settled: seekSample.settled });
      return makeResponse(msg.id, { ok: true });
    }
    case METHODS.P3_SEEK_STATUS:
      return makeResponse(msg.id, {
        active: seekSample.active,
        armed: seekArmed(),
        courseId: seekSample.courseId,
        seq: seekSample.seq,
        timeMs: seekSample.timeMs,
        settled: seekSample.settled,
        skipped: seekSample.skipped,
        lastError: seekSample.lastError,
        lastCheck: seekSample.lastCheck,
        lastReportAt: seekSample.lastReportAt,
        lastReport: seekSample.lastReport || null,
        extensionClients: state.extension.size
      });
    case METHODS.SEEK_READY: {
      // 内容脚本还在跑就说明采样没停；core 重启过的话在这里自愈，避免静默失效
      if (!seekSample.active || seekSample.courseId == null) {
        const cid = p1?.status()?.course?.id ?? null;
        if (cid) {
          seekSample.active = true;
          seekSample.courseId = cid;
        }
      }
      seekSample.seq = Number(params.seq || 0);
      seekSample.timeMs = Number(params.timeMs || 0);
      // 窗口 = 保持时长 + 一次桌面端轮询的余量，确保能拿到两帧确认
      seekSample.armedUntil = Date.now() + seekSample.holdMs + 1200;
      seekSample.settled += 1;
      return makeResponse(msg.id, { ok: true, armedUntil: seekSample.armedUntil });
    }
    case METHODS.SEEK_SKIP: {
      seekSample.skipped += 1;
      log('seek', '跳转未落定，跳过一档', { timeMs: params.timeMs, reason: params.reason });
      return makeResponse(msg.id, { ok: true });
    }
    case METHODS.SEEK_DONE: {
      seekSample.active = false;
      seekSample.armedUntil = 0;
      if (params.reason) seekSample.lastError = String(params.reason);
      log('seek', 'seek 采样结束', { settled: seekSample.settled, skipped: seekSample.skipped, reason: params.reason || null });
      return makeResponse(msg.id, { ok: true, settled: seekSample.settled, skipped: seekSample.skipped });
    }
    case METHODS.CHAT_SEND: {
      if (!p2) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await p2.chatSend(params));
    }
    case METHODS.CHAT_CANCEL:
      return makeResponse(msg.id, p2 ? p2.chatCancel(params.requestId) : { ok: false });
    case METHODS.CHAT_HISTORY: {
      if (!p2 || !params.courseId) return makeResponse(msg.id, { thread: null, messages: [] });
      return makeResponse(msg.id, p2.chatHistory(params));
    }
    case METHODS.CHAT_THREADS:
      return makeResponse(msg.id, p2 ? p2.chatThreads(params) : { ok: false, threads: [] });
    case METHODS.CHAT_THREAD_CREATE:
      return makeResponse(msg.id, p2 ? p2.chatThreadCreate(params) : null);
    case METHODS.CHAT_THREAD_RENAME:
      return makeResponse(msg.id, p2 ? p2.chatThreadRename(params) : null);
    case METHODS.CHAT_THREAD_DELETE:
      return makeResponse(msg.id, p2 ? p2.chatThreadDelete(params) : null);
    case METHODS.CHAT_THREAD_CONTEXT:
      return makeResponse(msg.id, p2 ? p2.chatThreadContext(params) : null);
    case METHODS.CHAT_MESSAGES:
      return makeResponse(msg.id, p2 ? p2.chatMessages(params) : { ok: false, messages: [] });
    case METHODS.CHAT_REGENERATE:
      return makeResponse(msg.id, p2 ? await p2.chatRegenerate(params) : null);
    case METHODS.CHAT_IMAGE_ADD:
      return makeResponse(msg.id, p2 ? p2.chatImageAdd(params) : null);
    case METHODS.RAG_REINDEX:
      return makeResponse(
        msg.id,
        store ? { ok: true, ...ragReindex(store, Number(params.courseId), log) } : { ok: false }
      );
    case METHODS.RAG_STATS:
      return makeResponse(msg.id, store ? ragStats(store) : { ok: false });
    case METHODS.RAG_SEARCH: {
      if (!store) return makeResponse(msg.id, { ok: false, hits: [] });
      const hits = ragSearch(store, Number(params.courseId), String(params.query || ''), {
        anchorMs: params.anchorMs == null ? null : Number(params.anchorMs),
        limit: Number(params.limit) || 8,
        log
      });
      return makeResponse(msg.id, { ok: true, hits });
    }
    case METHODS.USAGE_SUMMARY:
      return makeResponse(msg.id, store ? store.usageSummary(params) : null);
    case METHODS.WEEKLY_REPORT_GET:
      if (!weekly) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, weekly.get(params));
    case METHODS.WEEKLY_REPORT_GENERATE:
      if (!weekly) return makeResponse(msg.id, null, makeError('DB_UNAVAILABLE', '数据库未就绪'));
      return makeResponse(msg.id, await weekly.generate(params));
    case METHODS.DB_HEALTH:
      return makeResponse(msg.id, dbHealth());
    default:
      return makeResponse(msg.id, null, makeError('METHOD_NOT_FOUND', `unknown method: ${method}`));
  }
}

function onConnection(ws, req) {
  ws.ccOrigin = req.headers.origin || '';
  ws.ccRole = null;
  ws.isAlive = true;

  const authTimer = setTimeout(() => {
    if (!ws.ccRole) {
      log('auth', 'timeout', { origin: ws.ccOrigin });
      ws.close(4001, 'auth timeout');
    }
  }, 5000);

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      log('error', 'invalid json');
      return;
    }

    if (!ws.ccRole) {
      if (msg.type !== 'auth') {
        ws.close(4002, 'auth required');
        return;
      }
      const r = authConnection(ws, msg);
      clearTimeout(authTimer);
      if (!r.ok) {
        log('auth', 'rejected', { code: r.code, origin: ws.ccOrigin });
        ws.close(4003, `${r.code}: ${r.message}`);
        return;
      }
      send(ws, {
        type: 'auth.ok',
        v: PROTOCOL_VERSION,
        role: ws.ccRole,
        pairingCode: r.pairingCode || undefined,
        ts: Date.now()
      });
      broadcastConnection();
      if (ws.ccRole === ROLES.DESKTOP && state.latestPage) {
        send(ws, makeEvent(EVENTS.PAGE_STATE, state.latestPage));
      }
      if (ws.ccRole === ROLES.DESKTOP && p2) {
        send(ws, makeEvent(EVENTS.P2_STATE, p2.status()));
      }
      return;
    }

    if (msg.type === 'res') {
      broadcast(state.desktop, makeEvent(EVENTS.COMMAND_ACK, { id: msg.id, result: msg.result, error: msg.error }));
      return;
    }
    if (msg.type !== 'req') return;

    if (!roleAllowed(ws.ccRole, msg.method)) {
      log('auth', '越权调用已拒绝', { role: ws.ccRole, method: msg.method });
      send(ws, makeResponse(msg.id, null, makeError('ROLE_FORBIDDEN', `角色 ${ws.ccRole} 无权调用 ${msg.method}`)));
      return;
    }

    let res;
    try {
      res = await dispatch(ws, msg);
    } catch (err) {
      // 单条 RPC 异常只回结构化错误，绝不让异常冒泡导致整个本地服务退出
      log('error', 'RPC 处理异常', {
        method: msg.method,
        role: ws.ccRole,
        message: String(err?.stack || err).slice(0, 400)
      });
      res = makeResponse(msg.id, null, makeError('INTERNAL', String(err?.message || err).slice(0, 200)));
    }
    if (res) send(ws, res);
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    state.desktop.delete(ws);
    const wasActive = state.extension.delete(ws);
    const wasStandby = state.extensionStandby.delete(ws);
    if (ws.ccRole) log('close', `role=${ws.ccRole}`, { origin: ws.ccOrigin, ...(wasStandby ? { standby: true } : {}) });
    // 活动扩展连接断开时提升仍在线的备用连接，避免桌面端短暂看到 extension=0
    if (wasActive && state.extension.size === 0) {
      for (const s of [...state.extensionStandby]) {
        state.extensionStandby.delete(s);
        if (s.readyState === 1) {
          state.extension.add(s);
          log('auth', 'extension standby promoted', { origin: s.ccOrigin });
          break;
        }
      }
    }
    broadcastConnection();
  });

  ws.on('error', (err) => log('error', 'ws error', { message: err.message }));
}

function buildHttpServer() {
  return http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          status: 'ok',
          version: APP_VERSION,
          protocol: PROTOCOL_VERSION,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          clients: connectionInfo(),
          latestPage: state.latestPage,
          // 不暴露本机绝对路径（日志/数据库位置仅写入本地日志）
          db: dbHealth()
        })
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(
      [
        `${BRAND}本地服务已运行。`,
        `WebSocket: ws://127.0.0.1:${PORT}${WS_PATH}`,
        '健康检查: /health',
        '日志: logs/core.log'
      ].join('\n')
    );
  });
}

function dbHealth() {
  if (!db || !store) return { ok: false, error: 'db-not-ready' };
  try {
    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      userVersion: Number(db.prepare('PRAGMA user_version').get().user_version || 0),
      counts: store.counts()
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function initDatabase() {
  const opened = openDatabase({ file: DB_FILE, log });
  db = opened.db;
  store = createStore({ db, log });
  // 历史课程身份只回填标注，不拆分：canonical_key 为空的行在启动时补齐
  const identityBackfill = backfillIdentity({ db, log });
  llm = makeLlm({ log });
  p2 = createP2({
    store,
    log,
    emit: (method, params) => broadcast(state.desktop, makeEvent(method, params)),
    llm
  });
  deck = createDeck({ store, log });
  pack = createPack({
    store,
    llm,
    log,
    emit: (method, params) => broadcast(state.desktop, makeEvent(method, params))
  });
  exporter = createExport({ store, pack, log });
  weekly = createWeekly({ store, llm, log });
  bubble = createBubble({ store, pack, llm, weekly, log, statePath: path.join(BASE_DIR, 'bubble-state.json') });
  library = createLibrary({ store, deck, pack, log, dataDir: DATA_DIR });
  review = createReview({ store, pack, llm, weekly, log });
  p1 = createP1({
    store,
    dataDir: DATA_DIR,
    log,
    emit: (method, params) => broadcast(state.desktop, makeEvent(method, params)),
    onSubtitles: (payload) => p2.ingestSubtitles(payload),
    requestExtension: (method, params) => {
      const id = `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      broadcast(state.extension, {
        v: PROTOCOL_VERSION,
        id,
        type: 'req',
        method,
        params: params || {},
        ts: Date.now()
      });
      return state.extension.size;
    }
  });
  const recovered = p1.recover();
  log('db', 'ready', {
    file: DB_FILE,
    schema: opened.migration.to,
    durationMs: opened.migration.durationMs,
    counts: store.counts(),
    recovered,
    identityBackfill
  });
}

const AUTO_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

function runAutoCleanup(trigger = 'timer') {
  if (!library) return null;
  try {
    const result = library.autoCleanup();
    const deleted = Number(result?.sweep?.deleted || 0);
    const purged = Number(result?.purge?.purged || 0);
    if (deleted > 0 || purged > 0) {
      log('library', '自动清理空课程', { trigger, deleted, purged, courseIds: (result?.sweep?.courses || []).map((c) => c.id) });
    }
    return result;
  } catch (err) {
    log('library', '自动清理空课程失败', { trigger, message: err?.message || String(err) });
    return null;
  }
}

function main() {
  ensureDirs();
  hardenDataDir();
  log('start', `core ${APP_VERSION}`, { pid: process.pid, log: LOG_FILE });

  try {
    initDatabase();
    runAutoCleanup('startup');
  } catch (err) {
    log('fatal', '数据库初始化失败，P1 能力不可用', { message: err.message });
    log('fatal', '请确认使用 Node >= 22.5 启动本服务（node:sqlite）', { node: process.version });
  }

  const server = buildHttpServer();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log('fatal', `端口 ${PORT} 被占用，请关闭占用进程或等待上一次服务退出`);
      process.exit(2);
    }
    log('fatal', 'http server error', { message: err.message });
    process.exit(1);
  });

  server.listen(PORT, '127.0.0.1', () => {
    writeEndpoint(PORT);
    log('listen', `ws://127.0.0.1:${PORT}${WS_PATH}`, { endpoint: ENDPOINT_FILE });
  });

  wss.on('connection', onConnection);

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        log('heartbeat', 'terminate stale connection');
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        /* 忽略 */
      }
    }
  }, 10000);

  const autoCleanupTimer = setInterval(() => runAutoCleanup('timer'), AUTO_CLEANUP_INTERVAL_MS);
  if (typeof autoCleanupTimer.unref === 'function') autoCleanupTimer.unref();

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    clearInterval(autoCleanupTimer);
    log('stop', `signal=${signal}`);
    removeEndpoint();
    // 主动断开所有连接，避免 server.close 一直等待长连接导致进程残留
    try {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          /* 忽略 */
        }
      }
    } catch {
      /* 忽略 */
    }
    try {
      if (db) db.close();
    } catch {
      /* 忽略 */
    }
    try {
      wss.close();
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 800);
  };

  requestShutdown = shutdown;
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('exit', removeEndpoint);
}

// 进程级兜底：任何未捕获异常/未处理拒绝都只记录，不静默退出，避免一次 RPC 故障带走整个服务
process.on('unhandledRejection', (reason) => {
  if (reason?.code === 'EPIPE') return;
  log('uncaught', 'unhandledRejection', { message: String(reason?.stack || reason).slice(0, 600) });
});
process.on('uncaughtException', (err) => {
  if (err?.code === 'EPIPE') return;
  log('uncaught', 'uncaughtException', { message: String(err?.stack || err).slice(0, 600) });
});

main();
