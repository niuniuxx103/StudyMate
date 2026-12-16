import { clampMs, formatTimecode, normalizeMs } from '@cc/shared/time';
import type { Snapshot } from '../env';

export type P1 = Snapshot['p1'];
export type P2 = Snapshot['p2'];
export type PageSnapshot = NonNullable<Snapshot['page']>;

export type StepState = 'done' | 'active' | 'pending' | 'error';

export interface PipelineStep {
  key: string;
  label: string;
  value: string;
  state: StepState;
  progress?: number;
}

const DROP_LABELS: Record<string, string> = {
  static: '静态画面',
  duplicate: '重复页',
  dup: '重复页',
  blur: '模糊',
  black: '黑屏',
  small: '过小',
  'not-fullbleed': '未满屏',
  'missing-file': '文件缺失'
};

/** 桌面客户端没有播放器时间轴。字段缺失时，只要课程平台是桌面端就视为不可靠。 */
export function courseTimeReliable(course?: { platform?: string | null; timeReliable?: boolean } | null) {
  if (!course) return true;
  if (typeof course.timeReliable === 'boolean') return course.timeReliable;
  return course.platform !== 'bilibili_desktop';
}

/** 来源芯片：消息已标记不可靠时整条按不可靠处理，不再看当前在播课程。 */
export function refTimeReliable(
  ref: { timeReliable?: boolean } | null | undefined,
  message?: { timeReliable?: boolean } | null
) {
  if (message?.timeReliable === false) return false;
  if (typeof ref?.timeReliable === 'boolean') return ref.timeReliable;
  if (typeof message?.timeReliable === 'boolean') return message.timeReliable;
  return true;
}

/** 桌面端时间锚点的统一口径：只承诺记录/复制/打开课程页，不承诺精确跳转 */
export const DESKTOP_TIME_HINT = '桌面端时间为 OCR 估算，精确跳转请用浏览器扩展或打开原片核对。';
/** 扩展未连接时的统一口径 */
export const EXTENSION_OFF_HINT = '浏览器扩展未连接，精确跳转请用浏览器扩展或打开原片核对。';

/** 只用现有 snapshot 判断扩展连接状态，不改 core 协议 */
export function extensionConnected(snapshot?: Snapshot | null) {
  if (!snapshot) return false;
  return (snapshot.clients?.extension ?? 0) > 0 || Boolean(snapshot.extension);
}

/**
 * 只剥视频语境里的时间码。IP、钟点、比例、URL 原样保留。
 * 与 services/core/src/p2.mjs 的 stripVideoClocks 保持同一套规则。
 */
const VIDEO_CLOCK = /(?<![\d.])\d{1,2}:\d{2}(?::\d{2})?(?!\d)/.source;
const VIDEO_SPAN = `${VIDEO_CLOCK}(?:\\s*[-–—~到至]\\s*${VIDEO_CLOCK})?`;

export function stripVideoClocks(text: string) {
  const urls: string[] = [];
  let s = String(text || '').replace(/https?:\/\/[^\s]+/gi, (url) => {
    urls.push(url);
    return `\uE000${urls.length - 1}\uE001`;
  });
  s = s.replace(new RegExp(`[（(]\\s*(?:见\\s*)?${VIDEO_SPAN}\\s*[)）]`, 'g'), '');
  s = s.replace(new RegExp(`\\[\\s*${VIDEO_SPAN}\\s*\\]`, 'g'), '');
  s = s.replace(
    new RegExp(`(这段|视频|讲到这里|第\\s*\\d+\\s*分(?:钟)?)\\s*(?:[在于见]\\s*)?${VIDEO_SPAN}(?:\\s*处)?\\s*`, 'g'),
    '$1'
  );
  s = s.replace(new RegExp(`见\\s*${VIDEO_SPAN}(?:\\s*处)?\\s*`, 'g'), '');
  s = s.replace(new RegExp(`(?:在|于)\\s*${VIDEO_SPAN}\\s*处\\s*`, 'g'), '');
  s = s.replace(/\uE000(\d+)\uE001/g, (_, index) => urls[Number(index)]);
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/[ \t]+([，。！？、；])/g, '$1');
  return s.trim();
}

export function displayAnswer(text: string, timeReliable?: boolean) {
  return timeReliable === false ? stripVideoClocks(text) : text;
}

/** 毫秒 → 时间码；非法值显示「—」，超过 1 小时补小时位（与共享规则一致） */
export function formatMs(ms?: number | null) {
  if (ms === undefined || ms === null) return '—';
  return formatTimecode(ms);
}

/** 秒 → 时间码；非正数按 00:00 处理，超过 1 小时补小时位 */
export function formatClock(seconds?: number | null) {
  const value = normalizeMs(seconds);
  if (value === null || value <= 0) return '00:00';
  return formatTimecode(value * 1000);
}

