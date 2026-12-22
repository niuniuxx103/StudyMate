import './migrate-userdata';
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, Notification, powerMonitor, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { BASE_DIR, ENDPOINT_FILE, LOG_DIR, MAIN_LOG, log } from './logger';
import { BRAND, MOMO } from '../shared/brand';
import { METHODS } from '@cc/shared';
import {
  beginPetDrag,
  createOverlay,
  createSplashWindow,
  createWorkbench,
  computeBubblePlacement,
  destroySplashWindow,
  endPetDrag,
  ensureBubbleWindow,
  getBubbleWindow,
  getConsentWindow,
  getOverlay,
  getNoteWindow,
  getAiWindow,
  getSplashWindow,
  flushFloatPositions,
  flushFloatSizes,
  resizeFloatWindow,
  hideAiWindow,
  hideBubbleWindow,
  hideFloatWindow,
  applyContentProtection,
  getPetSide,
  getPetPanelSize,
  getWorkbench,
  getWorkbenchActive,
  hideConsentWindow,
  markQuitting,
  movePetDrag,
  noteBubbleRect,
  onceWorkbenchReady,
  resetBubbleHeightHint,
  revealPetWindow,
  setBubbleHeightHint,
  setOverlayAppearance,
  setOverlayHiddenListener,
  setOverlayHit,
  setPetExpanded,
  setFloatClosedListener,
  setWorkbenchPowerSuspended,
  showFloatWindow,
  showConsentWindow,
  showWorkbench,
  showWorkbenchInactive,
  toggleOverlayVisible
} from './windows';
import { createTray, refreshTrayMenu } from './tray';
import {
  SPEECH_MODES,
  getPetSettings,
  setPetAppearance,
  setPetBubbleTarget,
  setPetImageStyle,
  setPetMolingTheme,
  setPetMolingAvatar,
  setPetMuted,
  setPetSkin,
  setPetSpeechMode,
  type PetAppearance,
  type PetSkin,
  type SpeechMode
} from './pet-store';
import { getBridgeState, getCorePid, injectSmokePage, pushChatMessage, requestCore, setChatMessages, startCore, stopCoreClient, subscribe, unsubscribe } from './core-client';
import { startMemoryProfiler } from './mem-profiler';
import { ocrStats } from './ocr';
import { getProbeStats } from './desktop-client/window-state';
import { captureStream } from './desktop-client/capture-stream';
import { CaptureRunner } from './capture-runner';
import { desktopCapture, type NearEndInfo } from './desktop-client/driver';
import { automationView } from './desktop-client/automation-store';
import { initAutomationControl, setAutomationMode } from './desktop-client/automation-control';
import { asrService } from './desktop-client/asr-service';
import { initAsrControl, toggleAsr } from './desktop-client/asr-control';
import { isSupportedImageName, prepareImage, thumbOf } from './chat-images';
import { getWorkbenchSettings, setWorkbenchSettings } from './workbench-store';

const captureRunner = new CaptureRunner();
/** 退出流程只允许进入一次：先停采集/定时器，再关窗口，最后退出 */
let quitStarted = false;
let shutdownDone = false;

/** 桌宠 IPC 非法参数日志：拖动可达 60Hz，按 1s 聚合，避免刷爆日志 */
let petRejectPending = 0;
let petRejectLoggedAt = 0;
function logPetReject(where: string, res: { code: string; message: string }) {
  petRejectPending += 1;
  const now = Date.now();
  if (now - petRejectLoggedAt < 1000) return;
  petRejectLoggedAt = now;
  log('pet-ipc', `${where} 拒绝非法参数`, { code: res.code, message: res.message, rejected: petRejectPending });
  petRejectPending = 0;
}

interface PetJob {
  kind: 'deck' | 'pack' | 'export' | 'both';
  state: 'running' | 'done' | 'error';
  message: string | null;
  startedAt: number;
  /** 当前步骤文案：切页回来仍能还原进度条下的说明 */
  detail?: string | null;
  courseId?: number | null;
}

const petRuntime: {
  pausedFingerprint: string | null;
  consentShownFor: string;
  job: PetJob | null;
} = {
  pausedFingerprint: null,
  consentShownFor: '',
  job: null
};

let consentHideTimer: NodeJS.Timeout | null = null;

/** 浮窗 AI 会话句柄：只存内存，应用退出即丢弃；下次启动首次发送再新建 */
let floatAiThreadId: number | null = null;

/** 课程库切换当前课程后，对话页顶部提示用的最近一次切换记录 */
let courseSwitch: { id: number; title: string; at: number } | null = null;

/** 自检产物：开发态写仓库 work/verify，安装包写 userData（安装目录可能只读） */
export function verifyDir(sub: string) {
  return app.isPackaged
    ? path.join(app.getPath('userData'), 'verify', sub)
    : path.join(app.getAppPath(), '..', '..', 'work', 'verify', sub);
}

function snapshot() {
  const state = getBridgeState();
  const consentWin = getConsentWindow();
  const workbenchWin = getWorkbench();
  return {
    appVersion: app.getVersion(),
    coreConnected: state.coreConnected,
    page: state.page,
    extension: state.extension,
    clients: state.clients,
    lastAck: state.lastAck,
    p1: state.p1,
    p2: state.p2,
    chat: state.chat,
    courseSwitch,
    capture: {
      ...captureRunner.status(),
      desktop: desktopCapture.status(),
      asr: asrService.status()
    },
    automation: automationView({
      capture: desktopCapture.automationRuntime(),
      asr: desktopCapture.asrAutomationRuntime()
    }),
    automationDecision: desktopCapture.autoDecisionInfo(),
    pet: {
      muted: getPetSettings().muted,
      speechMode: getPetSettings().speechMode,
      speechConsentAt: getPetSettings().speechConsentAt,
      bubbleTarget: getPetSettings().bubbleTarget,
      downgradeReason: getPetSettings().downgradeReason,
      imageStyle: getPetSettings().imageStyle,
      appearance: getPetSettings().appearance,
      molingTheme: getPetSettings().molingTheme,
      molingAvatar: getPetSettings().molingAvatar,
      skin: getPetSettings().skin,
      paused: Boolean(
        petRuntime.pausedFingerprint && petRuntime.pausedFingerprint === state.p1?.scene?.fingerprint
      ),
      consentOpen: Boolean(consentWin && !consentWin.isDestroyed() && consentWin.isVisible()),
      side: getPetSide(),
      panelWidth: getPetPanelSize().width,
      panelHeight: getPetPanelSize().height,
      job: petRuntime.job
    },
    windows: {
      workbenchFocused: Boolean(workbenchWin && !workbenchWin.isDestroyed() && workbenchWin.isFocused()),
      noteVisible: Boolean(getNoteWindow() && !getNoteWindow()?.isDestroyed() && getNoteWindow()?.isVisible()),
      aiVisible: Boolean(getAiWindow() && !getAiWindow()?.isDestroyed() && getAiWindow()?.isVisible()),
      aiThreadId: floatAiThreadId
    },
    ui: {
      backgroundTheme: getWorkbenchSettings().backgroundTheme
    },
    paths: {
      logs: LOG_DIR,
      mainLog: MAIN_LOG,
      coreLog: path.join(LOG_DIR, 'core.log'),
      endpoint: ENDPOINT_FILE
    }
  };
}

function broadcast() {
  if (quitStarted) return;
  const payload = snapshot();
  for (const win of [getWorkbench(), getOverlay(), getConsentWindow(), getNoteWindow(), getAiWindow()]) {
    // 退出时窗口与 webContents 可能已销毁，send 前必须双重判空，否则进程会抛异常并残留
    if (!win || win.isDestroyed()) continue;
    if (!win.webContents || win.webContents.isDestroyed()) continue;
    win.webContents.send('cc:state', payload);
  }
  syncConsentWindow(payload);
}

/** 候选课程【进入时】由 core 发起 ask，主进程只按 ask 展示；会话结束不再补弹 */
function syncConsentWindow(state: ReturnType<typeof snapshot>) {
  // 演示流程自己控制授权窗的出现时机，避免继承日常候选
  if (isPetDemo) return;
  const p1 = state.p1;
  const ask = p1?.ask || null;
  // core 只在"进入新课程"时发 ask；这里不再叠加 paused，
  // 否则用户曾手动结束过的课程再次点进去会被永久静音。
  const hasPendingAsk = Boolean(ask);

  if (!hasPendingAsk || !p1 || p1.consent.state !== 'unknown' || p1.session) {
    if (!consentHideTimer) {
      // 短暂延迟再收起：避免 consent 状态在同一个 tick 内抖动造成闪窗
      consentHideTimer = setTimeout(() => {
        consentHideTimer = null;
        hideConsentWindow();
      }, 400);
    }
    // ask 被撤回（已授权/已拒绝/离开课程/会话结束）后，下次进入课程要能重新弹
    if (!hasPendingAsk) petRuntime.consentShownFor = '';
    return;
  }

  const pending = ask as NonNullable<typeof ask>;
  if (consentHideTimer) {
    clearTimeout(consentHideTimer);
    consentHideTimer = null;
  }
  const key = pending.id || pending.fingerprint;
  if (key && petRuntime.consentShownFor === key) return;
  petRuntime.consentShownFor = key;
  showConsentWindow(false);
  log('consent', '弹出伴学询问窗', {
    askId: key,
    title: pending.title,
    confidence: pending.confidence,
    startedAt: pending.at
  });
}

const PRODUCT_REASONS: Record<string, string> = {
  'no-course': '当前没有课程上下文',
  'no-slides': '还没有课件页，请先播放课程并保持满屏',
  'empty-after-filter': '课件页未通过筛选，请确认是满屏播放',
  'no-knowledge-points': '还没有有效知识点，等字幕生成后再试',
  busy: '上一次生成还没有结束',
  error: '生成过程出错，详见应用日志'
};

