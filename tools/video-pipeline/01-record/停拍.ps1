# 停拍：结束当前采集并回读规格（mkv 断尾也可读）
param([string]$OutDir = 'D:\伴学\release\video\raw\takes')
$pidFile = Join-Path $OutDir '_current.pid'
if (-not (Test-Path $pidFile)) { throw '没有正在进行的录制' }
$id = [int](Get-Content $pidFile | Select-Object -First 1)
$p = Get-Process -Id $id -ErrorAction SilentlyContinue
if ($p) { Stop-Process -Id $id -Force; Start-Sleep -Milliseconds 1200 }
Remove-Item $pidFile -Force
$f = Get-ChildItem $OutDir -Filter '*.mkv' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $f) { throw '没有找到 mkv 产物' }
$dur = ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $f.FullName
$fr = ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of default=nw=1:nk=1 $f.FullName
"{0}  {1:0.0}MB  {2:N1}s  {3} 帧  ({4:N1}fps)" -f $f.Name, ($f.Length/1MB), [double]$dur, $fr, ([double]$fr / [Math]::Max([double]$dur, 0.1))
$f.FullName