export function percent(value?: number | null, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return `${(value * 100).toFixed(digits)}%`;
}

export function consentLabel(state?: string) {
  if (state === 'allowed') return '已允许';
  if (state === 'denied') return '已拒绝';
  if (state === 'muted') return '本次不再询问';
  if (state === 'pending') return '待确认';
  return '未知';
}

export function verdictLabel(verdict?: string) {
  if (verdict === 'course') return '课程';
  if (verdict === 'course_weak') return '疑似课程';
  if (verdict === 'not_course') return '非课程';
  return verdict || '未知';
}

export function playerModeLabel(mode?: string | null) {
  if (mode === 'fullscreen') return '全屏播放';
  if (mode === 'wide') return '宽屏';
  if (mode === 'normal') return '普通';
  return mode || '未知';
}

export function desktopCaptureLabel(desktop?: Snapshot['capture']['desktop']) {
  if (!desktop) return '—';
  const state =
    desktop.state === 'live'
      ? '采集中'
      : desktop.state === 'paused'
        ? '已暂停'
        : desktop.state === 'error'
          ? '异常'
          : '已停止';
  return `${desktop.enabled ? '已开启' : '未开启'} · ${state}${desktop.reason ? ` · ${desktop.reason}` : ''}`;
}

export function desktopShort(desktop?: Snapshot['capture']['desktop']) {
  if (!desktop) return '—';
  if (!desktop.enabled) return '未开启';
  if (desktop.state === 'live') return '采集中';
  if (desktop.state === 'paused') return '已暂停';
  if (desktop.state === 'error') return '异常';
  return '已停止';
}

export function asrLabel(asr?: Snapshot['capture']['asr']) {
  if (!asr) return '—';
  const model = asr.model.state === 'ready' ? '模型就绪' : asr.model.state === 'downloading' ? '模型下载中' : asr.model.state === 'error' ? '模型异常' : '模型未安装';
  const capture =
    asr.capture.state === 'recording'
      ? '录音中'
      : asr.capture.state === 'starting'
        ? '启动中'
        : asr.capture.state === 'stopping'
          ? '收尾中'
          : asr.capture.state === 'error'
            ? '异常'
            : '待命';
  return `${asr.enabled ? '已开启' : '未开启'} · ${capture} · ${model}${asr.lastError ? ` · ${asr.lastError}` : ''}`;
}

export function asrShort(asr?: Snapshot['capture']['asr']) {
  if (!asr) return '—';
  if (!asr.enabled) return '未开启';
  if (asr.capture.state === 'recording') return '转写中';
  if (asr.capture.state === 'starting') return '启动中';
  if (asr.capture.state === 'error') return '异常';
  if (asr.model.state === 'ready') return '待命 · 模型就绪';
  if (asr.model.state === 'downloading') return '待命 · 下载中';
  return '待命';
}

export function automationReason(decision: Snapshot['automationDecision']) {
  if (!decision) return '—';
  const reason: Record<string, string> = {
    auto: '自动',
    prompt: '待确认',
    confirming: '确认中',
    duration: '按后台时长',
    score: '按匹配度',
    skipped: '已跳过',
    manual: '手动'
  };
  const hits = decision.hits?.length ? ` · ${decision.hits.join('、')}` : '';
  const total = decision.totalMs ? ` · ${formatMs(decision.totalMs)}` : '';
  return `${reason[decision.reason] || decision.reason}${hits}${total}`;
}

export function courseTitle(p1: P1, page: PageSnapshot | null) {
  return p1?.course?.title || p1?.scene?.title || page?.title || '未识别到课程';
}

export function courseOwner(p1: P1, page: PageSnapshot | null) {
  return p1?.course?.upName || page?.upName || null;
}

export function courseZone(p1: P1, page: PageSnapshot | null) {
  return p1?.course?.zone || page?.zone || null;
}

export function durationOf(p1: P1, page: PageSnapshot | null) {
  return p1?.course && !page?.duration ? null : page?.duration || null;
}

/** 页面时长（秒）→ 毫秒；未知时为 null，供时间点钳制使用 */
export function pageDurationMs(page: PageSnapshot | null) {
  const seconds = normalizeMs(page?.duration);
  return seconds !== null && seconds > 0 ? seconds * 1000 : null;
}

/** 视频总时长：优先页面实时时长，其次字幕统计里的课程时长 */
export function videoDurationMs(page: PageSnapshot | null, p2?: P2) {
  const fromPage = pageDurationMs(page);
  if (fromPage) return fromPage;
  const fromSubtitle = normalizeMs(p2?.subtitle?.durationMs);
  return fromSubtitle !== null && fromSubtitle > 0 ? fromSubtitle : null;
}

/** 展示用时间码：先按视频时长钳制，越界不再显示成几分钟 */
export function formatMsClamped(ms: number | null | undefined, durationMs?: number | null) {
  return formatTimecode(clampMs(ms, durationMs));
}

