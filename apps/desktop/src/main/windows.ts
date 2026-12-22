import { app, BrowserWindow, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { loadPetPosition, savePetPosition } from './pet-store';
import { contentProtectionEnabled, getWorkbenchSettings } from './workbench-store';
import { log } from './logger';
import { keepTopmost, startFullscreenYield } from './topmost';
import { BRAND } from '../shared/brand';

let workbench: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;
/** 默认 floating；验收浅/深色全屏背景时可临时用 screen-saver 压过背景窗口 */
const splashTopmostLevel =
  process.env.CC_SPLASH_TOPMOST_LEVEL === 'screen-saver' ? 'screen-saver' : 'floating';
let overlay: BrowserWindow | null = null;
let consentWin: BrowserWindow | null = null;
let bubbleWin: BrowserWindow | null = null;
let noteWin: BrowserWindow | null = null;
let aiWin: BrowserWindow | null = null;
let bubbleLoad: Promise<void> | null = null;
let noteLoad: Promise<void> | null = null;
let aiLoad: Promise<void> | null = null;
let quitting = false;
let workbenchPowerSuspended = false;
let floatClosedListener: ((key: FloatKey) => void) | null = null;
let overlayHiddenListener: (() => void) | null = null;
let workbenchReady = false;
let workbenchReadyCallback: (() => void) | null = null;

/** 笔记窗 / AI 窗默认尺寸；用户可拖右下角调节并记忆 */
const FLOAT_SIZE = { width: 336, height: 400 };
const FLOAT_LIMITS = { minWidth: 280, minHeight: 300, maxWidth: 820, maxHeight: 960 };
const FLOAT_MARGIN = 12;
const FLOAT_VISIBLE_MIN = 80;
type FloatKey = 'note' | 'ai';
type FloatResizeKey = FloatKey | 'pet';
const floatPositions: Record<FloatKey, { displayId: string; x: number; y: number } | null> = {
  note: null,
  ai: null
};
const floatSaveTimers: Record<FloatKey, NodeJS.Timeout | null> = { note: null, ai: null };
/** 墨墨课程重点面板默认尺寸与可调范围（面板本身，不含另一侧的玻璃球/透明留白） */
const PET_PANEL_DEFAULT = { width: 336, height: 400 };
const PET_PANEL_LIMITS = { minWidth: 300, minHeight: 280, maxWidth: 680, maxHeight: 800 };
const PET_PANEL_LEFT_MAX_WIDTH = 430;
let petPanelSize = { ...PET_PANEL_DEFAULT };
const floatSizes: Record<FloatKey, { width: number; height: number } | null> = { note: null, ai: null };
let floatSizesLoaded = false;
let floatSizesSaveTimer: NodeJS.Timeout | null = null;

/** 独立气泡窗口尺寸：窗口即气泡，避免撑大/移动桌宠窗口 */
const BUBBLE_WIDTH = 240;
const BUBBLE_HEIGHT = 96;
const BUBBLE_COMPACT_HEIGHT = 60;
const BUBBLE_MIN_HEIGHT = 44;

/** 气泡跟随桌宠时使用的目标高度（可能已被压线缩小），以及上次写入的整数矩形 */
let bubbleHeightHint = BUBBLE_HEIGHT;
let bubbleLastRect: { x: number; y: number; width: number; height: number } | null = null;

export interface BubblePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  placement: 'up' | 'side' | 'clamped' | 'clamped-min';
  safeBottom: number;
  petRect: { left: number; top: number; width: number; height: number };
}

/**
 * 折叠画布：桌宠 130×130 + 头顶气泡 + 右下状态点。
 * 墨墨现在只有球体，舞台收回到 200×200（球仍占 130px），
 * 多出来的透明区域在渲染层是 pointer-events:none，仍然穿透。
 * 青蛙保持旧窗口尺寸，互不影响。
 */
const FROG_COLLAPSED = { width: 218, height: 270 };
const MOLING_COLLAPSED = { width: 218, height: 310 };
/**
 * 展开画布 = 可调面板 + 另一侧角色舞台：
 * 墨墨右侧展开保持窗口左上角不动（面板左 190 + 右留白 24）；
 * 左侧展开时窗口向左让位（面板左 24 + 角色舞台预留，右侧留白 24），高度统一为面板 + 上下各 24。
 * 青蛙沿用旧版 190 宽 / 24 高的额外留白。 */
/** 青蛙锚点（保持旧行为不动） */
const PET_ANCHOR_COLLAPSED = { x: 44, y: 136 };
const PET_ANCHOR_RIGHT = { x: 24, y: 280 };
const PET_ANCHOR_LEFT = { x: 372, y: 280 };
/** 墨墨锚点：117×117 命中区左上角；折叠/右侧展开同锚点，左侧展开靠窗口左移补偿 */
const MOLING_ANCHOR_COLLAPSED = { x: 51, y: 143 };
const MOLING_ANCHOR_RIGHT = { x: 51, y: 143 };
const MOLING_ANCHOR_LEFT = { x: 478, y: 143 };
const MOLING_BODY = { width: 117, height: 117 };

let overlayAppearance: 'frog' | 'moling' = 'moling';
/** 展开/收起因屏幕钳制产生的角色补偿（CSS px），渲染层据此保持角色屏幕位置不动 */
let petOffset = { x: 0, y: 0 };

function collapsedSize() {
  return overlayAppearance === 'moling' ? MOLING_COLLAPSED : FROG_COLLAPSED;
}

function expandedSize(side: 'left' | 'right' = petSide) {
  if (overlayAppearance === 'frog') {
    return { width: petPanelSize.width + 190, height: petPanelSize.height + 24 };
  }
  // 左侧展开：面板在左、墨墨在右；加宽面板时在固定窗口内向右长到与墨墨留 24px 间隙，
  // 窗口宽度保持 646 不变（最大面板 430 时仍装得下），因此靠屏幕右边也不会被卡住。
  // 右侧展开：窗口左上角不动，面板在左 190 处，向右扩容需要同步加宽窗口 W + 214。
  return side === 'right'
    ? { width: petPanelSize.width + 214, height: petPanelSize.height + 48 }
    : { width: Math.max(646, petPanelSize.width + 216), height: petPanelSize.height + 48 };
}

function petBodySize() {
  return overlayAppearance === 'moling' ? MOLING_BODY : { width: 130, height: 130 };
}

function collapsedAnchor() {
  return overlayAppearance === 'moling' ? MOLING_ANCHOR_COLLAPSED : PET_ANCHOR_COLLAPSED;
}

function expandedAnchor(side: 'left' | 'right' = petSide) {
  if (overlayAppearance === 'frog') return side === 'right' ? PET_ANCHOR_RIGHT : PET_ANCHOR_LEFT;
  return side === 'right' ? MOLING_ANCHOR_RIGHT : MOLING_ANCHOR_LEFT;
}

function round1(v: number) {
  return Math.round(v * 10) / 10;
}

/** 当前窗口尺寸下，角色锚点相对窗口原点的偏移 */
function currentAnchor() {
  return petExpanded ? expandedAnchor(petSide) : collapsedAnchor();
}

/**
 * 用窗口实际位置校准 petScreen。只在建窗、形象切换、拖动结束这类“窗口被外部移动过”的时机调用，
 * 开合面板一律走 petScreen，避免每轮都引入一次取整误差。
 */
