# 拍：摆位 → 起录 → 执行 time-line 里的动作 → 停录
# 用法：.\拍.ps1 -Name S3 -Plan .\plan-S3.ps1
param(
  [string]$Name = 'group',
  [ValidateSet('app','desk','off')][string]$Frame = 'app',
  [Parameter(Mandatory = $true)][string]$Plan,
  [string]$OutDir = 'D:\伴学\release\video\raw\takes',
  [switch]$NoSetup
)
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;
public class M {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  public static IntPtr Find(string part, int minArea) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
      if (t.ToString().Contains(part)) {
        RECT r; GetWindowRect(h, out r);
        if ((long)(r.R-r.L)*(r.B-r.T) >= minArea) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Hide(string part) {
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
      if (t.ToString().Contains(part)) ShowWindow(h, 6);
      return true;
    }, IntPtr.Zero);
  }
  public static void Click() {
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void DblClick() {
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(120);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int delta) { mouse_event(0x0800, 0, 0, (uint)delta, UIntPtr.Zero); }
  public static void Key(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
  public static void Paste() {
    // Ctrl+V
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    keybd_event(0x56, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60);
    keybd_event(0x56, 0, 2, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
"@

$APP = @(20, 91, 2520, 1425)
$CAP = @(30, 143, 2440, 1373)   # 采集矩形 = 取景框

# ---------- 供时间线调用的坐标换算：参数用 1920x1080 取景坐标 ----------
function SX([double]$x) { [int][math]::Round($CAP[0] + $x * $CAP[2] / 1920.0) }
function SY([double]$y) { [int][math]::Round($CAP[1] + $y * $CAP[3] / 1080.0) }
function Pt([double]$x, [double]$y) { , @((SX $x), (SY $y)) }

function uMove([double]$x, [double]$y, [int]$ms = 260) {
  $p = Pt $x $y
  [void][M]::SetCursorPos($p[0], $p[1])
  Start-Sleep -Milliseconds $ms
}
function uClick([double]$x, [double]$y, [int]$after = 300) {
  uMove -x $x -y $y -ms 320
  [M]::Click()
  Start-Sleep -Milliseconds $after
}
function uDblClick([double]$x, [double]$y, [int]$after = 400) {
  uMove -x $x -y $y -ms 320
  [M]::DblClick()
  Start-Sleep -Milliseconds $after
}
function uWheel([int]$n) {
  for ($i = 0; $i -lt [math]::Abs($n); $i++) {
    [M]::Wheel($(if ($n -gt 0) { 120 } else { -120 }))
    Start-Sleep -Milliseconds 120
  }
}
function uWait([int]$ms) { Start-Sleep -Milliseconds $ms }
function uType([string]$text, [int]$after = 200) {
  Set-Clipboard -Value $text
  Start-Sleep -Milliseconds 150
  [M]::Paste()
  Start-Sleep -Milliseconds $after
}
function uEnter() { [M]::Key(0x0D); Start-Sleep -Milliseconds 200 }
function uEsc() { [M]::Key(0x1B); Start-Sleep -Milliseconds 200 }
function uShot([string]$tag) { "  >> $tag @ $(Get-Date -Format 'HH:mm:ss')" | Write-Host }

# ---------- 摆位 ----------
Add-Type @"
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public class S {
  [DllImport("user32.dll")] public static extern bool EnumWindows(P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public delegate bool P(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L,T,Ri,B; }
  public static List<IntPtr> All() {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) { if (IsWindowVisible(h)) { var t=new StringBuilder(4); if (GetWindowTextW(h,t,4) > 0) list.Add(h); } return true; }, IntPtr.Zero);
    return list;
  }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static int Area(IntPtr h) { R r; GetWindowRect(h, out r); return (r.Ri-r.L)*(r.B-r.T); }
  public static int NormalArea(IntPtr h) { W wp = new W(); wp.length = Marshal.SizeOf(typeof(W)); if (GetWindowPlacement(h, ref wp)) return (wp.normal.Ri - wp.normal.L) * (wp.normal.B - wp.normal.T); return Area(h); }
  [StructLayout(LayoutKind.Sequential)] public struct W { public int length, flags, showCmd; public POINT min, max; public R normal; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref W p);
}
"@

if (-not $NoSetup) {
  # Electron 的 MainWindowHandle 指向桌宠窗，必须按 PID + 面积挑主窗
  $pids = [int[]]@(Get-Process StudyMate -ErrorAction SilentlyContinue | Select-Object -Expand Id)
  $sm = [IntPtr]::Zero; $best = 0
  foreach ($h in [S]::All()) {
    $pid_ = [int][S]::Pid($h)
    if ($pids -contains $pid_) {
      $a = [S]::NormalArea($h)      # 用还原后的正常尺寸判断，最小化时 GetWindowRect 是 -32000/276x45
      if ($a -gt $best -and $a -gt 1000000) { $best = $a; $sm = $h }
    }
  }
  if ($sm -eq [IntPtr]::Zero) { throw '没找到 StudyMate 主窗（可能被最小化或已退出）' }
  "主窗 hwnd=$sm 面积=$best"
  if ($Frame -eq 'app') {
    [void][M]::ShowWindow($sm, 9); Start-Sleep -Milliseconds 350
    [void][M]::SetWindowPos($sm, (New-Object IntPtr(-1)), $APP[0], $APP[1], $APP[2], $APP[3], 0x40)
    Start-Sleep -Milliseconds 350
    [void][M]::SetForegroundWindow($sm); Start-Sleep -Milliseconds 250
  } elseif ($Frame -eq 'desk') {
    [void][M]::ShowWindow($sm, 6); Start-Sleep -Milliseconds 400
  }
  [M]::Hide('豆包'); [M]::Hide('Doubao')
  Start-Sleep -Milliseconds 600
  # 桌宠挪到取景框外（x>2470 即不入画），并点掉悬停气泡
  foreach ($h in [S]::All()) {
    $p = [int][S]::Pid($h); $a = [S]::Area($h)
    if ($pids -contains $p -and $a -gt 120000 -and $a -lt 700000) {
      [void][M]::SetWindowPos($h, (New-Object IntPtr(-1)), 2560, 980, 382, 543, 0x40)
      "桌宠 $h 已移出取景框"
    }
  }
  [void][M]::SetCursorPos(2000, 1300)
  Start-Sleep -Milliseconds 300
  [M]::Key(0x1B)
  Start-Sleep -Milliseconds 400
}

# ---------- 起录 ----------
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$out = Join-Path $OutDir "$Name.mkv"
$ff = (Get-Command ffmpeg).Source
$ffArgs = @('-y', '-loglevel', 'warning',
  '-f', 'gdigrab', '-framerate', '60', '-use_wallclock_as_timestamps', '1', '-draw_mouse', '1',
  '-offset_x', $CAP[0], '-offset_y', $CAP[1], '-video_size', "$($CAP[2])x$($CAP[3])",
  '-i', 'desktop',
  '-vf', 'scale=1920:1080:flags=lanczos,fps=60', '-fps_mode', 'cfr',
  '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'constqp', '-qp', '18',
  '-pix_fmt', 'yuv420p', '-g', '120', '-an',
  '-f', 'matroska', $out)
# 用 Process + 重定向 stdin：停录时给 ffmpeg 发 q，让它正常收尾（否则 kill 会丢尾帧/坏时长）
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $ff
foreach ($x in $ffArgs) { $psi.ArgumentList.Add($x) }
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true
$psi.RedirectStandardError = $true
$psi.RedirectStandardOutput = $true
$proc = [System.Diagnostics.Process]::Start($psi)
try { $proc.PriorityClass = 'AboveNormal' } catch { }
$proc.Id | Set-Content (Join-Path $OutDir '_current.pid')
"起录 $out (pid=$($proc.Id))"
Start-Sleep -Milliseconds 1500      # 让第一帧稳定，片头留白

# ---------- 跑时间线 ----------
$sw = [Diagnostics.Stopwatch]::StartNew()
try {
  $Plan = (Resolve-Path $Plan).Path
  . $Plan
} catch {
  "时间线中断：$($_.Exception.Message)" | Write-Host -ForegroundColor Red
} finally {
  Start-Sleep -Milliseconds 600
  if (-not $proc.HasExited) {
    try { $proc.StandardInput.WriteLine('q'); $proc.StandardInput.Flush() } catch { }
    if (-not $proc.WaitForExit(6000)) { Stop-Process -Id $proc.Id -Force }
  }
  Start-Sleep -Milliseconds 400
  $el = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  if (Test-Path $out) {
    $mb = [math]::Round((Get-Item $out).Length / 1MB, 2)
    "停录 $Name  ${el}s  ${mb}MB -> $out"
  }
}
