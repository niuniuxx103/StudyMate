# 一键出片：流程演示片（build 分段 → 拼装 → 叠音效 → 覆盖成片）
#
# 用法（在任意目录）：
#   .\film.ps1                 # 用默认工作根 D:\伴学\release\video
#   .\film.ps1 -Root 'E:\demo\video'
#
# 为什么不用管道：`python build_v7.py | Select-Object -First 20` 会提前关闭 stdout，
# python 被 SIGPIPE 打断，v7-all.mp4 停在旧版本，接着 mix 把旧视频封装进成片 ——
# 表现为「改了却看不到」。所以这里一律写日志文件再读。
param([string]$Root = 'D:\伴学\release\video')
$ErrorActionPreference = 'Stop'
$out = Join-Path $Root 'out'
Set-Location $out

$log = Join-Path $out 'log-build.txt'
python (Join-Path $out 'build_v7.py') > $log 2>&1
Get-Content $log | Select-String -Pattern '^\d|TOTAL'
if ($LASTEXITCODE -ne 0) { throw "build 失败，看 $log" }

$log2 = Join-Path $out 'log-mix.txt'
python (Join-Path $out 'mix_v7.py') > $log2 2>&1
Get-Content $log2 -Tail 3
if ($LASTEXITCODE -ne 0) { throw "mix 失败，看 $log2" }

$final = Join-Path $Root '01-流程片-成片-v7.mp4'
ffmpeg -hide_banner -i $final 2>&1 | Select-String -Pattern 'Duration|Stream #0:0|Stream #0:1'