function syncPetScreen() {
  const win = overlay;
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const a = currentAnchor();
  petScreen = { x: b.x + a.x + petOffset.x, y: b.y + a.y + petOffset.y };
}

/** 整窗隐形期间的兜底计时器：渲染层没回来也要恢复，避免桌宠彻底消失 */
let petRevealTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 改窗口尺寸/位置前把整窗压成全透明：Windows 在合成阶段会把上一帧拉伸铺满新尺寸，
 * 页面内部怎么藏都盖不住那一帧（这就是"虚影"）。恢复由渲染层在布局落定后调 revealPetWindow()。
 */
function holdPetWindowHidden() {
  const win = overlay;
  if (win && !win.isDestroyed()) {
    try {
      win.setOpacity(0);
    } catch {
      /* 隐形失败不影响主流程 */
    }
  }
  if (petRevealTimer) clearTimeout(petRevealTimer);
  petRevealTimer = setTimeout(() => {
    petRevealTimer = null;
    releasePetWindowHidden();
  }, 700);
}

function releasePetWindowHidden() {
  if (petRevealTimer) {
    clearTimeout(petRevealTimer);
    petRevealTimer = null;
  }
  const win = overlay;
  if (!win || win.isDestroyed()) return;
  try {
    if (win.getOpacity() !== 1) win.setOpacity(1);
  } catch {
    /* noop */
  }
}

/** 渲染层把新布局画好之后调用，恢复桌宠可见 */
export function revealPetWindow() {
  releasePetWindowHidden();
}

/**
 * 主形象切换后同步窗口尺寸。桌宠锚点相对窗口原点的偏移不变，
 * 因此保持窗口左上角即可让球/青蛙在屏幕上原位不动，只向右下扩容。
 */
export function setOverlayAppearance(appearance: string) {
  overlayAppearance = appearance === 'frog' ? 'frog' : 'moling';
  const win = overlay;
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const size = petExpanded ? expandedSize(petSide) : collapsedSize();
  petOffset = { x: 0, y: 0 };
  if (bounds.width === size.width && bounds.height === size.height) return;
  try {
    holdPetWindowHidden();
    win.setBounds({ x: bounds.x, y: bounds.y, ...size });
  } catch (err) {
    releasePetWindowHidden();
    log('window', '形象切换后调整窗口失败', { message: String(err) });
  }
  petScreen = null;
  // 形象切换时窗口尺寸会变，同样等渲染层画完再恢复（渲染层没回来由 700ms 兜底恢复）
  setTimeout(() => releasePetWindowHidden(), 240);
}
const SNAP_PX = 24;

let petExpanded = false;
let petSide: 'left' | 'right' = 'left';
/**
 * 桌宠在屏幕上的位置（CSS px/DIP，允许小数），是定位的唯一真源。
 * 以前每次开合都拿 getBounds() 反推位置：setBounds 只吃整数，DPR 非整数（125%/175%）时
 * 每次都会丢掉半个像素，连点十几次就累积成十几像素的“瞬移”。改成只读这里，取整误差就只影响单次，不会滚雪球。
 */
let petScreen: { x: number; y: number } | null = null;
let dragStart: { x: number; y: number } | null = null;
/** 拖动期间由主进程维护的目标位置，不读回窗口坐标（175% 下 getBounds 有 ±1 抖动） */
let dragPos: { x: number; y: number } | null = null;
/** 拖动期间固定窗口尺寸：Windows + 175% 下 setPosition 会让窗口每帧涨 1px，必须用 setBounds 钉住 */
let dragSize: { width: number; height: number } | null = null;
let lastDragDelta = { dx: 0, dy: 0 };
let consentDemo = false;
let consentLoaded = false;

/** CC_PET_DRAG_PROBE=1 时逐帧记录拖动三处坐标，用于定位方向/缩放问题 */
const dragProbe = process.env.CC_PET_DRAG_PROBE === '1';
let dragProbeSeq = 0;

const preloadPath = path.join(__dirname, '../preload/index.js');
const brandDir = path.join(__dirname, '../../resources/brand');

function loadPage(win: BrowserWindow, page: 'index.html' | 'splash.html' | 'overlay.html' | 'consent.html' | 'bubble.html' | 'float-note.html' | 'float-ai.html', query?: Record<string, string>) {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
    return win.loadURL(`${devUrl}/${page}${qs}`);
  }
  return win.loadFile(path.join(__dirname, `../renderer/${page}`), query ? { query } : undefined);
}

export function isQuitting() {
  return quitting;
}

export function markQuitting() {
  quitting = true;
}

export function getWorkbench(): BrowserWindow | null {
  return workbench;
}

export function getOverlay(): BrowserWindow | null {
  return overlay;
}

export function getConsentWindow(): BrowserWindow | null {
  return consentWin;
}

export function getBubbleWindow(): BrowserWindow | null {
  return bubbleWin;
}

export function getNoteWindow(): BrowserWindow | null {
  return noteWin;
}

export function getAiWindow(): BrowserWindow | null {
  return aiWin;
}

export function isNoteWindowVisible() {
  return Boolean(noteWin && !noteWin.isDestroyed() && noteWin.isVisible());
}

export function isAiWindowVisible() {
  return Boolean(aiWin && !aiWin.isDestroyed() && aiWin.isVisible());
}

export function hideBubbleWindow() {
  if (bubbleWin && !bubbleWin.isDestroyed() && bubbleWin.isVisible()) bubbleWin.hide();
}

/* ---------------- 笔记窗 / AI 窗（独立浮窗） ---------------- */

let floatPositionsLoaded = false;

function floatFile() {
  return path.join(app.getPath('userData'), 'float-windows.json');
}

function floatSizesFile() {
  return path.join(app.getPath('userData'), 'float-sizes.json');
}

function clampSize(value: unknown, min: number, max: number, fallback: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(clamp(n, min, Math.max(min, max)));
}

function ensureFloatSizes() {
  if (floatSizesLoaded) return;
  floatSizesLoaded = true;
  try {
    const file = floatSizesFile();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    for (const key of ['note', 'ai'] as FloatKey[]) {
      const item = raw?.[key] as { width?: unknown; height?: unknown } | undefined;
      if (item && Number.isFinite(Number(item.width)) && Number.isFinite(Number(item.height))) {
        floatSizes[key] = {
          width: clampSize(item.width, FLOAT_LIMITS.minWidth, FLOAT_LIMITS.maxWidth, FLOAT_SIZE.width),
          height: clampSize(item.height, FLOAT_LIMITS.minHeight, FLOAT_LIMITS.maxHeight, FLOAT_SIZE.height)
        };
      }
    }
    const pet = raw?.pet as { width?: unknown; height?: unknown } | undefined;
    if (pet && Number.isFinite(Number(pet.width)) && Number.isFinite(Number(pet.height))) {
      petPanelSize = {
        width: clampSize(pet.width, PET_PANEL_LIMITS.minWidth, PET_PANEL_LIMITS.maxWidth, PET_PANEL_DEFAULT.width),
        height: clampSize(pet.height, PET_PANEL_LIMITS.minHeight, PET_PANEL_LIMITS.maxHeight, PET_PANEL_DEFAULT.height)
      };
    }
  } catch (err) {
    log('float', '浮窗尺寸读取失败', { message: String(err) });
  }
}

