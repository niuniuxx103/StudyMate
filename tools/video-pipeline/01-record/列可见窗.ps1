$cs = @'
using System;using System.Text;using System.Runtime.InteropServices;using System.Collections.Generic;
public class EW2{
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] public struct RECT{ public int L,T,R,B; }
 public static List<string> Visible(){
   List<string> o = new List<string>();
   EnumWindows((h,l)=>{
     if (!IsWindowVisible(h)) return true;
     RECT r; GetWindowRect(h, out r);
     if (r.R - r.L < 60) return true;
     StringBuilder t = new StringBuilder(256); GetWindowText(h,t,256);
     StringBuilder c = new StringBuilder(256); GetClassName(h,c,256);
     uint p; GetWindowThreadProcessId(h, out p);
     o.Add(string.Format("hwnd={0} pid={1} rect={2},{3} {4}x{5} title=[{6}] class={7}", h, p, r.L, r.T, r.R-r.L, r.B-r.T, t.ToString(), c.ToString()));
     return true;
   }, IntPtr.Zero);
   return o;
 }
}
'@
Add-Type -TypeDefinition $cs
[EW2]::Visible()