/**
 * 墨墨开场（独立 splash 页面，无 React / 无 three.js）。
 * 画面用项目图标，粒子聚成一圈光晕。名字与副文案保持原样。
 * 3 个 program、3 个 draw call、一次实例化粒子。
 *
 * 时序：
 * - 动画只按绝对时间推进，慢机跳帧但不拖长；
 * - 主进程就绪后发 `cc:splash.reveal`，页面才开始化开；
 * - 化开结束上报 splashDone，由主进程销毁窗口。
 */

import iconUrl from '../../../resources/brand/capture-light-512.png';

type SchemeKey = 'A' | 'B' | 'C';

interface SchemeConfig {
  key: SchemeKey;
  index: number;
  assemble: [number, number];
  eye: [number, number];
  swirl: number;
  nebula: number;
  counts: { ink: number; gold: number; star: number };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeInCubic = (x: number) => Math.pow(clamp(x, 0, 1), 3);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = Math.PI * 2;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

const SCHEMES: Record<SchemeKey, SchemeConfig> = {
  A: {
    key: 'A',
    index: 0,
    assemble: [0.40, 1.58],
    eye: [1.56, 1.88],
    swirl: 0.95,
    nebula: 0.45,
    counts: { ink: 2300, gold: 240, star: 100 }
  },
  B: {
    key: 'B',
    index: 1,
    assemble: [0.28, 1.96],
    eye: [1.94, 2.22],
    swirl: 1.55,
    nebula: 1.0,
    counts: { ink: 2600, gold: 560, star: 180 }
  },
  C: {
    key: 'C',
    index: 2,
    assemble: [0.30, 1.06],
    eye: [1.02, 1.22],
    swirl: 0.55,
    nebula: 0.28,
    counts: { ink: 1700, gold: 180, star: 70 }
  }
};

const DEFAULT_HOLD: Record<SchemeKey, number> = { A: 2620, B: 2850, C: 1550 };
const DEFAULT_EXIT: Record<SchemeKey, number> = { A: 530, B: 500, C: 500 };

const params = new URLSearchParams(location.search);
const requested = (params.get('scheme') || 'A').toUpperCase();
const schemeKey: SchemeKey = requested === 'B' || requested === 'C' ? requested : 'A';
const cfg = SCHEMES[schemeKey];
const holdMs = Math.max(300, Number(params.get('hold')) || DEFAULT_HOLD[schemeKey]);
const exitMs = Math.max(160, Number(params.get('exit')) || DEFAULT_EXIT[schemeKey]);
const backingEnabled = params.get('backing') === '1';
const plateEnabled = params.get('plate') === '1';

const canvas = document.getElementById('splash') as HTMLCanvasElement;
const mark = document.getElementById('splashMark') as HTMLElement;
const stage = document.getElementById('splashStage') as HTMLElement;
const iconEl = document.getElementById('splashIcon') as HTMLImageElement;
iconEl.src = iconUrl;
const slowHint = document.getElementById('slowHint') as HTMLElement;
const backingEl = document.getElementById('backing') as HTMLElement | null;
const plateEl = document.getElementById('plate') as HTMLElement | null;

if (plateEnabled) document.body.classList.add('mode-plate');
if (backingEnabled && backingEl) backingEl.style.opacity = '1';

const CENTER = { x: 0, y: 0.04 };
const HALO_RX = 0.22;
const HALO_RY = 0.22;
const strokeY = (x: number) => 0.012 + 0.075 * Math.sin((x + 0.02) * 6.8);

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let gl: WebGL2RenderingContext | null = null;
const GL_OPTIONS: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: 'high-performance'
};

const COMMON_NOISE = `
  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * vnoise(p);
      p *= 2.03;
      a *= 0.5;
    }
    return s;
  }
`;