function formatBytes(bytes?: number) {
  const n = Number(bytes || 0);
  if (!n) return '0B';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function readableReason(reason?: string, error?: string) {
  return PRODUCT_REASONS[String(reason || '')] || (error ? `生成失败：${error}` : '生成失败');
}

function currentCourseId(): number | null {
  const state = getBridgeState();
  return state.p1?.session?.courseId ?? state.p2?.courseId ?? null;
}

async function startManualSession(from = 'ipc') {
  const res = await requestCore('session.startManual', {});
  const result = res?.result;
  if (result?.ok) {
    petRuntime.pausedFingerprint = null;
    log('pet', '手动开启伴学', {
      from,
      courseId: result.course?.id ?? null,
      sessionId: result.session?.id ?? null,
      source: result.source || 'manual'
    });
  } else {
    log('pet', '手动开启伴学失败', {
      from,
      code: result?.error?.code || res?.error?.code || null,
      message: result?.error?.message || res?.error?.message || null
    });
  }
  broadcast();
  return res;
}

async function stopManualSession(from = 'ipc') {
  const state = getBridgeState();
  petRuntime.pausedFingerprint =
    state.p1?.scene?.fingerprint || state.p1?.course?.fingerprint || 'manual';
  const res = await requestCore('session.end', { reason: 'user_manual', manual: true });
  log('pet', '手动结束伴学', {
    from,
    courseId: state.p1?.course?.id ?? null,
    reason: res?.result?.stopped ? 'user_manual' : 'no-session'
  });
  broadcast();
  return res;
}

async function toggleManualSession(from = 'ipc') {
  const state = getBridgeState();
  if (state.p1?.session) return stopManualSession(from);
  const res = await startManualSession(from);
  if (!res?.result?.ok) {
    const message =
      res?.result?.error?.message || res?.error?.message || '开始伴学失败，请稍后重试';
    await dialog.showMessageBox({
      type: 'warning',
      title: '开始伴学',
      message: '暂时无法开始伴学',
      detail: message,
      buttons: ['知道了']
    });
  }
  return res;
}

async function openProductsFolder(courseIdArg?: number | null) {
  const courseId = Number(courseIdArg) || currentCourseId();
  if (!courseId) return;
  const res = await requestCore('p4.packStatus', { courseId });
  const dir = res?.result?.artifactsDir;
  if (!dir) {
    log('pet', '打开产物目录失败', { courseId, error: res?.error });
    return;
  }
  await shell.openPath(dir);
}

/**
 * 把 core 的资料包进度同步到当前生成任务：
 * 详细版讲解要分批调用模型，界面必须显示「已完成 12/80」，不能只转圈。
 */
function syncJobProgress() {
  const job = petRuntime.job;
  if (!job || job.state !== 'running' || job.kind === 'deck') return;
  const progress = getBridgeState().packProgress;
  if (!progress) return;
  if (progress.courseId != null && job.courseId != null && progress.courseId !== job.courseId) return;
  // 超过 15 秒的旧进度不再复用，避免上一次任务残留的文案
  if (Date.now() - progress.at > 15000) return;
  let detail: string | null = null;
  if (progress.phase === 'notes' && progress.total > 0) {
    detail = `正在生成知识点讲解 ${progress.done}/${progress.total}${
      progress.cached ? `（已复用 ${progress.cached} 个）` : ''
    }`;
  } else if (progress.message) {
    detail = progress.message;
  }
  if (detail && detail !== job.detail) {
    petRuntime.job = { ...job, detail };
  }
}

/**
 * 统一构建任务：任务态只存在主进程，菜单与学习成果页共用。
 * 门面（渲染层）切页/卸载后重新挂载时，从 snapshot 恢复“生成中/已完成”，
 * 避免出现“按钮可点但点了被拒”的矛盾状态。
 */
async function runBuildJob(
  kind: 'deck' | 'pack' | 'export',
  courseId: number,
  options: {
    kinds?: string[];
    force?: boolean;
    formats?: string[];
    template?: string;
    linkMode?: string;
    scope?: 'notes' | 'review';
  } = {}
) {
  if (petRuntime.job?.state === 'running') {
    return { ok: false, reason: 'busy', error: '上一次生成还没有结束' };
  }
  petRuntime.job = {
    kind,
    state: 'running',
    message: null,
    startedAt: Date.now(),
    courseId,
    detail:
      kind === 'deck'
        ? '正在组卷课件 PPT…'
        : kind === 'export'
          ? '正在导出 Anki 卡包 / Markdown 笔记…'
          : '正在生成学习资料包（笔记 / 计划 / 复习）…'
  };
  broadcast();

  let result: Record<string, any> | null = null;
  try {
    if (kind === 'deck') {
      const res = await requestCore('p3.buildSlides', { courseId, force: Boolean(options.force) }, 180000);
      result = (res?.result ?? res?.error ?? null) as Record<string, any> | null;
      if (result?.ok) {
        let bytes = Number(result.bytes || 0);
        if (!bytes && result.path) {
          try {
            bytes = fs.statSync(result.path).size;
          } catch {
            /* 文件被占用时只报页数 */
          }
        }
        petRuntime.job = {
          kind,
          state: 'done',
          courseId,
          message: `${result.reused ? '已是最新' : '已生成'}：${result.pages ?? '—'} 页 · ${formatBytes(bytes)}`,
          startedAt: Date.now()
        };
      } else {
        petRuntime.job = {
          kind,
          state: 'error',
          courseId,
          message: readableReason(result?.reason, result?.error),
          startedAt: Date.now()
        };
      }
    } else if (kind === 'pack') {
      const kinds =
        Array.isArray(options.kinds) && options.kinds.length ? options.kinds : ['notes', 'plan', 'review'];
      const res = await requestCore('p4.packBuild', { courseId, kinds, force: Boolean(options.force) }, 900000);
      result = (res?.result ?? res?.error ?? null) as Record<string, any> | null;
      const count = result?.files
        ? Array.isArray(result.files)
          ? result.files.length
          : Object.keys(result.files).length
        : 0;
      petRuntime.job = result?.ok
        ? {
            kind,
            state: 'done',
            courseId,
            message: result.reused ? '资料包已是最新，可直接打开' : `资料包已生成：${count || 3} 个文件`,
            startedAt: Date.now()
          }
        : {
            kind,
            state: 'error',
            courseId,
            message: readableReason(result?.reason, result?.error),
            startedAt: Date.now()
          };
    } else {
      const res = await requestCore(
        'p4.packExport',
        {
          courseId,
          formats: options.formats,
          template: options.template,
          force: Boolean(options.force),
          linkMode: options.linkMode,
          scope: options.scope === 'review' ? 'review' : 'notes'
        },
        600000
      );
      result = (res?.result ?? res?.error ?? null) as Record<string, any> | null;
      const names = Object.keys(result?.files || {});
      petRuntime.job = result?.ok
        ? {
            kind,
            state: 'done',
            courseId,
            message: result.reused ? '导出产物已是最新' : `导出完成：${names.join(' / ') || '无文件'}`,
            startedAt: Date.now()
          }
        : {
            kind,
            state: 'error',
            courseId,
            message: readableReason(result?.reason, result?.error),
            startedAt: Date.now()
          };
    }
  } catch (err) {
    petRuntime.job = {
      kind,
      state: 'error',
      courseId,
      message: `生成失败：${String(err)}`,
      startedAt: Date.now()
    };
  }

  log('pet', '生成学习产出', { kind, courseId, state: petRuntime.job.state, message: petRuntime.job.message });
  broadcast();
  setTimeout(() => {
    if (petRuntime.job?.state !== 'running') {
      petRuntime.job = null;
      broadcast();
    }
  }, 10000);
  return result;
}

async function runProduct(kind: 'deck' | 'pack') {
  const courseId = currentCourseId();
  if (!courseId) return;
  await runBuildJob(kind, courseId);
}

function shortTitle(title: string | null) {
  return String(title || '')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .trim();
}

/**
 * 一键生成：PPT + 结构化笔记。供结束提醒与「最近视频」补生成共用。
 * 顺序：收 ASR 尾段 → 同步补齐知识点 → 组卷 → 笔记；任一步失败保留已完成产物。
 */
async function runQuickGenerate(courseId: number, origin = 'ipc') {
  if (!courseId) return { ok: false, reason: 'no-course' };
  if (petRuntime.job?.state === 'running') return { ok: false, reason: 'busy' };
  // 生成期间挂起 ASR，避免刚 flush 完又被驱动重新拉起
  asrService.hold('quick-generate');
  petRuntime.job = {
    kind: 'both',
    state: 'running',
    courseId,
    message: null,
    startedAt: Date.now(),
    detail: '正在收尾语音转写…'
  };
  broadcast();

  const step = (detail: string) => {
    if (petRuntime.job?.state !== 'running') return;
    petRuntime.job = { ...petRuntime.job, detail };
    broadcast();
  };

  let deckRes: Record<string, any> | null = null;
  let packRes: Record<string, any> | null = null;
  try {
    const active = desktopCapture.status();
    if (active.sessionId && active.courseId === courseId) {
      await asrService.flushAndDrain({ timeoutMs: 5000 });
    }
    step('正在补齐知识点…');
    await requestCore('kp.rebuild', { courseId, sync: true }, 120000).catch(() => null);

    step('正在组卷课件 PPT…');
    const deck = await requestCore('p3.buildSlides', { courseId }, 180000);
    deckRes = (deck?.result ?? deck?.error ?? null) as Record<string, any> | null;

    step('正在生成结构化笔记…');
    const pack = await requestCore(
      'p4.packBuild',
      { courseId, kinds: ['notes'], force: false },
      900000
    );
    packRes = (pack?.result ?? pack?.error ?? null) as Record<string, any> | null;

    const deckOk = Boolean(deckRes?.ok);
    const packOk = Boolean(packRes?.ok);
    const ok = deckOk && packOk;
    petRuntime.job = {
      kind: 'both',
      state: ok ? 'done' : 'error',
      courseId,
      startedAt: Date.now(),
      message: ok
        ? `课件 PPT 与结构化笔记已生成：${shortTitle(desktopCapture.status().title)}`
        : `部分完成：PPT ${deckOk ? '成功' : '失败'} · 笔记 ${packOk ? '成功' : '失败'}`
    };
    log('pet', '一键生成完成', { courseId, origin, deckOk, packOk, deckReason: deckRes?.reason, packReason: packRes?.reason });
    return { ok, courseId, deck: deckRes, pack: packRes };
  } catch (err) {
    petRuntime.job = {
      kind: 'both',
      state: 'error',
      courseId,
      startedAt: Date.now(),
      message: `生成失败：${String(err).slice(0, 160)}`
    };
    log('pet', '一键生成异常', { courseId, origin, error: String(err) });
    return { ok: false, courseId, reason: 'error', error: String(err) };
  } finally {
    asrService.release();
    broadcast();
    setTimeout(() => {
      if (petRuntime.job?.state !== 'running') {
        petRuntime.job = null;
        broadcast();
      }
    }, 12000);
  }
}

/** 生成完成后的两个入口：打开工作台 / 打开资料文件夹 */
async function showGeneratedActions(courseId: number) {
  try {
    const res = await dialog.showMessageBox({
      type: 'info',
      title: '资料已生成',
      message: '课件 PPT 与结构化笔记已生成',
      detail: '可以打开工作台查看最近视频，或直接打开资料文件夹。',
      buttons: ['打开工作台', '打开资料文件夹', '关闭'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (res.response === 0) showWorkbench();
    else if (res.response === 1) await openProductsFolder(courseId);
  } catch {
    /* 对话框失败不影响生成结果 */
  }
}

function notifyNearEnd(info: NearEndInfo) {
  try {
    const title = shortTitle(info.title) || '当前视频';
    const remain = info.remainingMs > 0 ? `还有约 ${Math.max(1, Math.ceil(info.remainingMs / 1000))} 秒` : '已播完';
    const n = new Notification({
      title: '视频快结束了',
      body: `${title} ${remain}，点击一键生成课件 PPT 与结构化笔记`,
      silent: false
    });
    n.on('click', () => {
      void runQuickGenerate(info.courseId, 'near-end').then((result) => {
        if (result?.ok) void showGeneratedActions(info.courseId);
      });
    });
    n.show();
    log('capture', '已弹出结束提醒', {
      courseId: info.courseId,
      remainingMs: info.remainingMs,
      source: info.source
    });
  } catch (err) {
    log('capture', '结束提醒弹出失败', { error: String(err) });
  }
}

function applyPetStyle(style: 'flat' | 'pseudo3d') {
  setPetImageStyle(style);
  broadcast();
  log('pet', '形象方案切换（菜单）', { imageStyle: style });
}

const PET_SKIN_LABELS: Array<[PetSkin, string]> = [
  ['frog', `${MOMO}（默认）`],
  ['lilac-glasses', '紫框蛙'],
  ['rain-frog', '雨衣蛙'],
  ['orange-hat', '橙帽蛙'],
  ['snow-bunny', '垂耳兔'],
  ['round-glasses', '圆镜兔']
];

function applyPetSkin(skin: PetSkin) {
  setPetSkin(skin);
  broadcast();
  log('pet', '皮肤切换（菜单）', { skin });
}

const PET_APPEARANCE_LABELS: Array<[PetAppearance, string]> = [
  ['moling', '墨墨（3D）'],
  ['frog', '旧版形象']
];

function applyPetAppearance(appearance: PetAppearance) {
  setPetAppearance(appearance);
  setOverlayAppearance(appearance);
  broadcast();
  log('pet', '主形象切换（菜单）', { appearance });
}

/** 首次开启话痨前明确告知会把学习片段发送给模型；取消则保持原模式 */
async function ensureSpeechConsent(): Promise<boolean> {
  if (getPetSettings().speechConsentAt) return true;
  const parent = getWorkbench() || getOverlay();
  const options = {
    type: 'info' as const,
    title: '开启话痨模式',
    message: '话痨模式会把学习内容片段发送给模型',
    detail:
      '开启后，桌宠会基于当前课程的知识点标题、摘要和前后 60 秒字幕片段生成短句，通过 DeepSeek 接口完成。\n\n' +
      '不会上传视频、截图或完整字幕；生成失败会自动回落到本地模板。你可以随时切回文静或静音。',
    buttons: ['继续开启', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return result.response === 0;
}

let bubbleSeq = 0;
let activeBubble:
  | { id: string; text: string; kind: string; branch: string; kpId: number | null; fullscreen: boolean; ttl: number }
  | null = null;
let bubbleHideTimer: ReturnType<typeof setTimeout> | null = null;

/** 关闭当前气泡，并把点击/忽略结果回报给桌宠渲染层 */
function closeBubble(reason: 'ttl' | 'click' | 'replaced' | 'hidden') {
  const cur = activeBubble;
  if (!cur) return;
  activeBubble = null;
  if (bubbleHideTimer) {
    clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
  }
  hideBubbleWindow();
  const overlay = getOverlay();
  if (!overlay || overlay.isDestroyed()) return;
  if (reason === 'click') {
    // 自动采集提示：点气泡=停止（本次记住 24h）/ 开始记录
    if (cur.branch === 'auto-capture-start') {
      desktopCapture.stopAuto('once');
      broadcast();
    } else if (cur.branch === 'auto-capture-prompt') {
      desktopCapture.acceptAutoPrompt();
      broadcast();
    }
    overlay.webContents.send('cc:bubble.clicked', { id: cur.id, branch: cur.branch, kind: cur.kind, kpId: cur.kpId });
  }
  overlay.webContents.send('cc:bubble.closed', {
    id: cur.id,
    reason,
    branch: cur.branch,
    kind: cur.kind,
    kpId: cur.kpId
  });
  log('bubble.close', { id: cur.id, reason, branch: cur.branch, kind: cur.kind });
}

/** 主进程内直接弹桌宠气泡（自动采集提示复用，避免绕 IPC） */
async function showBubbleNow(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; reason?: string; id?: string; placement?: string }> {
  if (getPetSettings().speechMode === 'silent') return { ok: false, reason: 'silent' };
  // 桌宠隐藏时不允许弹气泡（渲染层可能仍在跑定时器，主进程这里再兜底）
  const overlay = getOverlay();
  if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return { ok: false, reason: 'pet-hidden' };
  const text = String(payload?.text || '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  closeBubble('replaced');
  const win = await ensureBubbleWindow();
  const fullscreen = Boolean(payload?.fullscreen);
  const ttl = fullscreen ? 4000 : Math.min(15000, Math.max(1000, Number(payload?.ttl) || 6000));
  const id = `b${Date.now().toString(36)}${(bubbleSeq += 1)}`;
  resetBubbleHeightHint();
  const placement = computeBubblePlacement();
  win.setBounds({ x: placement.x, y: placement.y, width: placement.width, height: placement.height });
  // 记录高度与矩形：拖动桌宠时气泡按同一高度跟随，不会从压线态弹回常规高度
  setBubbleHeightHint(placement.height);
  noteBubbleRect({ x: placement.x, y: placement.y, width: placement.width, height: placement.height });
  activeBubble = {
    id,
    text,
    kind: String(payload?.kind || 'chat'),
    branch: String(payload?.branch || 'unknown'),
    kpId: payload?.kpId == null ? null : Number(payload.kpId),
    fullscreen,
    ttl
  };
  bubbleHideTimer = setTimeout(() => closeBubble('ttl'), ttl + 350);
  win.webContents.send('cc:bubble.data', {
    id,
    text,
    kind: activeBubble.kind,
    ttl,
    fullscreen,
    instant: fullscreen,
    compact: placement.height < 80,
    placement: placement.placement
  });
  win.showInactive();
  log('bubble.place', {
    id,
    placement: placement.placement,
    x: placement.x,
    y: placement.y,
    w: placement.width,
    h: placement.height,
    safeBottom: placement.safeBottom,
    petBottom: placement.petRect.top + placement.petRect.height,
    fullscreen
  });
  return { ok: true, id, placement: placement.placement };
}

/** 桌宠隐藏/不可用时兜底到系统通知，保证自动开始不静默 */
function notifyAutoStart(title: string) {
  const text = `已自动开始记录《${shortTitle(title)}》 · 停止`;
  const overlay = getOverlay();
  const petVisible = Boolean(overlay && !overlay.isDestroyed() && overlay.isVisible());
  void (petVisible
    ? showBubbleNow({ text, kind: 'auto', branch: 'auto-capture-start', ttl: 3000 })
    : Promise.resolve({ ok: false })
  )
    .catch(() => null)
    .then((res) => {
      if (res?.ok) return;
      const n = new Notification({ title: BRAND, body: `已自动开始记录《${shortTitle(title)}》` });
      n.on('click', () => {
        desktopCapture.stopAuto('once');
        broadcast();
      });
      n.show();
      log('capture', '桌宠不可用，自动开始已兜底到系统通知', { title });
    });
}

function notifyAutoPrompt(title: string) {
  const text = `检测到课程《${shortTitle(title)}》，要开始记录吗？`;
  const overlay = getOverlay();
  const petVisible = Boolean(overlay && !overlay.isDestroyed() && overlay.isVisible());
  if (!petVisible) return;
  void showBubbleNow({ text, kind: 'auto', branch: 'auto-capture-prompt', ttl: 6000 }).catch(() => null);
}

function notifyAsrStart(title: string) {
  const text = '这个视频没有字幕，已用语音转写（只在本机处理）';
  const overlay = getOverlay();
  const petVisible = Boolean(overlay && !overlay.isDestroyed() && overlay.isVisible());
  void (petVisible
    ? showBubbleNow({ text, kind: 'auto', branch: 'auto-asr-start', ttl: 3000 })
    : Promise.resolve({ ok: false })
  )
    .catch(() => null)
    .then((res) => {
      if (res?.ok) return;
      new Notification({ title: BRAND, body: `《${shortTitle(title)}》没有字幕，已用语音转写` }).show();
      log('capture', '桌宠不可用，自动转写已兜底到系统通知', { title });
    });
}

async function askAsrModel(title: string) {
  const res = await dialog.showMessageBox({
    type: 'question',
    title: '下载语音模型？',
    message: '这个视频没有字幕，需要约 228 MB 语音模型才能转写',
    detail:
      '模型只在本机运行，用于把电脑播放的声音转成文字。\n' +
      '画面和音频只在本机处理，不上传，随时可以关。\n' +
      '选择「暂不」不会下载，这个视频保持无字幕状态。',
    buttons: ['暂不', '下载并开启'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  const result = desktopCapture.approveAsrModel(res.response === 1);
  if (res.response === 1 && !result.ok) {
    new Notification({ title: BRAND, body: '磁盘可用空间不足 1 GB，暂时无法下载语音模型' }).show();
  }
  refreshTrayMenu(broadcast);
  broadcast();
  log('capture', '语音模型询问结果', { title, download: res.response === 1, ok: result.ok });
}

function notifyModelDisk(title: string) {
  const text = '磁盘可用空间不足 1 GB，无法下载语音模型';
  const overlay = getOverlay();
  const petVisible = Boolean(overlay && !overlay.isDestroyed() && overlay.isVisible());
  void (petVisible
    ? showBubbleNow({ text, kind: 'auto', branch: 'auto-model-disk', ttl: 5000 })
    : Promise.resolve({ ok: false })
  )
    .catch(() => null)
    .then((res) => {
      if (res?.ok) return;
      new Notification({ title: BRAND, body: `${text}（${shortTitle(title)}）` }).show();
    });
}

function notifySimple(text: string) {
  new Notification({ title: BRAND, body: text }).show();
}

/**
 * 内存守卫：全应用 > 1.5GB 连续 3 分钟暂停自动 ASR；> 2GB 连续 3 分钟暂停自动采集。
 * 只作用于自动来源，手动会话只提示不杀。
 */
function startAutoResourceGuard() {
  let highAsr = 0;
  let highCapture = 0;
  let lastNotifyAt = 0;
  const timer = setInterval(() => {
    let bytes = 0;
    try {
      for (const metric of app.getAppMetrics()) {
        bytes += (metric.memory?.workingSetSize || 0) * 1024;
      }
    } catch {
      return;
    }
    const gb = bytes / 1024 ** 3;
    highAsr = gb > 1.5 ? highAsr + 1 : 0;
    highCapture = gb > 2 ? highCapture + 1 : 0;
    const notify = (text: string) => {
      if (Date.now() - lastNotifyAt < 10 * 60_000) return;
      lastNotifyAt = Date.now();
      notifySimple(text);
    };
    if (highCapture >= 3) {
      highCapture = 0;
      highAsr = 0;
      if (desktopCapture.handleMemoryPressure('capture')) {
        log('mem', '内存守卫暂停自动采集', { gb: Number(gb.toFixed(2)) });
        notify('内存占用偏高，已暂停自动记录（手动开启不受影响）');
      }
      return;
    }
    if (highAsr >= 3) {
      highAsr = 0;
      if (desktopCapture.handleMemoryPressure('asr')) {
        log('mem', '内存守卫暂停自动语音转写', { gb: Number(gb.toFixed(2)) });
        notify('内存占用偏高，已暂停自动语音转写（手动开启不受影响）');
      }
    }
  }, 60_000);
  timer.unref?.();
}

async function applySpeechMode(mode: SpeechMode, origin: 'menu' | 'renderer' | 'auto', reason: string | null = null) {
  if (!(SPEECH_MODES as string[]).includes(mode)) return { ok: false as const, code: 'E_BAD_MODE' };
  if (mode === 'talkative' && !(await ensureSpeechConsent())) {
    return { ok: false as const, canceled: true, settings: getPetSettings() };
  }
  const settings = setPetSpeechMode(mode, { reason });
  refreshTrayMenu(broadcast);
  broadcast();
  log('pet', '说话模式切换', { mode, origin, reason: settings.downgradeReason });
  return { ok: true as const, settings };
}

function buildPetMenu() {
  const state = getBridgeState();
  const speechMode = getPetSettings().speechMode;
  const imageStyle = getPetSettings().imageStyle;
  const skin = getPetSettings().skin;
  const courseId = currentCourseId();
  const inSession = Boolean(state.p1?.session);
  const generating = petRuntime.job?.state === 'running';
  const automation = automationView();

  return Menu.buildFromTemplate([
    {
      label: inSession ? '结束伴学' : '开始伴学',
      enabled: !generating,
      click: () => void toggleManualSession('menu')
    },
    {
      label: '打开工作台',
      click: () => showWorkbench()
    },
    {
      // 桌宠右键菜单也放一份，避免用户把桌宠菜单当成托盘菜单而找不到开关
      label: `B 站客户端采集：${automation.capture.label}`,
      type: 'checkbox',
      checked: automation.capture.enabled,
      click: (item) => {
        void setAutomationMode('capture', item.checked ? 'on' : 'off').then(() => {
          refreshTrayMenu(broadcast);
          broadcast();
        });
        log('tray', '桌面客户端采集模式（桌宠菜单）', { mode: item.checked ? 'on' : 'off' });
      }
    },
    {
      label: `无字幕时语音转写（ASR）：${automation.asr.label}`,
      type: 'checkbox',
      checked: automation.asr.enabled,
      click: (item) => {
        void toggleAsr(item.checked).then(() => {
          refreshTrayMenu(broadcast);
          broadcast();
          log('tray', '语音转写模式（桌宠菜单）', { enabled: item.checked });
        });
      }
    },
    {
      label: generating
        ? `生成中：${petRuntime.job?.kind === 'deck' ? '课件 PPT' : '学习资料包'}`
        : courseId
          ? '生成学习产出'
          : '生成学习产出（需先开启伴学）',
      enabled: !generating,
      submenu: [
        { label: '生成课件 PPT', enabled: Boolean(courseId), click: () => void runProduct('deck') },
        { label: '生成学习资料包', enabled: Boolean(courseId), click: () => void runProduct('pack') },
        { label: '打开产物文件夹', enabled: Boolean(courseId), click: () => void openProductsFolder() }
      ]
    },
    {
      label: '隐藏到托盘',
      click: () => {
        hideAiWindow();
        getOverlay()?.hide();
        hideConsentWindow();
      }
    },
    {
      label: '形象',
      submenu: PET_APPEARANCE_LABELS.map(([id, label]) => ({
        label,
        type: 'radio' as const,
        checked: getPetSettings().appearance === id,
        click: () => applyPetAppearance(id)
      }))
    },
    {
      label: '皮肤',
      submenu: PET_SKIN_LABELS.map(([id, label]) => ({
        label,
        type: 'radio' as const,
        checked: skin === id,
        click: () => applyPetSkin(id)
      }))
    },
    {
      label: '形象方案',
      submenu: [
        {
          label: '伪 3D 立体',
          type: 'radio',
          checked: imageStyle === 'pseudo3d',
          click: () => applyPetStyle('pseudo3d')
        },
        {
          label: '扁平贴纸',
          type: 'radio',
          checked: imageStyle === 'flat',
          click: () => applyPetStyle('flat')
        }
      ]
    },
    {
      label: '说话模式',
      submenu: [
        { label: '静音（不弹气泡）', type: 'radio' as const, checked: speechMode === 'silent', click: () => void applySpeechMode('silent', 'menu') },
        { label: '文静（少量）', type: 'radio' as const, checked: speechMode === 'quiet', click: () => void applySpeechMode('quiet', 'menu') },
        { label: '话痨（活跃）', type: 'radio' as const, checked: speechMode === 'talkative', click: () => void applySpeechMode('talkative', 'menu') }
      ]
    },
    { type: 'separator' },
    { label: `退出 ${BRAND}`, click: () => app.quit() }
  ]);
}

function showPetMenu() {
  const win = getOverlay();
  if (!win || win.isDestroyed()) return null;
  const menu = buildPetMenu();
  menu.popup({ window: win });
  return menu;
}

function registerIpc() {
  ipcMain.handle('cc:bootstrap', () => snapshot());
  ipcMain.handle('cc:workbench.active', () => getWorkbenchActive());
  setFloatClosedListener(() => broadcast());
  setOverlayHiddenListener(() => closeBubble('hidden'));

  ipcMain.on('cc:overlay.set-hit', (_event, hit: boolean) => {
    setOverlayHit(Boolean(hit));
  });

  ipcMain.handle('cc:overlay.command', async (_event, payload: { command: string; args?: unknown }) => {
    const res = await requestCore('ui.overlay.command', {
      command: payload.command,
      args: payload.args || {}
    });
    log('ipc', '转发扩展指令', { command: payload.command, result: res?.result ?? res?.error });
    return res;
  });

  ipcMain.on('cc:window.open-workbench', () => showWorkbench());
  ipcMain.on('cc:overlay.toggle-visible', () => toggleOverlayVisible());

  ipcMain.handle('cc:pet.expand', (_event, payload: unknown) => {
    const expanded = (payload as { expanded?: unknown } | undefined)?.expanded;
    if (typeof expanded !== 'boolean') {
      const res = { ok: false as const, code: 'E_BAD_ARGS', side: getPetSide(), message: 'expanded 必须是布尔值' };
      logPetReject('expand', res);
      return res;
    }
    const res = setPetExpanded(expanded);
    if (expanded) {
      hideAiWindow();
      // 笔记窗与重点面板可能重叠：面板展开时置前，笔记窗不关闭
      try {
        getOverlay()?.moveTop();
      } catch {
        /* 置前失败忽略 */
      }
    }
    if (!res.ok) logPetReject('expand', res);
    return res;
  });
  ipcMain.on('cc:pet.reveal', () => {
    revealPetWindow();
  });

  ipcMain.on('cc:pet.drag-start', () => {    const res = beginPetDrag();
    if (!res.ok) logPetReject('drag-start', res);
  });
  ipcMain.on('cc:pet.drag-move', (_event, payload: unknown) => {
    // 只接受 { dx, dy } 数字；高分屏下 dx/dy 天然带小数，由 movePetDrag 四舍五入后
    // 再调 setPosition（Electron 只吃整数），非法值直接回错误码。
    const data = (payload && typeof payload === 'object' ? payload : {}) as { dx?: unknown; dy?: unknown; meta?: unknown };
    const res = movePetDrag(data.dx, data.dy, data.meta);
    if (!res.ok) logPetReject('drag-move', res);
  });
  ipcMain.on('cc:pet.drag-end', () => {
    const res = endPetDrag();
    if (!res.ok) logPetReject('drag-end', res);
  });
  ipcMain.on('cc:pet.menu', () => {
    showPetMenu();
  });
  ipcMain.handle('cc:pet.mute', (_event, payload: { muted: boolean }) => {
    const settings = setPetMuted(Boolean(payload?.muted));
    refreshTrayMenu(broadcast);
    broadcast();
    log('pet', '禁言状态切换（旧 IPC 映射三档）', { muted: settings.muted, speechMode: settings.speechMode });
    return settings;
  });
  ipcMain.handle('cc:pet.speech-mode', async (_event, payload: { mode?: string; reason?: string | null }) => {
    return applySpeechMode(String(payload?.mode || '') as SpeechMode, 'renderer', payload?.reason ?? null);
  });
  ipcMain.handle('cc:pet.bubble-target', (_event, payload: { value?: number }) => {
    const settings = setPetBubbleTarget(Number(payload?.value));
    broadcast();
    log('pet', '气泡目标条数调整', { bubbleTarget: settings.bubbleTarget });
    return { ok: true, settings };
  });
  ipcMain.handle('cc:bubble.generate', async (_event, payload: unknown) => {
    const res = await requestCore('bubble.generate', payload || {}, 15000);
    const result = res?.result ?? res?.error ?? { ok: false, code: 'CORE_OFFLINE' };
    log('bubble', '生成请求', {
      kind: (payload as { kind?: string } | undefined)?.kind || 'content',
      ok: Boolean(result?.ok),
      code: result?.code || null,
      reason: result?.reason || null
    });
    return result;
  });
  ipcMain.handle('cc:bubble.show', (_event, payload: Record<string, unknown>) => showBubbleNow(payload || {}));







  ipcMain.on('cc:bubble.hide', (_event, payload: { reason?: string }) => {
    closeBubble(payload?.reason === 'ttl' ? 'ttl' : 'hidden');
  });
  ipcMain.on('cc:bubble.click', () => closeBubble('click'));
  ipcMain.on('cc:bubble.ready', () => undefined);
  ipcMain.handle('cc:pet.style', (_event, payload: { style: 'flat' | 'pseudo3d' }) => {
    const settings = setPetImageStyle(String(payload?.style || ''));
    broadcast();
    log('pet', '形象方案切换', { imageStyle: settings.imageStyle });
    return settings;
  });
  ipcMain.handle('cc:pet.skin', (_event, payload: { skin: string }) => {
    const settings = setPetSkin(String(payload?.skin || ''));
    broadcast();
    log('pet', '皮肤切换', { skin: settings.skin });
    return settings;
  });
  ipcMain.handle('cc:pet.appearance', (_event, payload: { appearance: string }) => {
    const settings = setPetAppearance(String(payload?.appearance || ''));
    setOverlayAppearance(settings.appearance);
    broadcast();
    // 设置页与托盘菜单共用同一份设置，切换后立即刷新菜单勾选
    refreshTrayMenu(broadcast);
    log('pet', '主形象切换（设置页）', { appearance: settings.appearance });
    return settings;
  });
  ipcMain.handle('cc:pet.theme', (_event, payload: { theme: string }) => {
    const settings = setPetMolingTheme(String(payload?.theme || ''));
    broadcast();
    log('pet', '墨墨主题切换', { molingTheme: settings.molingTheme });
    return settings;
  });
  ipcMain.handle('cc:pet.avatar', (_event, payload: { avatar: string }) => {
    const settings = setPetMolingAvatar(String(payload?.avatar || ''));
    broadcast();
    log('pet', '墨墨形象切换', { molingAvatar: settings.molingAvatar });
    return settings;
  });
  ipcMain.on('cc:pet.hide', () => {
    closeBubble('hidden');
    hideAiWindow();
    getOverlay()?.hide();
    hideConsentWindow();
  });
  ipcMain.on('cc:pet.consent-close', () => hideConsentWindow());

  /** 速记直接作为 manual 知识点入库，资料包与对话检索自然会用到 */
  ipcMain.handle('cc:pet.note-add', async (_event, payload: { courseId: number; text: string; atMs?: number }) => {
    const courseId = Number(payload?.courseId);
    const text = String(payload?.text || '').trim();
    if (!courseId || !text) return { ok: false, message: '缺少课程或内容' };
    const atMs =
      payload?.atMs != null
        ? Math.max(0, Math.round(Number(payload.atMs)))
        : Math.max(0, Math.round(Number(getBridgeState().page?.currentTime || 0) * 1000));
    const res = await requestCore('kp.addManual', { courseId, text, atMs }, 10000);
    const result = res?.result ?? res?.error ?? null;
    log('pet', '速记入库', { courseId, atMs, ok: Boolean(result?.ok ?? result?.id), error: result?.error });
    broadcast();
    return result?.id ? { ok: true, kp: result } : { ok: false, message: result?.message || result?.error || '写入失败' };
  });

  /* ---------------- 独立笔记窗 / AI 浮窗 ---------------- */

  ipcMain.handle('cc:float.note.open', async () => {
    await showFloatWindow('note');
    broadcast();
    return { ok: true };
  });
  ipcMain.handle('cc:float.resize', (_event, payload: { key?: string; width?: unknown; height?: unknown }) =>
    resizeFloatWindow(String(payload?.key || ''), payload?.width, payload?.height)
  );
  ipcMain.handle('cc:float.note.close', () => {
    hideFloatWindow('note');
    broadcast();
    return { ok: true };
  });
  ipcMain.handle('cc:float.ai.open', async () => {
    // AI 与重点面板互斥：打开 AI 先收起面板
    setPetExpanded(false);
    await showFloatWindow('ai');
    broadcast();
    return { ok: true, threadId: floatAiThreadId };
  });
  ipcMain.handle('cc:float.ai.close', () => {
    hideFloatWindow('ai');
    broadcast();
    return { ok: true };
  });
  ipcMain.handle('cc:float.ai.back', () => {
    // 与「面板 → AI」对称：先把重点面板垫在下面，AI 碎散结束后再由渲染层隐藏
    setPetExpanded(true);
    const overlayWin = getOverlay();
    if (overlayWin && !overlayWin.isDestroyed() && overlayWin.webContents && !overlayWin.webContents.isDestroyed()) {
      overlayWin.webContents.send('cc:panel.open', { from: 'ai' });
    }
    // 面板展开后保持 AI 在最上层，让碎片缝里露出面板
    setTimeout(() => {
      const ai = getAiWindow();
      if (ai && !ai.isDestroyed() && ai.isVisible()) {
        try {
          ai.moveTop();
        } catch {
          /* 置前失败忽略 */
        }
      }
    }, 90);
    broadcast();
    return { ok: true };
  });

  ipcMain.handle('cc:float.capture', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || !win.isVisible()) return { ok: false };
    if (win !== getNoteWindow() && win !== getAiWindow()) return { ok: false };
    try {
      const image = await win.webContents.capturePage();
      if (!image || image.isEmpty()) return { ok: false };
      return { ok: true, dataUrl: image.toDataURL() };
    } catch {
      return { ok: false };
    }
  });

  const noteProxy = (method: string) => async (_event: unknown, payload: Record<string, unknown> = {}) => {
    const res = await requestCore(method, payload, 15000);
    return res?.result ?? res?.error ?? null;
  };
  ipcMain.handle('cc:note.list', noteProxy('note.list'));
  ipcMain.handle('cc:note.add', noteProxy('note.add'));
  ipcMain.handle('cc:note.update', noteProxy('note.update'));
  ipcMain.handle('cc:note.delete', noteProxy('note.delete'));
  ipcMain.handle('cc:note.restore', noteProxy('note.restore'));
  ipcMain.handle('cc:note.clear', noteProxy('note.clear'));

  ipcMain.on('cc:renderer.log', (_event, message: string) => log('renderer', String(message)));

  ipcMain.handle('cc:p1.status', async () => {
    const res = await requestCore('p1.status');
    return res?.result ?? null;
  });

  ipcMain.handle('cc:desktop.status', () => desktopCapture.status());
  ipcMain.handle('cc:desktop.set', async (_event, payload: { enabled?: boolean }) => {
    await setAutomationMode('capture', payload?.enabled ? 'on' : 'off');
    refreshTrayMenu(broadcast);
    broadcast();
    return desktopCapture.status();
  });
  ipcMain.handle('cc:desktop.selfTest', () => desktopCapture.selfTest());

  ipcMain.handle('cc:automation.status', () => automationView());
  ipcMain.handle('cc:automation.set', async (_event, payload: { target?: string; mode?: string }) => {
    const target = payload?.target === 'asr' ? 'asr' : 'capture';
    const mode: 'auto' | 'on' | 'off' =
      payload?.mode === 'auto' ? 'auto' : payload?.mode === 'on' ? 'on' : 'off';
    const res = await setAutomationMode(target, mode);
    refreshTrayMenu(broadcast);
    broadcast();
    return res;
  });

  ipcMain.handle('cc:asr.status', () => asrService.status());
  ipcMain.handle('cc:asr.set', (_event, payload: { enabled?: boolean }) => toggleAsr(Boolean(payload?.enabled)));
  ipcMain.on('cc:asr.ready', (_event, payload: { ok?: boolean; message?: string }) => asrService.handleReady(payload));
  ipcMain.on('cc:asr.stopped', () => asrService.handleStopped());
  ipcMain.on('cc:asr.pcm', (_event, payload: { pcm?: ArrayBuffer | Uint8Array; frames?: number }) =>
    asrService.handlePcm(payload)
  );

  // ---- 模型密钥：设置页可写，落 userData/llm.json，不进安装包 ----
  const llmConfigFile = () => path.join(app.getPath('userData'), 'llm.json');
  const readLlmConfig = (): { apiKey: string; updatedAt: number | null } => {
    try {
      const data = JSON.parse(fs.readFileSync(llmConfigFile(), 'utf8'));
      return { apiKey: String(data?.apiKey || '').trim(), updatedAt: Number(data?.updatedAt) || null };
    } catch {
      return { apiKey: '', updatedAt: null };
    }
  };
  const maskKey = (key: string) => (key ? `${key.slice(0, 3)}****${key.slice(-4)}` : '');
  const envApiKey = () => String(process.env.DEEPSEEK_API_KEY || '').trim();
  const llmState = () => {
    const { apiKey, updatedAt } = readLlmConfig();
    return {
      saved: Boolean(apiKey),
      masked: maskKey(apiKey),
      updatedAt,
      file: llmConfigFile(),
      envOverride: Boolean(envApiKey()),
      model: String(process.env.CC_LLM_MODEL || 'deepseek-chat')
    };
  };
  const writeLlmConfig = (apiKey: string) => {
    const file = llmConfigFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ apiKey, updatedAt: Date.now() }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  };

  ipcMain.handle('cc:llm.state', () => llmState());
  ipcMain.handle('cc:llm.set-key', (_event, payload: { apiKey?: string }) => {
    const key = String(payload?.apiKey || '').trim();
    if (key.length < 16 || /\s/.test(key)) {
      return { ok: false, error: '密钥格式不对：应为一串不含空格的字符（一般 30 位以上）' };
    }
    if (!/^sk-/i.test(key)) return { ok: false, error: '密钥通常以 sk- 开头，请确认复制完整' };
    writeLlmConfig(key);
    log('llm', '设置页更新密钥', { masked: maskKey(key) });
    broadcast();
    return { ok: true, state: llmState() };
  });
  ipcMain.handle('cc:llm.clear-key', () => {
    try {
      fs.rmSync(llmConfigFile(), { force: true });
    } catch {
      /* 文件本就不存在 */
    }
    log('llm', '设置页清除密钥', {});
    broadcast();
    return { ok: true, state: llmState() };
  });
  ipcMain.handle('cc:llm.test', async (_event, payload?: { apiKey?: string }) => {
    const draft = String(payload?.apiKey || '').trim();
    const saved = readLlmConfig().apiKey;
    const env = envApiKey();
    const key = draft || saved || env;
    const origin = draft ? 'draft' : saved ? 'settings' : env ? 'env' : null;
    if (!key) return { ok: false, message: '还没有可用密钥' };
    log('llm', '测试密钥连接', { masked: maskKey(key), origin });
    const base = String(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${base}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: controller.signal
      });
      if (res.ok) return { ok: true, status: res.status, message: '密钥有效，模型服务可访问' };
      const text = await res.text().catch(() => '');
      const hint =
        res.status === 401
          ? '密钥无效或已失效'
          : res.status === 402
            ? '账户余额不足，请先充值'
            : `模型服务返回 ${res.status}`;
      return { ok: false, status: res.status, message: hint, detail: text.slice(0, 300) };
    } catch (err) {
      return { ok: false, status: 0, message: `无法连接模型服务：${(err as Error).message}` };
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle('cc:p1.consent', async (_event, action: string) => {
    const res = await requestCore('scene.consent', { action });
    // 用户重新选择"开启伴学"：解除上一次手动结束留下的静默
    if (action === 'allow' && res?.result?.ok) petRuntime.pausedFingerprint = null;
    log('ipc', '授权动作', { action, result: res?.result, error: res?.error });
    broadcast();
    return res;
  });

  ipcMain.handle('cc:p1.start-manual', async () => startManualSession('renderer'));

  ipcMain.handle('cc:p1.end-session', async (_event, payload?: { manual?: boolean }) => {
    const manual = payload?.manual !== false;
    const res = await requestCore('session.end', {
      reason: manual ? 'user_manual' : 'user',
      manual
    });
    if (manual) {
      const state = getBridgeState();
      petRuntime.pausedFingerprint =
        state.p1?.scene?.fingerprint || state.p1?.course?.fingerprint || 'manual';
    }
    broadcast();
    return res;
  });

  ipcMain.handle('cc:p1.capture-test', async () => {
    const result = await captureRunner.selfTest();
    broadcast();
    return result;
  });

  ipcMain.handle('cc:p2.status', async () => {
    const res = await requestCore('p2.status');
    return res?.result ?? null;
  });

  ipcMain.handle('cc:p2.rebuild', async (_event, courseId?: number) => {
    const res = await requestCore('kp.rebuild', { courseId });
    broadcast();
    return res?.result ?? res?.error ?? null;
  });

  ipcMain.handle('cc:kp.list', async (_event, courseId: number) => {
    const res = await requestCore('kp.list', { courseId });
    return res?.result ?? [];
  });

  ipcMain.handle('cc:transcript.query', async (_event, params: Record<string, unknown>) => {
    const res = await requestCore('transcript.query', params);
    return res?.result ?? [];
  });

  ipcMain.handle('cc:usage.summary', async (_event, params: { fromMs?: number; toMs?: number; courseId?: number }) => {
    const res = await requestCore('usage.summary', params || {});
    return res?.result ?? null;
  });

  /** 学习周报：只读聚合 + 可选润色；渲染层不碰 SQLite */
  ipcMain.handle('cc:report.weekly.get', async (_event, params: { weekStart?: string } = {}) => {
    const res = await requestCore(METHODS.WEEKLY_REPORT_GET, params || {}, 15000);
    return res?.result ?? null;
  });
  ipcMain.handle(
    'cc:report.weekly.generate',
    async (_event, params: { weekStart?: string; useLlm?: boolean } = {}) => {
      const res = await requestCore(METHODS.WEEKLY_REPORT_GENERATE, params || {}, 60000);
      return res?.result ?? null;
    }
  );

  /** ---------- 独立聊天客户端：会话 / 消息 / 图片 ---------- */

  function enrichMessages(messages: unknown) {
    return (Array.isArray(messages) ? messages : []).map((m) => {
      const row = m as Record<string, any>;
      return {
        ...row,
        images: (Array.isArray(row.images) ? row.images : []).map((img: Record<string, any>) => ({
          ...img,
          thumb: thumbOf(String(img?.path || ''))
        }))
      };
    });
  }

  async function registerImage(buffer: Buffer, name: string, mime?: string) {
    const prep = await prepareImage(buffer, name, mime);
    if (!prep.ok) return { ok: false as const, message: prep.message };
    const reg = await requestCore('chat.image.add', {
      path: prep.file.path,
      name: prep.file.name,
      mime: prep.file.mime,
      bytes: prep.file.bytes,
      ocrText: prep.ocrText
    });
    const image = reg?.result?.image;
    if (!image?.id) return { ok: false as const, message: reg?.error?.message || '图片登记失败' };
    log('chat', '图片已入库', { id: image.id, chars: prep.ocrChars, reason: prep.ocrReason || null });
    return {
      ok: true as const,
      image,
      thumb: prep.thumb,
      ocrChars: prep.ocrChars,
      ocrReason: prep.ocrReason
    };
  }

  ipcMain.handle('cc:chat.threads', async (_event, payload: { search?: string; source?: string } = {}) => {
    const res = await requestCore('chat.threads', {
      search: String(payload?.search || ''),
      source: String(payload?.source || '')
    });
    return res?.result ?? { ok: false, threads: [] };
  });

  ipcMain.handle(
    'cc:chat.thread.create',
    async (_event, payload: { courseId?: number | null; title?: string; source?: string } = {}) => {
      const res = await requestCore('chat.thread.create', {
        courseId: payload?.courseId ?? null,
        title: payload?.title || null,
        source: payload?.source === 'float' ? 'float' : 'workbench'
      });
      return res?.result ?? null;
    }
  );

  ipcMain.handle('cc:chat.thread.rename', async (_event, payload: { threadId: number; title: string }) => {
    const res = await requestCore('chat.thread.rename', {
      threadId: Number(payload?.threadId),
      title: String(payload?.title || '')
    });
    return res?.result ?? null;
  });

  ipcMain.handle('cc:chat.thread.delete', async (_event, payload: { threadId: number }) => {
    const res = await requestCore('chat.thread.delete', { threadId: Number(payload?.threadId) });
    return res?.result ?? null;
  });

  ipcMain.handle('cc:chat.thread.context', async (_event, payload: { threadId: number; off: boolean }) => {
    const res = await requestCore('chat.thread.context', {
      threadId: Number(payload?.threadId),
      off: Boolean(payload?.off)
    });
    return res?.result ?? null;
  });

  ipcMain.handle('cc:chat.messages', async (_event, payload: { threadId: number; limit?: number }) => {
    const res = await requestCore('chat.messages', {
      threadId: Number(payload?.threadId),
      limit: Number(payload?.limit || 200)
    });
    const result = res?.result ?? null;
    if (!result?.ok) return result;
    return { ...result, messages: enrichMessages(result.messages) };
  });

  ipcMain.handle(
    'cc:chat.send',
    async (
      _event,
      payload: {
        courseId?: number | null;
        message: string;
        anchorMs?: number;
        threadId?: number | null;
        useCourseContext?: boolean;
        freshThread?: boolean;
        threadSource?: 'workbench' | 'float';
        images?: number[];
      }
    ) => {
      const res = await requestCore(
        'chat.send',
        {
          courseId: payload?.courseId ?? null,
          message: String(payload?.message || ''),
          anchorMs: payload?.anchorMs ?? null,
          threadId: payload?.threadId ?? null,
          useCourseContext: payload?.useCourseContext !== false,
          freshThread: Boolean(payload?.freshThread),
          threadSource: payload?.threadSource === 'float' ? 'float' : 'workbench',
          images: Array.isArray(payload?.images) ? payload.images.map(Number).filter(Boolean) : []
        },
        20000
      );
      const result = res?.result ?? res?.error ?? null;
      if (result?.ok) {
        if (result.thread?.source === 'float') {
          floatAiThreadId = Number(result.thread.id) || floatAiThreadId;
          broadcast();
        }
        if (result.userMessage) pushChatMessage(result.userMessage);
      }
      log('ipc', 'AI 对话', {
        ok: result?.ok,
        threadId: result?.thread?.id ?? payload?.threadId ?? null,
        contextUsed: result?.contextUsed,
        images: result?.images,
        code: result?.error?.code
      });
      return result;
    }
  );

  ipcMain.handle('cc:chat.regenerate', async (_event, payload: { threadId: number; courseId?: number | null; useCourseContext?: boolean }) => {
    const res = await requestCore(
      'chat.regenerate',
      {
        threadId: Number(payload?.threadId),
        courseId: payload?.courseId ?? null,
        useCourseContext: payload?.useCourseContext !== false
      },
      20000
    );
    return res?.result ?? res?.error ?? null;
  });

  ipcMain.handle('cc:chat.image.pick', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }]
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: true, images: [] };
    const images = [];
    for (const file of picked.filePaths.slice(0, 4)) {
      if (!isSupportedImageName(file)) continue;
      try {
        const buffer = await fs.promises.readFile(file);
        const result = await registerImage(buffer, path.basename(file));
        images.push(result);
      } catch (err) {
        images.push({ ok: false, message: `读取图片失败：${String(err).slice(0, 120)}` });
      }
    }
    return { ok: true, images };
  });

  ipcMain.handle(
    'cc:chat.image.save',
    async (_event, payload: { name?: string; mime?: string; dataBase64?: string }) => {
      const raw = String(payload?.dataBase64 || '');
      if (!raw) return { ok: false, message: '图片内容为空' };
      try {
        const buffer = Buffer.from(raw, 'base64');
        return await registerImage(buffer, String(payload?.name || '粘贴的图片.png'), payload?.mime);
      } catch (err) {
        return { ok: false, message: `保存图片失败：${String(err).slice(0, 120)}` };
      }
    }
  );

  ipcMain.handle('cc:ui.settings', async () => getWorkbenchSettings());

  ipcMain.handle('cc:ui.settings.set', async (_event, patch: Record<string, unknown>) => {
    const before = getWorkbenchSettings().allowScreenCapture;
    const beforeTheme = getWorkbenchSettings().backgroundTheme;
    const next = setWorkbenchSettings(patch || {});
    // 「允许录屏与截图」切换后立即生效，不用重启
    if (next.allowScreenCapture !== before) applyContentProtection();
    // 工作台背景主题变化同步给三个悬浮窗，浅色/深色绑定实时生效
    if (next.backgroundTheme !== beforeTheme) broadcast();
    return next;
  });

  ipcMain.handle('cc:open-external', async (_event, target: string) => {
    const url = String(target || '');
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: '只允许打开 http/https 链接' };
    await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('cc:chat.cancel', async (_event, requestId: string) => {
    const res = await requestCore('chat.cancel', { requestId });
    return res?.result ?? null;
  });

  ipcMain.handle('cc:chat.history', async (_event, params: { courseId: number; limit?: number }) => {
    const res = await requestCore('chat.history', params || {});
    const result = res?.result ?? { thread: null, messages: [] };
    if (result?.thread) setChatMessages(result.thread.id, result.messages || []);
    return result;
  });

  ipcMain.handle('cc:open-path', async (_event, target: string) => {
    const raw = String(target || '');
    const roots = [
      BASE_DIR,
      process.env.CC_DATA_DIR || path.join(BASE_DIR, 'data'),
      process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion'),
      app.getPath('userData')
    ].filter(Boolean);
    let resolved = '';
    try {
      resolved = path.resolve(raw);
    } catch {
      resolved = '';
    }
    const inside = Boolean(resolved) && !raw.includes('\0') && roots.some((root) => {
      const r = path.resolve(root);
      return resolved === r || resolved.startsWith(`${r}${path.sep}`);
    });
    if (!inside) {
      log('security', '拒绝打开受控目录外的路径', { target: raw.slice(0, 200) });
      return { ok: false, message: '路径不在允许目录内' };
    }
    const result = await shell.openPath(resolved);
    return { ok: result === '', message: result };
  });

  async function productsStatus(courseId: number) {
    const [deckRes, packRes] = await Promise.all([
      requestCore('p3.deckStatus', { courseId }),
      requestCore('p4.packStatus', { courseId })
    ]);
    return { deck: deckRes?.result ?? null, pack: packRes?.result ?? null };
  }

  ipcMain.handle('cc:products.status', async (_event, payload: { courseId: number }) =>
    productsStatus(Number(payload?.courseId))
  );

  ipcMain.handle('cc:products.deck', async (_event, payload: { courseId: number; force?: boolean }) => {
    const courseId = Number(payload?.courseId);
    const result = await runBuildJob('deck', courseId, { force: Boolean(payload?.force) });
    if (result?.ok && result.path) {
      try {
        result.bytes = fs.statSync(String(result.path)).size;
      } catch {
        /* 文件被占用时仍返回路径，由打开动作报错 */
      }
    }
    log('ipc', '生成课件 PPT', {
      courseId,
      ok: Boolean(result?.ok),
      reused: Boolean(result?.reused),
      pages: result?.pages,
      reason: result?.reason
    });
    return result;
  });

  ipcMain.handle(
    'cc:products.pack',
    async (_event, payload: { courseId: number; kinds?: string[]; force?: boolean }) => {
      const courseId = Number(payload?.courseId);
      const kinds = Array.isArray(payload?.kinds) ? payload.kinds : ['notes', 'plan', 'review'];
      const result = await runBuildJob('pack', courseId, { kinds, force: Boolean(payload?.force) });
      log('ipc', '生成学习资料', {
        courseId,
        kinds,
        ok: Boolean(result?.ok),
        reused: Boolean(result?.reused),
        reason: result?.reason
      });
      return result;
    }
  );

  /** 导出前预估：知识点数、配图数、是否需要重新调用模型；只读，不落盘 */
  ipcMain.handle(
    'cc:products.preview',
    async (
      _event,
      payload: { courseId: number; formats?: string[]; template?: string; linkMode?: string }
    ) => {
      const courseId = Number(payload?.courseId);
      if (!courseId) return { ok: false, reason: 'no-course' };
      const res = await requestCore(
        'p4.packPreview',
        {
          courseId,
          formats: payload?.formats,
          template: payload?.template,
          linkMode: payload?.linkMode
        },
        8000
      );
      return res?.result ?? res?.error ?? null;
    }
  );

  /** 导出 Word / Anki 卡包 / Markdown 双链；不传 formats 时等价旧的资料包生成 */
  ipcMain.handle(
    'cc:products.export',
    async (
      _event,
      payload: {
        courseId: number;
        formats?: string[];
        template?: string;
        linkMode?: string;
        force?: boolean;
        scope?: 'notes' | 'review';
      }
    ) => {
      const courseId = Number(payload?.courseId);
      if (!courseId) return { ok: false, reason: 'no-course' };
      const formats = Array.isArray(payload?.formats) && payload.formats.length ? payload.formats : undefined;
      const result = await runBuildJob('export', courseId, {
        formats,
        template: payload?.template,
        linkMode: payload?.linkMode,
        force: Boolean(payload?.force),
        scope: payload?.scope === 'review' ? 'review' : 'notes'
      });
      log('ipc', '导出学习资料', {
        courseId,
        formats: formats || ['word'],
        ok: Boolean(result?.ok),
        reused: Boolean(result?.reused),
        reason: result?.reason
      });
      return result;
    }
  );

  /** 一键生成：PPT + 结构化笔记；结束提醒与最近视频补生成共用 */
  ipcMain.handle('cc:products.quick', async (_event, payload: { courseId: number }) => {
    const courseId = Number(payload?.courseId) || currentCourseId();
    if (!courseId) return { ok: false, reason: 'no-course' };
    return runQuickGenerate(courseId, 'ipc');
  });

  /** 最近 5 个桌面视频：core 提供课程与统计，主进程补齐产物状态；5s 缓存防抖 */
  let recentCache: { at: number; data: unknown } | null = null;
  async function desktopRecent(limit = 5) {
    if (recentCache && Date.now() - recentCache.at < 5000) return recentCache.data;
    const res = await requestCore('desktop.recent', { limit }, 6000);
    const courses = Array.isArray(res?.result?.courses) ? res.result.courses : [];
    const enriched = await Promise.all(
      courses.map(async (course: Record<string, any>) => ({
        ...course,
        products: await productsStatus(Number(course.id))
      }))
    );
    const data = {
      ok: Boolean(res?.result?.ok),
      courses: enriched,
      total: Number(res?.result?.total || enriched.length)
    };
    recentCache = { at: Date.now(), data };
    return data;
  }
  ipcMain.handle('cc:desktop.recent', () => desktopRecent());

  /** 产物路径只从 core 取，不接受渲染进程传入任意路径 */
  async function artifactPathOf(courseId: number, kind: string): Promise<string | null> {
    if (kind === 'deck') {
      const res = await requestCore('p3.deckStatus', { courseId });
      return res?.result?.path ?? null;
    }
    if (kind === 'notes' || kind === 'plan' || kind === 'review' || kind === 'apkg' || kind === 'markdown') {
      const res = await requestCore('p4.packStatus', { courseId });
      return res?.result?.items?.[kind]?.path ?? null;
    }
    return null;
  }

  function insideLibrary(file: string) {
    // 与 core 保持同一根目录：core 用 os.homedir()/Documents，Electron 的
    // app.getPath('documents') 会被 OneDrive 重定向，不能用它做白名单
    const root = path.resolve(
      process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion'),
      'courses'
    );
    const target = path.resolve(file);
    return target === root || target.startsWith(`${root}${path.sep}`);
  }

  ipcMain.handle('cc:products.open', async (_event, payload: { courseId: number; kind: string }) => {
    const file = await artifactPathOf(Number(payload?.courseId), String(payload?.kind));
    if (!file) return { ok: false, message: '尚未生成，请先生成后再打开' };
    if (!insideLibrary(file) || !fs.existsSync(file)) return { ok: false, message: '产物不存在或路径不在课程库内' };
    const message = await shell.openPath(file);
    log('ipc', '打开产物', { kind: payload?.kind, ok: message === '', message });
    return { ok: message === '', message };
  });

  ipcMain.handle('cc:products.reveal', async (_event, payload: { courseId: number }) => {
    const courseId = Number(payload?.courseId);
    const packRes = await requestCore('p4.packStatus', { courseId });
    const pack = packRes?.result ?? null;
    const dir = pack?.artifactsDir || null;
    if (!dir) return { ok: false, message: '尚未生成产物' };
    if (!insideLibrary(dir) || !fs.existsSync(dir)) return { ok: false, message: '产物目录不存在' };
    const first =
      pack?.items?.notes?.path ||
      pack?.items?.plan?.path ||
      pack?.items?.review?.path ||
      (await artifactPathOf(courseId, 'deck'));
    if (first && fs.existsSync(first) && insideLibrary(first)) shell.showItemInFolder(first);
    else await shell.openPath(dir);
    log('ipc', '打开产物目录', { courseId, ok: true });
    return { ok: true, path: dir };
  });

  /** ---------- 复习：计划 / 轮次 / 题目 / 打卡 ---------- */

  async function reviewCall(method: string, payload: Record<string, unknown> = {}, timeout = 30000) {
    const res = await requestCore(method, payload, timeout);
    if (res?.error) return { ok: false, message: res.error.message || '复习操作失败' };
    return res?.result ?? { ok: false, message: '复习操作失败' };
  }

  ipcMain.handle('cc:review.bootstrap', () => reviewCall('review.bootstrap', {}, 30000));
  ipcMain.handle(
    'cc:review.codeLang.generate',
    (_event, payload: { questionId: number; lang?: 'python' | 'c' | 'java' } = { questionId: 0 }) =>
      reviewCall('review.codeLang.generate', payload, 60000)
  );
  ipcMain.handle('cc:review.startRound', (_event, payload: { courseId?: number; roundId?: number } = {}) =>
    reviewCall('review.startRound', {
      courseId: payload?.courseId == null ? null : Number(payload.courseId),
      roundId: payload?.roundId == null ? null : Number(payload.roundId)
    })
  );
  ipcMain.handle('cc:review.task.get', (_event, payload: { taskId: number }) =>
    reviewCall('review.task.get', { taskId: Number(payload?.taskId) }, 120000)
  );
  ipcMain.handle(
    'cc:review.answer.submit',
    (_event, payload: { questionId: number; answer: unknown; durationMs?: number | null; pasted?: boolean }) =>
      reviewCall('review.answer.submit', {
        questionId: Number(payload?.questionId),
        answer: payload?.answer,
        durationMs: payload?.durationMs == null ? null : Number(payload.durationMs),
        pasted: Boolean(payload?.pasted)
      })
  );
  ipcMain.handle('cc:review.clue.submit', (_event, payload: { clueId: number }) =>
    reviewCall('review.clue.submit', { clueId: Number(payload?.clueId) })
  );
  // 线索推理合成（M1）：台面读取、合成判定、提示、回看原文与模式开关
  ipcMain.handle('cc:review.infer.get', (_event, payload: { taskId: number }) =>
    reviewCall('review.infer.get', { taskId: Number(payload?.taskId) }, 120000)
  );
  ipcMain.handle('cc:review.infer.combine', (_event, payload: { taskId: number; a: string; b: string }) =>
    reviewCall('review.infer.combine', {
      taskId: Number(payload?.taskId),
      a: String(payload?.a || ''),
      b: String(payload?.b || '')
    })
  );
  ipcMain.handle('cc:review.infer.discard', (_event, payload: { taskId: number; key: string }) =>
    reviewCall('review.infer.discard', { taskId: Number(payload?.taskId), key: String(payload?.key || '') })
  );
  ipcMain.handle('cc:review.infer.restart', (_event, payload: { taskId: number }) =>
    reviewCall('review.infer.restart', { taskId: Number(payload?.taskId) }, 120000)
  );
  ipcMain.handle('cc:review.infer.hint', (_event, payload: { taskId: number; level?: number }) =>
    reviewCall('review.infer.hint', { taskId: Number(payload?.taskId), level: Number(payload?.level) || 1 })
  );
  ipcMain.handle('cc:review.infer.source', (_event, payload: { taskId: number }) =>
    reviewCall('review.infer.source', { taskId: Number(payload?.taskId) })
  );
  ipcMain.handle('cc:review.pause', (_event, payload: { taskId: number }) =>
    reviewCall('review.pause', { taskId: Number(payload?.taskId) })
  );
  ipcMain.handle('cc:review.task.complete', (_event, payload: { taskId: number }) =>
    reviewCall('review.task.complete', { taskId: Number(payload?.taskId) })
  );
  ipcMain.handle('cc:review.mindmap.get', (_event, payload: { taskId: number }) =>
    reviewCall('review.mindmap.get', { taskId: Number(payload?.taskId) }, 60000)
  );
  ipcMain.handle(
    'cc:review.mindmap.export',
    async (
      _event,
      payload: { courseId: number; roundNo: number; svg: string; json?: string; mindmapPath?: string }
    ) => {
      const courseId = Number(payload?.courseId);
      const roundNo = Number(payload?.roundNo);
      const svg = String(payload?.svg || '');
      if (!Number.isFinite(courseId) || !Number.isInteger(roundNo) || roundNo < 1 || roundNo > 99) {
        return { ok: false, message: '导出参数不合法' };
      }
      if (!svg.trim().startsWith('<svg') || svg.length > 5_000_000) {
        return { ok: false, message: 'SVG 内容不合法' };
      }
      const sourcePath = String(payload?.mindmapPath || '');
      const sourceName = sourcePath ? path.basename(sourcePath) : '';
      const expectedName = `复习导图-第${roundNo}轮.json`;
      let dir = '';
      if (
        sourcePath &&
        sourceName === expectedName &&
        insideLibrary(sourcePath) &&
        fs.existsSync(sourcePath)
      ) {
        dir = path.dirname(sourcePath);
      } else {
        const packRes = await requestCore('p4.packStatus', { courseId });
        dir = String(packRes?.result?.artifactsDir || '');
      }
      if (!dir || !insideLibrary(dir)) return { ok: false, message: '课程资料目录不可用' };
      try {
        fs.mkdirSync(dir, { recursive: true });
        const svgFile = path.join(dir, `复习导图-第${roundNo}轮.svg`);
        const jsonFile = path.join(dir, `复习导图-第${roundNo}轮.json`);
        fs.writeFileSync(svgFile, svg, 'utf8');
        let wroteJson = false;
        const json = String(payload?.json || '');
        // JSON 是可再编辑事实源：已存在时不覆盖，只在缺失时补写。
        if (!fs.existsSync(jsonFile) && json && json.length <= 2_000_000) {
          fs.writeFileSync(jsonFile, json, 'utf8');
          wroteJson = true;
        }
        log('ipc', '导出复习导图', { courseId, roundNo, svg: svgFile, wroteJson });
        return {
          ok: true,
          path: svgFile,
          jsonPath: jsonFile,
          bytes: Buffer.byteLength(svg, 'utf8')
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : '导出失败';
        log('ipc', '导出复习导图失败', { courseId, roundNo, message });
        return { ok: false, message };
      }
    }
  );
  ipcMain.handle('cc:review.feynman.start', (_event, payload: { taskId: number }) =>
    reviewCall('review.feynman.start', { taskId: Number(payload?.taskId) }, 60000)
  );
  ipcMain.handle('cc:review.feynman.message', (_event, payload: { taskId: number; message: string }) =>
    reviewCall(
      'review.feynman.message',
      { taskId: Number(payload?.taskId), message: String(payload?.message || '') },
      180000
    )
  );
  ipcMain.handle('cc:review.feynman.finish', (_event, payload: { taskId: number }) =>
    reviewCall('review.feynman.finish', { taskId: Number(payload?.taskId) }, 180000)
  );
  ipcMain.handle('cc:review.clear', () => reviewCall('review.clear'));
  ipcMain.handle(
    'cc:review.settings.setKind',
    (_event, payload: { courseId: number; kind?: 'memory' | 'skill'; formType?: string }) =>
      reviewCall('review.settings.setKind', {
        courseId: Number(payload?.courseId),
        kind: payload?.kind,
        formType: payload?.formType
      })
  );

  /** ---------- 课程库：只读索引 / 登记 / 切换当前课程 ---------- */

  ipcMain.handle('cc:library.index', async () => {
    const res = await requestCore('library.index', {}, 30000);
    if (res?.error) return { ok: false, message: res.error.message || '索引失败' };
    return res?.result ?? { ok: false, message: '索引失败' };
  });

  ipcMain.handle('cc:library.register', async (_event, payload: { dirName: string }) => {
    const res = await requestCore('library.register', { dirName: String(payload?.dirName || '') });
    if (res?.error) return { ok: false, message: res.error.message || '登记失败' };
    log('ipc', '登记课程目录', { dirName: payload?.dirName, ok: Boolean(res?.result?.ok) });
    return res?.result ?? { ok: false, message: '登记失败' };
  });

  ipcMain.handle('cc:course.select', async (_event, payload: { courseId: number }) => {
    const courseId = Number(payload?.courseId);
    const res = await requestCore('course.select', { courseId });
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '切换失败' };
    }
    const title = String(res.result.courseTitle || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
    courseSwitch = { id: courseId, title, at: Date.now() };
    broadcast();
    log('ipc', '切换当前课程', { courseId, title });
    return res.result;
  });

  ipcMain.handle('cc:series.create', async (_event, payload: { title: string; kind?: 'up' | 'topic' }) => {
    const res = await requestCore('series.create', {
      title: String(payload?.title || ''),
      kind: payload?.kind === 'up' ? 'up' : 'topic'
    });
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '创建系列失败' };
    }
    log('ipc', '创建系列', { title: payload?.title, ok: true });
    return res.result;
  });

  ipcMain.handle(
    'cc:series.update',
    async (_event, payload: { id: number; title?: string; kind?: 'up' | 'topic' }) => {
      const res = await requestCore('series.update', {
        id: Number(payload?.id),
        title: payload?.title,
        kind: payload?.kind
      });
      if (res?.error || !res?.result?.ok) {
        return { ok: false, message: res?.error?.message || res?.result?.message || '更新系列失败' };
      }
      return res.result;
    }
  );

  ipcMain.handle('cc:series.assign', async (_event, payload: { seriesId: number | null; courseIds: number[] }) => {
    const res = await requestCore('series.assign', {
      seriesId: payload?.seriesId == null ? null : Number(payload.seriesId),
      courseIds: Array.isArray(payload?.courseIds) ? payload.courseIds.map((id) => Number(id)) : []
    });
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '课程归组失败' };
    }
    return res.result;
  });

  ipcMain.handle('cc:series.reorder', async (_event, payload: { orderedIds: number[] }) => {
    const res = await requestCore('series.reorder', {
      orderedIds: Array.isArray(payload?.orderedIds) ? payload.orderedIds.map((id) => Number(id)) : []
    });
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '系列排序失败' };
    }
    return res.result;
  });

  ipcMain.handle(
    'cc:series.courses.reorder',
    async (_event, payload: { seriesId: number; orderedCourseIds: number[] }) => {
      const res = await requestCore('series.courses.reorder', {
        seriesId: Number(payload?.seriesId),
        orderedCourseIds: Array.isArray(payload?.orderedCourseIds)
          ? payload.orderedCourseIds.map((id) => Number(id))
          : []
      });
      if (res?.error || !res?.result?.ok) {
        return { ok: false, message: res?.error?.message || res?.result?.message || '系列内排序失败' };
      }
      return res.result;
    }
  );

  ipcMain.handle('cc:course.trash.list', async () => {
    const res = await requestCore('course.trash.list', {}, 10000);
    if (res?.error) return { ok: false, message: res.error.message || '读取回收站失败', items: [] };
    return res?.result || { ok: false, items: [] };
  });

  ipcMain.handle('cc:course.trash.softDelete', async (_event, payload: { courseIds: number[] }) => {
    const res = await requestCore(
      'course.trash.softDelete',
      { courseIds: Array.isArray(payload?.courseIds) ? payload.courseIds.map(Number) : [] },
      10000
    );
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '删除课程失败' };
    }
    return res.result;
  });

  ipcMain.handle('cc:course.trash.restore', async (_event, payload: { batch: string }) => {
    const res = await requestCore('course.trash.restore', { batch: String(payload?.batch || '') }, 10000);
    if (res?.error || !res?.result?.ok) {
      return { ok: false, message: res?.error?.message || res?.result?.message || '恢复课程失败' };
    }
    return res.result;
  });

  ipcMain.handle('cc:course.trash.purge', async (_event, payload: { batch: string }) => {
    const batch = String(payload?.batch || '');
    const prep = await requestCore('course.trash.preparePurge', { batch }, 10000);
    if (prep?.error || !prep?.result?.ok) {
      return { ok: false, message: prep?.error?.message || prep?.result?.message || '彻底删除失败' };
    }
    const moved: string[] = [];
    const failed: string[] = [];
    for (const target of Array.isArray(prep.result.paths) ? prep.result.paths : []) {
      const resolved = path.resolve(String(target));
      if (!insideLibrary(resolved)) {
        failed.push(`${resolved}（不在课程库目录内）`);
        continue;
      }
      if (!fs.existsSync(resolved)) continue;
      try {
        await shell.trashItem(resolved);
        moved.push(resolved);
      } catch (err) {
        failed.push(`${resolved}（${String(err)}）`);
        break;
      }
    }
    if (failed.length) {
      return {
        ok: false,
        message: `部分文件未能移入系统回收站，数据库未删除：${failed.join('；')}`,
        moved,
        failed
      };
    }
    const fin = await requestCore('course.trash.finishPurge', { batch }, 15000);
    if (fin?.error || !fin?.result?.ok) {
      return {
        ok: false,
        message: `文件已移入系统回收站，但数据库删除失败：${fin?.error?.message || fin?.result?.message || '未知错误'}`,
        moved
      };
    }
    return { ...fin.result, moved };
  });

  ipcMain.handle('cc:library.reveal', async (_event, payload: { courseId: number }) => {
    const courseId = Number(payload?.courseId);
    const packRes = await requestCore('p4.packStatus', { courseId });
    const artifactsDir = packRes?.result?.artifactsDir ?? null;
    const dir = artifactsDir ? path.dirname(artifactsDir) : null;
    if (!dir || !insideLibrary(dir) || !fs.existsSync(dir)) {
      return { ok: false, message: '课程目录不存在（文件缺失）' };
    }
    const message = await shell.openPath(dir);
    log('ipc', '打开课程文件夹', { courseId, ok: message === '', message });
    return { ok: message === '', message, path: dir };
  });
}

