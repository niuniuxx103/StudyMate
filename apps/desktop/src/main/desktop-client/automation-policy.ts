/**
 * 自动采集/自动转写的策略计算（纯函数，不依赖 Electron）。
 *
 * 设计约束：
 * - 手动 override 永远优先于自动；自动流程只影响运行时，不写 override。
 * - 自动开启必须同时满足「用户允许自动 + 已授权 + 场景/字幕条件 + 未被跳过」。
 * - P0 阶段没有运行时输入（candidateOk/playing/noSubtitleConfirmed），因此
 *   auto 模式解析结果为 false，行为与旧版一致；P1/P2 再接入真实信号。
 */

export const CONSENT_VERSION = 1;

export type Override = 'on' | 'off' | null;
export type Target = 'capture' | 'asr';
export type AutomationStateKind = 'manual-on' | 'auto-on' | 'auto-paused' | 'manual-off' | 'auto-off';
export type AutomationMode = 'auto' | 'on' | 'off';

export interface CapturePolicy {
  consentAt: number | null;
  consentVersion: number;
  auto: boolean;
  override: Override;
  /** 指纹 -> 跳过截止时间（“这次不要 / 不是课程”），只影响自动来源 */
  skip: Record<string, number>;
}

export interface AsrPolicy extends CapturePolicy {
  modelPolicy: 'ask' | 'autoDownload';
  modelPromptedAt: number | null;
}

export interface AutomationState {
  version: 1;
  capture: CapturePolicy;
  asr: AsrPolicy;
}

export interface CaptureRuntime {
  candidateOk?: boolean;
  playing?: boolean;
  fingerprint?: string | null;
  now?: number;
}

export interface AsrRuntime {
  /** P2：连续无字幕判定通过 */
  noSubtitleConfirmed?: boolean;
  /** P2：因字幕恢复/静音/暂停而临时停 */
  suspended?: boolean;
  fingerprint?: string | null;
  now?: number;
}

export interface AutomationTargetView {
  auto: boolean;
  override: Override;
  consentAt: number | null;
  consented: boolean;
  enabled: boolean;
  mode: AutomationMode;
  state: AutomationStateKind;
  label: string;
  skipCount: number;
}

export interface AutomationView {
  consentVersion: number;
  capture: AutomationTargetView;
  asr: AutomationTargetView & { modelPolicy: AsrPolicy['modelPolicy'] };
}

export function defaultAutomation(): AutomationState {
  return {
    version: 1,
    capture: { consentAt: null, consentVersion: 0, auto: false, override: null, skip: {} },
    asr: {
      consentAt: null,
      consentVersion: 0,
      auto: false,
      override: null,
      skip: {},
      modelPolicy: 'ask',
      modelPromptedAt: null
    }
  };
}

/** 旧配置迁移：enabled=true 视为手动开启（sticky），不自动变成自动模式 */
export function migrateAutomation(legacy: {
  captureEnabled: boolean;
  asr: { enabled: boolean; consentAt: number | null };
}): AutomationState {
  const state = defaultAutomation();
  if (legacy.captureEnabled) state.capture.override = 'on';
  if (legacy.asr.enabled) state.asr.override = 'on';
  if (legacy.asr.consentAt) {
    state.asr.consentAt = legacy.asr.consentAt;
    state.asr.consentVersion = CONSENT_VERSION;
  }
  return state;
}

export function hasConsent(p: CapturePolicy): boolean {
  return p.consentAt != null && p.consentVersion >= CONSENT_VERSION;
}

export function skipActive(p: CapturePolicy, fingerprint?: string | null, now = Date.now()): boolean {
  if (!fingerprint) return false;
  const until = p.skip[fingerprint];
  return Boolean(until && until > now);
}

export function captureEnabled(state: AutomationState, runtime: CaptureRuntime = {}): boolean {
  const c = state.capture;
  if (c.override === 'off') return false;
  if (c.override === 'on') return true;
  if (!c.auto || !hasConsent(c)) return false;
  if (skipActive(c, runtime.fingerprint, runtime.now)) return false;
  return Boolean(runtime.candidateOk && runtime.playing);
}

export function asrEnabled(state: AutomationState, runtime: AsrRuntime = {}): boolean {
  const a = state.asr;
  if (a.override === 'off') return false;
  if (a.override === 'on') return true;
  if (!a.auto || !hasConsent(a)) return false;
  if (runtime.suspended) return false;
  return Boolean(runtime.noSubtitleConfirmed);
}

export function captureState(state: AutomationState, runtime: CaptureRuntime = {}): AutomationStateKind {
  const c = state.capture;
  if (c.override === 'off') return 'manual-off';
  if (c.override === 'on') return 'manual-on';
  if (!c.auto || !hasConsent(c)) return 'auto-off';
  if (skipActive(c, runtime.fingerprint, runtime.now)) return 'auto-off';
  if (!runtime.candidateOk) return 'auto-off';
  return runtime.playing ? 'auto-on' : 'auto-paused';
}

export function asrState(state: AutomationState, runtime: AsrRuntime = {}): AutomationStateKind {
  const a = state.asr;
  if (a.override === 'off') return 'manual-off';
  if (a.override === 'on') return 'manual-on';
  if (!a.auto || !hasConsent(a)) return 'auto-off';
  if (runtime.suspended) return 'auto-paused';
  return runtime.noSubtitleConfirmed ? 'auto-on' : 'auto-off';
}

export function stateLabel(kind: AutomationStateKind, auto: boolean, target: Target): string {
  switch (kind) {
    case 'manual-on':
      return '已手动开启';
    case 'auto-on':
      return target === 'capture' ? '自动记录中' : '自动转写中';
    case 'auto-paused':
      return target === 'capture' ? '自动暂停（不在播放）' : '自动暂停（有字幕/静音）';
    case 'manual-off':
      return '已手动关闭（自动不会开启）';
    case 'auto-off':
    default:
      if (!auto) return '未开启';
      return target === 'capture' ? '等待课程' : '等待无字幕视频';
  }
}

function modeOf(override: Override): AutomationMode {
  return override === 'on' ? 'on' : override === 'off' ? 'off' : 'auto';
}

function targetView(
  p: CapturePolicy,
  target: Target,
  kind: AutomationStateKind,
  enabled: boolean
): AutomationTargetView {
  return {
    auto: p.auto,
    override: p.override,
    consentAt: p.consentAt,
    consented: hasConsent(p),
    enabled,
    mode: modeOf(p.override),
    state: kind,
    label: stateLabel(kind, p.auto, target),
    skipCount: Object.keys(p.skip).length
  };
}

export function automationView(
  state: AutomationState,
  runtime: { capture?: CaptureRuntime; asr?: AsrRuntime } = {}
): AutomationView {
  return {
    consentVersion: CONSENT_VERSION,
    capture: targetView(
      state.capture,
      'capture',
      captureState(state, runtime.capture),
      captureEnabled(state, runtime.capture)
    ),
    asr: {
      ...targetView(state.asr, 'asr', asrState(state, runtime.asr), asrEnabled(state, runtime.asr)),
      modelPolicy: state.asr.modelPolicy
    }
  };
}