const FULL_VERT = `#version 300 es
  in vec2 a_pos;
  out vec2 vUv;
  void main() {
    vUv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const BG_FRAG = `#version 300 es
  precision highp float;
  out vec4 fragColor;

  uniform vec2 uRes;
  uniform float uTime;
  uniform float uBead;
  uniform float uEye;
  uniform float uDrop;
  uniform vec2 uDropPos;
  uniform float uImpact;
  uniform float uStroke;
  uniform float uNebula;
  uniform float uScheme;
  uniform float uAssembly;

  ${COMMON_NOISE}

  float easeOutCubicLocal(float x) {
    float t = clamp(x, 0.0, 1.0);
    return 1.0 - pow(1.0 - t, 3.0);
  }

  // 场景以预乘 alpha 累积，默认帧缓冲清成 0，
  // 所以除了墨珠/粒子/文字之外没有任何底色。
  vec3 gRgb = vec3(0.0);
  float gA = 0.0;

  void over(vec3 color, float alpha) {
    alpha = clamp(alpha, 0.0, 1.0);
    gRgb = gRgb * (1.0 - alpha) + color * alpha;
    gA = gA * (1.0 - alpha) + alpha;
  }

  void add(vec3 color, float alpha) {
    alpha = clamp(alpha, 0.0, 1.0);
    gRgb += color * alpha;
    gA = min(1.0, gA + alpha);
  }

  void main() {
    vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
    vec2 center = vec2(0.0, 0.04);

    // C 方案：无人看见的笔先写一道墨线
    if (uStroke > 0.001) {
      float x0 = -0.46;
      float x1 = 0.46;
      float xe = mix(x0, x1, uStroke);
      float curveY = 0.012 + 0.075 * sin((p.x + 0.02) * 6.8);
      float d = abs(p.y - curveY);
      float inRange = smoothstep(x0 - 0.012, x0 + 0.018, p.x) * (1.0 - smoothstep(xe - 0.018, xe + 0.012, p.x));
      float taper = smoothstep(x0, x0 + 0.09, p.x) * (1.0 - smoothstep(x1 - 0.09, x1, p.x));
      float width = 0.0042 * taper + 0.0007;
      float line = (1.0 - smoothstep(0.0, width, d)) * inRange;
      float strokeFade = 1.0 - smoothstep(0.42, 0.92, uBead);
      over(vec3(0.045, 0.082, 0.090), line * 0.92 * strokeFade);
      add(vec3(0.44, 0.68, 0.64), exp(-d * 150.0) * inRange * 0.22 * strokeFade);
      float tip = exp(-length(p - vec2(xe, 0.012 + 0.075 * sin((xe + 0.02) * 6.8))) * 95.0);
      add(vec3(1.0, 0.94, 0.80), tip * 0.46 * strokeFade);
    }

    // A 方案：墨滴与落点涟漪
    if (uDrop > 0.001) {
      float trail = exp(-pow((p.x - uDropPos.x) * 150.0, 2.0)) *
        smoothstep(uDropPos.y + 0.025, uDropPos.y + 0.17, p.y) * uDrop;
      add(vec3(0.24, 0.44, 0.40), trail * 0.14);
      vec2 qd = (p - uDropPos) / vec2(0.0105, 0.021);
      float dd = length(qd) - 1.0;
      float dropBody = 1.0 - smoothstep(-0.05, 0.22, dd);
      over(vec3(0.040, 0.110, 0.120), dropBody * uDrop * 0.98);
      add(vec3(0.64, 0.90, 0.84), (1.0 - smoothstep(0.0, 0.26, abs(dd))) * uDrop * 0.40);
      add(vec3(0.90, 0.98, 0.92),
        exp(-length((p - uDropPos - vec2(-0.003, 0.004)) / vec2(0.003, 0.005)) * 2.0) * uDrop * 0.35);
    }
    if (uImpact > 0.001) {
      float r = length(p - center);
      float ringR = mix(0.012, 0.40, easeOutCubicLocal(uImpact));
      float ring = exp(-pow((r - ringR) * 130.0, 2.0)) * pow(1.0 - uImpact, 1.6);
      add(vec3(0.46, 0.72, 0.68), ring * 0.26);
    }

    float r = length(p - center);
    float glow = exp(-pow((r - 0.155) * 14.0, 2.0)) * uBead;
    add(vec3(0.28, 0.48, 1.0), glow * 0.34);
    add(vec3(1.0, 0.98, 0.96), exp(-pow(r * 7.0, 2.0)) * uBead * 0.05);

    // 8bit 抖动，避免深墨渐变出现色带
    float grain = hash21(gl_FragCoord.xy + fract(uTime) * 19.0) - 0.5;
    gRgb += vec3(grain / 255.0 * 1.6) * gA;

    fragColor = vec4(clamp(gRgb, 0.0, 1.0), clamp(gA, 0.0, 1.0));
  }