function persistFloatSizes() {
  try {
    fs.writeFileSync(
      floatSizesFile(),
      JSON.stringify(
        {
          note: floatSizes.note ?? undefined,
          ai: floatSizes.ai ?? undefined,
          pet: petPanelSize
        },
        null,
        2
      )
    );
  } catch (err) {
    log('float', '浮窗尺寸写入失败', { message: String(err) });
  }
}

function scheduleSaveFloatSizes() {
  if (floatSizesSaveTimer) clearTimeout(floatSizesSaveTimer);
  floatSizesSaveTimer = setTimeout(() => {
    floatSizesSaveTimer = null;
    persistFloatSizes();
  }, 250);
}

function floatSize(key: FloatKey) {
  ensureFloatSizes();
  return floatSizes[key] ?? FLOAT_SIZE;
}

function ensureFloatPositions() {
  if (floatPositionsLoaded) return;
  floatPositionsLoaded = true;
  try {
    const file = floatFile();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { displayId?: string; x?: number; y?: number }>;
    for (const key of ['note', 'ai'] as FloatKey[]) {
      const item = raw?.[key];
      if (item && Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y))) {
        floatPositions[key] = {
          displayId: String(item.displayId || ''),
          x: Math.round(Number(item.x)),
          y: Math.round(Number(item.y))
        };
      }
    }
  } catch (err) {
    log('float', '浮窗位置读取失败', { message: String(err) });
  }
}

function persistFloatPositions() {
  try {
    fs.writeFileSync(floatFile(), JSON.stringify(floatPositions, null, 2));
  } catch (err) {
    log('float', '浮窗位置写入失败', { message: String(err) });
  }
}

function scheduleSaveFloat(key: FloatKey) {
  if (floatSaveTimers[key]) clearTimeout(floatSaveTimers[key] as NodeJS.Timeout);
  floatSaveTimers[key] = setTimeout(() => {
    floatSaveTimers[key] = null;
    persistFloatPositions();
  }, 300);
}

function defaultFloatPosition(key: FloatKey) {
  const anchor = overlay && !overlay.isDestroyed() ? overlay.getBounds() : screen.getPrimaryDisplay().workArea;
  const display = overlay && !overlay.isDestroyed() ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const gap = 16;
  const body = petBodySize();
  const size = floatSize(key);
  const petLeft = overlay && !overlay.isDestroyed() ? anchor.x + collapsedAnchor().x : area.x + Math.round(area.width / 2);
  const petTop = overlay && !overlay.isDestroyed() ? anchor.y + collapsedAnchor().y : area.y + Math.round(area.height / 2);
  const petCenterY = petTop + body.height / 2;
  const wantedX = key === 'note' ? petLeft - size.width - gap : petLeft + body.width + gap;
  const fallbackX = key === 'note' ? area.x + FLOAT_MARGIN : area.x + area.width - size.width - FLOAT_MARGIN;
  return {
    x: Math.round(clamp(wantedX, area.x + FLOAT_MARGIN, area.x + area.width - size.width - FLOAT_MARGIN) || fallbackX),
    y: Math.round(clamp(petCenterY - size.height / 2, area.y + FLOAT_MARGIN, area.y + area.height - size.height - FLOAT_MARGIN))
  };
}

/** 显示前夹取：显示器还在且至少 80px 可见；否则回默认位（桌宠旁边、按左右错开） */
function applyFloatPosition(win: BrowserWindow, key: FloatKey) {
  ensureFloatPositions();
  const size = floatSize(key);
  const saved = floatPositions[key];
  let x: number | null = null;
  let y: number | null = null;
  if (saved) {
    const display = screen.getAllDisplays().find((d) => String(d.id) === saved.displayId);
    if (display) {
      const area = display.workArea;
      const visibleX = Math.min(saved.x + size.width, area.x + area.width) - Math.max(saved.x, area.x);
      const visibleY = Math.min(saved.y + size.height, area.y + area.height) - Math.max(saved.y, area.y);
      if (visibleX >= FLOAT_VISIBLE_MIN && visibleY >= FLOAT_VISIBLE_MIN) {
        x = saved.x;
        y = saved.y;
      }
    }
  }
  if (x == null || y == null) {
    const def = defaultFloatPosition(key);
    x = def.x;
    y = def.y;
  }
  const bounds = { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  bounds.x = Math.round(clamp(bounds.x, area.x - size.width + FLOAT_VISIBLE_MIN, area.x + area.width - FLOAT_VISIBLE_MIN));
  bounds.y = Math.round(clamp(bounds.y, area.y, area.y + area.height - size.height));
  win.setBounds(bounds);
}

export interface FloatResizeResult {
  ok: boolean;
  width?: number;
  height?: number;
  message?: string;
}

/**
 * 手动调节三个悬浮窗尺寸（右下角拖拽）。
 * 笔记 / AI：保持左上角不动，限制在当前显示器工作区内；
 * 墨墨课程重点面板：保持桌宠锚点不动，右侧/左侧展开各自按面板外留白换算窗口大小。
 */
export function resizeFloatWindow(key: string, width: unknown, height: unknown): FloatResizeResult {
  if (key !== 'note' && key !== 'ai' && key !== 'pet') {
    return { ok: false, message: `未知悬浮窗：${String(key)}` };
  }
  const rawW = Number(width);
  const rawH = Number(height);
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
    return { ok: false, message: `尺寸必须是有限数字：${String(width)} × ${String(height)}` };
  }
  ensureFloatSizes();

  if (key === 'pet') {
    const win = overlay;
    if (!win || win.isDestroyed()) return { ok: false, message: '桌宠窗口不可用' };
    if (!petExpanded) return { ok: false, message: '请先展开课程重点面板' };
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const extraW = overlayAppearance === 'frog' ? 190 : petSide === 'right' ? 214 : 310;
    const extraH = overlayAppearance === 'frog' ? 24 : 48;
    const fixedLeftCanvas = overlayAppearance === 'moling' && petSide === 'left';
    const maxPanelW = fixedLeftCanvas ? PET_PANEL_LEFT_MAX_WIDTH : PET_PANEL_LIMITS.maxWidth;
    const maxW = fixedLeftCanvas
      ? maxPanelW
      : Math.max(PET_PANEL_LIMITS.minWidth, Math.min(maxPanelW, area.x + area.width - bounds.x - extraW));
    const maxH = Math.max(PET_PANEL_LIMITS.minHeight, Math.min(PET_PANEL_LIMITS.maxHeight, area.y + area.height - bounds.y - extraH));
    const nextW = clampSize(rawW, PET_PANEL_LIMITS.minWidth, maxW, petPanelSize.width);
    const nextH = clampSize(rawH, PET_PANEL_LIMITS.minHeight, maxH, petPanelSize.height);
    if (nextW === petPanelSize.width && nextH === petPanelSize.height) {
      return { ok: true, width: nextW, height: nextH };
    }
    petPanelSize = { width: nextW, height: nextH };
    const size = expandedSize(petSide);
    try {
      win.setBounds({ x: bounds.x, y: bounds.y, ...size });
    } catch (err) {
      return { ok: false, message: `调整桌宠面板失败：${String(err)}` };
    }
    scheduleSaveFloatSizes();
    return { ok: true, width: nextW, height: nextH };
  }

  const win = key === 'note' ? noteWin : aiWin;
  if (!win || win.isDestroyed()) {
    return { ok: false, message: key === 'note' ? '笔记本窗口尚未打开' : 'AI 对话窗口尚未打开' };
  }
  const bounds = win.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const maxW = Math.max(FLOAT_LIMITS.minWidth, Math.min(FLOAT_LIMITS.maxWidth, area.x + area.width - bounds.x));
  const maxH = Math.max(FLOAT_LIMITS.minHeight, Math.min(FLOAT_LIMITS.maxHeight, area.y + area.height - bounds.y));
  const nextW = clampSize(rawW, FLOAT_LIMITS.minWidth, maxW, floatSize(key).width);
  const nextH = clampSize(rawH, FLOAT_LIMITS.minHeight, maxH, floatSize(key).height);
  const current = floatSize(key);
  if (nextW === current.width && nextH === current.height) {
    return { ok: true, width: nextW, height: nextH };
  }
  floatSizes[key] = { width: nextW, height: nextH };
  try {
    win.setBounds({ x: bounds.x, y: bounds.y, width: nextW, height: nextH });
  } catch (err) {
    return { ok: false, message: `调整浮窗尺寸失败：${String(err)}` };
  }
  scheduleSaveFloatSizes();
  return { ok: true, width: nextW, height: nextH };
}

