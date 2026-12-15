# S2 便携版镜头准备：让"双击启动"也能被录到
# 原理：录制模式靠环境变量 CC_DISABLE_CONTENT_PROTECTION=1 关掉内容保护，
#      但 S2 要拍"资源管理器里双击 StudyMate.exe"，那条路径拿不到临时环境变量。
#      所以把变量写到「用户级」，之后任何方式启动（资源管理器双击也算）都继承它。
# 用法：
#   .\S2-便携版准备.ps1 -Enable    拍摄前：写入用户级变量 + 清空解压目录
#   .\S2-便携版准备.ps1 -Disable   拍完：删掉变量，恢复正常保护
#   .\S2-便携版准备.ps1 -Status    看当前状态
param(
    [switch]$Enable,
    [switch]$Disable,
    [switch]$Status
)
$ErrorActionPreference = 'Stop'
$name = 'CC_DISABLE_CONTENT_PROTECTION'
$zip  = 'D:\伴学\release\out\StudyMate-0.6.42-portable-win-x64.zip'
$dir  = 'D:\伴学\release\video\raw\s2'

if ($Status -or (-not $Enable -and -not $Disable)) {
    $u = [Environment]::GetEnvironmentVariable($name, 'User')
    $m = [Environment]::GetEnvironmentVariable($name, 'Machine')
    Write-Host "用户级 $name = '$u'" -ForegroundColor Cyan
    Write-Host "机器级 $name = '$m'" -ForegroundColor Cyan
    Write-Host ("解压目录存在: " + (Test-Path $dir))
    return
}

if ($Enable) {
    [Environment]::SetEnvironmentVariable($name, '1', 'User')
    $env:CC_DISABLE_CONTENT_PROTECTION = '1'
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Copy-Item $zip -Destination (Join-Path $dir 'StudyMate-0.6.42-portable-win-x64.zip') -Force
    Write-Host "已开启：用户级变量写入 1；zip 已拷到 $dir" -ForegroundColor Green
    Write-Host "拍摄顺序：双击 zip → 全部解压 → 打开文件夹 → 双击 StudyMate.exe" -ForegroundColor Gray
    Write-Host "注意：拍之前先关掉已安装的那个 StudyMate，否则单实例会转到老进程。" -ForegroundColor Yellow
}

if ($Disable) {
    [Environment]::SetEnvironmentVariable($name, $null, 'User')
    Remove-Item Env:\CC_DISABLE_CONTENT_PROTECTION -ErrorAction SilentlyContinue
    Write-Host "已撤销：用户级变量已删除，之后启动恢复内容保护" -ForegroundColor Green
}