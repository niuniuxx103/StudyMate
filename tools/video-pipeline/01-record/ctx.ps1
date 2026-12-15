# ctx.ps1 —— 录制上下文（dot-source 用）
# 只做一件事：把 StudyMate 摆到定稿取景，挡住其它窗口，并保证每一次点击前应用真的在最前面。
# 用法（在 plan 脚本第一行）：
#   . "$PSScriptRoot\ctx.ps1"
#   Init-App              # 摆位 + 隐藏豆包/NVIDIA + 置前 + 校验
#   Go 120 210            # 点取景坐标(1920x1080 空间)
#   Shot 'probe'          # 抓一帧看效果

Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;using System.Collections.Generic;
public class CX {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out R r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int hh,uint f);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int hh,bool rp);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h,ref WP p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int p);
  [DllImport("kernel32.dll")] public static extern int GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(int a,int b,bool f);
  public static bool ForceFore(IntPtr h){
    if(h==IntPtr.Zero) return false;
    IntPtr fg=GetForegroundWindow(); if(fg==h) return true;
    int dummy=0;
    int fgt=GetWindowThreadProcessId(fg,out dummy);
    int me=GetCurrentThreadId();
    bool ok=false;
    if(fgt!=me){ ok=AttachThreadInput(fgt,me,true); }
    ShowWindow(h,9); BringWindowToTop(h); SetForegroundWindow(h);
    if(ok) AttachThreadInput(fgt,me,false);
    System.Threading.Thread.Sleep(200);
    return GetForegroundWindow()==h; }
  public delegate bool EnumProc(IntPtr h,IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb,IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct R{public int L,T,Ri,B;}
  [StructLayout(LayoutKind.Sequential)] public struct WP{public int length,flags,showCmd; public PI mn,mx; public R normal;}
  [StructLayout(LayoutKind.Sequential)] public struct PI{public int X,Y;}
  public static string Text(IntPtr h){ var t=new StringBuilder(300); GetWindowTextW(h,t,300); return t.ToString(); }
  public static IntPtr Fore(){ return GetForegroundWindow(); }
  public static int NormalArea(IntPtr h){ WP wp=new WP(); wp.length=Marshal.SizeOf(typeof(WP)); if(GetWindowPlacement(h,ref wp)) return (wp.normal.Ri-wp.normal.L)*(wp.normal.B-wp.normal.T); return 0; }
  public static uint Pid(IntPtr h){ uint p; GetWindowThreadProcessId(h,out p); return p; }
  public static int Area(IntPtr h){ R r; GetWindowRect(h,out r); return (r.Ri-r.L)*(r.B-r.T); }
  public static IntPtr FindMain(int[] pids){
    IntPtr best=IntPtr.Zero; int ba=0;
    EnumWindows(delegate(IntPtr h,IntPtr l){
      uint p; GetWindowThreadProcessId(h,out p);
      bool hit=false; foreach(int q in pids) if((int)p==q) hit=true;
      if(hit){ int a=NormalArea(h); if(a>ba && a>1000000){ ba=a; best=h; } }
      return true; },IntPtr.Zero);
    return best; }
  public static List<IntPtr> ByPidSize(int[] pids,int lo,int hi){
    var o=new List<IntPtr>();
    EnumWindows(delegate(IntPtr h,IntPtr l){
      uint p; GetWindowThreadProcessId(h,out p);
      bool hit=false; foreach(int q in pids) if((int)p==q) hit=true;
      if(hit){ int a=Area(h); if(a>lo && a<hi) o.Add(h); }
      return true; },IntPtr.Zero);
    return o; }
  public static void Hide(string part){
    EnumWindows(delegate(IntPtr h,IntPtr l){
      if(Text(h).Contains(part)) ShowWindow(h,6);
      return true; },IntPtr.Zero); }
  public static bool Down(int vk){ return (GetAsyncKeyState(vk) & 0x8000)!=0; }
}
"@