function clearFloatRefs(key: FloatKey) {
  if (key === 'note') {
    noteWin = null;
    noteLoad = null;
  } else {
    aiWin = null;
    aiLoad = null;
  }
}

/** 登记浮窗真正关闭后的通知（用于刷新工作台按钮状态） */
export function setFloatClosedListener(cb: (key: FloatKey) => void) {
  floatClosedListener = cb;
}

/** 登记桌宠隐藏通知（用于收起正在显示的气泡） */
export function setOverlayHiddenListener(cb: () => void) {
  overlayHiddenListener = cb;
}

function destroyFloatWindow(key: FloatKey) {
  const win = key === 'note' ? noteWin : aiWin;
  clearFloatRefs(key);
  if (!win || win.isDestroyed()) return;
  // 关闭前把位置/尺寸的防抖写入立即落盘，重建时按原样恢复
  flushFloatPositions();
  flushFloatSizes();
  try {
    win.destroy();
  } catch (err) {
    log('window', key === 'note' ? '笔记窗销毁失败' : 'AI 浮窗销毁失败', { message: String(err) });
  }
  log('window', key === 'note' ? '笔记窗已销毁' : 'AI 浮窗已销毁');
}

function ensureFloatWindow(key: FloatKey): BrowserWindow {
  const existing = key === 'note' ? noteWin : aiWin;
  if (existing && !existing.isDestroyed()) return existing;
  const size = floatSize(key);

  const win = new BrowserWindow({
    width: size.width,
    height: size.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: key === 'note' ? `${BRAND} · 笔记本` : `${BRAND} · AI 对话`,
    icon: path.join(brandDir, 'capture-light-256.png'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // 笔记/AI 不开启内容保护：用户需要截图笔记
  // 关闭浮窗即真正销毁窗口与渲染进程，释放常驻内存；数据/草稿在下次打开时恢复
  win.on('closed', () => {
    if (key === 'note' && noteWin === win) clearFloatRefs('note');
    if (key === 'ai' && aiWin === win) clearFloatRefs('ai');
    try {
      floatClosedListener?.(key);
    } catch {
      /* 监听方异常不影响窗口销毁 */
    }
  });
  win.on('moved', () => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const b = win.getBounds();
    floatPositions[key] = {
      displayId: String(screen.getDisplayMatching(b).id),
      x: Math.round(b.x),
      y: Math.round(b.y)
    };
    scheduleSaveFloat(key);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (key === 'note') {
    noteWin = win;
    noteLoad = loadPage(win, 'float-note.html').then(() => undefined);
  } else {
    aiWin = win;
    aiLoad = loadPage(win, 'float-ai.html').then(() => undefined);
  }
  log('window', key === 'note' ? '笔记窗已创建' : 'AI 浮窗已创建', { ...size });
  return win;
}

export async function showFloatWindow(key: FloatKey): Promise<BrowserWindow> {
  const win = ensureFloatWindow(key);
  const load = key === 'note' ? noteLoad : aiLoad;
  if (load) await load;
  if (win.isDestroyed()) return win;
  applyFloatPosition(win, key);
  if (!win.isVisible()) win.showInactive();
  try {
    win.moveTop();
  } catch {
    /* 窗口管理拒绝置前时忽略 */
  }
  log('window', key === 'note' ? '笔记窗已显示' : 'AI 浮窗已显示', win.getBounds());
  return win;
}

export function hideFloatWindow(key: FloatKey) {
  destroyFloatWindow(key);
}

export function hideAiWindow() {
  hideFloatWindow('ai');
}

/** 退出前把 300ms 防抖里的位置立即落盘 */
export function flushFloatPositions() {
  for (const key of ['note', 'ai'] as FloatKey[]) {
    if (floatSaveTimers[key]) {
      clearTimeout(floatSaveTimers[key] as NodeJS.Timeout);
      floatSaveTimers[key] = null;
    }
  }
  ensureFloatPositions();
  persistFloatPositions();
}

/** 退出前把 250ms 防抖里的尺寸立即落盘 */
export function flushFloatSizes() {
  if (floatSizesSaveTimer) {
    clearTimeout(floatSizesSaveTimer);
    floatSizesSaveTimer = null;
  }
  ensureFloatSizes();
  persistFloatSizes();
}

/** 气泡窗口只在首次显示时加载，之后复用；加载完成前不发送数据，避免丢首帧 */
export async function ensureBubbleWindow(): Promise<BrowserWindow> {
  if (!bubbleWin || bubbleWin.isDestroyed()) {
    bubbleWin = new BrowserWindow({
      width: BUBBLE_WIDTH,
      height: BUBBLE_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      title: `${BRAND} · 气泡`,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true
      }
    });
    bubbleWin.setAlwaysOnTop(true, 'screen-saver');
    bubbleWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    bubbleWin.setContentProtection(contentProtectionEnabled());
    bubbleWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    bubbleLoad = loadPage(bubbleWin, 'bubble.html').then(() => undefined);
    log('window', '气泡窗口已创建', { width: BUBBLE_WIDTH, height: BUBBLE_HEIGHT });
  }
  await bubbleLoad;
  return bubbleWin;
}

/**
 * 气泡自适应摆放（只动气泡窗口，不动桌宠窗口）：
 * 向上 → 侧边 → 缩小压到屏幕 75% 安全线。
 * anchor 用于拖动过程中直接传入已知的整数化桌宠矩形，避免读回窗口坐标带来的 ±1 抖动。
 */
export function computeBubblePlacement(
  width = BUBBLE_WIDTH,
  preferredHeight = BUBBLE_HEIGHT,
  anchor?: { x: number; y: number; width: number; height: number }
): BubblePlacement {
  const anchorWin = overlay && !overlay.isDestroyed() ? overlay : null;
  const bounds = anchor ?? (anchorWin ? anchorWin.getBounds() : { x: 0, y: 0, ...collapsedSize() });
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  const safeBottom = area.y + Math.round(area.height * 0.75);
  // 桌宠折叠画布内的实心区域
  const body = petBodySize();
  const petRect = {
    left: bounds.x + collapsedAnchor().x,
    top: bounds.y + collapsedAnchor().y,
    width: body.width,
    height: body.height + 2
  };
  const petRight = petRect.left + petRect.width;
  const petCenterX = petRect.left + petRect.width / 2;
  const gap = 10;
  const clampX = (x: number) => Math.round(clamp(x, area.x + 4, area.x + area.width - width - 4));

  const up = { x: clampX(petCenterX - width / 2), y: Math.round(petRect.top - gap - preferredHeight), width, height: preferredHeight };
  if (up.y >= area.y + 4 && up.y + up.height <= safeBottom) {
    return { ...up, placement: 'up', safeBottom, petRect };
  }

  const sideY = Math.round(clamp(petRect.top + (petRect.height - preferredHeight) / 2, area.y + 4, Math.max(area.y + 4, safeBottom - preferredHeight)));
  const right = { x: petRight + gap, y: sideY, width, height: preferredHeight };
  if (right.x + width <= area.x + area.width - 4) {
    return { ...right, placement: 'side', safeBottom, petRect };
  }
  const left = { x: petRect.left - gap - width, y: sideY, width, height: preferredHeight };
  if (left.x >= area.x + 4) {
    return { ...left, placement: 'side', safeBottom, petRect };
  }

  const available = safeBottom - (area.y + 4);
  const height = Math.round(clamp(available, BUBBLE_MIN_HEIGHT, Math.min(BUBBLE_COMPACT_HEIGHT, preferredHeight)));
  const y = Math.round(Math.max(area.y + 4, safeBottom - height));
  return {
    x: clampX(petCenterX - width / 2),
    y,
    width,
    height,
    placement: available < BUBBLE_MIN_HEIGHT ? 'clamped-min' : 'clamped',
    safeBottom,
    petRect
  };
}

/** 显示气泡时记录实际高度：拖动跟随时沿用同样的高度，避免压线态突然变高 */
export function setBubbleHeightHint(height: number) {
  bubbleHeightHint = Math.round(clamp(Number(height) || BUBBLE_HEIGHT, BUBBLE_MIN_HEIGHT, BUBBLE_HEIGHT));
}

/** 新气泡重新从常规高度开始试摆放，避免上一条压线的高度一直沿用 */
export function resetBubbleHeightHint() {
  bubbleHeightHint = BUBBLE_HEIGHT;
}

/** 主进程显示气泡后同步已写入的矩形，避免第一次拖动时多写一帧 */
export function noteBubbleRect(rect: { x: number; y: number; width: number; height: number }) {
  bubbleLastRect = {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height)
  };
}

function sameRect(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * 把气泡窗口重新摆到桌宠旁边。
 * - 拖动/吸附/展开定位后调用，保证气泡不会和桌宠脱节；
 * - 只写整数坐标（Electron setBounds 只吃整数，175% 下小数会崩主进程）；
 * - 同一矩形不重复写，降低拖动期间的无意义窗口调用。
 */
export function repositionBubble(anchor?: { x: number; y: number; width: number; height: number }): BubblePlacement | null {
  const win = bubbleWin;
  if (!win || win.isDestroyed() || !win.isVisible()) return null;
  const placement = computeBubblePlacement(BUBBLE_WIDTH, bubbleHeightHint, anchor);
  const next = {
    x: Math.round(placement.x),
    y: Math.round(placement.y),
    width: Math.round(placement.width),
    height: Math.round(placement.height)
  };
  if (bubbleLastRect && sameRect(bubbleLastRect, next)) return placement;
  bubbleLastRect = next;
  try {
    win.setBounds(next);
  } catch (err) {
    log('bubble', '气泡跟随失败', { message: String(err), rect: next });
  }
  return placement;
}

export function isPetExpanded() {
  return petExpanded;
}

export function getPetSide() {
  return petSide;
}

export function getPetPanelSize() {
  ensureFloatSizes();
  return { ...petPanelSize };
}

export function getWorkbenchActive(): boolean {
  const win = workbench;
  return Boolean(
    win &&
      !win.isDestroyed() &&
      win.isVisible() &&
      !win.isMinimized() &&
      !workbenchPowerSuspended
  );
}

function sendWorkbenchActive() {
  const win = workbench;
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
  try {
    win.webContents.send('cc:workbench.active', getWorkbenchActive());
  } catch {
    /* 窗口销毁过程中忽略 */
  }
}

export function setWorkbenchPowerSuspended(suspended: boolean) {
  const next = Boolean(suspended);
  if (workbenchPowerSuspended === next) return;
  workbenchPowerSuspended = next;
  sendWorkbenchActive();
}

export function createWorkbench(options: { showOnReady?: boolean } = {}): BrowserWindow {
  if (workbench && !workbench.isDestroyed()) return workbench;
  const showOnReady = options.showOnReady !== false;

  workbench = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: BRAND,
    icon: path.join(brandDir, 'capture-light-256.png'),
    backgroundColor: '#f7fbf8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true
    }
  });

  workbench.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      workbench?.hide();
      log('window', '工作台已隐藏到托盘');
    }
  });

  workbench.once('ready-to-show', () => {
    workbenchReady = true;
    if (showOnReady) {
      workbench?.show();
      log('window', '工作台已显示');
    }
    const cb = workbenchReadyCallback;
    workbenchReadyCallback = null;
    cb?.();
  });

  // 工作台不进入屏幕采集，避免盖在视频上时污染课件截帧
  // 例外：CC_DISABLE_CONTENT_PROTECTION=1，或设置里打开了「允许录屏与截图」
  workbench.setContentProtection(contentProtectionEnabled());

  workbench.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  workbench.webContents.on('did-finish-load', () => sendWorkbenchActive());
  workbench.on('show', () => sendWorkbenchActive());
  workbench.on('hide', () => sendWorkbenchActive());
  workbench.on('minimize', () => sendWorkbenchActive());
  workbench.on('restore', () => sendWorkbenchActive());
  workbench.on('closed', () => sendWorkbenchActive());
  void loadPage(workbench, 'index.html');
  return workbench;
}

