/**
 * 深空背景：星云 / 体积光 / 粒子分层（远星、尘埃、近景散景）/ Rim Light。
 * 全部由 t 驱动；静态星云在初始化时用固定种子预渲染。
 */
import { mulberry32, wave01 } from './timeline.js';

const W = 1920;
const H = 1080;
const NEB_W = 2400;
const NEB_H = 1350;

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function nebulaLayer(seed, blobs, filaments) {
  const canvas = makeCanvas(NEB_W, NEB_H);
  const ctx = canvas.getContext('2d');
  const random = mulberry32(seed);
  ctx.globalCompositeOperation = 'lighter';

  for (let i = 0; i < blobs; i += 1) {
    const angle = random() * Math.PI * 2;
    const dist = Math.pow(random(), 0.62);
    const cx = NEB_W * 0.52 + Math.cos(angle) * dist * NEB_W * 0.44;
    const cy = NEB_H * 0.48 + Math.sin(angle) * dist * NEB_H * 0.3 + (random() - 0.5) * 120;
    const radius = 120 + Math.pow(random(), 1.7) * 620;
    const hue = random();
    const color =
      hue < 0.46
        ? [34, 126, 140]
        : hue < 0.72
          ? [30, 62, 122]
          : hue < 0.88
            ? [122, 76, 52]
            : [58, 104, 92];
    const alpha = 0.035 + random() * 0.085;
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    gradient.addColorStop(0, `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`);
    gradient.addColorStop(0.42, `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha * 0.5})`);
    gradient.addColorStop(1, `rgba(${color[0]}, ${color[1]}, ${color[2]}, 0)`);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // 丝状暗尘：用低透明度曲线打断均匀噪声
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'blur(26px)';
  for (let i = 0; i < filaments; i += 1) {
    const x0 = random() * NEB_W;
    const y0 = random() * NEB_H;
    const x1 = x0 + (random() - 0.5) * 900;
    const y1 = y0 + (random() - 0.5) * 500;
    const x2 = x0 + (random() - 0.5) * 1300;
    const y2 = y0 + (random() - 0.5) * 700;
    ctx.strokeStyle = `rgba(1, 6, 10, ${0.12 + random() * 0.18})`;
    ctx.lineWidth = 30 + random() * 110;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(x1, y1, x2, y2);
    ctx.stroke();
  }
  ctx.filter = 'none';
  return canvas;
}

function buildStars(seed, count, sizeMin, sizeMax, warmChance) {
  const random = mulberry32(seed);
  const stars = [];
  for (let i = 0; i < count; i += 1) {
    stars.push({
      x: random() * W,
      y: random() * H,
      r: sizeMin + Math.pow(random(), 2.2) * (sizeMax - sizeMin),
      phase: random(),
      speed: 0.5 + random() * 1.6,
      warm: random() < warmChance,
      cross: random() < 0.06
    });
  }
  return stars;
}

function buildDust(seed, count, near) {
  const random = mulberry32(seed);
  const dust = [];
  for (let i = 0; i < count; i += 1) {
    dust.push({
      x: random() * W,
      y: random() * H,
      r: near ? 18 + Math.pow(random(), 1.6) * 86 : 1.2 + random() * 2.6,
      phase: random(),
      speed: near ? 0.02 + random() * 0.05 : 0.008 + random() * 0.022,
      alpha: near ? 0.045 + random() * 0.11 : 0.12 + random() * 0.34,
      drift: (random() - 0.5) * 0.5,
      warm: random() < 0.34
    });
  }
  return dust;
}

function buildBeamSprite(color) {
  const w = 512;
  const h = 1200;
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const vertical = ctx.createLinearGradient(0, 0, 0, h);
  vertical.addColorStop(0, `rgba(${color}, 0.9)`);
  vertical.addColorStop(0.38, `rgba(${color}, 0.34)`);
  vertical.addColorStop(0.72, `rgba(${color}, 0.1)`);
  vertical.addColorStop(1, `rgba(${color}, 0)`);
  ctx.fillStyle = vertical;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'destination-in';
  const horizontal = ctx.createLinearGradient(0, 0, w, 0);
  horizontal.addColorStop(0, 'rgba(255, 255, 255, 0)');
  horizontal.addColorStop(0.2, 'rgba(255, 255, 255, 0.42)');
  horizontal.addColorStop(0.5, 'rgba(255, 255, 255, 1)');
  horizontal.addColorStop(0.8, 'rgba(255, 255, 255, 0.42)');
  horizontal.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = horizontal;
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

function buildGrain(seed) {
  const size = 256;
  const random = mulberry32(seed);
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = Math.floor(random() * 255);
    image.data[i] = value;
    image.data[i + 1] = value;
    image.data[i + 2] = value;
    image.data[i + 3] = 18 + Math.floor(random() * 22);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function createBackground(canvas) {
  const ctx = canvas.getContext('2d');
  const far = nebulaLayer(0x5eed01, 54, 10);
  const mid = nebulaLayer(0x5eed02, 36, 7);
  const near = nebulaLayer(0x5eed03, 22, 4);
  const starsFar = buildStars(0x57a401, 640, 0.45, 1.35, 0.22);
  const starsMid = buildStars(0x57a402, 200, 1.0, 2.2, 0.24);
  const starsNear = buildStars(0x57a403, 54, 1.9, 3.4, 0.3);
  const dust = buildDust(0xd05701, 150, false);
  const bokeh = buildDust(0xb0e701, 34, true);
  const beamTeal = buildBeamSprite('120, 215, 220');
  const beamAmber = buildBeamSprite('240, 201, 143');
  const beamBlue = buildBeamSprite('78, 160, 215');
  const grain = buildGrain(0x6a1e01);
  const grainPattern = ctx.createPattern(grain, 'repeat');
  let last = { t: -1, energy: -1, rx: 0, ry: 0 };

  function drawNebula(layer, offsetX, offsetY, scale, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(W / 2, H / 2);
    ctx.scale(scale, scale);
    ctx.translate(-W / 2, -H / 2);
    ctx.drawImage(layer, -240 + offsetX, -135 + offsetY, NEB_W, NEB_H);
    ctx.restore();
  }

  function drawStars(list, u, parallax, alphaScale) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const star of list) {
      const turns = Math.max(1, Math.round(star.speed));
      const twinkle = 0.68 + 0.32 * Math.sin((u * turns + star.phase) * Math.PI * 2);
      const x = star.x + Math.sin(u * Math.PI * 2 + star.phase * 6.28) * parallax;
      const y = star.y + Math.cos(u * Math.PI * 2 + star.phase * 6.28) * parallax * 0.55;
      const alpha = twinkle * alphaScale;
      const color = star.warm ? '240, 201, 143' : '198, 232, 236';
      if (star.cross) {
        ctx.strokeStyle = `rgba(${color}, ${alpha * 0.32})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(x - star.r * 5, y);
        ctx.lineTo(x + star.r * 5, y);
        ctx.moveTo(x, y - star.r * 5);
        ctx.lineTo(x, y + star.r * 5);
        ctx.stroke();
      }
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, star.r * 3.6);
      gradient.addColorStop(0, `rgba(${color}, ${alpha})`);
      gradient.addColorStop(0.35, `rgba(${color}, ${alpha * 0.32})`);
      gradient.addColorStop(1, `rgba(${color}, 0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, star.r * 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(240, 250, 250, ${alpha * 0.92})`;
      ctx.beginPath();
      ctx.arc(x, y, star.r * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function beam(sprite, x, topY, height, width, alpha, skew) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = alpha;
    ctx.translate(x, topY);
    ctx.transform(1, 0, skew / height, 1, 0, 0);
    ctx.drawImage(sprite, -width / 2, 0, width, height);
    ctx.restore();
  }

  function drawDust(list, u, maxAlpha) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const item of list) {
      const x = ((item.x + u * (W + item.r * 2) * (0.5 + item.speed) + W) % (W + item.r * 2)) - item.r;
      const y =
        (((item.y +
          u * (H + item.r * 2) * (0.5 + item.speed * 0.6) +
          Math.sin(u * Math.PI * 2 + item.phase * 6.28) * 18) %
          (H + item.r * 2)) +
          H +
          item.r * 2) %
          (H + item.r * 2) -
        item.r;
      const color = item.warm ? '240, 201, 143' : '150, 225, 232';
      const alpha = item.alpha * maxAlpha * (0.7 + 0.3 * Math.sin((u * 3 + item.phase) * Math.PI * 2));
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, item.r);
      gradient.addColorStop(0, `rgba(${color}, ${alpha})`);
      gradient.addColorStop(0.6, `rgba(${color}, ${alpha * 0.35})`);
      gradient.addColorStop(1, `rgba(${color}, 0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, item.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function draw(t, options = {}) {
    const period = options.period ?? 18;
    const u = (t / period) % 1;
    const energy = options.energy ?? 1;
    const rim = options.rim ?? null;
    const frame = Math.floor(u * period * 30) % 120;
    last = { t, energy, rx: rim?.x ?? 0, ry: rim?.y ?? 0 };

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const base = ctx.createLinearGradient(0, 0, 0, H);
    base.addColorStop(0, '#030811');
    base.addColorStop(0.45, '#041018');
    base.addColorStop(1, '#02060a');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);

    const camera = 1 + 0.012 * Math.sin(u * Math.PI);
    drawNebula(far, Math.sin(u * Math.PI * 2) * 26 - 30, Math.cos(u * Math.PI * 2) * 14 - 20, camera, 0.92 * energy);

    // 两团更明确的星云核心：冷青在左上，暖金在右下，给画面定调
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const coolCore = ctx.createRadialGradient(430, 300, 20, 430, 300, 760);
    coolCore.addColorStop(0, `rgba(56, 158, 172, ${0.11 * energy})`);
    coolCore.addColorStop(0.42, `rgba(38, 104, 140, ${0.055 * energy})`);
    coolCore.addColorStop(1, 'rgba(38, 104, 140, 0)');
    ctx.fillStyle = coolCore;
    ctx.fillRect(0, 0, 1300, 1080);
    const warmCore = ctx.createRadialGradient(1560, 720, 20, 1560, 720, 680);
    warmCore.addColorStop(0, `rgba(196, 128, 72, ${0.075 * energy})`);
    warmCore.addColorStop(0.45, `rgba(142, 82, 52, ${0.038 * energy})`);
    warmCore.addColorStop(1, 'rgba(142, 82, 52, 0)');
    ctx.fillStyle = warmCore;
    ctx.fillRect(880, 0, 1040, 1080);
    ctx.restore();

    drawStars(starsFar, u, 10, 0.55 * energy);

    drawNebula(mid, Math.sin(u * Math.PI * 2 + 1.2) * 40, Math.cos(u * Math.PI * 2 + 0.6) * 22, camera, 0.78 * energy);
    drawStars(starsMid, u, 18, 0.75 * energy);
    drawDust(dust, u, 0.72 * energy);

    if (rim) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const tglow = ctx.createRadialGradient(rim.x - rim.r * 0.22, rim.y - rim.r * 0.28, rim.r * 0.05, rim.x, rim.y, rim.r * 1.55);
      tglow.addColorStop(0, 'rgba(120, 235, 214, 0.2)');
      tglow.addColorStop(0.45, 'rgba(80, 190, 190, 0.07)');
      tglow.addColorStop(1, 'rgba(80, 190, 190, 0)');
      ctx.fillStyle = tglow;
      ctx.fillRect(rim.x - rim.r * 1.8, rim.y - rim.r * 1.8, rim.r * 3.6, rim.r * 3.6);
      const aglow = ctx.createRadialGradient(rim.x + rim.r * 0.46, rim.y + rim.r * 0.34, rim.r * 0.04, rim.x + rim.r * 0.4, rim.y + rim.r * 0.3, rim.r * 1.1);
      aglow.addColorStop(0, 'rgba(240, 201, 143, 0.16)');
      aglow.addColorStop(0.55, 'rgba(240, 160, 90, 0.05)');
      aglow.addColorStop(1, 'rgba(240, 160, 90, 0)');
      ctx.fillStyle = aglow;
      ctx.fillRect(rim.x - rim.r, rim.y - rim.r, rim.r * 2.4, rim.r * 2.4);
      ctx.restore();
    }

    drawNebula(near, Math.sin(u * Math.PI * 2 + 2.4) * 58, Math.cos(u * Math.PI * 2 + 1.1) * 30, camera, 0.62 * energy);
    drawStars(starsNear, u, 30, 0.9 * energy);
    drawDust(bokeh, u, 1.0 * energy);

    // 体积光：放在星云与尘埃之后，光柱才不会被半透明云层吃掉
    const breathe = 0.72 + 0.28 * Math.sin(u * Math.PI * 4);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    beam(beamTeal, 370, -180, 1280, 660, 1.0 * energy * breathe, 240);
    beam(beamAmber, 980, -220, 1360, 500, 0.78 * energy * breathe, 150);
    beam(beamBlue, 1520, -240, 1320, 380, 0.62 * energy * breathe, -100);
    const core = ctx.createRadialGradient(390, -40, 0, 390, -40, 520);
    core.addColorStop(0, `rgba(150, 235, 235, ${0.18 * energy})`);
    core.addColorStop(0.35, `rgba(90, 190, 200, ${0.06 * energy})`);
    core.addColorStop(1, 'rgba(90, 190, 200, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, 1000, 700);
    ctx.restore();

    // 前景掠过的细粒子：让分层更明显
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 14; i += 1) {
      const p = (i * 0.137 + u * 2) % 1;
      const x = ((i * 347 + u * (W + 200) * 2) % (W + 200)) - 100;
      const y = ((i * 197 + u * (H + 160)) % (H + 160)) - 80;
      const alpha = (0.06 + 0.05 * Math.sin((u * 4 + i) * Math.PI * 2)) * energy * (0.6 + 0.4 * wave01(p, 1));
      ctx.fillStyle = `rgba(220, 244, 240, ${alpha})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.9 + (i % 3) * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 胶片颗粒：确定性地平移，避免死点
    ctx.save();
    ctx.globalAlpha = 0.055;
    ctx.translate((frame * 17) % 256, (frame * 29) % 256);
    ctx.fillStyle = grainPattern;
    ctx.fillRect(-256, -256, W + 512, H + 512);
    ctx.restore();
  }

  return { draw, stats: last };
}