export function progressRatio(p1: P1, page: PageSnapshot | null) {
  const duration = durationOf(p1, page);
  if (!duration) return null;
  return Math.max(0, Math.min(1, (page?.currentTime || 0) / duration));
}

export function elapsedMs(p1: P1) {
  const started = p1?.session?.startedAt;
  if (!started) return null;
  const startedMs = started > 1e12 ? started : started * 1000;
  return Math.max(0, Date.now() - startedMs);
}

export function sumDropped(dropped?: Record<string, number>) {
  if (!dropped) return 0;
  return Object.values(dropped).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

export function droppedDetail(dropped?: Record<string, number>) {
  if (!dropped) return '';
  return Object.entries(dropped)
    .filter(([, value]) => Number(value) > 0)
    .map(([key, value]) => `${DROP_LABELS[key] || key} ${value}`)
    .join(' · ');
}

export function subtitleSegments(p1: P1, p2: P2) {
  return p2?.subtitle?.segments || p1?.capture?.transcripts || 0;
}

export function subtitleChars(p1: P1, p2: P2) {
  return p2?.subtitle?.chars || p1?.capture?.chars || 0;
}

export function knowledgeTotal(p2: P2) {
  return p2?.pipeline?.total || p2?.kps?.length || 0;
}

export function knowledgeDone(p2: P2) {
  return p2?.pipeline?.done || 0;
}

export function coverageBars(p1: P1, page: PageSnapshot | null) {
  const ranges = p1?.capture?.coverage || [];
  if (!ranges.length) return [];
  const durationMs =
    (page?.duration || 0) * 1000 || ranges.reduce((max, [, end]) => Math.max(max, end), 1);
  return ranges
    .map(([start, end]) => {
      const left = Math.max(0, Math.min(100, (start / durationMs) * 100));
      const width = Math.max(0.4, Math.min(100 - left, ((end - start) / durationMs) * 100));
      return { left, width };
    })
    .filter((bar) => Number.isFinite(bar.left) && Number.isFinite(bar.width));
}

export function pipelineSteps(p1: P1, p2: P2): PipelineStep[] {
  const scene = p1?.scene;
  const pageState: StepState = !scene ? 'pending' : scene.candidate ? 'done' : 'error';
  const pageValue = scene
    ? `${verdictLabel(scene.verdict)} · 置信度 ${Math.round((scene.confidence || 0) * 100)}%`
    : '等待页面信号';

  const segments = subtitleSegments(p1, p2);
  const coverage = percent(p2?.subtitle?.coverageRatio);
  const subtitleError = p2?.degraded || p1?.subtitle?.error;
  const subtitleState: StepState = segments > 0 ? 'done' : subtitleError ? 'error' : 'pending';
  const subtitleValue =
    segments > 0
      ? `${segments.toLocaleString()} 段${coverage ? ` · 覆盖 ${coverage}` : ''}`
      : p2?.degraded
        ? '无字幕，已降级为转写'
        : p1?.subtitle?.error
          ? `字幕失败：${p1.subtitle.error}`
          : p2?.key?.ready
            ? '等待字幕'
            : '未配置密钥';

  const slides = p1?.capture?.slides || 0;
  const dropped = sumDropped(p1?.capture?.dropped);
  const slideState: StepState = slides > 0 ? 'done' : 'pending';
  const slideValue = slides > 0 ? `${slides} 页${dropped > 0 ? ` · 丢弃 ${dropped}` : ''}` : '等待截图';

  const total = knowledgeTotal(p2);
  const done = knowledgeDone(p2);
  const pipelineState = p2?.pipeline?.state;
  const kpState: StepState =
    pipelineState === 'running'
      ? 'active'
      : p2?.pipeline?.error || pipelineState === 'blocked'
        ? 'error'
        : total > 0 && done >= total
          ? 'done'
          : done > 0
            ? 'active'
            : 'pending';
  const kpValue = total
    ? `${done} / ${total}${pipelineState === 'running' ? ' · 生成中' : ''}`
    : p2?.key?.ready
      ? '未开始'
      : '未配置密钥';

  return [
    { key: 'page', label: '页面识别', value: pageValue, state: pageState },
    { key: 'subtitle', label: '字幕', value: subtitleValue, state: subtitleState },
    { key: 'slides', label: '课件', value: slideValue, state: slideState },
    {
      key: 'kp',
      label: '知识点',
      value: kpValue,
      state: kpState,
      progress: total ? done / total : undefined
    }
  ];
}

export function sourceLabel(p1: P1, page: PageSnapshot | null) {
  if (p1?.session?.source === 'manual') return '手动开始';
  if (p1?.session?.source === 'auto') return '自动开始';
  if (page?.source === 'desktop') return '桌面客户端';
  if (page?.source === 'extension') return '浏览器扩展';
  return '本地采集';
}
