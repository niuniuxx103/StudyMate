$cs = @'
using System;
using System.Runtime.InteropServices;

public class KI2 {
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public uint pad; public KEYBDINPUT ki; public uint pad2; public uint pad3; }

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint n, INPUT[] p, int size);

  public static int Size() { return Marshal.SizeOf(typeof(INPUT)); }

  public static uint Down(ushort vk) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1; a[0].ki.wVk = vk; a[0].ki.dwFlags = 0;
    return SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint Up(ushort vk) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1; a[0].ki.wVk = vk; a[0].ki.dwFlags = 0x0002;
    return SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint Uni(string s) {
    uint last = 0;
    foreach (char c in s) {
      INPUT[] a = new INPUT[2];
      a[0].type = 1; a[0].ki.wVk = 0; a[0].ki.wScan = (ushort)c; a[0].ki.dwFlags = 0x0004;
      a[1].type = 1; a[1].ki.wVk = 0; a[1].ki.wScan = (ushort)c; a[1].ki.dwFlags = 0x0004 | 0x0002;
      last = SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Tasks.Task.Delay(18).Wait();
    }
    return last;
  }
}
'@
Add-Type -TypeDefinition $cs
. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

"size=$([KI2]::Size())"

Focus-App | Out-Null
[void][CX]::SetCursorPos((SX 900), (SY 900)); Start-Sleep -Milliseconds 400
[CX]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [CX]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 900

[void][KI2]::Down(0xA2)
Start-Sleep -Milliseconds 120
[void][KI2]::Down(0x41); Start-Sleep -Milliseconds 80; [void][KI2]::Up(0x41)
Start-Sleep -Milliseconds 120
[void][KI2]::Up(0xA2)
Start-Sleep -Milliseconds 300
[void][KI2]::Down(0x2E); [void][KI2]::Up(0x2E)
Start-Sleep -Milliseconds 500

$r = [KI2]::Uni('这个我真不会，跳过吧')
"sendinput=$r"
Start-Sleep -Milliseconds 900
Shot 'v23'