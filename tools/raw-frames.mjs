/**
 * 原始帧采集自检：读 work/raw-frames 下的 manifest.jsonl 与 run.json，
 * 判断这一节是否"采成功"（帧数、间隔、断点、体积、起止锚点）。
 *
 * 用法：
 *   node tools/raw-frames.mjs                # 所有课程的最新一次
 *   node tools/raw-frames.mjs 19 31 38 42    # 只看这几门
 *   node tools/raw-frames.mjs 19 --expect 4339   # 额外核对播放时长（秒）
 *   node tools/raw-frames.mjs --all          # 每门课的全部 run 都列出
 *   node tools/raw-frames.mjs --dir D:\somewhere\raw-frames
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const argv = process.argv.slice(2);
const takeValue = (flag) => {
  const i = argv.indexOf(flag);
  if (i < 0) return null;
  const v = argv[i + 1];
  argv.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : null;
};

const dirArg = takeValue('--dir');
const expectArg = takeValue('--expect');
const allRuns = argv.includes('--all');
const expectSec = expectArg ? Number(expectArg) : null;
const ids = argv.filter((a) => /^\d+$/.test(a)).map(Number);

const BASE = dirArg ? path.resolve(dirArg) : process.env.CC_RAW_FRAMES_DIR || path.join(ROOT, 'work', 'raw-frames');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function readManifest(file) {
  const rows = [];
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return rows;
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* 崩溃时最后一行可能写坏，跳过 */
    }
  }
  return rows;
}

const fmtMs = (ms) => {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

const fmtBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
};