`;

const PART_VERT = `#version 300 es
  precision highp float;
  layout(location = 0) in vec2 aStart;
  layout(location = 1) in vec2 aEnd;
  layout(location = 2) in float aSeed;
  layout(location = 3) in float aSize;
  layout(location = 4) in float aKind;

  uniform vec2 uRes;
  uniform float uTime;
  uniform float uAssemble;
  uniform float uSwirl;
  uniform float uFade;
  uniform float uPixelRatio;
  uniform vec2 uCenter;

  out float vAlpha;
  out float vKind;
  out float vSeed;

  void main() {
    float e = clamp(uAssemble, 0.0, 1.0);
    float ee = e * e * (3.0 - 2.0 * e);

    vec2 s = aStart;
    vec2 t = aEnd;
    float rs = length(s);
    float rt = length(t);
    float r = mix(rs, rt, ee);
    float a0 = atan(s.y, s.x);
    float a1 = atan(t.y, t.x);
    float swirl = (1.0 - ee) * (uSwirl + (aSeed - 0.5) * 0.30);
    float ang = mix(a0, a1, ee) + swirl;
    vec2 p = vec2(cos(ang), sin(ang)) * r;

    p += (1.0 - ee) * vec2(
      sin(aSeed * 31.0 + uTime * 1.7),
      cos(aSeed * 17.0 + uTime * 1.3)
    ) * 0.010;
    p += ee * vec2(
      sin(uTime * 0.8 + aSeed * 20.0),
      cos(uTime * 0.7 + aSeed * 13.0)
    ) * 0.0022;

    vec2 pos = uCenter + p;
    vec2 clip = vec2(pos.x / (uRes.x / uRes.y) * 2.0, pos.y * 2.0);
    gl_Position = vec4(clip, 0.0, 1.0);

    float kindScale = aKind > 1.5 ? 1.18 : 1.0;
    gl_PointSize = aSize * uPixelRatio * kindScale * (0.65 + 0.55 * ee);

    float inkFade = aKind < 0.5 ? (1.0 - smoothstep(0.82, 1.0, e)) : 1.0;
    float twinkle = aKind > 0.5 ? (0.64 + 0.36 * sin(uTime * 2.6 + aSeed * 30.0)) : 1.0;
    float presence = smoothstep(0.0, 0.14, e);
    vAlpha = inkFade * twinkle * presence * uFade * mix(0.85, 1.0, ee);
    vKind = aKind;
    vSeed = aSeed;
  }
`;

const PART_FRAG = `#version 300 es
  precision highp float;
  in float vAlpha;
  in float vKind;
  in float vSeed;
  out vec4 fragColor;

  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    float d = length(q);
    float core = 1.0 - smoothstep(0.0, 1.0, d);
    float a = core * core * vAlpha;
    if (vKind < 0.5) a = core * vAlpha;

    vec3 col;
    if (vKind < 0.5) {
      col = mix(vec3(0.22, 0.42, 1.0), vec3(0.94, 0.97, 1.0), core);
    } else if (vKind < 1.5) {
      col = mix(vec3(1.0, 0.76, 0.40), vec3(1.0, 0.96, 0.82), core);
    } else {
      col = vec3(1.0, 0.95, 0.82);
    }
    fragColor = vec4(col * a, a);
  }
