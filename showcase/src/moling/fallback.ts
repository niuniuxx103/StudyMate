import type { MolingBurst, MolingExpression, MolingHandle } from './types';
import type { MolingPalette } from './theme';
import type * as THREE from 'three';

const SIZE = 138;

/**
 * C 档回退：没有 WebGL2 时用 Canvas2D 画一只静态墨滴。
 * 保留点击/拖动反馈与呼吸，不发射粒子，保证窗口不空白。
 */
export function mountFallback(stage: HTMLElement, palette: MolingPalette): MolingHandle {
  const canvas = document.createElement('canvas');
  canvas.className = 'moling-canvas';
  stage.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let dpr = Math.min(window.devicePixelRatio || 1, 3);
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(SIZE * dpr);
    canvas.height = Math.round(SIZE * dpr);
  };
  resize();

  const state = {
    pressed: false,
    squash: 0,
    squashVel: 0,
    tilt: 0,
    tiltVel: 0,
    gazeX: 0,
    gazeY: 0,
    flash: 0,
    dragX: 0,
    burst: 0,
    burstX: 0,
    burstY: 0
  };
  let raf = 0;
  let t = 0;
  let last = performance.now();
  let expression: MolingExpression = 'idle';
  let blinkAt = 2.4;
  let blinkPhase = 0;

  const spring = (value: number, target: number, vel: number, k: number, d: number, dt: number): [number, number] => {
    const nextVel = vel + ((target - value) * k - vel * d) * dt;
    return [value + nextVel * dt, nextVel];
  };

  const advance = (dt: number) => {
    t += dt;
    [state.squash, state.squashVel] = spring(
      state.squash,
      state.pressed ? -0.05 : 0,
      state.squashVel,
      240,
      16,
      dt
    );
    [state.tilt, state.tiltVel] = spring(
      state.tilt,
      Math.max(-0.12, Math.min(0.12, state.dragX * 0.012)),
      state.tiltVel,
      140,
      12,
      dt
    );
    state.flash *= Math.exp(-dt * 4);
    state.burst = Math.max(0, state.burst - dt * 1.8);

    const canBlink =
      expression !== 'sleeping' && expression !== 'error' && expression !== 'surprised' && expression !== 'happy';
    if (canBlink && !reduced) {
      blinkAt -= dt;
      if (blinkAt <= 0) {
        blinkPhase = 0.0001;
        blinkAt = 2.6 + Math.random() * 2.8;
      }
    }
    if (blinkPhase > 0) {
      blinkPhase += dt / 0.16;
      if (blinkPhase >= 1) blinkPhase = 0;
    }
  };

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    advance(dt);
    draw();
  };

  const draw = () => {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const cx = SIZE / 2 - 3;
    const cy = SIZE / 2 + 4;
    const breath = reduced ? 1 : 1 + Math.sin(t * 1.9) * 0.014;
    const squash = state.squash;
    const scaleX = (1 - squash * 0.6) * breath;
    const scaleY = (1 + squash) * breath;

    // 接触阴影
    ctx.save();
    ctx.translate(cx, cy + 44);
    ctx.scale(1, 0.26);
    const shadow = ctx.createRadialGradient(0, 0, 2, 0, 0, 42);
    shadow.addColorStop(0, 'rgba(0,0,0,0.34)');
    shadow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = shadow;
    ctx.beginPath();
    ctx.arc(0, 0, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(state.tilt);
    ctx.scale(scaleX, scaleY);

    // 尾巴：S 曲线，末端收细
    const tail = ctx.createLinearGradient(24, -6, 66, -34);
    tail.addColorStop(0, colorOf(palette.tail, 0.95));
    tail.addColorStop(1, colorOf(palette.rim, 0.4));
    ctx.strokeStyle = tail;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(22, 2);
    ctx.bezierCurveTo(48, 10, 54, -16, 46, -32);
    ctx.bezierCurveTo(42, -40, 34, -42, 28, -40);
    ctx.lineWidth = 13;
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = colorOf(palette.rim, 0.55);
    ctx.stroke();

    // 本体
    const body = ctx.createRadialGradient(-16, -18, 3, 0, 0, 48);
    body.addColorStop(0, colorOf(palette.bodyDeep, 0.95));
    body.addColorStop(0.55, colorOf(palette.body, 1));
    body.addColorStop(1, '#05080B');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(0, 0, 45, 0, Math.PI * 2);
    ctx.fill();

    // 边缘反光
    ctx.strokeStyle = colorOf(palette.rim, 0.35);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, 44, Math.PI * 1.08, Math.PI * 1.66);
    ctx.stroke();

    // 高光
    const glint = ctx.createRadialGradient(-18, -22, 0, -18, -22, 13);
    glint.addColorStop(0, 'rgba(255,248,225,0.5)');
    glint.addColorStop(1, 'rgba(255,248,225,0)');
    ctx.fillStyle = glint;
    ctx.beginPath();
    ctx.arc(-18, -22, 13, 0, Math.PI * 2);
    ctx.fill();

    // 表情眼形（click 时闪一下）
    const eyeColor = colorOf(palette.eye, 1);
    const blinkMul = blinkPhase > 0 ? 1 - Math.sin(Math.PI * Math.min(1, blinkPhase)) * 0.94 : 1;
    ctx.save();
    ctx.shadowColor = eyeColor;
    ctx.shadowBlur = 8 + state.flash * 14;
    ctx.fillStyle = eyeColor;
    ctx.strokeStyle = eyeColor;
    ctx.translate(0, -2);
    ctx.scale(1, blinkMul);
    ctx.translate(0, 2);
    drawExpressionEyes(ctx, expression, state.gazeX, state.gazeY, t);
    ctx.restore();

    ctx.restore();

    // 点击墨点
    if (state.burst > 0 && !reduced) {
      const p = 1 - state.burst;
      ctx.save();
      ctx.translate(state.burstX, state.burstY);
      ctx.strokeStyle = colorOf(palette.eye, state.burst * 0.55);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, 6 + p * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  };

  raf = requestAnimationFrame(frame);

  const handle: MolingHandle = {
    press(clientX: number, clientY: number) {
      state.pressed = true;
      const rect = canvas.getBoundingClientRect();
      state.burstX = clientX - rect.left;
      state.burstY = clientY - rect.top;
    },
    release() {
      state.pressed = false;
      state.squashVel += 2.4;
      state.flash = 1;
      state.burst = 1;
    },
    drag(stepX: number, stepY: number) {
      state.dragX = state.dragX * 0.72 + stepX * 0.28;
      state.tiltVel += Math.max(-6, Math.min(6, state.dragX * 0.9)) * 0.02;
    },
    dragEnd() {
      state.squashVel += 1.5;
      state.dragX = 0;
      state.tiltVel *= 0.5;
    },
    burst(_kind: MolingBurst) {
      state.flash = Math.max(state.flash, 0.6);
    },
    gaze(nx: number, ny: number) {
      state.gazeX = Math.max(-1, Math.min(1, nx));
      state.gazeY = Math.max(-1, Math.min(1, ny));
    },
    hover() {
      /* 2D 回退不做悬停光影 */
    },
    setExpression(name) {
      expression = name;
    },
    pause(value: boolean) {
      if (value) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    },
    step(dtMs: number) {
      advance(Math.min(0.05, Math.max(0.001, dtMs / 1000)));
      draw();
    },
    dispose() {
      cancelAnimationFrame(raf);
      canvas.remove();
    }
  };

  return handle;
}

