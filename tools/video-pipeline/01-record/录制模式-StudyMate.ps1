# 录屏模式启动 StudyMate
# 作用：以 CC_DISABLE_CONTENT_PROTECTION=1 启动，关闭窗口的"禁止截屏"内容保护，
#       让 OBS / 截图 能真正拍到界面。只对本次进程生效，不改安装包、不改默认行为。
# 用法：
#   .\录制模式-StudyMate.ps1              重启应用并置为录屏模式
#   .\录制模式-StudyMate.ps1 -NoRestart   不重启，只校验当前进程是否可录（会提示需要重启）
param(
    [switch]$NoRestart,
    [int]$TimeoutSec = 40
)
$ErrorActionPreference = 'Stop'
$exe = 'D:\StudyMate\StudyMate.exe'

Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;
public class SM {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out int aff);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    // 只认主窗（面积 > 1,000,000 px），跳过桌宠浮窗和气泡窗
    public static IntPtr FindMain() {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(160); GetWindowTextW(h, t, 160);
            if (t.ToString() == "StudyMate") {
                RECT r; GetWindowRect(h, out r);
                if (((long)(r.R - r.L) * (r.B - r.T)) > 1000000) { found = h; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
    public static int Affinity(IntPtr h) { int a; GetWindowDisplayAffinity(h, out a); return a; }
}
"@

if (-not $NoRestart) {
    Get-Process StudyMate -ErrorAction SilentlyContinue | ForEach-Object { $_.Kill() }
    Start-Sleep -Seconds 3
    $env:CC_DISABLE_CONTENT_PROTECTION = '1'
    Start-Process -FilePath $exe
    Write-Host "已以录屏模式启动：$exe" -ForegroundColor Cyan
}

$deadline = (Get-Date).AddSeconds($TimeoutSec)
$hwnd = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
    $hwnd = [SM]::FindMain()
    if ($hwnd -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 700
}
if ($hwnd -eq [IntPtr]::Zero) {
    Write-Host "等待 $TimeoutSec 秒仍未找到主窗（面积 > 1M）。可能还在启动，或已在后台最小化。" -ForegroundColor Yellow
    exit 1
}

$aff = [SM]::Affinity($hwnd)
if ($aff -eq 0) {
    Write-Host "OK  主窗 hwnd=$hwnd affinity=0x0（可录）" -ForegroundColor Green
} else {
    Write-Host "警告  主窗 hwnd=$hwnd affinity=0x$($aff.ToString('X'))（仍被内容保护挡住，需带环境变量重启）" -ForegroundColor Red
    exit 2
}

[SM]::ShowWindow($hwnd, 9) | Out-Null
[SM]::SetForegroundWindow($hwnd) | Out-Null
Write-Host "主窗已置前。接下来：& 'D:\伴学\release\video\obs-remote.ps1' start" -ForegroundColor Gray