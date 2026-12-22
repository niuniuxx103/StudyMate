import { contextBridge, ipcRenderer } from 'electron';

type StateListener = (snapshot: unknown) => void;

const api = {
  bootstrap: () => ipcRenderer.invoke('cc:bootstrap'),
  onState: (cb: StateListener) => {
    const handler = (_event: unknown, snapshot: unknown) => cb(snapshot);
    ipcRenderer.on('cc:state', handler);
    return () => ipcRenderer.removeListener('cc:state', handler);
  },
  onOverlayVisibility: (cb: (visible: boolean) => void) => {
    const handler = (_event: unknown, visible: boolean) => cb(Boolean(visible));
    ipcRenderer.on('cc:overlay.visibility', handler);
    return () => ipcRenderer.removeListener('cc:overlay.visibility', handler);
  },
  onWorkbenchActive: (cb: (active: boolean) => void) => {
    const handler = (_event: unknown, active: boolean) => cb(Boolean(active));
    ipcRenderer.on('cc:workbench.active', handler);
    return () => ipcRenderer.removeListener('cc:workbench.active', handler);
  },
  workbenchActive: () => ipcRenderer.invoke('cc:workbench.active'),
  /** 授权窗复用时，主进程通知渲染层复位 loading/禁用态 */
  onConsentReset: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('cc:consent.reset', handler);
    return () => ipcRenderer.removeListener('cc:consent.reset', handler);
  },
  setHit: (hit: boolean) => ipcRenderer.send('cc:overlay.set-hit', hit),
  command: (command: string, args?: unknown) =>
    ipcRenderer.invoke('cc:overlay.command', { command, args: args || {} }),
  openWorkbench: () => ipcRenderer.send('cc:window.open-workbench'),
  toggleOverlay: () => ipcRenderer.send('cc:overlay.toggle-visible'),
  p1Status: () => ipcRenderer.invoke('cc:p1.status'),
  consent: (action: 'allow' | 'deny' | 'mute') => ipcRenderer.invoke('cc:p1.consent', action),
  startManualSession: () => ipcRenderer.invoke('cc:p1.start-manual'),
  endSession: () => ipcRenderer.invoke('cc:p1.end-session', { manual: true }),
  captureTest: () => ipcRenderer.invoke('cc:p1.capture-test'),
  desktopStatus: () => ipcRenderer.invoke('cc:desktop.status'),
  setDesktopCapture: (enabled: boolean) => ipcRenderer.invoke('cc:desktop.set', { enabled }),
  automationStatus: () => ipcRenderer.invoke('cc:automation.status'),
  setAutomation: (target: 'capture' | 'asr', mode: 'auto' | 'on' | 'off') =>
    ipcRenderer.invoke('cc:automation.set', { target, mode }),
  asrStatus: () => ipcRenderer.invoke('cc:asr.status'),
  setAsr: (enabled: boolean) => ipcRenderer.invoke('cc:asr.set', { enabled }),
  llmState: () => ipcRenderer.invoke('cc:llm.state'),
  llmSetKey: (apiKey: string) => ipcRenderer.invoke('cc:llm.set-key', { apiKey }),
  llmClearKey: () => ipcRenderer.invoke('cc:llm.clear-key'),
  llmTest: (apiKey?: string) => ipcRenderer.invoke('cc:llm.test', { apiKey }),
  onAsrCtrl: (cb: (payload: { action: 'start' | 'stop' | 'flush' }) => void) => {
    const handler = (_event: unknown, payload: { action: 'start' | 'stop' | 'flush' }) => cb(payload);
    ipcRenderer.on('cc:asr.ctrl', handler);
    return () => ipcRenderer.removeListener('cc:asr.ctrl', handler);
  },
  asrReady: (payload: { ok: boolean; message?: string }) => ipcRenderer.send('cc:asr.ready', payload),
  asrStopped: () => ipcRenderer.send('cc:asr.stopped'),
  asrPcm: (pcm: ArrayBuffer, frames: number) => ipcRenderer.send('cc:asr.pcm', { pcm, frames }),
  onCaptureCtrl: (cb: (payload: { action: 'start' | 'stop' }) => void) => {
    const handler = (_event: unknown, payload: { action: 'start' | 'stop' }) => cb(payload);
    ipcRenderer.on('cc:capture.ctrl', handler);
    return () => ipcRenderer.removeListener('cc:capture.ctrl', handler);
  },
  onCaptureGrab: (cb: (payload: { id: number }) => void) => {
    const handler = (_event: unknown, payload: { id: number }) => cb(payload);
    ipcRenderer.on('cc:capture.grab', handler);
    return () => ipcRenderer.removeListener('cc:capture.grab', handler);
  },
  captureReady: (payload: { ok: boolean; message?: string; width?: number; height?: number }) =>
    ipcRenderer.send('cc:capture.ready', payload),
  captureStopped: () => ipcRenderer.send('cc:capture.stopped'),
  captureFrame: (payload: {
    id: number;
    ok: boolean;
    reason?: string;
    width?: number;
    height?: number;
    buffer?: ArrayBuffer;
    ms?: number;
  }) => ipcRenderer.send('cc:capture.frame', payload),
  p2Status: () => ipcRenderer.invoke('cc:p2.status'),
  kpRebuild: (courseId?: number) => ipcRenderer.invoke('cc:p2.rebuild', courseId),
  kpList: (courseId: number) => ipcRenderer.invoke('cc:kp.list', courseId),
  transcriptQuery: (params: Record<string, unknown>) => ipcRenderer.invoke('cc:transcript.query', params),
  usageSummary: (params: { fromMs?: number; toMs?: number; courseId?: number }) =>
    ipcRenderer.invoke('cc:usage.summary', params),
  weeklyReportGet: (params: { weekStart?: string } = {}) => ipcRenderer.invoke('cc:report.weekly.get', params),
  weeklyReportGenerate: (params: { weekStart?: string; useLlm?: boolean } = {}) =>
    ipcRenderer.invoke('cc:report.weekly.generate', params),
  chatSend: (payload: {
    courseId?: number | null;
    message: string;
    anchorMs?: number;
    threadId?: number | null;
    useCourseContext?: boolean;
    freshThread?: boolean;
    threadSource?: 'workbench' | 'float';
    images?: number[];
  }) => ipcRenderer.invoke('cc:chat.send', payload),
  chatCancel: (requestId: string) => ipcRenderer.invoke('cc:chat.cancel', requestId),
  chatHistory: (params: { courseId: number; limit?: number }) => ipcRenderer.invoke('cc:chat.history', params),
  chatThreads: (params: { search?: string; source?: 'workbench' | 'float' } = {}) =>
    ipcRenderer.invoke('cc:chat.threads', params),
  chatThreadCreate: (payload: { courseId?: number | null; title?: string; source?: 'workbench' | 'float' } = {}) =>
    ipcRenderer.invoke('cc:chat.thread.create', payload),
  chatThreadRename: (payload: { threadId: number; title: string }) =>
    ipcRenderer.invoke('cc:chat.thread.rename', payload),
  chatThreadDelete: (payload: { threadId: number }) => ipcRenderer.invoke('cc:chat.thread.delete', payload),
  chatThreadContext: (payload: { threadId: number; off: boolean }) =>
    ipcRenderer.invoke('cc:chat.thread.context', payload),
  chatMessages: (params: { threadId: number; limit?: number }) => ipcRenderer.invoke('cc:chat.messages', params),
  chatRegenerate: (payload: { threadId: number; courseId?: number | null; useCourseContext?: boolean }) =>
    ipcRenderer.invoke('cc:chat.regenerate', payload),
  chatImagePick: () => ipcRenderer.invoke('cc:chat.image.pick'),
  chatImageSave: (payload: { name: string; mime: string; dataBase64: string }) =>
    ipcRenderer.invoke('cc:chat.image.save', payload),
  uiSettings: () => ipcRenderer.invoke('cc:ui.settings'),
  uiSettingsSet: (patch: Record<string, unknown>) => ipcRenderer.invoke('cc:ui.settings.set', patch),
  /** 工作台壳层首帧就绪 */
  uiReady: () => ipcRenderer.send('cc:workbench.ui-ready'),
  /** 开场页首帧就绪（着色器已编译、首帧已绘制） */
  splashReady: (info?: { reduced?: boolean }) => ipcRenderer.send('cc:splash.ready', info || {}),
  splashRevealStarted: () => ipcRenderer.send('cc:splash.reveal-started'),
  splashDone: () => ipcRenderer.send('cc:splash.done'),
  onSplashReveal: (cb: (payload: { exitMs?: number }) => void) => {
    const handler = (_event: unknown, payload: { exitMs?: number }) => cb(payload || {});
    ipcRenderer.on('cc:splash.reveal', handler);
    return () => ipcRenderer.removeListener('cc:splash.reveal', handler);
  },
  openExternal: (target: string) => ipcRenderer.invoke('cc:open-external', target),
  productsStatus: (courseId: number) => ipcRenderer.invoke('cc:products.status', { courseId }),
  buildDeck: (courseId: number, force?: boolean) => ipcRenderer.invoke('cc:products.deck', { courseId, force }),
  buildPack: (payload: { courseId: number; kinds?: string[]; force?: boolean }) =>
    ipcRenderer.invoke('cc:products.pack', payload),
  exportPack: (payload: {
    courseId: number;
    formats?: string[];
    template?: string;
    linkMode?: string;
    force?: boolean;
    scope?: 'notes' | 'review';
  }) => ipcRenderer.invoke('cc:products.export', payload),
  previewPack: (payload: { courseId: number; formats?: string[]; template?: string; linkMode?: string }) =>
    ipcRenderer.invoke('cc:products.preview', payload),
  quickGenerate: (courseId: number) => ipcRenderer.invoke('cc:products.quick', { courseId }),
  desktopRecent: () => ipcRenderer.invoke('cc:desktop.recent'),
  openArtifact: (payload: {
    courseId: number;
    kind: 'deck' | 'notes' | 'plan' | 'review' | 'apkg' | 'markdown';
  }) => ipcRenderer.invoke('cc:products.open', payload),
  revealArtifacts: (courseId: number) => ipcRenderer.invoke('cc:products.reveal', { courseId }),
  reviewBootstrap: (payload?: Record<string, unknown>) => ipcRenderer.invoke('cc:review.bootstrap', payload || {}),
  reviewCodeLangGenerate: (payload: { questionId: number; lang: 'python' | 'c' | 'java' }) =>
    ipcRenderer.invoke('cc:review.codeLang.generate', payload),
  reviewStartRound: (payload: { courseId?: number; roundId?: number }) =>
    ipcRenderer.invoke('cc:review.startRound', payload),
  reviewTaskGet: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.task.get', payload),
  reviewAnswerSubmit: (payload: {
    questionId: number;
    answer: unknown;
    durationMs?: number | null;
    pasted?: boolean;
  }) => ipcRenderer.invoke('cc:review.answer.submit', payload),
  reviewClueSubmit: (payload: { clueId: number }) => ipcRenderer.invoke('cc:review.clue.submit', payload),
  reviewInferGet: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.infer.get', payload),
  reviewInferCombine: (payload: { taskId: number; a: string; b: string }) =>
    ipcRenderer.invoke('cc:review.infer.combine', payload),
  reviewInferDiscard: (payload: { taskId: number; key: string }) =>
    ipcRenderer.invoke('cc:review.infer.discard', payload),
  reviewInferRestart: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.infer.restart', payload),
  reviewInferHint: (payload: { taskId: number; level?: number }) =>
    ipcRenderer.invoke('cc:review.infer.hint', payload),
  reviewInferSource: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.infer.source', payload),
  reviewPause: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.pause', payload),
  reviewTaskComplete: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.task.complete', payload),
  reviewMindmapGet: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.mindmap.get', payload),
  reviewMindmapExport: (payload: {
    courseId: number;
    roundNo: number;
    svg: string;
    json?: string;
    mindmapPath?: string;
  }) => ipcRenderer.invoke('cc:review.mindmap.export', payload),
  reviewFeynmanStart: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.feynman.start', payload),
  reviewFeynmanMessage: (payload: { taskId: number; message: string }) =>
    ipcRenderer.invoke('cc:review.feynman.message', payload),
  reviewFeynmanFinish: (payload: { taskId: number }) => ipcRenderer.invoke('cc:review.feynman.finish', payload),
  reviewClear: () => ipcRenderer.invoke('cc:review.clear'),
  reviewSetKind: (payload: { courseId: number; kind?: 'memory' | 'skill'; formType?: string }) =>
    ipcRenderer.invoke('cc:review.settings.setKind', payload),
  libraryIndex: () => ipcRenderer.invoke('cc:library.index'),
  libraryRegister: (dirName: string) => ipcRenderer.invoke('cc:library.register', { dirName }),
  libraryReveal: (courseId: number) => ipcRenderer.invoke('cc:library.reveal', { courseId }),
  courseSelect: (courseId: number) => ipcRenderer.invoke('cc:course.select', { courseId }),
  seriesCreate: (payload: { title: string; kind?: 'up' | 'topic' }) =>
    ipcRenderer.invoke('cc:series.create', payload),
  seriesUpdate: (payload: { id: number; title?: string; kind?: 'up' | 'topic' }) =>
    ipcRenderer.invoke('cc:series.update', payload),
  seriesAssign: (payload: { seriesId: number | null; courseIds: number[] }) =>
    ipcRenderer.invoke('cc:series.assign', payload),
  seriesReorder: (payload: { orderedIds: number[] }) => ipcRenderer.invoke('cc:series.reorder', payload),
  seriesCoursesReorder: (payload: { seriesId: number; orderedCourseIds: number[] }) =>
    ipcRenderer.invoke('cc:series.courses.reorder', payload),
  courseTrashList: () => ipcRenderer.invoke('cc:course.trash.list'),
  courseTrashSoftDelete: (payload: { courseIds: number[] }) =>
    ipcRenderer.invoke('cc:course.trash.softDelete', payload),
  courseTrashRestore: (payload: { batch: string }) => ipcRenderer.invoke('cc:course.trash.restore', payload),
  courseTrashPurge: (payload: { batch: string }) => ipcRenderer.invoke('cc:course.trash.purge', payload),
  openPath: (target: string) => ipcRenderer.invoke('cc:open-path', target),
  petExpand: (expanded: boolean) => ipcRenderer.invoke('cc:pet.expand', { expanded }),
  /** 开合/换形象后通知主进程恢复整窗可见（它会先把自己压成全透明以躲开合成层的拉伸虚影） */
  petReveal: () => ipcRenderer.send('cc:pet.reveal'),
  petDragStart: () => ipcRenderer.send('cc:pet.drag-start'),
  petDragMove: (
    dx: number,
    dy: number,
    meta?: { startScreenX: number; startScreenY: number; screenX: number; screenY: number; dpr: number }
  ) => ipcRenderer.send('cc:pet.drag-move', { dx, dy, meta }),
  petDragEnd: () => ipcRenderer.send('cc:pet.drag-end'),
  petMenu: () => ipcRenderer.send('cc:pet.menu'),
  petMute: (muted: boolean) => ipcRenderer.invoke('cc:pet.mute', { muted }),
  petSpeechMode: (mode: 'silent' | 'quiet' | 'talkative', reason?: string | null) =>
    ipcRenderer.invoke('cc:pet.speech-mode', { mode, reason }),
  petBubbleTarget: (value: number) => ipcRenderer.invoke('cc:pet.bubble-target', { value }),
  bubbleGenerate: (payload: Record<string, unknown>) => ipcRenderer.invoke('cc:bubble.generate', payload),
  bubbleShow: (payload: {
    text: string;
    kpId?: number | null;
    kind?: string;
    ttl: number;
    branch: string;
    fullscreen?: boolean;
  }) => ipcRenderer.invoke('cc:bubble.show', payload),
  onBubbleClosed: (cb: (payload: { id: string; reason: string; branch: string; kind?: string; kpId?: number | null }) => void) => {
    const handler = (_event: unknown, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('cc:bubble.closed', handler);
    return () => ipcRenderer.removeListener('cc:bubble.closed', handler);
  },
  onBubbleClicked: (cb: (payload: { id: string; branch: string; kind?: string; kpId?: number | null }) => void) => {
    const handler = (_event: unknown, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('cc:bubble.clicked', handler);
    return () => ipcRenderer.removeListener('cc:bubble.clicked', handler);
  },
  onBubbleData: (cb: (payload: {
    id: string;
    text: string;
    kind?: string;
    ttl: number;
    fullscreen?: boolean;
    instant?: boolean;
    compact?: boolean;
    placement?: string;
  }) => void) => {
    const handler = (_event: unknown, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('cc:bubble.data', handler);
    return () => ipcRenderer.removeListener('cc:bubble.data', handler);
  },
  bubbleHide: (reason: 'ttl' | 'hidden' | 'replaced') => ipcRenderer.send('cc:bubble.hide', { reason }),
  bubbleClick: () => ipcRenderer.send('cc:bubble.click'),
  bubbleReady: () => ipcRenderer.send('cc:bubble.ready'),
  petStyle: (style: 'flat' | 'pseudo3d') => ipcRenderer.invoke('cc:pet.style', { style }),
  petSkin: (skin: string) => ipcRenderer.invoke('cc:pet.skin', { skin }),
  petAppearance: (appearance: 'frog' | 'moling') => ipcRenderer.invoke('cc:pet.appearance', { appearance }),
  petMolingTheme: (theme: 'basic' | 'moon' | 'pond') => ipcRenderer.invoke('cc:pet.theme', { theme }),
  petAvatar: (avatar: 'momo' | 'planet') => ipcRenderer.invoke('cc:pet.avatar', { avatar }),
  petHide: () => ipcRenderer.send('cc:pet.hide'),
  petNoteAdd: (payload: { courseId: number; text: string; atMs?: number }) =>
    ipcRenderer.invoke('cc:pet.note-add', payload),
  floatNoteOpen: () => ipcRenderer.invoke('cc:float.note.open'),
  floatNoteClose: () => ipcRenderer.invoke('cc:float.note.close'),
  floatAiOpen: () => ipcRenderer.invoke('cc:float.ai.open'),
  floatAiClose: () => ipcRenderer.invoke('cc:float.ai.close'),
  floatAiBack: () => ipcRenderer.invoke('cc:float.ai.back'),
  floatResize: (payload: { key: 'note' | 'ai' | 'pet'; width: number; height: number }) =>
    ipcRenderer.invoke('cc:float.resize', payload),
  floatCapture: () => ipcRenderer.invoke('cc:float.capture'),
  onPanelOpen: (callback: (payload?: { from?: string }) => void) => {
    const handler = (_event: unknown, payload?: { from?: string }) => callback(payload);
    ipcRenderer.on('cc:panel.open', handler);
    return () => ipcRenderer.removeListener('cc:panel.open', handler);
  },
  noteList: (payload: { courseId?: number; filter?: string; search?: string } = {}) =>
    ipcRenderer.invoke('cc:note.list', payload),
  noteAdd: (payload: {
    courseId: number;
    text: string;
    kind?: 'key' | 'question' | 'review';
    atMs?: number;
    slideId?: number | null;
    relatedKpId?: number | null;
    sourceKind?: string;
    sourceRef?: number | null;
    sourceLabel?: string | null;
  }) => ipcRenderer.invoke('cc:note.add', payload),
  noteUpdate: (payload: { id: number; text?: string; kind?: 'key' | 'question' | 'review'; pinned?: boolean }) =>
    ipcRenderer.invoke('cc:note.update', payload),
  noteDelete: (payload: { ids: number[] }) => ipcRenderer.invoke('cc:note.delete', payload),
  noteRestore: (payload: { ids: number[] }) => ipcRenderer.invoke('cc:note.restore', payload),
  noteClear: (payload: { courseId?: number }) => ipcRenderer.invoke('cc:note.clear', payload),
  petCloseConsent: () => ipcRenderer.send('cc:pet.consent-close'),
  log: (message: string) => ipcRenderer.send('cc:renderer.log', message)
};

contextBridge.exposeInMainWorld('cc', api);

export type CcApi = typeof api;
