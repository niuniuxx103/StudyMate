/**
 * automation.json 的读写与旧配置迁移。
 *
 * 旧版 desktop-capture.json / asr.json 只保留用于迁移，不再作为运行时依据。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  CONSENT_VERSION,
  asrEnabled,
  automationView as buildView,
  captureEnabled,
  defaultAutomation,
  migrateAutomation,
  type AsrPolicy,
  type AsrRuntime,
  type AutomationState,
  type AutomationView,
  type CapturePolicy,
  type CaptureRuntime,
  type Override,
  type Target
} from './automation-policy';

let cache: AutomationState | null = null;

function dataDir() {
  return app.getPath('userData');
}

function automationPath() {
  return path.join(dataDir(), 'automation.json');
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function readLegacy() {
  const cap = readJson(path.join(dataDir(), 'desktop-capture.json'));
  const asr = readJson(path.join(dataDir(), 'asr.json'));
  return {
    captureEnabled: Boolean(cap?.enabled),
    asr: { enabled: Boolean(asr?.enabled), consentAt: num(asr?.consentAt) }
  };
}

function normalizeCapture(raw: Record<string, unknown>): CapturePolicy {
  const skipRaw = raw.skip;
  const skip: Record<string, number> = {};
  if (skipRaw && typeof skipRaw === 'object') {
    for (const [key, value] of Object.entries(skipRaw as Record<string, unknown>)) {
      const until = num(value);
      if (until) skip[key] = until;
    }
  }
  return {
    consentAt: num(raw.consentAt),
    consentVersion: num(raw.consentVersion) ?? 0,
    auto: Boolean(raw.auto),
    override: raw.override === 'on' || raw.override === 'off' ? (raw.override as Override) : null,
    skip
  };
}

function normalizeAsr(raw: Record<string, unknown>): AsrPolicy {
  return {
    ...normalizeCapture(raw),
    modelPolicy: raw.modelPolicy === 'autoDownload' ? 'autoDownload' : 'ask',
    modelPromptedAt: num(raw.modelPromptedAt)
  };
}

function normalize(raw: Record<string, unknown>): AutomationState {
  const capture = raw.capture && typeof raw.capture === 'object' ? (raw.capture as Record<string, unknown>) : {};
  const asr = raw.asr && typeof raw.asr === 'object' ? (raw.asr as Record<string, unknown>) : {};
  return { version: 1, capture: normalizeCapture(capture), asr: normalizeAsr(asr) };
}

function persist() {
  if (!cache) return;
  try {
    fs.mkdirSync(path.dirname(automationPath()), { recursive: true });
    fs.writeFileSync(automationPath(), JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    /* 写盘失败仍保留内存状态 */
  }
}

export function getAutomation(): AutomationState {
  if (cache) return cache;
  const raw = readJson(automationPath());
  if (raw && raw.version === 1 && raw.capture && raw.asr) {
    cache = normalize(raw);
  } else {
    // 首次升级：从旧开关迁移，enabled=true 记为手动开启，不自动变成自动模式
    cache = migrateAutomation(readLegacy());
    persist();
  }
  return cache;
}

function update(fn: (state: AutomationState) => void) {
  const state = getAutomation();
  fn(state);
  persist();
}

export function setOverride(target: Target, override: Override) {
  update((state) => {
    state[target].override = override;
  });
}

export function setAuto(target: Target, auto: boolean) {
  update((state) => {
    state[target].auto = Boolean(auto);
  });
}

export function setConsent(target: Target, at = Date.now()) {
  update((state) => {
    state[target].consentAt = at;
    state[target].consentVersion = CONSENT_VERSION;
  });
}

export function setSkip(fingerprint: string, until: number) {
  if (!fingerprint) return;
  update((state) => {
    state.capture.skip[fingerprint] = until;
  });
}

export function setModelPolicy(policy: AsrPolicy['modelPolicy']) {
  update((state) => {
    state.asr.modelPolicy = policy;
  });
}

export function setModelPromptedAt(at = Date.now()) {
  update((state) => {
    state.asr.modelPromptedAt = at;
  });
}

/** P0 没有运行时信号，auto 模式默认不开启；P1/P2 通过 runtime 接入 */
export function effectiveCaptureEnabled(runtime: CaptureRuntime = {}): boolean {
  return captureEnabled(getAutomation(), runtime);
}

export function effectiveAsrEnabled(runtime: AsrRuntime = {}): boolean {
  return asrEnabled(getAutomation(), runtime);
}

export function automationView(runtime: { capture?: CaptureRuntime; asr?: AsrRuntime } = {}): AutomationView {
  return buildView(getAutomation(), runtime);
}
