# G01 首启与设置：静止全景 → 点「设置」→ 滚过密钥配置 → 滚回顶部
# 依赖：StudyMate 以录制模式运行（affinity=0）
param([int]$HeadHold = 3000)
$ErrorActionPreference = 'Stop'
$obsRemote = 'D:\伴学\release\video\obs-remote.ps1'

Add-Type @"
using System;using System.Runtime.InteropServices;using System.Text;using System.Threading;
public class HAND {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WP p);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, IntPtr e);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] public struct WP { public int length, flags, showCmd; public POINT ptMin, ptMax; public RECT normal; }

    public static void Setup(){
        SetProcessDpiAwarenessContext((IntPtr)(-4));
    }
    public static IntPtr FindStudyMate(){
        IntPtr f=IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l){
            var t=new StringBuilder(160); GetWindowTextW(h,t,160);
            if(t.ToString()=="StudyMate"){
                var wp=new WP(); wp.length=Marshal.SizeOf(typeof(WP));
                if(GetWindowPlacement(h, ref wp)){
                    long a=(long)(wp.normal.R-wp.normal.L)*(wp.normal.B-wp.normal.T);
                    if(a>1000000){ f=h; return false; }
                }
            }
            return true; }, IntPtr.Zero);
        return f;
    }
    public static IntPtr FindByPrefix(string prefix){
        IntPtr f=IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l){
            var t=new StringBuilder(160); GetWindowTextW(h,t,160);
            if(t.ToString().StartsWith(prefix)){ f=h; return false; }
            return true; }, IntPtr.Zero);
        return f;
    }
    // 平滑移动，像手推过去而不是闪现
    public static void Move(int x, int y, int ms){
        POINT p; GetCursorPos(out p);
        int x0=p.X, y0=p.Y, steps=Math.Max(8, ms/16);
        for(int i=1;i<=steps;i++){
            int nx=x0+(x-x0)*i/steps, ny=y0+(y-y0)*i/steps;
            SetCursorPos(nx, ny);
            Thread.Sleep(Math.Max(1, ms/steps));
        }
    }
    // 会话列表展开时，(760,520) 一带是浅米色面板；收起后是同砚水面（偏青）
    public static bool ListOpen(){
        COLORREF c = GetPixelAt(760, 520);
        return (c.r > 226 && c.g > 226 && c.b > 210);
    }
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
    [DllImport("gdi32.dll")] public static extern uint GetPixel(IntPtr dc, int x, int y);
    [StructLayout(LayoutKind.Sequential)] public struct COLORREF { public byte r, g, b, a; }
    public static COLORREF GetPixelAt(int x, int y){ IntPtr dc = GetDC(IntPtr.Zero); uint v = GetPixel(dc, x, y); return new COLORREF{ r=(byte)(v & 0xFF), g=(byte)((v>>8)&0xFF), b=(byte)((v>>16)&0xFF), a=0 }; }
    public static void Click(){
        mouse_event(0x0002, 0, 0, 0, IntPtr.Zero); Thread.Sleep(60);
        mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
    }
    public static void Wheel(int notches){
        for(int i=0;i<Math.Abs(notches);i++){
            mouse_event(0x0800, 0, 0, notches>0 ? 120 : -120, IntPtr.Zero);
            Thread.Sleep(120);
        }
    }
}
"@
[HAND]::Setup()

$sm = [HAND]::FindStudyMate()
if ($sm -eq [IntPtr]::Zero) { throw '没找到 StudyMate 主窗' }
[HAND]::ShowWindow($sm, 9) | Out-Null
Start-Sleep -Milliseconds 250
[HAND]::SetWindowPos($sm, [IntPtr]::Zero, 20, 91, 2520, 1417, 0x14) | Out-Null
Start-Sleep -Milliseconds 500
[HAND]::SetForegroundWindow($sm) | Out-Null
Start-Sleep -Milliseconds 500

$obsWin = [HAND]::FindByPrefix('OBS ')
if ($obsWin -ne [IntPtr]::Zero) { [HAND]::ShowWindow($obsWin, 6) | Out-Null }

# ---- 录制前：确保「对话」页的会话列表是收起的（画面只要莲花首页）----
[HAND]::Move(150, 412, 250); [HAND]::Click(); Start-Sleep -Milliseconds 800   # 先去资料页
[HAND]::Move(150, 350, 250); [HAND]::Click(); Start-Sleep -Milliseconds 1200  # 回对话页
if ([HAND]::ListOpen()) {                                                     # 列表展开就再点一下收起
    [HAND]::Move(150, 350, 250); [HAND]::Click(); Start-Sleep -Milliseconds 1200
}

# 鼠标先停在对话区，避免开头就压在按钮上
[HAND]::Move(900, 700, 250)
Start-Sleep -Milliseconds 300

& $obsRemote start
Start-Sleep -Milliseconds $HeadHold          # ① 首页全景静止

[HAND]::Move(150, 665, 550)                  # ② 移到「设置」(像素实测 y=665)
Start-Sleep -Milliseconds 350
[HAND]::Click()
Start-Sleep -Milliseconds 1500

[HAND]::Move(722, 432, 500)                  # ③ 切到「服务」页（像素实测 center=722,y=432）
Start-Sleep -Milliseconds 300
[HAND]::Click()
Start-Sleep -Milliseconds 1600

[HAND]::Move(1300, 800, 350)
[HAND]::Wheel(-3)                            # ④ 缓慢滚过密钥配置项，不点开
Start-Sleep -Milliseconds 1600
[HAND]::Wheel(3)                             # ⑤ 滚回顶部
Start-Sleep -Milliseconds 1200
[HAND]::Move(1400, 760, 350)
Start-Sleep -Milliseconds 700

& $obsRemote stop