function argValue(name: string): string | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

async function waitForExtension(timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getBridgeState().clients.extension > 0) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function runSmoke() {
  const waitMs = Number(argValue('smoke-wait') || 0);
  const holdMs = Number(argValue('smoke-hold') || 1500);
  log('smoke', '开始自检', { waitMs, holdMs });
  if (waitMs > 0) {
    const got = await waitForExtension(waitMs);
    log('smoke', got ? '扩展已连接' : '等待扩展超时，按当前状态截图');
  }
  await new Promise((r) => setTimeout(r, holdMs));

  if (process.argv.includes('--smoke-fixture')) {
    const injected = await injectSmokePage({
      tabId: 9001,
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '数据结构与算法 第3讲 栈与队列 完整课程',
      playing: true,
      currentTime: 754,
      duration: 1520,
      videoRect: { x: 0, y: 0, width: 1600, height: 900 },
      viewport: { width: 1600, height: 900 },
      screen: { x: 0, y: 0, dpr: 1 },
      fullscreen: true,
      playerMode: 'fullscreen',
      zone: '知识 · 计算机技术',
      upName: '示例讲师',
      hasDanmaku: true,
      hasVideo: true
    });
    log('smoke', '注入页面状态（仅用于界面截图）', { injected });
    await new Promise((r) => setTimeout(r, 900));
  }

  const outDir = verifyDir(process.argv.includes('--smoke-capture') ? 'p1' : 'p0');
  fs.mkdirSync(outDir, { recursive: true });

  const overlayWin = getOverlay();
  if (overlayWin && !overlayWin.isDestroyed()) {
    try {
      // 有授权询问卡时已自动展开，避免再点一次把它收起
      await overlayWin.webContents.executeJavaScript(
        "(() => { if (document.querySelector('.nb-consent')) return 'already'; const btn = document.querySelector('.head-btn'); if (btn) { btn.click(); return 'clicked'; } return 'missing'; })()"
      );
      await new Promise((r) => setTimeout(r, 900));
    } catch (err) {
      log('smoke', '展开悬浮窗失败', { message: (err as Error).message });
    }
  }

  const shots: Record<string, string> = {};
  const workbenchWin = getWorkbench();
  if (workbenchWin && !workbenchWin.isDestroyed()) {
    workbenchWin.show();
    workbenchWin.focus();
    await new Promise((r) => setTimeout(r, 500));
  }
  const targets: Array<[string, ReturnType<typeof getWorkbench>]> = [
    ['workbench', getWorkbench()],
    ['overlay', getOverlay()]
  ];
  for (const [name, win] of targets) {
    if (!win || win.isDestroyed()) continue;
    try {
      const image = await win.webContents.capturePage();
      const file = path.join(outDir, `${name}.png`);
      fs.writeFileSync(file, image.toPNG());
      shots[name] = file;
      log('smoke', '已截图', { name, file, bytes: image.toPNG().length });
    } catch (err) {
      log('smoke', '截图失败', { name, message: (err as Error).message });
    }
  }

  const snap = snapshot();
  const captureTest = process.argv.includes('--smoke-capture')
    ? await captureRunner.selfTest().catch((err: Error) => ({ ok: false, error: err.message }))
    : null;
  const p1 = await requestCore('p1.status').then((r) => r?.result ?? null).catch(() => null);
  const report = {
    at: new Date().toISOString(),
    coreConnected: snap.coreConnected,
    extensionConnected: snap.clients.extension > 0,
    clients: snap.clients,
    page: snap.page,
    extension: snap.extension,
    p1,
    captureTest,
    paths: snap.paths,
    screenshots: shots
  };
  fs.writeFileSync(path.join(outDir, 'smoke.json'), JSON.stringify(report, null, 2));
  log('smoke', '自检完成', report);
  app.quit();
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 用桌面采集抓指定屏幕区域，保留原生菜单等非网页内容 */
async function captureScreenRegion(bounds: { x: number; y: number; width: number; height: number }, file: string) {
  const display = screen.getDisplayMatching(bounds as Electron.Rectangle);
  const scale = display.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale)
    }
  });
  const source = sources.find((item) => String(item.display_id) === String(display.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('没有可用的屏幕采集源');
  const thumb = source.thumbnail;
  const actual = thumb.getSize();
  const pxPerDip = actual.width / display.size.width;
  const left = Math.max(0, Math.round((bounds.x - display.bounds.x) * pxPerDip));
  const top = Math.max(0, Math.round((bounds.y - display.bounds.y) * pxPerDip));
  const width = Math.max(1, Math.min(Math.round(bounds.width * pxPerDip), actual.width - left));
  const height = Math.max(1, Math.min(Math.round(bounds.height * pxPerDip), actual.height - top));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, thumb.crop({ x: left, y: top, width, height }).toPNG());
  return file;
}

