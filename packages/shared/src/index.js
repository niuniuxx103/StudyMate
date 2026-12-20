/**
 * 墨墨（伴学）共享契约：端口、鉴权、方法名、事件名、消息信封。
 * 桌面端、扩展、本地服务三侧只允许从这里取常量，禁止各自硬编码。
 */

export { DEDUPE_DEFAULTS, hammingHex } from './dedupe.js';

export const PROTOCOL_VERSION = 1;

/**
 * 本地服务固定端口。扩展无法读取 endpoint.json，故端口必须固定。
 * CC_WS_PORT 只用于隔离验证（避免和已安装版本争用 17890），生产环境不设置即保持原端口。
 */
const ENV_WS_PORT =
  typeof process !== 'undefined' && process.env ? Number(process.env.CC_WS_PORT) : 0;
export const WS_PORT = ENV_WS_PORT || 17890;
export const WS_PATH = '/ws';
export const WS_URL = `ws://127.0.0.1:${WS_PORT}${WS_PATH}`;

/**
 * 开发期配对码：扩展用它在构建期换取接入资格。
 * 生产版应改为 Native Messaging，不向扩展分发长期口令。
 */
export const PAIRING_CODE = 'cc-dev-2026';

export const ROLES = {
  DESKTOP: 'desktop',
  EXTENSION: 'extension'
};

/**
 * 课程形态五型：按「用户要交付什么」定义，不是学科标签。
 * review_plan.kind 仍只存 memory / skill 作为旧界面投影：
 * memory / concept → memory，derivation / practice / code → skill。
 */
export const FORM_TYPES = {
  MEMORY: 'memory',
  CONCEPT: 'concept',
  DERIVATION: 'derivation',
  PRACTICE: 'practice',
  CODE: 'code'
};

export const FORM_TYPE_LABELS = {
  memory: '记忆型',
  concept: '概念理解型',
  derivation: '计算推导型',
  practice: '实践操作型',
  code: '代码实现型'
};

/**
 * 复现题型：P0 已落地 step_order / code_cloze；
 * 批次 1.5 新增 formula_cloze（计算型）、bug_hunt（实践型）、case_apply（概念型）；
 * cmd_repro / api_rewrite / minimal_demo 仍为预留。
 */
export const QUESTION_SUBTYPES = {
  STEP_ORDER: 'step_order',
  CODE_CLOZE: 'code_cloze',
  FORMULA_CLOZE: 'formula_cloze',
  BUG_HUNT: 'bug_hunt',
  CASE_APPLY: 'case_apply',
  CMD_REPRO: 'cmd_repro',
  API_REWRITE: 'api_rewrite',
  MINIMAL_DEMO: 'minimal_demo'
};

export const QUESTION_SUBTYPE_LABELS = {
  step_order: '步骤排序',
  code_cloze: '代码补全',
  formula_cloze: '公式填空',
  bug_hunt: '错误定位',
  case_apply: '案例判断',
  cmd_repro: '命令复现',
  api_rewrite: '接口改写',
  minimal_demo: '最小可运行示例'
};

export const EXPORT_SCOPES = {
  NOTES: 'notes',
  REVIEW: 'review'
};