/**
 * 设置里切换「允许录屏与截图」后立刻生效：不重启，直接改现有窗口的采集亲和性。
 * 说明：只影响屏幕采集里的可见性，不改变窗口显示与交互。
 */
export function applyContentProtection(): boolean {
  const protect = contentProtectionEnabled();
  for (const win of [workbench, overlay, consentWin, bubbleWin, noteWin, aiWin, splash]) {
    if (!win || win.isDestroyed()) continue;
    try {
      win.setContentProtection(protect);
    } catch {
      /* 个别窗口不支持时跳过 */
    }
  }
  log('window', protect ? '已恢复禁止截屏保护' : '已允许录屏与截图');
  return protect;
}

export function showWorkbench() {
  const win = createWorkbench();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  try {
    // 开场结束销毁顶层 splash 时，Windows 可能把焦点还给之前的窗口；
    // 再抬一次工作台，保证用户看到的是主界面。
    win.moveTop();
  } catch {
    /* 窗口管理拒绝置前时忽略 */
  }
}

/** 工作台 DOM 是否已经可以显示（ready-to-show） */
export function isWorkbenchReady() {
  return workbenchReady;
}

/** 工作台 ready-to-show 回调；已就绪时立即执行 */
export function onceWorkbenchReady(cb: () => void) {
  if (workbenchReady) {
    cb();
    return;
  }
  workbenchReadyCallback = cb;
}

