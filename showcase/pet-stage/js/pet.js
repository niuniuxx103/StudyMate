/**
 * 星球桌宠「墨墨」：Canvas2D 伪 3D。
 * 结构：aura → 轨道后半 → 粒子尾迹 → 球体 → 双眼/嘴 → 轮廓光 → 轨道前半 → 卫星。
 * 骨骼接口：draw 前把每帧姿态写进 rig，最后叠加外部 pose 覆盖；
 * 接 GLB / 真正的骨骼动画时，只要保持同一组 bone 名称即可。
 */
import { clamp, mulberry32, pulse, wave } from './timeline.js';

const SIZE = 1000;
const R = 250;

const BONES = ['root', 'body', 'eyeL', 'eyeR', 'mouth', 'ringA', 'ringB', 'tail'];

function insideCircle(random) {
  const angle = random() * Math.PI * 2;
  const radius = Math.sqrt(random()) * 0.92;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, phase: random() };
}

function buildStars(seed, count) {
  const random = mulberry32(seed);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    const p = insideCircle(random);
    items.push({
      x: p.x,
      y: p.y,
      size: 0.8 + Math.pow(random(), 2) * 3.4,
      phase: random(),
      warm: random() < 0.4,
      bright: random() < 0.16
    });
  }
  return items;
}

function buildTrail(seed, count) {
  const random = mulberry32(seed);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({
      phase: random(),
      life: 1.4 + random() * 1.4,
      angle: 2.18 + (random() - 0.5) * 0.64,
      speed: 0.25 + random() * 1.15,
      size: 2 + Math.pow(random(), 1.5) * 8,
      warm: random() < 0.45,
      swirl: (random() - 0.5) * 0.5
    });
  }
  return items;
}

function buildOrbitDust(seed, count) {
  const random = mulberry32(seed);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({
      ring: random() < 0.5 ? 0 : 1,
      angle: random() * Math.PI * 2,
      speed: 0.09 + random() * 0.2,
      size: 1 + random() * 2.6,
      alpha: 0.2 + random() * 0.5
    });
  }
  return items;
}

