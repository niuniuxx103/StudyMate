param(
  [int]$Keep = 18,      # 检测到目标窗口后继续录多少秒
  [int]$MaxWait = 600,  # 最多等多久（秒）
  [int]$MinArea = 800000 # 只认主窗（浮窗约 20 万像素，主窗百万级）
)
$ErrorActionPreference = 'Stop'
$remote = 'D:\伴学\release\video\obs-remote.ps1'

Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;
public class CapWatch {
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
 // 返回：0 未就绪，1 窗口在前台且非最小化
 public static int Check(out string detail){
  IntPtr best = IntPtr.Zero; string bestInfo = "";
  EnumWindows(delegate(IntPtr h, IntPtr l){
   var t=new StringBuilder(128); GetWindowTextW(h,t,128);
   if(t.ToString()!="StudyMate") return true;
   RECT r; GetWindowRect(h, out r);
   long area = (long)(r.R-r.L)*(r.B-r.T);
   if(area > 800000 && IsWindowVisible(h) && !IsIconic(h)) { best = h; bestInfo = "rect="+r.L+","+r.T+" "+area; }
   return true; }, IntPtr.Zero);
  detail = bestInfo;
  if(best==IntPtr.Zero) return 0;
  if(GetForegroundWindow()==best) return 1;
  return 2;
 }
}
"@

& $remote start | Out-Null
Write-Output "recording started $(Get-Date -Format 'HH:mm:ss')"

$t0 = Get-Date
$readyAt = $null
$lastState = -1
while (((Get-Date) - $t0).TotalSeconds -lt $MaxWait) {
  $d = ""
  $st = [CapWatch]::Check([ref]$d)
  if ($st -ne $lastState) {
    Write-Output ("{0} state={1} {2}" -f (Get-Date -Format 'HH:mm:ss'), $st, $d)
    $lastState = $st
  }
  if ($st -eq 1) {
    if (-not $readyAt) { $readyAt = Get-Date; Write-Output "target frontmost, holding $Keep s" }
    if (((Get-Date) - $readyAt).TotalSeconds -ge $Keep) { break }
  } else {
    $readyAt = $null
  }
  Start-Sleep -Milliseconds 500
}
if (-not $readyAt) { Write-Output "WARN: 目标窗口始终没有稳定在前台，按超时停止" }
& $remote stop
Start-Sleep 5
Get-ChildItem 'D:\伴学\release\video\raw' -Filter *.mkv | Sort-Object LastWriteTime -Descending | Select-Object -First 1 FullName, @{n='MB';e={[math]::Round($_.Length/1MB)}}