`;

const FINAL_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;

  uniform sampler2D uScene;
  uniform vec2 uRes;
  uniform float uExit;
  uniform float uTime;
  uniform float uScheme;

  ${COMMON_NOISE}

  void main() {
    vec4 scene = texture(uScene, vUv);

    // 透明版：整层 alpha 线性淡出，叠一点随时间增强的墨纹，
    // 避免几何遮罩在桌面上留下白色缝隙，也避免只闪一帧就消失。
    vec2 p = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    float n = fbm(p * 3.4 + vec2(0.0, uExit * 1.15));
    float mottle = 1.0 + (n - 0.5) * 0.45 * smoothstep(0.0, 0.2, uExit);
    float mask = (1.0 - uExit) * clamp(mottle, 0.0, 1.0);

    // 场景是预乘 alpha；mask 只削减已有的墨色，不在空桌面上画任何边
    fragColor = vec4(scene.rgb * mask, scene.a * mask);
  }
`;

interface ProgramUnit {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

interface Programs {
  bg: ProgramUnit;
  part: ProgramUnit;
  final: ProgramUnit;
}

const unit = (program: WebGLProgram, names: string[]): ProgramUnit => {
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of names) u[name] = gl!.getUniformLocation(program, name);
  return { program, u };
};

function compileShader(type: number, source: string): WebGLShader | null {
  if (!gl) return null;
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('[splash] shader compile failed:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function createProgram(vertSource: string, fragSource: string): WebGLProgram | null {
  if (!gl) return null;
  const vs = compileShader(gl.VERTEX_SHADER, vertSource);
  const fs = compileShader(gl.FRAGMENT_SHADER, fragSource);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error('[splash] program link failed:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

let programs: Programs | null = null;
let sceneTex: WebGLTexture | null = null;
let sceneFbo: WebGLFramebuffer | null = null;
let quadVao: WebGLVertexArrayObject | null = null;
let partVao: WebGLVertexArrayObject | null = null;
let partBuffer: WebGLBuffer | null = null;
let particleCount = 0;
let dprCap = 1.5;

function initGL(): Programs | null {
  if (!gl) return null;
  const bgProgram = createProgram(FULL_VERT, BG_FRAG);
  const partProgram = createProgram(PART_VERT, PART_FRAG);
  const finalProgram = createProgram(FULL_VERT, FINAL_FRAG);
  if (!bgProgram || !partProgram || !finalProgram) return null;

  quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  partVao = gl.createVertexArray();
  gl.bindVertexArray(partVao);
  partBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, partBuffer);
  const stride = 7 * 4;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 20);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 24);
  gl.bindVertexArray(null);

  return {
    bg: unit(bgProgram, [
      'uRes',
      'uTime',
      'uBead',
      'uEye',
      'uDrop',
      'uDropPos',
      'uImpact',
      'uStroke'
    ]),
    part: unit(partProgram, ['uRes', 'uTime', 'uAssemble', 'uSwirl', 'uFade', 'uPixelRatio', 'uCenter']),
    final: unit(finalProgram, ['uScene', 'uRes', 'uExit', 'uTime', 'uScheme'])
  };
}