/** 化开开始时先显示工作台骨架，但不抢焦点（焦点留给透明 splash 下面透出） */
export function showWorkbenchInactive() {
  const win = workbench;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.showInactive();
}

/* ---------------- 开场 splash 窗口 ---------------- */

/**
 * 独立透明 splash 窗口：默认与工作台同 bounds，确保多显示器/DPI 下完全重合。
 * 只负责显示开场页，窗口生命周期/时序全部由主进程管理。
 */
export function createSplashWindow(
  query: Record<string, string>,
  onGone: () => void,
  bounds?: { x: number; y: number; width: number; height: number }
): BrowserWindow | null {
  if (splash && !splash.isDestroyed()) return splash;

  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.max(320, Math.round(bounds?.width ?? Math.min(1100, area.width)));
  const height = Math.max(240, Math.round(bounds?.height ?? Math.min(720, area.height)));
  const x = Math.round(bounds?.x ?? area.x + (area.width - width) / 2);
  const y = Math.round(bounds?.y ?? area.y + (area.height - height) / 2);

  try {
    splash = new BrowserWindow({
      width,
      height,
      x,
      y,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      title: BRAND,
      icon: path.join(brandDir, 'capture-light-256.png'),
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true
      }
    });
  } catch (err) {
    log('splash', '开场窗口创建失败', { message: String(err).slice(0, 240) });
    splash = null;
    return null;
  }

  splash.setAlwaysOnTop(true, splashTopmostLevel);
  splash.setIgnoreMouseEvents(true, { forward: true });
  splash.setContentProtection(contentProtectionEnabled());
  splash.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  splash.once('ready-to-show', () => {
    if (!splash || splash.isDestroyed()) return;
    splash.showInactive();
    // showInactive 之后再次置顶：Windows 上先 show 再 setAlwaysOnTop 才稳定
    try {
      splash.setAlwaysOnTop(true, splashTopmostLevel);
      splash.moveTop();
    } catch {
      /* 窗口管理拒绝置顶时忽略 */
    }
    log('splash', '开场窗口已显示', { width, height, x, y, alignedToWorkbench: Boolean(bounds) });
  });

  splash.on('closed', () => {
    splash = null;
  });

  splash.webContents.on('render-process-gone', (_event, details) => {
    log('splash', '开场渲染进程退出', { reason: details?.reason });
    onGone();
  });
  splash.webContents.on('console-message', (_event, level, message) => {
    // 只记录 warning/error，用于发现开场页资源或脚本加载问题
    if (level >= 2) log('splash', '开场页控制台', { level, message: String(message).slice(0, 500) });
  });
  splash.webContents.on('did-fail-load', (_event, code, description) => {
    log('splash', '开场页加载失败', { code, description });
    onGone();
  });
  splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  void loadPage(splash, 'splash.html', query);
  // 先显示透明窗口（此时页面还没有内容），并抬到最上层；
  // ready-to-show 后会再抬一次，避免被先创建的全屏背景窗口压住。
  splash.showInactive();
  try {
    splash.setAlwaysOnTop(true, 'floating');
    splash.moveTop();
  } catch {
    /* 忽略窗口管理拒绝 */
  }
  return splash;
}

export function getSplashWindow(): BrowserWindow | null {
  return splash;
}

export function destroySplashWindow() {
  const win = splash;
  splash = null;
  if (win && !win.isDestroyed()) {
    try {
      win.destroy();
    } catch {
      /* 已销毁则忽略 */
    }
  }
}

/** 桌宠 IPC 统一错误码：非法参数返回错误码，绝不让异常冒泡成主进程未捕获异常 */
export type PetIpcCode =
  | 'E_BAD_ARGS'
  | 'E_NO_WINDOW'
  | 'E_NO_DRAG_START'
  | 'E_SET_BOUNDS';

export type PetIpcResult =
  | { ok: true; side?: 'left' | 'right'; x?: number; y?: number; offsetX?: number; offsetY?: number }
  | { ok: false; code: PetIpcCode; message: string };

/**
 * 校验 IPC 传来的数字。
 * Electron 32 的 BrowserWindow.setPosition/setBounds 只接受整数：小数、NaN、Infinity
 * 都会抛 "Error processing argument at index N, conversion failure from"，
 * 在 ipcMain 监听器里就是未捕获异常（整窗弹错误框）。
 * 高分屏（如 175%）下 pointer 的 screenX/screenY 是 CSS px，天然带小数，必须在这里挡掉。
 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function virtualBounds() {
  const displays = screen.getAllDisplays();
  const left = Math.min(...displays.map((d) => d.workArea.x));
  const top = Math.min(...displays.map((d) => d.workArea.y));
  const right = Math.max(...displays.map((d) => d.workArea.x + d.workArea.width));
  const bottom = Math.max(...displays.map((d) => d.workArea.y + d.workArea.height));
  return { left, top, right, bottom };
}

function clampToDisplays(x: number, y: number, width: number, height: number) {
  const bounds = virtualBounds();
  return {
    x: clamp(x, bounds.left, bounds.right - width),
    y: clamp(y, bounds.top, bounds.bottom - height)
  };
}

function displayIdOf(x: number, y: number) {
  return String(screen.getDisplayNearestPoint({ x, y }).id);
}

export function createOverlay(): BrowserWindow {
  if (overlay && !overlay.isDestroyed()) return overlay;
  ensureFloatSizes();

  const primary = screen.getPrimaryDisplay();
  const area = primary.workArea;
  const size = collapsedSize();
  const defaultPos = {
    x: area.x + area.width - size.width - 24,
    y: area.y + area.height - size.height - 40
  };
  const saved = loadPetPosition(String(primary.id));
  const pos = clampToDisplays(
    saved?.x ?? defaultPos.x,
    saved?.y ?? defaultPos.y,
    size.width,
    size.height
  );

  // 新建窗口时以窗口位置为准重建 petScreen（之后开合都走这份坐标）
  petScreen = null;
  petOffset = { x: 0, y: 0 };

  overlay = new BrowserWindow({
    width: size.width,
    height: size.height,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: BRAND,
    icon: path.join(brandDir, 'capture-light-256.png'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true
    }
  });

  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // 桌宠常驻置顶，必须排除在屏幕采集之外，否则会印在每一张课件截图上
  overlay.setContentProtection(contentProtectionEnabled());

  // 显式通知渲染层窗口显隐：hide() 不一定会触发页面 visibilitychange，
  // 桌宠据此暂停/恢复 WebGL 渲染循环，避免隐藏后仍持续吃 GPU。
  const notifyOverlayVisibility = (visible: boolean) => {
    if (!overlay || overlay.isDestroyed()) return;
    overlay.webContents.send('cc:overlay.visibility', visible);
  };
  overlay.on('show', () => notifyOverlayVisibility(true));
  overlay.on('hide', () => {
    notifyOverlayVisibility(false);
    hideBubbleWindow();
    try {
      overlayHiddenListener?.();
    } catch {
      /* 监听方异常不影响桌宠隐藏 */
    }
  });

  overlay.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      overlay?.hide();
      log('window', '桌宠已隐藏');
    }
  });

  overlay.once('ready-to-show', () => {
    overlay?.showInactive();
    // Windows 上 setAlwaysOnTop 只是 HWND_TOPMOST，会被后激活的置顶窗口压下去；
    // 看门狗负责爬回来，全屏侦测负责让位。
    keepTopmost(overlay);
    startFullscreenYield(() => overlay);
    // 默认整窗穿透，渲染进程检测到指针进入桌宠/面板后再开启命中
    overlay?.setIgnoreMouseEvents(true, { forward: true });
    log('window', '桌宠已显示（穿透模式）', {
      width: size.width,
      height: size.height,
      x: overlay?.getPosition()[0],
      y: overlay?.getPosition()[1]
    });
  });

  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void loadPage(overlay, 'overlay.html');
  return overlay;
}

