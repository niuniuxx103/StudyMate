import { Menu, Tray, app, nativeImage, nativeTheme, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { LOG_DIR, log } from './logger';
import { getPetSettings, setPetMuted } from './pet-store';
import { showWorkbench, toggleOverlayVisible } from './windows';
import { desktopCapture } from './desktop-client/driver';
import { asrService } from './desktop-client/asr-service';
import { automationView } from './desktop-client/automation-store';
import { setAutomationMode } from './desktop-client/automation-control';
import { BRAND } from '../shared/brand';

let tray: Tray | null = null;

function trayImage() {
  const dir = path.join(__dirname, '../../resources/brand');
  // 深色任务栏用白色字形，浅色任务栏用黑色字形；
  // 16/24/32 分别对应 100% / 150% / 200% 缩放。
  const tone = nativeTheme.shouldUseDarkColors ? 'light' : 'dark';
  const png16 = path.join(dir, `tray-${tone}-16.png`);
  const png24 = path.join(dir, `tray-${tone}-24.png`);
  const png32 = path.join(dir, `tray-${tone}-32.png`);
  if (!fs.existsSync(png16) || !fs.existsSync(png24) || !fs.existsSync(png32)) {
    return nativeImage.createEmpty();
  }
  const image = nativeImage.createEmpty();
  image.addRepresentation({ scaleFactor: 1, buffer: fs.readFileSync(png16), width: 16, height: 16 });
  image.addRepresentation({ scaleFactor: 1.5, buffer: fs.readFileSync(png24), width: 24, height: 24 });
  image.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(png32), width: 32, height: 32 });
  return image;
}

export function refreshTrayMenu(onStateChange: () => void = () => {}) {
  if (!tray) return;
  const { muted } = getPetSettings();
  // 这一项是常驻的：不依赖 core/驱动/权限；读开关失败也只影响勾选态，不能连累整张菜单
  let captureLabel = '未开启';
  let asrLabel = '未开启';
  let captureMode: 'auto' | 'on' | 'off' = 'auto';
  let asrMode: 'auto' | 'on' | 'off' = 'auto';
  let captureAuto = false;
  let asrAuto = false;
  try {
    const view = automationView();
    captureLabel = view.capture.label;
    asrLabel = view.asr.label;
    captureMode = view.capture.mode;
    asrMode = view.asr.mode;
    captureAuto = view.capture.auto;
    asrAuto = view.asr.auto;
  } catch (err) {
    log('tray', '读取自动化状态失败，按未开启渲染', { error: String(err) });
  }
  const after = () => {
    refreshTrayMenu(onStateChange);
    onStateChange();
  };
  const menu = Menu.buildFromTemplate([
    {
      label: '显示工作台',
      click: () => showWorkbench()
    },
    {
      label: '显示 / 隐藏桌宠',
      click: () => toggleOverlayVisible()
    },
    {
      label: muted ? '解除禁言' : '禁言',
      type: 'checkbox',
      checked: muted,
      click: (item) => {
        setPetMuted(item.checked);
        refreshTrayMenu(onStateChange);
        onStateChange();
        log('tray', '禁言状态切换', { muted: item.checked });
      }
    },
    {
      label: `B 站客户端采集：${captureLabel}`,
      submenu: [
        {
          label: '自动（检测到课程时）',
          type: 'radio',
          checked: captureMode === 'auto' && captureAuto,
          click: () => {
            void setAutomationMode('capture', 'auto').then(after);
            log('tray', '桌面客户端采集模式', { mode: 'auto' });
          }
        },
        {
          label: '手动开启',
          type: 'radio',
          checked: captureMode === 'on',
          click: () => {
            void setAutomationMode('capture', 'on').then(after);
            log('tray', '桌面客户端采集模式', { mode: 'on' });
          }
        },
        {
          label: '手动关闭（自动不会开启）',
          type: 'radio',
          checked: captureMode === 'off',
          click: () => {
            void setAutomationMode('capture', 'off').then(after);
            log('tray', '桌面客户端采集模式', { mode: 'off' });
          }
        },
        { type: 'separator' },
        {
          label: '不是课程，停止并记住（30 天）',
          enabled: captureMode !== 'off',
          click: () => {
            desktopCapture.stopAuto('not-course');
            if (captureMode === 'on') void setAutomationMode('capture', 'off').then(after);
            else after();
            log('tray', '标记不是课程并记住 30 天', {});
          }
        }
      ]
    },
    {
      label: `无字幕时语音转写（ASR）：${asrLabel}`,
      submenu: [
        {
          label: '自动（检测到无字幕时）',
          type: 'radio',
          checked: asrMode === 'auto' && asrAuto,
          click: () => {
            void setAutomationMode('asr', 'auto').then(after);
            log('tray', '语音转写模式', { mode: 'auto' });
          }
        },
        {
          label: '手动开启',
          type: 'radio',
          checked: asrMode === 'on',
          click: () => {
            void setAutomationMode('asr', 'on').then(after);
            log('tray', '语音转写模式', { mode: 'on' });
          }
        },
        {
          label: '手动关闭（自动不会开启）',
          type: 'radio',
          checked: asrMode === 'off',
          click: () => {
            void setAutomationMode('asr', 'off').then(after);
            log('tray', '语音转写模式', { mode: 'off' });
          }
        }
      ]
    },
    { type: 'separator' },
    {
      label: '打开日志目录',
      click: () => void shell.openPath(LOG_DIR)
    },
    {
      label: '打开数据目录',
      click: () => void shell.openPath(path.join(LOG_DIR, '..'))
    },
    { type: 'separator' },
    {
      label: `退出 ${BRAND}`,
      click: () => app.quit()
    }
  ]);
  tray.setContextMenu(menu);
  try {
    const d = desktopCapture.status();
    const tip =
      !d.enabled
        ? captureLabel
        : d.state === 'live'
          ? `采集中：${d.title || '—'}`
          : `${d.state === 'error' ? '异常' : '已暂停'}（${d.reason}）`;
    let asrTip = asrLabel;
    try {
      const asr = asrService.status();
      if (asr.enabled) {
        if (asr.model.state === 'downloading') {
          const p = asr.model.progress;
          asrTip = p && p.total > 0 ? `模型下载 ${Math.round((p.downloaded / p.total) * 100)}%` : '模型下载中';
        } else if (asr.model.state === 'missing') asrTip = '模型未就绪';
        else if (asr.model.state === 'error') asrTip = '模型异常';
        else if (asr.capture.state === 'recording') asrTip = '转写中';
        else if (asr.stats.transcripts > 0) asrTip = `已转写 ${asr.stats.transcripts} 段`;
        else asrTip = '待播放';
      }
    } catch {
      asrTip = '状态异常';
    }
    tray.setToolTip(`${BRAND} · B 站客户端：${tip} · ASR：${asrTip}`);
  } catch (err) {
    log('tray', '刷新托盘提示失败', { error: String(err) });
  }
}

export function createTray(onStateChange: () => void = () => {}) {
  if (tray) return tray;

  tray = new Tray(trayImage());
  tray.setToolTip(BRAND);
  refreshTrayMenu(onStateChange);
  // 任务栏深浅变化时换字形，避免白图标落在浅色任务栏上消失
  nativeTheme.on('updated', () => {
    if (!tray) return;
    tray.setImage(trayImage());
  });

  tray.on('click', () => {
    // 单击显示/隐藏桌宠；右键由系统弹出上下文菜单
    toggleOverlayVisible();
  });
  log('tray', '托盘已创建（品牌图标 16/24/32）');
  return tray;
}