function resizeGL() {
  if (!gl) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width === w && canvas.height === h && sceneTex) return;

  canvas.width = w;
  canvas.height = h;

  if (sceneTex) gl.deleteTexture(sceneTex);
  if (sceneFbo) gl.deleteFramebuffer(sceneFbo);

  sceneTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, sceneTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  sceneFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function buildParticles(scale = 1) {
  if (!gl || !partBuffer) return;
  const ink = Math.max(1, Math.round(cfg.counts.ink * scale));
  const gold = Math.max(1, Math.round(cfg.counts.gold * scale));
  const star = Math.max(1, Math.round(cfg.counts.star * scale));
  const total = ink + gold + star;
  const data = new Float32Array(total * 7);
  let o = 0;

  const push = (sx: number, sy: number, ex: number, ey: number, seed: number, size: number, kind: number) => {
    data[o++] = sx;
    data[o++] = sy;
    data[o++] = ex;
    data[o++] = ey;
    data[o++] = seed;
    data[o++] = size;
    data[o++] = kind;
  };

  const endAt = (angle: number, bias: number): [number, number] => {
    const r = (0.58 + Math.sqrt(Math.random()) * 0.5) * bias;
    return [CENTER.x + Math.cos(angle) * HALO_RX * r, CENTER.y + Math.sin(angle) * HALO_RY * r];
  };
  const endOnRim = (angle: number): [number, number] => {
    return [CENTER.x + Math.cos(angle) * HALO_RX, CENTER.y + Math.sin(angle) * HALO_RY];
  };

  // 墨粒：沿螺旋臂从墨滴或画外卷入，避免糊成一团暗云
  for (let i = 0; i < ink; i += 1) {
    let sx: number;
    let sy: number;
    let startAngle: number;
    if (schemeKey === 'A') {
      const arm = i % 3;
      const r = rand(0.32, 0.86);
      startAngle = (arm / 3) * TAU + r * 2.45 + rand(-0.10, 0.10);
      sx = Math.cos(startAngle) * r;
      sy = Math.sin(startAngle) * r * 0.82;
      if (Math.random() < 0.16) {
        const rr = rand(0.04, 0.28);
        sx = Math.cos(startAngle) * rr;
        sy = Math.sin(startAngle) * rr * 0.55;
      }
    } else if (schemeKey === 'B') {
      const arm = i % 4;
      const r = Math.random() < 0.28 ? rand(0.34, 0.62) : rand(0.60, 1.08);
      startAngle = (arm / 4) * TAU + r * 3.2 + rand(-0.11, 0.11);
      sx = Math.cos(startAngle) * r;
      sy = Math.sin(startAngle) * r * 0.78;
    } else {
      const x = rand(-0.46, 0.46);
      sx = x;
      sy = strokeY(x) + rand(-0.006, 0.006);
      startAngle = Math.atan2(sy - CENTER.y, sx - CENTER.x);
    }
    const spin = schemeKey === 'B' ? 3.8 : 2.6;
    const [ex, ey] = endAt(startAngle + spin, 0.985);
    push(sx, sy, ex, ey, Math.random(), rand(2.6, 5.2), 0);
  }

  // 暖金尘埃：少量，负责“月夜”而不是“银河”
  for (let i = 0; i < gold; i += 1) {
    const arm = i % 4;
    const r = rand(0.45, 0.95);
    const a = (arm / 4) * TAU + r * 2.1 + rand(-0.2, 0.2);
    const [ex, ey] = Math.random() < 0.55 ? endOnRim(a + 2.2) : endAt(a + 2.2, 0.9);
    push(Math.cos(a) * r, Math.sin(a) * r * 0.8, ex, ey, Math.random(), rand(2.0, 4.0), 1);
  }

  // 细星点：停留在玻璃壳内
  for (let i = 0; i < star; i += 1) {
    const r = rand(0.35, 0.90);
    const a = Math.random() * TAU;
    const [ex, ey] = endAt(a + 1.4, 0.82);
    push(Math.cos(a) * r, Math.sin(a) * r * 0.75, ex, ey, Math.random(), rand(1.0, 2.0), 2);
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, partBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  particleCount = total;
}

interface TimelineSample {
  assemble: number;
  eye: number;
  exit: number;
  bead: number;
  drop: number;
  dropPos: [number, number];
  impact: number;
  stroke: number;
  fade: number;
  markOpacity: number;
}

function sampleTimeline(t: number, exitProgress: number): TimelineSample {
  const assemble = smoothstep(cfg.assemble[0], cfg.assemble[1], t);
  const eye = smoothstep(cfg.eye[0], cfg.eye[1], t);

  // 球壳只在聚合的后半段凝出来，前半段留给粒子显形
  const span = Math.max(0.01, cfg.assemble[1] - cfg.assemble[0]);
  const bead = smoothstep(cfg.assemble[0] + span * 0.58, cfg.assemble[1], t);

  let drop = 0;
  let dropPos: [number, number] = [0, 0.44];
  let impact = 0;

  if (cfg.key === 'A') {
    const dropT = clamp(t / 0.34, 0, 1);
    dropPos = [0, lerp(0.44, CENTER.y, easeInCubic(dropT))];
    drop = t < 0.36 ? 1 : 0;
    if (t >= 0.34) impact = clamp((t - 0.34) / 0.5, 0, 1);
  }

  const stroke = cfg.key === 'C' ? smoothstep(0.02, 0.86, t) : 0;
  const fade = 1 - smoothstep(0, 0.6, exitProgress);
  const markOpacity =
    smoothstep(cfg.eye[1], cfg.eye[1] + 0.14, t) * (1 - smoothstep(0, 0.3, exitProgress));

  return { assemble, eye, exit: exitProgress, bead, drop, dropPos, impact, stroke, fade, markOpacity };
}

function render(t: number, exitProgress: number) {
  if (!gl || !programs || !sceneFbo) return;
  const s = sampleTimeline(t, exitProgress);
  const rect = canvas.getBoundingClientRect();
  const pixelRatio = canvas.width / Math.max(1, rect.width);

  // 1) 场景 → FBO
  gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.BLEND);

  gl.useProgram(programs.bg.program);
  gl.bindVertexArray(quadVao);
  gl.uniform2f(programs.bg.u.uRes, canvas.width, canvas.height);
  gl.uniform1f(programs.bg.u.uTime, t);
  gl.uniform1f(programs.bg.u.uBead, s.bead);
  gl.uniform1f(programs.bg.u.uEye, s.eye);
  gl.uniform1f(programs.bg.u.uDrop, s.drop);
  gl.uniform2f(programs.bg.u.uDropPos, s.dropPos[0], s.dropPos[1]);
  gl.uniform1f(programs.bg.u.uImpact, s.impact);
  gl.uniform1f(programs.bg.u.uStroke, s.stroke);
  gl.drawArrays(gl.TRIANGLES, 0, 6);

  // 2) 粒子叠加
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(programs.part.program);
  gl.bindVertexArray(partVao);
  gl.uniform2f(programs.part.u.uRes, canvas.width, canvas.height);
  gl.uniform1f(programs.part.u.uTime, t);
  gl.uniform1f(programs.part.u.uAssemble, s.assemble);
  gl.uniform1f(programs.part.u.uSwirl, cfg.swirl);
  gl.uniform1f(programs.part.u.uFade, s.fade);
  gl.uniform1f(programs.part.u.uPixelRatio, pixelRatio);
  gl.uniform2f(programs.part.u.uCenter, CENTER.x, CENTER.y);
  gl.drawArrays(gl.POINTS, 0, particleCount);
  gl.disable(gl.BLEND);

  // 3) 化开 → 默认帧缓冲（透明）
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(programs.final.program);
  gl.bindVertexArray(quadVao);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sceneTex);
  gl.uniform1i(programs.final.u.uScene, 0);
  gl.uniform2f(programs.final.u.uRes, canvas.width, canvas.height);
  gl.uniform1f(programs.final.u.uExit, s.exit);
  gl.uniform1f(programs.final.u.uTime, t);
  gl.uniform1f(programs.final.u.uScheme, cfg.index);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  mark.style.opacity = String(s.markOpacity);
  if (stage) {
    stage.style.setProperty('--form', s.bead.toFixed(3));
    stage.style.setProperty('--open', s.eye.toFixed(3));
    stage.style.setProperty('--exit', exitProgress.toFixed(3));
  }
  if (backingEl) {
    backingEl.style.opacity = backingEnabled ? String(1 - smoothstep(0, 0.5, exitProgress)) : '0';
  }
  if (plateEl) {
    plateEl.style.opacity = plateEnabled ? String(1 - smoothstep(0, 0.55, exitProgress)) : '0';
  }
}