$script:APP = @(20, 91, 2520, 1425)
$script:CAP = @(30, 143, 2440, 1373)
$script:OUT = 'D:\伴学\release\video\raw\retake2'
$script:WS  = 'C:\Users\hp\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace'
$script:Main = [IntPtr]::Zero

function SX([double]$x) { [int][math]::Round($script:CAP[0] + $x * $script:CAP[2] / 1920.0) }
function SY([double]$y) { [int][math]::Round($script:CAP[1] + $y * $script:CAP[3] / 1080.0) }

function Get-SmPids { [int[]]@(Get-Process StudyMate -ErrorAction SilentlyContinue | Select-Object -Expand Id) }

function Init-App {
  $pids = Get-SmPids
  if (-not $pids) { throw 'StudyMate 没在跑' }
  $h = [CX]::FindMain($pids)
  if ($h -eq [IntPtr]::Zero) { throw '没找到主窗（最小化了？）' }
  $script:Main = $h
  [void][CX]::ShowWindow($h, 9); Start-Sleep -Milliseconds 400
  [void][CX]::SetWindowPos($h, ((New-Object IntPtr(0))), $script:APP[0], $script:APP[1], $script:APP[2], $script:APP[3], 0x40)
  Start-Sleep -Milliseconds 400
  [void][CX]::SetWindowPos($h, ((New-Object IntPtr(0))), $script:APP[0], $script:APP[1], $script:APP[2], $script:APP[3], 0x40)
  Start-Sleep -Milliseconds 300
  $r = [CX+R]::new(); [void][CX]::GetWindowRect($h, [ref]$r)
  if (($r.Ri - $r.L) -lt 2400) { throw "窗口只有 $($r.Ri-$r.L) 宽，取景会带出桌面" }
  # 挡掉其它窗口
  [CX]::Hide('豆包'); [CX]::Hide('Doubao'); [CX]::Hide('NVIDIA GeForce Overlay'); [CX]::Hide('Windows 输入体验')
  Start-Sleep -Milliseconds 600
  # 桌宠挪出取景框
  foreach ($ph in [CX]::ByPidSize($pids, 120000, 700000)) {
    [void][CX]::SetWindowPos($ph, ((New-Object IntPtr(0))), 2560, 980, 382, 543, 0x40)
  }
  Focus-App
  [void][CX]::SetCursorPos((SX 1500), (SY 950))
  Start-Sleep -Milliseconds 300
}

function Focus-App {
  if ($script:Main -eq [IntPtr]::Zero) {
    $p = Get-SmPids
    if (-not $p) { throw 'StudyMate 没在跑' }
    $script:Main = [CX]::FindMain($p)
    if ($script:Main -eq [IntPtr]::Zero) { throw '还没 Init-App' }
  }
  for ($i = 0; $i -lt 8; $i++) {
    if ([CX]::ForceFore($script:Main)) { return $true }
    Start-Sleep -Milliseconds 200
  }
  throw "应用抢不到焦点（当前前台是 $([CX]::Text([CX]::Fore()))）"
}

function Go([double]$x, [double]$y, [int]$ms = 250) {
  Focus-App
  [void][CX]::SetCursorPos((SX $x), (SY $y))
  Start-Sleep -Milliseconds $ms
  [CX]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [CX]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}

function Hover([double]$x, [double]$y, [int]$ms = 300) {
  Focus-App
  [void][CX]::SetCursorPos((SX $x), (SY $y))
  Start-Sleep -Milliseconds $ms
}

function Dbl([double]$x, [double]$y, [int]$ms = 300) {
  Focus-App
  [void][CX]::SetCursorPos((SX $x), (SY $y)); Start-Sleep -Milliseconds $ms
  [CX]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [CX]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 110
  [CX]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [CX]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}

function WheelN([int]$n) {
  Focus-App
  $d = if ($n -gt 0) { [uint32]120 } else { [uint32]4294967176 }
  for ($i = 0; $i -lt [math]::Abs($n); $i++) { [CX]::mouse_event(0x0800, 0, 0, [uint32]$d, [UIntPtr]::Zero); Start-Sleep -Milliseconds 110 }
}

