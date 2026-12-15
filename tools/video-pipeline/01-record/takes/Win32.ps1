# Win32 注入工具集（被各 take 脚本 dot-source 引用）
# 用法: . "$PSScriptRoot\Win32.ps1"; [W32]::Setup()
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
// 注意：x64 下 INPUT 的 union 从偏移 8 开始（type 4 字节 + 4 字节对齐填充）。
// 写成 FieldOffset(4) 会让 SendInput 静默失败（返回 0，什么都不发生）。
[StructLayout(LayoutKind.Explicit, Size=40)]
public struct INPUT {
  [FieldOffset(0)] public uint type;
  [FieldOffset(8)] public KEYBDINPUT ki;
}
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }

public class W32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,int dx,int dy,int d,IntPtr e);
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] p, int cb);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);

  public static void Setup(){ SetProcessDpiAwarenessContext(new IntPtr(-4)); }

  public static IntPtr Find(string procLike, string titleLike, int minW){
    IntPtr found=IntPtr.Zero;
    EnumWindows((h,l)=>{
      if(!IsWindowVisible(h)) return true;
      var c=new StringBuilder(200); GetClassNameW(h,c,200);
      if(c.ToString()!="Chrome_WidgetWin_1") return true;
      uint pid; GetWindowThreadProcessId(h,out pid);
      string pn=""; try{ pn=System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; }catch{}
      if(pn.ToLower().IndexOf(procLike.ToLower())<0) return true;
      var t=new StringBuilder(300); GetWindowTextW(h,t,300);
      if(titleLike.Length>0 && t.ToString().ToLower().IndexOf(titleLike.ToLower())<0) return true;
      RECT r; GetWindowRect(h,out r);
      if((r.R-r.L)<minW) return true;
      found=h; return false;
    }, IntPtr.Zero);
    return found;
  }

  public static IntPtr FindClass(string procLike, string titleLike, string classLike, int minW){
    IntPtr found=IntPtr.Zero;
    EnumWindows((h,l)=>{
      if(!IsWindowVisible(h)) return true;
      var c=new StringBuilder(200); GetClassNameW(h,c,200);
      if(classLike.Length>0 && c.ToString().IndexOf(classLike)<0) return true;
      uint pid; GetWindowThreadProcessId(h,out pid);
      string pn=""; try{ pn=System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; }catch{}
      if(pn.ToLower().IndexOf(procLike.ToLower())<0) return true;
      var t=new StringBuilder(300); GetWindowTextW(h,t,300);
      if(titleLike.Length>0 && t.ToString().ToLower().IndexOf(titleLike.ToLower())<0) return true;
      RECT r; GetWindowRect(h,out r);
      if((r.R-r.L)<minW) return true;
      found=h; return false;
    }, IntPtr.Zero);
    return found;
  }

  public static string RectOf(IntPtr h){
    RECT r; GetWindowRect(h,out r); return r.L+","+r.T+" "+r.R+","+r.B;
  }

  public static void Place(IntPtr h,int x,int y,int cx,int cy){
    ShowWindow(h,9); Thread.Sleep(250);
    SetWindowPos(h, IntPtr.Zero, x,y,cx,cy, 0x0040); Thread.Sleep(400);
    SetWindowPos(h, new IntPtr(-1), x,y,cx,cy, 0x0040); Thread.Sleep(200);
    SetWindowPos(h, new IntPtr(-2), 0,0,0,0, 0x0003);
  }

  public static void Move(int x,int y,int ms){
    POINT p; GetCursorPos(out p); int x0=p.X,y0=p.Y,n=Math.Max(8,ms/16);
    for(int i=1;i<=n;i++){ SetCursorPos(x0+(x-x0)*i/n, y0+(y-y0)*i/n); Thread.Sleep(Math.Max(1,ms/n)); }
  }
  public static void Click(){ mouse_event(0x0002,0,0,0,IntPtr.Zero); Thread.Sleep(60); mouse_event(0x0004,0,0,0,IntPtr.Zero); }
  public static void RightClick(){ mouse_event(0x0008,0,0,0,IntPtr.Zero); Thread.Sleep(40); mouse_event(0x0010,0,0,0,IntPtr.Zero); }
  public static void Wheel(int delta){ mouse_event(0x0800,0,0,delta,IntPtr.Zero); }

  // 逐字打中文（走 SendInput 的 UNICODE 扫描码，绕过输入法，也不用剪贴板）
  public static void TypeText(string s, int gapMs){
    foreach(char ch in s){
      var down=new INPUT{ type=1 }; down.ki.wScan=ch; down.ki.wVk=0; down.ki.dwFlags=0x0004; down.ki.dwExtraInfo=IntPtr.Zero;
      var up  =new INPUT{ type=1 }; up.ki.wScan=ch;   up.ki.wVk=0; up.ki.dwFlags=0x0004|0x0002; up.ki.dwExtraInfo=IntPtr.Zero;
      SendInput(1,new INPUT[]{down},Marshal.SizeOf(typeof(INPUT)));
      Thread.Sleep(8);
      SendInput(1,new INPUT[]{up},Marshal.SizeOf(typeof(INPUT)));
      Thread.Sleep(gapMs);
    }
  }
  public static void Vk(ushort vk, int gapMs){
    var down=new INPUT{ type=1 }; down.ki.wVk=vk; down.ki.wScan=0; down.ki.dwFlags=0; down.ki.dwExtraInfo=IntPtr.Zero;
    var up  =new INPUT{ type=1 }; up.ki.wVk=vk;   up.ki.wScan=0; up.ki.dwFlags=0x0002; up.ki.dwExtraInfo=IntPtr.Zero;
    SendInput(1,new INPUT[]{down},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(40);
    SendInput(1,new INPUT[]{up},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(gapMs);
  }
  public static void Combo(ushort mod, ushort vk){
    var m=new INPUT{ type=1 }; m.ki.wVk=mod; m.ki.dwFlags=0; m.ki.dwExtraInfo=IntPtr.Zero;
    var k=new INPUT{ type=1 }; k.ki.wVk=vk; k.ki.dwFlags=0; k.ki.dwExtraInfo=IntPtr.Zero;
    var ku=new INPUT{ type=1 }; ku.ki.wVk=vk; ku.ki.dwFlags=0x0002; ku.ki.dwExtraInfo=IntPtr.Zero;
    var mu=new INPUT{ type=1 }; mu.ki.wVk=mod; mu.ki.dwFlags=0x0002; mu.ki.dwExtraInfo=IntPtr.Zero;
    SendInput(1,new INPUT[]{m},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(30);
    SendInput(1,new INPUT[]{k},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(30);
    SendInput(1,new INPUT[]{ku},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(30);
    SendInput(1,new INPUT[]{mu},Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(60);
  }

  public static string PixelAt(int x,int y){
    IntPtr dc=GetDC(IntPtr.Zero); uint v=GetPixel(dc,x,y); ReleaseDC(IntPtr.Zero,dc);
    return string.Format("#{0:x2}{1:x2}{2:x2}", v & 0xFF, (v>>8)&0xFF, (v>>16)&0xFF);
  }
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] public static extern uint GetPixel(IntPtr dc,int x,int y);
}
"@