export function showOverlay() {
  const win = createOverlay();
  if (win.isDestroyed()) return;
  // 上次开合如果没等到渲染层回来，窗口可能还停在整窗透明状态，显示前必须归位
  releasePetWindowHidden();
  win.showInactive();
  win.setIgnoreMouseEvents(true, { forward: true });
  // show 之后置顶位会落到本轮置顶窗口的末尾，必须补一次
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
}

export function toggleOverlayVisible() {
  const win = overlay;
  if (!win || win.isDestroyed()) {
    createOverlay();
    return;
  }
  if (win.isVisible()) {
    win.hide();
    hideConsentWindow();
    log('window', '桌宠手动隐藏');
  } else {
    showOverlay();
    log('window', '桌宠手动显示');
  }
}

export function setOverlayHit(hit: boolean) {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.setIgnoreMouseEvents(!hit, { forward: true });
}

/**
 * 展开/收起面板。桌宠在屏幕上的位置保持不变：
 * 折叠桌宠锚点 (x+44, y+136)；展开右 (x+20+24, y-144+280)、展开左 (x-328+372, y-144+280)。
 */
export function setPetExpanded(expanded: boolean): PetIpcResult {
  const win = overlay;
  if (!win || win.isDestroyed()) {
    return { ok: false, code: 'E_NO_WINDOW', message: '桌宠窗口不可用' };
  }
  ensureFloatSizes();
  if (expanded === petExpanded) {
    return { ok: true, side: petSide, offsetX: petOffset.x, offsetY: petOffset.y };
  }

  // 位置只从 petScreen 取，绝不再用 getBounds() 反推（见 petScreen 注释）
  if (!petScreen) syncPetScreen();
  const origin = petScreen ?? { x: 0, y: 0 };
  const display = screen.getDisplayNearestPoint({ x: Math.round(origin.x), y: Math.round(origin.y) });
  const area = display.workArea;

  let size: { width: number; height: number };
  let anchor: { x: number; y: number };
  if (expanded) {
    // 折叠窗口中心 ≈ petScreen + (宽/2 - 折叠锚点x)，用它决定面板朝哪边开
    const collapsed = collapsedAnchor();
    const petCenterX = origin.x + collapsedSize().width / 2 - collapsed.x;
    petSide = petCenterX < area.x + area.width / 2 ? 'right' : 'left';
    anchor = expandedAnchor(petSide);
    size = expandedSize(petSide);
  } else {
    anchor = expandedAnchor(petSide);
    size = collapsedSize();
  }
  // 收起时角色画在折叠锚点上，开合时角色画在展开锚点上
  const placed = expanded ? anchor : collapsedAnchor();
  const clamped = clampToDisplays(origin.x - placed.x, origin.y - placed.y, size.width, size.height);
  // setBounds 与 setPosition 一样只吃整数，DPR 非整数时 getBounds 可能带小数
  const target = { x: Math.round(clamped.x), y: Math.round(clamped.y), ...size };
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    return { ok: false, code: 'E_BAD_ARGS', message: `展开定位非法：x=${clamped.x} y=${clamped.y}` };
  }
  // 墨墨需要屏幕位置严格不跳：把取整与屏幕钳制的残差交给渲染层做 translate 补偿
  const offset =
    overlayAppearance === 'moling'
      ? { x: round1(origin.x - (target.x + placed.x)), y: round1(origin.y - (target.y + placed.y)) }
      : { x: 0, y: 0 };
  try {
    // 改尺寸/换位的那一瞬间，Windows 会把上一帧的画面拉伸铺满新尺寸（折叠态是一颗被放大的墨墨，
    // 展开态是一整块被压扁的面板），这就是用户看到的"虚影"，而且它发生在合成层，页面里怎么藏都盖不住。
    // 所以这里直接把整窗透明度压到 0，等渲染层把新布局画好再让渲染层调用 revealPetWindow() 恢复。
    holdPetWindowHidden();
    win.setBounds(target);
  } catch (err) {
    releasePetWindowHidden();
    return { ok: false, code: 'E_SET_BOUNDS', message: String(err) };
  }
  // 展开态下气泡本来就会被收起；只在折叠态同步位置，避免用折叠锚点算展开画布
  if (!expanded) repositionBubble(target);

  petOffset = offset;
  petExpanded = expanded;
  log('window', expanded ? '桌宠面板展开' : '桌宠面板收起', {
    side: petSide,
    offset,
    ...win.getBounds()
  });
  return { ok: true, side: petSide, offsetX: offset.x, offsetY: offset.y };
}

export function beginPetDrag(): PetIpcResult {
  const win = overlay;
  if (!win || win.isDestroyed()) {
    return { ok: false, code: 'E_NO_WINDOW', message: '桌宠窗口不可用' };
  }
  const bounds = win.getBounds();
  // 用设计尺寸而不是 getBounds 的读回值：175% 下 DIP 取整会把窗口尺寸读大一点，
  // 再拿这个值 setBounds 会形成“每次拖动长 1px”的正反馈，必须用固定尺寸打断。
  dragStart = { x: Math.round(bounds.x), y: Math.round(bounds.y) };
  dragPos = { ...dragStart };
  const petSize = petExpanded ? expandedSize() : collapsedSize();
  dragSize = { width: petSize.width, height: petSize.height };
  lastDragDelta = { dx: 0, dy: 0 };
  dragProbeSeq = 0;
  if (dragProbe) {
    const display = screen.getDisplayMatching(bounds);
    log('pet-drag-probe', 'begin', {
      startDIP: dragStart,
      boundsDIP: bounds,
      sizeDIP: win.getSize(),
      physRect: screen.dipToScreenRect(null, bounds),
      scaleFactor: display.scaleFactor,
      workAreaDIP: display.workArea,
      workAreaPhys: screen.dipToScreenRect(null, display.workArea),
      cssVsDip: `devicePixelRatio=${screen.getPrimaryDisplay().scaleFactor}`,
      unit: 'DIP'
    });
  }
  return { ok: true };
}

