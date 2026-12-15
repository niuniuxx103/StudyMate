# 开拍：摆好取景框 + 压下干扰窗口 + 启动 60fps 区域采集（gdigrab 后备链路）
# 用法：
#   .\开拍.ps1 -Name S3-02-take1               摆位后一直录，手动跑 停拍.ps1 收尾
#   .\开拍.ps1 -Name S3-02-take1 -Seconds 20   摆位后录 20 秒自动停
#   .\开拍.ps1 -Frame desk -Name S2-05-take1   主窗最小化，只留桌面与桌宠
# 说明：本机 OBS 显示器采集初始化失败（日志 display: 0x0），录制出全黑；
#       改用 ffmpeg gdigrab 直接按应用矩形采集 2440x1373 再缩到 1920x1080，
#       抓到的是像素原样、60fps、含鼠标，且天然不含标题栏/任务栏/FPS 条。
param(
  [ValidateSet('app','desk')][string]$Frame = 'app',
  [string]$Name = 'take',
  [int]$Seconds = 0,
  [string]$OutDir = 'D:\伴学\release\video\raw\takes'
)
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;
public class SHOT {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT ptMin; public POINT ptMax; public RECT normal; }
    public static IntPtr FindStudyMate() {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
            if (t.ToString().Contains("StudyMate")) {
                var wp = new WINDOWPLACEMENT(); wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
                if (GetWindowPlacement(h, ref wp)) {
                    long a = (long)(wp.normal.R - wp.normal.L) * (wp.normal.B - wp.normal.T);
                    if (a > 1000000) { found = h; return false; }
                }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
    public static string[] Titles(string pattern) {
        var res = new System.Collections.Generic.List<string>();
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
            if (t.ToString().Contains(pattern)) res.Add(t.ToString() + "|" + h.ToString());
            return true;
        }, IntPtr.Zero);
        return res.ToArray();
    }
    public static void Hide(string pattern) {
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            var t = new StringBuilder(200); GetWindowTextW(h, t, 200);
            if (t.ToString().Contains(pattern)) ShowWindow(h, 6);
            return true;
        }, IntPtr.Zero);
    }
}
"@

# 取景几何（本版本从最大化态还原后会带 52px 原生标题栏，已计入偏移）
$APP_X = 20; $APP_Y = 91; $APP_W = 2520; $APP_H = 1425
$CAP_X = 30; $CAP_Y = 143; $CAP_W = 2440; $CAP_H = 1373

$sm = [SHOT]::FindStudyMate()
if ($sm -eq [IntPtr]::Zero) { throw '没找到 StudyMate 主窗，先启动应用' }

if ($Frame -eq 'app') {
  [void][SHOT]::ShowWindow($sm, 9)
  Start-Sleep -Milliseconds 300
  [void][SHOT]::SetWindowPos($sm, (New-Object IntPtr(-1)), $APP_X, $APP_Y, $APP_W, $APP_H, 0x40)
  Start-Sleep -Milliseconds 300
  [void][SHOT]::SetForegroundWindow($sm)
  $r = New-Object 'SHOT+RECT'; [void][SHOT]::GetWindowRect($sm, [ref]$r)
  "取景：主窗 $($r.L),$($r.T) $($r.R-$r.L)x$($r.B-$r.T)（应 20,91 2520x1425）"
} else {
  [void][SHOT]::ShowWindow($sm, 6)
  '取景：主窗已最小化，只留桌面'
}

# 干扰窗口一律降下去：豆包客户端 / NVIDIA 覆盖层
[SHOT]::Hide('豆包')
[SHOT]::Hide('Doubao')
foreach ($w in [SHOT]::Titles('NVIDIA')) { $h = [IntPtr][long]($w.Split('|')[-1]); [void][SHOT]::ShowWindow($h, 0) }
Start-Sleep -Milliseconds 700

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$out = Join-Path $OutDir "$Name.mkv"
$ff = (Get-Command ffmpeg).Source
$a = @('-y','-loglevel','warning',
       '-f','gdigrab','-framerate','60','-draw_mouse','1',
       '-offset_x',$CAP_X,'-offset_y',$CAP_Y,'-video_size',"${CAP_W}x${CAP_H}",
       '-i','desktop',
       '-vf','scale=1920:1080:flags=lanczos',
       '-c:v','h264_nvenc','-preset','p4','-rc','constqp','-qp','20',
       '-pix_fmt','yuv420p','-g','120','-an')
if ($Seconds -gt 0) { $a += @('-t',$Seconds) }
$a += @('-f','matroska',$out)

$p = Start-Process -FilePath $ff -ArgumentList $a -PassThru -WindowStyle Hidden
$p.Id | Set-Content (Join-Path $OutDir '_current.pid')
"录制中 pid=$($p.Id) -> $out"
if ($Seconds -gt 0) {
  Start-Sleep -Seconds $Seconds
  & (Join-Path $PSScriptRoot '停拍.ps1')
}
