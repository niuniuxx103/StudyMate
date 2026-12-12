import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { log } from './logger';

const run = promisify(execFile);

/**
 * 离线 OCR：调用 Windows.Media.Ocr（WinRT）。
 * 不依赖网络与额外运行时；中文/英文识别语言包由系统提供。
 * 说明：DeepSeek 对话接口是纯文本，图片不会直接传给模型，只把 OCR 文本作为上下文。
 */
const PS_SCRIPT = String.raw`param([Parameter(Mandatory=$true)][string]$Path)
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
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1'
})[0]
function Await($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = $null
try { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language 'zh-Hans-CN')) } catch {}
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) { Write-Output '{"ok":false,"reason":"no_engine"}'; exit 0 }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$boxes = @()
foreach ($line in $result.Lines) {
  $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = -1.0; $y2 = -1.0
  foreach ($w in $line.Words) {
    $r = $w.BoundingRect
    if ($r.X -lt $x1) { $x1 = $r.X }
    if ($r.Y -lt $y1) { $y1 = $r.Y }
    $rx = $r.X + $r.Width; $ry = $r.Y + $r.Height
    if ($rx -gt $x2) { $x2 = $rx }
    if ($ry -gt $y2) { $y2 = $ry }
  }
  if ($x1 -eq [double]::MaxValue) { continue }
  $boxes += [pscustomobject]@{ text = $line.Text; x = [int][math]::Round($x1); y = [int][math]::Round($y1); width = [int][math]::Round($x2 - $x1); height = [int][math]::Round($y2 - $y1) }
}
$lines = @($result.Lines | ForEach-Object { $_.Text })
$text = ($lines -join "` + '`' + String.raw`n")
@{ ok = $true; chars = $text.Length; lines = $lines.Count; text = $text; boxes = $boxes; width = $bitmap.PixelWidth; height = $bitmap.PixelHeight } | ConvertTo-Json -Compress -Depth 5
`;

export interface OcrBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrResult {
  ok: boolean;
  text: string;
  chars: number;
  /** 行级包围盒（原图像素）；Windows.Media.Ocr 的 Words.BoundingRect 并集 */
  boxes?: OcrBox[];
  width?: number;
  height?: number;
  reason?: string;
  error?: string;
}

let scriptPath: string | null = null;

/** 诊断：OCR 每次都要起一个 PowerShell，统计并发峰值，便于内存归因 */
const stats = { calls: 0, active: 0, maxActive: 0 };

export function ocrStats() {
  return { ...stats };
}

function ensureScript() {
  if (scriptPath && fs.existsSync(scriptPath)) return scriptPath;
  const dir = path.join(app.getPath('userData'), 'ocr');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'windows-ocr-v2.ps1');
  fs.writeFileSync(file, PS_SCRIPT, 'utf8');
  scriptPath = file;
  return file;
}

function parseOutput(stdout: string): OcrResult | null {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const data = JSON.parse(lines[i]);
      const boxes: OcrBox[] | undefined = Array.isArray(data.boxes)
        ? data.boxes
            .map((b: Record<string, unknown>) => ({
              text: String(b?.text || ''),
              x: Number(b?.x) || 0,
              y: Number(b?.y) || 0,
              width: Number(b?.width) || 0,
              height: Number(b?.height) || 0
            }))
            .filter((b: OcrBox) => b.text)
        : undefined;
      return {
        ok: Boolean(data.ok),
        text: String(data.text || ''),
        chars: Number(data.chars || 0),
        boxes,
        width: Number(data.width) || undefined,
        height: Number(data.height) || undefined,
        reason: data.reason ? String(data.reason) : undefined
      };
    } catch {
      /* 继续找下一行 */
    }
  }
  return null;
}

export async function recognizeImage(imagePath: string): Promise<OcrResult> {
  if (!fs.existsSync(imagePath)) return { ok: false, text: '', chars: 0, reason: 'missing_file' };
  stats.calls += 1;
  stats.active += 1;
  if (stats.active > stats.maxActive) stats.maxActive = stats.active;
  try {
    const script = ensureScript();
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await run(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', imagePath],
      { timeout: 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }
    );
    const parsed = parseOutput(stdout);
    if (!parsed) return { ok: false, text: '', chars: 0, reason: 'bad_output' };
    if (!parsed.ok) {
      log('ocr', 'OCR 引擎不可用', { reason: parsed.reason });
      return { ok: false, text: '', chars: 0, reason: parsed.reason || 'unavailable' };
    }
    return parsed;
  } catch (err) {
    log('ocr', 'OCR 失败', { imagePath, error: String(err).slice(0, 200) });
    return { ok: false, text: '', chars: 0, reason: 'exec_failed', error: String(err).slice(0, 200) };
  } finally {
    stats.active -= 1;
  }
}