/** RPC 方法（域.对象.动作） */
export const METHODS = {
  CORE_HEALTH: 'core.health',
  APP_HELLO: 'app.hello',
  APP_PING: 'app.ping',
  PAGE_CONTEXT: 'page.context',
  PAGE_TICK: 'page.tick',
  /** 桌面客户端（B 站 Windows 客户端）上报页面状态：只允许 desktop 角色 */
  PAGE_TICK_LOCAL: 'page.tickLocal',
  PAGE_ACK: 'page.ack',
  /** B 站桌面客户端采集：显式开启/结束会话与字幕上报 */
  DESKTOP_SESSION_START: 'desktop.session.start',
  DESKTOP_SESSION_STOP: 'desktop.session.stop',
  DESKTOP_SUBTITLE_REPORT: 'desktop.subtitle.report',
  /** 最近采集过的视频（换视频后仍可补生成） */
  DESKTOP_RECENT: 'desktop.recent',
  /** 采集到的播放进度/总时长回写，用于课程时长与结束提醒 */
  DESKTOP_PROGRESS: 'desktop.progress',
  OVERLAY_COMMAND: 'ui.overlay.command',
  /** P1：场景判定（可主动重判）、授权决策、结束会话 */
  SCENE_JUDGE: 'scene.judge',
  SCENE_CONSENT: 'scene.consent',
  /** 用户手动开启伴学（绕过场景判定） */
  SESSION_START_MANUAL: 'session.startManual',
  SESSION_END: 'session.end',
  /** P1：桌面端询问"此刻是否应该截帧" */
  CAPTURE_CHECK: 'capture.check',
  /** P1：桌面端上报一帧的处理结果（保留/同页/丢弃） */
  SLIDE_REPORT: 'slide.report',
  /** P1：扩展上报页面字幕（官方接口或 DOM），P2 做切分 */
  SUBTITLE_REPORT: 'subtitle.report',
  /** 本机 → 扩展：请求页面侧拉取字幕 */
  SUBTITLE_PULL: 'page.subtitle.pull',
  /** P1：只读状态，供工作台展示 */
  P1_STATUS: 'p1.status',
  DB_HEALTH: 'db.health',
  /** P2：知识点、字幕查询、对话与用量 */
  P2_STATUS: 'p2.status',
  TRANSCRIPT_QUERY: 'transcript.query',
  KP_LIST: 'kp.list',
  KP_REBUILD: 'kp.rebuild',
  /** 用户速记直接入库：origin=manual，参与资料包与对话检索 */
  KP_ADD_MANUAL: 'kp.addManual',
  /** 悬浮笔记：复用 manual 知识点，提供列表/新增/编辑/软删/撤销/清空 */
  NOTE_LIST: 'note.list',
  NOTE_ADD: 'note.add',
  NOTE_UPDATE: 'note.update',
  NOTE_DELETE: 'note.delete',
  NOTE_RESTORE: 'note.restore',
  NOTE_CLEAR: 'note.clear',
  /** P3：课件组卷（图片版 PPTX） */
  P3_BUILD_SLIDES: 'p3.buildSlides',
  P3_DECK_STATUS: 'p3.deckStatus',
  P3_SEEK_START: 'p3.seekStart',
  P3_SEEK_STOP: 'p3.seekStop',
  P3_SEEK_STATUS: 'p3.seekStatus',
  /** P4：学习资料包（结构化笔记 / 学习计划 / 复习计划） */
  P4_PACK_BUILD: 'p4.packBuild',
  P4_PACK_STATUS: 'p4.packStatus',
  /** 导出：Word / Anki 卡包 / Markdown 双链（formats 可选，缺省等价旧行为） */
  P4_PACK_EXPORT: 'p4.packExport',
  /** 导出前预估：知识点数、锚点数、配图数、是否需要重新调用模型 */
  P4_PACK_PREVIEW: 'p4.packPreview',
  /** 桌宠话痨气泡生成（内容型 / 元话型） */
  BUBBLE_GENERATE: 'bubble.generate',
  /** 扩展 → core：seek 落定/完成/跳过（内部方法） */
  SEEK_READY: 'seek.ready',
  SEEK_DONE: 'seek.done',
  SEEK_SKIP: 'seek.skip',
  CHAT_SEND: 'chat.send',
  CHAT_CANCEL: 'chat.cancel',
  CHAT_HISTORY: 'chat.history',
  /** 课程库：只读索引、登记未入库目录、切换当前课程 */
  LIBRARY_INDEX: 'library.index',
  LIBRARY_REGISTER: 'library.register',
  COURSE_SELECT: 'course.select',
  /** 课程系列：手动创建/改名、课程归组、系列与系列内排序 */
  SERIES_CREATE: 'series.create',
  SERIES_UPDATE: 'series.update',
  SERIES_ASSIGN: 'series.assign',
  SERIES_REORDER: 'series.reorder',
  SERIES_COURSES_REORDER: 'series.courses.reorder',
  COURSE_TRASH_LIST: 'course.trash.list',
  COURSE_TRASH_SOFT_DELETE: 'course.trash.softDelete',
  COURSE_TRASH_RESTORE: 'course.trash.restore',
  COURSE_TRASH_PREPARE_PURGE: 'course.trash.preparePurge',
  COURSE_TRASH_FINISH_PURGE: 'course.trash.finishPurge',
  /** 独立聊天客户端：会话管理、消息、重新生成、图片 OCR 元数据 */
  CHAT_THREADS: 'chat.threads',
  CHAT_THREAD_CREATE: 'chat.thread.create',
  CHAT_THREAD_RENAME: 'chat.thread.rename',
  CHAT_THREAD_DELETE: 'chat.thread.delete',
  CHAT_THREAD_CONTEXT: 'chat.thread.context',
  CHAT_MESSAGES: 'chat.messages',
  CHAT_REGENERATE: 'chat.regenerate',
  CHAT_IMAGE_ADD: 'chat.image.add',
  /** 复习：计划、4 轮执行、打卡、导图、费曼、清空 */
  REVIEW_BOOTSTRAP: 'review.bootstrap',
  /** 代码补全按指定语言重新生成（python / c / java），结果按知识点+语言缓存 */
  REVIEW_CODE_LANG_GENERATE: 'review.codeLang.generate',
  REVIEW_START_ROUND: 'review.startRound',
  REVIEW_TASK_GET: 'review.task.get',
  REVIEW_ANSWER_SUBMIT: 'review.answer.submit',
  REVIEW_CLUE_SUBMIT: 'review.clue.submit',
  /** 线索推理合成（M1）：台面、合成、提示与原文 */
  REVIEW_INFER_GET: 'review.infer.get',
  REVIEW_INFER_COMBINE: 'review.infer.combine',
  REVIEW_INFER_DISCARD: 'review.infer.discard',
  REVIEW_INFER_RESTART: 'review.infer.restart',
  REVIEW_INFER_HINT: 'review.infer.hint',
  REVIEW_INFER_SOURCE: 'review.infer.source',
  REVIEW_PAUSE: 'review.pause',
  REVIEW_TASK_COMPLETE: 'review.task.complete',
  REVIEW_MINDMAP_GET: 'review.mindmap.get',
  REVIEW_FEYNMAN_START: 'review.feynman.start',
  REVIEW_FEYNMAN_MESSAGE: 'review.feynman.message',
  REVIEW_FEYNMAN_FINISH: 'review.feynman.finish',
  REVIEW_CLEAR: 'review.clear',
  REVIEW_SET_KIND: 'review.settings.setKind',
  /** 本地 RAG：重建课程索引、状态、调试检索 */
  RAG_REINDEX: 'rag.reindex',
  RAG_STATS: 'rag.stats',
  RAG_SEARCH: 'rag.search',
  USAGE_SUMMARY: 'usage.summary',
  /** 学习周报：本地自然周聚合；默认模板，可选 LLM 润色（数字不可改） */
  WEEKLY_REPORT_GET: 'report.weekly.get',
  WEEKLY_REPORT_GENERATE: 'report.weekly.generate'
};

