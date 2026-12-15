. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

# 1) 把 NVIDIA 覆盖层两个窗口推到屏幕外
foreach ($h in @(66570, 66566)) {
    [void][CX]::SetWindowPos([IntPtr]$h, (New-Object IntPtr(0)), -32000, -32000, 20, 20, 0x40)
    [void][CX]::ShowWindow([IntPtr]$h, 0)
}

# 2) Edge 摆到与取景框一致的位置
$edge = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*bilibili*' } | Select-Object -First 1
if ($edge) {
    $eh = $edge.MainWindowHandle
    [void][CX]::ShowWindow($eh, 9)
    Start-Sleep -Milliseconds 300
    [void][CX]::SetWindowPos($eh, (New-Object IntPtr(0)), 20, 91, 2520, 1425, 0x40)
    Start-Sleep -Milliseconds 300
    [void][CX]::SetWindowPos($eh, (New-Object IntPtr(0)), 20, 91, 2520, 1425, 0x40)
    "edge -> $($edge.MainWindowTitle)"
}

# 3) 回到应用并截图
Init-App | Out-Null
Start-Sleep -Milliseconds 800
Shot 'clean'