let raf = 0;
let startAt = 0;
let revealAt: number | null = null;
let finished = false;
let readySent = false;
let slowHintShown = false;
let lastFrameAt = 0;
let slowStreak = 0;
let degraded = false;

function degrade(now: number) {
  if (degraded) return;
  if (lastFrameAt) {
    if (now - lastFrameAt > 24) slowStreak += 1;
    else slowStreak = 0;
    if (slowStreak >= 3) {
      degraded = true;
      dprCap = 1;
      resizeGL();
      buildParticles(0.7);
    }
  }
  lastFrameAt = now;
}

function frame(now: number) {
  if (finished) return;
  raf = requestAnimationFrame(frame);

  const elapsed = now - startAt;
  const t = Math.min(elapsed / 1000, holdMs / 1000);
  let exit = 0;
  if (revealAt != null) exit = clamp((now - revealAt) / exitMs, 0, 1);

  render(t, exit);

  // 只有超过自然停驻点仍在等待主界面时，才提示“正在准备界面”
  if (!slowHintShown && revealAt == null && elapsed > holdMs + 300) {
    slowHintShown = true;
    slowHint.classList.add('is-on');
  }

  if (revealAt != null && exit >= 1) {
    finished = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.cc.splashDone();
    return;
  }

  degrade(now);
}

