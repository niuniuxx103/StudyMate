import '@cc/ui/tokens.css';
import './styles/overlay.css';
import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import type { KnowledgePoint, Snapshot } from './env';
import { resolveSkin } from './pet-skins';
import { COURSE_NAME_MAX, truncateCourseName } from './course-name';
import { courseTimeReliable } from './course/helpers';
import { formatTime, useSnapshot } from './use-snapshot';
import { ACTIVE_LINES, END_LINES, IDLE_LINES, kpLines, pick } from './pet-chatter';
import { createParticleSystem, type ParticleSystem } from './particles';
import type { MolingExpression, MolingHandle } from './moling/types';
import { BRAND } from '../../shared/brand';
import { FloatResizeGrip } from './float-resize-grip';

type Side = 'left' | 'right';
type SpeechMode = 'silent' | 'quiet' | 'talkative';
type BubbleKind = 'chatter' | 'job' | 'content' | 'meta';
type Bubble = {
  id: string;
  text: string;
  kpId: number | null;
  kind: BubbleKind;
  ttl: number;
  branch: string;
};

type CachedBubble = {
  at: number;
  genMs: number;
  result: {
    ok: boolean;
    kind?: string;
    text?: string;
    kpId?: number;
    startMs?: number;
    endMs?: number;
    code?: string;
    reason?: string;
    review?: unknown;
  };
};

const CONTENT_CACHE_TTL = 15 * 60_000;
const META_CACHE_TTL = 60_000;
const HARD_GAP_MS = 25_000;
/** 话痨听课：目标条数下限、硬上限余量；长课按每分钟 1 条自动上调目标 */
const TALKATIVE_MIN_TARGET = 45;
const TALKATIVE_CAP_HEADROOM = 15;
const TALKATIVE_CAP_FLOOR = 60;
const IDLE_RUN_CAP = 30;
/** 未开课闲聊：首条 30–60s，之后 3–6 分钟一条，每小时最多 10 条 */
const IDLE_FIRST_DELAY_MIN_MS = 30_000;
const IDLE_FIRST_DELAY_MAX_MS = 60_000;
const IDLE_GAP_MIN_MS = 3 * 60_000;
const IDLE_GAP_MAX_MS = 6 * 60_000;
const IDLE_HOUR_CAP = 10;
/** 会话内节奏兜底：按剩余时长把目标条数摊平，避免只靠知识点事件导致一节课说不了几句 */
const PACE_MIN_INTERVAL_MS = 25_000;
const PACE_MAX_INTERVAL_MS = 60_000;

