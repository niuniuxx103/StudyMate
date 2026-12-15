# 一键出片：宣传片（PIL 逐帧渲染 → 母版 crf16 → 交付版压缩）
#
# 用法：
#   .\promo.ps1                 # 默认根 D:\伴学\release\video
#   .\promo.ps1 -SkipRender     # 只重新压缩，拿已有母版出交付版
# 说明：全片约 4.8k 帧，渲染 12–18 分钟；母版留 out\p3\master-v4.mp4，交付版 ≤ 60MB。
param([string]$Root = 'D:\伴学\release\video', [switch]$SkipRender)
$ErrorActionPreference = 'Stop'
$master = Join-Path $Root 'out\p3\master-v4.mp4'
$deliver = Join-Path $Root '02-宣传片-成片-v4.mp4'

if (-not $SkipRender) {
    $log = Join-Path $Root 'out\p3\log-promo.txt'
    python (Join-Path $Root 'promo4\build_promo4.py') > $log 2>&1
    Get-Content $log -Tail 6
    if ($LASTEXITCODE -ne 0) { throw "渲染失败，看 $log" }
}

ffmpeg -y -hide_banner -loglevel error -i $master `
    -c:v libx264 -preset slow -crf 22 -maxrate 10M -bufsize 16M `
    -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart $deliver
$mb = [math]::Round((Get-Item $deliver).Length / 1MB, 1)
Write-Host "交付版 $deliver  $MB MB" -ForegroundColor Green
ffmpeg -hide_banner -i $deliver 2>&1 | Select-String -Pattern 'Duration|bitrate'
