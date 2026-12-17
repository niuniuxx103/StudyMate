/** 墨墨（伴学）协议类型：与 src/index.js 保持一一对应。 */

export declare const PROTOCOL_VERSION: number;

/** 截图判重统一口径；采集、本机服务与组卷共用，禁止各自硬编码 */
export declare const DEDUPE_DEFAULTS: {
  readonly sameThreshold: number;
  readonly changeThreshold: number;
  readonly confirmMin: number;
  readonly confirmMaxFrames: number;
  readonly pendingWindowMs: number;
};
export declare function hammingHex(a: string, b: string): number;
export declare const WS_PORT: number;
export declare const WS_PATH: string;
export declare const WS_URL: string;
export declare const PAIRING_CODE: string;

export declare const ROLES: {
  readonly DESKTOP: 'desktop';
  readonly EXTENSION: 'extension';
};

export declare const FORM_TYPES: {
  readonly MEMORY: 'memory';
  readonly CONCEPT: 'concept';
  readonly DERIVATION: 'derivation';
  readonly PRACTICE: 'practice';
  readonly CODE: 'code';
};

export type FormType = 'memory' | 'concept' | 'derivation' | 'practice' | 'code';

export declare const FORM_TYPE_LABELS: Record<FormType, string>;

export declare const QUESTION_SUBTYPES: {
  readonly STEP_ORDER: 'step_order';
  readonly CODE_CLOZE: 'code_cloze';
  readonly FORMULA_CLOZE: 'formula_cloze';
  readonly BUG_HUNT: 'bug_hunt';
  readonly CASE_APPLY: 'case_apply';
  readonly CMD_REPRO: 'cmd_repro';
  readonly API_REWRITE: 'api_rewrite';
  readonly MINIMAL_DEMO: 'minimal_demo';
};

export type QuestionSubtype =
  | 'step_order'
  | 'code_cloze'
  | 'formula_cloze'
  | 'bug_hunt'
  | 'case_apply'
  | 'cmd_repro'
  | 'api_rewrite'
  | 'minimal_demo';

export declare const QUESTION_SUBTYPE_LABELS: Record<QuestionSubtype, string>;

export declare const EXPORT_SCOPES: {
  readonly NOTES: 'notes';
  readonly REVIEW: 'review';
};

export type Role = 'desktop' | 'extension';

export declare const METHODS: {
  readonly CORE_HEALTH: 'core.health';
  readonly APP_HELLO: 'app.hello';
  readonly APP_PING: 'app.ping';
  readonly PAGE_CONTEXT: 'page.context';
  readonly PAGE_TICK: 'page.tick';
  readonly PAGE_ACK: 'page.ack';
  readonly OVERLAY_COMMAND: 'ui.overlay.command';
  readonly SCENE_JUDGE: 'scene.judge';
  readonly SCENE_CONSENT: 'scene.consent';
  readonly SESSION_START_MANUAL: 'session.startManual';
  readonly SESSION_END: 'session.end';
  readonly CAPTURE_CHECK: 'capture.check';
  readonly SLIDE_REPORT: 'slide.report';
  readonly SUBTITLE_REPORT: 'subtitle.report';
  readonly SUBTITLE_PULL: 'page.subtitle.pull';
  readonly P1_STATUS: 'p1.status';
  readonly DB_HEALTH: 'db.health';
  readonly P4_PACK_BUILD: 'p4.packBuild';
  readonly P4_PACK_STATUS: 'p4.packStatus';
  readonly P4_PACK_EXPORT: 'p4.packExport';
  readonly P4_PACK_PREVIEW: 'p4.packPreview';
  readonly WEEKLY_REPORT_GET: 'report.weekly.get';
  readonly WEEKLY_REPORT_GENERATE: 'report.weekly.generate';
  readonly REVIEW_CODE_LANG_GENERATE: 'review.codeLang.generate';
};

export declare const EVENTS: {
  readonly PAGE_STATE: 'evt.page.state';
  readonly CONNECTION: 'evt.connection';
  readonly COMMAND_ACK: 'evt.command.ack';
  readonly SCENE_STATE: 'evt.scene.state';
  readonly CAPTURE_STATE: 'evt.capture.state';
  readonly P1_STATE: 'evt.p1.state';
  readonly P4_PACK_PROGRESS: 'evt.p4.pack.progress';
};

export declare const CONSENT_ACTIONS: {
  readonly ALLOW: 'allow';
  readonly DENY: 'deny';
  readonly MUTE: 'mute';
};

export declare const CONSENT_STATES: {
  readonly UNKNOWN: 'unknown';
  readonly ALLOWED: 'allowed';
  readonly DENIED: 'denied';
  readonly SUPPRESSED: 'suppressed';
};

export type ConsentAction = 'allow' | 'deny' | 'mute';
export type ConsentState = 'unknown' | 'allowed' | 'denied' | 'suppressed';

export declare const COMMANDS: {
  readonly DANMAKU_SET: 'danmaku.set';
};

export interface Envelope<T = unknown> {
  v: number;
  id: string | null;
  type: 'req' | 'res' | 'evt';
  method?: string;
  params?: T;
  result?: unknown;
  error?: { code: string; message: string; retryable?: boolean; detail?: string };
  ts: number;
}

/** 扩展上报的页面状态（page.context / page.tick 的 params） */
export interface PageState {
  tabId?: number;
  url: string;
  title: string;
  playing: boolean;
  currentTime: number;
  duration?: number;
  videoRect?: { x: number; y: number; width: number; height: number } | null;
  viewport?: { width: number; height: number } | null;
  screen?: { x: number; y: number; dpr: number } | null;
  fullscreen?: boolean;
  playerMode?: 'fullscreen' | 'webscreen' | 'wide' | 'normal' | null;
  zone?: string | null;
  upName?: string | null;
  subtitleTracks?: { count: number; languages: string[]; active: number } | null;
  hasDanmaku?: boolean;
  hasVideo?: boolean;
  updatedAt?: number;
}

export interface ConnectionInfo {
  desktop: number;
  extension: number;
  coreReady: boolean;
}

export declare function makeRequest(method: string, params?: unknown, id?: string): Envelope;
export declare function makeEvent(method: string, params?: unknown): Envelope;
export declare function makeResponse(id: string | null, result?: unknown, error?: unknown): Envelope;
export declare function makeError(code: string, message: string, retryable?: boolean): {
  code: string;
  message: string;
  retryable: boolean;
};