function normalizeText(text: string) {
  return String(text || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
}

function bigrams(text: string) {
  const s = normalizeText(text);
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

function jaccard(a: string, b: string) {
  const sa = bigrams(a);
  const sb = bigrams(b);
  if (!sa.size || !sb.size) return 0;
  let hit = 0;
  for (const item of sa) if (sb.has(item)) hit += 1;
  return hit / (sa.size + sb.size - hit);
}

function clampProbability(value: number) {
  return Math.min(0.95, Math.max(0, value));
}

function pParam(url: string | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('p');
  } catch {
    return null;
  }
}

/** 气泡埋点：只走主进程日志，实测时从 logs/main.log 取证 */
function logBubble(event: string, data: Record<string, unknown>) {
  try {
    window.cc.log(JSON.stringify({ tag: 'pet-bubble', event, at: new Date().toISOString(), ...data }));
  } catch {
    /* 日志失败不影响气泡 */
  }
}

function kpTime(ms: number) {
  return formatTime(Math.max(0, Number(ms || 0)) / 1000);
}

function Overlay() {
  const snapshot = useSnapshot();
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  /** 窗口换位/换尺寸期间隐藏角色，避免旧锚点与新窗口错帧 */
  const [shifting, setShifting] = useState(false);
  const [side, setSide] = useState<Side>('left');
  const [kps, setKps] = useState<KnowledgePoint[]>([]);
  const [focusKp, setFocusKp] = useState<number | null>(null);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);

  const snapRef = useRef<Snapshot | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const petRef = useRef<HTMLDivElement | null>(null);
  const expandedRef = useRef(false);
  const bubbleRef = useRef<Bubble | null>(null);
  const modeRef = useRef<SpeechMode>('quiet');
  const targetRef = useRef(45);
  const drag = useRef({ active: false, dragged: false, sx: 0, sy: 0 });
  const lastHit = useRef(false);
  const lastJobAt = useRef(0);
  const sessionBusyRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particleRef = useRef<ParticleSystem | null>(null);
  const molingStageRef = useRef<HTMLDivElement | null>(null);
  const molingRef = useRef<MolingHandle | null>(null);
  const overlayVisibleRef = useRef(true);
  const [overlayVisible, setOverlayVisible] = useState(true);
  const appearanceRef = useRef<'frog' | 'moling'>('frog');
  const lastDragStep = useRef({ dx: 0, dy: 0 });
  /** 面板开合锁：双击/连点时只认第一次，避免重复展开、重复墨花造成虚影 */
  const panelBusy = useRef(false);
  const panelLock = useRef(0);
  const pendingToggle = useRef(false);
  const settleTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const [molingReady, setMolingReady] = useState(false);
  const hoverRef = useRef(false);
  /** 上次被抚摸动作的时间戳：冷却内不重复播，避免鼠标来回划过时一直蹭 */
  const lastPatAt = useRef(0);
  const prevSessionId = useRef<number | null | undefined>(undefined);
  const rate = useRef({
    startedAt: Date.now(),
    lastAt: 0,
    sessionId: null as number | null,
    sessionCount: 0,
    dismissed: 0,
    kpAt: 0,
    idleAt: Date.now() - 36 * 60 * 1000,
    idleCount: 0,
    total: 0,
    day: new Date().toDateString(),
    lastKpId: null as number | null,
    /** 面板收起时间：60s 内不弹气泡 */
    closedAt: 0,
    /** 已弹过结束气泡的会话 id，每段会话最多 1 条 */
    endShownSessionId: null as number | null
  });
  modeRef.current = snapshot?.pet?.speechMode || 'quiet';
  targetRef.current = Math.max(TALKATIVE_MIN_TARGET, snapshot?.pet?.bubbleTarget ?? TALKATIVE_MIN_TARGET);
  const savedPanelW = snapshot?.pet?.panelWidth ?? 336;
  const savedPanelH = snapshot?.pet?.panelHeight ?? 400;
  /** 面板宽高由内联 CSS 变量控制：拖拽时直接改 DOM，不触发整棵 overlay 重绘 */
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    el.style.setProperty('--pet-panel-w', `${savedPanelW}px`);
    el.style.setProperty('--pet-panel-h', `${savedPanelH}px`);
  }, [savedPanelW, savedPanelH]);

  /** 话痨引擎的会话内状态：忽略计数、预算、去重、缓存、熔断全部按会话重置 */
  const talk = useRef({
    sessionId: null as number | null,
    spoken: 0,
    lastSpokenAt: 0,
    lastInteractionAt: Date.now(),
    ignoreStreak: 0,
    outcomes: [] as boolean[],
    boost: 1,
    downgraded: false,
    spokenKp: new Set<number>(),
    recentTexts: [] as string[],
    lastKpId: null as number | null,
    lastSlide: null as number | null,
    sectionKey: null as string | null,
    idleAt: Date.now(),
    pendingTimer: null as number | null,
    cache: new Map<string, CachedBubble>(),
    failures: 0,
    circuitOpen: false,
    validationDrops: 0,
    prefetched: new Set<number>(),
    startedAt: Date.now(),
    /** 未开课闲聊：下一条时间点、整点窗口计数、本次运行已说条数 */
    nextIdleAt: Date.now() + IDLE_FIRST_DELAY_MIN_MS + Math.random() * (IDLE_FIRST_DELAY_MAX_MS - IDLE_FIRST_DELAY_MIN_MS),
    idleHourAt: Date.now(),
    idleHourCount: 0,
    idleSpoken: 0,
    /** pace 诊断：记录上次被哪一层挡住，避免每 10s 刷屏 */
    paceLogAt: 0,
    paceLogKey: ''
  });

  snapRef.current = snapshot;
  expandedRef.current = expanded;

  const p1 = snapshot?.p1;
  const p2 = snapshot?.p2;
  const page = snapshot?.page;
  const consentState = p1?.consent?.state || 'unknown';
  const courseId = p1?.session?.courseId ?? p1?.course?.id ?? p2?.courseId ?? null;
  const courseTitle = p1?.course?.title || p1?.scene?.title || page?.title || '还没有课程上下文';
  const muted = Boolean(snapshot?.pet?.muted);
  const speechMode: SpeechMode = snapshot?.pet?.speechMode || (muted ? 'silent' : 'quiet');
  const imageStyle = snapshot?.pet?.imageStyle === 'flat' ? 'flat' : 'pseudo3d';
  const appearance: 'frog' | 'moling' = snapshot?.pet?.appearance === 'frog' ? 'frog' : 'moling';
  const molingTheme = snapshot?.pet?.molingTheme === 'pond' ? 'pond' : 'moon';
  const uiTheme = snapshot?.ui?.backgroundTheme ?? 'basic';
  const molingAvatar: 'momo' | 'planet' = snapshot?.pet?.molingAvatar === 'planet' ? 'planet' : 'momo';
  appearanceRef.current = appearance;
  const skin = resolveSkin(snapshot?.pet?.skin);
  const job = snapshot?.pet?.job || null;
  const generating = job?.state === 'running';
  const offline = !snapshot?.coreConnected;
  const hasSession = Boolean(p1?.session);
  const active = hasSession || consentState === 'allowed';
  const idle = !active;
  const paused = !idle && (Boolean(snapshot?.pet?.paused) || !page?.playing);
  const dot = offline ? 'offline' : generating ? 'generating' : idle ? 'idle' : paused ? 'paused' : 'capturing';

  /**
   * 统一抑制判断：静音、面板打开、60s 内刚关过、气泡未消失、扩展未连接、
   * 授权窗待处理、候选课程待授权、工作台聚焦等场景都不弹。
   * 全屏不再抑制（静音是唯一静默状态）。
   */
  function suppressReason(): string | null {
    const s = snapRef.current;
    if (!s) return 'no-snapshot';
    const mode = s.pet?.speechMode || 'quiet';
    if (mode === 'silent') return 'silent';
    if (mode === 'talkative' && !s.pet?.speechConsentAt) return 'no-consent';
    if (expandedRef.current) return 'expanded';
    if (bubbleRef.current) return 'bubble-open';
    if (!s.coreConnected) return 'core-offline';
    // 桌面客户端采集走主进程通道，没有浏览器扩展；只要扩展或桌面通道任一在线即可
    const extensionOnline = (s.clients?.extension || 0) > 0;
    const desktopOnline = (s.clients?.desktop || 0) > 0;
    if (!extensionOnline && !desktopOnline) return 'channel-offline';
    if (s.pet?.job?.state === 'running') return 'job-running';
    if (s.pet?.consentOpen) return 'consent-open';
    // 进入课程后还没完成授权：先别用闲聊打扰（会话结束后 ask 会被撤回，不会一直卡住）
    if (s.p1?.ask && (s.p1?.consent?.state || 'unknown') === 'unknown') return 'consent-pending';
    if (s.windows?.workbenchFocused) return 'workbench-focused';
    if (Date.now() - rate.current.closedAt < 60_000) return 'panel-closed-recent';
    return null;
  }

  /** 门控链条快照：出问题时一次性看清卡在哪一层 */
  function gateSnapshot() {
    const s = snapRef.current;
    return {
      mode: s?.pet?.speechMode || 'quiet',
      consent: Boolean(s?.pet?.speechConsentAt),
      expanded: Boolean(expandedRef.current),
      bubbleOpen: Boolean(bubbleRef.current),
      core: Boolean(s?.coreConnected),
      extClients: Number(s?.clients?.extension) || 0,
      desktopClients: Number(s?.clients?.desktop) || 0,
      job: s?.pet?.job?.state || null,
      consentOpen: Boolean(s?.pet?.consentOpen),
      candidate: Boolean(s?.p1?.scene?.candidate),
      consentState: s?.p1?.consent?.state || 'unknown',
      workbenchFocused: Boolean(s?.windows?.workbenchFocused),
      closedAgoMs: Math.round(Date.now() - rate.current.closedAt),
      sessionId: s?.p1?.session?.id ?? null,
      sessionSource: s?.p1?.session?.source ?? null,
      courseId: s?.p1?.session?.courseId ?? s?.p1?.course?.id ?? null,
      playing: Boolean(s?.page?.playing)
    };
  }


  async function say(
    text: string,
    kind: BubbleKind,
    kpId: number | null = null,
    ttl = 6000,
    branch = 'unknown',
    extra: Record<string, unknown> = {}
  ): Promise<boolean> {
    if (!text) return false;
    // 桌宠隐藏时不再生成/弹出气泡，避免主进程把气泡窗口显示在已隐藏的桌宠旁边
    if (!overlayVisibleRef.current || document.hidden) {
      logBubble('skip', { branch, kind, reason: 'pet-hidden', kpId });
      return false;
    }
    const s = snapRef.current;
    const mode = s?.pet?.speechMode || 'quiet';
    if (mode === 'silent') {
      logBubble('skip', { branch, kind, reason: 'silent', kpId });
      return false;
    }
    const fullscreen = Boolean(s?.page?.fullscreen || s?.page?.playerMode === 'fullscreen');
    const finalTtl = fullscreen ? 4000 : ttl;
    logBubble('show', { branch, kind, text, kpId, ttl: finalTtl, fullscreen, ...extra });
    const res = await window.cc.bubbleShow({ text, kpId, kind, ttl: finalTtl, branch, fullscreen });
    if (!res?.ok) {
      logBubble('skip', { branch, kind, reason: res?.reason || 'show-failed', kpId });
      return false;
    }
    bubbleRef.current = { id: String(res.id), text, kpId, kind, ttl: finalTtl, branch };
    // 气泡出现期间墨墨开口说话：按文字音节开合，比气泡早收口，留一点安静的尾巴
    molingRef.current?.talk?.(true, { text, durationMs: Math.round(finalTtl * 0.82) });
    return true;
  }

  /** 主进程因屏幕钳制给出的角色补偿：保持角色屏幕位置不动 */
  function applyPetOffset(res?: { offsetX?: number; offsetY?: number } | null) {
    const el = petRef.current;
    if (!el) return;
    el.style.setProperty('--pet-dx', `${Number(res?.offsetX) || 0}px`);
    el.style.setProperty('--pet-dy', `${Number(res?.offsetY) || 0}px`);
  }

  /**
   * 同步隐藏角色：直接改内联样式，不等 React 重绘。
   * 主进程收到 petExpand 就会立刻改窗口位置/尺寸，而页面布局要等下一帧才跟着变，
   * 中间那一帧角色还按旧锚点在屏幕上、窗口已经挪走 —— 这就是"虚影/瞬移"的来源。
   * 必须在同一个 JS 任务里先把角色藏掉，再发 IPC。
   */
  function hidePetNow() {
    const el = petRef.current;
    if (el) el.style.opacity = '0';
    // 粒子层是一张铺满整窗的画布：窗口一改尺寸，旧位图要等下一帧才会重画，
    // 中间被窗口拉伸 ⇒ 一整片"虚影"。必须和角色一起同步藏掉。
    const fx = canvasRef.current;
    if (fx) fx.style.opacity = '0';
  }

  function showPetSoon(delay = 70) {
    window.setTimeout(() => {
      const el = petRef.current;
      if (el) el.style.opacity = '';
      const fx = canvasRef.current;
      if (fx) fx.style.opacity = '';
    }, delay);
  }

  /** 立刻恢复可见：清内联 opacity，真正显示由 is-shifting 这个类解除后提交 */
  function revealPetNow() {
    const el = petRef.current;
    if (el) el.style.opacity = '';
    const fx = canvasRef.current;
    if (fx) fx.style.opacity = '';
  }

  function rafOnce() {
    return new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  }

  /** 等 n 个真实提交的帧：负载高时一帧可能迟到上百毫秒，靠 setTimeout 猜时间必然漏帧 */
  async function nextFrames(n = 2) {
    for (let i = 0; i < n; i += 1) await rafOnce();
  }

  /** 角色当前的屏幕坐标（含 CSS 定位与补偿） */
  function petScreenPos(): { x: number; y: number } | null {
    const el = petRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: window.screenX + r.left, y: window.screenY + r.top };
  }

  /**
   * 等角色真正回到原屏幕位置再让它出现。
   * 窗口换尺寸/换位与页面布局不是同一次提交，看网课时采集+OCR 占着 CPU，这一帧可能迟到几百毫秒，
   * 之前用固定 60ms 延时收尾，重负载下会在角色还站在旧锚点时就把显示恢复，看起来就是「瞬移」。
   */
  async function settlePet(expected: { x: number; y: number } | null, tolerance = 6, maxFrames = 6) {
    if (!expected) {
      await nextFrames(2);
      return;
    }
    for (let i = 0; i < maxFrames; i += 1) {
      await rafOnce();
      const now = petScreenPos();
      if (!now) return;
      if (Math.abs(now.x - expected.x) <= tolerance && Math.abs(now.y - expected.y) <= tolerance) {
        await rafOnce(); // 再等一帧，确保这一帧已经真的画到屏幕上
        return;
      }
    }
  }

  async function openPanel(options: { skipExpand?: boolean } = {}) {
    if (expandedRef.current || panelBusy.current) return;
    if (Date.now() < panelLock.current) return;
    panelBusy.current = true;
    panelLock.current = Date.now() + 280;
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (!options.skipExpand) {
      // 点青蛙：AI 让位给重点面板
      void window.cc.floatAiClose();
    }
    if (bubbleRef.current) window.cc.bubbleHide('hidden');
    bubbleRef.current = null;
    const origin = petScreenPos();
    try {
      if (options.skipExpand) {
        setSide(snapRef.current?.pet?.side === 'right' ? 'right' : 'left');
      } else {
        // 顺序很关键：先把角色和粒子层同步藏掉（窗口此刻是空的），再让主进程改窗口，
        // 最后才挂面板。反过来就会出现「窗口已经变了、画面还是旧的」那一帧。
        hidePetNow();
        setShifting(true);
        const res = await window.cc.petExpand(true);
        setSide(res?.side === 'left' ? 'left' : 'right');
        applyPetOffset(res);
      }
      setExpanded(true);
    } catch {
      setSide('left');
      setExpanded(true);
    } finally {
      // 等角色真的回到原来的屏幕位置、并且这一帧已经提交，才让它出现
      await settlePet(origin);
      // 粒子在显示恢复之后再喷，否则整段爆发都被藏在隐身期里
      burstAtPet({ count: 24, speed: 150, life: 400 });
      molingRef.current?.burst('open');
      revealPetNow();
      setShifting(false);
      window.cc.petReveal();
      finishPanelAction();
    }
  }

  /** 面板动作结束后的唯一下沉点：延长冷却 + 最多执行一个排队点击，避免快速点击反复 resize。 */
  function finishPanelAction() {
    panelBusy.current = false;
    panelLock.current = Date.now() + 240;
    if (!pendingToggle.current) return;
    pendingToggle.current = false;
    if (settleTimer.current != null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      if (!panelBusy.current) togglePanel();
    }, 280);
  }

  function closePanel() {
    if (!expandedRef.current || closing || panelBusy.current) return;
    if (Date.now() < panelLock.current) return;
    panelBusy.current = true;
    panelLock.current = Date.now() + 280;
    burstAtPet({ count: 22, speed: 130, life: 360 });
    molingRef.current?.burst('close');
    rate.current.closedAt = Date.now();
    setFocusKp(null);
    logBubble('panel-close', { at: Date.now() });
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      const origin = petScreenPos();
      // 收缩前先把角色和粒子层同步藏掉，并且先卸载面板、等这一帧画完再动窗口。
      // 否则窗口缩小的那几帧里还留着旧面板的位图，会被窗口挤压成一片虚影。
      hidePetNow();
      setShifting(true);
      setExpanded(false);
      setClosing(false);
      void (async () => {
        await nextFrames(2);
        try {
          const res = await window.cc.petExpand(false);
          applyPetOffset(res);
        } catch {
          applyPetOffset(null);
        }
        await settlePet(origin);
        revealPetNow();
        setShifting(false);
        window.cc.petReveal();
        finishPanelAction();
      })();
    }, 170);
  }

  /** 面板内的开始/结束伴学：手动开启不依赖场景判定 */
  async function toggleSession() {
    if (sessionBusyRef.current) return;
    sessionBusyRef.current = true;
    setSessionMsg(null);
    try {
      if (hasSession) {
        await window.cc.endSession();
        setSessionMsg('已结束伴学');
      } else {
        const res = await window.cc.startManualSession();
        const result = res?.result;
        if (result?.ok) {
          setSessionMsg(result.already ? '已经在伴学中' : '已手动开始伴学');
        } else {
          setSessionMsg(result?.error?.message || '开始伴学失败，请稍后重试');
        }
      }
    } catch (error) {
      setSessionMsg(`操作失败：${String(error)}`);
    } finally {
      sessionBusyRef.current = false;
      window.setTimeout(() => setSessionMsg(null), 8000);
    }
  }

  function togglePanel() {
    if (panelBusy.current || closing || Date.now() < panelLock.current) {
      // 动作/转场期间不重置时间轴，只保留一个等待执行的点击
      pendingToggle.current = true;
      return;
    }
    if (expandedRef.current) closePanel();
    else void openPanel();
  }

  useEffect(() => {
    const setParallax = (event: MouseEvent) => {
      const el = petRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(-1, Math.min(1, (event.clientX - (rect.left + rect.width / 2)) / rect.width));
      const ny = Math.max(-1, Math.min(1, (event.clientY - (rect.top + rect.height / 2)) / rect.height));
      el.style.setProperty('--px', nx.toFixed(3));
      el.style.setProperty('--py', ny.toFixed(3));
      molingRef.current?.gaze(nx, -ny);
    };
    const onMove = (event: MouseEvent) => {
      if (drag.current.active) return;
      const el = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
      const hit = Boolean(el && el.closest('.cc-hit'));
      if (hit !== lastHit.current) {
        lastHit.current = hit;
        window.cc.setHit(hit);
      }
      // 悬停只对墨墨生效：很轻的亮度/光晕/上浮，青蛙行为保持原样
      const hovering = hit && appearanceRef.current === 'moling';
      if (hovering !== hoverRef.current) {
        hoverRef.current = hovering;
        setHovered(hovering);
        molingRef.current?.hover(hovering);
        // 被抚摸：指针刚落到墨墨身上时播一次（4s 冷却），拖拽和 job 结果动作期间让位
        if (hovering && !drag.current.active) {
          const now = performance.now();
          if (now - lastPatAt.current > 4000) {
            lastPatAt.current = now;
            molingRef.current?.play?.('pat', 0, { once: true, priority: 1 });
          }
        }
      }
      setParallax(event);
    };
    const resetParallax = () => {
      const el = petRef.current;
      if (!el) return;
      el.style.setProperty('--px', '0');
      el.style.setProperty('--py', '0');
      molingRef.current?.gaze(0, 0);
      if (hoverRef.current) {
        hoverRef.current = false;
        setHovered(false);
        molingRef.current?.hover(false);
      }
    };
    window.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', resetParallax);
    window.addEventListener('blur', resetParallax);
    window.cc.setHit(false);
    return () => {
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', resetParallax);
      window.removeEventListener('blur', resetParallax);
    };
  }, []);

  /** 粒子画布：只在本窗口内绘制，不做全屏粒子层 */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sys = createParticleSystem(canvas);
    particleRef.current = sys;
    const onResize = () => sys.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      sys.dispose();
      particleRef.current = null;
    };
  }, []);

  /** 桌宠窗口隐藏时暂停墨墨渲染循环、释放 3D 资源，显示后重建（win.hide 不保证触发 visibilitychange） */
  useEffect(() => {
    return window.cc.onOverlayVisibility((visible) => {
      overlayVisibleRef.current = visible;
      setOverlayVisible(visible);
      molingRef.current?.pause(!visible);
    });
  }, []);

  /** 墨墨 3D 舞台：懒加载，切回青蛙或桌宠隐藏时完整释放 */
  useEffect(() => {
    if (appearance !== 'moling') return;
    if (!overlayVisible) {
      setMolingReady(false);
      return;
    }
    const stage = molingStageRef.current;
    if (!stage) return;
    let disposed = false;
    let handle: MolingHandle | null = null;
    setMolingReady(false);
    void import('./moling')
      .then(async (mod) => {
        if (disposed) return;
        // 首帧前先完成 GLB 与贴图预加载；加载期间舞台保持透明，不提交空白帧
        if (molingAvatar === 'momo') await mod.preloadMomoAssets?.();
        if (disposed) return;
        handle = mod.mountMoling(stage, { theme: molingTheme, avatar: molingAvatar, faceStyle: 'ring' });
        molingRef.current = handle;
        if (!overlayVisibleRef.current) handle.pause(true);
        handle.hover(hoverRef.current);
        applyPetOffset(null);
        await handle.ready?.();
        if (!disposed) setMolingReady(true);
      })
      .catch((error) => {
        console.warn('[moling] 懒加载失败', error);
        if (!disposed) setMolingReady(true);
      });
    return () => {
      disposed = true;
      if (molingRef.current === handle) molingRef.current = null;
      handle?.dispose();
    };
  }, [appearance, molingTheme, molingAvatar, overlayVisible]);

  useEffect(
    () => () => {
      if (settleTimer.current != null) window.clearTimeout(settleTimer.current);
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    },
    []
  );

  /** 墨墨表情 = 产品状态：离线/生成出错 → 出错；生成中 → 思考；面板讲解 → 回答；
   *  伴学中 → 倾听；长时间无课 → 睡着；其余 → 待机。切换由渲染层平滑过渡。 */
  const idleSinceRef = useRef(Date.now());
  useEffect(() => {
    if (active || expanded) idleSinceRef.current = Date.now();
  }, [active, expanded]);

  useEffect(() => {
    if (appearance !== 'moling') return;
    let current: MolingExpression = 'idle';
    const apply = () => {
      const handle = molingRef.current;
      if (!handle) return;
      let next: MolingExpression = 'idle';
      if (offline || job?.state === 'error') next = 'error';
      else if (generating) next = 'thinking';
      else if (expanded) next = 'answering';
      else if (active) next = 'listening';
      else if (Date.now() - idleSinceRef.current > 180000) next = 'sleeping';
      if (next === current) return;
      current = next;
      handle.setExpression(next);
    };
    apply();
    // 懒加载完成与状态变化都不会触发的场景（例如只是久坐变困），靠定时兜底
    const timer = window.setInterval(apply, 2000);
    return () => window.clearInterval(timer);
  }, [appearance, offline, job?.state, generating, expanded, active]);

  /** 墨墨动作库：只在「一件事跑完了」的明确时刻播一次，不做随机播放 */
  const prevJobState = useRef<string | null>(null);
  useEffect(() => {
    const state = job?.state ?? null;
    const prev = prevJobState.current;
    prevJobState.current = state;
    if (prev !== 'running') return;
    const handle = molingRef.current;
    if (!handle?.play) return;
    if (state === 'done') handle.play('cheer', 0, { once: true, priority: 2 });
    else if (state === 'error') handle.play('oops', 0, { once: true, priority: 2 });
  }, [job?.state]);

  /** AI 窗点「返回重点」时由主进程通知展开面板；AI 会在上层碎散后再隐藏 */
  useEffect(() => {
    return window.cc.onPanelOpen((payload) => {
      void openPanel({ skipExpand: payload?.from === 'ai' });
    });
  }, []);

  function burstFrom(el: Element | null, options?: Parameters<ParticleSystem['burst']>[2]) {
    // 墨墨有自己的 WebGL 墨花，不再叠 Canvas2D 粒子
    if (appearanceRef.current === 'moling') return;
    const sys = particleRef.current;
    if (!sys || !el) return;
    const rect = el.getBoundingClientRect();
    sys.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, options);
  }

  function burstAtPet(options?: Parameters<ParticleSystem['burst']>[2]) {
    burstFrom(petRef.current, options);
  }

  function openNotes(anchor: Element | null) {
    burstFrom(anchor, { count: 28, speed: 170, life: 440 });
    void window.cc.floatNoteOpen();
  }

  function openAi(anchor: Element | null) {
    burstFrom(anchor, { count: 46, speed: 210, life: 420 });
    // 面板收起动效结束后再拉起 AI，避免两窗同时闪
    window.setTimeout(() => void window.cc.floatAiOpen(), 190);
    closePanel();
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && expandedRef.current) closePanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!expanded || !courseId) return;
    let alive = true;
    void window.cc
      .kpList(courseId)
      .then((list) => {
        if (alive) setKps(Array.isArray(list?.kps) ? list.kps : []);
      })
      .catch(() => {
        if (alive) setKps([]);
      });
    return () => {
      alive = false;
    };
  }, [expanded, courseId, p2?.kps?.length]);

  useEffect(() => {
    if (!job || job.state === 'running') return;
    if (job.startedAt === lastJobAt.current) return;
    lastJobAt.current = job.startedAt;
    if (!job.message) return;
    // 静音时结果气泡也不说；文静/话痨照常反馈
    void say(job.message, 'job', null, 8000, 'job-result').then((shown) => {
      if (!shown) return;
      // 结果气泡也计入频率账本，避免紧跟着又弹一条闲聊
      rate.current.lastAt = Date.now();
      rate.current.total += 1;
      talk.current.lastSpokenAt = Date.now();
    });
  }, [job?.state, job?.startedAt, job?.message]);

  /** 课程结束气泡：每段会话最多 1 条，END_LINES 不再是死代码 */
  useEffect(() => {
    const sid = p1?.session?.id ?? null;
    const prev = prevSessionId.current;
    prevSessionId.current = sid;
    if (prev === undefined || prev === sid || sid != null) return;
    // 核心断线时 p1 可能瞬间为空，不能把“掉线”误判成课程结束
    const live = snapRef.current;
    if (!live?.coreConnected || !live?.p1) return;
    if (rate.current.endShownSessionId === prev) return;
    rate.current.endShownSessionId = prev;
    if (modeRef.current === 'talkative') {
      considerEvent('session_end', 1, null, { sessionId: prev });
      return;
    }
    const reason = suppressReason();
    if (reason) {
      logBubble('skip', { branch: 'session-end', reason, sessionId: prev });
      return;
    }
    const text = pick(END_LINES);
    if (text) {
      void say(text, 'chatter', null, 6000, 'session-end').then((shown) => {
        if (!shown) return;
        rate.current.lastAt = Date.now();
        rate.current.total += 1;
      });
    }
  }, [p1?.session?.id]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const s = snapRef.current;
      if (!s) return;
      if ((s.pet?.speechMode || (s.pet?.muted ? 'silent' : 'quiet')) !== 'quiet') return;
      if (suppressReason()) return;

      const now = Date.now();
      const r = rate.current;
      if (now - r.startedAt < 60_000) return;
      if (now - r.lastAt < 8 * 60_000) return;

      const sessionId = s.p1?.session?.id ?? null;
      if (sessionId !== r.sessionId) {
        r.sessionId = sessionId;
        r.sessionCount = 0;
        r.dismissed = 0;
        r.kpAt = now;
        r.lastAt = Math.max(r.lastAt, now - 8 * 60_000);
        r.lastKpId = s.p2?.lastKp?.id ?? null;
      }

      const day = new Date().toDateString();
      if (r.day !== day) {
        r.day = day;
        r.idleCount = 0;
        r.total = 0;
      }
      if (r.total >= 12) return;

      if (sessionId) {
        if (r.dismissed >= 2 || r.sessionCount >= 3) return;
        const kp = s.p2?.lastKp;
        if (kp && kp.id !== r.lastKpId) {
          r.lastKpId = kp.id;
          if (now - r.kpAt >= 10 * 60_000) {
            const text = pick(kpLines(kp.title));
            if (text) {
              say(text, 'chatter', kp.id, 6500, 'kp');
              r.kpAt = now;
              r.lastAt = now;
              r.sessionCount += 1;
              r.total += 1;
              return;
            }
          }
        }
        const text = pick(ACTIVE_LINES);
        if (text) {
          say(text, 'chatter', null, 6000, 'active');
          r.lastAt = now;
          r.sessionCount += 1;
          r.total += 1;
        }
        return;
      }

      if (r.idleCount >= 6 || now - r.idleAt < 40 * 60_000) return;
      const text = pick(IDLE_LINES);
      if (text) {
        say(text, 'chatter', null, 6000, 'idle');
        r.idleAt = now;
        r.lastAt = now;
        r.idleCount += 1;
        r.total += 1;
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  /* ---------------- 话痨引擎 ---------------- */

  function cacheGet(key: string, ttl: number): CachedBubble | null {
    const hit = talk.current.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > ttl) {
      talk.current.cache.delete(key);
      return null;
    }
    // LRU：命中后挪到队尾
    talk.current.cache.delete(key);
    talk.current.cache.set(key, hit);
    return hit;
  }

  function cacheSet(key: string, result: CachedBubble['result'], genMs: number) {
    talk.current.cache.set(key, { at: Date.now(), genMs, result });
    while (talk.current.cache.size > 8) {
      const first = talk.current.cache.keys().next().value as string | undefined;
      if (!first) break;
      talk.current.cache.delete(first);
    }
  }

  function resetTalkSession(sessionId: number | null) {
    const t = talk.current;
    t.sessionId = sessionId;
    t.spoken = 0;
    t.lastSpokenAt = 0;
    t.ignoreStreak = 0;
    t.outcomes = [];
    t.boost = 1;
    t.downgraded = false;
    t.spokenKp = new Set();
    t.recentTexts = [];
    t.failures = 0;
    t.circuitOpen = false;
    t.validationDrops = 0;
    t.prefetched = new Set();
    t.lastKpId = snapRef.current?.p2?.lastKp?.id ?? null;
    t.lastSlide = Number(snapRef.current?.p1?.capture?.slides) || 0;
    t.sectionKey = null;
    t.idleAt = Date.now();
    t.lastInteractionAt = Date.now();
    t.idleSpoken = 0;
    t.nextIdleAt = Date.now() + randomIdleGap();
    logBubble('session-reset', { sessionId });
  }

  function feedbackFactor() {
    const t = talk.current;
    const factor = t.boost !== 1 ? t.boost : Math.max(0.2, 0.7 ** t.ignoreStreak);
    t.boost = 1;
    return Math.min(1.5, factor);
  }

  /** 话痨目标条数：用户设置与「每分钟 1 条」取大，长课自动上调，避免后段没话说 */
  function talkativeTarget() {
    const duration = Number(snapRef.current?.page?.duration) || 0;
    const byDuration = duration > 0 ? Math.ceil(duration / 60) : 0;
    return Math.max(TALKATIVE_MIN_TARGET, targetRef.current, byDuration);
  }

  /** 硬上限给目标留 15 条余量：知识点/翻页事件会提前消耗配额，不留余量会中途静音 */
  function talkativeCap() {
    return Math.max(TALKATIVE_CAP_FLOOR, talkativeTarget() + TALKATIVE_CAP_HEADROOM);
  }

  function computeProbability(p0: number, spoken: number) {
    const pageNow = snapRef.current?.page;
    const duration = Number(pageNow?.duration) || 0;
    const current = Number(pageNow?.currentTime) || 0;
    const remaining = Math.max(0, duration - current);
    const target = talkativeTarget();
    const expected = duration > 0 ? Math.max(0.75, (target * remaining) / duration) : Math.max(1, target - spoken);
    const pace = Math.min(1.5, Math.max(0.25, (target - spoken) / expected));
    let probability = p0 * pace * feedbackFactor();
    if (spoken >= target) probability *= 0.5;
    if (spoken >= talkativeCap()) probability = 0;
    return clampProbability(probability);
  }

  function recordOutcome(ignored: boolean) {
    const t = talk.current;
    t.outcomes.push(ignored);
    if (t.outcomes.length > 5) t.outcomes.shift();
    if (ignored) t.ignoreStreak += 1;
    else {
      t.ignoreStreak = 0;
      t.boost = 1.2;
    }
    if (!t.downgraded && t.outcomes.length >= 5 && t.outcomes.filter(Boolean).length >= 4) {
      t.downgraded = true;
      const reason = '最近 5 条气泡有 4 条未被查看，已自动切到文静';
      logBubble('downgrade', { reason });
      void window.cc.petSpeechMode('quiet', reason);
    }
  }

  /** 开课前的前载不受扩展离线影响，否则用户永远感觉不到它活着 */
  function blockedReason(event: string) {
    const reason = suppressReason();
    if (event === 'idle_chatter' && (reason === 'channel-offline' || reason === 'consent-pending')) return null;
    return reason;
  }

  /** 未开课闲聊间隔：3–6 分钟随机，避免机械等距 */
  function randomIdleGap() {
    return IDLE_GAP_MIN_MS + Math.random() * (IDLE_GAP_MAX_MS - IDLE_GAP_MIN_MS);
  }

  /** 本地模板也做一次去重，避免话痨模式下把同一句模板反复念 */
  function pickFresh(list: string[]): string | null {
    const recent = talk.current.recentTexts.slice(-6);
    const fresh = list.filter((line) => !recent.some((prev) => jaccard(prev, line) >= 0.8));
    return pick(fresh.length ? fresh : list);
  }

  function currentCourseId() {
    const s = snapRef.current;
    return s?.p1?.session?.courseId ?? s?.p1?.course?.id ?? s?.p2?.courseId ?? null;
  }

  async function prefetchContent(kp: KnowledgePoint) {
    const course = currentCourseId();
    if (!course || !kp?.id || kp.state !== 'active' || talk.current.spokenKp.has(kp.id)) return;
    const key = `content:${course}:${kp.id}`;
    if (talk.current.cache.has(key) || talk.current.prefetched.has(kp.id)) return;
    talk.current.prefetched.add(kp.id);
    const started = Date.now();
    const result = await window.cc.bubbleGenerate({
      kind: 'content',
      courseId: course,
      kpId: kp.id,
      courseTitle: snapRef.current?.p1?.course?.title || null
    });
    if (result?.ok) {
      cacheSet(key, result, Date.now() - started);
      logBubble('prefetch', { kpId: kp.id, ok: true, genMs: Date.now() - started });
    } else {
      if (result?.code === 'VALIDATION_DROPPED') talk.current.validationDrops += 1;
      logBubble('prefetch-drop', {
        kpId: kp.id,
        ok: false,
        code: result?.code || null,
        reason: result?.reason || null,
        genMs: Date.now() - started
      });
    }
  }

  function metaPayload() {
    const s = snapRef.current;
    const inSession = Boolean(s?.p1?.session);
    return {
      kind: 'meta',
      // 未开课时允许学习提醒/闲聊，但仍然只能使用系统给出的事实
      intent: inSession ? 'progress' : 'idle',
      courseId: currentCourseId(),
      courseTitle: s?.p1?.course?.title || s?.p1?.scene?.title || null,
      sessionId: s?.p1?.session?.id ?? null,
      sessionStartedAt: Number(s?.p1?.session?.startedAt) || 0,
      currentSec: Number(s?.page?.currentTime) || 0,
      durationSec: Number(s?.page?.duration) || 0,
      // 最近气泡交给后端做去重/换角度，避免重启后上下文丢失又反复说同一类话
      recentTexts: talk.current.recentTexts.slice(-8)
    };
  }

  async function generateText(event: string, kp: KnowledgePoint | null): Promise<{
    ok: boolean;
    text?: string;
    kpId?: number | null;
    startMs?: number;
    endMs?: number;
    cacheHit: boolean;
    genMs: number;
    dropped?: boolean;
  }> {
    const course = currentCourseId();
    const t = talk.current;
    const contentEvent = event === 'kp_created' || event === 'chapter_boundary';

    if (contentEvent && kp?.id) {
      if (t.spokenKp.has(kp.id)) return { ok: false, cacheHit: false, genMs: 0 };
      const key = `content:${course}:${kp.id}`;
      const cached = cacheGet(key, CONTENT_CACHE_TTL);
      if (cached?.result?.ok) {
        return {
          ok: true,
          text: cached.result.text,
          kpId: cached.result.kpId ?? kp.id,
          startMs: cached.result.startMs,
          endMs: cached.result.endMs,
          cacheHit: true,
          genMs: cached.genMs
        };
      }
      if (t.circuitOpen) {
        const local = pickFresh(kpLines(kp.title));
        return local ? { ok: true, text: local, kpId: kp.id, cacheHit: false, genMs: 0 } : { ok: false, cacheHit: false, genMs: 0 };
      }
      const started = Date.now();
      const result = await window.cc.bubbleGenerate({
        kind: 'content',
        courseId: course,
        kpId: kp.id,
        courseTitle: snapRef.current?.p1?.course?.title || null
      });
      const genMs = Date.now() - started;
      if (result?.ok && result.text) {
        t.failures = 0;
        cacheSet(key, result, genMs);
        return {
          ok: true,
          text: result.text,
          kpId: result.kpId ?? kp.id,
          startMs: result.startMs,
          endMs: result.endMs,
          cacheHit: false,
          genMs
        };
      }
      if (result?.code === 'VALIDATION_DROPPED') {
        // 内容型校验失败必须丢弃，禁止降级成自由发挥
        t.validationDrops += 1;
        logBubble('validation-drop', { event, kpId: kp.id, reason: result.reason || null, code: result.code });
        return { ok: false, cacheHit: false, genMs, dropped: true };
      }
      t.failures += 1;
      if (t.failures >= 3) t.circuitOpen = true;
      logBubble('llm-fail', { event, kpId: kp.id, code: result?.code || null, failures: t.failures, circuitOpen: t.circuitOpen });
      const local = pickFresh(kpLines(kp.title));
      return local ? { ok: true, text: local, kpId: kp.id, cacheHit: false, genMs } : { ok: false, cacheHit: false, genMs };
    }

    if (t.circuitOpen) {
      const local = pickFresh(IDLE_LINES);
      return local ? { ok: true, text: local, cacheHit: false, genMs: 0 } : { ok: false, cacheHit: false, genMs: 0 };
    }
    const payload = metaPayload();
    const key = `meta:${payload.intent}:${payload.courseId || 0}:${Math.floor(Date.now() / 60_000)}:${Math.round(payload.currentSec / 30)}`;
    const cached = cacheGet(key, META_CACHE_TTL);
    if (cached?.result?.ok) {
      return { ok: true, text: cached.result.text, cacheHit: true, genMs: cached.genMs };
    }
    const started = Date.now();
    const result = await window.cc.bubbleGenerate(payload);
    const genMs = Date.now() - started;
    if (result?.ok && result.text) {
      t.failures = 0;
      cacheSet(key, result, genMs);
      return { ok: true, text: result.text, cacheHit: false, genMs };
    }
    if (result?.code === 'VALIDATION_DROPPED') {
      t.validationDrops += 1;
      logBubble('validation-drop', { event, reason: result.reason || null, code: result.code, kind: 'meta' });
    } else {
      t.failures += 1;
      if (t.failures >= 3) t.circuitOpen = true;
      logBubble('llm-fail', { event, code: result?.code || null, failures: t.failures, circuitOpen: t.circuitOpen });
    }
    const local = pickFresh(IDLE_LINES);
    return local ? { ok: true, text: local, cacheHit: false, genMs } : { ok: false, cacheHit: false, genMs };
  }

  async function deliver(event: string, kp: KnowledgePoint | null) {
    const t = talk.current;
    if (modeRef.current !== 'talkative') return;
    const reason = blockedReason(event);
    if (reason) {
      logBubble('skip', { branch: event, reason, stage: 'deliver' });
      return;
    }
    if (Date.now() - t.lastSpokenAt < HARD_GAP_MS && event !== 'session_end') {
      logBubble('skip', { branch: event, reason: 'hard-gap', stage: 'deliver' });
      return;
    }
    const generated = await generateText(event, kp);
    if (!generated.ok || !generated.text) {
      if (!generated.dropped) logBubble('skip', { branch: event, reason: 'generate-empty' });
      return;
    }
    const text = generated.text;
    if (t.recentTexts.slice(-5).some((item) => jaccard(item, text) >= 0.8)) {
      logBubble('skip', { branch: event, reason: 'duplicate-text', text });
      return;
    }
    const bubbleKind: BubbleKind =
      event === 'kp_created' || event === 'chapter_boundary' ? 'content' : event === 'idle_chatter' ? 'chatter' : 'meta';
    const shown = await say(text, bubbleKind, generated.kpId ?? null, 6000, event, {
      cacheHit: generated.cacheHit,
      genMs: generated.genMs,
      startMs: generated.startMs,
      endMs: generated.endMs
    });
    if (!shown) return;
    const now = Date.now();
    t.spoken += 1;
    t.lastSpokenAt = now;
    if (generated.kpId) t.spokenKp.add(generated.kpId);
    t.recentTexts = [...t.recentTexts, text].slice(-10);
    rate.current.lastAt = now;
    rate.current.total += 1;
    if (event === 'idle_chatter') t.idleSpoken += 1;
    logBubble('sample', {
      branch: event,
      text,
      kpId: generated.kpId ?? null,
      startMs: generated.startMs ?? null,
      endMs: generated.endMs ?? null,
      cacheHit: generated.cacheHit,
      genMs: generated.genMs,
      spoken: t.spoken,
      target: targetRef.current,
      effectiveTarget: talkativeTarget(),
      cap: talkativeCap(),
      traceable: Boolean(generated.kpId && generated.startMs != null && generated.endMs != null)
    });
  }

  function considerEvent(
    event: string,
    p0: number,
    kp: KnowledgePoint | null,
    extra: Record<string, unknown> = {},
    opts: { direct?: boolean } = {}
  ) {
    const t = talk.current;
    if (modeRef.current !== 'talkative') return;
    if (t.pendingTimer != null) {
      logBubble('skip', { branch: event, reason: 'event-busy', ...extra });
      return;
    }
    const reason = blockedReason(event);
    if (reason) {
      logBubble('skip', { branch: event, reason, ...extra, gates: gateSnapshot() });
      return;
    }
    const now = Date.now();
    if (now - t.lastSpokenAt < HARD_GAP_MS) {
      logBubble('skip', { branch: event, reason: 'hard-gap', ...extra });
      return;
    }
    if (t.spoken >= talkativeCap()) {
      logBubble('skip', { branch: event, reason: 'hard-cap', ...extra });
      return;
    }
    // direct：概率已经由调用方按节奏算好，不再叠加 pace
    const probability = opts.direct ? clampProbability(p0) : computeProbability(p0, t.spoken);
    if (Math.random() > probability) {
      logBubble('skip', { branch: event, reason: 'probability', p: Number(probability.toFixed(3)), ...extra });
      return;
    }
    const delay = 3000 + Math.random() * 5000;
    logBubble('schedule', { branch: event, delayMs: Math.round(delay), p: Number(probability.toFixed(3)), ...extra });
    t.pendingTimer = window.setTimeout(() => {
      t.pendingTimer = null;
      void deliver(event, kp);
    }, delay);
  }

  function sectionKeyOf() {
    const s = snapRef.current;
    if (!s) return null;
    const fingerprint = s.p1?.scene?.fingerprint || '';
    const p = pParam(s.page?.url);
    if (!fingerprint && !p) return null;
    return `${s.p1?.session?.courseId || s.p1?.course?.id || s.p2?.courseId || 0}:${p || ''}:${fingerprint}`;
  }

  /**
   * 会话内节奏兜底：按剩余时长把目标条数摊平。
   * 听课场景压到 25–60 秒一条；目标条数长课会自动上调，避免后段没话说。
   */
  function maybePaceBubble(now: number) {
    const t = talk.current;
    if (t.pendingTimer != null) return;
    if (t.spoken >= talkativeCap()) return;
    const gap = now - t.lastSpokenAt;
    if (gap < HARD_GAP_MS) return;

    const pageNow = snapRef.current?.page;
    const duration = Number(pageNow?.duration) || 0;
    const current = Number(pageNow?.currentTime) || 0;
    const remainingMs = duration > 0 ? Math.max(0, (duration - current) * 1000) : 0;
    const left = Math.max(1, talkativeTarget() - t.spoken);
    const interval =
      remainingMs > 0
        ? Math.min(PACE_MAX_INTERVAL_MS, Math.max(PACE_MIN_INTERVAL_MS, remainingMs / left))
        : Math.round((PACE_MIN_INTERVAL_MS + PACE_MAX_INTERVAL_MS) / 2);

    // pace 每次都被门控静默拦下时，日志里看不到任何痕迹；这里按原因节流留证
    const reason = blockedReason('pace');
    if (reason) {
      const key = `${t.sessionId}:${reason}`;
      if (key !== t.paceLogKey || now - t.paceLogAt >= 60_000) {
        t.paceLogKey = key;
        t.paceLogAt = now;
        logBubble('skip', {
          branch: 'pace',
          reason,
          gapMs: Math.round(gap),
          intervalMs: Math.round(interval),
          spoken: t.spoken,
          target: talkativeTarget(),
          cap: talkativeCap(),
          sessionId: t.sessionId,
          gates: gateSnapshot()
        });
      }
      return;
    }
    if (gap < interval) return;
    considerEvent('pace', 0.85, null, { gapMs: Math.round(gap), intervalMs: Math.round(interval) }, { direct: true });
  }

  function tickTalkative() {
    const t = talk.current;
    if (modeRef.current !== 'talkative') return;
    const s = snapRef.current;
    if (!s) return;
    const sessionId = s.p1?.session?.id ?? null;
    if (sessionId !== t.sessionId) resetTalkSession(sessionId);

    const kp = s.p2?.lastKp || null;
    if (kp?.id && kp.id !== t.lastKpId) {
      t.lastKpId = kp.id;
      if (sessionId) {
        void prefetchContent(kp);
        considerEvent('kp_created', 0.55, kp);
        if (Number(kp.seq) > 0 && Number(kp.seq) % 5 === 0) {
          considerEvent('chapter_boundary', 0.25, kp, { proxy: 'kp-seq-group-5' });
        }
      }
    }

    const slides = Number(s.p1?.capture?.slides) || 0;
    if (t.lastSlide != null && slides > t.lastSlide && sessionId) considerEvent('slide_turn', 0.2, null);
    t.lastSlide = slides;

    const key = sectionKeyOf();
    if (t.sectionKey != null && key && key !== t.sectionKey && sessionId) considerEvent('section_start', 0.25, null);
    t.sectionKey = key;

    const now = Date.now();
    if (sessionId) {
      if (now - t.idleAt >= 10 * 60_000 && now - t.lastInteractionAt >= 10 * 60_000) {
        t.idleAt = now;
        considerEvent('idle_10m', 0.08, null);
      }
      maybePaceBubble(now);
      return;
    }

    // 未开课：学习提醒/闲聊，首条 30–60s，之后 3–6 分钟一条，每小时最多 10 条
    if (now < t.nextIdleAt) return;
    if (now - t.idleHourAt >= 3_600_000) {
      t.idleHourAt = now;
      t.idleHourCount = 0;
    }
    if (t.idleHourCount >= IDLE_HOUR_CAP || t.idleSpoken >= IDLE_RUN_CAP) {
      t.nextIdleAt = now + 5 * 60_000;
      return;
    }
    t.nextIdleAt = now + randomIdleGap();
    t.idleHourCount += 1;
    considerEvent('idle_chatter', 0.85, null, { direct: true });
  }

  useEffect(() => {
    const timer = window.setInterval(tickTalkative, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (speechMode !== 'talkative') return;
    const t = talk.current;
    // 刚切换到话痨：30–60s 内先来一条，让用户确认它在说话
    t.nextIdleAt = Date.now() + IDLE_FIRST_DELAY_MIN_MS + Math.random() * (IDLE_FIRST_DELAY_MAX_MS - IDLE_FIRST_DELAY_MIN_MS);
    t.idleHourAt = Date.now();
    t.idleHourCount = 0;
    t.idleSpoken = 0;
    const firstAt = t.nextIdleAt;
    const timer = window.setTimeout(() => {
      const s = snapRef.current;
      if (modeRef.current === 'talkative' && !s?.p1?.session) {
        t.nextIdleAt = Date.now() + randomIdleGap();
        t.idleHourCount += 1;
        considerEvent('idle_chatter', 0.9, null, { direct: true });
      }
    }, Math.max(2000, firstAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [speechMode]);

  useEffect(() => {
    const offClosed = window.cc.onBubbleClosed((payload) => {
      const cur = bubbleRef.current;
      if (cur && payload.id && cur.id !== payload.id) return;
      bubbleRef.current = null;
      molingRef.current?.talk?.(false);
      logBubble('close', { ...payload });
      const mode = modeRef.current;
      if (payload.reason === 'ttl') {
        if (mode === 'quiet' && payload.kind === 'chatter' && !expandedRef.current) rate.current.dismissed += 1;
        if (mode === 'talkative' && (payload.kind === 'content' || payload.kind === 'meta')) recordOutcome(true);
      } else if (payload.reason === 'click') {
        rate.current.dismissed = 0;
        if (mode === 'talkative' && (payload.kind === 'content' || payload.kind === 'meta')) recordOutcome(false);
      }
    });
    const offClicked = window.cc.onBubbleClicked((payload) => handleBubbleTarget(payload));
    return () => {
      offClosed();
      offClicked();
    };
  }, []);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    talk.current.lastInteractionAt = Date.now();
    drag.current = { active: true, dragged: false, sx: event.screenX, sy: event.screenY };
    lastDragStep.current = { dx: 0, dy: 0 };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 合成事件不支持指针捕获时忽略 */
    }
    window.cc.setHit(true);
    molingRef.current?.press(event.clientX, event.clientY);
    window.cc.petDragStart();
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state.active) return;
    const dx = event.screenX - state.sx;
    const dy = event.screenY - state.sy;
    if (!state.dragged && Math.hypot(dx, dy) < 5) return;
    state.dragged = true;
    const stepX = dx - lastDragStep.current.dx;
    const stepY = dy - lastDragStep.current.dy;
    lastDragStep.current = { dx, dy };
    // 窗口先移动，粒子在窗口坐标系里反向补偿，屏幕上看起来留在原地形成拖尾
    if (appearanceRef.current !== 'moling') {
      particleRef.current?.shift(stepX, stepY);
      particleRef.current?.trail(event.clientX, event.clientY, stepX, stepY);
    }
    molingRef.current?.drag(stepX, stepY, { x: event.screenX, y: event.screenY });
    window.cc.petDragMove(dx, dy, {
      startScreenX: state.sx,
      startScreenY: state.sy,
      screenX: event.screenX,
      screenY: event.screenY,
      dpr: window.devicePixelRatio
    });
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state.active) return;
    state.active = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* noop */
    }
    if (!state.dragged) {
      // 纯点击不调 petDragEnd：它会用整数坐标把窗口再写一遍，等于每次点击都引入一次
      // 取整误差，连点十几下就会累积成肉眼可见的漂移。开合位置交给主进程的稳定坐标源。
      molingRef.current?.release();
      togglePanel();
    } else {
      window.cc.petDragEnd();
      molingRef.current?.dragEnd();
    }
  }

  /**
   * 点击定位前校验 kpId 是否仍有效：kp.list 不过滤 superseded/deleted，
   * 直接定位会把过期知识点临时插进列表，成为点了也没内容的死数据。
   */
  async function locateKp(kpId: number): Promise<boolean> {
    const cid = currentCourseId();
    if (!cid) return false;
    try {
      const list = await window.cc.kpList(cid);
      const kps = list?.kps;
      if (!Array.isArray(kps)) return false;
      const hit = kps.find((kp) => kp.id === kpId);
      return Boolean(hit && hit.state === 'active');
    } catch {
      return false;
    }
  }

  function handleBubbleTarget(target: { id?: string; branch: string; kpId?: number | null }) {
    bubbleRef.current = null;
    rate.current.dismissed = 0;
    talk.current.lastInteractionAt = Date.now();
    logBubble('click', { branch: target.branch, kpId: target.kpId ?? null, bubbleId: target.id });
    if (target.kpId) {
      const kpId = target.kpId;
      void (async () => {
        const valid = await locateKp(kpId);
        if (valid) setFocusKp(kpId);
        else logBubble('skip', { branch: target.branch, kpId, reason: 'kp-not-active' });
        await openPanel();
      })();
    } else {
      const s = snapRef.current;
      const cid = s?.p1?.session?.courseId ?? s?.p1?.course?.id ?? s?.p2?.courseId ?? null;
      if (cid) void openPanel();
      else window.cc.openWorkbench();
    }
  }

  // 面板只保留课程重点：manual 速记已迁到独立笔记窗
  const recentBase = kps
    .filter((kp) => kp.origin !== 'manual' && !(kp.tags || []).includes('速记'))
    .slice(-5)
    .reverse();
  /** 点击气泡定位的知识点若不在常驻列表里，临时插到「最近记下的」首位 */
  const focusItem =
    focusKp != null && !recentBase.some((kp) => kp.id === focusKp) ? kps.find((kp) => kp.id === focusKp) || null : null;
  const recent = focusItem ? [focusItem, ...recentBase] : recentBase;

  /** 面板展开后滚动到被定位的知识点（等展开动画与列表渲染完成） */
  useEffect(() => {
    if (!expanded || focusKp == null) return;
    const timer = window.setTimeout(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-kp-id="${focusKp}"]`);
      if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [expanded, focusKp, kps]);

  return (
    <div
      ref={rootRef}
      className={`pet-canvas ${appearance === 'moling' ? 'is-moling' : 'is-frog'} side-${side} ${
        expanded ? 'is-expanded' : ''
      } ${closing ? 'is-closing' : ''} ${shifting ? 'is-shifting' : ''}`}
      data-ui-theme={uiTheme}
    >
      <canvas ref={canvasRef} className="pet-particle-canvas" aria-hidden="true" />
      {expanded ? (
        <aside className="pet-panel cc-hit" aria-label="课程重点">
          <header className="pet-panel-head">
            <div className="pet-panel-title">
              <span className="pet-panel-kicker">课程重点</span>
              <strong title={courseTitle}>{truncateCourseName(courseTitle, COURSE_NAME_MAX.overlayPanel)}</strong>
            </div>
            <button className="pet-icon-btn" type="button" onClick={closePanel} aria-label="收起面板">
              ×
            </button>
          </header>

          <div className="pet-panel-meta">
            <span>课件 {p1?.capture?.slides ?? 0} 页</span>
            <span>字幕 {p2?.subtitle?.segments ?? 0} 段</span>
            {/* 总时长没识别出来时不显示「/ 00:00」：那只是占位，既占宽度也像坏掉的计时器 */}
            <span title={Number(page?.duration || 0) > 0 ? undefined : '还没有读到课程总时长'}>
              {formatTime(page?.currentTime)}
              {Number(page?.duration || 0) > 0 ? ` / ${formatTime(page?.duration)}` : ''}
            </span>
            {p1?.session?.source === 'manual' ? <span className="pet-source-tag">手动开启</span> : null}
            <button
              className="pet-mode-tag"
              type="button"
              title="说话模式（点击或右键菜单切换）"
              onClick={() => window.cc.petMenu()}
            >
              说话：{speechMode === 'silent' ? '静音' : speechMode === 'talkative' ? '话痨' : '文静'}
            </button>
          </div>

          {sessionMsg ? <div className="pet-panel-msg">{sessionMsg}</div> : null}
          {!p1?.capture?.active && !sessionMsg && p1?.capture?.paused?.message ? (
            <div className="pet-panel-msg">{p1.capture.paused.message}</div>
          ) : null}

          <div className="pet-panel-list" ref={listRef}>
            <div className="pet-list-label">最近记下的</div>
            {recent.length ? (
              recent.map((kp) => (
                <div className={`pet-kp ${focusKp === kp.id ? 'is-focus' : ''}`} key={kp.id} data-kp-id={kp.id}>
                  <div className="pet-kp-head">
                    <span className="pet-kp-time">
                      {kpTime(kp.startMs)}
                      {courseTimeReliable(snapshot?.p1?.course) ? null : (
                        <em className="pet-kp-estimate">估算</em>
                      )}
                    </span>
                    <span className="pet-kp-title">{kp.title}</span>
                  </div>
                  {(kp.points || []).slice(0, 2).map((point, index) => (
                    <p key={index}>{point}</p>
                  ))}
                </div>
              ))
            ) : (
              <div className="pet-empty">{idle ? '还没有记录。开启伴学后，重点会自动出现在这里。' : '等待第一段字幕生成知识点。'}</div>
            )}
          </div>

          <footer className="pet-panel-foot is-grid">
            <button
              className="pet-btn pet-entry"
              type="button"
              onClick={(event) => openNotes(event.currentTarget)}
            >
              笔记本
            </button>
            <button
              className="pet-btn pet-entry"
              type="button"
              onClick={(event) => openAi(event.currentTarget)}
            >
              AI 对话
            </button>
            <button className="pet-btn pet-btn-primary" type="button" onClick={() => void toggleSession()}>
              {hasSession ? '结束伴学' : '开始伴学'}
            </button>
            <button className="pet-btn" type="button" onClick={() => window.cc.openWorkbench()}>
              工作台
            </button>
          </footer>
          <FloatResizeGrip
            kind="pet"
            getStartSize={(el) => {
              const panel = el.closest('.pet-panel');
              const rect = panel?.getBoundingClientRect();
              return { width: rect?.width ?? window.innerWidth, height: rect?.height ?? window.innerHeight };
            }}
            onSize={(size) => {
              const el = rootRef.current;
              if (!el) return;
              el.style.setProperty('--pet-panel-w', `${size.width}px`);
              el.style.setProperty('--pet-panel-h', `${size.height}px`);
            }}
          />
        </aside>
      ) : null}

      <div
        ref={petRef}
        className={`pet-body cc-hit dot-${dot} ${idle ? 'is-idle' : ''} style-${imageStyle} ${
          hovered && appearance === 'moling' ? 'is-hover' : ''
        }`}
        data-skin={skin.id}
        role="button"
        tabIndex={0}
        aria-label={expanded ? '收起课程重点面板' : '打开课程重点面板'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(event) => {
          event.preventDefault();
          window.cc.petMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            togglePanel();
          }
        }}
      >
        {appearance === 'moling' ? (
          <div className={`moling-stage${molingReady ? '' : ' is-loading'}`} ref={molingStageRef} aria-hidden="true" />
        ) : imageStyle === 'flat' ? (
          <img className="pet-img" src={skin.flat} alt={BRAND} draggable={false} />
        ) : (
          <div className="p3d" aria-hidden="true">
            <div className="p3d-stage">
              <span className="p3d-layer p3d-shadow">
                <img className="p3d-art" src={skin.layers.shadow} alt="" draggable={false} />
              </span>
              <span className="p3d-layer p3d-glow">
                <img className="p3d-art" src={skin.layers.glow} alt="" draggable={false} />
              </span>
              <span className="p3d-layer p3d-dots">
                <img className="p3d-art p3d-float-dots" src={skin.layers.dots} alt="" draggable={false} />
              </span>
              <span className="p3d-layer p3d-strokes">
                <img className="p3d-art p3d-float-strokes" src={skin.layers.strokes} alt="" draggable={false} />
              </span>
              <span className="p3d-layer p3d-stars">
                <img className="p3d-art p3d-float-stars" src={skin.layers.stars} alt="" draggable={false} />
              </span>
              <div className="p3d-breathe">
                <span className="p3d-layer p3d-extrude">
                  <img className="p3d-art" src={skin.layers.extrude} alt="" draggable={false} />
                </span>
                <span className="p3d-layer p3d-body-layer">
                  <img className="p3d-art" src={skin.layers.body} alt="" draggable={false} />
                </span>
                <span className="p3d-layer p3d-glint">
                  <img className="p3d-art" src={skin.layers.glint} alt="" draggable={false} />
                </span>
              </div>
            </div>
          </div>
        )}
        {speechMode === 'silent' ? <span className="pet-mute" title="静音模式：不弹任何气泡">静</span> : null}
        {dot !== 'idle' ? <span className={`pet-dot dot-${dot}`} aria-hidden="true" /> : null}
        <span className="pet-sr" aria-live="polite">
          {dot === 'capturing' ? '采集中' : dot === 'paused' ? '已暂停' : dot === 'offline' ? '离线' : generating ? '生成中' : '未开课'}
        </span>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Overlay />
  </React.StrictMode>
);
