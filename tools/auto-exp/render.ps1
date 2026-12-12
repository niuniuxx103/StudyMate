param(
  [Parameter(Mandatory=$true)][string]$SpecPath,
  [Parameter(Mandatory=$true)][string]$OutDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8

$spec = Get-Content -Raw -Encoding UTF8 $SpecPath | ConvertFrom-Json
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

function New-Font([string]$family, [float]$size) {
  return New-Object System.Drawing.Font($family, $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
}

function Draw-TextOutlined($g, [string]$text, [System.Drawing.Font]$font, [float]$x, [float]$y, $align, [int]$outline, [System.Drawing.Color]$color) {
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = $align
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
  $fmt.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  $shadow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(235, 0, 0, 0))
  if ($outline -gt 0) {
    for ($dx = -$outline; $dx -le $outline; $dx += $outline) {
      for ($dy = -$outline; $dy -le $outline; $dy += $outline) {
        if ($dx -eq 0 -and $dy -eq 0) { continue }
        $g.DrawString($text, $font, $shadow, [float]($x + $dx), [float]($y + $dy), $fmt)
      }
    }
  }
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.DrawString($text, $font, $brush, [float]$x, [float]$y, $fmt)
  $brush.Dispose(); $shadow.Dispose(); $fmt.Dispose()
}

function Draw-TextBand($g, [string]$text, [System.Drawing.Font]$font, [float]$w, [float]$cy, [int]$outline, [System.Drawing.Color]$color) {
  $rect = New-Object System.Drawing.RectangleF(0, [float]($cy - 60), [float]$w, 120)
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = [System.Drawing.StringAlignment]::Center
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
  $fmt.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  $shadow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(235, 0, 0, 0))
  if ($outline -gt 0) {
    for ($dx = -$outline; $dx -le $outline; $dx += $outline) {
      for ($dy = -$outline; $dy -le $outline; $dy += $outline) {
        if ($dx -eq 0 -and $dy -eq 0) { continue }
        $g.DrawString($text, $font, $shadow, $rect, $fmt)
      }
    }
  }
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.DrawString($text, $font, $brush, $rect, $fmt)
  $brush.Dispose(); $shadow.Dispose(); $fmt.Dispose()
}

