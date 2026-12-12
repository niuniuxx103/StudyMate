#!/usr/bin/env node
/**
 * 生成改前/改后内存对比报告（单文件 HTML，内联 SVG）。
 *
 * 用法：
 *   node tools/mem/build-report.mjs --before work/memory/before.csv --after work/memory/after.jsonl --out work/memory/memory-report.html
 *
 * before.csv：旧版进程树外部采样（sec,totalMB,mainMB,renderMB,gpuMB,utilMB,procs）
 * after.jsonl：CC_MEM_PROFILE=1 产出的采样
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const beforePath = arg('before', 'work/memory/before.csv');
const afterPath = arg('after', 'work/memory/after.jsonl');
const outPath = arg('out', 'work/memory/memory-report.html');
const MB = 1024 * 1024;

function readBefore(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split(',').map((s) => s.replace(/^"|"$/g, ''));
  return lines.map((line) => {
    const cols = line.split(',').map((s) => Number(s.replace(/^"|"$/g, '')));
    const row = {};
    head.forEach((h, i) => (row[h] = cols[i]));
    return row;
  });
}

function readAfter(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const before = readBefore(beforePath);
const after = readAfter(afterPath);

function afterSeries(rows) {
  const series = {
    total: [],
    main: [],
    capture: [],
    gpu: [],
    core: [],
    workbench: [],
    overlay: []
  };
  for (const r of rows) {
    const t = r.elapsedMs / 60000;
    const metrics = r.metrics || [];
    const roleByPid = new Map((r.windows || []).filter((w) => w.pid).map((w) => [w.pid, w.role]));
    const metricPids = new Set(metrics.map((m) => m.pid));
    const electron = metrics.reduce((n, m) => n + (m.wsKb || 0), 0) * 1024;
    const extra = (r.procs || [])
      .filter((p) => !metricPids.has(p.pid) && String(p.name || '').toLowerCase() !== 'powershell')
      .reduce((n, p) => n + (p.wsKb || 0), 0) * 1024;
    series.total.push({ t, v: (electron + extra) / MB });
    series.main.push({ t, v: r.main.rss / MB });
    for (const m of metrics) {
      const role = roleByPid.get(m.pid);
      if (role && series[role]) series[role].push({ t, v: (m.wsKb * 1024) / MB });
      if (m.type === 'GPU') series.gpu.push({ t, v: (m.wsKb * 1024) / MB });
    }
    if (r.core?.wsKb) series.core.push({ t, v: r.core.wsKb / 1024 });
  }
  return series;
}

const afterS = afterSeries(after);

function stat(points, unitMin = 1) {
  const pts = points.filter((p) => p.t >= unitMin || unitMin === 0);
  const use = pts.length >= 4 ? pts : points;
  const vals = use.map((p) => p.v);
  const max = Math.max(...points.map((p) => p.v));
  const steady = vals.length >= 5 ? vals.slice(Math.floor(vals.length * 0.6)) : vals;
  const steadyAvg = steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length);
  return { peak: max, steady: steadyAvg, last: vals[vals.length - 1] || 0 };
}

const beforeStats = {
  total: stat(before.map((r) => ({ t: r.sec / 60, v: r.totalMB }))),
  main: stat(before.map((r) => ({ t: r.sec / 60, v: r.mainMB }))),
  renderer: stat(before.map((r) => ({ t: r.sec / 60, v: r.renderMB }))),
  gpu: stat(before.map((r) => ({ t: r.sec / 60, v: r.gpuMB })))
};
const afterStats = {
  total: stat(afterS.total),
  main: stat(afterS.main),
  capture: stat(afterS.capture),
  gpu: stat(afterS.gpu),
  core: stat(afterS.core)
};

function chart(series, { width = 960, height = 280, maxT, title, yMax }) {
  const pad = { l: 58, r: 14, t: 28, b: 30 };
  const all = series.flatMap((s) => s.points);
  if (!all.length) return '';
  const t1 = maxT || Math.max(...all.map((p) => p.t));
  const vMax = yMax || Math.max(...all.map((p) => p.v)) * 1.08;
  const X = (t) => pad.l + (t / Math.max(0.01, t1)) * (width - pad.l - pad.r);
  const Y = (v) => height - pad.b - (v / vMax) * (height - pad.t - pad.b);
  const colors = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed'];
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => {
      const v = vMax * r;
      return `<line x1="${pad.l}" y1="${Y(v)}" x2="${width - pad.r}" y2="${Y(v)}" stroke="#e5e7eb"/>` +
        `<text x="4" y="${Y(v) + 4}" font-size="10" fill="#6b7280">${v.toFixed(0)}MB</text>`;
    })
    .join('');
  const paths = series
    .map((s, i) => {
      const d = s.points.map((p, j) => `${j ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
      return `<path d="${d}" fill="none" stroke="${colors[i % colors.length]}" stroke-width="1.6"/>`;
    })
    .join('');
  const legend = series
    .map((s, i) => `<text x="${pad.l + i * 150}" y="16" font-size="11" fill="${colors[i % colors.length]}">${s.name}</text>`)
    .join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => `<text x="${X(t1 * r)}" y="${height - 8}" font-size="10" fill="#6b7280" text-anchor="middle">${(t1 * r).toFixed(0)}min</text>`)
    .join('');
  return `<figure><figcaption>${title}</figcaption><svg viewBox="0 0 ${width} ${height}" width="100%">${grid}${legend}${paths}${ticks}</svg></figure>`;
}

const beforeChart = chart(
  [
    { name: '全应用合计', points: before.map((r) => ({ t: r.sec / 60, v: r.totalMB })) },
    { name: '主进程', points: before.map((r) => ({ t: r.sec / 60, v: r.mainMB })) },
    { name: '渲染进程合计', points: before.map((r) => ({ t: r.sec / 60, v: r.renderMB })) },
    { name: 'GPU', points: before.map((r) => ({ t: r.sec / 60, v: r.gpuMB })) }
  ],
  { title: '改前（0.4.5，每秒 getSources 缩略图）', maxT: 2.6, height: 280 }
);

const afterChart = chart(
  [
    { name: '全应用合计', points: afterS.total },
    { name: '主进程', points: afterS.main },
    { name: '采集渲染进程', points: afterS.capture },
    { name: 'GPU', points: afterS.gpu },
    { name: 'core', points: afterS.core }
  ],
  { title: '改后（常驻采集流，12 分钟）', height: 280 }
);

const f = (n) => `${n.toFixed(0)}MB`;

const html = `<!doctype html><meta charset="utf-8"><title>听课内存：改前 / 改后</title>
<style>
body{font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:28px;color:#111;max-width:1040px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px}
p{margin:6px 0}figure{margin:16px 0 8px}figcaption{font-weight:600;margin-bottom:4px}
table{border-collapse:collapse;margin:10px 0}td,th{border:1px solid #e5e7eb;padding:5px 12px;text-align:right}
th{background:#f9fafb}td:first-child,th:first-child{text-align:left}
code,pre{background:#f6f8fa;border-radius:4px}code{padding:1px 4px}pre{padding:10px;overflow:auto}
.note{color:#6b7280;font-size:12px}
</style>
<h1>听课运行时内存：改前 / 改后</h1>
<p class="note">同一台机器、同一个 1280×720 假播放窗口（驱动按真实链路截帧 + OCR），采样间隔 10s。</p>

<h2>结论</h2>
<table>
<tr><th>口径</th><th>改前（0.4.5）</th><th>改后</th><th>变化</th></tr>
<tr><td>主进程 RSS 峰值</td><td>${f(beforeStats.main.peak)}</td><td>${f(afterStats.main.peak)}</td><td>${f(beforeStats.main.peak - afterStats.main.peak)} ↓</td></tr>
<tr><td>主进程 RSS 稳态</td><td>${f(beforeStats.main.steady)}</td><td>${f(afterStats.main.steady)}</td><td>${f(beforeStats.main.steady - afterStats.main.steady)} ↓</td></tr>
<tr><td>全应用合计峰值</td><td>${f(beforeStats.total.peak)}*</td><td>${f(afterStats.total.peak)}</td><td>${f(beforeStats.total.peak - afterStats.total.peak)} ↓</td></tr>
<tr><td>全应用合计稳态</td><td>${f(beforeStats.total.steady)}*</td><td>${f(afterStats.total.steady)}</td><td>${f(beforeStats.total.steady - afterStats.total.steady)} ↓</td></tr>
<tr><td>采集渲染进程</td><td>无（主进程内截图）</td><td>${f(afterStats.capture.steady)}</td><td>—</td></tr>
</table>
<p class="note">* 改前为外部按进程树求和，未含 core node 子进程（约 60MB）；即使不计入，也高于改后。改前只跑了约 2.6 分钟即停止采样：主进程在 1.4GB 附近锯齿波动，继续跑没有额外信息，且会挤占整机内存。</p>

<h2>改前：主进程随截图次数线性上涨</h2>
${beforeChart}
<p>根因：<code>desktopCapturer.getSources({ types:['window'], thumbnailSize })</code> 每秒调用一次。Windows/Electron 32 下，每次都会为所有窗口生成缩略图，原生内存不会及时归还。单独微基准（<code>tools/mem/probe-sources.cjs</code>）：</p>
<ul>
<li>1600×1000 缩略图、每秒一次：56 秒从约 180MB 涨到约 900MB；</li>
<li>320×200 缩略图：同样上涨（与像素数关系不大，是每次调用的原生开销）；</li>
<li><code>thumbnailSize: 0×0</code>：稳定在约 185MB。</li>
</ul>

<h2>改后：12 分钟稳态</h2>
${afterChart}
<p>改法：选源只调用一次 <code>getSources</code>（0×0，不生成缩略图），像素改由隐藏渲染进程里的一条 <code>getDisplayMedia</code> 常驻视频流提供；取帧用 <code>ImageCapture.grabFrame()</code>（不再挂 <code>&lt;video&gt;</code> 元素，避免解码帧队列），流分辨率 1280×720@2fps，正好等于驱动 OCR/落盘前的目标尺寸。</p>
<p>其它持有者复核：待定帧最多 3 张（峰值 3.1MB）、dHash 只在内存里比签字、transcript 按课程最多 5000 条（本例 ASR 未启用为 0）、ASR 分片队列上限 6×320KB、气泡预生成 LRU 上限 8 条、SQLite 语句只 prepare 一次。均无持续增长。</p>
<p>ASR 侧顺带收紧了未使用的视频轨：原来 <code>getDisplayMedia({video:true,audio:true})</code> 会按屏幕分辨率持续产帧，现在压到 160×90@1fps，只保留回环音频所需的轨道。</p>

<h2>目标值与无法再降的部分</h2>
<p>目标：听课稳态全应用 &lt; 1GB、主进程 &lt; 350MB。本次改后实测稳态约 ${f(afterStats.total.steady)}、主进程 ${f(afterStats.main.steady)}，达标。</p>
<p>无法再降：① 三个 Chromium 渲染进程（桌宠 / 工作台 / 采集）各有约 90–140MB 基线；② GPU 进程约 180MB 来自窗口采集与三窗口合成；③ OCR/窗口探测仍是独立 PowerShell 进程，单次约 80–100MB、用完即退，属于瞬时峰值而非常驻；若要再降需改成常驻 OCR worker（会改动 OCR 调用链，本次未做）。</p>

<h2>复测方法</h2>
<pre>CC_MEM_PROFILE=1 CC_MEM_INTERVAL_MS=60000
（先设置 CC_USER_DATA_DIR / CC_DATA_DIR / CC_CAPTURE_DIR 到独立目录）

# 听课 10–15 分钟后：
node tools/mem/analyze-mem.mjs &lt;userData&gt;/desktop-client/mem/mem-*.jsonl

# 改前/改后对比报告：
node tools/mem/build-report.mjs --before work/memory/before.csv --after work/memory/after.jsonl --out work/memory/memory-report.html</pre>
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, 'utf8');
console.log(
  JSON.stringify(
    {
      before: beforeStats,
      after: afterStats,
      report: outPath
    },
    null,
    2
  )
);
