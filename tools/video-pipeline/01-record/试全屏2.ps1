. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

function Key([int]$vk) {
    [CX]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [CX]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 500
}

$w = Get-Process msedge -ErrorAction SilentlyContinue |
     Where-Object { $_.MainWindowTitle -like '*bilibili*' } |
     Sort-Object StartTime -Descending | Select-Object -First 1
$h = $w.MainWindowHandle
[CX]::ForceFore($h) | Out-Null
Start-Sleep -Milliseconds 500

# 退出当前 video 全屏
Key 0x1B
Start-Sleep -Milliseconds 800

# 浏览器全屏（隐藏标签栏/地址栏/标题栏）
Key 0x7A   # F11
Start-Sleep -Milliseconds 1500

# 点视频区拿焦点，再进播放器全屏
[void][CX]::SetCursorPos(1280, 700)
Start-Sleep -Milliseconds 300
[CX]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
[CX]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 900
Key 0x46   # F
Start-Sleep -Milliseconds 1600

Shot 'fs2'