function TypeText([string]$t, [int]$after = 250) {
  Set-Clipboard -Value $t
  Start-Sleep -Milliseconds 120
  [CX]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [CX]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
  [CX]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
  [CX]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds $after
}

function Enter { [CX]::keybd_event(0x0D, 0, 0, [UIntPtr]::Zero); [CX]::keybd_event(0x0D, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 200 }
function Esc   { [CX]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero); [CX]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 200 }
function Wait([int]$ms) { Start-Sleep -Milliseconds $ms }

function Shot([string]$tag) {
  $f = Join-Path $script:WS ("s_" + $tag + ".png")
  & ffmpeg -y -loglevel error -f gdigrab -framerate 60 -offset_x $script:CAP[0] -offset_y $script:CAP[1] -video_size "$($script:CAP[2])x$($script:CAP[3])" -i desktop -frames:v 1 -vf "scale=1920:1080:flags=lanczos" $f
  $f
}

# ---------- 录制 ----------
$script:RecProc = $null
$script:RecOut  = $null

function Start-Rec([string]$name) {
  New-Item -ItemType Directory -Force -Path $script:OUT | Out-Null
  $script:RecOut = Join-Path $script:OUT ("$name.mkv")
  $ff = (Get-Command ffmpeg).Source
  $args = @('-y','-loglevel','warning',
    '-f','gdigrab','-framerate','60','-use_wallclock_as_timestamps','1','-draw_mouse','1',
    '-offset_x',$script:CAP[0],'-offset_y',$script:CAP[1],'-video_size',"$($script:CAP[2])x$($script:CAP[3])",
    '-i','desktop',
    '-vf','scale=1920:1080:flags=lanczos,fps=60','-fps_mode','cfr',
    '-c:v','h264_nvenc','-preset','p4','-rc','constqp','-qp','18',
    '-pix_fmt','yuv420p','-g','120','-an',
    '-f','matroska',$script:RecOut)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $ff
  foreach ($x in $args) { $psi.ArgumentList.Add($x) }
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardOutput = $true
  $script:RecProc = [System.Diagnostics.Process]::Start($psi)
  try { $script:RecProc.PriorityClass = 'AboveNormal' } catch {}
  $script:RecStart = Get-Date
  Write-Host "起录 $($script:RecOut)" -ForegroundColor Cyan
  Start-Sleep -Milliseconds 1500
}

function Stop-Rec {
  if ($null -eq $script:RecProc) { return }
  Start-Sleep -Milliseconds 700
  if (-not $script:RecProc.HasExited) {
    try { $script:RecProc.StandardInput.WriteLine('q'); $script:RecProc.StandardInput.Flush() } catch {}
    if (-not $script:RecProc.WaitForExit(8000)) { Stop-Process -Id $script:RecProc.Id -Force }
  }
  Start-Sleep -Milliseconds 400
  $el = [math]::Round(((Get-Date) - $script:RecStart).TotalSeconds,1)
  if (Test-Path $script:RecOut) {
    $mb = [math]::Round((Get-Item $script:RecOut).Length/1MB,2)
    $dur = & ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $script:RecOut
    Write-Host "停录 $($script:RecOut)  ${el}s  ${mb}MB  片长 $dur s" -ForegroundColor Cyan
  }
  $script:RecProc = $null
}

function DragTo([double]$x1,[double]$y1,[double]$x2,[double]$y2,[int]$steps=24,[int]$delay=45){
  [void][CX]::SetCursorPos((SX $x1),(SY $y1)); Start-Sleep -Milliseconds 250
  [CX]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 120
  for($i=1;$i -le $steps;$i++){
    $x = $x1 + ($x2-$x1)*$i/$steps
    $y = $y1 + ($y2-$y1)*$i/$steps
    [void][CX]::SetCursorPos((SX $x),(SY $y))
    Start-Sleep -Milliseconds $delay
  }
  Start-Sleep -Milliseconds 180
  [CX]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400
}