function median(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function findRuns(courseDir) {
  let names = [];
  try {
    names = fs.readdirSync(courseDir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('run-')).map((d) => d.name);
  } catch {
    return [];
  }
  const runs = names.map((name) => {
    const dir = path.join(courseDir, name);
    const run = readJson(path.join(dir, 'run.json'));
    let mtime = 0;
    try {
      mtime = fs.statSync(dir).mtimeMs;
    } catch {
      /* 忽略 */
    }
    return { name, dir, run, startedAt: run?.startedAt || mtime, mtime };
  });
  runs.sort((a, b) => a.startedAt - b.startedAt);
  return runs;
}

function evaluate({ name, dir, run, mtime }) {
  const manifest = readManifest(path.join(dir, 'manifest.jsonl'));
  const framesDir = path.join(dir, 'frames');
  let files = [];
  try {
    files = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png'));
  } catch {
    /* 空目录 */
  }
  const wall = manifest.map((r) => Number(r.wallMs)).filter((n) => Number.isFinite(n));
  const anchors = manifest.map((r) => Number(r.anchorMs)).filter((n) => Number.isFinite(n));
  const bytes = manifest.map((r) => Number(r.bytes)).filter((n) => Number.isFinite(n));
  const sizeSet = new Set(
    manifest.filter((r) => r.width && r.height).map((r) => `${r.width}x${r.height}`)
  );
  const gaps = [];
  for (let i = 1; i < wall.length; i += 1) gaps.push(wall[i] - wall[i - 1]);
  const steps = gaps.filter((g) => g > 0);
  const maxGap = steps.length ? Math.max(...steps) : 0;
  const over4s = gaps.filter((g) => g > 4000).length;
  const over6s = gaps.filter((g) => g > 6000).length;
  // 进度跳变：相邻帧的视频时间增量远大于墙钟增量（前跳），或视频时间倒退（后跳）
  let jumps = 0;
  let maxJumpMs = 0;
  for (let i = 1; i < manifest.length; i += 1) {
    const a0 = Number(manifest[i - 1].anchorMs);
    const a1 = Number(manifest[i].anchorMs);
    const w0 = Number(manifest[i - 1].wallMs);
    const w1 = Number(manifest[i].wallMs);
    if (![a0, a1, w0, w1].every(Number.isFinite)) continue;
    const da = a1 - a0;
    const dw = w1 - w0;
    const forward = da - dw > 8000;
    const backward = da < -5000;
    if (forward || backward) {
      jumps += 1;
      maxJumpMs = Math.max(maxJumpMs, Math.abs(da));
    }
  }
  const totalBytes = bytes.reduce((a, b) => a + b, 0) || run?.totalBytes || 0;
  const avg = manifest.length ? totalBytes / manifest.length : run?.avgBytes || 0;
  const firstWall = wall.length ? wall[0] : null;
  const lastWall = wall.length ? wall[wall.length - 1] : null;
  const firstAnchor = anchors.length ? anchors[0] : run?.firstAnchorMs ?? null;
  const lastAnchor = anchors.length ? anchors[anchors.length - 1] : run?.lastAnchorMs ?? null;
  const coverageFromAnchor = firstAnchor != null && lastAnchor != null && lastAnchor > firstAnchor
    ? manifest.length / (Math.round((lastAnchor - firstAnchor) / (run?.intervalMs || 2000)) + 1)
    : null;
  const wallSpan = firstWall != null && lastWall != null ? lastWall - firstWall : 0;

  const now = Date.now();
  const updatedAt = run?.updatedAt || mtime;
  const status = run?.status || 'unknown';
  const stale = status === 'running' && now - updatedAt > 3 * 60_000;

  const problems = [];
  if (!manifest.length) problems.push('没有 manifest 记录');
  if (manifest.length && files.length < manifest.length) {
    problems.push(`图片缺 ${manifest.length - files.length} 张（manifest ${manifest.length} / 文件 ${files.length}）`);
  }
  if (framesDir && !files.length) problems.push('frames 目录为空');
  if (over6s > 0) problems.push(`存在 ${over6s} 处 >6s 断点`);
  if (jumps > 0) problems.push(`检测到 ${jumps} 次进度跳变（疑似拖动进度条），最大 ${fmtMs(maxJumpMs)}`);
  if (coverageFromAnchor != null && coverageFromAnchor < 0.85) problems.push(`帧覆盖率 ${(coverageFromAnchor * 100).toFixed(0)}% < 85%`);
  if (sizeSet.size > 1) problems.push(`采集过程中分辨率变化 ${sizeSet.size} 种（窗口被缩放/移动或 DPI 变化）`);
  if (expectSec && lastAnchor != null && lastAnchor < expectSec * 1000 - 20_000) problems.push(`末帧只到 ${fmtMs(lastAnchor)}，未覆盖 ${fmtMs(expectSec * 1000)}`);
  if (expectSec && firstAnchor != null && firstAnchor > 20_000) problems.push(`首帧从 ${fmtMs(firstAnchor)} 才开始`);

  let verdict;
  if (status === 'running' && !stale) verdict = '采集中';
  else if (status === 'running' && stale) verdict = 'FAIL（未正常结束，run.json 超过 3 分钟未更新）';
  else if (problems.length) verdict = `FAIL（${problems.join('；')}）`;
  else verdict = 'PASS';

  return {
    name,
    dir,
    title: run?.title || '(run.json 缺失)',
    courseId: run?.courseId ?? null,
    status,
    stopReason: run?.stopReason || null,
    updatedAt,
    frames: manifest.length,
    files: files.length,
    firstWall,
    lastWall,
    wallSpan,
    firstAnchor,
    lastAnchor,
    medianStep: median(steps),
    maxGap,
    over4s,
    over6s,
    jumps,
    maxJumpMs,
    totalBytes,
    avg,
    resolution: run?.resolution || null,
    coverageFromAnchor,
    verdict,
    problems
  };
}

function main() {
  if (!fs.existsSync(BASE)) {
    console.log(`目录不存在：${BASE}`);
    console.log('先运行 npm run dev:raw 开始采集。');
    return;
  }
  const courseDirs = fs
    .readdirSync(BASE, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^course-\d+$/.test(d.name))
    .map((d) => ({ id: Number(d.name.slice('course-'.length)), dir: path.join(BASE, d.name) }))
    .filter((c) => !ids.length || ids.includes(c.id))
    .sort((a, b) => a.id - b.id);

  if (!courseDirs.length) {
    console.log(`没有匹配的课程目录（${BASE}）。`);
    return;
  }

  console.log(`原始帧目录：${BASE}`);
  let failed = 0;
  for (const course of courseDirs) {
    const runs = findRuns(course.dir);
    if (!runs.length) {
      console.log(`\n[${course.id}] 空目录（没有 run-*）`);
      failed += 1;
      continue;
    }
    const picks = allRuns ? runs : [runs[runs.length - 1]];
    for (const pick of picks) {
      const r = evaluate(pick);
      console.log(`\n[${r.courseId ?? course.id}] ${r.title}`);
      console.log(`  目录：${r.dir}`);
      if (allRuns && runs.length > 1) console.log(`  历史：共 ${runs.length} 次，本次 ${r.name}`);
      console.log(`  状态：${r.status}${r.stopReason ? ` / ${r.stopReason}` : ''}`);
      console.log(`  帧数：${r.frames}（文件 ${r.files}）  采集跨度：${fmtMs(r.wallSpan)}`);
      console.log(`  锚点：${fmtMs(r.firstAnchor)} → ${fmtMs(r.lastAnchor)}${r.coverageFromAnchor != null ? `  覆盖率 ${(r.coverageFromAnchor * 100).toFixed(0)}%` : ''}`);
      console.log(`  间隔：中位 ${r.medianStep == null ? '—' : (r.medianStep / 1000).toFixed(2) + 's'}  最大 ${(r.maxGap / 1000).toFixed(1)}s  >4s ${r.over4s} 处  >6s ${r.over6s} 处`);
      console.log(`  进度跳变：${r.jumps} 次${r.jumps ? `（最大 ${fmtMs(r.maxJumpMs)}）` : ''}`);
      console.log(`  体积：平均 ${fmtBytes(r.avg)}  合计 ${fmtBytes(r.totalBytes)}`);
      console.log(`  分辨率：${r.resolution ? `${r.resolution.width}×${r.resolution.height}` : '—'}`);
      console.log(`  结论：${r.verdict}`);
      if (r.verdict.startsWith('FAIL')) failed += 1;
    }
  }
  if (failed) {
    console.log(`\n有 ${failed} 个 run 未通过，按清单排查后重采这一节。`);
    process.exitCode = 1;
  }
}

main();
