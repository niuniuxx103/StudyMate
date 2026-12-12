/**
 * E2 播放判定对比：控制栏时间读数（主） vs 画面活动 dHash（辅）。
 *
 * 场景：暂停+弹幕滚动、暂停静止、1x/1.5x/2x 播放、播放但控制栏隐藏、暂停且控制栏隐藏。
 * 判定规则与生产一致：
 *   - 进度：每 3 秒一次读数，最近 3 次读数单调增加且增量 >= 1s；
 *   - 画面：5 秒内出现过非“未变化”帧（dHash 汉明距离>0 或亮度变化比例 >= 1%）。
 * 输出 tools/auto-exp/out/e2-result.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { HERE, OUT, ensureDir, psRun, readJson, cropBitmap, decodePng, encodePng, pct } from './lib.mjs';
import { dhash, hammingDistance } from '../../packages/capture/src/hash.js';
import { parsePlayerTime } from '../../apps/desktop/src/main/desktop-client/player-time-parse.ts';

const WORK = path.join(OUT, 'e2');
const FRAMES = path.join(WORK, 'frames');
const BANDS = path.join(WORK, 'bands');
const PROGRESS_BAND = { x0: 0.52, x1: 1.0, y0: 0.86, y1: 0.995 };
const TICKS = 15;

const SLIDES = [
  ['状态转移方程：dp[i] = min(dp[i-1], dp[i-2] + cost)', '边界条件与初始化', '复杂度分析 O(n)'],
  ['矩阵的秩与线性相关', 'r(A) = r(A^T)', '例题 4.3 求基础解系'],
  ['极限存在准则', '夹逼定理与单调有界', '例 1.7 证明极限为 1'],
  ['页表与地址转换', '虚拟地址 → 物理地址', 'TLB 命中率的影响']
];

function clock(ms) {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function frameFor(caseName, i) {
  const base = {
    id: `e2_${caseName}_${String(i).padStart(2, '0')}`,
    width: 1280,
    height: 720,
    bg: 'slide',
    slideTitle: '第三章 动态规划',
    slideLines: SLIDES[0],
    subtitleLines: null,
    danmaku: [],
    controls: null
  };
  const time = (elapsedSec, rate) => ({ visible: true, time: `${clock((elapsedSec + i * rate) * 1000)} / 10:30` });
  const moveDanmaku = () => [
    { text: '老师讲得好', x: 120 + (i * 87) % 760, y: 120, size: 24 },
    { text: '这里没听懂', x: 260 + (i * 133) % 700, y: 190, size: 24 }
  ];

  if (caseName === 'play_1x') {
    base.controls = time(10, 1);
    base.danmaku = moveDanmaku();
  } else if (caseName === 'play_15x') {
    base.controls = time(10, 1.5);
    base.danmaku = moveDanmaku();
  } else if (caseName === 'play_2x') {
    base.controls = time(10, 2);
    base.danmaku = moveDanmaku();
  } else if (caseName === 'pause_danmaku') {
    base.controls = time(83, 0);
    base.danmaku = moveDanmaku();
  } else if (caseName === 'pause_static') {
    base.controls = time(83, 0);
  } else if (caseName === 'play_hidden_controls') {
    base.slideLines = SLIDES[i % SLIDES.length];
    base.danmaku = moveDanmaku();
  } else if (caseName === 'pause_hidden_controls') {
    // 静止且没有控制栏
  }
  return base;
}

function bandCrop(width, height) {
  return {
    x: Math.round(width * PROGRESS_BAND.x0),
    y: Math.round(height * PROGRESS_BAND.y0),
    width: Math.round(width * (PROGRESS_BAND.x1 - PROGRESS_BAND.x0)),
    height: Math.round(height * (PROGRESS_BAND.y1 - PROGRESS_BAND.y0))
  };
}

/** 与 frame-guard.makeSig 相同的采样与变化判定 */
function frameSignal(bitmap, prev) {
  const { width, height, data } = bitmap;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 200_000)));
  const gray = new Uint8Array(Math.ceil(width / step) * Math.ceil(height / step));
  let diff = 0;
  let n = 0;
  const sameSize = Boolean(prev?.gray) && prev.gray.length === gray.length;
  for (let y = 0, gy = 0; y < height; y += step, gy += 1) {
    const base = y * width * 4;
    const grow = gy * Math.ceil(width / step);
    for (let x = 0, gx = 0; x < width; x += step, gx += 1) {
      const idx = base + x * 4;
      const l = (data[idx] * 299 + data[idx + 1] * 587 + data[idx + 2] * 114) / 1000;
      gray[grow + gx] = l;
      if (sameSize && Math.abs(l - prev.gray[grow + gx]) > 12) diff += 1;
      n += 1;
    }
  }
  const hash = dhash(bitmap);
  const ham = prev?.hash ? hammingDistance(hash, prev.hash) : -1;
  return {
    changed: Boolean(prev) && (ham > 0 || (sameSize && n > 0 && diff / n >= 0.01)),
    gray,
    hash,
    ham,
    changeRatio: sameSize && n ? diff / n : -1
  };
}