async function captureWindowTo(win: NonNullable<ReturnType<typeof getOverlay>>, file: string) {
  const image = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, image.toPNG());
  return file;
}

/** 扫描桌宠画布内外所有带 border / box-shadow / outline 的元素，用于定位窗口描边来源 */
const PET_STYLE_SCAN_JS = `(() => {
  const canvas = document.querySelector('.pet-canvas');
  if (!canvas) return { found: false };
  const items = [];
  const walk = (el) => {
    const cs = getComputedStyle(el);
    const bw = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map((v) => parseFloat(v) || 0);
    const hasBorder = bw.some((v) => v > 0);
    if (hasBorder || cs.boxShadow !== 'none' || cs.outlineStyle !== 'none') {
      const r = el.getBoundingClientRect();
      items.push({
        tag: el.tagName,
        cls: typeof el.className === 'string' ? el.className : '',
        border: cs.border,
        boxShadow: cs.boxShadow,
        outline: cs.outline,
        rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
      });
    }
    for (const child of el.children) walk(child);
  };
  walk(canvas);
  const body = document.querySelector('.pet-body');
  const ring = document.querySelector('.pet-ring');
  const p3d = document.querySelector('.p3d');
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  };
  return {
    found: true,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    canvas: {
      border: getComputedStyle(canvas).border,
      boxShadow: getComputedStyle(canvas).boxShadow,
      outline: getComputedStyle(canvas).outline,
      background: getComputedStyle(canvas).backgroundColor,
      rect: rectOf(canvas)
    },
    body: body
      ? {
          border: getComputedStyle(body).border,
          boxShadow: getComputedStyle(body).boxShadow,
          outline: getComputedStyle(body).outline,
          focusVisible: body.matches(':focus-visible'),
          focused: document.activeElement === body,
          rect: rectOf(body)
        }
      : null,
    p3d: p3d ? { border: getComputedStyle(p3d).border, boxShadow: getComputedStyle(p3d).boxShadow, outline: getComputedStyle(p3d).outline } : null,
    ring: ring
      ? {
          border: getComputedStyle(ring).border,
          boxShadow: getComputedStyle(ring).boxShadow,
          borderRadius: getComputedStyle(ring).borderRadius,
          opacity: getComputedStyle(ring).opacity,
          rect: rectOf(ring)
        }
      : null,
    styled: items
  };
})()`;

/** 演示用：冻结动画并注入状态类，制造采集中 / 暂停 / 离线 / 禁言的外观 */
const PET_STAGE_JS = (dot: string) => `(() => {
  document.getElementById('probe-freeze')?.remove();
  const style = document.createElement('style');
  style.id = 'probe-freeze';
  style.textContent = '*{animation:none!important;transition:none!important}';
  document.head.appendChild(style);
  const body = document.querySelector('.pet-body');
  if (!body) return 'missing';
  body.style.opacity = '1';
  for (const name of ['dot-idle', 'dot-capturing', 'dot-paused', 'dot-offline', 'dot-generating']) body.classList.remove(name);
  body.classList.add('dot-${dot}');
  // 不删除 React 管理的节点，避免后续 reconciliation 失败；只隐藏并另挂一个演示状态点
  const nativeDot = document.querySelector('.pet-dot:not(#probe-dot)');
  if (nativeDot) nativeDot.style.visibility = 'hidden';
  document.getElementById('probe-dot')?.remove();
  if ('${dot}' !== 'idle') {
    const dotEl = document.createElement('span');
    dotEl.id = 'probe-dot';
    dotEl.setAttribute('aria-hidden', 'true');
    dotEl.className = 'pet-dot dot-${dot}';
    body.appendChild(dotEl);
  }
  return 'ok';
})()`;

/** 还原演示注入，避免影响后续真实交互 */
const PET_UNSTAGE_JS = `(() => {
  document.getElementById('probe-freeze')?.remove();
  const body = document.querySelector('.pet-body');
  if (!body) return 'missing';
  body.style.opacity = '';
  document.getElementById('probe-dot')?.remove();
  const nativeDot = document.querySelector('.pet-dot:not(#probe-dot)');
  if (nativeDot) nativeDot.style.visibility = '';
  return 'ok';
})()`;

