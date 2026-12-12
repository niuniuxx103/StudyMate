param(
  [Parameter(Mandatory=$true)][string]$Dir,
  [Parameter(Mandatory=$true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}
$engine = $null
try { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'zh-Hans-CN')) } catch {}
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) {
  Set-Content -Path $OutFile -Value '[{"ok":false,"reason":"no_engine"}]' -Encoding UTF8
  exit 0
}

$rows = @()
$files = Get-ChildItem -Path $Dir -Filter '*.png' | Sort-Object Name
foreach ($f in $files) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
    $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lineRows = @()
    foreach ($ln in $result.Lines) {
      $x0 = [double]::MaxValue; $x1 = 0.0; $y0 = [double]::MaxValue; $y1 = 0.0
      foreach ($wd in $ln.Words) {
        $r = $wd.BoundingRect
        if ($r.X -lt $x0) { $x0 = $r.X }
        if (($r.X + $r.Width) -gt $x1) { $x1 = $r.X + $r.Width }
        if ($r.Y -lt $y0) { $y0 = $r.Y }
        if (($r.Y + $r.Height) -gt $y1) { $y1 = $r.Y + $r.Height }
      }
      $lineRows += [pscustomobject]@{
        text = [string]$ln.Text
        x0 = [math]::Round($x0, 1)
        x1 = [math]::Round($x1, 1)
        y0 = [math]::Round($y0, 1)
        y1 = [math]::Round($y1, 1)
      }
    }
    $lines = @($result.Lines | ForEach-Object { $_.Text })
    $rows += [pscustomobject]@{
      file = $f.Name
      ok = $true
      text = ($lines -join "`n")
      lineRows = $lineRows
      lines = $lines.Count
      ms = $sw.ElapsedMilliseconds
    }
    $stream.Dispose()
  } catch {
    $rows += [pscustomobject]@{
      file = $f.Name
      ok = $false
      text = ''
      lines = 0
      ms = $sw.ElapsedMilliseconds
      error = $_.Exception.Message
    }
  }
}
$json = ConvertTo-Json -InputObject @($rows) -Depth 4 -Compress
Set-Content -Path $OutFile -Value $json -Encoding UTF8
Write-Output ('{"ok":true,"count":' + $rows.Count + '}')