$made = 0
foreach ($f in $spec.frames) {
  $w = [int]$f.width
  $h = [int]$f.height
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  $bgMode = [string]$f.bg
  if ($bgMode -eq 'slide') {
    $g.Clear([System.Drawing.Color]::FromArgb(246, 246, 242))
    $bar = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(43, 58, 85))
    $g.FillRectangle($bar, 0, 0, $w, [int]($h * 0.09))
    $bar.Dispose()
    $titleFont = New-Font 'Microsoft YaHei' 28
    Draw-TextOutlined $g ([string]$f.slideTitle) $titleFont ([float]($w * 0.06)) ([float]($h * 0.045)) ([System.Drawing.StringAlignment]::Near) 0 ([System.Drawing.Color]::White)
    $titleFont.Dispose()
    $bodyFont = New-Font 'Microsoft YaHei' 26
    $y = [float]($h * 0.20)
    foreach ($line in @($f.slideLines)) {
      if ($null -eq $line) { continue }
      Draw-TextOutlined $g ([string]$line) $bodyFont ([float]($w * 0.08)) $y ([System.Drawing.StringAlignment]::Near) 0 ([System.Drawing.Color]::FromArgb(35, 35, 40))
      $y += [float]($h * 0.075)
    }
    $bodyFont.Dispose()
  } elseif ($bgMode -eq 'video') {
    $c1 = [int]$f.bgR; $c2 = [int]$f.bgG; $c3 = [int]$f.bgB
    $g.Clear([System.Drawing.Color]::FromArgb($c1, $c2, $c3))
    $person = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(90, 70, 60))
    $g.FillEllipse($person, [int]($w * 0.12), [int]($h * 0.28), [int]($w * 0.16), [int]($h * 0.38))
    $g.FillRectangle($person, [int]($w * 0.10), [int]($h * 0.62), [int]($w * 0.20), [int]($h * 0.30))
    $person.Dispose()
  } else {
    $g.Clear([System.Drawing.Color]::FromArgb(18, 18, 22))
  }

  # 弹幕：坐标按像素给，模拟飘过画面（E2 用）
  foreach ($d in @($f.danmaku)) {
    if ($null -eq $d) { continue }
    $df = New-Font 'Microsoft YaHei' ([float]$d.size)
    Draw-TextOutlined $g ([string]$d.text) $df ([float]$d.x) ([float]$d.y) ([System.Drawing.StringAlignment]::Near) 2 ([System.Drawing.Color]::FromArgb(255, 255, 255))
    $df.Dispose()
  }

  # 字幕：居中绘制在字幕带（用与弹幕相同的点绘制路径，避免 GDI+ 矩形对齐差异）
  if ($null -ne $f.subtitleLines) {
    $size = [float]$f.subtitleSize
    if ($size -le 0) { $size = 30 }
    $sf = New-Font 'Microsoft YaHei' $size
    $lineH = $size * 1.32
    $cy = [float]$h * [float]$f.subtitleY
    $n = @($f.subtitleLines).Count
    $idx = 0
    foreach ($sline in $f.subtitleLines) {
      $yy = $cy + ($idx - ($n - 1) / 2) * $lineH
      $wText = $g.MeasureString([string]$sline, $sf).Width
      Draw-TextOutlined $g ([string]$sline) $sf ([float](($w - $wText) / 2)) ([float]$yy) ([System.Drawing.StringAlignment]::Near) 2 ([System.Drawing.Color]::FromArgb(255, 255, 255))
      $idx += 1
    }
    $sf.Dispose()
  }

  # 控制栏：B 站风格，底部渐变深色 + 右侧时间读数
  if ($null -ne $f.controls) {
    $top = [int]($h * 0.94)
    $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.Point(0, $top)),
      (New-Object System.Drawing.Point(0, $h)),
      [System.Drawing.Color]::FromArgb(0, 0, 0),
      [System.Drawing.Color]::FromArgb(200, 0, 0, 0)
    )
    $g.FillRectangle($grad, 0, $top, $w, $h - $top)
    $grad.Dispose()
    if ($f.controls.visible) {
      $track = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 120, 160, 210))
      $g.FillRectangle($track, [int]($w * 0.05), [int]($h * 0.955), [int]($w * 0.72), 3)
      $track.Dispose()
      if ($null -ne $f.controls.placeholder) {
        $pf = New-Font 'Microsoft YaHei' 16
        Draw-TextOutlined $g ([string]$f.controls.placeholder) $pf ([float]($w * 0.05)) ([float]($h * 0.958)) ([System.Drawing.StringAlignment]::Near) 0 ([System.Drawing.Color]::FromArgb(170, 170, 175))
        $pf.Dispose()
      }
      foreach ($tok in @($f.controls.uiTokens)) {
        if ($null -eq $tok) { continue }
        $kf = New-Font 'Microsoft YaHei' 16
        Draw-TextOutlined $g ([string]$tok.text) $kf ([float]($w * [float]$tok.x)) ([float]($h * 0.958)) ([System.Drawing.StringAlignment]::Near) 0 ([System.Drawing.Color]::FromArgb(225, 225, 228))
        $kf.Dispose()
      }
      $tf = New-Font 'Microsoft YaHei' 18
      Draw-TextOutlined $g ([string]$f.controls.time) $tf ([float]($w * 0.965)) ([float]($h * 0.958)) ([System.Drawing.StringAlignment]::Far) 0 ([System.Drawing.Color]::White)
      $tf.Dispose()
    }
  }

  $file = Join-Path $OutDir ([string]$f.id + '.png')
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  $made += 1
}
@{ ok = $true; made = $made } | ConvertTo-Json -Compress