/** 两张截图的逐像素差异，返回变化范围与平均颜色（BGRA）；region 为物理像素范围 */
function compareBitmaps(
  a: Electron.NativeImage,
  b: Electron.NativeImage,
  region?: { x: number; y: number; width: number; height: number }
) {
  const size = a.getSize();
  const w = size.width;
  const h = size.height;
  const x0 = Math.max(0, Math.floor(region?.x ?? 0));
  const y0 = Math.max(0, Math.floor(region?.y ?? 0));
  const x1 = Math.min(w, Math.ceil(region ? region.x + region.width : w));
  const y1 = Math.min(h, Math.ceil(region ? region.y + region.height : h));
  const pa = a.getBitmap();
  const pb = b.getBitmap();
  let changed = 0;
  let maxDelta = 0;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let r = 0;
  let g = 0;
  let bl = 0;
  let al = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4;
      const delta =
        Math.abs(pa[i] - pb[i]) +
        Math.abs(pa[i + 1] - pb[i + 1]) +
        Math.abs(pa[i + 2] - pb[i + 2]) +
        Math.abs(pa[i + 3] - pb[i + 3]);
      if (delta <= 12) continue;
      changed += 1;
      maxDelta = Math.max(maxDelta, delta);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      bl += pa[i];
      g += pa[i + 1];
      r += pa[i + 2];
      al += pa[i + 3];
    }
  }
  return {
    changed,
    maxDelta,
    box: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    avgBgra: changed
      ? [Math.round(bl / changed), Math.round(g / changed), Math.round(r / changed), Math.round(al / changed)]
      : null
  };
}

/** 合成指针事件点一下桌宠，走真实 React 处理链（单击展开/收起） */
const CLICK_PET_JS = `(() => {
  const el = document.querySelector('.pet-body');
  if (!el) return 'missing';
  const rect = el.getBoundingClientRect();
  const base = {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    clientX: Math.round(rect.left + rect.width / 2),
    clientY: Math.round(rect.top + rect.height / 2),
    screenX: Math.round(window.screenX + rect.left + rect.width / 2),
    screenY: Math.round(window.screenY + rect.top + rect.height / 2)
  };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }));
  el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
  return 'clicked';
})()`;

/** 合成拖拽：位移超过 5px 阈值，不应触发面板 */
const DRAG_PET_JS = `(async () => {
  const el = document.querySelector('.pet-body');
  if (!el) return { ok: false, reason: 'missing' };
  const rect = el.getBoundingClientRect();
  const spotX = Math.round(window.screenX + rect.left + rect.width / 2);
  const spotY = Math.round(window.screenY + rect.top + rect.height / 2);
  const make = (type, sx, sy, buttons) => new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 9,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons,
    clientX: Math.round(rect.left + rect.width / 2),
    clientY: Math.round(rect.top + rect.height / 2),
    screenX: sx,
    screenY: sy
  });
  el.dispatchEvent(make('pointerdown', spotX, spotY, 1));
  el.dispatchEvent(make('pointermove', spotX + 30, spotY + 20, 1));
  el.dispatchEvent(make('pointerup', spotX + 30, spotY + 20, 0));
  await new Promise((resolve) => setTimeout(resolve, 320));
  return { panel: Boolean(document.querySelector('.pet-panel')), canvas: document.querySelector('.pet-canvas')?.className || '' };
})()`;

async function runPetDemo() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'pet')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'pet');
  fs.mkdirSync(outDir, { recursive: true });
  const overlayWin = getOverlay();
  if (!overlayWin || overlayWin.isDestroyed()) {
    log('pet-demo', '桌宠窗口不可用');
    app.quit();
    return;
  }

  const shots: Record<string, string> = {};
  const notes: string[] = [];

  getWorkbench()?.hide();
  // 桌面采集要能看见桌宠；演示进程结束即退出，不影响正式运行时的采集排除
  overlayWin.setContentProtection(false);
  overlayWin.showInactive();
  // 每次演示从「未禁言」开始，结束时再置为禁言供下一次启动校验持久化
  setPetMuted(false);
  // 青蛙回归截图固定走旧形象，墨墨另有 --moling-demo
  setPetAppearance('frog');
  setOverlayAppearance('frog');
  refreshTrayMenu(broadcast);
  broadcast();
  // 本次启动时从上一次运行留下的 pet-settings.json 里读到的皮肤，用于重启记忆验证
  const skinAtStart = getPetSettings().skin;

  const area = screen.getPrimaryDisplay().workArea;
  overlayWin.setBounds({
    x: area.x + area.width - 218 - 140,
    y: area.y + 200,
    width: 218,
    height: 270
  });

  // 等本地服务连上，让待机态显示「未开课」而不是「离线」
  const coreDeadline = Date.now() + 15000;
  while (!getBridgeState().coreConnected && Date.now() < coreDeadline) await delay(300);
  await delay(1200);

  shots.idle = await captureWindowTo(overlayWin, path.join(outDir, '01-pet-idle.png'));
  notes.push('01 折叠待机：未开课 95% 透明度，离线时仅由状态点提示');

  // ---- 窗口描边排查：计算样式 + 注入状态类 + 隐藏 .pet-ring 前后逐像素对比 ----
  const scanIdle = await overlayWin.webContents.executeJavaScript(PET_STYLE_SCAN_JS);
  await overlayWin.webContents.executeJavaScript(PET_STAGE_JS('paused'));
  await delay(350);
  const scanPaused = await overlayWin.webContents.executeJavaScript(PET_STYLE_SCAN_JS);
  const ringPaused = await overlayWin.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, '40-probe-ring-paused.png'), ringPaused.toPNG());
  await overlayWin.webContents.executeJavaScript(
    "(() => { const r = document.querySelector('.pet-ring'); if (r) r.style.display = 'none'; return 'ok'; })()"
  );
  await delay(250);
  const noRingPaused = await overlayWin.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, '41-probe-noring-paused.png'), noRingPaused.toPNG());
  const scanRect = scanPaused.ring?.rect || scanPaused.body?.rect;
  const imgSize = ringPaused.getSize();
  const pxScale = scanPaused.viewport?.width ? imgSize.width / scanPaused.viewport.width : 1;
  const diffRegion = scanRect
    ? {
        x: (scanRect.x - 20) * pxScale,
        y: (scanRect.y - 20) * pxScale,
        width: (scanRect.width + 40) * pxScale,
        height: (scanRect.height + 40) * pxScale
      }
    : undefined;
  const ringDiff = compareBitmaps(ringPaused, noRingPaused, diffRegion);
  await overlayWin.webContents.executeJavaScript(
    "(() => { const r = document.querySelector('.pet-ring'); if (r) r.style.display = ''; return 'ok'; })()"
  );
  await overlayWin.webContents.executeJavaScript(PET_STAGE_JS('capturing'));
  await delay(300);
  const ringCapturing = await overlayWin.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, '42-probe-ring-capturing.png'), ringCapturing.toPNG());
  await overlayWin.webContents.executeJavaScript(PET_UNSTAGE_JS);
  await delay(350);

  // 五个状态的边框回归实拍
  const shootState = async (dot: 'idle' | 'capturing' | 'paused' | 'offline', file: string) => {
    await overlayWin.webContents.executeJavaScript(PET_STAGE_JS(dot));
    await delay(350);
    const out = await captureWindowTo(overlayWin, path.join(outDir, file));
    await overlayWin.webContents.executeJavaScript(PET_UNSTAGE_JS);
    await delay(250);
    return out;
  };
  shots.stateIdle = await shootState('idle', '30-state-idle.png');
  shots.stateCapturing = await shootState('capturing', '31-state-capturing.png');
  shots.statePaused = await shootState('paused', '32-state-paused.png');
  shots.stateOffline = await shootState('offline', '33-state-offline.png');
  notes.push('30-33 状态实拍：待机 / 采集中 / 暂停 / 离线均无窗口描边');

  // 形象方案回归：130px 下伪 3D / 扁平均可切换，截图形状与位置应一致
  // 截图时临时把待机 95% 透明度还原成 1，便于查看抠像与体积；截完恢复
  const shotStyle = async (style: 'flat' | 'pseudo3d', file: string) => {
    setPetImageStyle(style);
    broadcast();
    await delay(600);
    await overlayWin.webContents.executeJavaScript(
      "(() => { const b = document.querySelector('.pet-body'); if (b) b.style.opacity = '1'; return 'ok'; })()"
    );
    await delay(200);
    const out = await captureWindowTo(overlayWin, path.join(outDir, file));
    await overlayWin.webContents.executeJavaScript(
      "(() => { const b = document.querySelector('.pet-body'); if (b) b.style.opacity = ''; return 'ok'; })()"
    );
    return out;
  };

  shots.styleP3d = await shotStyle('pseudo3d', '06-style-pseudo3d.png');
  shots.styleFlat = await shotStyle('flat', '07-style-flat.png');
  setPetImageStyle('pseudo3d');
  broadcast();
  await delay(500);
  notes.push('06/07 形象方案开关：130px 下伪 3D 与扁平贴纸可切换，位置一致');

  // 逐个皮肤实拍：130px 折叠待机 + 展开面板；浅色 / 深色桌面由 compose-skins 合成
  const skinIds = [
    'frog',
    'lilac-glasses',
    'rain-frog',
    'orange-hat',
    'snow-bunny',
    'round-glasses'
  ] as const;
  const skinShots: Record<string, { idle: string; panel: string }> = {};
  const skinBaseBounds = overlayWin.getBounds();
  for (const id of skinIds) {
    setPetSkin(id);
    broadcast();
    await delay(900);
    const idle = await captureWindowTo(overlayWin, path.join(outDir, `skin-${id}-idle.png`));
    await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
    await delay(900);
    const panel = await captureWindowTo(overlayWin, path.join(outDir, `skin-${id}-panel.png`));
    await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
    await delay(700);
    skinShots[id] = { idle, panel };
  }
  notes.push('08-19 六皮肤实拍：130px 折叠待机与控制面板，切换即时生效');

  // 皮肤与呈现方式正交：同一皮肤切到扁平贴纸仍然即时生效
  setPetSkin('rain-frog');
  setPetImageStyle('flat');
  broadcast();
  await delay(800);
  shots.skinFlatRain = await captureWindowTo(overlayWin, path.join(outDir, '20-skin-rain-flat.png'));
  notes.push('20 皮肤 × 呈现方式：雨衣蛙切到扁平贴纸，位置与尺寸不变');
  setPetImageStyle('pseudo3d');
  setPetSkin(skinAtStart);
  broadcast();
  await delay(400);
  overlayWin.setBounds(skinBaseBounds);
  await delay(300);

  const collapsedBounds = overlayWin.getBounds();
  const expanded = await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  await delay(750);
  const expandedBounds = overlayWin.getBounds();
  const side = getPetSide();
  const petBefore = { x: collapsedBounds.x + 44, y: collapsedBounds.y + 136 };
  const petAfter = {
    x: expandedBounds.x + (side === 'left' ? 372 : 24),
    y: expandedBounds.y + 280
  };
  const anchorDelta = { x: petAfter.x - petBefore.x, y: petAfter.y - petBefore.y };
  shots.expanded = await captureWindowTo(overlayWin, path.join(outDir, '02-panel-expanded.png'));
  notes.push(`02 单击展开（${expanded}）：面板从桌宠左侧滑出，贴边自动向左`);

  await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  await delay(700);
  const collapsedAgain = overlayWin.getBounds();
  const petCollapsedAgain = { x: collapsedAgain.x + 44, y: collapsedAgain.y + 136 };
  const collapseDelta = {
    x: petCollapsedAgain.x - petBefore.x,
    y: petCollapsedAgain.y - petBefore.y
  };

  const menu = buildPetMenu();
  const pb = overlayWin.getBounds();
  // 菜单放在桌宠左侧，避免遮住形象；贴边时由系统自动回摆
  menu.popup({ window: overlayWin, x: -224, y: 132 });
  await delay(900);
  shots.menu = await captureScreenRegion(
    { x: pb.x - 270, y: pb.y + 80, width: 560, height: 390 },
    path.join(outDir, '03-context-menu.png')
  );
  notes.push('03 右键原生菜单：暂停/工作台/生成/隐藏/禁言/退出');
  menu.closePopup();
  await delay(500);

  showConsentWindow(true);
  await delay(1800);
  const consentWin = getConsentWindow();
  if (consentWin && !consentWin.isDestroyed()) {
    consentWin.setContentProtection(false);
    log('pet-demo', '授权窗状态', {
      visible: consentWin.isVisible(),
      url: consentWin.webContents.getURL(),
      bounds: consentWin.getBounds()
    });
    shots.consent = await captureWindowTo(consentWin, path.join(outDir, '04-consent.png'));
    const cb = consentWin.getBounds();
    shots.consentScreen = await captureScreenRegion(
      { x: cb.x - 12, y: cb.y - 12, width: cb.width + 24, height: cb.height + 24 },
      path.join(outDir, '04b-consent-screen.png')
    );
    notes.push('04 独立授权窗：开启 / 暂不 / 本次不再询问');
  }
  hideConsentWindow();
  await delay(400);

  // 设置页：皮肤缩略图网格 + 呈现方式开关
  const wb = getWorkbench();
  if (wb && !wb.isDestroyed()) {
    wb.setContentProtection(false);
    wb.show();
    await delay(400);
    await wb.webContents.executeJavaScript("window.location.hash = '#/settings'; 'ok'");
    await delay(1000);
    shots.settings = await captureWindowTo(wb, path.join(outDir, '21-settings-skins.png'));
    notes.push('21 设置页：六皮肤缩略图网格 + 伪 3D/扁平开关，点击即时生效');
    wb.hide();
    await delay(300);
  }

  // 走真实 IPC：渲染层点「禁言」→ cc:pet.mute
  await overlayWin.webContents.executeJavaScript('window.cc.petMute(true); "ok"');
  await delay(700);
  shots.muted = await captureWindowTo(overlayWin, path.join(outDir, '05-pet-muted.png'));
  notes.push('05 禁言：右上「静」徽标，状态点保留，窗口无描边');

  // 自测：拖拽 30×20 不应弹面板，窗口应跟手移动
  const preDrag = overlayWin.getBounds();
  const dragInfo = await overlayWin.webContents.executeJavaScript(DRAG_PET_JS);
  await delay(350);
  const postDrag = overlayWin.getBounds();
  const dragDelta = { x: postDrag.x - preDrag.x, y: postDrag.y - preDrag.y };
  const dragTest = {
    panelOpened: Boolean(dragInfo?.panel),
    delta: dragDelta,
    ok: !dragInfo?.panel && Math.abs(dragDelta.x - 30) <= 2 && Math.abs(dragDelta.y - 20) <= 2
  };
  overlayWin.setBounds(preDrag);
  await delay(300);

  // ---- 拖动回归（真实 preload → ipcMain 链路，覆盖小数 / 1.5 倍缩放 / 快速拖动 / 屏幕边缘 / 非法参数）----
  const dragBase = overlayWin.getBounds();
  const resetDragBase = async () => {
    overlayWin.setBounds(dragBase);
    await delay(150);
  };
  const ipcDrag = async (moves: Array<[number, number]>) => {
    await overlayWin.webContents.executeJavaScript('window.cc.petDragStart(); "ok"');
    for (const [dx, dy] of moves) {
      await overlayWin.webContents.executeJavaScript(`window.cc.petDragMove(${dx}, ${dy}); "ok"`);
    }
    await overlayWin.webContents.executeJavaScript('window.cc.petDragEnd(); "ok"');
    await delay(150);
    return overlayWin.getBounds();
  };
  const wantAt = (dx: number, dy: number) => ({
    x: Math.round(dragBase.x + dx),
    y: Math.round(dragBase.y + dy)
  });
  const dragIpc: Record<string, { pass: boolean; actual: { x: number; y: number }; expect: { x: number; y: number } }> = {};
  const record = (name: string, actual: { x: number; y: number }, expect: { x: number; y: number }) => {
    // 175% 屏幕下 Electron 会把窗口对齐到物理像素，允许 1px 误差
    const pass = Math.abs(actual.x - expect.x) <= 1 && Math.abs(actual.y - expect.y) <= 1;
    dragIpc[name] = { pass, actual: { x: actual.x, y: actual.y }, expect };
    return pass;
  };

  // 1) 小数坐标：高分屏下 pointer screenX/screenY 不会落到整数
  await resetDragBase();
  record('fractional', await ipcDrag([[7.35, -3.6]]), wantAt(7.35, -3.6));

  // 2) 1.5 倍缩放：物理 1px = 1/1.5 CSS px，整段位移都是小数
  await resetDragBase();
  record(
    'scale15',
    await ipcDrag([
      [0.6667, 0.6667],
      [1.3333, 1.3333],
      [2, 1.3333],
      [2.6667, 2]
    ]),
    wantAt(2.6667, 2)
  );

  // 3) 快速拖动：一帧内连发 40 条带小数的位移
  await resetDragBase();
  const fastMoves = Array.from({ length: 40 }, (_, i) => [i * 0.25 + 0.5, -(i * 0.1)] as [number, number]);
  const fastLast = fastMoves[fastMoves.length - 1];
  record('fastBurst', await ipcDrag(fastMoves), wantAt(fastLast[0], fastLast[1]));

  // 4) 拖到屏幕边缘：超大位移必须被 clamp 到工作区右下角
  await resetDragBase();
  const all = screen.getAllDisplays();
  const right = Math.max(...all.map((d) => d.workArea.x + d.workArea.width));
  const bottom = Math.max(...all.map((d) => d.workArea.y + d.workArea.height));
  const edgeBounds = await ipcDrag([[99999, 99999]]);
  record('edgeClamp', edgeBounds, {
    x: right - edgeBounds.width,
    y: bottom - edgeBounds.height
  });

  // 5) 非法参数：回错误码而非抛异常，且后续正常拖动仍然生效
  await resetDragBase();
  await overlayWin.webContents.executeJavaScript('window.cc.petDragStart(); "ok"');
  await overlayWin.webContents.executeJavaScript('window.cc.petDragMove("abc", {}); "ok"');
  await overlayWin.webContents.executeJavaScript('window.cc.petDragMove(NaN, Infinity); "ok"');
  await overlayWin.webContents.executeJavaScript('window.cc.petDragMove(3.5, 2.5); "ok"');
  await overlayWin.webContents.executeJavaScript('window.cc.petDragEnd(); "ok"');
  await delay(150);
  record('badArgsRejected', overlayWin.getBounds(), wantAt(3.5, 2.5));

  // 6) 四方向拖拽：方向必须与手指一致，位移量为 1:1
  const dragFourWays: Record<string, { pass: boolean; delta: { x: number; y: number }; expect: { x: number; y: number } }> = {};
  for (const [name, dx, dy] of [
    ['left', -60, 0],
    ['right', 60, 0],
    ['up', 0, -50],
    ['down', 0, 50]
  ] as const) {
    await resetDragBase();
    const after = await ipcDrag([[dx, dy]]);
    const delta = { x: after.x - dragBase.x, y: after.y - dragBase.y };
    dragFourWays[name] = {
      pass: Math.abs(delta.x - dx) <= 1 && Math.abs(delta.y - dy) <= 1,
      delta,
      expect: { x: dx, y: dy }
    };
  }

  overlayWin.setBounds(dragBase);
  await delay(250);
  notes.push('四方向拖拽 1:1、展开/收起桌宠锚点稳定、禁言与皮肤落盘');

  const settingsFile = path.join(app.getPath('userData'), 'pet-settings.json');
  let settingsRaw: { muted?: boolean; imageStyle?: string; skin?: string } | null = null;
  try {
    settingsRaw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as {
      muted?: boolean;
      imageStyle?: string;
      skin?: string;
    };
  } catch {
    settingsRaw = null;
  }

  const snap = snapshot();
  const report = {
    at: new Date().toISOString(),
    bounds: overlayWin.getBounds(),
    side,
    muted: getPetSettings().muted,
    imageStyle: getPetSettings().imageStyle,
    skin: getPetSettings().skin,
    skinAtStart,
    coreConnected: snap.coreConnected,
    workbenchFocused: snap.windows.workbenchFocused,
    selftest: {
      anchorDelta,
      anchorStable: Math.abs(anchorDelta.x) <= 2 && Math.abs(anchorDelta.y) <= 2,
      collapseDelta,
      collapseStable: Math.abs(collapseDelta.x) <= 2 && Math.abs(collapseDelta.y) <= 2,
      drag: dragTest,
      dragIpc,
      dragIpcAllPass: Object.values(dragIpc).every((c) => c.pass),
      dragFourWays,
      dragFourWaysAllPass: Object.values(dragFourWays).every((c) => c.pass),
      settingsFile,
      mutePersistedToDisk: settingsRaw?.muted === true,
      imageStylePersistedToDisk: settingsRaw?.imageStyle === 'pseudo3d',
      skinPersistedToDisk: settingsRaw?.skin === getPetSettings().skin,
      skinAtStart
    },
    ringProbe: {
      idle: scanIdle,
      paused: scanPaused,
      diffHideRing: ringDiff,
      files: {
        ringPaused: path.join(outDir, '40-probe-ring-paused.png'),
        noRingPaused: path.join(outDir, '41-probe-noring-paused.png'),
        ringCapturing: path.join(outDir, '42-probe-ring-capturing.png')
      }
    },
    skinShots,
    screenshots: shots,
    notes,
    paths: snap.paths
  };
  fs.writeFileSync(path.join(outDir, 'demo.json'), JSON.stringify(report, null, 2));
  log('pet-demo', '桌宠预览完成', report);
  app.quit();
}

