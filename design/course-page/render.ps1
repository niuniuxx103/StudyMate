# 用本机 Edge 无头模式重出设计稿截图（2 倍图）
$ErrorActionPreference = 'Stop'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path -LiteralPath $edge)) { throw "找不到 Edge：$edge" }

$dir = $PSScriptRoot
$shots = Join-Path $dir 'shots'
New-Item -ItemType Directory -Force -Path $shots | Out-Null

$baseUrl = ([System.Uri]$dir).AbsoluteUri.TrimEnd('/') + '/'
$jobs = @(
  @('01-cockpit.html', '01-cockpit.png'),
  @('01-cockpit.html#dark', '01-cockpit-dark.png'),
  @('02-guided.html', '02-guided.png'),
  @('03-console.html', '03-console.png')
)

foreach ($job in $jobs) {
  $out = Join-Path $shots $job[1]
  $profile = Join-Path $env:TEMP ('cc-shot-' + [guid]::NewGuid().ToString('N'))
  & $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run `
    --no-default-browser-check --force-device-scale-factor=2 `
    --window-size=1100,720 --user-data-dir=$profile `
    --screenshot=$out ($baseUrl + $job[0]) | Out-Null
  Start-Sleep -Seconds 2
  Remove-Item -Recurse -Force $profile -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $out) {
    Write-Output ("{0}  ->  {1}" -f $job[1], $out)
  } else {
    Write-Output ("{0}  未生成" -f $job[1])
  }
}
