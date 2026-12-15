/* 墨墨 · 星球桌宠（Canvas2D）
 * 造型依据 apps/desktop/resources/brand/momo/avatar-q-256.png 与 moling/fallback.ts：
 * 墨滴身体、金色杏仁眼、青色侧鳍、S 形墨尾、随身小书。
 * 所有动画由传入时间 t 推导；骨骼先留接口：rig.bones / setPose。 */
(function () {
  const SIZE = 1000;
  const R = 232;
  const CX = 500;
  const CY = 512;
  const TAU = Math.PI * 2;

  const BLINKS = [3.15, 6.35, 9.55, 12.35];

  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function ease(t) {
    return t * t * (3 - 2 * t);
  }

  function blinkAt(t) {
    for (const b of BLINKS) {
      const u = (t - b) / 0.19;
      if (u > 0 && u < 1) return Math.sin(Math.PI * u);
    }
    return 0;
  }

  function bezier(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
    };
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function create(canvas) {
    const ctx = canvas.getContext('2d');
    canvas.width = 720;
    canvas.height = 720;
    const poseOverrides = new Map();

    function glowSprite(r, g, b) {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const x = c.getContext('2d');
      const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, `rgba(${r},${g},${b},1)`);
      gr.addColorStop(0.32, `rgba(${r},${g},${b},0.5)`);
      gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
      x.fillStyle = gr;
      x.fillRect(0, 0, 64, 64);
      return c;
    }

    const sprites = {
      gold: glowSprite(240, 201, 143),
      cyan: glowSprite(159, 224, 228),
      white: glowSprite(255, 243, 208),
      mint: glowSprite(200, 233, 107)
    };
    const rig = {
      bones: {},
      names: [
        'root',
        'body',
        'head',
        'eyeL',
        'eyeR',
        'finL',
        'tailBase',
        'tailMid',
        'tailTip',
        'book'
      ],
      setPose(name, patch) {
        if (!name) return;
        const prev = poseOverrides.get(name) || {};
        poseOverrides.set(name, Object.assign({}, prev, patch));
      },
      clearPose(name) {
        if (name) poseOverrides.delete(name);
        else poseOverrides.clear();
      }
    };

    function compute(t, opts) {
      const bob = Math.sin(t * 1.05) * 9 + Math.sin(t * 0.37 + 1.1) * 4;
      const tilt = Math.sin(t * 0.47 + 0.4) * 0.018 + Math.sin(t * 1.6) * 0.004;
      const breath = 1 + Math.sin(t * 1.75) * 0.012;
      const sway = Math.sin(t * 0.95) * 0.045 + Math.sin(t * 0.41 + 2.2) * 0.02;
      const gaze = opts.gaze || [0, 0];
      const blink = opts.blink == null ? blinkAt(t) : opts.blink;

      const bones = {
        root: { x: 0, y: bob, rot: tilt, scale: breath },
        body: { x: 0, y: 0, rot: tilt * 0.55, scale: breath },
        head: { x: 0, y: -R * 0.06, rot: tilt * 0.25, scale: 1 },
        eyeL: { x: -R * 0.335 + gaze[0] * 7, y: -R * 0.115 + gaze[1] * 6, rot: 0, scale: 1 },
        eyeR: { x: R * 0.305 + gaze[0] * 7, y: -R * 0.095 + gaze[1] * 6, rot: 0, scale: 1 },
        finL: { x: -R * 0.92, y: R * 0.2, rot: Math.sin(t * 1.4) * 0.06, scale: 1 },
        tailBase: { x: R * 0.16, y: -R * 0.84, rot: sway, scale: 1 },
        tailMid: { x: R * 0.66, y: -R * 1.22, rot: sway * 1.5, scale: 1 },
        tailTip: { x: R * 1.0, y: -R * 1.78, rot: sway * 2.1, scale: 1 },
        book: { x: R * 0.47, y: R * 0.58, rot: -0.1 + Math.sin(t * 1.05 + 0.8) * 0.012, scale: 1 }
      };

      for (const [name, patch] of poseOverrides) {
        if (!bones[name]) continue;
        bones[name] = Object.assign({}, bones[name], patch);
      }

      return { t, bob, tilt, breath, sway, gaze, blink, bones };
    }

    function tailPoints(P) {
      const b = P.bones;
      const p0 = { x: b.tailBase.x, y: b.tailBase.y };
      const p1 = { x: R * 0.78 + Math.sin(P.t * 0.9) * 14, y: -R * 1.02 + Math.cos(P.t * 0.9) * 8 };
      const p2 = { x: R * 0.18 + Math.sin(P.t * 0.9 + 0.8) * 22, y: -R * 1.48 + Math.cos(P.t * 0.73) * 10 };
      const p3 = { x: b.tailTip.x, y: b.tailTip.y };
      const p4 = { x: R * 1.02, y: -R * 1.78 };
      return { p0, p1, p2, p3, p4 };
    }

    function tipAt(t) {
      const bob = Math.sin(t * 1.05) * 9 + Math.sin(t * 0.37 + 1.1) * 4;
      const x = R * 1.02 + Math.sin(t * 1.05 + 1.3) * 14;
      const y = -R * 1.78 + Math.cos(t * 0.73) * 8;
      return { x, y: y + bob };
    }

    function drawTail(ctx, P) {
      const { p0, p1, p2, p3, p4 } = tailPoints(P);
      const N = 36;
      const pts = [];
      const left = [];
      const right = [];
      for (let i = 0; i <= N; i += 1) {
        const q = i / N;
        const pt = bezier(p0, p1, p2, p3, q);
        const nb = bezier(p0, p1, p2, p3, Math.min(1, q + 0.02));
        const na = bezier(p0, p1, p2, p3, Math.max(0, q - 0.02));
        let dx = nb.x - na.x;
        let dy = nb.y - na.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const half = R * 0.118 * Math.pow(1 - q, 1.15) + 1.4;
        pts.push(pt);
        left.push({ x: pt.x - dy * half, y: pt.y + dx * half });
        right.push({ x: pt.x + dy * half, y: pt.y - dx * half });
      }

      ctx.save();
      ctx.shadowColor = 'rgba(30, 90, 96, 0.5)';
      ctx.shadowBlur = 20;
      const g = ctx.createLinearGradient(p0.x, p0.y, p4.x, p4.y);
      g.addColorStop(0, 'rgba(20, 62, 74, 0.99)');
      g.addColorStop(0.55, 'rgba(13, 42, 54, 0.99)');
      g.addColorStop(1, 'rgba(8, 26, 36, 0.98)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(left[0].x, left[0].y);
      for (let i = 1; i <= N; i += 1) ctx.lineTo(left[i].x, left[i].y);
      for (let i = N; i >= 0; i -= 1) ctx.lineTo(right[i].x, right[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // 左上缘反光（沿 ribbon 左边界单次描边）
      ctx.save();
      ctx.strokeStyle = 'rgba(150, 225, 220, 0.4)';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(120, 220, 225, 0.35)';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.moveTo(left[0].x, left[0].y);
      for (let i = 1; i <= N; i += 1) ctx.lineTo(left[i].x, left[i].y);
      ctx.stroke();
      ctx.restore();

      // 尾巴末端的小卷，收到笔锋
      ctx.save();
      ctx.shadowColor = 'rgba(30, 90, 96, 0.4)';
      ctx.shadowBlur = 10;
      ctx.strokeStyle = 'rgba(26, 82, 92, 0.95)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      const c1 = { x: p3.x + R * 0.14, y: p3.y - R * 0.16 };
      const c2 = { x: p4.x + R * 0.02, y: p4.y - R * 0.22 };
      const c3 = { x: p4.x - R * 0.14, y: p4.y - R * 0.02 };
      ctx.moveTo(p4.x, p4.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, c3.x, c3.y);
      ctx.stroke();
      ctx.restore();
    }

    function drawFin(ctx, P) {
      const b = P.bones.finL;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      const grad = ctx.createLinearGradient(-R * 0.3, -R * 0.24, R * 0.1, R * 0.2);
      grad.addColorStop(0, 'rgba(66, 130, 158, 0.95)');
      grad.addColorStop(0.55, 'rgba(30, 88, 116, 0.95)');
      grad.addColorStop(1, 'rgba(14, 48, 68, 0.9)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(R * 0.1, -R * 0.16);
      ctx.bezierCurveTo(-R * 0.16, -R * 0.28, -R * 0.36, -R * 0.02, -R * 0.3, R * 0.16);
      ctx.bezierCurveTo(-R * 0.26, R * 0.3, -R * 0.06, R * 0.3, R * 0.04, R * 0.18);
      ctx.bezierCurveTo(-R * 0.06, R * 0.02, 0, -R * 0.12, R * 0.1, -R * 0.16);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(140, 220, 230, 0.3)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-R * 0.02, -R * 0.1);
      ctx.quadraticCurveTo(-R * 0.23, 0, -R * 0.2, R * 0.17);
      ctx.stroke();
      ctx.restore();
    }

    function drawBody(ctx, P) {
      // 星球反光：下缘的青绿轮廓光
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const under = ctx.createRadialGradient(0, R * 0.86, 4, 0, R * 0.86, R * 0.92);
      under.addColorStop(0, 'rgba(120, 220, 225, 0.17)');
      under.addColorStop(0.55, 'rgba(120, 220, 225, 0.06)');
      under.addColorStop(1, 'rgba(120, 220, 225, 0)');
      ctx.fillStyle = under;
      ctx.beginPath();
      ctx.ellipse(0, R * 0.9, R * 1.08, R * 0.42, 0, 0, TAU);
      ctx.fill();
      ctx.restore();

      const grad = ctx.createRadialGradient(-R * 0.4, -R * 0.44, R * 0.06, 0, 0, R * 1.06);
      grad.addColorStop(0, '#1d4f61');
      grad.addColorStop(0.3, '#123646');
      grad.addColorStop(0.62, '#0a2130');
      grad.addColorStop(0.86, '#051018');
      grad.addColorStop(1, '#02080c');

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 34;
      ctx.shadowOffsetY = 16;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, R, R * 1.015, 0, 0, TAU);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(0, 0, R - 1, R * 1.015 - 1, 0, 0, TAU);
      ctx.clip();

      // 星尘表面
      for (let i = 0; i < 34; i += 1) {
        const a = hash(i + 1) * TAU;
        const r = Math.sqrt(hash(i + 9)) * R * 0.94;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r * 1.015;
        const tw = 0.45 + 0.55 * Math.sin(P.t * (0.8 + hash(i + 4)) + hash(i + 2) * TAU);
        const s = 0.8 + hash(i + 7) * 2.1;
        ctx.globalAlpha = (0.14 + hash(i + 5) * 0.5) * tw;
        ctx.fillStyle = i % 7 === 0 ? '#9fe0e4' : i % 3 === 0 ? '#f0c98f' : '#eef6f4';
        ctx.beginPath();
        ctx.arc(x, y, s, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 极淡的墨色流纹
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = '#3d7d86';
      ctx.lineWidth = R * 0.05;
      ctx.beginPath();
      ctx.ellipse(-R * 0.1, R * 0.14, R * 0.78, R * 0.42, -0.35, Math.PI * 0.1, Math.PI * 1.05);
      ctx.stroke();
      ctx.globalAlpha = 0.12;
      ctx.beginPath();
      ctx.ellipse(R * 0.12, -R * 0.05, R * 0.62, R * 0.3, 0.5, Math.PI * 0.2, Math.PI * 1.15);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 底部压暗
      const shade = ctx.createLinearGradient(0, R * 0.2, 0, R);
      shade.addColorStop(0, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = shade;
      ctx.fillRect(-R, R * 0.1, R * 2, R);

      ctx.restore();

      // 暖色高光 + 冷色边缘
      ctx.save();
      ctx.lineCap = 'round';
      const warm = ctx.createLinearGradient(-R * 0.8, -R * 0.9, -R * 0.1, -R * 0.2);
      warm.addColorStop(0, 'rgba(255, 236, 198, 0)');
      warm.addColorStop(0.45, 'rgba(255, 230, 180, 0.78)');
      warm.addColorStop(1, 'rgba(255, 220, 160, 0)');
      ctx.strokeStyle = warm;
      ctx.lineWidth = 4;
      ctx.shadowColor = 'rgba(240, 201, 143, 0.55)';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.ellipse(0, 0, R - 2, R * 1.015 - 2, 0, Math.PI * 1.04, Math.PI * 1.58);
      ctx.stroke();

      const cool = ctx.createLinearGradient(R * 0.2, R * 0.2, R * 0.9, R * 0.9);
      cool.addColorStop(0, 'rgba(120, 220, 225, 0)');
      cool.addColorStop(0.5, 'rgba(150, 230, 232, 0.7)');
      cool.addColorStop(1, 'rgba(90, 180, 190, 0)');
      ctx.strokeStyle = cool;
      ctx.lineWidth = 3.2;
      ctx.shadowColor = 'rgba(120, 220, 225, 0.45)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.ellipse(0, 0, R - 2, R * 1.015 - 2, 0, Math.PI * 0.06, Math.PI * 0.52);
      ctx.stroke();
      ctx.restore();

      // 高光
      ctx.save();
      const glint = ctx.createRadialGradient(-R * 0.42, -R * 0.46, 0, -R * 0.42, -R * 0.46, R * 0.33);
      glint.addColorStop(0, 'rgba(255, 248, 228, 0.33)');
      glint.addColorStop(0.4, 'rgba(255, 246, 220, 0.1)');
      glint.addColorStop(1, 'rgba(255, 246, 220, 0)');
      ctx.fillStyle = glint;
      ctx.beginPath();
      ctx.ellipse(-R * 0.42, -R * 0.46, R * 0.36, R * 0.26, -0.5, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    function eyePath(ctx, w, h) {
      ctx.beginPath();
      ctx.moveTo(-w / 2, 0);
      ctx.bezierCurveTo(-w * 0.24, -h * 0.62, w * 0.24, -h * 0.62, w / 2, 0);
      ctx.bezierCurveTo(w * 0.24, h * 0.62, -w * 0.24, h * 0.62, -w / 2, 0);
      ctx.closePath();
    }

    function drawEye(ctx, P, bone, mirror, expression) {
      const w = R * 0.34;
      const h = R * 0.38;
      const open = clamp(1 - P.blink * 1.05, 0.02, 1);
      ctx.save();
      ctx.translate(bone.x, bone.y);
      ctx.rotate(mirror * -0.04);

      if (expression === 'sleeping') {
        ctx.strokeStyle = 'rgba(240, 201, 143, 0.9)';
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-w * 0.44, 0);
        ctx.quadraticCurveTo(0, h * 0.16, w * 0.44, 0);
        ctx.stroke();
        ctx.restore();
        return;
      }

      if (expression === 'happy') {
        const g = ctx.createLinearGradient(0, -h * 0.3, 0, h * 0.3);
        g.addColorStop(0, '#ffe9b8');
        g.addColorStop(1, '#e0b46c');
        ctx.strokeStyle = g;
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(240, 201, 143, 0.8)';
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.moveTo(-w * 0.42, h * 0.1);
        ctx.quadraticCurveTo(0, -h * 0.42, w * 0.42, h * 0.1);
        ctx.stroke();
        ctx.restore();
        return;
      }

      if (open < 0.24) {
        ctx.strokeStyle = 'rgba(240, 201, 143, 0.88)';
        ctx.lineWidth = 3.4;
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(240, 201, 143, 0.65)';
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.moveTo(-w * 0.44, h * 0.05);
        ctx.quadraticCurveTo(0, h * 0.22, w * 0.44, h * 0.05);
        ctx.stroke();
        ctx.restore();
        return;
      }

      ctx.scale(1, open);
      ctx.shadowColor = 'rgba(240, 201, 143, 0.55)';
      ctx.shadowBlur = 22;

      const grad = ctx.createLinearGradient(0, -h * 0.5, 0, h * 0.5);
      grad.addColorStop(0, '#fff0c8');
      grad.addColorStop(0.45, '#f0cd8c');
      grad.addColorStop(1, '#b9853f');
      ctx.fillStyle = grad;
      eyePath(ctx, w, h);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(58, 40, 18, 0.75)';
      ctx.lineWidth = 1.4;
      eyePath(ctx, w, h);
      ctx.stroke();

      // 竖向瞳孔
      const pg = ctx.createLinearGradient(0, -h * 0.34, 0, h * 0.34);
      pg.addColorStop(0, '#071014');
      pg.addColorStop(1, '#020608');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.14, h * 0.34, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 226, 170, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 上眼睑压一条深色弧，杏仁形更明确
      ctx.strokeStyle = 'rgba(48, 30, 10, 0.55)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-w * 0.48, -h * 0.02);
      ctx.bezierCurveTo(-w * 0.24, -h * 0.6, w * 0.24, -h * 0.6, w * 0.48, -h * 0.02);
      ctx.stroke();

      // 高光
      ctx.fillStyle = 'rgba(255, 252, 240, 0.92)';
      ctx.beginPath();
      ctx.ellipse(-w * 0.13, -h * 0.17, w * 0.07, h * 0.09, -0.4, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(w * 0.12, h * 0.12, w * 0.035, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    function drawEyes(ctx, P, expression) {
      drawEye(ctx, P, P.bones.eyeL, -1, expression);
      drawEye(ctx, P, P.bones.eyeR, 1, expression);

      // 眼下一点点暖光，增加“发光眼睛”的识别
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const b of [P.bones.eyeL, P.bones.eyeR]) {
        const g = ctx.createRadialGradient(b.x, b.y, 2, b.x, b.y, R * 0.34);
        g.addColorStop(0, 'rgba(255, 222, 160, 0.16)');
        g.addColorStop(1, 'rgba(255, 222, 160, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(b.x, b.y, R * 0.34, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawBook(ctx, P) {
      const b = P.bones.book;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);

      const w = R * 0.74;
      const h = R * 0.48;

      // 书壳投影
      ctx.save();
      ctx.translate(5, 6);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      roundRect(ctx, -w / 2, -h / 2, w, h, 10);
      ctx.fill();
      ctx.restore();

      // 深色书壳（比书页大一圈，露出厚度）
      ctx.fillStyle = '#0c2833';
      roundRect(ctx, -w / 2, -h / 2, w, h, 10);
      ctx.fill();

      // 米色书页
      const g = ctx.createLinearGradient(-w * 0.4, -h * 0.4, w * 0.4, h * 0.4);
      g.addColorStop(0, '#f8f0de');
      g.addColorStop(0.62, '#e8d8b8');
      g.addColorStop(1, '#cbb68c');
      ctx.fillStyle = g;
      roundRect(ctx, -w * 0.42, -h * 0.41, w * 0.84, h * 0.82, 5);
      ctx.fill();

      // 右侧页口
      ctx.strokeStyle = 'rgba(120, 100, 66, 0.3)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 3; i += 1) {
        ctx.beginPath();
        ctx.moveTo(w * 0.36, -h * 0.28 + i * h * 0.22);
        ctx.lineTo(w * 0.41, -h * 0.25 + i * h * 0.22);
        ctx.stroke();
      }

      // 书脊
      ctx.fillStyle = 'rgba(15, 52, 64, 0.98)';
      roundRect(ctx, -w * 0.46, -h * 0.46, w * 0.15, h * 0.92, 6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(150, 225, 220, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-w * 0.36, -h * 0.34);
      ctx.lineTo(-w * 0.36, h * 0.34);
      ctx.stroke();

      // 金色书签
      ctx.fillStyle = 'rgba(240, 201, 143, 0.95)';
      ctx.fillRect(w * 0.08, -h * 0.5, w * 0.05, h * 0.2);
      ctx.beginPath();
      ctx.moveTo(w * 0.08, -h * 0.3);
      ctx.lineTo(w * 0.105, -h * 0.24);
      ctx.lineTo(w * 0.13, -h * 0.3);
      ctx.closePath();
      ctx.fill();

      // 页线
      ctx.strokeStyle = 'rgba(88, 76, 50, 0.28)';
      ctx.lineWidth = 1.1;
      for (let i = 0; i < 3; i += 1) {
        ctx.beginPath();
        ctx.moveTo(-w * 0.2, -h * 0.22 + i * h * 0.2);
        ctx.lineTo(w * 0.24, -h * 0.22 + i * h * 0.2);
        ctx.stroke();
      }

      // 托书的小鳍手
      ctx.fillStyle = 'rgba(40, 112, 140, 0.98)';
      ctx.strokeStyle = 'rgba(150, 225, 230, 0.35)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-w * 0.52, h * 0.02);
      ctx.bezierCurveTo(-w * 0.42, h * 0.1, -w * 0.34, h * 0.26, -w * 0.24, h * 0.3);
      ctx.bezierCurveTo(-w * 0.34, h * 0.38, -w * 0.48, h * 0.28, -w * 0.5, h * 0.14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // 金色小圆点
      ctx.fillStyle = 'rgba(240, 201, 143, 0.95)';
      ctx.beginPath();
      ctx.arc(w * 0.18, h * 0.2, 3.2, 0, TAU);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1.1;
      roundRect(ctx, -w * 0.42, -h * 0.41, w * 0.84, h * 0.82, 5);
      ctx.stroke();
      ctx.restore();
    }

    function drawOrbit(ctx, P, front) {
      const rx = R * 1.46;
      const ry = R * 0.46;
      const rot = -0.3;
      const start = front ? -0.06 : Math.PI + 0.06;
      const end = front ? Math.PI - 0.06 : TAU - 0.06;

      ctx.save();
      ctx.rotate(rot);
      ctx.lineCap = 'round';

      ctx.strokeStyle = front ? 'rgba(240, 201, 143, 0.3)' : 'rgba(159, 224, 228, 0.22)';
      ctx.lineWidth = front ? 2.1 : 1.3;
      ctx.shadowColor = front ? 'rgba(240, 201, 143, 0.35)' : 'rgba(159, 224, 228, 0.3)';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, start, end);
      ctx.stroke();

      // 断续光点
      const count = 18;
      for (let i = 0; i < count; i += 1) {
        const a = start + ((end - start) * i) / count + P.t * 0.02;
        const alpha = 0.16 + 0.2 * (0.5 + 0.5 * Math.sin(P.t * 1.2 + i));
        ctx.fillStyle = `rgba(240, 201, 143, ${alpha})`;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * rx, Math.sin(a) * ry, 1.5, 0, TAU);
        ctx.fill();
      }

      if (front) {
        const a = P.t * 0.62;
        const bx = Math.cos(a) * rx;
        const by = Math.sin(a) * ry;
        const g = ctx.createRadialGradient(bx, by, 0, bx, by, 26);
        g.addColorStop(0, 'rgba(255, 240, 205, 0.9)');
        g.addColorStop(0.3, 'rgba(255, 220, 150, 0.35)');
        g.addColorStop(1, 'rgba(255, 220, 150, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, 26, 0, TAU);
        ctx.fill();

        ctx.strokeStyle = 'rgba(255, 235, 190, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, a - 0.5, a - 0.02);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawSparks(ctx, P) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 30; i += 1) {
        const base = hash(i + 21) * TAU;
        const speed = 0.06 + hash(i + 22) * 0.16;
        const a = base + P.t * speed;
        const rad = R * (1.14 + hash(i + 23) * 0.55);
        const x = Math.cos(a) * rad;
        const y = Math.sin(a) * rad * (0.62 + hash(i + 24) * 0.32);
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(P.t * (0.9 + hash(i + 25)) + base));
        const s = 1 + hash(i + 26) * 2.2;
        const spr = i % 5 === 0 ? sprites.cyan : i % 3 === 0 ? sprites.mint : sprites.gold;
        ctx.globalAlpha = 0.1 + tw * 0.5;
        const sz = s * 6.5;
        ctx.drawImage(spr, x - sz / 2, y - sz / 2, sz, sz);
      }
      ctx.restore();
    }

    function drawTrail(ctx, P) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const N = 34;
      for (let i = 0; i < N; i += 1) {
        const age = (P.t * 0.4 + i / N) % 1;
        const birth = P.t - age * 2.6;
        const tip = tipAt(birth);
        const driftX = Math.sin(i * 2.1 + birth * 2.4) * (6 + age * 30);
        const driftY = -age * (26 + hash(i) * 42);
        const x = tip.x + driftX + age * 18;
        const y = tip.y + driftY;
        const alpha = Math.pow(1 - age, 1.6) * 0.72;
        const s = 1.4 + (1 - age) * 2.8;
        const spr = i % 4 === 0 ? sprites.cyan : i % 3 === 0 ? sprites.white : sprites.gold;
        ctx.globalAlpha = alpha;
        const sz = s * 7.5;
        ctx.drawImage(spr, x - sz / 2, y - sz / 2, sz, sz);
      }
      ctx.restore();
    }

    function drawRig(ctx, P) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(200, 233, 107, 0.5)';
      ctx.fillStyle = 'rgba(240, 201, 143, 0.9)';
      ctx.lineWidth = 1.2;
      ctx.font = '11px "DejaVu Sans Mono", monospace';
      const b = P.bones;
      const chain = [
        ['root', b.root],
        ['body', b.body],
        ['head', b.head],
        ['tailBase', b.tailBase],
        ['tailMid', b.tailMid],
        ['tailTip', b.tailTip]
      ];
      ctx.beginPath();
      chain.forEach(([, bone], i) => {
        if (i === 0) ctx.moveTo(bone.x, bone.y);
        else ctx.lineTo(bone.x, bone.y);
      });
      ctx.stroke();
      for (const [name, bone] of Object.entries(b)) {
        ctx.beginPath();
        ctx.arc(bone.x, bone.y, 4, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(200, 233, 107, 0.72)';
        ctx.fillText(name, bone.x + 7, bone.y - 6);
        ctx.fillStyle = 'rgba(240, 201, 143, 0.9)';
      }
      ctx.restore();
    }

    function draw(t, opts) {
      opts = opts || {};
      const P = compute(t, opts);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, 720, 720);
      ctx.setTransform(0.72, 0, 0, 0.72, 0, 0);
      ctx.save();
      ctx.translate(CX, CY + P.bob);
      ctx.rotate(P.tilt);
      ctx.scale(P.breath * 1.14, P.breath * 1.14);
      ctx.globalAlpha = opts.alpha == null ? 1 : opts.alpha;

      drawTrail(ctx, P);
      drawOrbit(ctx, P, false);
      drawTail(ctx, P);
      drawFin(ctx, P);
      drawBody(ctx, P);
      drawEyes(ctx, P, opts.expression || 'idle');
      drawBook(ctx, P);
      drawOrbit(ctx, P, true);
      drawSparks(ctx, P);

      if (opts.showRig) drawRig(ctx, P);
      ctx.restore();

      rig.bones = P.bones;
      rig.time = t;
      return rig;
    }

    rig.bones = compute(0, {}).bones;
    rig.time = 0;

    return { draw, rig, size: SIZE };
  }

  window.Pet = { create, blinkAt };
})();