function beginReveal() {
  if (finished || revealAt != null) return;
  document.documentElement.classList.add('revealing');
  document.body.classList.add('revealing');
  revealAt = performance.now();
  window.cc.splashRevealStarted();
}

function startPoster() {
  document.body.classList.add('mode-poster');
  window.cc.onSplashReveal(() => {
    if (finished) return;
    document.documentElement.classList.add('revealing');
    document.body.classList.add('revealing', 'poster-out');
    if (backingEl) {
      backingEl.style.transition = 'opacity 0.18s ease';
      backingEl.style.opacity = '0';
    }
    if (plateEl) {
      plateEl.style.transition = 'opacity 0.18s ease';
      plateEl.style.opacity = '0';
    }
    window.cc.splashRevealStarted();
    window.setTimeout(() => {
      if (finished) return;
      finished = true;
      window.cc.splashDone();
    }, 200);
  });
  requestAnimationFrame(() => {
    if (readySent) return;
    readySent = true;
    window.cc.splashReady({ reduced: true });
  });
}

function startWebGL() {
  programs = initGL();
  if (!programs) {
    startPoster();
    return;
  }
  resizeGL();
  buildParticles();
  render(0, 0);
  document.body.classList.add('gl-ready');

  window.cc.onSplashReveal(() => beginReveal());

  startAt = performance.now();
  raf = requestAnimationFrame(frame);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (readySent) return;
      readySent = true;
      window.cc.splashReady({ reduced: false });
    });
  });
}

canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  if (!readySent || finished) return;
  finished = true;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  window.cc.splashDone();
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (!programs || finished) return;
    resizeGL();
    const elapsed = performance.now() - startAt;
    const t = Math.min(elapsed / 1000, holdMs / 1000);
    const exit = revealAt == null ? 0 : clamp((performance.now() - revealAt) / exitMs, 0, 1);
    render(t, exit);
  }, 80);
});

if (reducedMotion) {
  startPoster();
} else {
  // 先让内联深墨海报完成一次绘制，再创建 GL 上下文/编译着色器，
  // 避免首帧前出现桌面空窗。
  requestAnimationFrame(() => {
    setTimeout(() => {
      gl = canvas.getContext('webgl2', GL_OPTIONS);
      if (!gl) {
        startPoster();
        return;
      }
      startWebGL();
    }, 0);
  });
}
