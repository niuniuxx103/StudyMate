import { app, BrowserWindow } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { log } from './logger';

/**
 * Windows 置顶的两个硬限制，直接决定了这里为什么需要"看门狗 + 让位"：
 *
 * 1) Electron 的 setAlwaysOnTop(flag, level) 里 level 只在 macOS 生效；在 Windows 上
 *    等价于 SetWindowPos(HWND_TOPMOST)。HWND_TOPMOST 是一个"置顶层"，不是一个锁：
 *    任何之后被激活的置顶窗口（WPS 放映、豆包、QQ、录屏工具、NVIDIA 覆盖层）
 *    都会排到我们上面，而我们的窗口不会自己回来。
 * 2) 独占全屏的窗口永远压在置顶层之上，没有任何用户态置顶能盖住它。
 *    所以正确的策略不是"更用力地置顶"，而是"检测到全屏就让位"。
 */

const KEEP_INTERVAL_MS = 1500;
const WATCHER_RETRY_LIMIT = 5;

let keeperTimer: NodeJS.Timeout | null = null;
let keeperWin: BrowserWindow | null = null;
let watcher: ChildProcess | null = null;
let watcherRetries = 0;
let watcherTarget: (() => BrowserWindow | null) | null = null;
let stopping = false;
let fullscreenActive = false;
let hiddenByFullscreen = false;

/** 把窗口钉回置顶层首位。只改 z 序，不激活窗口，不抢焦点。 */
function raise(win: BrowserWindow | null) {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  try {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
  } catch {
    /* 窗口管理拒绝时忽略：下一拍再试 */
  }
}

/**
 * 常驻看门狗：被别的置顶窗口压下去之后，最多 1.5 秒内自己爬回来。
 * 只对桌宠这类"没有焦点也该在最上层"的窗口使用；有输入焦点的窗口不要接。
 */
export function keepTopmost(win: BrowserWindow | null) {
  if (!win) return;
  keeperWin = win;
  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = setInterval(() => {
    // 全屏让位期间窗口是隐藏的，raise() 内部会直接返回
    if (!keeperWin || keeperWin.isDestroyed()) return;
    if (fullscreenActive) return;
    raise(keeperWin);
  }, KEEP_INTERVAL_MS);
  raise(win);
  log('window', '置顶看门狗已启动', { intervalMs: KEEP_INTERVAL_MS });
}

export function stopTopmost() {
  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = null;
  keeperWin = null;
}

/** 前台窗口是否"盖满一整块屏幕且不是最大化窗口"，交给 PowerShell 侧车判断。 */
const WATCH_SCRIPT = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FgWatch {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtr")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public struct RECT { public int L, T, R, B; }
}
'@
Add-Type -AssemblyName System.Windows.Forms
$me = __PID__
$last = -1
$tray = 'Progman|WorkerW|Shell_TrayWnd|CEF-OSC-WIDGET|Windows.UI.Core.CoreWindow'
while ($true) {
  $state = 0
  $h = [FgWatch]::GetForegroundWindow()
  if ($h -ne [IntPtr]::Zero) {
    $owner = 0
    [void][FgWatch]::GetWindowThreadProcessId($h, [ref]$owner)
    $sb = New-Object System.Text.StringBuilder 256
    [void][FgWatch]::GetClassName($h, $sb, 256)
    $cls = $sb.ToString()
    if ($owner -ne $me -and $cls -notmatch $tray) {
      $style = [int64][FgWatch]::GetWindowLongPtr($h, -16)
      $maximized = ($style -band 0x01000000) -ne 0
      $captioned = (($style -band 0x00C00000) -eq 0x00C00000)
      if (-not $maximized -and -not $captioned) {
        $r = New-Object FgWatch+RECT
        if ([FgWatch]::GetWindowRect($h, [ref]$r)) {
          $w = $r.R - $r.L
          $hh = $r.B - $r.T
          foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
            $b = $s.Bounds
            if ($w -ge ($b.Width * 0.98) -and $hh -ge ($b.Height * 0.98) -and
                [Math]::Abs($r.L - $b.X) -le 6 -and [Math]::Abs($r.T - $b.Y) -le 6) {
              $state = 1
              break
            }
          }
        }
      }
    }
  }
  if ($state -ne $last) {
    [Console]::Out.WriteLine('FS ' + $state)
    [Console]::Out.Flush()
    $last = $state
  }
  Start-Sleep -Milliseconds 500
}
`;

function applyFullscreen(next: boolean, getWin: () => BrowserWindow | null) {
  if (next === fullscreenActive) return;
  fullscreenActive = next;
  const win = getWin();
  if (!win || win.isDestroyed()) return;
  if (next) {
    // 全屏独占盖不住，只能让位：临时收起，退出全屏再原样放回
    if (win.isVisible()) {
      hiddenByFullscreen = true;
      win.hide();
      log('window', '检测到前台全屏，桌宠让位');
    }
  } else if (hiddenByFullscreen) {
    hiddenByFullscreen = false;
    win.showInactive();
    win.setIgnoreMouseEvents(true, { forward: true });
    raise(win);
    log('window', '全屏结束，桌宠归位');
  }
}

function spawnWatcher(getWin: () => BrowserWindow | null) {
  const script = WATCH_SCRIPT.replace('__PID__', String(process.pid));
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  let child: ChildProcess;
  try {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch (err) {
    log('window', '全屏侦测启动失败', { error: String(err) });
    return;
  }
  watcher = child;
  let buffer = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const m = /^FS\s+([01])$/.exec(line.trim());
      if (m) applyFullscreen(m[1] === '1', getWin);
    }
  });
  child.on('exit', () => {
    watcher = null;
    if (stopping || !watcherTarget) return;
    if (watcherRetries >= WATCHER_RETRY_LIMIT) {
      log('window', '全屏侦测已停止重试', { retries: watcherRetries });
      return;
    }
    watcherRetries += 1;
    setTimeout(() => {
      if (!stopping && watcherTarget) spawnWatcher(watcherTarget);
    }, 2000 * watcherRetries);
  });
  child.on('error', (err) => {
    log('window', '全屏侦测进程异常', { error: String(err) });
  });
}

/** 启动全屏让位。getWin 每次现取，窗口被重建也不用重启侦测。 */
export function startFullscreenYield(getWin: () => BrowserWindow | null) {
  if (watcher) return;
  watcherTarget = getWin;
  stopping = false;
  spawnWatcher(getWin);
  log('window', '全屏让位已开启');
}

export function stopFullscreenYield() {
  stopping = true;
  watcherTarget = null;
  if (watcher) {
    try {
      watcher.kill();
    } catch {
      /* ignore */
    }
    watcher = null;
  }
}

app.on('will-quit', () => {
  stopFullscreenYield();
  stopTopmost();
});
