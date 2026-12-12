#!/usr/bin/env node
/**
 * 内存采样分析：读 CC_MEM_PROFILE=1 产出的 JSONL，按进程拆开算增长曲线。
 *
 * 用法：
 *   node tools/mem/analyze-mem.mjs <mem-xxx.jsonl> [mem-yyy.jsonl]
 * 输出：
 *   - 控制台：每个进程/口径的首值、末值、峰值、斜率（MB/min）、是否单调上涨
 *   - 同目录 report.html：SVG 曲线（可直接浏览器打开）
 * 第二个文件用于改前/改后对比（只打印对比表，不重复画图）。
 */
import fs from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2).filter((f) => f && fs.existsSync(f));
if (!files.length) {
  console.error('用法: node tools/mem/analyze-mem.mjs <mem.jsonl> [mem-after.jsonl]');
  process.exit(1);
}

const MB = 1024 * 1024;

function readRows(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function seriesOf(rows) {
  const series = new Map();
  const push = (key, t, value, meta = {}) => {
    if (value == null || !Number.isFinite(value)) return;
    if (!series.has(key)) series.set(key, { key, points: [], meta });
    series.get(key).points.push({ t, v: value / MB });
  };

  for (const row of rows) {
    const t = row.t;
    const m = row.main || {};
    push('主进程 RSS', t, m.rss);
    push('主进程 JS heap', t, m.heapUsed);
    push('主进程 external', t, m.external);
    push('主进程 arrayBuffers', t, m.arrayBuffers);

    const metrics = Array.isArray(row.metrics) ? row.metrics : [];
    const byPid = new Map(metrics.map((x) => [x.pid, x]));
    const roleByPid = new Map();
    for (const w of row.windows || []) {
      if (w.pid) roleByPid.set(w.pid, w.role);
      if (w.heap) push(`渲染·${w.role} JS heap`, t, w.heap.used);
    }

    // Electron 进程按“窗口角色 → 渲染进程”优先；其余按 type 归并
    const typeBuckets = new Map();
    for (const metric of metrics) {
      const role = roleByPid.get(metric.pid);
      if (role) {
        push(`渲染·${role} RSS`, t, metric.wsKb * 1024, { pid: metric.pid });
        continue;
      }
      // Browser 就是主进程，已单独统计，避免图表/合计重复
      if (metric.type === 'Browser') continue;
      const key = `Electron·${metric.type}${metric.name ? `(${metric.name})` : ''}`;
      if (!typeBuckets.has(key)) typeBuckets.set(key, []);
      typeBuckets.get(key).push(metric);
    }
    for (const [key, list] of typeBuckets) {
      const ws = list.reduce((n, x) => n + (x.wsKb || 0), 0) * 1024;
      if (ws > 0) push(key, t, ws, { processes: list.length });
    }

    // 非 Electron 子进程：core / PowerShell / sherpa
    const procs = Array.isArray(row.procs) ? row.procs : [];
    const sumByName = (name) =>
      procs.filter((p) => String(p.name || '').toLowerCase() === name).reduce((n, p) => n + (p.wsKb || 0), 0) * 1024;
    const core = row.core || procs.find((p) => p.pid === (row.corePid || -1));
    if (core?.wsKb) push('core node RSS', t, core.wsKb * 1024);
    const psSum = sumByName('powershell');
    push('PowerShell 子进程合计 RSS', t, psSum);
    push('PowerShell 子进程峰值 RSS', t, Math.max(0, ...procs.filter((p) => String(p.name).toLowerCase() === 'powershell').map((p) => p.wsKb || 0)) * 1024);
    push('sherpa 转写进程 RSS', t, sumByName('sherpa-onnx-offline'));

    // 全应用合计：Electron 全进程 + 非 Electron 的 core/子进程（窗口 pid 已在 metrics 里，避免重复）
    const metricPids = new Set(metrics.map((x) => x.pid));
    const electronWs = metrics.reduce((n, x) => n + (x.wsKb || 0), 0) * 1024;
    // PowerShell 是抽样/OCR 的瞬时子进程（且包含采样器自己），不计入常驻合计
    const childWs = procs
      .filter((p) => !metricPids.has(p.pid) && String(p.name || '').toLowerCase() !== 'powershell')
      .reduce((n, p) => n + (p.wsKb || 0), 0) * 1024;
    push('全应用合计 RSS', t, electronWs + childWs);

    // 常驻持有者
    const d = row.driver || {};
    push('driver·转写线索 cueChars', t, Number(d.cueChars) || 0, { unit: 'chars' });
    if (d.pipeline) push('driver·待定帧', t, Number(d.pipeline.bytes) || 0, { unit: 'bytes' });
    if (d.slides) push('driver·清单缓存页数', t, Number(d.slides.slides) || 0, { unit: 'slides' });
    if (row.asr) {
      push('ASR·分片队列', t, Number(row.asr.queue) || 0, { unit: 'chunks' });
      push('ASR·队列 PCM', t, Number(row.asr.queuedBytes) || 0, { unit: 'bytes' });
    }
  }
  return series;
}

function stats(points) {
  if (!points.length) return null;
  // 跳过前 60s 的启动/预热，避免把“从空闲进入采集”的台阶算成增长
  const warm = points.filter((p) => p.t - points[0].t >= 60000);
  const steady = warm.length >= 4 ? warm : points;
  const first = steady[0];
  const last = steady[steady.length - 1];
  const values = steady.map((p) => p.v);
  const max = Math.max(...points.map((p) => p.v));
  const min = Math.min(...values);
  // 最小二乘斜率（MB/min）
  const xs = steady.map((p) => (p.t - first.t) / 60000);
  const ys = values;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  const slope = den > 0 ? num / den : 0;
  let up = 0;
  for (let i = 1; i < values.length; i += 1) if (values[i] >= values[i - 1] - 0.5) up += 1;
  return {
    first: first.v,
    last: last.v,
    max,
    min,
    slope,
    monotonic: values.length > 2 ? up / (values.length - 1) : 0,
    delta: last.v - first.v,
    minutes: (last.t - first.t) / 60000
  };
}

function isBytesSeries(s) {
  const u = s.meta?.unit;
  return !u || u === 'bytes';
}

function fmt(n, bytes) {
  if (n == null) return '—';
  return bytes ? `${n.toFixed(1)}MB` : n.toFixed(1);
}

function summarize(file) {
  const rows = readRows(file);
  const series = seriesOf(rows);
  const started = rows[0]?.t;
  const ended = rows[rows.length - 1]?.t;
  const minutes = started && ended ? (ended - started) / 60000 : 0;
  console.log(`\n=== ${path.basename(file)} ===`);
  console.log(`采样 ${rows.length} 次，覆盖 ${minutes.toFixed(1)} 分钟，版本 ${rows[0]?.appVersion || '?'}`);
  const out = [];
  for (const s of series.values()) {
    const st = stats(s.points);
    if (!st) continue;
    const bytes = isBytesSeries(s);
    out.push({ ...s, st, bytes });
  }
  out.sort((a, b) => b.st.max - a.st.max);
  console.log(
    ['口径', '首值', '末值', '峰值', '斜率/MB·min', '单调比例', '判定']
      .map((h) => h.padEnd(12, ' '))
      .join('')
  );
  for (const item of out) {
    const { st, bytes } = item;
    const growing = bytes && st.slope > 1.5 && st.delta > 40;
    const flag = growing ? '↑ 持续上涨' : bytes ? '平台/波动' : '非内存指标';
    console.log(
      `${item.key.padEnd(24, ' ')}${fmt(st.first, bytes).padEnd(12)}${fmt(st.last, bytes).padEnd(12)}${fmt(
        st.max,
        bytes
      ).padEnd(12)}${st.slope.toFixed(2).padEnd(14)}${(st.monotonic * 100).toFixed(0).padStart(4)}%   ${flag}`
    );
  }
  return { file, rows, series: out };
}

function svgChart(items, width = 960, height = 260, title) {
  const pad = { l: 56, r: 12, t: 24, b: 24 };
  const all = [];
  for (const item of items) for (const p of item.points) all.push(p);
  if (!all.length) return '';
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const vMax = Math.max(...all.map((p) => p.v)) * 1.1 || 1;
  const x = (t) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (width - pad.l - pad.r);
  const y = (v) => height - pad.b - (v / vMax) * (height - pad.t - pad.b);
  const colors = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2'];
  const lines = items
    .map((item, i) => {
      const d = item.points.map((p, j) => `${j ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
      return `<path d="${d}" fill="none" stroke="${colors[i % colors.length]}" stroke-width="1.6"/>`;
    })
    .join('');
  const legend = items
    .map(
      (item, i) =>
        `<text x="${pad.l + i * 180}" y="14" font-size="11" fill="${colors[i % colors.length]}">${item.key}</text>`
    )
    .join('');
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => {
      const v = vMax * r;
      return `<line x1="${pad.l}" y1="${y(v)}" x2="${width - pad.r}" y2="${y(v)}" stroke="#e5e7eb"/><text x="4" y="${y(v) + 4}" font-size="10" fill="#6b7280">${v.toFixed(0)}MB</text>`;
    })
    .join('');
  const span = (t1 - t0) / 60000;
  const xlabels = [0, 0.5, 1]
    .map((r) => `<text x="${x(t0 + (t1 - t0) * r)}" y="${height - 6}" font-size="10" fill="#6b7280" text-anchor="middle">${(span * r).toFixed(0)}min</text>`)
    .join('');
  return `<figure><figcaption>${title}</figcaption><svg viewBox="0 0 ${width} ${height}" width="100%">${grid}${legend}${lines}${xlabels}</svg></figure>`;
}

function htmlReport(result) {
  const bytes = result.series.filter((s) => s.bytes);
  const pick = (names) => bytes.filter((s) => names.some((n) => s.key.includes(n)));
  const charts = [
    svgChart(pick(['全应用合计', '主进程 RSS', 'core node']), 960, 260, '总量：全应用 / 主进程 / core'),
    svgChart(pick(['渲染·', 'Electron·GPU', 'Electron·Utility']), 960, 260, '渲染进程与 GPU/Utility'),
    svgChart(pick(['PowerShell', 'sherpa']), 960, 220, '非 Electron 子进程（OCR / 窗口探测 / 转写）'),
    svgChart(pick(['主进程 JS heap', '主进程 external', '主进程 arrayBuffers']), 960, 220, '主进程堆与外部内存')
  ].join('\n');
  const rows = bytes
    .map(
      (s) =>
        `<tr><td>${s.key}</td><td>${s.st.first.toFixed(1)}</td><td>${s.st.last.toFixed(1)}</td><td>${s.st.max.toFixed(
          1
        )}</td><td>${s.st.slope.toFixed(2)}</td><td>${(s.st.monotonic * 100).toFixed(0)}%</td></tr>`
    )
    .join('');
  return `<!doctype html><meta charset="utf-8"><title>内存采样报告</title>
<style>body{font:13px/1.5 -apple-system,"Segoe UI",sans-serif;margin:24px;color:#111}figure{margin:18px 0}figcaption{font-weight:600;margin-bottom:6px}table{border-collapse:collapse;margin-top:16px}td,th{border:1px solid #e5e7eb;padding:4px 10px;text-align:right}th{background:#f9fafb}td:first-child,th:first-child{text-align:left}</style>
<h2>内存采样报告</h2><p>${path.basename(result.file)} · ${result.rows.length} 次采样 · 版本 ${result.rows[0]?.appVersion || '?'}</p>
${charts}
<table><thead><tr><th>口径</th><th>首值 MB</th><th>末值 MB</th><th>峰值 MB</th><th>斜率 MB/min</th><th>单调比例</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const results = files.map(summarize);
const report = path.join(path.dirname(results[0].file), `report-${path.basename(results[0].file, '.jsonl')}.html`);
fs.writeFileSync(report, htmlReport(results[0]), 'utf8');
console.log(`\n报告：${report}`);

if (results.length >= 2) {
  console.log('\n=== 改前 / 改后对比 ===');
  const before = results[0];
  const after = results[1];
  const keys = ['全应用合计 RSS', '主进程 RSS', 'core node RSS', 'PowerShell 子进程峰值 RSS'];
  for (const key of keys) {
    const a = before.series.find((s) => s.key === key);
    const b = after.series.find((s) => s.key === key);
    console.log(
      `${key.padEnd(24)} 改前峰值 ${fmt(a?.st.max, true).padEnd(10)} 稳态 ${fmt(a?.st.last, true).padEnd(10)} | 改后峰值 ${fmt(
        b?.st.max,
        true
      ).padEnd(10)} 稳态 ${fmt(b?.st.last, true)}`
    );
  }
}