function drawExpressionEyes(
  ctx: CanvasRenderingContext2D,
  name: MolingExpression,
  gazeX: number,
  gazeY: number,
  time: number
) {
  ctx.save();
  ctx.translate(gazeX * 4, gazeY * 3);
  ctx.lineCap = 'round';
  const both = (fn: (x: number) => void) => {
    fn(-15);
    fn(15);
  };
  if (name === 'sleeping') {
    both((x) => {
      ctx.beginPath();
      ctx.arc(x, -1, 8.5, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.lineWidth = 2.6;
      ctx.stroke();
    });
  } else if (name === 'error') {
    both((x) => {
      ctx.beginPath();
      ctx.moveTo(x - 7, 3);
      ctx.quadraticCurveTo(x, -5, x + 7, 3);
      ctx.lineWidth = 3;
      ctx.stroke();
    });
  } else if (name === 'happy') {
    both((x) => {
      ctx.beginPath();
      ctx.moveTo(x - 8, 3);
      ctx.quadraticCurveTo(x, -8, x + 8, 3);
      ctx.lineWidth = 3;
      ctx.stroke();
    });
  } else if (name === 'surprised') {
    both((x) => {
      ctx.beginPath();
      ctx.arc(x, -2, 7.5, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.stroke();
    });
  } else if (name === 'listening') {
    both((x) => {
      ctx.beginPath();
      ctx.arc(x, -2, 6.4, 0, Math.PI * 2);
      ctx.fill();
    });
  } else if (name === 'answering') {
    const open = 1 + (Math.sin(time * 9.5) * 0.5 + 0.5) * 0.12;
    both((x) => {
      ctx.save();
      ctx.translate(x, -2);
      ctx.scale(1, open);
      drawCrescent(ctx, 0, 0, 9.5);
      ctx.restore();
    });
  } else {
    const r = name === 'thinking' ? 8.2 : 9.5;
    const lift = name === 'thinking' ? -4 : -2;
    both((x) => drawCrescent(ctx, x, lift + (name === 'confused' && x > 0 ? 2.5 : 0), r));
  }
  ctx.restore();
}

function drawCrescent(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0.12 * Math.PI, 0.88 * Math.PI, false);
  ctx.arc(x, y + r * 0.62, r * 0.96, 0.88 * Math.PI, 0.12 * Math.PI, true);
  ctx.closePath();
  ctx.fill();
}

function colorOf(color: THREE.Color, alpha: number) {
  const srgb = color.clone().convertLinearToSRGB();
  const toByte = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255);
  return `rgba(${toByte(srgb.r)}, ${toByte(srgb.g)}, ${toByte(srgb.b)}, ${alpha})`;
}
