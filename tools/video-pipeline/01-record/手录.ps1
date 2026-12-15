# 手录：一键摆位 → 起录 → 你自由操作 → 按 F12 优雅停录
# 与 拍.ps1 的区别：不需要预先写时间线，人在画面里操作，脚本只负责"规格正确 + 收尾干净"
#
# 用法：
#   .\手录.ps1 -Name G3                应用摆到标准取景框，开录
#   .\手录.ps1 -Name G5b -Frame desk   隐藏应用，录桌面（Word/PPT/浏览器/系统信息）
#   .\手录.ps1 -Name G2 -Pet           桌宠留在取景框内（镜5、镜42用）
#
# 停录用 F12：全局生效，不用把窗口切回来，不会往应用里输入任何字符。
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [ValidateSet('app', 'desk', 'keep')][string]$Frame = 'app',
  [switch]$Pet,
  [string]$OutDir = 'D:\伴学\release\video\raw\retake2',
  [switch]$NoSetup,
  [int]$MaxMinutes = 12
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;
public class HM {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref W p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  [StructLayout(LayoutKind.Sequential)] public struct W { public int length, flags, showCmd; public POINT min, max; public RECT normal; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Hide(string part) {
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
      if (t.ToString().Contains(part)) ShowWindow(h, 6);
      return true;
    }, IntPtr.Zero);
  }
  public static int NormalArea(IntPtr h) {
    W wp = new W(); wp.length = Marshal.SizeOf(typeof(W));
    if (GetWindowPlacement(h, ref wp)) return (wp.normal.R - wp.normal.L) * (wp.normal.B - wp.normal.T);
    return 0;
  }
  public static int Area(IntPtr h) { RECT r; GetWindowRect(h, out r); return (r.R - r.L) * (r.B - r.T); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static System.Collections.ArrayList All() {
    var o = new System.Collections.ArrayList();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (IsWindowVisible(h)) {
        var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
        if (t.Length > 0) o.Add(h);
      }
      return true;
    }, IntPtr.Zero);
    return o;
  }
}
"@

# ---------- 定稿几何（改一个数就全错，别动） ----------
$APP = @(20, 91, 2520, 1425)     # 应用窗口：位置与尺寸
$CAP = @(30, 143, 2440, 1373)    # 取景框：y=143 跳过 52px 原生标题栏

# ---------- 摆位 ----------
if (-not $NoSetup) {
  $pids = [int[]]@(Get-Process StudyMate -ErrorAction SilentlyContinue | Select-Object -Expand Id)
  if (-not $pids) { throw 'StudyMate 没在跑，先跑 .\录制模式-StudyMate.ps1' }

  $sm = [IntPtr]::Zero; $best = 0
  $all = [HM]::All()
  foreach ($h in $all) {
    if ($pids -contains [int][HM]::Pid($h)) {
      $a = [HM]::NormalArea($h)          # 桌宠只有 38 万，主窗 > 100 万
      if ($a -gt $best -and $a -gt 1000000) { $best = $a; $sm = $h }
    }
  }
  if ($sm -eq [IntPtr]::Zero) { throw '没找到 StudyMate 主窗（可能被最小化）' }

  if ($Frame -eq 'app') {
    [void][HM]::ShowWindow($sm, 9); Start-Sleep -Milliseconds 350
    [void][HM]::SetWindowPos($sm, (New-Object IntPtr(-1)), $APP[0], $APP[1], $APP[2], $APP[3], 0x40)
    Start-Sleep -Milliseconds 350
    [void][HM]::SetWindowPos($sm, (New-Object IntPtr(-1)), $APP[0], $APP[1], $APP[2], $APP[3], 0x40)
    [void][HM]::SetForegroundWindow($sm); Start-Sleep -Milliseconds 300
    $r = [HM+RECT]::new(); [void][HM]::GetWindowRect($sm, [ref]$r)
    if (($r.R - $r.L) -lt 2400) { Write-Host "警告：窗口只有 $($r.R-$r.L) 宽，取景会带出桌面，检查一下" -ForegroundColor Yellow }
  } elseif ($Frame -eq 'desk') {
    [void][HM]::ShowWindow($sm, 6); Start-Sleep -Milliseconds 400
  }

  [HM]::Hide('豆包'); [HM]::Hide('Doubao'); [HM]::Hide('NVIDIA GeForce Overlay')
  Start-Sleep -Milliseconds 600

  # 桌宠：默认挪出取景框；-Pet 时摆进右下角安全位（不压输入框）
  $petX = if ($Pet) { 2080 } else { 2560 }
  $petY = if ($Pet) { 940 }  else { 980 }
  foreach ($h in $all) {
    if (($pids -contains [int][HM]::Pid($h)) -and [HM]::Area($h) -gt 120000 -and [HM]::Area($h) -lt 700000) {
      [void][HM]::SetWindowPos($h, (New-Object IntPtr(-1)), $petX, $petY, 382, 543, 0x40)
      Write-Host ("桌宠 -> {0},{1}" -f $petX, $petY) -ForegroundColor DarkGray
    }
  }
  [void][HM]::SetCursorPos(2000, 1300); Start-Sleep -Milliseconds 200
  [HM]::Key(0x1B); Start-Sleep -Milliseconds 300     # 收掉可能存在的悬停气泡
  if ($Frame -eq 'app') { [void][HM]::SetForegroundWindow($sm); Start-Sleep -Milliseconds 400 }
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

Write-Host ''
Write-Host "=== 录制中：$out" -ForegroundColor Cyan
Write-Host '=== 前 4 秒请保持静止（剪辑对齐点）…' -ForegroundColor DarkGray
$sw = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Milliseconds 1200
Start-Sleep -Seconds 4
Write-Host '=== 可以操作了。做完按 F12 停录（全局，不用切窗口）' -ForegroundColor Green

$stopped = $false
try {
  while ($sw.Elapsed.TotalMinutes -lt $MaxMinutes) {
    if ([HM]::Down(0x7B)) { $stopped = $true; break }   # VK_F12
    Start-Sleep -Milliseconds 80
  }
} finally {
  Start-Sleep -Milliseconds 800      # 停手后再留 0.8 秒尾巴，方便切
  if (-not $proc.HasExited) {
    try { $proc.StandardInput.WriteLine('q'); $proc.StandardInput.Flush() } catch { }
    if (-not $proc.WaitForExit(8000)) { Stop-Process -Id $proc.Id -Force }
  }
  Start-Sleep -Milliseconds 500
  Remove-Item (Join-Path $OutDir '_current.pid') -Force -ErrorAction SilentlyContinue
  $el = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  if ($stopped) { Write-Host "`n=== 已停录 $Name  ${el}s" -ForegroundColor Cyan }
  else { Write-Host "`n=== 到了 ${MaxMinutes} 分钟上限，自动停录 $Name" -ForegroundColor Yellow }

  if (Test-Path $out) {
    $mb = [math]::Round((Get-Item $out).Length / 1MB, 2)
    $dur = & ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $out
    $spec = & ffprobe -v error -select_streams v:0 -show_entries stream=width,height,avg_frame_rate -of default=nw=1 $out
    Write-Host "  $mb MB  时长 $dur s" -ForegroundColor Gray
    $spec -split "`n" | Where-Object { $_ } | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
    if ([double]$dur -lt 5) { Write-Host '  太短了，这条基本没用，重录' -ForegroundColor Yellow }
  } else {
    Write-Host '  没写出文件，看上面 ffmpeg 的报错' -ForegroundColor Red
  }
}
