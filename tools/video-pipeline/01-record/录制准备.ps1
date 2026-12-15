# 同砚 · 录制前准备（一次运行，全部就位）
# 用法：右键「使用 PowerShell 运行」，或在终端执行 powershell -File 本文件

$ErrorActionPreference = 'Continue'
$root   = 'D:\伴学\release\video'
$open   = "$env:LOCALAPPDATA\Programs\Openscreen\Openscreen.exe"
$obs    = 'D:\Tools\OBS\bin\64bit\obs64.exe'
$data   = "$env:LOCALAPPDATA\CourseCompanion"

Write-Host "`n=== 1. 环境自检 ===" -ForegroundColor Cyan
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
    Write-Host ("  显示器 {0}  {1}x{2}  主屏={3}" -f $_.DeviceName, $_.Bounds.Width, $_.Bounds.Height, $_.Primary)
}
Write-Host "  提示：上面若小于 2560x1600，说明系统缩放大于 100%；录制仍按物理像素 2560x1600 采集，文字最清晰，不用改缩放。" -ForegroundColor DarkGray
$gpu = (& nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader) 2>$null
if (-not $gpu) { $gpu = '未检测到 NVIDIA GPU —— NVENC 不可用' }
Write-Host "  GPU: $gpu"
$ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
Write-Host "  内存: $ram GB"

Write-Host "`n=== 2. 目录 ===" -ForegroundColor Cyan
foreach ($d in @("$root\raw\flow", "$root\raw\promo", "$root\audio\narration", "$root\out", "$root\ref")) {
    if (-not (Test-Path $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
    Write-Host "  $d"
}

Write-Host "`n=== 3. 演示数据目录 ===" -ForegroundColor Cyan
if (Test-Path $data) {
    $size = [math]::Round(((Get-ChildItem $data -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1)
    Write-Host "  找到 $data（$size MB）—— 确认里面有课件库与 sqlite 文件"
} else {
    Write-Host "  未找到 $data，请先启动一次桌面端" -ForegroundColor Yellow
}

Write-Host "`n=== 4. 清理上次残留 ===" -ForegroundColor Cyan
Get-ChildItem "$root\raw" -Recurse -File -Filter '*.mp4' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*temp*' -or $_.Name -like '*test*' } |
    ForEach-Object { Write-Host "  跳过 $($_.Name)（不自动删除，请自行确认）" }

Write-Host "`n=== 5. 启动 ===" -ForegroundColor Cyan
if (Test-Path $open) {
    if (-not (Get-Process -Name 'Openscreen' -ErrorAction SilentlyContinue)) {
        Start-Process $open
        Write-Host "  OpenScreen 已启动" -ForegroundColor Green
    } else {
        Write-Host "  OpenScreen 已在运行" -ForegroundColor Green
    }
} else {
    Write-Host "  OpenScreen 未安装" -ForegroundColor Red
}

if (Test-Path $obs) {
    Write-Host "  OBS 便携版就绪：$obs（如需兜底录制，手动启动并选 NVENC）" -ForegroundColor Green
} else {
    Write-Host "  OBS 未找到" -ForegroundColor Yellow
}

Write-Host "`n=== 6. 录制前手工确认（默念一遍再按录） ===" -ForegroundColor Cyan
@(
    '通知已静音（Win+N → 专注助手）',
    '浏览器只剩一个标签页',
    'StudyMate 里不出现 API Key 明文',
    '演示课程为：算法讲解 069 / 063 / springboot2026',
    '屏幕上没有真实姓名、学号、手机号',
    '麦克风离嘴 15cm，空调和风扇已关'
) | ForEach-Object { Write-Host "  [ ] $_" }

Write-Host "`n准备完毕。打开 $root\01-流程片-分镜与口播稿.md 开始按段录。`n" -ForegroundColor Green