export function movePetDrag(dx: unknown, dy: unknown, meta?: unknown): PetIpcResult {
  const win = overlay;
  if (!win || win.isDestroyed()) {
    return { ok: false, code: 'E_NO_WINDOW', message: '桌宠窗口不可用' };
  }
  if (!dragStart || !dragPos || !dragSize) {
    return { ok: false, code: 'E_NO_DRAG_START', message: '拖动尚未开始' };
  }
  const ex = toFiniteNumber(dx);
  const ey = toFiniteNumber(dy);
  if (ex === null || ey === null) {
    return { ok: false, code: 'E_BAD_ARGS', message: `拖动增量必须是有限数字：dx=${String(dx)} dy=${String(dy)}` };
  }

  // 渲染层给的是相对按下点的累计位移（CSS px，与主进程 DIP 同单位）；这里只取本帧增量，
  // 再叠加主进程自己维护的位置。既不会因为窗口被 clamp 丢位移，也不依赖 getBounds 的读回值。
  // 首帧真正开始移动时校准一次 petScreen：窗口可能被外部移动过（贴边吸附、换显示器）。
  if (lastDragDelta.dx === 0 && lastDragDelta.dy === 0) syncPetScreen();
  const stepX = ex - lastDragDelta.dx;
  const stepY = ey - lastDragDelta.dy;
  lastDragDelta = { dx: ex, dy: ey };

  const size = dragSize;
  const raw = clampToDisplays(dragPos.x + stepX, dragPos.y + stepY, size.width, size.height);
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
    return { ok: false, code: 'E_BAD_ARGS', message: `拖动目标坐标非法：x=${raw.x} y=${raw.y}` };
  }
  // 内部位置保留小数，避免每帧取整把 1.5x 下的 0.6667 累积成 1px 误差；只在写窗口时取整
  dragPos = { x: raw.x, y: raw.y };
  const next = { x: Math.round(raw.x), y: Math.round(raw.y) };
  try {
    // 必须用 setBounds 钉住宽高：175% 缩放下 setPosition 每次都会让窗口涨 1px，
    // 窗口变大后 clamp 边界反向收缩，就会出现“往右拖往左移”。
    win.setBounds({ x: next.x, y: next.y, width: size.width, height: size.height });
  } catch (err) {
    return { ok: false, code: 'E_SET_BOUNDS', message: String(err) };
  }
  // 气泡是独立窗口，必须跟着桌宠一起走，否则拖动时两者会脱节
  repositionBubble({ x: next.x, y: next.y, width: size.width, height: size.height });
  if (dragProbe && dragProbeSeq < 40) {
    dragProbeSeq += 1;
    const m = meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : null;
    const vb = virtualBounds();
    log('pet-drag-probe', 'move', {
      seq: dragProbeSeq,
      rendererCSS: m
        ? {
            startScreenX: m.startScreenX,
            screenX: m.screenX,
            cumulativeX: ex,
            cumulativeY: ey,
            dpr: m.dpr,
            unit: 'CSS px'
          }
        : null,
      stepDIP: { x: stepX, y: stepY },
      startX: dragStart.x,
      maxX: vb.right - size.width,
      sizeDIP: size,
      setBoundsDIP: next,
      windowAfterDIP: { x: Math.round(win.getBounds().x), y: Math.round(win.getBounds().y) },
      unit: 'DIP'
    });
  }
  return { ok: true, ...next };
}

export function endPetDrag(): PetIpcResult {
  const win = overlay;
  const size = dragSize;
  const base = dragPos;
  dragStart = null;
  dragPos = null;
  dragSize = null;
  lastDragDelta = { dx: 0, dy: 0 };
  if (!win || win.isDestroyed()) {
    return { ok: false, code: 'E_NO_WINDOW', message: '桌宠窗口不可用' };
  }
  const bounds = win.getBounds();
  const current = base ?? { x: Math.round(bounds.x), y: Math.round(bounds.y) };
  const display = screen.getDisplayMatching({ ...current, width: bounds.width, height: bounds.height });
  const area = display.workArea;
  const width = size?.width ?? bounds.width;
  const height = size?.height ?? bounds.height;
  let x = Math.round(current.x);
  let y = Math.round(current.y);
  if (Math.abs(x - area.x) <= SNAP_PX) x = area.x;
  if (Math.abs(x + width - (area.x + area.width)) <= SNAP_PX) x = area.x + area.width - width;
  if (Math.abs(y - area.y) <= SNAP_PX) y = area.y;
  if (Math.abs(y + height - (area.y + area.height)) <= SNAP_PX) y = area.y + area.height - height;
  // 无论读回的坐标是否相同都写一次：快速连发时窗口管理器可能还没消化最后几帧
  try {
    win.setBounds({ x, y, width, height });
  } catch (err) {
    return { ok: false, code: 'E_SET_BOUNDS', message: String(err) };
  }
  // 吸附后位置会变，气泡要跟到最终位置
  repositionBubble({ x, y, width, height });
  // 窗口被真正挪动过，重新校准角色屏幕坐标（拖动是唯一会改变 petScreen 的操作）。
  // 注意不能清 petOffset：渲染层的 translate 补偿还在生效，清了会和实际画面错开。
  syncPetScreen();
  savePetPosition(String(display.id), x, y);
  return { ok: true, x, y };
}

export function createConsentWindow(): BrowserWindow {
  if (consentWin && !consentWin.isDestroyed()) return consentWin;

  consentWin = new BrowserWindow({
    width: 428,
    height: 276,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: `${BRAND} · 伴学询问`,
    icon: path.join(brandDir, 'capture-light-256.png'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true
    }
  });

  consentWin.setAlwaysOnTop(true, 'screen-saver');
  consentWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (contentProtectionEnabled()) consentWin.setContentProtection(true);

  consentWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      consentWin?.hide();
    }
  });

  consentWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  consentWin.webContents.on('did-fail-load', (_event, code, description, url) => {
    log('consent', '页面加载失败', { code, description, url });
  });
  consentWin.webContents.on('render-process-gone', (_event, details) => {
    log('consent', '渲染进程退出', details);
  });
  return consentWin;
}

function positionConsentWindow() {
  const win = consentWin;
  if (!win || win.isDestroyed()) return;
  const anchor = overlay && !overlay.isDestroyed() ? overlay.getBounds() : null;
  const display = anchor ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const [width, height] = win.getSize();
  // 同 setPosition 的 175% 尺寸漂移问题：授权窗也用 setBounds 显式钉住宽高
  win.setBounds({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(clamp(area.y + 96, area.y, area.y + area.height - height)),
    width,
    height
  });
}

/** 通知授权窗渲染进程复位 busy/error：同一个窗口复用，第二次弹出不能继承上次的“开启中…”状态 */
function resetConsentUi(win: BrowserWindow) {
  try {
    if (!win.webContents || win.webContents.isDestroyed()) return;
    win.webContents.send('cc:consent.reset');
  } catch {
    /* 窗口正在销毁时忽略 */
  }
}

export function showConsentWindow(demo = false) {
  const win = createConsentWindow();
  if (win.isDestroyed()) return;
  positionConsentWindow();

  if (!consentLoaded || consentDemo !== demo) {
    consentLoaded = true;
    consentDemo = demo;
    void loadPage(win, 'consent.html', demo ? { demo: '1' } : undefined)
      .then(() => {
        if (win.isDestroyed()) return;
        win.show();
        win.focus();
        resetConsentUi(win);
        log('consent', '授权窗已显示', {
          demo,
          visible: win.isVisible(),
          url: win.webContents.getURL()
        });
      })
      .catch((err) => log('consent', '授权窗加载失败', { demo, message: String(err) }));
    return;
  }

  if (win.isVisible()) return;
  win.show();
  win.focus();
  resetConsentUi(win);
}

export function hideConsentWindow() {
  if (consentWin && !consentWin.isDestroyed() && consentWin.isVisible()) {
    // 关闭时也复位，避免再次打开时按钮仍停留在上一次的 loading 态
    resetConsentUi(consentWin);
    consentWin.hide();
  }
}


