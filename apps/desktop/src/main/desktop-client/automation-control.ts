/**
 * 自动化开关的 UI/授权入口：一次性授权、五态切换、应用到采集与转写服务。
 *
 * P0 只建立策略与来源，不改变自动判定（没有运行时信号时 auto 不会真正开启）。
 */
import { dialog } from 'electron';
import { log } from '../logger';
import { BRAND } from '../../shared/brand';
import { desktopCapture } from './driver';
import { asrService } from './asr-service';
import {
  CONSENT_VERSION,
  hasConsent,
  type AutomationMode,
  type AutomationView,
  type Target
} from './automation-policy';
import {
  automationView,
  getAutomation,
  setAuto,
  setConsent,
  setOverride
} from './automation-store';

const LOCAL_PROCESS_COPY = '画面和音频只在本机处理，不上传，随时可以关。';

let onChange: () => void = () => {};

export function initAutomationControl(cb: () => void) {
  onChange = cb;
}

/** 首次授权：屏幕采集为必需，系统音频为可选（勾选才记录音频授权） */
export async function ensureCaptureConsent(): Promise<boolean> {
  const capture = getAutomation().capture;
  if (capture.consentAt && capture.consentVersion >= CONSENT_VERSION) return true;
  const res = await dialog.showMessageBox({
    type: 'question',
    title: '开启自动记录课程？',
    message: '检测到 B 站客户端在放课时，自动开始记录',
    detail:
      `${BRAND} 只在本机读取 B 站窗口画面（可能包含课程 PPT 和字幕）。\n${LOCAL_PROCESS_COPY}\n\n` +
      '系统音频为可选：勾选后，没有字幕的视频会改用语音转写。\n关闭后无字幕视频将无法转写。',
    checkboxLabel: '同时采集系统音频（用于无字幕视频转写）',
    checkboxChecked: false,
    buttons: ['取消', '同意并开启'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  if (res.response !== 1) {
    log('automation', '用户取消自动记录授权', { target: 'capture' });
    return false;
  }
  setConsent('capture');
  if (res.checkboxChecked) setConsent('asr');
  log('automation', '屏幕采集授权已记录', { version: CONSENT_VERSION, audio: Boolean(res.checkboxChecked) });
  return true;
}

/** 音频授权（单独开启转写时使用）：未授权才弹 */
export async function ensureAudioConsent(): Promise<boolean> {
  const asr = getAutomation().asr;
  if (asr.consentAt && asr.consentVersion >= CONSENT_VERSION) return true;
  const res = await dialog.showMessageBox({
    type: 'warning',
    title: '开启语音转写？',
    message: '会录制电脑正在播放的声音',
    detail:
      `开启后，${BRAND} 会采集电脑正在播放的声音，只在本机转成文字。\n${LOCAL_PROCESS_COPY}\n\n` +
      '如果关闭，无字幕视频将无法转写。\n首次使用需要下载约 228 MB 语音模型。',
    buttons: ['取消', '开启'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  if (res.response !== 1) {
    log('automation', '用户取消语音转写授权', { target: 'asr' });
    return false;
  }
  setConsent('asr');
  log('automation', '语音转写授权已记录', { version: CONSENT_VERSION });
  return true;
}

/** 把策略应用到采集/转写运行时；手动开关与自动监视分开（自动不算 sticky） */
export function applyAutomation(reason: string) {
  const state = getAutomation();
  desktopCapture.setEnabled(state.capture.override === 'on');
  desktopCapture.setAutoArmed(
    state.capture.override === null && state.capture.auto && hasConsent(state.capture)
  );
  desktopCapture.setAsrArmed(
    state.asr.override === null && state.asr.auto && hasConsent(state.asr)
  );
  // 手动开启才直接启动转写；自动转写由驱动在“无字幕 60s”后接管
  void asrService.setEnabled(state.asr.override === 'on');
  const view = automationView({ capture: desktopCapture.automationRuntime() });
  log('automation', '自动化状态已应用', {
    reason,
    capture: { state: view.capture.state, enabled: view.capture.enabled, mode: view.capture.mode },
    asr: { state: view.asr.state, enabled: view.asr.enabled, mode: view.asr.mode }
  });
}

export interface AutomationActionResult {
  ok: boolean;
  canceled?: boolean;
  view?: AutomationView;
}

export async function setAutomationMode(target: Target, mode: AutomationMode): Promise<AutomationActionResult> {
  if (mode !== 'off') {
    const allowed = target === 'capture' ? await ensureCaptureConsent() : await ensureAudioConsent();
    if (!allowed) return { ok: false, canceled: true, view: automationView() };
  }

  if (mode === 'auto') {
    setAuto(target, true);
    setOverride(target, null);
  } else if (mode === 'on') {
    setOverride(target, 'on');
  } else {
    setOverride(target, 'off');
  }

  applyAutomation(`${target}:${mode}`);
  onChange();
  return { ok: true, view: automationView() };
}
