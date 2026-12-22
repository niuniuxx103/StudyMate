/// <reference types="vite/client" />

import type { ChatImageRef, ChatMessage, ChatRef, ChatThreadRow, KnowledgePoint, P2State, PageSnapshot, P1Status } from '../../main/core-client';
import type { AutomationView } from '../../main/desktop-client/automation-policy';

export type { ChatImageRef, ChatMessage, ChatRef, ChatThreadRow, KnowledgePoint, P2State, PageSnapshot, P1Status, AutomationView };

export interface WorkbenchSettings {
  chatSidebarWidth: number;
  chatSidebarMode: 'expanded' | 'rail' | 'hidden';
  navCollapsed: boolean;
  showMessageMeta: boolean;
  pondMode: 'full' | 'lite' | 'off';
  backgroundTheme: 'basic' | 'white' | 'lotus' | 'moon';
  splashEnabled: boolean;
  splashBacking: boolean;
  /** 允许录屏与截图：关闭时窗口使用系统级采集排除，录屏里会变成背后的桌面 */
  allowScreenCapture: boolean;
}

export interface ChatImageResult {
  ok: boolean;
  image?: { id: number; path: string; name: string; mime: string; bytes: number };
  thumb?: string | null;
  ocrChars?: number;
  ocrReason?: string;
  message?: string;
}

export interface ChatSendResult {
  ok?: boolean;
  requestId?: string;
  thread?: ChatThreadRow;
  userMessage?: ChatMessage;
  contextUsed?: boolean;
  images?: number;
  error?: { code: string; message: string; detail?: string; missingIds?: number[] };
}

export interface DesktopCaptureStatus {
  enabled: boolean;
  state: 'idle' | 'live' | 'paused' | 'error';
  reason: string;
  since: number;
  title: string | null;
  hwnd: number | null;
  courseId: number | null;
  sessionId: number | null;
  anchor: {
    ms: number;
    source: string;
    confidence: string;
    rate?: number;
    totalMs?: number | null;
  } | null;
  ocr: { atMs: number; text: string; cueId: number | null; matched: boolean } | null;
  progress: {
    atMs: number;
    elapsedMs: number;
    totalMs: number | null;
    rate: number;
    source: string;
  } | null;
  nearEnd: { firedAt: number; remainingMs: number; source: string; totalMs: number | null } | null;
  lastFrame: { atMs: number; meanLuma: number; blackRatio: number; ham: number; changeRatio: number } | null;
  probeDegraded: boolean;
}

export interface RecentCourse {
  id: number;
  title: string;
  lastSeenAt: number;
  totalDurationMs: number | null;
  sessions: number;
  segments: number;
  chars: number;
  kps: number;
  slides: number;
  products?: ProductsStatus;
}

export interface RecentCoursesResult {
  ok: boolean;
  courses: RecentCourse[];
  total?: number;
}

export interface TrashCounts {
  transcripts: number;
  kps: number;
  slides: number;
  artifacts: number;
}

export interface TrashBatch {
  batch: string;
  title: string;
  upName: string | null;
  platform: string | null;
  seriesTitle: string | null;
  deletedAt: number;
  purgeAfter: number;
  remainingDays: number;
  courseCount: number;
  courseIds: number[];
  counts: TrashCounts;
}

export interface AsrModelInfo {
  source: 'env' | 'bundled' | 'userData' | 'none';
  dir: string | null;
  bin: string | null;
  model: string | null;
  tokens: string | null;
  state: 'missing' | 'downloading' | 'ready' | 'error';
  progress: { file: string; downloaded: number; total: number } | null;
  error: string | null;
}

export interface AsrStatus {
  enabled: boolean;
  consentAt: number | null;
  model: AsrModelInfo;
  capture: { state: 'off' | 'starting' | 'recording' | 'stopping' | 'error'; message: string; since: number };
  stats: {
    chunks: number;
    voicedChunks: number;
    silentChunks: number;
    failedChunks: number;
    transcripts: number;
    lastAt: number | null;
    lastText: string | null;
    latencyMs: number | null;
  };
  active: boolean;
  courseId: number | null;
  lastError: string | null;
}