/** 事件（evt.域.动作） */
export const EVENTS = {
  PAGE_STATE: 'evt.page.state',
  CONNECTION: 'evt.connection',
  COMMAND_ACK: 'evt.command.ack',
  SCENE_STATE: 'evt.scene.state',
  CAPTURE_STATE: 'evt.capture.state',
  P1_STATE: 'evt.p1.state',
  P2_STATE: 'evt.p2.state',
  KP_CREATED: 'evt.kp.created',
  KP_LIST: 'evt.kp.list',
  CHAT_DELTA: 'evt.chat.delta',
  CHAT_MESSAGE: 'evt.chat.message',
  USAGE_UPDATED: 'evt.usage.updated',
  /** 资料包长任务进度：notes/plan/review 分批推进，客户端据此显示真实进度 */
  P4_PACK_PROGRESS: 'evt.p4.pack.progress'
};

/** 授权动作：allow 开启本次会话；deny 暂不；mute 本次不再询问（当前课程 24h） */
export const CONSENT_ACTIONS = {
  ALLOW: 'allow',
  DENY: 'deny',
  MUTE: 'mute'
};

/** 授权状态：unknown 待询问；allowed 本会话已授权；denied 本会话已拒绝；suppressed 已抑制 */
export const CONSENT_STATES = {
  UNKNOWN: 'unknown',
  ALLOWED: 'allowed',
  DENIED: 'denied',
  SUPPRESSED: 'suppressed'
};

/** 扩展侧指令 */
export const COMMANDS = {
  DANMAKU_SET: 'danmaku.set'
};

let seq = 0;

/** 构造请求信封 */
export function makeRequest(method, params = {}, id) {
  return {
    v: PROTOCOL_VERSION,
    id: id || `c-${Date.now().toString(36)}-${(++seq).toString(36)}`,
    type: 'req',
    method,
    params,
    ts: Date.now()
  };
}

/** 构造事件信封 */
export function makeEvent(method, params = {}) {
  return {
    v: PROTOCOL_VERSION,
    id: null,
    type: 'evt',
    method,
    params,
    ts: Date.now()
  };
}

/** 构造响应信封 */
export function makeResponse(id, result, error) {
  const msg = { v: PROTOCOL_VERSION, id, type: 'res', ts: Date.now() };
  if (error) msg.error = error;
  else msg.result = result;
  return msg;
}

/** 构造错误体 */
export function makeError(code, message, retryable = false) {
  return { code, message, retryable };
}
