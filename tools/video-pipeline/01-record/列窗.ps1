$cs = @'
using System;using System.Text;using System.Runtime.InteropServices;using System.Collections.Generic;
public class EW{
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] public struct RECT{ public int L,T,R,B; }
 public static List<string> List(HashSet<uint> pids){
   List<string> o = new List<string>();
   EnumWindows((h,l)=>{
     uint p; GetWindowThreadProcessId(h, out p);
     if (!pids.Contains(p)) return true;
     RECT r; GetWindowRect(h, out r);
     StringBuilder t = new StringBuilder(256); GetWindowText(h,t,256);
     StringBuilder c = new StringBuilder(256); GetClassName(h,c,256);
     o.Add(string.Format("hwnd={0} pid={1} vis={2} min={3} rect={4},{5} {6}x{7} title=[{8}] class={9}",
       h, p, IsWindowVisible(h), IsIconic(h), r.L, r.T, r.R-r.L, r.B-r.T, t.ToString(), c.ToString()));
     return true;
   }, IntPtr.Zero);
   return o;
 }
}
'@
Add-Type -TypeDefinition $cs
$pids = New-Object 'System.Collections.Generic.HashSet[uint32]'
Get-Process StudyMate | ForEach-Object { [void]$pids.Add([uint32]$_.Id) }
[EW]::List($pids)