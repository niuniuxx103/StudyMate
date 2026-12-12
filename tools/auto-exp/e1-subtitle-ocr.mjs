/**
 * E1 字幕带 OCR 命中率实验。
 *
 * 目的：用真实字幕文本 + 真实 Windows OCR，量化：
 *   1) 有字幕时字幕带 OCR 的可识别率（三种背景 + 弹幕干扰 + 小字号 + 双语两行）；
 *   2) 无字幕时的误报来源（控制栏时间读数、播放器 UI 文案）；
 *   3) 同一字幕跨帧的稳定性（用于“连续 2 采样同文本”过滤）；
 *   4) 单次生产链路（裁剪+编码+PowerShell OCR）的耗时。
 *
 * 输出：tools/auto-exp/out/e1-result.json（以及中间帧，可清理）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  HERE,
  OUT,
  ensureDir,
  psRun,
  readJson,
  cropBitmap,
  cleanLine,
  isTimeLikeLine,
  isUiLikeLine,
  charAccuracy,
  pct,
  percentile,
  tempDbCopy,
  decodePng,
  encodePng
} from './lib.mjs';

const SUBTITLE_BAND = { x0: 0.08, x1: 0.92, y0: 0.82, y1: 0.97 };
const WORK = path.join(OUT, 'e1');
const FRAMES = path.join(WORK, 'frames');
const BANDS = path.join(WORK, 'bands');

function bandCrop(width, height) {
  return {
    x: Math.round(width * SUBTITLE_BAND.x0),
    y: Math.round(height * SUBTITLE_BAND.y0),
    width: Math.round(width * (SUBTITLE_BAND.x1 - SUBTITLE_BAND.x0)),
    height: Math.round(height * (SUBTITLE_BAND.y1 - SUBTITLE_BAND.y0))
  };
}

function sampleLines(limitPerBucket) {
  const { dir, db } = tempDbCopy();
  const conn = new DatabaseSync(db, { readOnly: true });
  const pick = (min, max, n) =>
    conn
      .prepare('SELECT text FROM transcript_segment WHERE length(text) BETWEEN ? AND ? ORDER BY RANDOM() LIMIT ?')
      .all(min, max, n)
      .map((row) => String(row.text || '').trim())
      .filter(Boolean);
  const short = pick(4, 8, limitPerBucket);
  const mid = pick(9, 18, limitPerBucket);
  const long = pick(19, 40, limitPerBucket);
  conn.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return { short, mid, long, all: [...short, ...mid, ...long] };
}

const SLIDE_TITLES = ['第三章 动态规划', '线性代数 第 4 讲', '考研数学 · 极限与连续', '操作系统 内存管理'];
const SLIDE_BODIES = [
  ['状态转移方程：dp[i] = min(dp[i-1], dp[i-2] + cost)', '边界条件与初始化', '复杂度分析 O(n)'],
  ['矩阵的秩与线性相关', 'r(A) = r(A^T)', '例题 4.3 求基础解系'],
  ['极限存在准则', '夹逼定理与单调有界', '例 1.7 证明极限为 1'],
  ['页表与地址转换', '虚拟地址 → 物理地址', 'TLB 命中率的影响']
];
const DANMAKU = ['老师讲得好', '这里没听懂', '哈哈哈哈', '前面的等等我', '这个公式我会', '666', '笔记记下了', '考试要考吗'];
const ENGLISH = [
  'Let me explain this step by step.',
  'This is the key idea of the proof.',
  'Notice the boundary condition here.',
  'We can verify it with a simple example.'
];
const UI_TOKENS = [
  { text: '倍速', x: 0.60 },
  { text: '自动', x: 0.67 },
  { text: '字幕', x: 0.74 },
  { text: '设置', x: 0.81 }
];

function baseFrame(id, bg, slideIdx) {
  const frame = {
    id,
    width: 1280,
    height: 720,
    bg,
    slideTitle: SLIDE_TITLES[slideIdx % SLIDE_TITLES.length],
    slideLines: SLIDE_BODIES[slideIdx % SLIDE_BODIES.length],
    subtitleLines: null,
    subtitleSize: 30,
    subtitleY: 0.9,
    danmaku: [],
    controls: null
  };
  if (bg === 'video') {
    frame.bgR = 40 + (slideIdx * 17) % 40;
    frame.bgG = 55 + (slideIdx * 23) % 40;
    frame.bgB = 75 + (slideIdx * 29) % 40;
  }
  return frame;
}

function main() {
  const lines = sampleLines(10);
  const paired = lines.all; // 30 条：短/中/长各 10
  ensureDir(FRAMES);
  ensureDir(BANDS);

  const frames = [];
  const meta = [];
  let seq = 0;

  const add = (caseName, subtitle, opts = {}) => {
    seq += 1;
    const id = `e1_${caseName}_${String(seq).padStart(3, '0')}`;
    const f = baseFrame(id, opts.bg || 'slide', seq);
    if (subtitle) f.subtitleLines = Array.isArray(subtitle) ? subtitle : [subtitle];
    if (opts.size) f.subtitleSize = opts.size;
    if (opts.danmaku) f.danmaku = opts.danmaku;
    if (opts.controls) f.controls = opts.controls;
    f.lines = undefined;
    frames.push(f);
    meta.push({ id, case: caseName, expected: (f.subtitleLines || []).join(''), hasSubtitle: Boolean(f.subtitleLines) });
  };

  // 正例：四种背景/干扰，同一批真实字幕，便于成对比较
  for (const text of paired) {
    add('clean_slide', text, { bg: 'slide' });
    add('clean_video', text, { bg: 'video' });
    add('danmaku', text, {
      bg: 'video',
      danmaku: [
        { text: DANMAKU[seq % DANMAKU.length], x: 180 + (seq * 37) % 300, y: 618, size: 24 },
        { text: DANMAKU[(seq + 3) % DANMAKU.length], x: 520 + (seq * 53) % 260, y: 668, size: 24 }
      ]
    });
    add('small_font', text, { bg: 'slide', size: 22 });
  }
  // 双语两行
  paired.slice(0, 10).forEach((text, i) => {
    add('bilingual', [text, ENGLISH[i % ENGLISH.length]], { bg: 'slide' });
  });

  // 负例：无字幕（无控制栏）
  for (let i = 0; i < 10; i += 1) add('nosub_slide', null, { bg: 'slide' });
  for (let i = 0; i < 10; i += 1) add('nosub_video', null, { bg: 'video' });
  // 负例：无字幕 + 控制栏（时间读数 + UI 文案）
  for (let i = 0; i < 10; i += 1) {
    const t = `00:${String(10 + i).padStart(2, '0')} / 10:30`;
    add('nosub_controls', null, {
      bg: 'slide',
      controls: {
        visible: true,
        time: t,
        placeholder: '发个友善的弹幕见证当下',
        uiTokens: UI_TOKENS
      }
    });
  }

  // 稳定性：同一字幕 3 个变体（背景亮度/弹幕位置不同）
  const stabLines = paired.slice(0, 12);
  stabLines.forEach((text, i) => {
    for (let v = 0; v < 3; v += 1) {
      add('stability', text, {
        bg: 'video',
        danmaku: [
          { text: DANMAKU[(i + v) % DANMAKU.length], x: 260 + v * 180, y: 610 + v * 22, size: 24 }
        ]
      });
      frames[frames.length - 1].bgR = 40 + v * 25;
      frames[frames.length - 1].bgG = 60 + v * 15;
    }
  });

  const specFile = path.join(WORK, 'spec.json');
  fs.writeFileSync(specFile, JSON.stringify({ frames }, null, 2), 'utf8');

  // 渲染 + 按生产比例裁字幕带
  return (async () => {
    console.log(`[E1] 渲染 ${frames.length} 帧 …`);
    await psRun(path.join(HERE, 'render.ps1'), ['-SpecPath', specFile, '-OutDir', FRAMES]);

    const bandMeta = [];
    for (const m of meta) {
      const file = path.join(FRAMES, `${m.id}.png`);
      if (!fs.existsSync(file)) continue;
      const bitmap = decodePng(fs.readFileSync(file));
      const band = cropBitmap(bitmap, bandCrop(bitmap.width, bitmap.height));
      fs.writeFileSync(path.join(BANDS, `${m.id}.png`), encodePng(band));
      bandMeta.push({ ...m, band: `${band.width}x${band.height}` });
    }
    console.log(`[E1] OCR ${bandMeta.length} 张字幕带 …`);
    const ocrFile = path.join(WORK, 'ocr.json');
    await psRun(path.join(HERE, 'ocr-batch.ps1'), ['-Dir', BANDS, '-OutFile', ocrFile]);
    const ocrRows = readJson(ocrFile);
    const byId = new Map(ocrRows.map((r) => [r.file.replace(/\.png$/, ''), r]));

    const bandWidth = 1075;
    const results = bandMeta.map((m) => {
      const row = byId.get(m.id) || { ok: false, text: '', lineRows: [] };
      const lineRows = Array.isArray(row.lineRows) ? row.lineRows : [];
      const pairs = lineRows
        .map((l) => ({
          raw: String(l.text || '').trim(),
          clean: cleanLine(l.text),
          cx: (Number(l.x0) + Number(l.x1)) / 2 / bandWidth,
          wRatio: (Number(l.x1) - Number(l.x0)) / bandWidth
        }))
        .filter((x) => x.clean.length >= 2);
      const usable = (x) => !isTimeLikeLine(x.raw) && !isUiLikeLine(x.raw);
      const detected = pairs.some(usable);
      const centerDetected = pairs.some((x) => usable(x) && x.cx >= 0.33 && x.cx <= 0.67 && x.wRatio >= 0.08);
      const timeLike = pairs.filter((x) => isTimeLikeLine(x.raw)).length;
      const uiLike = pairs.filter((x) => isUiLikeLine(x.raw)).length;
      return {
        ...m,
        ok: Boolean(row.ok),
        empty: !String(row.text || '').trim(),
        detected,
        centerDetected,
        timeLike,
        uiLike,
        ms: Number(row.ms) || 0,
        text: String(row.text || ''),
        acc: m.hasSubtitle ? charAccuracy(m.expected, row.text) : null,
        exact: m.hasSubtitle ? cleanLine(row.text) === cleanLine(m.expected) : null,
        lines: pairs.length
      };
    });

    fs.writeFileSync(path.join(WORK, 'meta.json'), JSON.stringify({ bandMeta, results }, null, 2), 'utf8');

    const byCase = {};
    for (const r of results) {
      const c = (byCase[r.case] ||= {
        n: 0,
        pos: 0,
        ok: 0,
        detected: 0,
        center: 0,
        empty: 0,
        exact: 0,
        accSum: 0,
        acc80: 0,
        ms: [],
        timeLike: 0,
        uiLike: 0,
        failures: []
      });
      c.n += 1;
      if (r.ok) c.ok += 1;
      if (r.empty) c.empty += 1;
      if (r.detected) c.detected += 1;
      if (r.centerDetected) c.center += 1;
      c.timeLike += r.timeLike ? 1 : 0;
      c.uiLike += r.uiLike ? 1 : 0;
      c.ms.push(r.ms);
      if (r.hasSubtitle) {
        c.pos += 1;
        if (r.exact) c.exact += 1;
        c.accSum += r.acc;
        if (r.acc >= 0.8) c.acc80 += 1;
        if (r.acc < 0.6 && c.failures.length < 5) {
          c.failures.push({ expected: r.expected, got: r.text.replace(/\n/g, ' / '), acc: Number(r.acc.toFixed(2)) });
        }
      }
    }

    const summary = {};
    for (const [name, c] of Object.entries(byCase)) {
      summary[name] = {
        n: c.n,
        ocrOkRate: pct(c.ok, c.n),
        emptyRate: pct(c.empty, c.n),
        detectedRate: pct(c.detected, c.n),
        centerDetectedRate: pct(c.center, c.n),
        exactRate: c.pos ? pct(c.exact, c.pos) : 'n/a',
        acc80Rate: c.pos ? pct(c.acc80, c.pos) : 'n/a',
        meanAcc: c.pos ? Number((c.accSum / c.pos).toFixed(3)) : null,
        ocrMsP50: percentile(c.ms, 50),
        ocrMsP95: percentile(c.ms, 95),
        framesWithTimeText: c.timeLike,
        framesWithUiText: c.uiLike,
        failures: c.failures
      };
    }

    // 稳定性：同一条字幕 3 个变体的 OCR 归一文本是否一致
    const stabGroups = new Map();
    for (const r of results.filter((x) => x.case === 'stability')) {
      if (!stabGroups.has(r.expected)) stabGroups.set(r.expected, []);
      stabGroups.get(r.expected).push(cleanLine(r.text));
    }
    let stableGroups = 0;
    const unstableExamples = [];
    for (const [expected, texts] of stabGroups) {
      if (new Set(texts).size === 1) stableGroups += 1;
      else if (unstableExamples.length < 3) unstableExamples.push({ expected, texts });
    }

    // 生产链路耗时（含裁剪+PNG编码+PowerShell 进程启动）
    const latencySamples = [];
    const sampleIds = results.filter((r) => r.case === 'clean_slide').slice(0, 8);
    for (const r of sampleIds) {
      const full = decodePng(fs.readFileSync(path.join(FRAMES, `${r.id}.png`)));
      const t0 = Date.now();
      const band = cropBitmap(full, bandCrop(full.width, full.height));
      const tmp = path.join(WORK, 'latency.png');
      fs.writeFileSync(tmp, encodePng(band));
      await psRun(path.join(HERE, 'ocr-one.ps1'), ['-Path', tmp], 60_000);
      latencySamples.push(Date.now() - t0);
    }

    const report = {
      at: new Date().toISOString(),
      lineSample: { short: 10, mid: 10, long: 10 },
      subtitleBand: SUBTITLE_BAND,
      bandSize: bandMeta[0]?.band || null,
      summary,
      stability: {
        groups: stabGroups.size,
        stableRate: pct(stableGroups, stabGroups.size),
        unstableExamples
      },
      productionLatencyMs: {
        p50: percentile(latencySamples, 50),
        p95: percentile(latencySamples, 95),
        samples: latencySamples
      }
    };
    fs.writeFileSync(path.join(OUT, 'e1-result.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
  })();
}

main();
