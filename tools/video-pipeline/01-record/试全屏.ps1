. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

# 新开一个独立窗口，避免标签栏里堆一堆 063
Start-Process msedge -ArgumentList '--new-window', 'https://www.bilibili.com/video/BV11w411y79P?t=3228s'
Start-Sleep -Seconds 9

$w = Get-Process msedge -ErrorAction SilentlyContinue |
     Where-Object { $_.MainWindowTitle -like '*bilibili*' } |
     Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $w) { throw '没找到浏览器窗口' }
$h = $w.MainWindowHandle
"win: $($w.MainWindowTitle)"

[CX]::ForceFore($h) | Out-Null
Start-Sleep -Milliseconds 600
[void][CX]::SetWindowPos($h, (New-Object IntPtr(0)), 20, 91, 2520, 1425, 0x40)
Start-Sleep -Milliseconds 700

# 点一下视频区拿焦点
[void][CX]::SetCursorPos(1200, 700)
Start-Sleep -Milliseconds 300
[CX]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
[CX]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 700

# F 进入播放器全屏
[CX]::keybd_event(0x46, 0, 0, [UIntPtr]::Zero)
[CX]::keybd_event(0x46, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 1500

Shot 'fs1'