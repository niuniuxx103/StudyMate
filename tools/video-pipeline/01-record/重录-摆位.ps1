# 重录摆位：把窗口摆到成片裁切表对应的精确位置（物理像素，不做 DPI 缩放换算）
# 前置：显示器 2560x1600、缩放 175% 保持不变。改缩放会让坐标与 build_films.py 的 CROP 全错。
#
# 用法：
#   .\重录-摆位.ps1 -Frame app           StudyMate 主窗 → 1680x1440 @ (880,64)   crop=1680:1440:880:64
#   .\重录-摆位.ps1 -Frame media         Edge/B站窗口 → 最大化 2560x1600 @ (0,0)  crop=2560:1440:0:80（再手动点网页全屏）
#   .\重录-摆位.ps1 -Frame desk          主窗最小化，只留桌面 + 桌宠
#   .\重录-摆位.ps1 -Frame app -Record 30  摆好后自动开录 30 秒再停（需要 OBS 已在跑）
#   .\重录-摆位.ps1 -Check               只读当前主窗位置，不摆位
param(
    [ValidateSet('app','media','desk')][string]$Frame = 'app',
    [int]$Record = 0,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;
public class LAY {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out int a);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT ptMin; public POINT ptMax; public RECT normal; }
    public static void Aware() { SetProcessDpiAwarenessContext((IntPtr)(-4)); }

    // 主窗：标题恰好 StudyMate 且最小化前的面积 > 100 万像素（跳过桌宠、气泡）
    public static IntPtr Main() {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
            if (t.ToString() == "StudyMate") {
                var wp = new WINDOWPLACEMENT(); wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
                if (GetWindowPlacement(h, ref wp)) {
                    if ((long)(wp.normal.R - wp.normal.L) * (wp.normal.B - wp.normal.T) > 1000000) { found = h; return false; }
                }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
    // 浏览器：标题里带 哔哩哔哩 / bilibili / 哔哩 / - Edge，取面积最大的那个
    public static IntPtr Browser() {
        IntPtr best = IntPtr.Zero; long bestA = 0;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(300); GetWindowTextW(h, t, 300);
            string s = t.ToString();
            if (s.Length > 0 && (s.Contains("哔哩哔哩") || s.Contains("bilibili") || s.Contains("哔哩") || s.Contains("Bilibili"))) {
                RECT r; GetWindowRect(h, out r);
                long a = (long)(r.R - r.L) * (r.B - r.T);
                if (a > bestA) { bestA = a; best = h; }
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }
}
"@
[LAY]::Aware()

function Show-Rect([string]$tag, [IntPtr]$h) {
    if ($h -eq [IntPtr]::Zero) { Write-Host "$tag 未找到窗口" -ForegroundColor Red; return }
    $r = New-Object 'LAY+RECT'; [void][LAY]::GetWindowRect($h, [ref]$r)
    $a = 0; [void][LAY]::GetWindowDisplayAffinity($h, [ref]$a)
    Write-Host ("{0}  x={1} y={2} w={3} h={4}  affinity=0x{5:X}" -f $tag, $r.L, $r.T, ($r.R-$r.L), ($r.B-$r.T), $a)
}

$sm = [LAY]::Main()
if ($Check) {
    Show-Rect 'StudyMate 主窗' $sm
    Show-Rect '浏览器'        ([LAY]::Browser())
    exit 0
}
if ($sm -eq [IntPtr]::Zero) { throw '没找到 StudyMate 主窗。先跑 .\录制模式-StudyMate.ps1（或手动打开应用）' }

switch ($Frame) {
    'app' {
        [LAY]::ShowWindow($sm, 9) | Out-Null                 # SW_RESTORE
        Start-Sleep -Milliseconds 400
        [LAY]::SetWindowPos($sm, [IntPtr]::Zero, 880, 64, 1680, 1440, 0x14) | Out-Null   # NOZORDER|NOACTIVATE
        Start-Sleep -Milliseconds 500
        [LAY]::SetForegroundWindow($sm) | Out-Null
        Show-Rect 'StudyMate 主窗（应为 880/64/1680/1440）' $sm
    }
    'media' {
        $br = [LAY]::Browser()
        if ($br -eq [IntPtr]::Zero) { throw '没找到浏览器窗口（标题带 哔哩哔哩/bilibili）' }
        [LAY]::ShowWindow($br, 3) | Out-Null                 # SW_MAXIMIZE
        Start-Sleep -Milliseconds 600
        [LAY]::SetForegroundWindow($br) | Out-Null
        Show-Rect '浏览器（应为 0/0/2560/1600，最大化）' $br
        Write-Host '接着在播放器右下角点「网页全屏」，画面应变成 2560x1440，上下各 80px 黑边。' -ForegroundColor Cyan
    }
    'desk' {
        [LAY]::ShowWindow($sm, 6) | Out-Null                 # SW_MINIMIZE：只留桌面 + 桌宠
        Start-Sleep -Milliseconds 600
        Write-Host '主窗已最小化，桌面与桌宠可用' -ForegroundColor Cyan
    }
}

if ($Record -gt 0) {
    $obs = Get-Process obs64 -ErrorAction SilentlyContinue
    if (-not $obs) { Write-Host 'OBS 没在跑，跳过自动录制；手动开录后按同样秒数停。' -ForegroundColor Yellow }
    else {
        & 'D:\伴学\release\video\obs-remote.ps1' start | Out-Null
        Write-Host "录制中… ${Record}s" -ForegroundColor Yellow
        Start-Sleep -Seconds $Record
        & 'D:\伴学\release\video\obs-remote.ps1' stop | Out-Null
        $f = Get-ChildItem 'D:\伴学\release\video\raw' -Filter *.mkv | Sort-Object LastWriteTime | Select-Object -Last 1
        Write-Host ("已停，最新文件：{0}  {1} MB" -f $f.Name, [math]::Round($f.Length/1MB,1)) -ForegroundColor Green
    }
}
