/**
 * 内存采样器（诊断用，默认关闭）。
 *
 * 开启：启动应用时带 CC_MEM_PROFILE=1 或 --mem-profile；
 * 可选 CC_MEM_INTERVAL_MS / --mem-interval=5000 调整间隔（默认 60000）。
 * 输出：userData/desktop-client/mem/mem-<启动时间>.jsonl，每行一次采样。
 *
 * 采样口径：
 * - 主进程：process.memoryUsage()（rss / heap / external / arrayBuffers）
 * - Electron 各进程：app.getAppMetrics()（含渲染进程、GPU、Utility）
 * - 各窗口渲染进程 JS 堆：webContents.executeJavaScript 读 performance.memory
 * - core node 子进程、sherpa 转写子进程、由主进程拉起的 PowerShell：
 *   PowerShell 查 WorkingSet/PrivateMemory
 * - 采集驱动 / ASR 的常驻持有者计数（待定帧、清单缓存、转写线索、分片队列）
 */
import { app, type BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';

export interface MemProfilerSource {
  windows: () => Array<{ role: string; win: BrowserWindow | null }>;
  driver: () => Record<string, unknown>;
  asr: () => Record<string, unknown>;
  corePid: () => number | null;
  counters: () => Record<string, unknown>;
}

let timer: NodeJS.Timeout | null = null;
let outFile: string | null = null;
let startedAt = 0;
let sampling = false;
let samples = 0;

function stamp(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
}

export function startMemoryProfiler(source: MemProfilerSource) {
  const args = process.argv;
  const enabled = process.env.CC_MEM_PROFILE === '1' || args.includes('--mem-profile');
  if (!enabled || timer) return;
  const intervalArg = args.find((arg) => arg.startsWith('--mem-interval='));
  const interval = Math.max(
    5000,
    Number(intervalArg?.slice('--mem-interval='.length) || process.env.CC_MEM_INTERVAL_MS) || 60000
  );
  const dir = path.join(app.getPath('userData'), 'desktop-client', 'mem');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    log('mem', '创建采样目录失败', { dir, error: String(err) });
    return;
  }
  startedAt = Date.now();
  outFile = path.join(dir, `mem-${stamp(startedAt)}.jsonl`);
  log('mem', '内存采样已启动', { file: outFile, intervalMs: interval, pid: process.pid });
  void sample(source);
  timer = setInterval(() => void sample(source), interval);
}

export function stopMemoryProfiler() {
  if (timer) clearInterval(timer);
  timer = null;
  if (outFile) log('mem', '内存采样已停止', { file: outFile, samples });
  outFile = null;
}

async function sample(source: MemProfilerSource) {
  if (sampling || !outFile) return;
  sampling = true;
  const t = Date.now();
  try {
    const windows: Array<Record<string, unknown>> = [];
    const pids = new Set<number>();
    for (const item of source.windows()) {
      const win = item.win;
      if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
        windows.push({ role: item.role, alive: false });
        continue;
      }
      let pid: number | null = null;
      let heap: Record<string, number> | null = null;
      try {
        pid = win.webContents.getOSProcessId() || null;
        if (pid) pids.add(pid);
      } catch {
        pid = null;
      }
      try {
        heap = await win.webContents.executeJavaScript(
          '(performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit } : null)',
          true
        );
      } catch {
        heap = null;
      }
      windows.push({ role: item.role, alive: true, pid, visible: win.isVisible(), heap });
    }

    const corePid = source.corePid();
    if (corePid) pids.add(corePid);

    const metrics = app.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      name: m.name,
      cpu: m.cpu ? Math.round(m.cpu.percentCPUUsage * 10) / 10 : null,
      wsKb: m.memory?.workingSetSize ?? null,
      peakKb: m.memory?.peakWorkingSetSize ?? null,
      privKb: m.memory?.privateBytes ?? null,
      sharedKb:
        (m.memory as unknown as { sharedBytes?: number } | undefined)?.sharedBytes ?? null
    }));

    const procRows = await readProcessRows([...pids], process.pid);

    const row = {
      t,
      iso: new Date(t).toISOString(),
      elapsedMs: t - startedAt,
      appVersion: app.getVersion(),
      main: process.memoryUsage(),
      windows,
      metrics,
      procs: procRows,
      core: corePid ? procRows.find((p) => p.pid === corePid) || null : null,
      asr: source.asr(),
      driver: source.driver(),
      counters: source.counters()
    };
    fs.appendFileSync(outFile, `${JSON.stringify(row)}\n`, 'utf8');
    samples += 1;
  } catch (err) {
    log('mem', '内存采样失败', { error: String((err as Error)?.message || err) });
  } finally {
    sampling = false;
  }
}

interface ProcRow {
  pid: number;
  name: string;
  wsKb: number | null;
  privKb: number | null;
  parent: number | null;
}

/**
 * 一次性查出：指定 pid、主进程拉起的子进程（PowerShell）、sherpa 转写进程。
 * 这些进程不在 app.getAppMetrics() 里，但内存峰值恰恰可能出现在它们身上。
 */
function readProcessRows(pids: number[], mainPid: number): Promise<ProcRow[]> {
  const list = pids.filter((n) => Number.isFinite(n) && n > 0).join(',');
  const script = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$rows = @()
$ids = @(${list || '0'})
foreach ($id in $ids) {
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($p) { $rows += [pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; wsKb = [int64]($p.WorkingSet64 / 1KB); privKb = [int64]($p.PrivateMemorySize64 / 1KB); parent = $null } }
}
$children = Get-CimInstance Win32_Process -Filter "ParentProcessId = ${mainPid}" -ErrorAction SilentlyContinue
foreach ($c in $children) {
  # $PID 是采样器自己拉起的 PowerShell，不能算进 OCR/探测的内存
  if ([int]$c.ProcessId -eq $PID) { continue }
  if ($ids -contains [int]$c.ProcessId) { continue }
  $p = Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue
  if ($p) { $rows += [pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; wsKb = [int64]($p.WorkingSet64 / 1KB); privKb = [int64]($p.PrivateMemorySize64 / 1KB); parent = ${mainPid} } }
}
$sherpa = Get-Process -Name 'sherpa-onnx-offline' -ErrorAction SilentlyContinue
foreach ($p in $sherpa) { $rows += [pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; wsKb = [int64]($p.WorkingSet64 / 1KB); privKb = [int64]($p.PrivateMemorySize64 / 1KB); parent = $null } }
ConvertTo-Json -InputObject @($rows) -Depth 3 -Compress
`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) {
          resolve([]);
          return;
        }
        try {
          const raw = JSON.parse(String(stdout || '[]'));
          const list = Array.isArray(raw) ? raw : [raw];
          resolve(
            list
              .filter((r) => r && Number(r.pid) > 0)
              .map((r) => ({
                pid: Number(r.pid),
                name: String(r.name || ''),
                wsKb: Number(r.wsKb) || null,
                privKb: Number(r.privKb) || null,
                parent: r.parent == null ? null : Number(r.parent)
              }))
          );
        } catch {
          resolve([]);
        }
      }
    );
  });
}