/** 墨墨 3D 实机截图：130px 折叠舞台 + 白/黑桌面合成 + 点击/拖动反馈 */
async function runMolingDemo() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling');
  fs.mkdirSync(outDir, { recursive: true });
  const overlayWin = getOverlay();
  if (!overlayWin || overlayWin.isDestroyed()) {
    log('moling-demo', '桌宠窗口不可用');
    app.quit();
    return;
  }

  getWorkbench()?.hide();
  overlayWin.setContentProtection(false);
  overlayWin.showInactive();
  await overlayWin.webContents.insertCSS('.pet-dot, .pet-mute { display: none !important; }');
  setPetAppearance('moling');
  setPetMolingTheme('moon');
  setPetMolingAvatar('momo');
  setOverlayAppearance('moling');
  refreshTrayMenu(broadcast);
  broadcast();

  const area = screen.getPrimaryDisplay().workArea;
  overlayWin.setBounds({
    x: area.x + area.width - 318 - 140,
    y: area.y + 180,
    width: 318,
    height: 360
  });
  await delay(2600);

  const probe = await overlayWin.webContents.executeJavaScript(
    `(() => {
      const body = document.querySelector('.pet-body');
      if (body) body.style.opacity = '1';
      const c = document.querySelector('.moling-stage canvas');
      return {
        body: Boolean(body),
        canvas: Boolean(c),
        width: c ? c.width : 0,
        height: c ? c.height : 0,
        fallback2d: Boolean(c && c.getContext('2d'))
      };
    })()`
  );

  const shots: Record<string, string> = {};
  const fpsSample = await overlayWin.webContents.executeJavaScript(
    `new Promise((resolve) => {
      let frames = 0;
      const start = performance.now();
      const step = () => {
        frames += 1;
        if (performance.now() - start < 1000) requestAnimationFrame(step);
        else resolve(frames);
      };
      requestAnimationFrame(step);
    })`
  );
  // 对照：工作台窗口（无 WebGL）的 rAF 上限，用来区分「渲染压力」与「窗口被系统降频」
  let fpsWorkbench = 0;
  const workbench = getWorkbench();
  if (workbench && !workbench.isDestroyed()) {
    workbench.showInactive();
    await delay(350);
    fpsWorkbench = await workbench.webContents.executeJavaScript(
      `new Promise((resolve) => {
        let frames = 0;
        const start = performance.now();
        const step = () => {
          frames += 1;
          if (performance.now() - start < 1000) requestAnimationFrame(step);
          else resolve(frames);
        };
        requestAnimationFrame(step);
      })`
    );
    workbench.hide();
  }
  /** 实时读取 .moling-stage 在窗口内的矩形：球 130px + 完整墨尾，折叠/展开都适用 */
  const stageRect = async () => {
    const rect = (await overlayWin.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('.moling-stage');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      })()`
    )) as { x: number; y: number; width: number; height: number } | null;
    const b = overlayWin.getBounds();
    const fallback = { x: 20, y: 112, width: 180, height: 180 };
    if (!rect) return fallback;
    const x = Math.max(0, Math.min(rect.x, b.width - 1));
    const y = Math.max(0, Math.min(rect.y, b.height - 1));
    return {
      x,
      y,
      width: Math.max(1, Math.min(rect.x + rect.width, b.width) - x),
      height: Math.max(1, Math.min(rect.y + rect.height, b.height) - y)
    };
  };
  const capturePet = async (file: string, zoom = false) => {
    const rect = await stageRect();
    const image = await overlayWin.webContents.capturePage(rect);
    const target = path.join(outDir, file);
    fs.writeFileSync(target, image.toPNG());
    if (zoom) {
      fs.writeFileSync(
        target.replace(/\.png$/, '-4x.png'),
        image.resize({ width: 1200, quality: 'best' }).toPNG()
      );
    }
    return target;
  };
  /** 新墨墨 GLB/贴图是异步的；截图前等它就绪，否则会拍到空白帧 */
  const waitMolingReady = async () => {
    await overlayWin.webContents.executeJavaScript(
      `(async () => {
        for (let i = 0; i < 120; i += 1) {
          const h = window.__moling;
          if (h && h.ready) { await h.ready(); return true; }
          await new Promise((r) => setTimeout(r, 50));
        }
        return false;
      })()`
    );
  };

  await waitMolingReady();
  shots.idle = await capturePet('01-moling-idle.png', true);

  // 白/黑桌面：用底层不透明窗口验证透明合成边缘
  const shootBackdrop = async (color: string, file: string) => {
    const b = overlayWin.getBounds();
    const stage = await stageRect();
    const margin = 24;
    const backdrop = new BrowserWindow({
      x: b.x + stage.x - margin,
      y: b.y + stage.y - margin,
      width: stage.width + margin * 2,
      height: stage.height + margin * 2,
      frame: false,
      transparent: false,
      backgroundColor: color,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      resizable: false,
      alwaysOnTop: false
    });
    await backdrop.loadURL(
      `data:text/html,<html><body style="margin:0;background:${encodeURIComponent(color)}"></body></html>`
    );
    backdrop.showInactive();
    await delay(450);
    const target = path.join(outDir, file);
    const pad = 6;
    await captureScreenRegion(
      {
        x: b.x + stage.x - pad,
        y: b.y + stage.y - pad,
        width: stage.width + pad * 2,
        height: stage.height + pad * 2
      },
      target
    );
    backdrop.destroy();
    return target;
  };

  shots.white = await shootBackdrop('#ffffff', '02-moling-white.png');
  shots.black = await shootBackdrop('#0b0b0d', '03-moling-black.png');

  // 点击：真实 pointer 事件 → 面板展开；260ms 时抓墨花
  await overlayWin.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.pet-body');
    if (!el) return 'missing';
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, pointerId: 3, pointerType: 'mouse', isPrimary: true, button: 0,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2),
      screenX: Math.round(window.screenX + r.left + r.width / 2),
      screenY: Math.round(window.screenY + r.top + r.height / 2)
    };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
    return 'ok';
  })()`);
  await delay(280);
  shots.click = await capturePet('30-moling-click.png', true);
  await overlayWin.webContents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'"
  );
  await delay(900);

  // 拖动：按住移动 52×30，抓拖动中与松手回弹
  await overlayWin.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.pet-body');
    if (!el) return 'missing';
    const r = el.getBoundingClientRect();
    const sx = Math.round(window.screenX + r.left + r.width / 2);
    const sy = Math.round(window.screenY + r.top + r.height / 2);
    const make = (type, x, y, buttons) => new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, buttons,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2),
      screenX: x, screenY: y
    });
    el.dispatchEvent(make('pointerdown', sx, sy, 1));
    el.dispatchEvent(make('pointermove', sx + 24, sy + 16, 1));
    el.dispatchEvent(make('pointermove', sx + 52, sy + 30, 1));
    return 'ok';
  })()`);
  await delay(320);
  shots.drag = await capturePet('40-moling-drag.png', true);
  await overlayWin.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.pet-body');
    if (!el) return 'missing';
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2),
      screenX: Math.round(window.screenX + r.left + r.width / 2),
      screenY: Math.round(window.screenY + r.top + r.height / 2)
    };
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
    return 'ok';
  })()`);
  await delay(240);
  shots.dragRelease = await capturePet('41-moling-drag-release.png', true);

  // 同窗口切换：墨墨 → 青蛙 → 墨墨，确认旧形象不受影响、WebGL 上下文能完整释放并重建
  setPetAppearance('frog');
  broadcast();
  await delay(900);
  const frogProbe = await overlayWin.webContents.executeJavaScript(
    `(() => ({
      hasMolingStage: Boolean(document.querySelector('.moling-stage')),
      hasFrog: Boolean(document.querySelector('.p3d, .pet-img'))
    }))()`
  );
  setPetAppearance('moling');
  broadcast();
  await delay(1600);
  await waitMolingReady();
  const backProbe = await overlayWin.webContents.executeJavaScript(
    `(() => {
      const c = document.querySelector('.moling-stage canvas');
      return {
        hasMolingStage: Boolean(document.querySelector('.moling-stage')),
        hasFrog: Boolean(document.querySelector('.p3d, .pet-img')),
        canvas: Boolean(c),
        width: c ? c.width : 0
      };
    })()`
  );
  shots.switchBack = await capturePet('50-moling-switch-back.png', true);

  // ==== 双形象验证：两套形象 × 荷塘/月夜、切换前后、呼吸接缝实测 ====
  const readStats = async () =>
    overlayWin.webContents.executeJavaScript(
      `(() => {
        const h = window.__moling;
        if (!h) return null;
        h.pause(true);
        h.step(16);
        const s = h.stats ? h.stats() : null;
        h.pause(false);
        return s;
      })()`
    );
  const statsMomo = await readStats();
  shots.momoMoon = await capturePet('60-momo-moon.png', true);

  setPetMolingTheme('pond');
  broadcast();
  await delay(1000);
  await waitMolingReady();
  shots.momoPond = await capturePet('61-momo-pond.png', true);

  setPetMolingAvatar('planet');
  broadcast();
  await delay(1000);
  await waitMolingReady();
  shots.planetPond = await capturePet('70-planet-pond.png', true);
  const statsPlanet = await readStats();

  setPetMolingTheme('moon');
  broadcast();
  await delay(1000);
  await waitMolingReady();
  shots.planetMoon = await capturePet('71-planet-moon.png', true);

  setPetMolingAvatar('momo');
  broadcast();
  await delay(1000);
  await waitMolingReady();
  shots.momoBack = await capturePet('80-momo-back-moon.png', true);

  await overlayWin.webContents.executeJavaScript(
    `(() => { const h = window.__moling; if (h) { if (h.motion) h.motion(true); h.pause(true); for (let i = 0; i < 3; i += 1) h.step(50); } return true; })()`
  );
  shots.breathA = await capturePet('81-momo-breath-a.png', true);
  const seamA = await overlayWin.webContents.executeJavaScript(
    `(() => (window.__moling && window.__moling.seamDebug) ? window.__moling.seamDebug() : null)()`
  );
  await overlayWin.webContents.executeJavaScript(
    `(() => { const h = window.__moling; if (h) { for (let i = 0; i < 8; i += 1) h.step(50); } return true; })()`
  );
  shots.breathB = await capturePet('82-momo-breath-b.png', true);
  const seamB = await overlayWin.webContents.executeJavaScript(
    `(() => (window.__moling && window.__moling.seamDebug) ? window.__moling.seamDebug() : null)()`
  );
  const seamSweep = await overlayWin.webContents.executeJavaScript(
    `(() => {
      const h = window.__moling;
      if (!h) return null;
      let maxBody = 0;
      let maxHand = 0;
      let maxGapDrift = 0;
      for (let i = 0; i < 40; i += 1) {
        h.step(50);
        const s = h.seamDebug ? h.seamDebug() : null;
        if (s) {
          maxBody = Math.max(maxBody, s.bodyDelta);
          maxHand = Math.max(maxHand, s.handDelta);
          maxGapDrift = Math.max(maxGapDrift, Math.abs(s.gapNow - s.gapRest));
        }
      }
      const s = h.seamDebug ? h.seamDebug() : null;
      h.pause(false);
      return { maxBody, maxHand, maxGapDrift, end: s };
    })()`
  );
  const seamC = seamSweep && seamSweep.end;
  await overlayWin.webContents.executeJavaScript(
    `(() => { const h = window.__moling; if (h && h.motion) h.motion(false); return true; })()`
  );

  const report = {
    at: new Date().toISOString(),
    appearance: getPetSettings().appearance,
    avatar: getPetSettings().molingAvatar,
    theme: getPetSettings().molingTheme,
    probe,
    fpsSample,
    fpsWorkbench,
    frogProbe,
    backProbe,
    statsMomo,
    statsPlanet,
    seam: { a: seamA, b: seamB, c: seamC, sweep: seamSweep },
    bounds: overlayWin.getBounds(),
    shots,
    notes: [
      '01 新墨墨（momo）待机，117px 舞台',
      '60/61 新墨墨在月夜/荷塘主题',
      '70/71 星球（原版）在荷塘/月夜主题',
      '80 从星球切回新墨墨后的重建结果',
      '81/82 呼吸动画两个相位，用于确认手未脱离身体',
      'seam.a/b/c 为 Body 与 Hand 接缝最近距离；seam.sweep 为 2 秒动画扫描的最大位移与最大接缝漂移'
    ]
  };
  fs.writeFileSync(path.join(outDir, 'demo.json'), JSON.stringify(report, null, 2));
  log('moling-demo', '墨墨预览完成', report);
  app.quit();
}

/**
 * 形态实验对比板：强制 1x 设备像素，页面里的 117px 球体在 PNG 中就是 117px。
 * 只做静态对比，不改产品默认外观。
 */
async function runMolingLab() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling-forms')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling-forms');
  fs.mkdirSync(outDir, { recursive: true });

  const forms = [
    { id: 'sphere', code: '对照', title: '现有球体', note: '旋转对称，剪影是一个黑圆' },
    { id: 'drop', code: 'A', title: '水滴 · 悬挂', note: '下腹饱满、上颈收窄，重心低' },
    { id: 'dropDown', code: 'B', title: '水滴 · 下收', note: '上圆下收，重心偏高，作对照' },
    { id: 'crescent', code: 'C', title: '月牙咬口', note: '月牙抱球，负形缺口是记忆点' },
    { id: 'inkfoot', code: 'D', title: '墨核外露', note: '球底伸出一小截墨足' }
  ];

  // 一次只挂一个 WebGL 实例，逐张渲染后拼板；避免多上下文互相挤占显存
  const win = new BrowserWindow({
    width: 220,
    height: 220,
    show: false,
    backgroundColor: '#e7e3db',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  win.setContentSize(220, 220);
  win.showInactive();
  for (const item of forms) {
    for (const silhouette of [true, false]) {
      await win.loadFile(path.join(__dirname, '../renderer/molab.html'), {
        query: { form: item.id, silhouette: silhouette ? '1' : '0' }
      });
      let ready = false;
      for (let i = 0; i < 50 && !ready; i += 1) {
        ready = await win.webContents
          .executeJavaScript('Boolean(window.__molabReady)')
          .catch(() => false);
        if (!ready) await delay(100);
      }
      await delay(180);
      const image = await win.webContents.capturePage({ x: 20, y: 20, width: 180, height: 180 });
      fs.writeFileSync(
        path.join(outDir, `form-${item.id}-${silhouette ? 'silhouette' : 'material'}.png`),
        image.toPNG()
      );
    }
  }

  const css = `
    *{box-sizing:border-box} html,body{margin:0}
    body{color:#21313a;background:
      radial-gradient(900px 460px at 18% 0%, rgba(255,252,242,.92), rgba(255,252,242,0) 70%),
      linear-gradient(180deg,#ece8e0,#e3e0d8);
      font-family:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow:hidden;
      padding:22px 28px 18px}
    header{display:flex;align-items:flex-end;justify-content:space-between;padding:0 2px 12px}
    h1{margin:0;font-size:24px;font-weight:650;letter-spacing:.02em}
    header p{margin:6px 0 0;font-size:12px;color:#647277}
    header p b{margin-left:9px;padding:2px 7px;border-radius:99px;color:#7a5c2c;
      background:rgba(210,174,112,.18);font-weight:600}
    .note{font-size:11px;color:#7b878a;padding-bottom:3px}
    .grid{display:grid;grid-template-columns:repeat(5,1fr);gap:12px}
    .cell{padding:8px;border:1px solid rgba(34,54,58,.12);border-radius:14px;
      background:linear-gradient(180deg,rgba(250,248,242,.97),rgba(244,241,233,.97));
      box-shadow:0 1px 0 rgba(255,255,255,.7) inset,0 8px 22px rgba(46,52,48,.06)}
    .cell img{display:block;width:180px;height:180px;border-radius:9px;background:#e6e2da;margin:0 auto}
    .cell-top{display:flex;align-items:center;gap:7px;height:20px;padding:0 2px}
    .code{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:17px;
      padding:0 6px;border-radius:6px;background:rgba(32,58,62,.1);font-size:10px;font-weight:700;
      color:#2d4a43;letter-spacing:.04em}
    .name{font-size:11px;color:#5f6d71}
    .cell-note{height:24px;padding:3px 2px 0;font-size:9.5px;line-height:1.35;color:#859094}
    .board{display:grid;grid-template-columns:64px repeat(5,1fr);gap:10px 12px;align-items:start}
    .rowhead{display:flex;flex-direction:column;align-items:center;justify-content:center;
      height:240px;border-radius:12px;background:rgba(32,58,62,.055);font-size:12px;
      writing-mode:vertical-rl;letter-spacing:.12em;color:#526266}
    .rowhead small{font-size:9px;color:#8b979a;margin-top:5px;letter-spacing:.05em}
    footer{padding:11px 2px 0;font-size:9.5px;color:#8a9598}`;
  const page = (title: string, subtitle: string, body: string, height: number) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8" /><style>${css}
  body{width:1180px;height:${height}px}
</style></head><body>
  <header><div><h1>${title}</h1><p>${subtitle}</p></div><div class="note">117px · 1×</div></header>
  ${body}
  <footer>图形按最大边归一到 117px；1× 输出，未用放大图掩盖细节。</footer>
</body></html>`;
  const shot = (name: string) => `<img src="${name}" width="180" height="180" alt="" />`;
  const silhouettePage = page(
    '先只看剪影',
    'A–D 暂不标注含义 · 只判断 117px 下能不能读出形态<b>对照在最左</b>',
    `<div class="grid">${forms
      .map(
        (item) => `<section class="cell">
          <div class="cell-top"><span class="code">${item.code}</span></div>
          ${shot(`form-${item.id}-silhouette.png`)}
          <div class="cell-note">117px 原尺寸</div>
        </section>`
      )
      .join('')}</div>`,
    360
  );
  const materialPage = page(
    '带材质与光',
    '同一批形态 · 117px · 眼睛与光晕暂沿用当前球体版本',
    `<div class="grid">${forms
      .map(
        (item) => `<section class="cell">
          <div class="cell-top"><span class="code">${item.code}</span><span class="name">${item.title}</span></div>
          ${shot(`form-${item.id}-material.png`)}
          <div class="cell-note">${item.note}</div>
        </section>`
      )
      .join('')}</div>`,
    370
  );
  const boardCells = (kind: 'silhouette' | 'material') =>
    forms
      .map(
        (item) => `<section class="cell">
          <div class="cell-top"><span class="code">${item.code}</span>${
            kind === 'material' ? `<span class="name">${item.title}</span>` : ''
          }</div>
          ${shot(`form-${item.id}-${kind}.png`)}
          <div class="cell-note">${kind === 'material' ? item.note : '117px 原尺寸'}</div>
        </section>`
      )
      .join('');
  const boardPage = page(
    '墨墨形态 · 剪影与材质并排',
    '先看剪影能不能认出来，再看材质是否撑得住<b>未改产品默认</b>',
    `<div class="board">
      <div class="rowhead">纯黑剪影<small>117px</small></div>
      ${boardCells('silhouette')}
      <div class="rowhead">材质与光<small>117px</small></div>
      ${boardCells('material')}
    </div>`,
    630
  );

  const renderPage = async (name: string, html: string, width: number, height: number, file: string) => {
    const target = path.join(outDir, name);
    fs.writeFileSync(target, html, 'utf8');
    await win.loadFile(target);
    win.setContentSize(width, height);
    await delay(550);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, file), image.toPNG());
  };
  await renderPage('silhouettes.html', silhouettePage, 1180, 360, '01-silhouettes-117px.png');
  await renderPage('material.html', materialPage, 1180, 370, '02-material-117px.png');
  await renderPage('board.html', boardPage, 1180, 630, '03-board-117px.png');
  log('moling-lab', '形态对比板已导出', {
    dir: outDir,
    forms: forms.length,
    files: ['01-silhouettes-117px.png', '02-material-117px.png', '03-board-117px.png']
  });
  app.quit();
}

/** 九种表情在 117px 下的 1x 辨认板 */
async function runMolingExpressions() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling-expressions')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling-expressions');
  fs.mkdirSync(outDir, { recursive: true });

  const win = new BrowserWindow({
    width: 220,
    height: 220,
    show: false,
    backgroundColor: '#e7e3db',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  win.setContentSize(220, 220);
  win.showInactive();

  const items = [
    { id: 'idle', title: '待机', note: '平静细弧，重心略上提' },
    { id: 'listening', title: '倾听', note: '眼睛睁开，中心一点实心' },
    { id: 'thinking', title: '思考', note: '一高一低，视线向上' },
    { id: 'answering', title: '回答', note: '更亮、轻微张合' },
    { id: 'error', title: '出错', note: '外眼角下垂，墨雾压暗' },
    { id: 'sleeping', title: '睡着', note: '闭成线，下沉慢呼吸' },
    { id: 'happy', title: '开心', note: '弯月向上，星点更亮' },
    { id: 'surprised', title: '惊讶', note: '圆环眼，墨雾翻涌' },
    { id: 'confused', title: '困惑', note: '左右眼不一致' }
  ];
  for (const item of items) {
    await win.loadFile(path.join(__dirname, '../renderer/molab.html'), {
      query: { expression: item.id }
    });
    let ready = false;
    for (let i = 0; i < 50 && !ready; i += 1) {
      ready = await win.webContents
        .executeJavaScript('Boolean(window.__molabReady)')
        .catch(() => false);
      if (!ready) await delay(100);
    }
    await delay(160);
    const image = await win.webContents.capturePage({ x: 20, y: 20, width: 180, height: 180 });
    fs.writeFileSync(path.join(outDir, `expr-${item.id}.png`), image.toPNG());
  }

  const cards = items
    .map(
      (item) => `<section class="cell">
        <img src="expr-${item.id}.png" width="180" height="180" alt="" />
        <div class="meta"><b>${item.title}</b><span>${item.note}</span><em>${item.id}</em></div>
      </section>`
    )
    .join('');
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8" /><style>
  *{box-sizing:border-box} html,body{margin:0}
  body{width:1180px;height:860px;padding:22px 28px 16px;color:#21313a;background:
    radial-gradient(900px 460px at 18% 0%, rgba(255,252,242,.92), rgba(255,252,242,0) 70%),
    linear-gradient(180deg,#ece8e0,#e3e0d8);
    font-family:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
  header{padding:0 2px 12px}
  h1{margin:0;font-size:24px;font-weight:650;letter-spacing:.02em}
  header p{margin:6px 0 0;font-size:12px;color:#647277}
  header p b{margin-left:9px;padding:2px 7px;border-radius:99px;color:#7a5c2c;
    background:rgba(210,174,112,.18);font-weight:600}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
  .cell{display:flex;gap:12px;align-items:center;padding:10px;border:1px solid rgba(34,54,58,.12);
    border-radius:14px;background:linear-gradient(180deg,rgba(250,248,242,.97),rgba(244,241,233,.97));
    box-shadow:0 1px 0 rgba(255,255,255,.7) inset,0 8px 22px rgba(46,52,48,.06)}
  .cell img{display:block;width:180px;height:180px;border-radius:9px;background:#e6e2da}
  .meta{display:flex;flex-direction:column;gap:4px;min-width:0}
  .meta b{font-size:14px}
  .meta span{font-size:10.5px;line-height:1.45;color:#7b878a}
  .meta em{font-style:normal;font-size:9px;color:#a0aaad;letter-spacing:.06em}
  footer{padding:10px 2px 0;font-size:9.5px;color:#8a9598}
</style></head><body>
  <header><h1>墨墨 · 九种表情在 117px 下的辨认</h1>
    <p>全部 1× 实际尺寸 · 只看眼形与球内墨雾，不加道具<b>未改产品默认</b></p></header>
  <div class="grid">${cards}</div>
  <footer>球体 117px；图像 180×180 为舞台留白，未放大。九种表情同时受眼形、高光与墨雾/星点影响。</footer>
</body></html>`;
  const file = path.join(outDir, '9-expressions-117px.html');
  fs.writeFileSync(file, html, 'utf8');
  await win.loadFile(file);
  win.setContentSize(1180, 860);
  await delay(600);
  const board = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, '9-expressions-117px.png'), board.toPNG());
  log('moling-expressions', '九种表情辨认板已导出', { dir: outDir });
  app.quit();
}

/**
 * 墨墨交互与月夜玻璃 UI 自检：
 * 贴左边缘展开不跳位、悬停反馈、双击只开一次、面板/笔记/AI/气泡截图、设置页形象切换。
 */
