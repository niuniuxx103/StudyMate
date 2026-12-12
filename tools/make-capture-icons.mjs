/**
 * 生成 03 取景（capture）全套品牌资产。
 * 输出：apps/desktop/resources/brand/
 *   - capture.ico（16/20/24/32/40/48/64/128/256，逐档重绘）
 *   - capture-light-*.png / capture-dark-*.png
 *   - capture-light.svg / capture-dark.svg（母版）
 *   - tray-light-*.png（白色，适配深色任务栏）
 *   - tray-dark-*.png（黑色，适配浅色任务栏）
 *   - tray-light.ico / tray-dark.ico
 * 16/20/24 使用 tiny 几何（无播放孔），32/40 使用 small，48+ 使用 full；
 * 每一档都从独立 SVG 栅格化，不用 256 缩放。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'apps', 'desktop', 'resources', 'brand');
const EXT = path.join(ROOT, 'apps', 'extension', 'icons');

const LIGHT = {
  tileA: '#F4F3EE', tileB: '#E9E8E1',
  ink: '#1A1C1E', accent: '#2F5BFF', deep: '#1F39B8',
  line: 'rgba(26,28,30,0.10)', hi: 'rgba(255,255,255,0.55)',
};
const DARK = {
  tileA: '#191B1D', tileB: '#101214',
  ink: '#F2F1EB', accent: '#4C6DFF', deep: '#2B47D6',
  line: 'rgba(255,255,255,0.09)', hi: 'rgba(255,255,255,0.12)',
};

function squircle(cx, cy, half, n = 4.7, N = 720) {
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    const x = cx + half * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const y = cy + half * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return pts.join(' ') + ' Z';
}

function roundedPoly(pts, r) {
  const n = pts.length;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const norm = (v) => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  let d = '';
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const v1 = norm(sub(p0, p1)), v2 = norm(sub(p2, p1));
    const a = [p1[0] + v1[0] * r, p1[1] + v1[1] * r];
    const b = [p1[0] + v2[0] * r, p1[1] + v2[1] * r];
    d += `${i === 0 ? 'M' : 'L'} ${a[0].toFixed(1)} ${a[1].toFixed(1)} Q ${p1[0]} ${p1[1]} ${b[0].toFixed(1)} ${b[1].toFixed(1)} `;
  }
  return d + 'Z';
}

const playCutout = (cx, cy, w, h, r = 16) => roundedPoly([
  [cx - w / 2, cy - h / 2], [cx - w / 2, cy + h / 2], [cx + w / 2, cy],
], r);

function levelFor(size) {
  if (size <= 24) return 'tiny';
  if (size <= 40) return 'small';
  return 'full';
}

function captureSvg(p, level) {
  const sw = level === 'full' ? 92 : level === 'small' ? 116 : 142;
  const arm = level === 'full' ? 230 : level === 'small' ? 260 : 296;
  const dr = level === 'full' ? 150 : level === 'small' ? 162 : 176;
  const tl = `M 262 ${262 + arm} V 330 Q 262 262 330 262 H ${262 + arm}`;
  const br = `M 762 ${762 - arm} V 694 Q 762 762 694 762 H ${762 - arm}`;
  const drop = `
    M 512 330
    C 560 420 ${512 + dr} 470 ${512 + dr} 560
    C ${512 + dr} 650 ${512 + dr - 54} 706 512 706
    C ${512 - dr + 54} 706 ${512 - dr} 650 ${512 - dr} 560
    C ${512 - dr} 470 464 420 512 330 Z`;
  const hole = level === 'tiny'
    ? ''
    : `<defs><mask id="hole">
         <rect width="1024" height="1024" fill="#fff"/>
         <path d="${playCutout(512, 566, 92, 106, 16)}" fill="#000"/>
       </mask></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.tileA}"/>
      <stop offset="1" stop-color="${p.tileB}"/>
    </linearGradient>
    <clipPath id="clip"><path d="${squircle(512, 512, 482)}"/></clipPath>
  </defs>
  <g clip-path="url(#clip)">
    <path d="${squircle(512, 512, 482)}" fill="url(#bg)"/>
    <path d="${squircle(512, 512, 482)}" fill="none" stroke="${p.line}" stroke-width="2"/>
    ${hole}
    <path d="${drop}" fill="${p.accent}" ${level === 'tiny' ? '' : 'mask="url(#hole)"'}/>
    <path d="${tl}" fill="none" stroke="${p.ink}" stroke-width="${sw}" stroke-linecap="butt" stroke-linejoin="round"/>
    <path d="${br}" fill="none" stroke="${p.ink}" stroke-width="${sw}" stroke-linecap="butt" stroke-linejoin="round"/>
  </g>
</svg>`;
}

function traySvg(color) {
  const sw = 84;
  const drop = `
    M 512 204
    C 560 300 712 372 712 548
    C 712 692 628 796 512 796
    C 396 796 312 692 312 548
    C 312 372 464 300 512 204 Z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <path d="${drop}" fill="${color}"/>
  <path d="M 196 560 V 300 Q 196 196 300 196 H 560" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="butt" stroke-linejoin="round"/>
  <path d="M 828 464 V 724 Q 828 828 724 828 H 464" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="butt" stroke-linejoin="round"/>
</svg>`;
}

function ico(pngs) {
  const n = pngs.length;
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(n, 4);
  const dir = Buffer.alloc(16 * n);
  let offset = 6 + 16 * n;
  pngs.forEach(({ size, buf }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(buf.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.buf)]);
}

async function render(svg, size) {
  return sharp(Buffer.from(svg)).resize(size, size, { kernel: 'lanczos3' }).png().toBuffer();
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(EXT, { recursive: true });
  const appSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024];
  const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const traySizes = [16, 20, 24, 32];

  for (const [name, p] of [['light', LIGHT], ['dark', DARK]]) {
    for (const level of ['full', 'small', 'tiny']) {
      fs.writeFileSync(path.join(OUT, `capture-${name}-${level}.svg`), captureSvg(p, level));
    }
    const full = captureSvg(p, 'full');
    fs.writeFileSync(path.join(OUT, `capture-${name}.svg`), full);
    const lightIco = [];
    for (const size of appSizes) {
      const lvl = levelFor(size);
      const buf = await render(captureSvg(p, lvl), size);
      fs.writeFileSync(path.join(OUT, `capture-${name}-${size}.png`), buf);
      if (icoSizes.includes(size) && name === 'light') lightIco.push({ size, buf });
    }
    if (name === 'light') {
      fs.writeFileSync(path.join(OUT, 'capture.ico'), ico(lightIco));
      for (const s of [16, 24, 32, 48, 64, 128]) {
        fs.copyFileSync(path.join(OUT, `capture-light-${s}.png`), path.join(EXT, `icon-${s}.png`));
      }
    }
  }

  for (const [name, color] of [['light', '#FFFFFF'], ['dark', '#000000']]) {
    const bufs = [];
    for (const size of traySizes) {
      const buf = await render(traySvg(color), size);
      fs.writeFileSync(path.join(OUT, `tray-${name}-${size}.png`), buf);
      bufs.push({ size, buf });
    }
    fs.writeFileSync(path.join(OUT, `tray-${name}.ico`), ico(bufs));
    fs.writeFileSync(path.join(OUT, `tray-${name}.svg`), traySvg(color));
  }

  // 校验 ICO 目录
  const check = (file) => {
    const b = fs.readFileSync(path.join(OUT, file));
    const count = b.readUInt16LE(4);
    const sizes = [];
    for (let i = 0; i < count; i++) {
      const w = b.readUInt8(6 + i * 16);
      sizes.push(w === 0 ? 256 : w);
    }
    console.log(`${file}: ${count} entries [${sizes.join(', ')}] ${b.length} bytes`);
  };
  check('capture.ico');
  check('tray-light.ico');
  check('tray-dark.ico');
  console.log('output:', path.relative(ROOT, OUT));
}

main().catch((e) => { console.error(e); process.exit(1); });
