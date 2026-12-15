/**
 * 浏览器侧持久化状态。
 *
 * 桌面端把数据写在 SQLite / userData；Web 版把「用户产生的东西」写到 localStorage：
 * 主题与动态效果、会话栏、当前课程、复习进度（任务/线索/答题/费曼/打卡）、对话、手写笔记。
 * 刷新后按这里恢复，不依赖后端。
 */

export type ChatSidebarMode = 'expanded' | 'rail' | 'hidden';
export type PondMode = 'full' | 'lite' | 'off';
export type BackgroundTheme = 'basic' | 'lotus' | 'moon';

export interface WorkbenchSettings {
  chatSidebarWidth: number;
  chatSidebarMode: ChatSidebarMode;
  navCollapsed: boolean;
  showMessageMeta: boolean;
  pondMode: PondMode;
  backgroundTheme: BackgroundTheme;
  splashEnabled: boolean;
  splashBacking: boolean;
}

export const DEFAULT_UI: WorkbenchSettings = {
  chatSidebarWidth: 264,
  chatSidebarMode: 'expanded',
  navCollapsed: false,
  showMessageMeta: true,
  pondMode: 'full',
  backgroundTheme: 'basic',
  splashEnabled: false,
  splashBacking: false
};

export interface TaskProgress {
  status: 'pending' | 'in_progress' | 'done';
  startedAt?: number;
  completedAt?: number;
}

export interface RoundProgress {
  status: 'locked' | 'available' | 'in_progress' | 'completed';
  currentTaskId: number | null;
  startedAt?: number;
  completedAt?: number;
  score?: number | null;
}

export interface FeynmanState {
  messages: Array<{
    id: number;
    threadId: number;
    role: string;
    content: string;
    createdAt: number;
    refs?: Record<string, unknown> | null;
  }>;
  finished: boolean;
  turns: number;
}

export interface ReviewState {
  rounds: Record<string, RoundProgress>;
  tasks: Record<string, TaskProgress>;
  /** taskId -> 已点对的线索 id */
  cluesSolved: Record<string, number[]>;
  /** questionId -> 作答与判定 */
  answers: Record<string, { answer: unknown; isCorrect: boolean; at: number }>;
  feynman: Record<string, FeynmanState>;
  checkins: Record<string, { backfilled: boolean; at: number }>;
  completions: Array<{ courseId: number; title: string; completedAt: number; lastScore: number | null }>;
  weak: string[];
}

export interface ChatThread {
  id: number;
  courseId: number | null;
  courseTitle: string | null;
  title: string;
  contextOff: boolean;
  source: 'workbench' | 'float';
  preview: string;
  firstUser: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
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
  images?: Array<{ id: number; name: string; path: string; ocrChars: number; thumb?: string | null }>;
  refs?: unknown;
  /** false：桌面客户端课程，界面不显示时间码、不按时间跳转 */
  timeReliable?: boolean;
}

export interface NoteItem {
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
  origin: string;
  state: string;
  noteKind: 'key' | 'question' | 'review';
  pinned: boolean;
  sourceKind?: string;
  sourceRef?: number | null;
  sourceLabel?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WebState {
  version: 3;
  ui: WorkbenchSettings;
  selectedCourseId: number | null;
  pet: {
    muted: boolean;
    speechMode: 'silent' | 'quiet' | 'talkative';
    speechConsentAt: number | null;
    bubbleTarget: number;
    imageStyle: 'flat' | 'pseudo3d';
    appearance: 'frog' | 'moling';
    molingTheme: 'basic' | 'moon' | 'pond';
    molingAvatar: 'momo' | 'planet';
    skin: string;
    paused: boolean;
    job: null;
    consentOpen: boolean;
    side: 'left' | 'right';
  };
  review: ReviewState;
  chat: {
    threads: ChatThread[];
    messages: Record<string, ChatMessage[]>;
    nextId: number;
  };
  notes: Record<string, NoteItem[]>;
  removedCourseIds: number[];
  series: Array<{
    id: number;
    title: string;
    kind: 'up' | 'topic';
    origin: string;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
  }> | null;
  images: Record<string, { name: string; mime: string; dataUrl: string }>;
  lastExport: { svg: string | null; json: string | null };
  seeded: boolean;
}

const KEY = 'studymate.web.state.v3';

export function createEmptyState(): WebState {
  return {
    version: 3,
    ui: { ...DEFAULT_UI },
    selectedCourseId: null,
    pet: {
      muted: true,
      speechMode: 'quiet',
      speechConsentAt: null,
      bubbleTarget: 45,
      imageStyle: 'pseudo3d',
      appearance: 'moling',
      molingTheme: 'moon',
      molingAvatar: 'momo',
      skin: 'momo-ring',
      paused: false,
      job: null,
      consentOpen: false,
      side: 'right'
    },
    review: {
      rounds: {},
      tasks: {},
      cluesSolved: {},
      answers: {},
      feynman: {},
      checkins: {},
      completions: [],
      weak: []
    },
    chat: { threads: [], messages: {}, nextId: 1 },
    notes: {},
    removedCourseIds: [],
    series: null,
    images: {},
    lastExport: { svg: null, json: null },
    seeded: false
  };
}

function normalize(raw: unknown): WebState {
  const empty = createEmptyState();
  if (!raw || typeof raw !== 'object') return empty;
  const data = raw as Partial<WebState> & Record<string, unknown>;
  if (data.version !== 3) return empty;
  return {
    ...empty,
    ...data,
    ui: { ...DEFAULT_UI, ...(data.ui || {}) },
    pet: { ...empty.pet, ...(data.pet || {}) },
    review: { ...empty.review, ...(data.review || {}) },
    chat: { ...empty.chat, ...(data.chat || {}) },
    images: data.images || {},
    notes: data.notes || {}
  };
}

export const state: WebState = (() => {
  try {
    return normalize(JSON.parse(localStorage.getItem(KEY) || 'null'));
  } catch {
    return createEmptyState();
  }
})();

let saveTimer = 0;
export function persist(immediate = false) {
  if (saveTimer) window.clearTimeout(saveTimer);
  const write = () => {
    saveTimer = 0;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* 配额满时丢弃最旧的图片，保证设置与进度不丢 */
      state.images = {};
      try {
        localStorage.setItem(KEY, JSON.stringify(state));
      } catch {
        /* 仍然失败则放弃本次写入 */
      }
    }
  };
  if (immediate) write();
  else saveTimer = window.setTimeout(write, 120);
}

export function resetState() {
  Object.assign(state, createEmptyState());
  persist(true);
}

type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notify() {
  for (const listener of [...listeners]) listener();
}