async function runMolingUiDemo() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling-ui')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling-ui');
  fs.mkdirSync(outDir, { recursive: true });
  const overlayWin = getOverlay();
  if (!overlayWin || overlayWin.isDestroyed()) {
    log('moling-ui', '桌宠窗口不可用');
    app.quit();
    return;
  }

  getWorkbench()?.hide();
  overlayWin.setContentProtection(false);
  setPetAppearance('moling');
  setPetMolingTheme('moon');
  setOverlayAppearance('moling');
  setPetSpeechMode('quiet');
  refreshTrayMenu(broadcast);
  broadcast();
  overlayWin.showInactive();
  await overlayWin.webContents.insertCSS('.pet-dot, .pet-mute { display: none !important; }');

  const petScreenRect = () =>
    overlayWin.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('.pet-body');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: window.screenX + r.left, y: window.screenY + r.top, width: r.width, height: r.height };
      })()`
    ) as Promise<{ x: number; y: number; width: number; height: number } | null>;

  const area = screen.getPrimaryDisplay().workArea;
  const report: Record<string, unknown> = { at: new Date().toISOString(), shots: {} as Record<string, string> };
  const shots = report.shots as Record<string, string>;

  // 1) 贴左边缘展开：角色屏幕位置必须不变
  overlayWin.setBounds({ x: area.x, y: area.y + 180, width: 218, height: 310 });
  await delay(1200);
  const before = await petScreenRect();
  await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  await delay(1100);
  const after = await petScreenRect();
  const expandedBounds = overlayWin.getBounds();
  report.leftEdge = {
    before,
    after,
    delta: before && after ? { x: after.x - before.x, y: after.y - before.y } : null,
    side: getPetSide(),
    expandedBounds
  };
  shots.panelLeftEdge = await captureWindowTo(overlayWin, path.join(outDir, '10-panel-left-edge.png'));
  await overlayWin.webContents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'"
  );
  await delay(1000);

  // 2) 悬停：轻微亮度/光晕/上浮，截图对比与控制器状态
  overlayWin.setBounds({ x: area.x + 420, y: area.y + 200, width: 218, height: 310 });
  await delay(900);
  const stageRect = async () => {
    const rect = (await overlayWin.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('.moling-stage');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      })()`
    )) as { x: number; y: number; width: number; height: number } | null;
    return rect || { x: 20, y: 112, width: 180, height: 180 };
  };
  const captureStage = async (file: string) => {
    const image = await overlayWin.webContents.capturePage(await stageRect());
    const target = path.join(outDir, file);
    fs.writeFileSync(target, image.toPNG());
    return target;
  };
  shots.hoverIdle = await captureStage('20-hover-idle.png');
  const hoverProbe = await overlayWin.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelector('.pet-body');
      if (!el) return 'missing';
      const r = el.getBoundingClientRect();
      window.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true,
        clientX: r.left + r.width * 0.78,
        clientY: r.top + r.height * 0.30,
        screenX: window.screenX + r.left + r.width * 0.78,
        screenY: window.screenY + r.top + r.height * 0.30
      }));
      return 'hover';
    })()`
  );
  await delay(500);
  shots.hoverOn = await captureStage('21-hover-on.png');
  report.hover = {
    probe: hoverProbe,
    className: await overlayWin.webContents.executeJavaScript(
      "document.querySelector('.pet-body')?.className || ''"
    )
  };

  // 3) 双击/快速连点：只展开一次，不出现重复面板或虚影
  await overlayWin.webContents.executeJavaScript(
    "window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 2, clientY: 2, screenX: window.screenX + 2, screenY: window.screenY + 2 })); 'ok'"
  );
  await delay(300);
  await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  await delay(80);
  await overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  await delay(1100);
  const doubleProbe = await overlayWin.webContents.executeJavaScript(
    `(() => {
      const panels = document.querySelectorAll('.pet-panel');
      const canvas = document.querySelector('.moling-stage canvas');
      return { panels: panels.length, canvas: Boolean(canvas), width: canvas ? canvas.width : 0 };
    })()`
  );
  report.doubleClick = doubleProbe;
  shots.doubleClick = await captureWindowTo(overlayWin, path.join(outDir, '30-double-click.png'));
  await overlayWin.webContents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'"
  );
  await delay(900);

  // 4) 三个悬浮窗页面 + 气泡
  const noteWin = await showFloatWindow('note');
  await delay(900);
  shots.floatNote = await captureWindowTo(noteWin, path.join(outDir, '40-float-note.png'));
  hideFloatWindow('note');
  await delay(300);
  const aiWin = await showFloatWindow('ai');
  await delay(900);
  shots.floatAi = await captureWindowTo(aiWin, path.join(outDir, '41-float-ai.png'));
  hideFloatWindow('ai');
  await delay(300);

  const bubble = await showBubbleNow({
    text: '这一段先记下重点，晚点我们再用三句话过一遍。',
    kind: 'chatter',
    branch: 'verify',
    ttl: 60000
  });
  await delay(800);
  const bubbleWin = getBubbleWindow();
  if (bubbleWin && !bubbleWin.isDestroyed()) {
    shots.bubble = await captureWindowTo(bubbleWin, path.join(outDir, '42-bubble.png'));
  }
  report.bubble = bubble;
  closeBubble('hidden');

  // 5) 设置页切换形象：点击「旧版形象」→ 桌宠切到青蛙，再切回墨墨
  const wb = getWorkbench();
  if (wb && !wb.isDestroyed()) {
    wb.setContentProtection(false);
    wb.show();
    await delay(600);
    await wb.webContents.executeJavaScript("window.location.hash = '#/settings'; 'ok'");
    await delay(1000);
    shots.settings = await captureWindowTo(wb, path.join(outDir, '50-settings-appearance.png'));
    const clickAppearance = (label: string) =>
      wb.webContents.executeJavaScript(
        `(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes(${JSON.stringify(label)}));
          if (!btn) return 'missing';
          btn.click();
          return 'clicked';
        })()`
      );
    const clickFrog = await clickAppearance('旧版形象');
    await delay(900);
    shots.settingsFrog = await captureWindowTo(wb, path.join(outDir, '51-settings-frog.png'));
    shots.overlayFrog = await captureWindowTo(overlayWin, path.join(outDir, '52-overlay-frog.png'));
    const frogState = await overlayWin.webContents.executeJavaScript(
      `(() => ({ moling: Boolean(document.querySelector('.moling-stage')), frog: Boolean(document.querySelector('.p3d, .pet-img')) }))()`
    );
    const clickMoling = await clickAppearance('墨墨 3D');
    await delay(1200);
    shots.settingsMoling = await captureWindowTo(wb, path.join(outDir, '53-settings-moling.png'));
    const molingState = await overlayWin.webContents.executeJavaScript(
      `(() => ({ moling: Boolean(document.querySelector('.moling-stage')), frog: Boolean(document.querySelector('.p3d, .pet-img')) }))()`
    );
    report.appearanceSwitch = { clickFrog, frogState, clickMoling, molingState, saved: getPetSettings().appearance };
    wb.hide();
  }

  fs.writeFileSync(path.join(outDir, 'demo.json'), JSON.stringify(report, null, 2));
  log('moling-ui', '墨墨交互与月夜 UI 自检完成', report);
  app.quit();
}

/**
 * 墨墨交互实机录屏：悬停、单击、双击、快速连点、贴左边缘展开。
 * 直接抓桌面区域（含工作台背景与置顶透明窗），保留真实窗口移动与面板展开过程。
 */
async function runMolingInteractionVideo() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling-interaction')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling-interaction');
  fs.mkdirSync(outDir, { recursive: true });
  const ffmpegPath =
    process.env.CC_FFMPEG || path.join(os.homedir(), '.cache', 'cc-tools', 'ffmpeg.exe');
  if (!fs.existsSync(ffmpegPath)) {
    log('moling-video', '缺少 ffmpeg', { ffmpegPath });
    app.quit();
    return;
  }

  const overlayWin = getOverlay();
  const wb = getWorkbench();
  if (!overlayWin || overlayWin.isDestroyed()) {
    log('moling-video', '桌宠窗口不可用');
    app.quit();
    return;
  }

  setPetAppearance('moling');
  setPetMolingTheme('moon');
  setOverlayAppearance('moling');
  setPetSpeechMode('quiet');
  refreshTrayMenu(broadcast);
  broadcast();
  if (wb && !wb.isDestroyed()) {
    wb.setContentProtection(false);
    wb.setBounds({ x: 0, y: 0, width: 1024, height: 660 });
    wb.show();
    await wb.webContents.executeJavaScript("window.location.hash = '#/'; 'ok'").catch(() => undefined);
  }
  overlayWin.setContentProtection(false);
  overlayWin.showInactive();
  overlayWin.moveTop();
  await overlayWin.webContents.insertCSS(
    '.pet-dot{display:none!important}.pet-mute{display:none!important}'
  );
  await delay(1600);

  const display = screen.getPrimaryDisplay();
  const scale = display.scaleFactor || 1;
  const region = { x: 0, y: 0, width: 1000, height: 660 };
  const videoFile = path.join(outDir, 'moling-interactions.mp4');
  // 先摆到左边缘再开录，视频从贴边待机开始
  overlayWin.setBounds({ x: region.x, y: region.y + 180, width: 218, height: 310 });
  await delay(500);
  // gdigrab 实时抓桌面：窗口移动、面板展开与悬停都按真实节奏录制
  const recorder = spawn(
    ffmpegPath,
    [
      '-y',
      '-f',
      'gdigrab',
      '-framerate',
      '15',
      '-offset_x',
      String(Math.round(region.x * scale)),
      '-offset_y',
      String(Math.round(region.y * scale)),
      '-video_size',
      `${Math.round(region.width * scale)}x${Math.round(region.height * scale)}`,
      '-i',
      'desktop',
      '-t',
      '30',
      '-vf',
      'scale=1000:660:flags=lanczos,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-movflags',
      '+faststart',
      videoFile
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] }
  );
  const recorderDone = new Promise<void>((resolve) => {
    recorder.on('exit', () => resolve());
    recorder.on('error', () => resolve());
  });
  await delay(900);

  const movePet = async (x: number, y: number) => {
    overlayWin.setBounds({ x, y, width: 218, height: 310 });
    await delay(500);
  };
  const hoverPet = async (on: boolean) =>
    overlayWin.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('.pet-body');
        if (!el) return 'missing';
        const r = el.getBoundingClientRect();
        const x = ${on} ? r.left + r.width * 0.78 : 3;
        const y = ${on} ? r.top + r.height * 0.32 : 3;
        window.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true,
          clientX: x,
          clientY: y,
          screenX: window.screenX + x,
          screenY: window.screenY + y
        }));
        return 'ok';
      })()`
    );
  const clickPet = () => overlayWin.webContents.executeJavaScript(CLICK_PET_JS);
  const closePanel = async () => {
    await overlayWin.webContents.executeJavaScript(
      "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'ok'"
    );
    await delay(850);
  };

  // 贴左边缘：悬停 → 单击展开（角色屏幕位置不变）
  await delay(900);
  await hoverPet(true);
  await delay(1300);
  await hoverPet(false);
  await delay(700);
  await clickPet();
  await delay(1900);
  await closePanel();

  // 屏幕中部：双击只展开一次
  await movePet(360, 200);
  await delay(600);
  await clickPet();
  await delay(70);
  await clickPet();
  await delay(1600);
  await closePanel();

  // 快速四连点：仍然只开一次，不出现重复面板/虚影
  await delay(400);
  for (let i = 0; i < 4; i += 1) {
    await clickPet();
    await delay(55);
  }
  await delay(1700);
  await closePanel();
  await delay(600);

  await delay(400);
  try {
    recorder.stdin?.write('q');
  } catch {
    recorder.kill();
  }
  await recorderDone;
  const ok = fs.existsSync(videoFile);
  log('moling-video', '墨墨交互实机录屏完成', { video: videoFile, ok });
  app.quit();
}

async function runMolingVideo() {
  const repoRoot = app.getAppPath();
  const outDir = repoRoot.includes('app.asar')
    ? path.join(app.getPath('userData'), 'verify', 'moling', 'video')
    : path.join(repoRoot, '..', '..', 'work', 'verify', 'moling', 'video');
  fs.mkdirSync(outDir, { recursive: true });
  const overlayWin = getOverlay();
  if (!overlayWin || overlayWin.isDestroyed()) {
    log('moling-video', '桌宠窗口不可用');
    app.quit();
    return;
  }
  const ffmpegPath =
    process.env.CC_FFMPEG || path.join(os.homedir(), '.cache', 'cc-tools', 'ffmpeg.exe');
  if (!fs.existsSync(ffmpegPath)) {
    log('moling-video', '缺少 ffmpeg', { ffmpegPath });
    app.quit();
    return;
  }

  getWorkbench()?.hide();
  // 录屏要能看见桌宠：演示进程临时关闭采集排除
  overlayWin.setContentProtection(false);
  setPetAppearance('moling');
  setOverlayAppearance('moling');
  broadcast();

  const display = screen.getPrimaryDisplay();
  const scale = display.scaleFactor || 1;
  const area = display.workArea;
  const winX = Math.round(area.x + 320);
  const winY = Math.round(area.y + 220);

  // 窗口内容逐帧采集：桌面可能被其他置顶窗口遮挡，但桌宠自身的渲染像素始终可取。
  // 录制期间给页面铺中性摄影棚底，帧图直接是成品背景。
  overlayWin.setBounds({ x: winX, y: winY, width: 318, height: 360 });
  overlayWin.showInactive();
  overlayWin.moveTop();
  broadcast();
  overlayWin.webContents
    .insertCSS(
      '.pet-dot{display:none!important}.pet-mute{display:none!important}' +
        'html,body,#root{background:#e9e5dd!important}'
    )
    .catch(() => undefined);
  await delay(2400);

  // 确定性逐帧采集：本机渲染一帧约 150–200ms，实时录制只能拿到个位数帧率；
  // 改为「手动推进一帧 → 截图」，按 24fps 编码，动作顺滑且时长可控。
  const frameRate = 24;
  const dtMs = 1000 / frameRate;
  const framesDir = path.join(outDir, 'frames');
  try {
    fs.rmSync(framesDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  } catch {
    /* 上一轮缓存未清干净也不影响本轮编号覆盖 */
  }
  fs.mkdirSync(framesDir, { recursive: true });
  const videoFile = path.join(outDir, 'moling-expressions-actions.mp4');
  const ffmpegLogFile = path.join(outDir, 'ffmpeg.log');
  const captureStartedAt = Date.now();
  await overlayWin.webContents
    .executeJavaScript('window.__moling && window.__moling.pause(true)')
    .catch(() => false);

  // 16s：待机（含眨眼）→ 倾听 → 思考 → 回答 → 出错 → 睡着 → 开心 → 惊讶 → 困惑 → 待机 + 拖动
  const totalFrames = Math.round(16.0 * frameRate);
  const dragA = Math.round(14.6 * frameRate);
  const dragB = Math.round(15.3 * frameRate);
  const exprTimeline: Array<[number, string]> = [
    [0, 'idle'],
    [3.4, 'listening'],
    [5.0, 'thinking'],
    [6.8, 'answering'],
    [8.6, 'error'],
    [9.8, 'sleeping'],
    [11.2, 'happy'],
    [12.2, 'surprised'],
    [13.4, 'confused'],
    [14.4, 'idle']
  ];
  const exprFrames = new Map<number, string>();
  for (const [at, name] of exprTimeline) {
    exprFrames.set(Math.round(at * frameRate), name);
  }
  let result = 'ok';
  let frameCount = 0;
  for (let f = 0; f < totalFrames; f += 1) {
    const acts: string[] = [];
    const expr = exprFrames.get(f);
    if (expr) acts.push(`api.setExpression('${expr}');`);
    if (f === dragA) acts.push('api.press(109, 201);');
    if (f > dragA && f < dragB) acts.push('api.drag(4.8, 3.2);');
    if (f === dragB) acts.push('api.dragEnd();');
    const script = `(() => {
      const api = window.__moling;
      if (!api) return 'missing-api';
      ${acts.join(' ')}
      api.step(${dtMs.toFixed(4)});
      return 'ok';
    })()`;
    const step = await overlayWin.webContents.executeJavaScript(script).catch(() => 'error');
    if (step === 'missing-api') {
      result = 'missing-api';
      break;
    }
    const image = await overlayWin.webContents.capturePage({
      x: 20,
      y: 112,
      width: 180,
      height: 180
    });
    fs.writeFileSync(
      path.join(framesDir, `${String(frameCount).padStart(5, '0')}.jpg`),
      image.toJPEG(93)
    );
    frameCount += 1;
  }
  const wallSec = Math.max(0.5, (Date.now() - captureStartedAt) / 1000);
  const durationSec = Math.round((frameCount / frameRate) * 10) / 10;

  const ffArgs = [
    '-hide_banner',
    '-y',
    '-framerate',
    String(frameRate),
    '-i',
    path.join(framesDir, '%05d.jpg'),
    '-an',
    '-vf',
    'scale=700:700',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    videoFile
  ];
  const ff = spawn(ffmpegPath, ffArgs, { windowsHide: true });
  let ffLog = '';
  ff.stderr.on('data', (chunk) => {
    ffLog += chunk.toString();
  });
  const ffmpegExit = await new Promise<number>((resolve) => ff.on('close', (code) => resolve(code ?? -1)));
  fs.writeFileSync(ffmpegLogFile, ffLog);

  // 抽帧做人工复核：每种表情一帧 + 交互
  const posterTimes: Array<[number, string]> = [
    [1.2, '00-idle.jpg'],
    [2.52, '00b-blink.jpg'],
    [4.0, '01-listening.jpg'],
    [5.9, '02-thinking.jpg'],
    [7.9, '03-answering.jpg'],
    [9.0, '04-error.jpg'],
    [10.5, '05-sleeping.jpg'],
    [11.8, '06-happy.jpg'],
    [12.6, '07-surprised.jpg'],
    [13.8, '08-confused.jpg'],
    [15.2, '09-drag.jpg']
  ];
  for (const [at, name] of posterTimes) {
    await new Promise<void>((resolve) => {
      const poster = spawn(
        ffmpegPath,
        ['-hide_banner', '-y', '-ss', String(at), '-i', videoFile, '-frames:v', '1', '-q:v', '2', path.join(outDir, name)],
        { windowsHide: true }
      );
      poster.on('close', () => resolve());
    });
  }

  const tail = ffLog.trim().split(/\r?\n/).slice(-3);
  const report = {
    at: new Date().toISOString(),
    video: videoFile,
    result,
    timelineMs: Math.round(durationSec * 1000),
    ffmpegExit,
    display: {
      size: display.size,
      scaleFactor: display.scaleFactor,
      displayFrequency: display.displayFrequency,
      bounds: display.bounds,
      workArea: display.workArea
    },
    region: {
      x: 20,
      y: 112,
      width: 180,
      height: 180,
      pixelWidth: Math.round(180 * scale),
      pixelHeight: Math.round(180 * scale)
    },
    petCssSize: 117,
    petPhysicalSize: Math.round(117 * scale),
    recordingFps: frameRate,
    frames: frameCount,
    wallSec: Math.round(wallSec * 10) / 10,
    durationSec,
    ffmpegTail: tail,
    notes: [
      '确定性逐帧录制：脚本每帧推进 1/24s 后截图，不依赖本机实时渲染帧率',
      '舞台 180×180 CSS（球体 117px + 光晕），按 DPR 取真实渲染像素',
      '录制时页面铺中性摄影棚底，帧图直接合成为成品背景',
      '点击/拖动直接驱动 Moling 控制器，避免面板展开改变窗口位置'
    ]
  };
  fs.writeFileSync(path.join(outDir, 'recording.json'), JSON.stringify(report, null, 2));
  log('moling-video', '墨墨实机录制完成', report);
  try {
    fs.rmSync(framesDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  } catch (err) {
    log('moling-video', '清理逐帧缓存失败（可忽略）', { message: String(err) });
  }
  setTimeout(() => app.quit(), 500);
}

const isSmoke = process.argv.includes('--smoke');
const isPetDemo = process.argv.includes('--pet-demo');
const isMolingDemo = process.argv.includes('--moling-demo');
const isMolingUi = process.argv.includes('--moling-ui');
const isMolingInteraction = process.argv.includes('--moling-interaction-video');
const isMolingLab = process.argv.includes('--moling-lab');
const isMolingExpressions = process.argv.includes('--moling-expressions');
const isMolingVideo = process.argv.includes('--moling-video');
// 对比板要按 1x 输出：117px 球体在 PNG 中就是 117px
if (isMolingLab || isMolingExpressions) app.commandLine.appendSwitch('force-device-scale-factor', '1');
const skinPickArg = process.argv.find((arg) => arg.startsWith('--pet-skin-pick='));
const skinPickId = skinPickArg ? skinPickArg.slice('--pet-skin-pick='.length) : '';
const isPetSettingsCheck = process.argv.includes('--pet-settings-check') || Boolean(skinPickId);
// 自测隔离：显式指定 userData，避免动到真实安装实例的开关与模型目录
if (process.env.CC_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.CC_USER_DATA_DIR));
}
if (
  isSmoke ||
  isPetDemo ||
  isPetSettingsCheck ||
  isMolingDemo ||
  isMolingUi ||
  isMolingInteraction ||
  isMolingLab ||
  isMolingExpressions ||
  isMolingVideo
) {
  // 与可能正在运行的开发实例隔离，避免单实例锁与 Chromium 缓存互相干扰
  // 桌宠相关演示用固定目录，便于第二次启动验证禁言持久化
  const demoDir = isSmoke
    ? path.join(os.tmpdir(), `cc-smoke-${process.pid}`)
    : isMolingVideo
      ? path.join(os.tmpdir(), 'cc-moling-video')
      : isMolingUi
        ? path.join(os.tmpdir(), 'cc-moling-ui')
        : isMolingInteraction
          ? path.join(os.tmpdir(), 'cc-moling-interaction')
          : isMolingLab
            ? path.join(os.tmpdir(), 'cc-moling-lab')
            : isMolingExpressions
              ? path.join(os.tmpdir(), 'cc-moling-expressions')
              : isMolingDemo
              ? path.join(os.tmpdir(), 'cc-moling-demo')
              : path.join(os.tmpdir(), 'cc-pet-demo');
  fs.mkdirSync(demoDir, { recursive: true });
  app.setPath('userData', demoDir);
  // 数据库隔离，避免演示的构造页面污染日常库
  process.env.CC_DATA_DIR = path.join(demoDir, 'data');
}

/* ---------------- 开场动画（splash） ---------------- */

type SplashScheme = 'A' | 'B' | 'C';

/**
 * 三套开场的时长预算（毫秒）：
 * 现在统一使用「白色软件标 + 品牌蓝光环」动画，三套只拉开停驻/退场节奏。
 * 页面本身只按绝对时间推进，主进程只决定“什么时候开始退场”。
 */
const SPLASH_TIMINGS: Record<SplashScheme, { hold: number; exit: number }> = {
  A: { hold: 2150, exit: 480 },
  B: { hold: 2350, exit: 480 },
  C: { hold: 1650, exit: 420 }
};
const SPLASH_MIN_VISIBLE = 1100;
const SPLASH_HARD_EXIT = 4200;
const SPLASH_FORCE_CLOSE = 5200;
/**
 * 冷启动时页面模块首次从磁盘加载可能慢于 900ms。
 * 之前 900ms 就把「还没收到首帧」当成失败直接销毁开场，导致首次打开看不到动画；
 * 改为 2500ms 兜底：正常的 DOM/CSS 动画会远早于此就绪，真正加载失败也不会挂住启动。
 */
const SPLASH_FIRST_FRAME = 2500;
/** 上次退出的 10 分钟内视为热启动 */
const SPLASH_WARM_WINDOW = 10 * 60 * 1000;

