/** ASR 开关的 UI 入口：授权、持久化与来源统一交给自动化策略层。 */
import { log } from '../logger';
import { automationView } from './automation-store';
import { setAutomationMode } from './automation-control';
import { asrService, type AsrStatus } from './asr-service';

let onChange: () => void = () => {};

export function initAsrControl(cb: () => void) {
  onChange = cb;
  asrService.setChangeListener(() => {
    try {
      onChange();
    } catch {
      /* 广播失败不影响服务 */
    }
  });
}

export function isAsrEnabled(): boolean {
  return automationView().asr.enabled;
}

export async function toggleAsr(
  enabled: boolean
): Promise<{ ok: boolean; canceled?: boolean; status?: AsrStatus; error?: string }> {
  const res = await setAutomationMode('asr', enabled ? 'on' : 'off');
  if (res.canceled) {
    log('asr', '用户取消开启语音转写');
    return { ok: false, canceled: true, status: asrService.status() };
  }
  onChange();
  const status = asrService.status();
  log('asr', enabled ? '语音转写已开启' : '语音转写已关闭', {
    model: status.model.state,
    source: status.model.source
  });
  return { ok: true, status };
}
