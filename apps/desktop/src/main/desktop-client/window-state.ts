/**
 * B 站 Windows 客户端窗口探测与选窗。
 *
 * 为什么用 PowerShell：Electron 主进程没有 Win32 绑定，而窗口枚举需要
 * 进程名/类名/客户区/虚拟桌面等原生信息。脚本以 ASCII 写入 userData，
 * 结果用 base64(UTF-8 JSON) 回传，避免 PowerShell 5 的代码页问题。
 */
import { app, powerMonitor } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ClientWindow {
  hwnd: number;
  title: string;
  className: string;
  pid: number;
  rect: { x: number; y: number; width: number; height: number };
  client: { x: number; y: number; width: number; height: number };
  dpi: number;
  scaleFactor: number;
  visible: boolean;
  iconic: boolean;
  /** null = COM 不可用，调用方按 true 处理 */
  onDesktop: boolean | null;
  foreground: boolean;
}

export interface WindowProbe {
  at: number;
  windows: ClientWindow[];
  locked: boolean;
  probeDegraded: boolean;
}

const PROBE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class CCPROBE {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  public static void EnableDpi() {
    // PowerShell 宿主默认 DPI 不感知，GetWindowRect 会被虚拟化成 DIP；
    // 切到 per-monitor V2 让窗口/客户区坐标回到物理像素，driver 再按 dpi/96 换算。
    try { if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A5CD92FF-29BE-454C-8D04-D82879FB3F1B")]
  public interface IVirtualDesktopManager {
    [PreserveSig] int IsWindowOnCurrentVirtualDesktop(IntPtr h, [MarshalAs(UnmanagedType.Bool)] out bool on);
    [PreserveSig] int GetWindowDesktopId(IntPtr h, out Guid id);
    [PreserveSig] int MoveWindowToDesktop(IntPtr h, ref Guid id);
  }
  [ComImport, Guid("AA509086-5CA9-4C25-8F95-589D3C07B48A")] public class VirtualDesktopManager {}
  public static List<string> Rows = new List<string>();
  public static HashSet<uint> Target = new HashSet<uint>();
  public static IntPtr Fg = IntPtr.Zero;
  public static bool Collect(IntPtr h, IntPtr p) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (!Target.Contains(pid)) return true;
    if (GetParent(h) != IntPtr.Zero) return true;
    var t = new StringBuilder(512); GetWindowTextW(h, t, 512);
    var c = new StringBuilder(256); GetClassNameW(h, c, 256);
    RECT r; GetWindowRect(h, out r);
    RECT cr; GetClientRect(h, out cr);
    POINT o; o.X = 0; o.Y = 0; ClientToScreen(h, ref o);
    uint dpi = 96;
    try { dpi = GetDpiForWindow(h); } catch {}
    if (dpi == 0) dpi = 96;
    Rows.Add(h.ToInt64() + "\t" + pid + "\t" + (IsWindowVisible(h) ? 1 : 0) + "\t" + (IsIconic(h) ? 1 : 0)
      + "\t" + r.L + "," + r.T + "," + (r.R - r.L) + "," + (r.B - r.T)
      + "\t" + o.X + "," + o.Y + "," + (cr.R - cr.L) + "," + (cr.B - cr.T)
      + "\t" + dpi + "\t" + c.ToString() + "\t" + t.ToString()
      + "\t" + (Fg == h ? 1 : 0));
    return true;
  }
}
"@
$vdm = $null
try { $vdm = New-Object CCPROBE+VirtualDesktopManager } catch {}
$pids = @()
foreach ($p in Get-Process) {
  try { if ($p.Path -and $p.Path -match '(?i)bilibili') { $pids += [uint32]$p.Id } } catch {}
}
if ($pids.Count -eq 0) { Write-Output 'B64='; exit 0 }
[CCPROBE]::EnableDpi()
[CCPROBE]::Rows.Clear()
[CCPROBE]::Target.Clear()
[CCPROBE]::Fg = [CCPROBE]::GetForegroundWindow()
foreach ($id in $pids) { [void][CCPROBE]::Target.Add($id) }
[void][CCPROBE]::EnumWindows([CCPROBE+EnumProc]{ param($h, $l) [CCPROBE]::Collect($h, $l) }, [IntPtr]::Zero)
$rows = @()
foreach ($line in [CCPROBE]::Rows) {
  $f = $line.Split([char]9)
  $onCur = $null
  if ($vdm) { try { $b = $false; $hr = $vdm.IsWindowOnCurrentVirtualDesktop([IntPtr][int64]$f[0], [ref]$b); if ($hr -eq 0) { $onCur = [bool]$b } } catch {} }
  $rows += [pscustomobject]@{
    hwnd = [long]$f[0]; pid = [int]$f[1];
    visible = ($f[2] -eq '1'); iconic = ($f[3] -eq '1');
    rect = $f[4]; client = $f[5]; dpi = [int]$f[6];
    className = $f[7]; title = $f[8]; foreground = ($f[9] -eq '1');
    onDesktop = $onCur
  }
}
$json = [pscustomobject]@{ ok = $true; windows = $rows } | ConvertTo-Json -Depth 6 -Compress
Write-Output ('B64=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
`;

/** 诊断：窗口探测同样每次起 PowerShell，统计调用量与并发峰值 */
const probeStats = { calls: 0, active: 0, maxActive: 0 };

export function getProbeStats() {
  return { ...probeStats };
}

let cached: WindowProbe = { at: 0, windows: [], locked: false, probeDegraded: false };
let vdmWarned = false;
let inflight: Promise<WindowProbe> | null = null;
let locked = false;
let lockWatchStarted = false;
let scriptPath: string | null = null;
let writeFailed = false;

export function startLockWatch() {
  if (lockWatchStarted) return;
  lockWatchStarted = true;
  powerMonitor.on('lock-screen', () => {
    locked = true;
  });
  powerMonitor.on('unlock-screen', () => {
    locked = false;
  });
}

export function isLocked() {
  return locked;
}

function ensureScript(): string | null {
  if (scriptPath) return scriptPath;
  if (writeFailed) return null;
  try {
    const dir = path.join(app.getPath('userData'), 'desktop-client');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'window-probe.ps1');
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== PROBE_SCRIPT) {
      fs.writeFileSync(file, PROBE_SCRIPT, 'utf8');
    }
    scriptPath = file;
    return file;
  } catch {
    writeFailed = true;
    return null;
  }
}

function parseRect(raw: string) {
  const [x, y, width, height] = String(raw).split(',').map((v) => Number(v) || 0);
  return { x, y, width, height };
}

function decodeOutput(stdout: string) {
  const line = String(stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.startsWith('B64='));
  if (!line) return null;
  const b64 = line.slice(4);
  if (!b64) return { ok: true, windows: [] as unknown[] };
  const text = Buffer.from(b64, 'base64').toString('utf8');
  return JSON.parse(text);
}

export async function probeWindows(): Promise<WindowProbe> {
  startLockWatch();
  if (inflight) return inflight;
  const script = ensureScript();
  if (!script) {
    return {
      at: Date.now(),
      windows: cached.windows,
      locked,
      probeDegraded: true
    };
  }
  probeStats.calls += 1;
  probeStats.active += 1;
  if (probeStats.active > probeStats.maxActive) probeStats.maxActive = probeStats.active;
  inflight = (async () => {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { timeout: 3000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }
      );
      const parsed = decodeOutput(stdout);
      if (!parsed || !Array.isArray(parsed.windows)) throw new Error('bad-probe-output');
      const windows: ClientWindow[] = parsed.windows.map((w: Record<string, unknown>) => {
        const dpi = Number(w.dpi) || 96;
        return {
          hwnd: Number(w.hwnd) || 0,
          title: String(w.title || ''),
          className: String(w.className || ''),
          pid: Number(w.pid) || 0,
          rect: parseRect(String(w.rect || '')),
          client: parseRect(String(w.client || '')),
          dpi,
          scaleFactor: dpi / 96,
          visible: Boolean(w.visible),
          iconic: Boolean(w.iconic),
          onDesktop: w.onDesktop === null || w.onDesktop === undefined ? null : Boolean(w.onDesktop),
          foreground: Boolean(w.foreground)
        };
      });
      cached = { at: Date.now(), windows, locked, probeDegraded: false };
      // COM 虚拟桌面接口不可用时 onDesktop 为 null：按"在当前桌面"处理，只提示一次
      if (!vdmWarned && windows.some((w) => w.onDesktop === null)) {
        vdmWarned = true;
        console.warn('[desktop-client] IVirtualDesktopManager 不可用，onDesktop 降级为 null（视为当前桌面）');
      }
      return cached;
    } catch {
      // 探测失败沿用上一份缓存，但标降级：驱动层会退回"仅看窗口源是否存在"
      return { at: Date.now(), windows: cached.windows, locked, probeDegraded: true };
    } finally {
      probeStats.active -= 1;
      inflight = null;
    }
  })();
  return inflight;
}

const HOME_TITLE = /^哔哩哔哩\s*[（(]/;

/** 选窗：播放窗优先，其次前台/面积；同面积并列时用类名和标题决胜 */
export function pickWindow(windows: ClientWindow[], prevHwnd?: number | null): ClientWindow | null {
  const candidates = (windows || []).filter((w) => {
    if (!w.visible || w.iconic) return false;
    if (w.onDesktop === false) return false;
    if (w.rect.width < 640 || w.rect.height < 360) return false;
    const title = String(w.title || '').trim();
    if (!title) return false;
    if (HOME_TITLE.test(title) || title === '哔哩哔哩') return false;
    return true;
  });
  if (!candidates.length) return null;
  const area = (w: ClientWindow) => w.rect.width * w.rect.height;
  const maxArea = Math.max(...candidates.map(area));
  const prev = prevHwnd ? candidates.find((w) => w.hwnd === prevHwnd) : null;
  if (prev && area(prev) >= maxArea * 0.8) return prev;
  const ranked = [...candidates].sort((a, b) => {
    const aw = a.className === 'Chrome_WidgetWin_1' ? 1 : 0;
    const bw = b.className === 'Chrome_WidgetWin_1' ? 1 : 0;
    if (aw !== bw) return bw - aw;
    if (a.foreground !== b.foreground) return a.foreground ? -1 : 1;
    if (area(a) !== area(b)) return area(b) - area(a);
    return String(b.title).length - String(a.title).length;
  });
  return ranked[0];
}

/** 自测用：说明为什么选中这个窗口 */
export function explainPick(windows: ClientWindow[], prevHwnd?: number | null) {
  const chosen = pickWindow(windows, prevHwnd);
  return {
    chosen: chosen ? { hwnd: chosen.hwnd, title: chosen.title, className: chosen.className, area: chosen.rect.width * chosen.rect.height } : null,
    candidates: (windows || []).map((w) => ({
      hwnd: w.hwnd,
      title: w.title,
      className: w.className,
      area: w.rect.width * w.rect.height,
      visible: w.visible,
      iconic: w.iconic,
      onDesktop: w.onDesktop,
      foreground: w.foreground,
      home: HOME_TITLE.test(String(w.title || '')) || String(w.title || '').trim() === '哔哩哔哩'
    })),
    prevHwnd: prevHwnd ?? null
  };
}