export interface LlmKeyState {
  saved: boolean;
  masked: string;
  updatedAt: number | null;
  file: string;
  envOverride: boolean;
  model: string;
}

export interface CaptureRunnerStatus {
  geometry: { active: boolean; ratio: number; reason: string; since: number; durationMs: number };
  lastResult: unknown;
  lastShot: Record<string, unknown> | null;
  desktop?: DesktopCaptureStatus;
  asr?: AsrStatus;
}

export interface UsageSummary {
  fromMs: number;
  toMs: number;
  totals: {
    requests: number;
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    costCny: number;
    estimated: number;
  };
  rows: Array<{
    day: string;
    model: string;
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    costCny: number;
    requests: number;
  }>;
  courses: Array<{ courseId: number | null; title: string; tokens: number; costCny: number; requests: number }>;
}

export interface Snapshot {
  appVersion: string;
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
  courseSwitch: { id: number; title: string; at: number } | null;
  capture: CaptureRunnerStatus;
  automation: AutomationView;
  automationDecision: {
    at: number;
    title: string;
    score: number;
    hits: string[];
    totalMs: number | null;
    reason: 'auto' | 'prompt' | 'confirming' | 'duration' | 'score' | 'skipped' | 'manual';
  } | null;
  pet: {
    muted: boolean;
    speechMode: 'silent' | 'quiet' | 'talkative';
    speechConsentAt: number | null;
    bubbleTarget: number;
    downgradeReason: string | null;
    imageStyle: 'flat' | 'pseudo3d';
    appearance: 'frog' | 'moling';
    molingTheme: 'basic' | 'moon' | 'pond';
    molingAvatar: 'momo' | 'planet';
    skin: string;
    paused: boolean;
    consentOpen: boolean;
    side: 'left' | 'right';
    panelWidth: number;
    panelHeight: number;
    job: {
      kind: 'deck' | 'pack' | 'export' | 'both';
      state: 'running' | 'done' | 'error';
      message: string | null;
      startedAt: number;
      detail?: string | null;
      courseId?: number | null;
    } | null;
  };
  ui: {
    backgroundTheme: 'basic' | 'white' | 'lotus' | 'moon';
  };
  windows: {
    workbenchFocused: boolean;
    noteVisible?: boolean;
    aiVisible?: boolean;
    aiThreadId?: number | null;
  };
  paths: {
    logs: string;
    mainLog: string;
    coreLog: string;
    endpoint: string;
  };
}

export interface ConsentResult {
  result?: { ok: boolean; consent?: P1Status['consent']; error?: { message: string } };
  error?: { message: string };
}

export interface ProductItem {
  path: string | null;
  exists: boolean;
  bytes?: number;
  generatedAt?: number;
  stale: boolean;
}

export interface DeckStatus {
  ok: boolean;
  reason?: string;
  exists: boolean;
  path: string | null;
  bytes: number;
  pages: number | null;
  sourcePages: number;
  stale: boolean;
}

export interface PackStatus {
  ok: boolean;
  reason?: string;
  courseId: number;
  rev?: string;
  kpCount?: number;
  artifactsDir?: string;
  /** 深度讲解的落库进度与已花成本；只读展示，不影响 stale 判定 */
  note?: {
    seed: { total: number; ready: number } | null;
    detailed: { total: number; ready: number; partial: number; failed: number; costCny: number } | null;
    estimate: { batches: number; costCny: number; seconds: number };
  } | null;
  items: Record<'notes' | 'plan' | 'review' | 'apkg' | 'markdown', ProductItem>;
}

/** 导出格式：Word 资料包 / Anki 卡包 / Markdown 双链 */
export type PackExportFormat = 'word' | 'apkg' | 'markdown';

export interface PackPreview {
  ok: boolean;
  reason?: string;
  courseId: number;
  kpCount: number;
  imageCount: number;
  formats: PackExportFormat[];
  template: 'concise' | 'detailed';
  linkMode: 'wiki' | 'markdown';
  needsModel: boolean;
  batches: number;
  estimatedSeconds: number;
  estimatedCostCny: number;
}

