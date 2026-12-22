import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';

/**
 * 工作台界面设置：会话栏宽度/三档折叠态、主导航折叠态。
 * 独立于 pet-settings.json，避免桌宠与工作台互相覆盖。
 */
export type ChatSidebarMode = 'expanded' | 'rail' | 'hidden';
export type PondMode = 'full' | 'lite' | 'off';
export type BackgroundTheme = 'basic' | 'white' | 'lotus' | 'moon';

export interface WorkbenchSettings {
  chatSidebarWidth: number;
  /** expanded=展开，rail=64px 图标条，hidden=完全收起（左缘热区/把手唤出） */
  chatSidebarMode: ChatSidebarMode;
  /** 最左侧主导航是否完全收起 */
  navCollapsed: boolean;
  showMessageMeta: boolean;
  /** 对话页动态背景：完整 / 精简 / 关闭 */
  pondMode: PondMode;
  /** 对话页背景主题：基础黑 / 基础白 / 荷塘 / 月夜 */
  backgroundTheme: BackgroundTheme;
  /** 启动时是否播放墨墨开场动画；关闭后直接进入工作台 */
  splashEnabled: boolean;
  /** 开场时在角色周围加一层极淡的径向压暗，提升浅色壁纸下的可读性；默认关闭 */
  splashBacking: boolean;
  /**
   * 允许录屏与截图：打开后不再给窗口设 WDA_EXCLUDEFROMCAPTURE，
   * 录屏/截图能拍到自己，用于演示、教学录制与自动化验收。默认关闭（保持隐私）。
   */
  allowScreenCapture: boolean;
}

const DEFAULTS: WorkbenchSettings = {
  chatSidebarWidth: 264,
  chatSidebarMode: 'expanded',
  navCollapsed: false,
  showMessageMeta: true,
  pondMode: 'full',
  // 新装默认基本主题；老配置里显式写入的 lotus / moon 仍按原值保留
  backgroundTheme: 'basic',
  splashEnabled: true,
  splashBacking: false,
  allowScreenCapture: false
};

let cache: WorkbenchSettings | null = null;

function file() {
  return path.join(app.getPath('userData'), 'workbench-settings.json');
}

function clampWidth(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS.chatSidebarWidth;
  return Math.max(200, Math.min(420, Math.round(n)));
}

function normalizeMode(data: Record<string, unknown>): ChatSidebarMode {
  const mode = data.chatSidebarMode;
  if (mode === 'expanded' || mode === 'rail' || mode === 'hidden') return mode;
  // 旧版本只有布尔折叠态：true 对应图标条，false 对应展开
  return data.chatSidebarCollapsed === true ? 'rail' : 'expanded';
}

function normalize(raw: unknown): WorkbenchSettings {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    chatSidebarWidth: clampWidth(data.chatSidebarWidth),
    chatSidebarMode: normalizeMode(data),
    navCollapsed: Boolean(data.navCollapsed),
    showMessageMeta: data.showMessageMeta == null ? DEFAULTS.showMessageMeta : Boolean(data.showMessageMeta),
    pondMode:
      data.pondMode === 'full' || data.pondMode === 'lite' || data.pondMode === 'off'
        ? data.pondMode
        : DEFAULTS.pondMode,
    backgroundTheme:
      data.backgroundTheme === 'basic' ||
      data.backgroundTheme === 'white' ||
      data.backgroundTheme === 'lotus' ||
      data.backgroundTheme === 'moon'
        ? data.backgroundTheme
        : DEFAULTS.backgroundTheme,
    splashEnabled: data.splashEnabled == null ? DEFAULTS.splashEnabled : Boolean(data.splashEnabled),
    splashBacking: data.splashBacking == null ? DEFAULTS.splashBacking : Boolean(data.splashBacking),
    allowScreenCapture:
      data.allowScreenCapture == null ? DEFAULTS.allowScreenCapture : Boolean(data.allowScreenCapture)
  };
}

export function getWorkbenchSettings(): WorkbenchSettings {
  if (cache) return cache;
  try {
    cache = normalize(JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache;
}

export function setWorkbenchSettings(patch: Partial<WorkbenchSettings>): WorkbenchSettings {
  const next = normalize({ ...getWorkbenchSettings(), ...patch });
  cache = next;
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    log('workbench', '界面设置写入失败', { message: String(err).slice(0, 160) });
  }
  return next;
}

/**
 * 当前是否要给窗口加"禁止截屏"保护（WDA_EXCLUDEFROMCAPTURE）。
 * 优先级：环境变量 CC_DISABLE_CONTENT_PROTECTION=1（临时、只影响本次进程）> 设置里的开关。
 */
export function contentProtectionEnabled(): boolean {
  if (process.env.CC_DISABLE_CONTENT_PROTECTION === '1') return false;
  return !getWorkbenchSettings().allowScreenCapture;
}