export function createPet(canvas, options = {}) {
  const ctx = canvas.getContext('2d');
  const stars = buildStars(options.seed ?? 0x9e01, 128);
  const trail = buildTrail((options.seed ?? 0x9e01) + 7, options.trailCount ?? 46);
  const orbitDust = buildOrbitDust((options.seed ?? 0x9e01) + 13, 32);
  const overrides = Object.create(null);
  let last = null;

  const baseRig = {
    root: { x: 0, y: 0, rot: 0, scale: 1 },
    body: { x: 0, y: 0, rot: 0, scale: 1 },
    eyeL: { x: -0.295 * R, y: -0.055 * R, sx: 1, sy: 1 },
    eyeR: { x: 0.295 * R, y: -0.055 * R, sx: 1, sy: 1 },
    mouth: { x: 0, y: 0.2 * R, sx: 1, sy: 1 },
    ringA: { rot: -0.3, rx: 1.56 * R, ry: 0.46 * R, alpha: 0.85 },
    ringB: { rot: 0.34, rx: 1.28 * R, ry: 0.36 * R, alpha: 0.5 },
    tail: { angle: 2.2, strength: 1, alpha: 0.9 }
  };

  function rigState() {
    const state = {};
    for (const name of BONES) {
      state[name] = { ...baseRig[name], ...(overrides[name] || {}) };
    }
    return state;
  }

  function setBone(name, patch) {
    if (!BONES.includes(name)) throw new Error(`unknown bone: ${name}`);
    overrides[name] = { ...(overrides[name] || {}), ...patch };
  }

  function resetBone(name) {
    if (name) delete overrides[name];
    else for (const key of BONES) delete overrides[key];
  }

  function ringPoint(ring, angle) {
    const cos = Math.cos(ring.rot);
    const sin = Math.sin(ring.rot);
    const x = Math.cos(angle) * ring.rx;
    const y = Math.sin(angle) * ring.ry;
    return { x: x * cos - y * sin, y: x * sin + y * cos, depth: Math.sin(angle) };
  }

  function drawRing(ring, front, u) {
    ctx.save();
    ctx.translate(0, R * 0.055);
    ctx.rotate(ring.rot);
    const gradient = ctx.createLinearGradient(-ring.rx, 0, ring.rx, 0);
    gradient.addColorStop(0, `rgba(126, 232, 218, ${ring.alpha})`);
    gradient.addColorStop(0.45, `rgba(196, 240, 236, ${ring.alpha * 0.65})`);
    gradient.addColorStop(1, `rgba(240, 201, 143, ${ring.alpha})`);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = front ? 4.2 : 2.5;
    ctx.shadowColor = front ? 'rgba(150, 235, 225, 0.5)' : 'rgba(150, 235, 225, 0.28)';
    ctx.shadowBlur = front ? 18 : 10;
    ctx.beginPath();
    ctx.ellipse(0, 0, ring.rx, ring.ry, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
    ctx.stroke();

    // 轨道上的流动刻度：用 dash 偏移表现转动，不改变整体几何
    ctx.shadowBlur = 12;
    ctx.lineWidth = front ? 1.6 : 1.1;
    ctx.setLineDash([2.5, 22]);
    ctx.lineDashOffset = -(u * 6 * 24.5 + (front ? 0 : 12));
    ctx.strokeStyle = `rgba(240, 201, 143, ${ring.alpha * 0.75})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, ring.rx, ring.ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 轨道流光：一段沿椭圆移动的高光（剪影模式不画，避免在暗球上像划痕）
    if (front && ring.alpha > 0.6) {
      const head = u * Math.PI * 2 + (ring.rot > 0 ? 1.2 : 2.8);
      const sweep = ctx.createLinearGradient(-ring.rx, 0, ring.rx, 0);
      sweep.addColorStop(0, 'rgba(255, 248, 226, 0.02)');
      sweep.addColorStop(0.5, 'rgba(255, 248, 226, 0.42)');
      sweep.addColorStop(1, 'rgba(255, 248, 226, 0.02)');
      ctx.strokeStyle = sweep;
      ctx.lineWidth = 3.6;
      ctx.shadowColor = 'rgba(255, 240, 205, 0.55)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.ellipse(0, 0, ring.rx, ring.ry, 0, head, head + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawAura(t, energy, silhouette) {
    const breathe = 1 + 0.045 * wave(t, 7);
    const radius = R * 1.85 * breathe;
    const glow = ctx.createRadialGradient(0, 0, R * 0.5, 0, 0, radius);
    glow.addColorStop(0, `rgba(120, 235, 220, ${0.17 * energy * (silhouette ? 0.5 : 1)})`);
    glow.addColorStop(0.36, `rgba(70, 170, 180, ${0.075 * energy})`);
    glow.addColorStop(0.7, `rgba(240, 201, 143, ${0.035 * energy})`);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();

    // 底部墨水投影
    ctx.save();
    ctx.translate(0, R * 1.06);
    ctx.scale(1, 0.22);
    const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.15);
    shadow.addColorStop(0, 'rgba(0, 8, 12, 0.6)');
    shadow.addColorStop(0.55, 'rgba(0, 8, 12, 0.26)');
    shadow.addColorStop(1, 'rgba(0, 8, 12, 0)');
    ctx.fillStyle = shadow;
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawTrail(t, rig, energy, amount, period) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const tail = rig.tail;
    const cycle = (t / period) % 1;
    // 尾迹底雾：沿尾迹方向铺一层很淡的彗尾
    ctx.save();
    ctx.rotate(tail.angle);
    const haze = ctx.createLinearGradient(R * 0.6, 0, R * 2.5, 0);
    haze.addColorStop(0, `rgba(120, 230, 216, ${0.12 * amount * energy})`);
    haze.addColorStop(0.35, `rgba(120, 230, 216, ${0.045 * amount * energy})`);
    haze.addColorStop(1, 'rgba(120, 230, 216, 0)');
    ctx.fillStyle = haze;
    ctx.beginPath();
    ctx.ellipse(R * 1.45, 0, R * 1.1, R * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    for (const item of trail) {
      const age = ((cycle + item.phase) % 1) * item.life;
      const lifeT = age / item.life;
      const angle = tail.angle + item.swirl * lifeT;
      const distance = R * 0.7 + age * 250 * item.speed;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance + lifeT * 34;
      const alpha = (1 - lifeT) * 0.72 * amount * energy * tail.alpha;
      const color = item.warm ? '240, 201, 143' : '128, 232, 220';
      const radius = item.size * (0.6 + lifeT * 0.9);
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius * 3.8);
      gradient.addColorStop(0, `rgba(${color}, ${alpha})`);
      gradient.addColorStop(0.35, `rgba(${color}, ${alpha * 0.4})`);
      gradient.addColorStop(1, `rgba(${color}, 0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, radius * 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(${color}, ${alpha * 0.95})`;
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.32, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawCurl(t, rig, silhouette) {
    const breathe = 1 + 0.012 * wave(t, 3.5);
    ctx.save();
    ctx.translate(rig.body.x, rig.body.y);
    ctx.rotate(rig.body.rot);
    ctx.scale(rig.body.scale, rig.body.scale);
    ctx.translate(70, -R * 0.9);
    ctx.rotate(-0.16 + 0.03 * wave(t, 7));
    ctx.scale(breathe, breathe);
    const gradient = ctx.createLinearGradient(-20, 40, 80, -130);
    gradient.addColorStop(0, silhouette ? 'rgba(8, 20, 26, 0.95)' : 'rgba(14, 46, 58, 0.95)');
    gradient.addColorStop(0.55, silhouette ? 'rgba(4, 12, 16, 0.9)' : 'rgba(8, 28, 38, 0.92)');
    gradient.addColorStop(1, 'rgba(3, 10, 14, 0.1)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(-26, 50);
    ctx.bezierCurveTo(-14, -6, 26, -70, 74, -96);
    ctx.bezierCurveTo(108, -114, 130, -92, 120, -72);
    ctx.bezierCurveTo(112, -57, 96, -56, 94, -70);
    ctx.bezierCurveTo(104, -78, 100, -92, 86, -94);
    ctx.bezierCurveTo(60, -98, 26, -58, 16, -2);
    ctx.bezierCurveTo(12, 20, 2, 44, -26, 50);
    ctx.closePath();
    ctx.fill();
    if (!silhouette) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(150, 235, 225, 0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(6, -34);
      ctx.bezierCurveTo(18, -78, 52, -92, 88, -90);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawBody(t, rig, energy, silhouette, mood) {
    ctx.save();
    ctx.translate(rig.body.x, rig.body.y);
    ctx.rotate(rig.body.rot);
    ctx.scale(rig.body.scale, rig.body.scale);

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.clip();

    if (silhouette) {
      ctx.fillStyle = '#02070c';
      ctx.fillRect(-R, -R, R * 2, R * 2);
    } else {
      const base = ctx.createRadialGradient(-R * 0.42, -R * 0.52, R * 0.08, R * 0.18, R * 0.24, R * 1.32);
      base.addColorStop(0, '#2f7d83');
      base.addColorStop(0.26, '#17505d');
      base.addColorStop(0.56, '#0a2733');
      base.addColorStop(0.82, '#05141c');
      base.addColorStop(1, '#020a10');
      ctx.fillStyle = base;
      ctx.fillRect(-R, -R, R * 2, R * 2);

      // 体内星系带
      ctx.save();
      ctx.rotate(-0.5);
      const band = ctx.createLinearGradient(-R, 0, R, 0);
      band.addColorStop(0, 'rgba(120, 220, 216, 0)');
      band.addColorStop(0.4, 'rgba(120, 220, 216, 0.07)');
      band.addColorStop(0.62, 'rgba(240, 201, 143, 0.06)');
      band.addColorStop(1, 'rgba(240, 201, 143, 0)');
      ctx.fillStyle = band;
      ctx.beginPath();
      ctx.ellipse(0, 20, R * 1.1, R * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 体内星点
      for (const star of stars) {
        const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((t * 0.5 + star.phase) * Math.PI * 2));
        const x = star.x * R;
        const y = star.y * R;
        const alpha = twinkle * (star.bright ? 0.85 : 0.42);
        const color = star.warm ? '240, 201, 143' : '198, 238, 238';
        ctx.fillStyle = `rgba(${color}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(x, y, star.size * (star.bright ? 1.8 : 1), 0, Math.PI * 2);
        ctx.fill();
        if (star.bright) {
          ctx.strokeStyle = `rgba(${color}, ${alpha * 0.35})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x - 9, y);
          ctx.lineTo(x + 9, y);
          ctx.moveTo(x, y - 9);
          ctx.lineTo(x, y + 9);
          ctx.stroke();
        }
      }

      // 墨色漩涡
      for (let i = 0; i < 4; i += 1) {
        ctx.strokeStyle = `rgba(120, 210, 210, ${0.035 + i * 0.012})`;
        ctx.lineWidth = 10 - i * 1.6;
        ctx.beginPath();
        ctx.ellipse(0, 20, R * (0.92 - i * 0.14), R * (0.3 - i * 0.04), -0.6 + i * 0.08, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 暗面
      const terminator = ctx.createRadialGradient(R * 0.55, R * 0.5, R * 0.1, R * 0.35, R * 0.35, R * 1.3);
      terminator.addColorStop(0, 'rgba(0, 4, 8, 0.66)');
      terminator.addColorStop(0.5, 'rgba(0, 4, 8, 0.26)');
      terminator.addColorStop(1, 'rgba(0, 4, 8, 0)');
      ctx.fillStyle = terminator;
      ctx.fillRect(-R, -R, R * 2, R * 2);

      // 玻璃高光
      ctx.save();
      ctx.translate(-R * 0.34, -R * 0.44);
      ctx.rotate(-0.48);
      const gloss = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.52);
      gloss.addColorStop(0, 'rgba(235, 252, 250, 0.18)');
      gloss.addColorStop(0.48, 'rgba(210, 246, 244, 0.055)');
      gloss.addColorStop(1, 'rgba(210, 246, 244, 0)');
      ctx.fillStyle = gloss;
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 0.52, R * 0.27, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 小镜面高光
      const spec = ctx.createRadialGradient(-R * 0.5, -R * 0.56, 0, -R * 0.5, -R * 0.56, R * 0.12);
      spec.addColorStop(0, 'rgba(255, 255, 255, 0.6)');
      spec.addColorStop(0.35, 'rgba(255, 255, 255, 0.18)');
      spec.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = spec;
      ctx.beginPath();
      ctx.arc(-R * 0.5, -R * 0.56, R * 0.12, 0, Math.PI * 2);
      ctx.fill();
    }

    // 内缘反射光：底部暖橙
    if (!silhouette) {
      const bounce = ctx.createRadialGradient(0, R * 0.72, 0, 0, R * 0.6, R * 0.9);
      bounce.addColorStop(0, 'rgba(240, 190, 120, 0.12)');
      bounce.addColorStop(0.55, 'rgba(240, 190, 120, 0.035)');
      bounce.addColorStop(1, 'rgba(240, 190, 120, 0)');
      ctx.fillStyle = bounce;
      ctx.fillRect(-R, -R, R * 2, R * 2);
    }
    ctx.restore();

    // 外轮廓：冷青 + 暖金双色 rim
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, R - 1.5, 0, Math.PI * 2);
    const rim = ctx.createLinearGradient(-R, -R, R, R);
    rim.addColorStop(0, `rgba(160, 248, 232, ${silhouette ? 0.95 : 0.72})`);
    rim.addColorStop(0.36, `rgba(120, 220, 214, ${silhouette ? 0.65 : 0.32})`);
    rim.addColorStop(0.62, 'rgba(120, 220, 214, 0.05)');
    rim.addColorStop(1, `rgba(240, 201, 143, ${silhouette ? 0.9 : 0.6})`);
    ctx.strokeStyle = rim;
    ctx.lineWidth = silhouette ? 5 : 3.4;
    ctx.shadowColor = silhouette ? 'rgba(140, 240, 224, 0.55)' : 'rgba(120, 220, 210, 0.45)';
    ctx.shadowBlur = silhouette ? 30 : 16;
    ctx.stroke();
    ctx.restore();

    // 双色轮廓光：左边冷青、右下暖金，各压一段更亮的弧
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(180, 252, 238, ${silhouette ? 0.95 : 0.66})`;
    ctx.lineWidth = silhouette ? 6 : 4.4;
    ctx.shadowColor = 'rgba(150, 245, 228, 0.75)';
    ctx.shadowBlur = silhouette ? 34 : 20;
    ctx.beginPath();
    ctx.arc(0, 0, R - 3, Math.PI * 1.07, Math.PI * 1.56);
    ctx.stroke();
    ctx.strokeStyle = `rgba(255, 216, 158, ${silhouette ? 0.9 : 0.55})`;
    ctx.shadowColor = 'rgba(240, 190, 120, 0.65)';
    ctx.beginPath();
    ctx.arc(0, 0, R - 3, Math.PI * 0.12, Math.PI * 0.46);
    ctx.stroke();
    ctx.restore();

    if (!silhouette) {
      drawFace(t, rig, energy, mood);
    }
    ctx.restore();
  }

  function drawFace(t, rig, energy, mood) {
    const blink = last?.blink ?? 0;
    const gazeX = last?.gazeX ?? 0;
    const gazeY = last?.gazeY ?? 0;
    const thinking = mood === 'thinking';
    const happy = mood === 'happy';
    const paused = mood === 'paused';

    for (const key of ['eyeL', 'eyeR']) {
      const eye = rig[key];
      const side = key === 'eyeL' ? -1 : 1;
      const openness = clamp(1 - blink * 0.96) * (happy ? 0.72 : 1) * (paused ? 0.66 : 1);
      ctx.save();
      ctx.translate(rig.body.x + eye.x, rig.body.y + eye.y);
      ctx.rotate(rig.body.rot);
      ctx.scale(rig.body.scale * eye.sx, rig.body.scale * eye.sy * openness);

      // 眼窝
      ctx.fillStyle = 'rgba(2, 10, 13, 0.62)';
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 0.145, R * 0.176, 0, 0, Math.PI * 2);
      ctx.fill();

      // 琥珀虹膜
      const iris = ctx.createRadialGradient(-10, -16, 4, 0, 0, R * 0.16);
      iris.addColorStop(0, '#fff3d3');
      iris.addColorStop(0.3, '#f6d79a');
      iris.addColorStop(0.66, '#d8a052');
      iris.addColorStop(1, '#8d5a24');
      ctx.fillStyle = iris;
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 0.116, R * 0.15, 0, 0, Math.PI * 2);
      ctx.fill();

      // 瞳孔 + 视线
      ctx.fillStyle = 'rgba(8, 10, 9, 0.94)';
      ctx.beginPath();
      ctx.ellipse(gazeX * 8, gazeY * 10, R * 0.056, R * 0.092, 0, 0, Math.PI * 2);
      ctx.fill();

      // 高光
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(-R * 0.03 + gazeX * 5, -R * 0.055 + gazeY * 6, R * 0.018, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 246, 220, 0.55)';
      ctx.beginPath();
      ctx.arc(R * 0.03 + gazeX * 5, R * 0.035 + gazeY * 6, R * 0.009, 0, Math.PI * 2);
      ctx.fill();

      // 眨眼时压一条眼睑
      if (openness < 0.18) {
        ctx.strokeStyle = 'rgba(3, 12, 15, 0.9)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-R * 0.1, 0);
        ctx.quadraticCurveTo(0, R * 0.03 * side, R * 0.1, 0);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 嘴：小圆弧，思考时偏一侧
    const mouth = rig.mouth;
    ctx.save();
    ctx.translate(rig.body.x + mouth.x + (thinking ? 10 : 0), rig.body.y + mouth.y);
    ctx.rotate(rig.body.rot);
    ctx.scale(rig.body.scale, rig.body.scale);
    const smile = happy ? 1.5 : 1;
    ctx.strokeStyle = 'rgba(6, 18, 20, 0.82)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-R * 0.07 * smile, 0);
    ctx.quadraticCurveTo(0, R * 0.055 * smile, R * 0.07 * smile, 0);
    ctx.stroke();
    ctx.restore();

    // 轨道光晕扫过眼睛时的暖色反光
    if (energy > 0.7) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const glint = ctx.createRadialGradient(
        rig.body.x - R * 0.1,
        rig.body.y - R * 0.15,
        0,
        rig.body.x - R * 0.1,
        rig.body.y - R * 0.15,
        R * 0.5
      );
      glint.addColorStop(0, `rgba(240, 201, 143, ${0.06 * energy})`);
      glint.addColorStop(1, 'rgba(240, 201, 143, 0)');
      ctx.fillStyle = glint;
      ctx.fillRect(-R, -R, R * 2, R * 2);
      ctx.restore();
    }
  }

  function drawOrbitDust(u, rig, energy, silhouette) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const item of orbitDust) {
      const ring = item.ring === 0 ? rig.ringA : rig.ringB;
      const turns = item.ring === 0 ? 1 : -1;
      const angle = item.angle + u * Math.PI * 2 * turns;
      const point = ringPoint(ring, angle);
      if (point.depth < 0) continue;
      const alpha = item.alpha * energy * (silhouette ? 0.5 : 1) * ring.alpha;
      const color = item.ring === 0 ? '240, 201, 143' : '135, 235, 224';
      ctx.fillStyle = `rgba(${color}, ${alpha})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, item.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawMoons(u, rig, energy, silhouette) {
    const moons = [
      { ring: rig.ringA, turns: 2, phase: 0.4, size: 9, color: '240, 201, 143' },
      { ring: rig.ringB, turns: -1, phase: 2.2, size: 6, color: '135, 235, 224' }
    ];
    for (const moon of moons) {
      const angle = moon.phase + u * Math.PI * 2 * moon.turns;
      const point = ringPoint(moon.ring, angle);
      const front = point.depth > 0;
      ctx.save();
      ctx.globalAlpha = (front ? 1 : 0.42) * (silhouette ? 0.6 : 1);
      const glow = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, moon.size * 4);
      glow.addColorStop(0, `rgba(${moon.color}, ${0.9 * energy})`);
      glow.addColorStop(0.28, `rgba(${moon.color}, ${0.3 * energy})`);
      glow.addColorStop(1, `rgba(${moon.color}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(point.x, point.y, moon.size * 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = front ? '#fff2d2' : '#0a222a';
      ctx.beginPath();
      ctx.arc(point.x, point.y, moon.size * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function draw(t, opts = {}) {
    if (last?.t === t && last?.key === opts.key) return;
    const scale = canvas.width / SIZE;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);

    const period = opts.period ?? 14;
    const u = (t / period) % 1;
    const mood = opts.mood ?? 'idle';
    const silhouette = Boolean(opts.silhouette);
    const energy = opts.energy ?? 1;
    const amount = opts.trail ?? 1;
    const floatAmp = opts.floatAmp ?? 10;
    const floatX = Math.sin((t / period) * Math.PI * 2) * floatAmp * 1.5;
    const floatY = Math.sin((t / period) * Math.PI * 4 + 0.6) * floatAmp;
    const rot = Math.sin((t / period) * Math.PI * 2 + 0.4) * 0.026;
    const breathe = 1 + Math.sin((t / period) * Math.PI * 4) * 0.009;

    const blinkTimes = opts.blinkTimes ?? [];
    let blink = 0;
    for (const at of blinkTimes) blink = Math.max(blink, pulse(t, at, 0.16));

    const gazeX = opts.gazeX ?? Math.sin((t / period) * Math.PI * 2) * 0.55;
    const gazeY = opts.gazeY ?? Math.cos((t / period) * Math.PI * 2 + 1) * 0.3;

    baseRig.root = { x: 0, y: 0, rot: 0, scale: 1 };
    baseRig.body = { x: floatX, y: floatY, rot, scale: breathe };
    baseRig.eyeL = { x: -0.295 * R, y: -0.055 * R, sx: 1, sy: 1 };
    baseRig.eyeR = { x: 0.295 * R, y: -0.055 * R, sx: 1, sy: 1 };
    baseRig.mouth = { x: 0, y: 0.2 * R, sx: 1, sy: 1 };
    baseRig.ringA = {
      rot: -0.3 + 0.035 * Math.sin(u * Math.PI * 2),
      rx: 1.56 * R,
      ry: 0.46 * R,
      alpha: 0.85 * (silhouette ? 0.6 : 1)
    };
    baseRig.ringB = {
      rot: 0.34 - 0.03 * Math.sin(u * Math.PI * 2),
      rx: 1.28 * R,
      ry: 0.36 * R,
      alpha: 0.5 * (silhouette ? 0.6 : 1)
    };
    baseRig.tail = { angle: 2.2, strength: 1, alpha: 0.9 };

    const rig = rigState();
    last = { t, key: opts.key, blink, gazeX, gazeY };

    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.scale(opts.petScale ?? 1, opts.petScale ?? 1);

    drawAura(t, energy, silhouette);
    drawRing(rig.ringA, false, u);
    drawRing(rig.ringB, false, u);
    drawOrbitDust(u, rig, energy, silhouette);
    drawTrail(t, rig, energy, amount, period);
    drawCurl(t, rig, silhouette);
    drawBody(t, rig, energy, silhouette, mood);
    if (!silhouette) {
      drawRing(rig.ringA, true, u);
      drawRing(rig.ringB, true, u);
    }
    drawMoons(u, rig, energy, silhouette);
    ctx.restore();
  }

  return {
    draw,
    rig: {
      bones: BONES.slice(),
      set: setBone,
      reset: resetBone,
      get: () => rigState(),
      describe: () => ({ bones: BONES.slice(), note: '外部 GLB/骨骼动画可复用同一组 bone 名称与 pose 覆盖' })
    }
  };
}