export interface PackExportFile {
  kind: string;
  path: string;
  indexPath?: string;
  bytes?: number;
  cards?: number;
  media?: number;
  files?: number;
  added?: number;
  unchanged?: number;
}

export interface PackExportResult {
  ok: boolean;
  reason?: string;
  error?: string;
  reused?: boolean;
  template?: string;
  files: Record<string, PackExportFile>;
  warnings?: string[];
  stats?: {
    kps: number;
    anchors: number;
    images: number;
    cards: number;
    costCny: number | null;
    seconds: number;
  };
}

export interface ProductsStatus {
  deck: DeckStatus | null;
  pack: PackStatus | null;
}

export interface LibraryArtifact {
  exists: boolean;
  stale: boolean;
  path: string | null;
  pages?: number | null;
}

export interface LibraryPagePart {
  page: number | null;
  cid: number | null;
  part: string;
  duration: number;
}

export interface LibrarySeries {
  id: number;
  title: string;
  kind: 'up' | 'topic';
  origin: 'manual' | 'up_suggested' | 'title_suggested';
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryCourse {
  id: number;
  fingerprint: string;
  platform: string;
  title: string;
  upName: string | null;
  zone: string | null;
  url: string;
  totalDurationMs: number;
  createdAt: number;
  lastSeenAt: number;
  source: string;
  seriesId: number | null;
  seriesOrder: number | null;
  seasonId: string | null;
  seasonTitle: string | null;
  pages: LibraryPagePart[];
}

export interface LibrarySessionStat {
  sessions: number;
  firstStartedAt: number;
  lastEndedAt: number;
  durationMs: number;
}

export interface LibraryCounts {
  kps: number;
  transcripts: number;
  slides: number;
}

export interface LibraryDir {
  name: string;
  mtimeMs: number;
  artifacts: string[];
  sizeBytes: number;
  files: number;
}

export interface LibrarySessionRow {
  id: number;
  courseId: number;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
}

export interface LibraryIndex {
  ok: boolean;
  rootDir?: string;
  coursesDir?: string;
  series: LibrarySeries[];
  courses: LibraryCourse[];
  sessions: Record<number, LibrarySessionStat>;
  sessionRows: LibrarySessionRow[];
  counts: Record<number, LibraryCounts>;
  artifacts: Record<
    number,
    {
      artifactsDir: string | null;
      deck: LibraryArtifact;
      notes: LibraryArtifact;
      plan: LibraryArtifact;
      review: LibraryArtifact;
    }
  >;
  dirs: LibraryDir[];
  trashCount?: number;
  message?: string;
}

export interface CourseSelectResult {
  ok: boolean;
  message?: string;
  courseId?: number;
  courseTitle?: string | null;
}

export interface BuildResult {
  ok?: boolean;
  reused?: boolean;
  path?: string;
  pages?: number;
  sourcePages?: number;
  dropped?: number;
  bytes?: number;
  reason?: string;
  error?: string;
  files?: Record<string, { kind: string; path: string; bytes: number; chars: number }> | string[];
}

export interface BubbleGenerateResult {
  ok: boolean;
  kind?: 'content' | 'meta';
  text?: string;
  kpId?: number;
  startMs?: number;
  endMs?: number;
  code?: string;
  reason?: string;
  review?: {
    status: string;
    anchorSource: string;
    anchorAt?: number;
    dueN?: number;
    dueDate?: string;
    overdueDays?: number;
    nextDueN?: number;
    nextDueDate?: string;
  };
  trace?: Record<string, unknown>;
}

export interface WeeklyWeakItem {
  courseId: number | null;
  courseTitle: string | null;
  kpId: number | null;
  kpTitle: string;
  count: number;
}

export interface WeeklyCompareItem {
  prev: number | null;
  delta: number | null;
}

export interface WeeklyFacts {
  weekStart: string;
  weekEnd: string;
  days: number;
  daysElapsed: number;
  generatedAt: number;
  hasData: boolean;
  session: {
    onSiteSeconds: number | null;
    minutes: number | null;
    sessionCount: number;
    includesIdle: boolean;
    label: string;
  };
  study: {
    days: number | null;
    dayKeys: string[];
    fromSessions: string[];
    fromCheckins: string[];
    fromTasks: string[];
  };
  kp: { added: number | null; superseded: number | null };
  checkin: { days: number | null; total: number; rate: number | null };
  task: { done: number | null; due: number | null; rate: number | null; partial: boolean };
  completion: { count: number | null; courses: Array<{ courseId: number; title: string | null }> };
  weak: WeeklyWeakItem[];
  artifacts: { total: number | null; byKind: Record<string, number> };
  cost: { cny: number | null };
  compare: {
    weekStart: string;
    sessionSeconds: WeeklyCompareItem;
    studyDays: WeeklyCompareItem;
    kpAdded: WeeklyCompareItem;
    checkinDays: WeeklyCompareItem;
    completionCount: WeeklyCompareItem;
    artifactTotal: WeeklyCompareItem;
    costCny: WeeklyCompareItem;
  };
}

export interface WeeklyReport {
  ok: boolean;
  weekStart: string;
  weekEnd: string;
  facts: WeeklyFacts;
  narrative: string;
  template?: string;
  model?: string | null;
  cached?: boolean;
  llm?: { used: boolean; ok: boolean; reason: string | null };
  generatedAt?: number | null;
  hash?: string;
  message?: string;
}

export interface CcApi {
  /** 运行环境：缺省是 Electron 桌面端；Web 适配层显式声明 web */
  runtime?: 'desktop' | 'web';
  bootstrap(): Promise<Snapshot>;
  onState(cb: (snapshot: Snapshot) => void): () => void;
  onOverlayVisibility(cb: (visible: boolean) => void): () => void;
  onWorkbenchActive(cb: (active: boolean) => void): () => void;
  workbenchActive(): Promise<boolean>;
  onConsentReset(cb: () => void): () => void;
  setHit(hit: boolean): void;
  command(command: string, args?: unknown): Promise<unknown>;
  openWorkbench(): void;
  toggleOverlay(): void;
  p1Status(): Promise<P1Status | null>;
  consent(action: 'allow' | 'deny' | 'mute'): Promise<ConsentResult>;
  startManualSession(): Promise<{
    result?: { ok: boolean; already?: boolean; error?: { code: string; message: string } };
  } | null>;
  endSession(): Promise<unknown>;
  captureTest(): Promise<unknown>;
  desktopStatus(): Promise<DesktopCaptureStatus>;
  setDesktopCapture(enabled: boolean): Promise<DesktopCaptureStatus>;
  automationStatus(): Promise<AutomationView>;
  setAutomation(
    target: 'capture' | 'asr',
    mode: 'auto' | 'on' | 'off'
  ): Promise<{ ok: boolean; canceled?: boolean; view?: AutomationView }>;
  asrStatus(): Promise<AsrStatus>;
  setAsr(enabled: boolean): Promise<{ ok: boolean; canceled?: boolean; status?: AsrStatus; error?: string }>;
  llmState(): Promise<LlmKeyState>;
  llmSetKey(apiKey: string): Promise<{ ok: boolean; state?: LlmKeyState; error?: string }>;
  llmClearKey(): Promise<{ ok: boolean; state?: LlmKeyState }>;
  llmTest(apiKey?: string): Promise<{ ok: boolean; status?: number; message: string; detail?: string }>;
  p2Status(): Promise<P2State | null>;
  kpRebuild(courseId?: number): Promise<unknown>;
  kpList(courseId: number): Promise<{ kps: KnowledgePoint[]; coursePlatform: string | null }>;
  transcriptQuery(params: Record<string, unknown>): Promise<unknown>;
  usageSummary(params: { fromMs?: number; toMs?: number; courseId?: number }): Promise<UsageSummary | null>;
  weeklyReportGet(params?: { weekStart?: string }): Promise<WeeklyReport | null>;
  weeklyReportGenerate(params?: { weekStart?: string; useLlm?: boolean }): Promise<WeeklyReport | null>;
  chatSend(payload: {
    courseId?: number | null;
    message: string;
    anchorMs?: number;
    threadId?: number | null;
    useCourseContext?: boolean;
    freshThread?: boolean;
    threadSource?: 'workbench' | 'float';
    images?: number[];
  }): Promise<ChatSendResult>;
  chatCancel(requestId: string): Promise<unknown>;
  chatHistory(params: { courseId: number; limit?: number }): Promise<{ thread: { id: number } | null; messages: ChatMessage[] }>;
  chatThreads(params?: { search?: string; source?: 'workbench' | 'float' }): Promise<{ ok: boolean; threads: ChatThreadRow[] }>;
  chatThreadCreate(payload?: {
    courseId?: number | null;
    title?: string;
    source?: 'workbench' | 'float';
  }): Promise<{ ok: boolean; thread: ChatThreadRow } | null>;
  chatThreadRename(payload: { threadId: number; title: string }): Promise<{ ok: boolean; thread: ChatThreadRow } | null>;
  chatThreadDelete(payload: { threadId: number }): Promise<{ ok: boolean } | null>;
  chatThreadContext(payload: { threadId: number; off: boolean }): Promise<{ ok: boolean; thread: ChatThreadRow } | null>;
  chatMessages(params: { threadId: number; limit?: number }): Promise<{ ok: boolean; thread?: ChatThreadRow; messages: ChatMessage[] }>;
  chatRegenerate(payload: {
    threadId: number;
    courseId?: number | null;
    useCourseContext?: boolean;
  }): Promise<ChatSendResult>;
  chatImagePick(): Promise<{ ok: boolean; images: ChatImageResult[] }>;
  chatImageSave(payload: { name: string; mime: string; dataBase64: string }): Promise<ChatImageResult>;
  uiSettings(): Promise<WorkbenchSettings>;
  uiSettingsSet(patch: Partial<WorkbenchSettings>): Promise<WorkbenchSettings>;
  /** 工作台 React 壳层完成首帧绘制（两次 rAF），用于结束开场动画 */
  uiReady(): void;
  /** 开场页首帧就绪；reduced=true 表示静态海报/降低动效模式 */
  splashReady(info?: { reduced?: boolean }): void;
  splashRevealStarted(): void;
  splashDone(): void;
  onSplashReveal(cb: (payload: { exitMs?: number }) => void): () => void;
  openExternal(target: string): Promise<{ ok: boolean; message?: string }>;
  productsStatus(courseId: number): Promise<ProductsStatus>;
  buildDeck(courseId: number, force?: boolean): Promise<BuildResult | null>;
  buildPack(payload: { courseId: number; kinds?: string[]; force?: boolean }): Promise<BuildResult | null>;
  exportPack(payload: {
    courseId: number;
    formats?: PackExportFormat[];
    template?: 'concise' | 'detailed';
    linkMode?: 'wiki' | 'markdown';
    force?: boolean;
  }): Promise<PackExportResult | null>;
  previewPack(payload: {
    courseId: number;
    formats?: PackExportFormat[];
    template?: 'concise' | 'detailed';
    linkMode?: 'wiki' | 'markdown';
  }): Promise<PackPreview | null>;
  quickGenerate(courseId: number): Promise<{
    ok: boolean;
    reason?: string;
    deck?: BuildResult | null;
    pack?: BuildResult | null;
  }>;
  desktopRecent(): Promise<RecentCoursesResult>;
  openArtifact(payload: {
    courseId: number;
    kind: 'deck' | 'notes' | 'plan' | 'review' | 'apkg' | 'markdown';
  }): Promise<{ ok: boolean; message?: string }>;
  revealArtifacts(courseId: number): Promise<{ ok: boolean; message?: string; path?: string }>;
  reviewBootstrap(payload?: { today?: string }): Promise<any>;
  reviewCodeLangGenerate(payload: {
    questionId: number;
    lang: 'python' | 'c' | 'java';
  }): Promise<{ ok: boolean; question?: any; cacheHit?: boolean; fallback?: boolean; message?: string }>;
  reviewStartRound(payload: { courseId?: number; roundId?: number }): Promise<any>;
  reviewTaskGet(payload: { taskId: number }): Promise<any>;
  reviewAnswerSubmit(payload: {
    questionId: number;
    answer: unknown;
    durationMs?: number | null;
    pasted?: boolean;
  }): Promise<any>;
  reviewClueSubmit(payload: { clueId: number }): Promise<any>;
  reviewInferGet(payload: { taskId: number }): Promise<any>;
  reviewInferCombine(payload: { taskId: number; a: string; b: string }): Promise<any>;
  reviewInferDiscard(payload: { taskId: number; key: string }): Promise<any>;
  reviewInferRestart(payload: { taskId: number }): Promise<any>;
  reviewInferHint(payload: { taskId: number; level?: number }): Promise<any>;
  reviewInferSource(payload: { taskId: number }): Promise<any>;
  reviewPause(payload: { taskId: number }): Promise<any>;
  reviewTaskComplete(payload: { taskId: number }): Promise<any>;
  reviewMindmapGet(payload: { taskId: number }): Promise<any>;
  reviewMindmapExport(payload: {
    courseId: number;
    roundNo: number;
    svg: string;
    json?: string;
    mindmapPath?: string;
  }): Promise<{
    ok: boolean;
    path?: string;
    jsonPath?: string;
    bytes?: number;
    message?: string;
  }>;
  reviewFeynmanStart(payload: { taskId: number }): Promise<any>;
  reviewFeynmanMessage(payload: { taskId: number; message: string }): Promise<any>;
  reviewFeynmanFinish(payload: { taskId: number }): Promise<any>;
  reviewClear(): Promise<any>;
  reviewSetKind(payload: { courseId: number; kind?: 'memory' | 'skill'; formType?: string }): Promise<any>;
  libraryIndex(): Promise<LibraryIndex>;
  libraryRegister(dirName: string): Promise<{ ok: boolean; message?: string; course?: LibraryCourse; dirName?: string }>;
  libraryReveal(courseId: number): Promise<{ ok: boolean; message?: string; path?: string }>;
  courseSelect(courseId: number): Promise<CourseSelectResult>;
  seriesCreate(payload: { title: string; kind?: 'up' | 'topic' }): Promise<{
    ok: boolean;
    message?: string;
    series?: LibrarySeries;
    seriesList?: LibrarySeries[];
  }>;
  seriesUpdate(payload: { id: number; title?: string; kind?: 'up' | 'topic' }): Promise<{
    ok: boolean;
    message?: string;
    series?: LibrarySeries;
    seriesList?: LibrarySeries[];
  }>;
  seriesAssign(payload: { seriesId: number | null; courseIds: number[] }): Promise<{
    ok: boolean;
    message?: string;
    changed?: number;
    seriesList?: LibrarySeries[];
  }>;
  seriesReorder(payload: { orderedIds: number[] }): Promise<{
    ok: boolean;
    message?: string;
    changed?: number;
    seriesList?: LibrarySeries[];
  }>;
  seriesCoursesReorder(payload: { seriesId: number; orderedCourseIds: number[] }): Promise<{
    ok: boolean;
    message?: string;
    changed?: number;
  }>;
  courseTrashList(): Promise<{ ok: boolean; message?: string; items: TrashBatch[] }>;
  courseTrashSoftDelete(payload: { courseIds: number[] }): Promise<{
    ok: boolean;
    message?: string;
    batch?: string;
    deleted?: number;
  }>;
  courseTrashRestore(payload: { batch: string }): Promise<{ ok: boolean; message?: string; restored?: number }>;
  courseTrashPurge(payload: { batch: string }): Promise<{
    ok: boolean;
    message?: string;
    deleted?: number;
    moved?: string[];
    failed?: string[];
  }>;
  openPath(target: string): Promise<{ ok: boolean; message: string }>;
  petExpand(expanded: boolean): Promise<{ side: 'left' | 'right'; offsetX?: number; offsetY?: number }>;
  /** 布局落定后恢复整窗可见（主进程会在改窗口尺寸前后把自己压成全透明） */
  petReveal(): void;
  petDragStart(): void;
  petDragMove(
    dx: number,
    dy: number,
    meta?: { startScreenX: number; startScreenY: number; screenX: number; screenY: number; dpr: number }
  ): void;
  petDragEnd(): void;
  petMenu(): void;
  petMute(muted: boolean): Promise<{ muted: boolean }>;
  petSpeechMode(
    mode: 'silent' | 'quiet' | 'talkative',
    reason?: string | null
  ): Promise<{ ok: boolean; canceled?: boolean; settings?: Snapshot['pet'] }>;
  petBubbleTarget(value: number): Promise<{ ok: boolean; settings?: Snapshot['pet'] }>;
  bubbleGenerate(payload: Record<string, unknown>): Promise<BubbleGenerateResult>;
  bubbleShow(payload: {
    text: string;
    kpId?: number | null;
    kind?: string;
    ttl: number;
    branch: string;
    fullscreen?: boolean;
  }): Promise<{ ok: boolean; id?: string; placement?: string; reason?: string }>;
  onBubbleClosed(
    cb: (payload: { id: string; reason: string; branch: string; kind?: string; kpId?: number | null }) => void
  ): () => void;
  onBubbleClicked(
    cb: (payload: { id: string; branch: string; kind?: string; kpId?: number | null }) => void
  ): () => void;
  onBubbleData(
    cb: (payload: {
      id: string;
      text: string;
      kind?: string;
      ttl: number;
      fullscreen?: boolean;
      instant?: boolean;
      compact?: boolean;
      placement?: string;
    }) => void
  ): () => void;
  bubbleHide(reason: 'ttl' | 'hidden' | 'replaced'): void;
  bubbleClick(): void;
  bubbleReady(): void;
  petStyle(style: 'flat' | 'pseudo3d'): Promise<{ imageStyle: 'flat' | 'pseudo3d' }>;
  petSkin(skin: string): Promise<{ skin: string }>;
  petAppearance(appearance: 'frog' | 'moling'): Promise<{ appearance: 'frog' | 'moling' }>;
  petMolingTheme(theme: 'basic' | 'moon' | 'pond'): Promise<{ molingTheme: 'basic' | 'moon' | 'pond' }>;
  petAvatar(avatar: 'momo' | 'planet'): Promise<{ molingAvatar: 'momo' | 'planet' }>;
  petHide(): void;
  petNoteAdd(payload: { courseId: number; text: string; atMs?: number }): Promise<{ ok: boolean; kp?: KnowledgePoint; message?: string }>;
  floatNoteOpen(): Promise<{ ok: boolean }>;
  floatNoteClose(): Promise<{ ok: boolean }>;
  floatAiOpen(): Promise<{ ok: boolean; threadId?: number | null }>;
  floatAiClose(): Promise<{ ok: boolean }>;
  floatResize(payload: {
    key: 'note' | 'ai' | 'pet';
    width: number;
    height: number;
  }): Promise<{ ok: boolean; width?: number; height?: number; message?: string }>;
  floatAiBack(): Promise<{ ok: boolean }>;
  floatCapture(): Promise<{ ok: boolean; dataUrl?: string }>;
  onPanelOpen(callback: (payload?: { from?: string }) => void): () => void;
  noteList(payload?: {
    courseId?: number;
    filter?: 'all' | 'key' | 'question' | 'review';
    search?: string;
  }): Promise<{ ok: boolean; notes: KnowledgePoint[] } | null>;
  noteAdd(payload: {
    courseId: number;
    text: string;
    kind?: 'key' | 'question' | 'review';
    atMs?: number;
    slideId?: number | null;
    relatedKpId?: number | null;
    sourceKind?: string;
    sourceRef?: number | null;
    sourceLabel?: string | null;
  }): Promise<KnowledgePoint | { ok?: boolean; id?: number; replayed?: boolean; message?: string; error?: unknown } | null>;
  noteUpdate(payload: {
    id: number;
    text?: string;
    kind?: 'key' | 'question' | 'review';
    pinned?: boolean;
  }): Promise<{ ok: boolean; note?: KnowledgePoint } | null>;
  noteDelete(payload: { ids: number[] }): Promise<{ ok: boolean; changed: number } | null>;
  noteRestore(payload: { ids: number[] }): Promise<{ ok: boolean; changed: number } | null>;
  noteClear(payload?: { courseId?: number }): Promise<{ ok: boolean; changed: number } | null>;
  petCloseConsent(): void;
  log(message: string): void;
}

declare global {
  interface Window {
    cc: CcApi;
  }
}

export {};
