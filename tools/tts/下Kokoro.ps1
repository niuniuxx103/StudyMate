$ErrorActionPreference = 'Continue'
$repoBase = 'https://hf-mirror.com/hexgrad/Kokoro-82M-v1.1-zh/resolve/main'
$dst = 'D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh'
New-Item -ItemType Directory -Force $dst, "$dst\voices" | Out-Null

$api = Invoke-RestMethod 'https://hf-mirror.com/api/models/hexgrad/Kokoro-82M-v1.1-zh' -TimeoutSec 60
$want = $api.siblings.rfilename | Where-Object { $_ -eq 'config.json' -or $_ -like '*.pth' -or $_ -like 'voices/*.pt' }
Write-Output ("files to fetch: " + $want.Count)

foreach ($f in $want) {
    $out = Join-Path $dst ($f -replace '/', '\')
    if ((Test-Path $out) -and ((Get-Item $out).Length -gt 1000)) { continue }
    $url = "$repoBase/$f"
    $ok = $false
    for ($i = 0; $i -lt 3 -and -not $ok; $i++) {
        try {
            Invoke-WebRequest $url -OutFile $out -TimeoutSec 600 -UseBasicParsing
            $ok = $true
        } catch {
            Start-Sleep -Seconds 2
        }
    }
    if ($ok) { Write-Output ("OK  {0}  {1:N0} KB" -f $f, ((Get-Item $out).Length / 1KB)) }
    else     { Write-Output ("FAIL {0}" -f $f) }
}
Write-Output '=== done ==='
Get-ChildItem $dst -Recurse -File | Measure-Object Length -Sum | ForEach-Object { "{0} files, {1:N0} MB" -f $_.Count, ($_.Sum / 1MB) }