async function main() {
  ensureDir(FRAMES);
  ensureDir(BANDS);
  const cases = ['play_1x', 'play_15x', 'play_2x', 'pause_danmaku', 'pause_static', 'play_hidden_controls', 'pause_hidden_controls'];
  const frames = [];
  for (const c of cases) for (let i = 0; i < TICKS; i += 1) frames.push(frameFor(c, i));
  const specFile = path.join(WORK, 'spec.json');
  fs.writeFileSync(specFile, JSON.stringify({ frames }, null, 2), 'utf8');

  console.log(`[E2] 渲染 ${frames.length} 帧 …`);
  await psRun(path.join(HERE, 'render.ps1'), ['-SpecPath', specFile, '-OutDir', FRAMES]);

  for (const f of frames) {
    const bitmap = decodePng(fs.readFileSync(path.join(FRAMES, `${f.id}.png`)));
    const band = cropBitmap(bitmap, bandCrop(bitmap.width, bitmap.height));
    fs.writeFileSync(path.join(BANDS, `${f.id}.png`), encodePng(band));
  }

  const ocrFile = path.join(WORK, 'ocr.json');
  await psRun(path.join(HERE, 'ocr-batch.ps1'), ['-Dir', BANDS, '-OutFile', ocrFile]);
  const ocrRows = new Map(readJson(ocrFile).map((r) => [r.file.replace(/\.png$/, ''), r]));

  const byCase = {};
  for (const c of cases) {
    const readings = [];
    const frameChanged = [];
    let prev = null;
    let ocrOk = 0;
    for (let i = 0; i < TICKS; i += 1) {
      const id = `e2_${c}_${String(i).padStart(2, '0')}`;
      const row = ocrRows.get(id) || { text: '' };
      const parsed = parsePlayerTime(String(row.text || ''));
      if (parsed) ocrOk += 1;
      readings.push(parsed ? parsed.elapsedMs : null);
      const bitmap = decodePng(fs.readFileSync(path.join(FRAMES, `${id}.png`)));
      const sig = frameSignal(bitmap, prev);
      prev = sig;
      frameChanged.push(i > 0 && sig.changed);
    }

    // 进度规则：每 3 tick 一次（0,3,6,9,12），看最近 3 次读数
    const progressAt = [];
    for (let i = 0; i < TICKS; i += 1) {
      if (i % 3 !== 0 || i < 6) continue;
      const window = [readings[i - 6], readings[i - 3], readings[i]];
      const valid = window.every((v) => v != null);
      const playing = valid && window[0] <= window[1] && window[1] <= window[2] && window[2] - window[0] >= 1000;
      progressAt.push({ tick: i, playing, window });
    }
    // 画面规则：5 秒内出现变化
    const framePlaying = [];
    for (let i = 0; i < TICKS; i += 1) {
      const from = Math.max(1, i - 4);
      let any = false;
      for (let k = from; k <= i; k += 1) if (frameChanged[k]) any = true;
      framePlaying.push({ tick: i, playing: any });
    }

    const lastProgress = progressAt[progressAt.length - 1];
    const lastFrame = framePlaying[framePlaying.length - 1];
    byCase[c] = {
      expected: c.startsWith('play') ? 'playing' : 'paused',
      progressVerdict: lastProgress?.playing ? 'playing' : 'paused',
      frameVerdict: lastFrame.playing ? 'playing' : 'paused',
      progressFirstTick: progressAt.find((x) => x.playing)?.tick ?? null,
      frameFirstTick: framePlaying.find((x) => x.playing)?.tick ?? null,
      timeReadSuccessRate: pct(ocrOk, TICKS),
      readings
    };
  }

  const verdict = (v, expected) => (v === expected ? 'PASS' : 'FAIL');
  const rows = Object.fromEntries(
    Object.entries(byCase).map(([k, v]) => [
      k,
      {
        expected: v.expected,
        progress: `${v.progressVerdict} (${verdict(v.progressVerdict, v.expected)}, first=${v.progressFirstTick})`,
        frame: `${v.frameVerdict} (${verdict(v.frameVerdict, v.expected)}, first=${v.frameFirstTick})`,
        timeRead: v.timeReadSuccessRate
      }
    ])
  );

  const report = { at: new Date().toISOString(), ticks: TICKS, cases: byCase, table: rows };
  fs.writeFileSync(path.join(OUT, 'e2-result.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(rows, null, 2));
}

main();