interface SplashState {
  launches: number;
  lastExitAt: number;
}

interface SplashRuntime {
  scheme: SplashScheme;
  holdMs: number;
  exitMs: number;
  startedAt: number;
  mainReadyAt: number | null;
  uiReadyAt: number | null;
  firstFrameAt: number | null;
  readySeen: boolean;
  revealRequested: boolean;
  revealedAt: number | null;
  revealTimer: NodeJS.Timeout | null;
  finished: boolean;
  timers: NodeJS.Timeout[];
}

let splashRuntime: SplashRuntime | null = null;
let overlayDeferred = false;
/** 进程内启动参考点，用于无 splash 时的 ui-ready 埋点 */
const splashAppStartedAt = Date.now();

function splashStateFile() {
  return path.join(app.getPath('userData'), 'splash-state.json');
}

function readSplashState(): SplashState {
  try {
    const raw = JSON.parse(fs.readFileSync(splashStateFile(), 'utf8')) as Partial<SplashState>;
    return {
      launches: Number.isFinite(Number(raw?.launches)) ? Math.max(0, Math.floor(Number(raw.launches))) : 0,
      lastExitAt: Number.isFinite(Number(raw?.lastExitAt)) ? Number(raw.lastExitAt) : 0
    };
  } catch {
    return { launches: 0, lastExitAt: 0 };
  }
}

function writeSplashState(state: SplashState) {
  try {
    fs.mkdirSync(path.dirname(splashStateFile()), { recursive: true });
    fs.writeFileSync(splashStateFile(), JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    log('splash', '开场状态写入失败', { message: String(err).slice(0, 200) });
  }
}

/** --splash-scheme=A|B|C|off / CC_SPLASH_SCHEME，显式覆盖方案选择 */
function splashSchemeOverride(): SplashScheme | 'off' | null {
  const arg = process.argv.find((item) => item.startsWith('--splash-scheme='));
  const raw = String(arg ? arg.slice('--splash-scheme='.length) : process.env.CC_SPLASH_SCHEME || '')
    .trim()
    .toUpperCase();
  if (raw === 'OFF' || raw === '0' || raw === 'FALSE') return 'off';
  return raw === 'A' || raw === 'B' || raw === 'C' ? raw : null;
}

/** 低配判定：内存 < 8GB / WebGL2 不可用；CC_LOW_SPEC=1 可强制 */
function isLowSpecMachine() {
  if (process.env.CC_LOW_SPEC === '1') return true;
  // CC_LOW_SPEC=0 可强制使用完整开场（用于验收/录屏）
  if (process.env.CC_LOW_SPEC === '0') return false;
  try {
    if (os.totalmem() < 8 * 1024 * 1024 * 1024) return true;
  } catch {
    /* 读取失败按正常配置处理 */
  }
  try {
    const status = app.getGPUFeatureStatus() as unknown as Record<string, string>;
    if (status?.webgl2 && status.webgl2 !== 'enabled') return true;
  } catch {
    /* 拿不到 GPU 状态时不做额外降级 */
  }
  return false;
}

function splashBackingOverride(): boolean | null {
  const arg = process.argv.find((item) => item.startsWith('--splash-backing='));
  const raw = String(arg ? arg.slice('--splash-backing='.length) : process.env.CC_SPLASH_BACKING || '')
    .trim()
    .toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return null;
}

/** 仅用于“有底盘 vs 透明”的实机对比录制，产品运行不会开启 */
function splashPlateEnabled() {
  const arg = process.argv.find((item) => item.startsWith('--splash-plate='));
  const raw = String(arg ? arg.slice('--splash-plate='.length) : process.env.CC_SPLASH_PLATE || '')
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
}

interface SplashPlan {
  scheme: SplashScheme;
  holdMs: number;
  exitMs: number;
  backing: boolean;
  plate: boolean;
}

/**
 * 启动时决定是否播放、播放哪套：
 * - 关闭设置 / 显式 off → 不播；
 * - 演示与自检模式 → 不播（避免改变既有启动时序）；
 * - 低配 → C；首次启动 → B；10 分钟内再次启动 → C；其余 → A。
 */
function beginSplashPlan(): SplashPlan | null {
  const state = readSplashState();
  writeSplashState({ launches: state.launches + 1, lastExitAt: state.lastExitAt });

  const special =
    isSmoke ||
    isPetDemo ||
    isPetSettingsCheck ||
    isMolingDemo ||
    isMolingUi ||
    isMolingInteraction ||
    isMolingLab ||
    isMolingVideo;
  if (special) return null;

  const override = splashSchemeOverride();
  if (override === 'off') return null;
  const settings = getWorkbenchSettings();
  if (!settings.splashEnabled) return null;

  let scheme: SplashScheme;
  if (override) scheme = override;
  else if (isLowSpecMachine()) scheme = 'C';
  else if (state.launches === 0) scheme = 'B';
  else if (state.lastExitAt > 0 && Date.now() - state.lastExitAt <= SPLASH_WARM_WINDOW) scheme = 'C';
  else scheme = 'A';

  const timing = SPLASH_TIMINGS[scheme];
  return {
    scheme,
    holdMs: timing.hold,
    exitMs: timing.exit,
    backing: splashBackingOverride() ?? settings.splashBacking,
    plate: splashPlateEnabled()
  };
}

function scheduleSplashReveal() {
  const rt = splashRuntime;
  if (!rt || rt.finished || rt.revealRequested) return;
  if (rt.mainReadyAt == null || rt.uiReadyAt == null || rt.firstFrameAt == null) return;
  // 停驻从页面首帧开始算，保证动画不会因为窗口创建/编译耗时被截短
  const holdAt = Math.max(rt.startedAt + SPLASH_MIN_VISIBLE, rt.firstFrameAt + rt.holdMs);
  const delay = Math.max(0, holdAt - Date.now());
  if (rt.revealTimer) {
    clearTimeout(rt.revealTimer);
    rt.revealTimer = null;
  }
  if (delay <= 0) {
    requestSplashReveal('ready');
    return;
  }
  rt.revealTimer = setTimeout(() => {
    rt.revealTimer = null;
    requestSplashReveal('hold-end');
  }, delay);
}

function requestSplashReveal(reason: string) {
  const rt = splashRuntime;
  if (!rt || rt.finished || rt.revealRequested) return;
  rt.revealRequested = true;
  rt.revealedAt = Date.now();
  if (rt.revealTimer) {
    clearTimeout(rt.revealTimer);
    rt.revealTimer = null;
  }

  // 先让工作台骨架出现在透明 splash 下面，再开始化开
  showWorkbenchInactive();
  const win = getSplashWindow();
  if (!win || win.isDestroyed()) {
    finishSplash('no-window');
    return;
  }
  try {
    win.webContents.send('cc:splash.reveal', { exitMs: rt.exitMs });
  } catch (err) {
    log('splash', '开场化开指令发送失败', { message: String(err).slice(0, 160) });
    finishSplash('send-failed');
    return;
  }
  log('splash', 'splash:exit-start', { reason, elapsed: rt.revealedAt - rt.startedAt });

  // 页面没有回报 done 时兜底销毁，绝不把开场拖过 5.2s
  const deadline = Math.min(rt.startedAt + SPLASH_FORCE_CLOSE, rt.revealedAt + rt.exitMs + 900);
  rt.timers.push(setTimeout(() => finishSplash('reveal-timeout'), Math.max(0, deadline - Date.now())));
}

function finishSplash(reason: string) {
  const rt = splashRuntime;
  if (!rt || rt.finished) return;
  rt.finished = true;
  if (rt.revealTimer) {
    clearTimeout(rt.revealTimer);
    rt.revealTimer = null;
  }
  for (const timer of rt.timers) clearTimeout(timer);
  rt.timers = [];

  // 先把工作台显示并激活，再销毁顶层 splash，避免 Windows 把焦点还给之前的窗口
  showWorkbench();
  const workbenchWin = getWorkbench();
  log('splash', 'workbench:after-splash', {
    visible: workbenchWin?.isVisible(),
    focused: workbenchWin?.isFocused(),
    destroyed: workbenchWin?.isDestroyed(),
    bounds: workbenchWin?.getBounds()
  });
  destroySplashWindow();
  const total = Date.now() - rt.startedAt;
  log('splash', 'splash:closed', {
    reason,
    total,
    scheme: rt.scheme,
    mainReadyAt: rt.mainReadyAt == null ? null : rt.mainReadyAt - rt.startedAt,
    uiReadyAt: rt.uiReadyAt == null ? null : rt.uiReadyAt - rt.startedAt,
    revealedAt: rt.revealedAt == null ? null : rt.revealedAt - rt.startedAt,
    readySeen: rt.readySeen
  });
  splashRuntime = null;

  if (overlayDeferred) {
    overlayDeferred = false;
    createOverlay();
  }
  const win = getWorkbench();
  if (win && !win.isDestroyed()) {
    setTimeout(() => {
      if (win.isDestroyed()) return;
      try {
        win.moveTop();
      } catch {
        /* 置前失败忽略 */
      }
      log('splash', 'workbench:after-top', { visible: win.isVisible(), focused: win.isFocused() });
    }, 160);
  }
}

/** 退出 / second-instance 时中止开场，不触碰工作台显示逻辑 */
function abortSplash() {
  const rt = splashRuntime;
  if (!rt) return;
  rt.finished = true;
  if (rt.revealTimer) clearTimeout(rt.revealTimer);
  for (const timer of rt.timers) clearTimeout(timer);
  rt.timers = [];
  splashRuntime = null;
  destroySplashWindow();
}

function startSplash(
  plan: SplashPlan,
  bounds?: { x: number; y: number; width: number; height: number }
) {
  const rt: SplashRuntime = {
    scheme: plan.scheme,
    holdMs: plan.holdMs,
    exitMs: plan.exitMs,
    startedAt: Date.now(),
    mainReadyAt: null,
    uiReadyAt: null,
    firstFrameAt: null,
    readySeen: false,
    revealRequested: false,
    revealedAt: null,
    revealTimer: null,
    finished: false,
    timers: []
  };
  splashRuntime = rt;
  log('splash', 'splash:create', {
    scheme: rt.scheme,
    hold: rt.holdMs,
    exit: rt.exitMs,
    backing: plan.backing,
    plate: plan.plate
  });

  const query: Record<string, string> = {
    scheme: rt.scheme,
    hold: String(rt.holdMs),
    exit: String(rt.exitMs),
    backing: plan.backing ? '1' : '0'
  };
  if (plan.plate) query.plate = '1';

  const win = createSplashWindow(query, () => finishSplash('renderer-gone'), bounds);
  if (!win) {
    finishSplash('create-failed');
    return;
  }

  rt.timers.push(
    setTimeout(() => {
      if (!rt.readySeen) finishSplash('first-frame-timeout');
    }, SPLASH_FIRST_FRAME)
  );
  rt.timers.push(setTimeout(() => requestSplashReveal('hard-limit'), SPLASH_HARD_EXIT));
  rt.timers.push(setTimeout(() => finishSplash('force-close'), SPLASH_FORCE_CLOSE));

  onceWorkbenchReady(() => {
    const current = splashRuntime;
    if (!current || current.finished) return;
    current.mainReadyAt = Date.now();
    log('splash', 'workbench:ready-to-show', { elapsed: current.mainReadyAt - current.startedAt });
    scheduleSplashReveal();
  });
}

function registerSplashIpc() {
  ipcMain.on('cc:workbench.ui-ready', () => {
    const rt = splashRuntime;
    const at = Date.now();
    if (!rt || rt.finished) {
      log('splash', 'workbench:ui-ready', { splash: false, elapsed: at - splashAppStartedAt });
      return;
    }
    if (rt.uiReadyAt != null) return;
    rt.uiReadyAt = at;
    log('splash', 'workbench:ui-ready', { splash: true, elapsed: rt.uiReadyAt - rt.startedAt });
    scheduleSplashReveal();
  });

  ipcMain.on('cc:splash.ready', (_event, info: { reduced?: boolean } | undefined) => {
    const rt = splashRuntime;
    if (!rt || rt.finished || rt.readySeen) return;
    rt.readySeen = true;
    rt.firstFrameAt = Date.now();
    log('splash', 'splash:first-frame', {
      elapsed: rt.firstFrameAt - rt.startedAt,
      reduced: Boolean(info?.reduced)
    });
    // 静态海报 / 降低动效：不必等完整停驻，尽快进入工作台
    if (info?.reduced && !rt.revealRequested) {
      rt.holdMs = Math.min(rt.holdMs, 450);
      rt.exitMs = 220;
    }
    if (rt.revealRequested) {
      // 硬上限/超时先到、页面后注册监听时补发一次化开指令
      const win = getSplashWindow();
      if (win && !win.isDestroyed()) {
        try {
          win.webContents.send('cc:splash.reveal', { exitMs: rt.exitMs });
        } catch {
          /* 窗口已在销毁流程中 */
        }
      }
      return;
    }
    scheduleSplashReveal();
  });

  ipcMain.on('cc:splash.reveal-started', () => {
    const rt = splashRuntime;
    if (!rt) return;
    log('splash', 'splash:exit-anim', { elapsed: Date.now() - rt.startedAt });
  });

  ipcMain.on('cc:splash.done', () => finishSplash('done'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
  if (splashRuntime) finishSplash('second-instance');
  else showWorkbench();
});
}

// 需要持续采集的 ASR/截屏窗口已在各自 webPreferences 单独关闭节流；
// 这里不再全局关闭后台节流，让隐藏的工作台/桌宠窗口真正停下来。

// 统一收紧所有渲染页面的导航边界：禁止新开窗口、webview 与外站跳转
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const allowedNavigation = (url: string) => {
    try {
      if (url === 'about:blank' || url.startsWith('about:srcdoc')) return true;
      const u = new URL(url);
      const dev = process.env['ELECTRON_RENDERER_URL'];
      if (dev) return u.origin === new URL(dev).origin;
      if (u.protocol !== 'file:') return false;
      const rendererRoot = path.resolve(__dirname, '../renderer');
      const filePath = path.resolve(fileURLToPath(u));
      return filePath === rendererRoot || filePath.startsWith(`${rendererRoot}${path.sep}`);
    } catch {
      return false;
    }
  };
  contents.on('will-navigate', (event, url) => {
    if (allowedNavigation(url)) return;
    event.preventDefault();
    log('security', '拦截页面导航', { url: String(url).slice(0, 200) });
  });
  contents.on('will-redirect', (event, url) => {
    if (allowedNavigation(url)) return;
    event.preventDefault();
    log('security', '拦截页面重定向', { url: String(url).slice(0, 200) });
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
    log('security', '拦截 webview 挂载');
  });
});

app.whenReady().then(async () => {
  app.setAppUserModelId('com.xuewa.companion');
  log('app', `${BRAND}启动`, { version: app.getVersion(), electron: process.versions.electron });

  if (skinPickId) {
    const settings = setPetSkin(skinPickId);
    const file = path.join(app.getPath('userData'), 'pet-settings.json');
    const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    console.log(
      JSON.stringify(
        {
          mode: 'pet-skin-pick',
          version: app.getVersion(),
          requested: skinPickId,
          skin: settings.skin,
          userData: app.getPath('userData'),
          raw
        },
        null,
        2
      )
    );
    app.quit();
    return;
  }

  if (isPetSettingsCheck) {
    const settings = getPetSettings();
    const file = path.join(app.getPath('userData'), 'pet-settings.json');
    console.log(
      JSON.stringify(
        {
          mode: 'pet-settings-check',
          version: app.getVersion(),
          userData: app.getPath('userData'),
          muted: settings.muted,
          skin: settings.skin,
          imageStyle: settings.imageStyle,
          raw: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
        },
        null,
        2
      )
    );
    setPetMuted(false);
    app.quit();
    return;
  }

  registerSplashIpc();
  const splashPlan = beginSplashPlan();

  // 先创建工作台（show:false），splash 直接使用它的 bounds：
  // 多显示器 / 不同 DPI 下两者完全重合，不再假设主屏居中。
  const workbenchWin = createWorkbench({ showOnReady: !splashPlan });
  if (splashPlan) {
    overlayDeferred = true;
    startSplash(splashPlan, workbenchWin.getBounds());
  }

  // 按保存的主形象决定桌宠窗口尺寸（墨墨需要更大的透明舞台）
  setOverlayAppearance(getPetSettings().appearance);
  // 桌宠必须晚于开场出现，否则 alwaysOnTop 会压在 splash 上
  if (!splashPlan) createOverlay();
  createTray(broadcast);
  workbenchWin.on('focus', () => broadcast());
  workbenchWin.on('blur', () => broadcast());
  powerMonitor.on('lock-screen', () => setWorkbenchPowerSuspended(true));
  powerMonitor.on('suspend', () => setWorkbenchPowerSuspended(true));
  powerMonitor.on('unlock-screen', () => setWorkbenchPowerSuspended(false));
  powerMonitor.on('resume', () => setWorkbenchPowerSuspended(false));
  registerIpc();
  subscribe(() => {
    syncJobProgress();
    broadcast();
  });

  void startCore();
  captureRunner.start();
  // 桌面客户端采集按需启动；状态切换时刷新托盘提示并广播给工作台
  desktopCapture.setHealthListener(() => {
    refreshTrayMenu(broadcast);
    broadcast();
  });
  desktopCapture.onNearEnd((info) => notifyNearEnd(info));
  desktopCapture.onAuto((event) => {
    if (event.type === 'start') notifyAutoStart(event.title);
    else if (event.type === 'prompt') notifyAutoPrompt(event.title);
    else if (event.type === 'asr-start') notifyAsrStart(event.title);
    else if (event.type === 'model-needed') void askAsrModel(event.title);
    else if (event.type === 'model-disk') notifyModelDisk(event.title);
    else if (event.type === 'asr-silent') notifySimple('已暂停语音转写（10 分钟没有有效语音）');
    else if (event.type === 'auto-idle') notifySimple('已暂停自动记录（10 分钟没有播放）');
    refreshTrayMenu(broadcast);
    broadcast();
  });
  desktopCapture.start();
  startAutoResourceGuard();

  // 自动化策略：授权、五态来源与运行时应用
  initAutomationControl(() => {
    refreshTrayMenu(broadcast);
    broadcast();
  });
  // 语音转写：开关持久化、模型按需下载、状态变化广播给托盘与课程页
  initAsrControl(() => {
    refreshTrayMenu(broadcast);
    broadcast();
  });
  asrService.start();

  // 诊断：CC_MEM_PROFILE=1 时按进程采样内存，输出 JSONL（默认不开启，不影响正常使用）
  startMemoryProfiler({
    windows: () => [
      { role: 'overlay', win: getOverlay() },
      { role: 'workbench', win: getWorkbench() },
      { role: 'bubble', win: getBubbleWindow() },
      { role: 'consent', win: getConsentWindow() },
      { role: 'note', win: getNoteWindow() },
      { role: 'ai', win: getAiWindow() },
      { role: 'asr', win: asrService.getWindow() },
      { role: 'capture', win: captureStream.getWindow() }
    ],
    driver: () => desktopCapture.diagnostics(),
    asr: () => asrService.diagnostics(),
    corePid: () => getCorePid(),
    counters: () => ({ ocr: ocrStats(), probe: getProbeStats() })
  });

  if (isPetDemo) {
    setTimeout(() => {
      void runPetDemo();
    }, 1500);
  } else if (isMolingDemo) {
    setTimeout(() => {
      void runMolingDemo();
    }, 1500);
  } else if (isMolingUi) {
    setTimeout(() => {
      void runMolingUiDemo();
    }, 1500);
  } else if (isMolingInteraction) {
    setTimeout(() => {
      void runMolingInteractionVideo();
    }, 1500);
  } else if (isMolingLab) {
    setTimeout(() => {
      void runMolingLab();
    }, 1500);
  } else if (isMolingExpressions) {
    setTimeout(() => {
      void runMolingExpressions();
    }, 1500);
  } else if (isMolingVideo) {
    setTimeout(() => {
      void runMolingVideo();
    }, 1500);
  } else if (isSmoke) {
    setTimeout(() => {
      void runSmoke();
    }, 1500);
  }
});

app.on('window-all-closed', () => {
  // 常驻托盘：不随窗口关闭退出
});

/**
 * 有序退出：停定时器 → 停采集 → 请求 core 优雅退出（超时强杀）→ 销毁窗口 → 退出。
 * 退出期间 broadcast 直接短路，杜绝在已销毁窗口上发消息导致的 Object has been destroyed。
 */
async function gracefulShutdown(from: string) {
  if (quitStarted) return;
  quitStarted = true;
  markQuitting();
  abortSplash();
  const splashState = readSplashState();
  writeSplashState({ launches: splashState.launches, lastExitAt: Date.now() });
  flushFloatPositions();
  flushFloatSizes();
  log('app', '开始退出', { from });
  if (consentHideTimer) {
    clearTimeout(consentHideTimer);
    consentHideTimer = null;
  }
  unsubscribe();
  try {
    captureRunner.stop();
    desktopCapture.stop();
    asrService.stop();
    log('app', '采集已停止', {
      capture: captureRunner.status(),
      desktop: desktopCapture.status(),
      asr: asrService.status()
    });
  } catch (err) {
    log('app', '停止采集失败', { message: String(err) });
  }
  try {
    await stopCoreClient(2500);
    log('app', '本地服务已退出');
  } catch (err) {
    log('app', '停止本地服务失败', { message: String(err) });
  }
  if (bubbleHideTimer) {
    clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
  }
  activeBubble = null;
  for (const win of [getWorkbench(), getSplashWindow(), getOverlay(), getConsentWindow(), getBubbleWindow(), getNoteWindow(), getAiWindow()]) {
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      /* 已销毁则忽略 */
    }
  }
  shutdownDone = true;
  log('app', '退出完成');
  app.exit(0);
}

app.on('before-quit', (event) => {
  if (shutdownDone) return;
  event.preventDefault();
  void gracefulShutdown('before-quit');
});

// 兜底：主进程未捕获异常只记录，不弹错误框、不中断退出
let uncaughtLogged = 0;
let uncaughtWindowStart = 0;
let uncaughtSuppressed = 0;
function logUncaught(tag: string, message: unknown) {
  const now = Date.now();
  if (now - uncaughtWindowStart > 60_000) {
    uncaughtWindowStart = now;
    if (uncaughtSuppressed > 0) {
      log('uncaught', '同类异常已限流', { suppressed: uncaughtSuppressed });
      uncaughtSuppressed = 0;
    }
    uncaughtLogged = 0;
  }
  uncaughtLogged += 1;
  if (uncaughtLogged > 20) {
    uncaughtSuppressed += 1;
    return;
  }
  log(tag, message);
}
process.on('uncaughtException', (err) => {
  // 管道断开（EPIPE）说明终端已关闭，不是业务异常；大量写入只会放大日志风暴
  if ((err as NodeJS.ErrnoException)?.code === 'EPIPE') return;
  logUncaught('uncaught', { message: String(err?.stack || err).slice(0, 600) });
});
process.on('unhandledRejection', (reason) => {
  if ((reason as NodeJS.ErrnoException)?.code === 'EPIPE') return;
  logUncaught('uncaught', { message: String(reason).slice(0, 600) });
});
