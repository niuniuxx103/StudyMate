import { MOON_THEME } from './moon-theme';

export type MoonQuality = 'full' | 'lite';
/** idle：夜色；expanding：全页显影中；expanded：整页已显影；recalling：内收中 */
export type MoonPhase = 'idle' | 'expanding' | 'expanded' | 'recalling';

export type MoonScene = {
  /** 空闲 / 页面隐藏时停帧，画面冻结在最后一帧 */
  setActive(active: boolean): void;
  /** 精简档：静态夜色 + 月光晕，不跑风、粒子和显影 */
  setQuality(quality: MoonQuality): void;
  /** 指针位置（宿主 CSS 像素，左上原点） */
  pointerMove(x: number, y: number): void;
  pointerLeave(): void;
  /** 长按触发：第一次扩散，第二次回收 */
  toggleDiffusion(): void;
  phase(): MoonPhase;
  dispose(): void;
};

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  seed: number;
  color: readonly [number, number, number];
  /** 笔触走向（弧度）：跟随运动方向 */
  angle: number;
  /** 笔触长宽比，1 为圆斑 */
  aspect: number;
  /** 0 散景 / 1 笔触 / 2 星芒 */
  kind: number;
  stampR: number;
  stampA: number;
  age: number;
  life: number;
  recall: boolean;
  delay: number;
  dead: boolean;
};

/** 迸发 / 内收的流光星屑：只做视觉，不参与显影遮罩 */
type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  seed: number;
  color: readonly [number, number, number];
  angle: number;
  aspect: number;
  kind: number;
  age: number;
  life: number;
  converge: boolean;
};

/** 指针显影印子：在遮罩上叠一团柔光，让整片夜色散开 */
type RevealStamp = {
  x: number;
  y: number;
  /** 显影半径（CSS 像素） */
  r: number;
  /** 叠加强度 */
  w: number;
};

/** 从油画里取的颜料色：赭石/土黄/月白 + 青绿/靛蓝，避免一片死白 */
const PAINT_WARM: ReadonlyArray<readonly [number, number, number]> = [
  [0.64, 0.34, 0.10],
  [0.48, 0.22, 0.07],
  [0.74, 0.52, 0.18],
  [0.58, 0.42, 0.15],
  [0.42, 0.38, 0.11]
];
const PAINT_COOL: ReadonlyArray<readonly [number, number, number]> = [
  [0.13, 0.30, 0.28],
  [0.17, 0.24, 0.42],
  [0.25, 0.36, 0.19]
];
const pickPaint = (r: number, warm = 0.72): readonly [number, number, number] => {
  if (r < warm) {
    const i = Math.min(PAINT_WARM.length - 1, Math.floor((r / warm) * PAINT_WARM.length));
    return PAINT_WARM[i];
  }
  const q = (r - warm) / Math.max(0.0001, 1 - warm);
  const j = Math.min(PAINT_COOL.length - 1, Math.floor(q * PAINT_COOL.length));
  return PAINT_COOL[j];
};

const MAX_CANVAS_WIDTH = 2200;
const RESOLUTION_SCALE = 0.85;
const MASK_SCALE = 0.4;
const FRAME_MS = 1000 / 30;
const MAX_STEP = 0.1;
const MAX_POINTS = 2200;
/** 每个粒子：x,y,size,alpha,seed,r,g,b,angle,aspect,kind,pad */
const POINT_FLOATS = 12;
const POINT_STRIDE = POINT_FLOATS * 4;
const MOON_DUST = 640;
const MAX_DIFFUSE = 980;
const MAX_SPARKS = 760;
/** 指针显影：单枚印子的叠加强度 / 印间距占半径比例 / 每批印子数 */
const REVEAL_STRENGTH = 0.72;
const REVEAL_STEP_RATIO = 0.4;
const REVEAL_BATCH = 12;
const REVEAL_QUEUE_MAX = 72;
/** 全页扩散 / 内收时长（秒） */
const EXPAND_SEC = 2.4;
const RECALL_SEC = 2.0;

const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'low-power'
};

const QUAD_VERT = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const MAIN_FRAG = `
precision highp float;
uniform sampler2D u_base;
uniform sampler2D u_tree;
uniform sampler2D u_far;
uniform sampler2D u_near;
uniform sampler2D u_sky;
uniform sampler2D u_reveal;
uniform vec2 u_res;
uniform vec2 u_css;
uniform vec2 u_draw;
uniform vec2 u_offset;
uniform vec3 u_moon;
uniform float u_time;
uniform float u_wind;
uniform float u_revealOn;
uniform float u_spread;
uniform float u_maxR;
uniform float u_ring;
uniform float u_flash;
uniform float u_shockR;
uniform float u_shockA;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  vec2 screen = vec2(gl_FragCoord.x / u_res.x * u_css.x, (1.0 - gl_FragCoord.y / u_res.y) * u_css.y);
  vec2 uv = (screen - u_offset) / u_draw;
  vec2 pxUV = 1.0 / u_draw;
  vec2 cuv = clamp(uv, 0.0, 1.0);

  float mTree = texture2D(u_tree, cuv).r;
  float mFar = texture2D(u_far, cuv).r;
  float mNear = texture2D(u_near, cuv).r;
  float mSky = texture2D(u_sky, cuv).r;

  vec2 off = vec2(0.0);
  float gust = 0.55 + 0.45 * sin(uv.x * 5.0 - u_time * 0.85 + uv.y * 2.4);
  if (u_wind > 0.0) {
    // 近景草：高频团簇噪声 + 低频阵风，按 mask 的叶片细节分簇抖动
    float nA = noise(uv * vec2(36.0, 24.0) + vec2(u_time * 0.13, 0.0));
    float nB = noise(uv * vec2(104.0, 68.0) - vec2(u_time * 0.22, 1.7));
    float clump = (nA - 0.5) * 1.55 + (nB - 0.5) * 0.85
      + sin(u_time * 2.7 + uv.x * 48.0 + uv.y * 17.0) * 0.16;
    vec2 nearOff = vec2(clump * gust, 0.10 * sin(u_time * 1.6 + uv.y * 44.0)) * (8.0 * mNear);

    // 远景草：更慢、更小幅，形成视差
    float fA = noise(uv * vec2(20.0, 12.0) + vec2(u_time * 0.07, 3.1));
    float fB = noise(uv * vec2(58.0, 36.0) - vec2(u_time * 0.11, 0.0));
    vec2 farOff = vec2(((fA - 0.5) * 1.3 + (fB - 0.5) * 0.6) * gust,
      0.08 * sin(u_time * 1.2 + uv.y * 30.0)) * (4.2 * mFar);

    // 树冠：树顶弯得多、树根不动，叠一点高频颤动
    float bend = pow(clamp((0.50 - uv.y) / 0.42, 0.0, 1.0), 1.7);
    float flut = sin(u_time * 1.2 + uv.x * 15.0 + uv.y * 8.0) * 0.55
      + (noise(uv * vec2(24.0, 16.0) + u_time * 0.1) - 0.5) * 1.5;
    vec2 treeOff = vec2(flut * (0.6 + 0.4 * gust), 0.12 * sin(u_time * 0.85 + uv.x * 6.0))
      * (5.6 * mTree * bend);

    // 云带：只取亮云区域，缓慢横移
    vec2 skyOff = vec2(
      (noise(uv * vec2(3.4, 2.1) + vec2(u_time * 0.012, 0.0)) - 0.5) * 2.0,
      (noise(uv * vec2(2.6, 1.6) + vec2(5.1, u_time * 0.009)) - 0.5) * 0.7
    ) * (15.0 * mSky);

    off = (nearOff + farOff + treeOff + skyOff) * pxUV;
    off = clamp(off, -vec2(0.02), vec2(0.02));
  }

  vec3 raw = texture2D(u_base, uv + off).rgb;

  // 邻域轻锐化：抵消放大后的发糊，保住油画笔触；不再整体模糊
  vec3 b0 = texture2D(u_base, uv + off + vec2(pxUV.x * 1.1, 0.0)).rgb;
  vec3 b1 = texture2D(u_base, uv + off - vec2(pxUV.x * 1.1, 0.0)).rgb;
  vec3 b2 = texture2D(u_base, uv + off + vec2(0.0, pxUV.y * 1.1)).rgb;
  vec3 b3 = texture2D(u_base, uv + off - vec2(0.0, pxUV.y * 1.1)).rgb;
  vec3 softC = (raw + b0 + b1 + b2 + b3) * 0.2;
  vec3 crisp = clamp(raw + (raw - softC) * 0.42, 0.0, 1.35);
  // 夜色版：降饱和 + 深蓝绿，只压暗不抹掉轮廓
  float lum = dot(crisp, vec3(0.299, 0.587, 0.114));
  vec3 desat = mix(vec3(lum), crisp, 0.44);
  vec3 nightC = desat * vec3(0.205, 0.315, 0.350) + vec3(0.004, 0.014, 0.022);
  nightC *= 0.95;

  // 月亮：呼吸 + 三层径向衰减（核心 / 中层 / 环境），取代原来的硬边圆洞
  float md = length(screen - u_moon.xy) / max(1.0, u_moon.z);
  float breath = 0.84 + 0.09 * sin(u_time * 0.52) + 0.035 * sin(u_time * 0.19 + 2.1);
  float disc = 1.0 - smoothstep(0.62, 0.98, md);
  // 底图在月亮周围自带一圈亮色晕，夜色化后会变成青绿色圆环；压暗它，让加法光晕接手
  nightC *= mix(0.70, 1.0, smoothstep(0.82, 2.85, md));
  float g1 = pow(max(0.0, 1.0 - md / 2.6), 2.0);
  float g2 = pow(max(0.0, 1.0 - md / 6.5), 2.2);
  float g3 = pow(max(0.0, 1.0 - md / 22.0), 2.2);
  vec2 suv = gl_FragCoord.xy / u_res;
  vec2 rpx = 2.0 / u_res;
  float reveal = u_revealOn * (
    texture2D(u_reveal, suv).r * 2.0
    + texture2D(u_reveal, suv + vec2(rpx.x, 0.0)).r
    + texture2D(u_reveal, suv - vec2(rpx.x, 0.0)).r
  ) / 4.0;
  // 全页显影：以月亮为圆心的径向光幕，边缘柔和并带噪声起伏，避免规则圆形
  float rd = length(screen - u_moon.xy);
  float ang = atan(screen.y - u_moon.y, screen.x - u_moon.x);
  float wob = (noise(vec2(ang * 2.6, u_spread * 5.0)) - 0.5) * 96.0
    + (noise(screen * 0.014 + vec2(u_time * 0.07, 3.0)) - 0.5) * 30.0;
  float frontR = mix(u_moon.z * 1.05, u_maxR, u_spread) + wob * smoothstep(0.02, 0.3, u_spread);
  float edge = 96.0 + 46.0 * noise(vec2(ang * 3.2, u_spread * 3.0));
  float radial = (1.0 - smoothstep(frontR - edge, frontR, rd)) * smoothstep(0.0, 0.06, u_spread);
  float lit = clamp(max(reveal * 1.15, max(g1 * 0.12, radial)), 0.0, 1.0);
  // 显影色：保留油画的青绿与暖黄，但整体压到月夜亮度，保证浅色正文仍可读
  vec3 dayC = mix(crisp, vec3(lum), 0.10);
  dayC = dayC * vec3(0.70, 0.78, 0.79) + vec3(0.012, 0.020, 0.024);
  vec3 col = mix(nightC, dayC, smoothstep(0.02, 0.92, lit));
  // 月盘：压成暖奶油色并叠一层月海纹理，避免加法光晕把月亮烧成白饼
  float maria = noise(screen * 0.028 + 4.3) * 0.6 + noise(screen * 0.062 + 9.1) * 0.4;
  vec3 moonTone = crisp * vec3(0.92, 0.91, 0.84) * (0.90 + 0.10 * maria);
  col = mix(col, moonTone, disc * 0.72);
  // 月光雾：用低频噪声模拟云层与大气对光晕的遮挡，避免像贴了一个圆
  float haze = 0.84 + 0.34 * noise(screen * 0.0042 + vec2(u_time * 0.018, 2.3));
  vec3 halo = vec3(1.0, 0.93, 0.76) * g1 * 0.30
    + vec3(1.0, 0.85, 0.60) * g2 * 0.23
    + vec3(0.55, 0.78, 0.88) * g3 * 0.14;
  // 显影后画面本身已亮，光晕减半；月盘内部再压掉光晕，保住月面细节
  float nightK = 1.0 - lit * 0.5;
  col += halo * breath * haze * nightK * (1.0 - disc * 0.86);
  // 最外层用 screen 轻提亮，让月光真正铺进云层与远山，而不是只裹一圈
  float amb = g3 * 0.28 * breath * haze * (1.0 - lit * 0.55) * (1.0 - disc * 0.9);
  col = 1.0 - (1.0 - col) * (1.0 - vec3(0.48, 0.62, 0.66) * amb);

  // 显影前沿：暖金光环，随扩散/内收一起移动
  float ringW = 54.0 + 46.0 * (1.0 - abs(u_spread * 2.0 - 1.0));
  float rq = (rd - frontR) / ringW;
  float ring = exp(-rq * rq);
  col += vec3(1.0, 0.91, 0.70) * ring * u_ring * 0.34;
  col += vec3(0.95, 0.98, 1.0) * pow(ring, 6.0) * u_ring * 0.34;

  // 全页时的一次性冲击环与短促提亮
  float sq = (rd - u_shockR) / 46.0;
  float shock = exp(-sq * sq);
  col += vec3(1.0, 0.96, 0.86) * shock * u_shockA * 0.75;
  col += vec3(1.0, 0.95, 0.82) * u_flash * 0.12;

  vec2 vq = screen / u_css - 0.5;
  col *= 1.0 - 0.22 * dot(vq, vq) * 1.6;
  float grain = hash(gl_FragCoord.xy + fract(u_time) * vec2(37.0, 17.0));
  col += (grain - 0.5) * 0.012;
  gl_FragColor = vec4(col, 1.0);
}
`;

const FADE_FRAG = `
precision mediump float;
uniform float u_decay;
void main() {
  gl_FragColor = vec4(0.0, 0.0, 0.0, u_decay);
}
`;

const DOTS_VERT = `
attribute vec2 a_pos;
attribute float a_size;
attribute float a_alpha;
attribute float a_seed;
attribute vec3 a_color;
attribute float a_angle;
attribute vec2 a_shape;
attribute float a_dry;
uniform vec2 u_css;
uniform float u_scale;
varying float v_alpha;
varying float v_seed;
varying vec3 v_color;
varying float v_angle;
varying float v_aspect;
varying float v_kind;
varying float v_dry;
void main() {
  gl_Position = vec4(a_pos.x / u_css.x * 2.0 - 1.0, 1.0 - a_pos.y / u_css.y * 2.0, 0.0, 1.0);
  gl_PointSize = max(1.0, a_size * u_scale);
  v_alpha = a_alpha;
  v_seed = a_seed;
  v_color = a_color;
  v_angle = a_angle;
  v_aspect = max(1.0, a_shape.x);
  v_kind = a_shape.y;
  v_dry = a_dry;
}
`;

const DOTS_FRAG = `
precision highp float;
uniform float u_time;
uniform float u_white;
varying float v_alpha;
varying float v_seed;
varying vec3 v_color;
varying float v_angle;
varying float v_aspect;
varying float v_kind;
varying float v_dry;

float rnd1(float n) { return fract(sin(n) * 43758.5453123); }

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  // 把点精灵转到笔触走向上，长边永远顺着运动方向
  float ca = cos(v_angle);
  float sa = sin(v_angle);
  vec2 r = vec2(q.x * ca + q.y * sa, -q.x * sa + q.y * ca);

  // 慢呼吸 + 轻微闪烁，让颜料是活的
  float tw = 0.72 + 0.28 * sin(u_time * (0.55 + v_seed * 1.6) + v_seed * 6.2831);
  tw = clamp(tw, 0.42, 1.1);

  vec3 col;
  float a;

  if (v_kind > 2.5) {
    // 笔尖压印：13 束刷毛，干笔时部分刷毛整根断掉，形成连续的飞白丝
    float halfW = 1.0 / max(1.0, v_aspect);
    float tx = r.x * 0.5 + 0.5;
    float taper = mix(0.80, 1.0, smoothstep(0.0, 0.22, tx))
      * mix(1.0, 0.62, smoothstep(0.60, 1.0, tx));
    float d = abs(r.y) / max(0.10, halfW * taper);
    float body = smoothstep(1.0, 0.85, d) * smoothstep(1.02, 0.94, abs(r.x));
    float fiberId = floor((r.y * 0.5 + 0.5) * 13.0);
    float hs = rnd1(fiberId * 12.9898 + v_seed * 78.233);
    float alive = step(0.52 - v_dry * 0.42, hs);
    float fiber = mix(0.06, 1.0, alive) * (0.66 + 0.34 * sin(r.y * 46.0 + v_seed * 26.0));
    fiber *= 0.72 + 0.28 * rnd1(fiberId * 3.3 + v_seed * 19.0);
    // 纸面颗粒：细密的明暗麻点，避免整块颜料像矢量色块
    float grain = 0.80 + 0.20 * rnd1(
      floor((r.x * 0.5 + 0.5) * 72.0) * 1.7 + floor((r.y * 0.5 + 0.5) * 11.0) * 13.1 + v_seed * 7.0
    );
    // 颜料在笔尖边缘更薄，中间厚涂
    float load = mix(0.45, 1.0, smoothstep(1.0, 0.35, d));
    col = mix(v_color * 0.62, v_color * 1.06, smoothstep(-1.0, 0.9, r.y));
    col += vec3(1.0, 0.95, 0.86) * exp(-pow((r.y - 0.22) * 3.0, 2.0)) * 0.05;
    a = body * fiber * load * grain * v_alpha;
  } else if (v_kind > 1.5) {
    // 星芒：细十字 + 亮核，只给少数粒子
    float d = length(q);
    float core = smoothstep(0.36, 0.0, d);
    float cross = exp(-abs(q.y) * 15.0) * exp(-abs(q.x) * 2.0)
      + exp(-abs(q.x) * 15.0) * exp(-abs(q.y) * 2.0);
    col = v_color * core * 1.15 + vec3(1.0, 0.96, 0.86) * cross * 0.55;
    a = (core + cross * 0.65) * v_alpha * tw;
  } else if (v_kind > 0.5) {
    // 油画笔触：沿走向拉长，起笔饱满、收笔渐细，内部有刷毛与冷暖过渡
    float halfW = 1.35 / v_aspect;
    float t = clamp(r.x * 0.5 + 0.5, 0.0, 1.0);
    // 笔触：一端略钝、尾端收锋，像一笔抹开的颜料而不是流星
    float taper = mix(0.88, 1.0, smoothstep(0.0, 0.16, t))
      * mix(1.0, 0.34, smoothstep(0.72, 1.0, t));
    // 刷毛：细密条纹把整块颜料打散成丝，避免像塑料胶囊
    float bristle = 0.62 + 0.38 * sin(r.y * (19.0 + v_seed * 14.0) + v_seed * 31.0);
    float rough = (rnd1(v_seed * 91.7 + 3.1) - 0.5) * 0.16;
    float edgeN = 1.0 + (rnd1(v_seed * 17.3 + floor(r.x * 4.0) * 2.7) - 0.5) * 0.24;
    float d = abs(r.y) / max(0.02, halfW * taper * bristle * edgeN) + rough * abs(r.x);
    float body = 1.0 - smoothstep(0.42, 1.0, d);
    body *= smoothstep(1.0, 0.82, abs(r.x));
    // 内部：一侧厚涂提亮，另一侧沉淀，形成颜料的体积感（提亮不越过纯色，避免发白）
    float lift = smoothstep(-0.85, 0.9, r.y / max(0.02, halfW));
    vec3 tint = mix(v_color * 0.46, v_color * 1.06, lift);
    float spec = exp(-pow((r.y / max(0.02, halfW) - 0.35) * 3.2, 2.0)) * body;
    // 笔触外圈一层很淡的湿边，让颜料与夜色之间有过渡
    float glow = smoothstep(1.7, 0.0, d) * 0.16;
    col = tint + vec3(1.0, 0.94, 0.82) * spec * 0.12;
    a = (body + glow) * v_alpha * tw + spec * v_alpha * 0.08;
  } else {
    // 散景颜料：大而虚的圆斑，制造景深与空气感
    float d = length(q);
    float body = smoothstep(1.0, 0.55, d);
    float rim = smoothstep(1.0, 0.87, d) * smoothstep(0.6, 0.92, d);
    col = v_color * (0.58 + 0.45 * rim);
    a = (body * 0.4 + rim * 0.4) * v_alpha * tw;
  }

  if (u_white > 0.5) {
    // 显影遮罩：同一枚笔尖的形状，边缘跟笔锋一致
    gl_FragColor = vec4(vec3(a), a);
    return;
  }
  gl_FragColor = vec4(col * a, a);
}
`;

const EMBER_VERT = `
attribute float a_seed;
uniform vec2 u_css;
uniform vec3 u_moon;
uniform float u_time;
uniform float u_scale;
varying float v_alpha;
varying float v_seed;
varying vec3 v_color;
varying float v_angle;
varying float v_aspect;
varying float v_kind;
varying float v_dry;
float h(float n) { return fract(sin(n) * 43758.5453123); }
vec3 paintColor(float r) {
  if (r < 0.22) return vec3(1.0, 0.90, 0.68);
  if (r < 0.50) return vec3(1.0, 0.78, 0.44);
  if (r < 0.66) return vec3(0.96, 0.66, 0.32);
  if (r < 0.80) return vec3(0.70, 0.90, 0.64);
  if (r < 0.91) return vec3(0.46, 0.83, 0.79);
  return vec3(0.70, 0.80, 0.95);
}
void main() {
  float r1 = h(a_seed * 12.9898);
  float r2 = h(a_seed * 78.233);
  float r3 = h(a_seed * 37.719);
  float r4 = h(a_seed * 11.135);
  float r5 = h(a_seed * 3.117);
  float r6 = h(a_seed * 9.713);

  vec2 pos;
  float near = step(r3, 0.42);
  if (near > 0.5) {
    // 月亮周围的近轨尘埃：绕着月晕缓慢漂移
    float ang = r1 * 6.2831 + u_time * (0.02 + r2 * 0.05);
    float rad = (0.8 + r2 * 3.4) * u_moon.z;
    float rise = mod(u_time * (3.0 + r4 * 7.0) + r5 * 260.0, u_moon.z * 5.0);
    pos = u_moon.xy + vec2(cos(ang) * rad, sin(ang) * rad * 0.62 - rise * 0.32);
  } else {
    // 全页微尘：极缓慢上浮并轻微横向游移，让整页都有颗粒质感
    float drift = u_time * (1.6 + r4 * 5.0) + r5 * u_css.y;
    pos = vec2(
      r5 * u_css.x + sin(u_time * 0.35 + r6 * 6.2831) * 9.0,
      mod(r6 * u_css.y - drift, u_css.y)
    );
  }

  float d = length(pos - u_moon.xy) / max(1.0, u_moon.z);
  float bokeh = step(0.94, r6);
  float glint = step(0.9, r2) * (1.0 - bokeh);
  v_alpha = mix(0.22 + r4 * 0.26, 0.36 + r4 * 0.28, near)
    * (1.0 - 0.34 * smoothstep(2.6, 8.0, d)) * mix(1.0, 0.3, bokeh);
  gl_Position = vec4(pos.x / u_css.x * 2.0 - 1.0, 1.0 - pos.y / u_css.y * 2.0, 0.0, 1.0);
  gl_PointSize = max(1.0, (3.6 + 4.2 * pow(r3, 1.7)) * mix(1.0, 2.3, bokeh) * u_scale);
  v_seed = a_seed;
  v_color = paintColor(r5);
  // 静态微尘的走向按种子固定，极慢转动，避免整页同向
  v_angle = r1 * 6.2831 + u_time * (0.03 + r2 * 0.05);
  v_aspect = mix(1.7 + r2 * 2.0, 1.0, bokeh);
  v_kind = mix(mix(1.0, 2.0, glint), 0.0, bokeh);
  v_dry = 0.0;
}
`;

const EMBER_FRAG = DOTS_FRAG;

type ProgramInfo = {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
};

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[moon] shader compile failed', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext,
  fragSource: string,
  attribs: Record<string, number>,
  uniformNames: string[]
): ProgramInfo | null {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, QUAD_VERT);
  if (!vertex) return null;
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragSource);
  if (!fragment) {
    gl.deleteShader(vertex);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  for (const name of Object.keys(attribs)) gl.bindAttribLocation(program, attribs[name], name);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[moon] program link failed', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

/** 指针显影：一批柔光印子叠进遮罩，边缘用噪声咬碎，避免正圆与硬边 */
const STAMP_FRAG = `
precision mediump float;
uniform vec2 u_css;
uniform vec2 u_mask;
uniform vec4 u_p0;
uniform vec4 u_p1;
uniform vec4 u_p2;
uniform vec4 u_p3;
uniform vec4 u_p4;
uniform vec4 u_p5;
uniform vec4 u_p6;
uniform vec4 u_p7;
uniform vec4 u_p8;
uniform vec4 u_p9;
uniform vec4 u_p10;
uniform vec4 u_p11;

float h1(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float n2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = h1(i);
  float b = h1(i + vec2(1.0, 0.0));
  float c = h1(i + vec2(0.0, 1.0));
  float d = h1(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.6;
  for (int i = 0; i < 3; i++) {
    v += amp * n2(p);
    p *= 2.07;
    amp *= 0.5;
  }
  return v;
}

float stamp(vec4 P, vec2 frag) {
  if (P.w <= 0.002) return 0.0;
  vec2 q = (frag - P.xy) / max(1.0, P.z);
  float dist = length(q);
  if (dist > 1.3) return 0.0;
  float seed = fract(P.z * 0.0137 + P.x * 0.0011);
  float n = fbm(q * 2.2 + vec2(seed * 17.0, seed * 9.0));
  dist += (n - 0.5) * 0.44;
  float body = smoothstep(1.0, 0.0, dist);
  body = pow(body, 0.72);
  return body * P.w;
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x / max(1.0, u_mask.x) * u_css.x, u_css.y - gl_FragCoord.y / max(1.0, u_mask.y) * u_css.y);
  float a = stamp(u_p0, frag) + stamp(u_p1, frag) + stamp(u_p2, frag) + stamp(u_p3, frag)
    + stamp(u_p4, frag) + stamp(u_p5, frag) + stamp(u_p6, frag) + stamp(u_p7, frag)
    + stamp(u_p8, frag) + stamp(u_p9, frag) + stamp(u_p10, frag) + stamp(u_p11, frag);
  if (a <= 0.002) discard;
  gl_FragColor = vec4(a, a, a, a);
}
`;

export function createMoonScene(canvas: HTMLCanvasElement, onFail?: () => void): MoonScene | null {
  const gl = (canvas.getContext('webgl2', CONTEXT_OPTIONS) ??
    canvas.getContext('webgl', CONTEXT_OPTIONS)) as WebGLRenderingContext | null;
  if (!gl) return null;

  let ready = false;
  let active = false;
  let disposed = false;
  let raf = 0;
  let lastRender = 0;
  let time = 0;
  let cssW = 0;
  let cssH = 0;
  let maskW = 0;
  let maskH = 0;
  let drawW = 0;
  let drawH = 0;
  let offsetX = 0;
  let offsetY = 0;
  let quality: MoonQuality = 'full';
  let wind = 1;
  let revealOn = 1;
  let phase: MoonPhase = 'idle';
  /** 0→1：径向显影光幕推进进度（半径非线性，后段加速） */
  let spread = 0;
  /** 当前阶段的计时（秒） */
  let phaseT = 0;
  /** 月亮到最远角的距离，保证 spread=1 时整页无死角 */
  let maxSpreadR = 1;
  let ringA = 0;
  let flash = 0;
  let shockR = 0;
  let shockA = 0;
  let burstFired = false;
  let implodeFired = false;
  let clearMask = true;

  const moon = { x: 0, y: 0, r: 1 };

  const diffuse: Particle[] = [];
  const sparks: Spark[] = [];
  /** 指针显影：待提交的柔光印子，以及上一次落印的位置 */
  const revealQueue: RevealStamp[] = [];
  const revealMark = { x: 0, y: 0, has: false };
  /** 指针停留时持续补印，让光标下的夜色一直保持散开 */
  const hover = { x: 0, y: 0, active: false, lastAt: 0 };

  const programs: {
    main: ProgramInfo | null;
    fade: ProgramInfo | null;
    dots: ProgramInfo | null;
    ember: ProgramInfo | null;
    stamp: ProgramInfo | null;
  } = { main: null, fade: null, dots: null, ember: null, stamp: null };

  let baseTex: WebGLTexture | null = null;
  let treeTex: WebGLTexture | null = null;
  let farTex: WebGLTexture | null = null;
  let nearTex: WebGLTexture | null = null;
  let skyTex: WebGLTexture | null = null;
  let revealTex: WebGLTexture | null = null;
  let maskFbo: WebGLFramebuffer | null = null;
  let quadBuffer: WebGLBuffer | null = null;
  let pointBuffer: WebGLBuffer | null = null;
  let emberBuffer: WebGLBuffer | null = null;

  const pointData = new Float32Array(MAX_POINTS * POINT_FLOATS);

  const images = [MOON_THEME.base.src, ...Object.values(MOON_THEME.masks)].map((src) => {
    const image = new Image();
    image.decoding = 'async';
    image.src = src;
    return image;
  });

  const texFromImage = (image: HTMLImageElement, format: number) => {
    const texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, format, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  };

  const buildResources = () => {
    programs.main = createProgram(gl, MAIN_FRAG, { a_pos: 0 }, [
      'u_base', 'u_tree', 'u_far', 'u_near', 'u_sky', 'u_reveal',
      'u_res', 'u_css', 'u_draw', 'u_offset', 'u_moon', 'u_time', 'u_wind', 'u_revealOn',
      'u_spread', 'u_maxR', 'u_ring', 'u_flash', 'u_shockR', 'u_shockA'
    ]);
    programs.dots = createProgramWithVertex(gl, DOTS_VERT, DOTS_FRAG, ['u_css', 'u_scale', 'u_time', 'u_white']);
    programs.ember = createProgramWithVertex(gl, EMBER_VERT, EMBER_FRAG, ['u_css', 'u_moon', 'u_time', 'u_scale']);
    programs.fade = createProgram(gl, FADE_FRAG, { a_pos: 0 }, ['u_decay']);
    programs.stamp = createProgram(gl, STAMP_FRAG, { a_pos: 0 }, [
      'u_css', 'u_mask',
      'u_p0', 'u_p1', 'u_p2', 'u_p3', 'u_p4', 'u_p5',
      'u_p6', 'u_p7', 'u_p8', 'u_p9', 'u_p10', 'u_p11'
    ]);

    if (!programs.main || !programs.dots || !programs.ember || !programs.fade || !programs.stamp) return false;

    quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    pointBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, pointData, gl.DYNAMIC_DRAW);

    emberBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, emberBuffer);
    const seeds = new Float32Array(MOON_DUST);
    for (let i = 0; i < MOON_DUST; i += 1) seeds[i] = Math.random() * 100;
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

    baseTex = texFromImage(images[0], gl.RGBA);
    treeTex = texFromImage(images[1], gl.LUMINANCE);
    farTex = texFromImage(images[2], gl.LUMINANCE);
    nearTex = texFromImage(images[3], gl.LUMINANCE);
    skyTex = texFromImage(images[4], gl.LUMINANCE);

    revealTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, revealTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    maskFbo = gl.createFramebuffer();

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    return Boolean(baseTex && treeTex && farTex && nearTex && skyTex && revealTex && maskFbo);
  };

  const syncSize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return false;
    cssW = width;
    cssH = height;
    const ratio = Math.min(RESOLUTION_SCALE, MAX_CANVAS_WIDTH / width);
    const bw = Math.max(1, Math.round(width * ratio));
    const bh = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const nextMaskW = Math.max(96, Math.round(width * MASK_SCALE));
    const nextMaskH = Math.max(96, Math.round(height * MASK_SCALE));
    if (nextMaskW !== maskW || nextMaskH !== maskH) {
      maskW = nextMaskW;
      maskH = nextMaskH;
      if (revealTex && maskFbo) {
        gl.bindTexture(gl.TEXTURE_2D, revealTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, maskW, maskH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, revealTex, 0);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }
    const scale = Math.max(width / MOON_THEME.base.w, height / MOON_THEME.base.h);
    drawW = MOON_THEME.base.w * scale;
    drawH = MOON_THEME.base.h * scale;
    offsetX = (width - drawW) / 2;
    offsetY = (height - drawH) / 2;
    moon.x = offsetX + MOON_THEME.moon.x * drawW;
    moon.y = offsetY + MOON_THEME.moon.y * drawH;
    moon.r = MOON_THEME.moon.r * drawW;
    const farCorner = Math.max(
      Math.hypot(moon.x, moon.y),
      Math.hypot(width - moon.x, moon.y),
      Math.hypot(moon.x, height - moon.y),
      Math.hypot(width - moon.x, height - moon.y)
    );
    maxSpreadR = Math.max(moon.r * 2, farCorner * 1.18);
    return true;
  };

  const drawQuad = (info: ProgramInfo) => {
    if (!quadBuffer) return;
    gl.useProgram(info.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  /** 显影半径跟着窗口尺寸走：桌面上一片约 300–350px 的夜色被整片揭开 */
  const revealRadius = () => Math.max(120, Math.min(cssW, cssH) * 0.19);

  /** 把一枚显影印子放进队列；队列过长时丢弃最旧的 */
  const enqueueReveal = (x: number, y: number, r: number, w: number) => {
    if (revealQueue.length >= REVEAL_QUEUE_MAX) revealQueue.shift();
    revealQueue.push({ x, y, r, w });
  };

  /** 把排队的印子叠进显影遮罩：加法混合，整片区域一起亮起而不是一道笔迹 */
  const flushReveal = () => {
    const prog = programs.stamp;
    if (!prog || quality !== 'full' || !revealQueue.length) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(prog.program);
    gl.uniform2f(prog.uniforms.u_css, cssW, cssH);
    gl.uniform2f(prog.uniforms.u_mask, maskW, maskH);
    while (revealQueue.length) {
      const batch = revealQueue.splice(0, REVEAL_BATCH);
      for (let i = 0; i < REVEAL_BATCH; i += 1) {
        const p = batch[i];
        const location = prog.uniforms[`u_p${i}`];
        if (p) gl.uniform4f(location, p.x, p.y, p.r, p.w);
        else gl.uniform4f(location, 0, 0, 0, 0);
      }
      drawQuad(prog);
    }
  };

  const bindPoints = (info: ProgramInfo) => {
    if (!pointBuffer) return;
    gl.useProgram(info.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, POINT_STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, POINT_STRIDE, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, POINT_STRIDE, 12);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, POINT_STRIDE, 16);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, POINT_STRIDE, 20);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, POINT_STRIDE, 32);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 2, gl.FLOAT, false, POINT_STRIDE, 36);
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 1, gl.FLOAT, false, POINT_STRIDE, 44);
  };

  const emit = () => {
    diffuse.length = 0;
    const count = quality === 'full' ? MAX_DIFFUSE : 0;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      // 速度分层：近处细密，远处少量高速粒子，铺满整页
      const speed = 110 + Math.pow(Math.random(), 0.55) * 780;
      const roll = Math.random();
      diffuse.push({
        x: moon.x + Math.cos(angle) * moon.r * 0.55,
        y: moon.y + Math.sin(angle) * moon.r * 0.55,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.85,
        size: 12 + 14 * Math.pow(Math.random(), 1.6),
        alpha: 0.66 + Math.random() * 0.26,
        seed: Math.random(),
        color: pickPaint(Math.random(), 0.7),
        angle: angle + (Math.random() - 0.5) * 0.6,
        aspect: 1.8 + Math.random() * 1.8,
        kind: roll < 0.1 ? 2 : roll < 0.22 ? 0 : 1,
        stampR: 7 + Math.random() * 9,
        stampA: 0.04 + Math.random() * 0.05,
        age: 0,
        life: 6 + Math.random() * 4.5,
        recall: false,
        delay: 0,
        dead: false
      });
    }
  };

  const recall = () => {
    for (const p of diffuse) {
      p.recall = true;
      p.delay = Math.random() * 1.2;
      p.age = 0;
    }
    phase = 'recalling';
    phaseT = 0;
    implodeFired = false;
    ringA = 1;
    // 清掉鼠标笔触，内收完全交给径向光幕，避免残留亮斑
    clearMask = true;
  };

  /** 全页铺开时的迸发：星屑从整页各处向外炸开 */
  const spawnBurst = () => {
    if (quality !== 'full') return;
    const count = 520;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const rad = maxSpreadR * (0.10 + 0.86 * Math.sqrt(Math.random()));
      const speed = 70 + Math.random() * 430;
      const roll = Math.random();
      sparks.push({
        x: moon.x + Math.cos(angle) * rad,
        y: moon.y + Math.sin(angle) * rad,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.9,
        size: 11 + 12 * Math.pow(Math.random(), 1.6),
        alpha: 0.78 + Math.random() * 0.22,
        seed: Math.random(),
        color: pickPaint(Math.random(), 0.86),
        angle: angle + (Math.random() - 0.5) * 0.5,
        aspect: 1.9 + Math.random() * 1.8,
        kind: roll < 0.14 ? 2 : roll < 0.26 ? 0 : 1,
        age: 0,
        life: 0.9 + Math.random() * 1.3,
        converge: false
      });
    }
    // 月亮近处一圈更快的亮屑
    for (let i = 0; i < 140; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 240 + Math.random() * 520;
      const roll = Math.random();
      sparks.push({
        x: moon.x + Math.cos(angle) * moon.r * 0.7,
        y: moon.y + Math.sin(angle) * moon.r * 0.7,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.9,
        size: 12 + 12 * Math.pow(Math.random(), 1.6),
        alpha: 0.82 + Math.random() * 0.18,
        seed: Math.random(),
        color: pickPaint(Math.random(), 0.92),
        angle: angle + (Math.random() - 0.5) * 0.4,
        aspect: 2.0 + Math.random() * 1.8,
        kind: roll < 0.16 ? 2 : 1,
        age: 0,
        life: 0.7 + Math.random() * 1.0,
        converge: false
      });
    }
    if (sparks.length > MAX_SPARKS) sparks.splice(0, sparks.length - MAX_SPARKS);
  };

  /** 内收收尾：满页星屑向月亮回卷 */
  const spawnImplode = () => {
    if (quality !== 'full') return;
    for (let i = 0; i < 320; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const rad = maxSpreadR * (0.30 + 0.55 * Math.sqrt(Math.random()));
      const speed = 300 + Math.random() * 520;
      const roll = Math.random();
      sparks.push({
        x: moon.x + Math.cos(angle) * rad,
        y: moon.y + Math.sin(angle) * rad,
        vx: -Math.cos(angle) * speed,
        vy: -Math.sin(angle) * speed * 0.9,
        size: 11 + 12 * Math.pow(Math.random(), 1.6),
        alpha: 0.78 + Math.random() * 0.22,
        seed: Math.random(),
        color: pickPaint(Math.random(), 0.88),
        // 内收时笔触顺着回卷方向
        angle: angle + Math.PI + (Math.random() - 0.5) * 0.5,
        aspect: 1.9 + Math.random() * 1.8,
        kind: roll < 0.14 ? 2 : roll < 0.24 ? 0 : 1,
        age: 0,
        life: 0.65 + Math.random() * 0.75,
        converge: true
      });
    }
    if (sparks.length > MAX_SPARKS) sparks.splice(0, sparks.length - MAX_SPARKS);
  };

  const updateParticles = (dt: number) => {
    // 扩散粒子：从月亮向外铺满整页，内收时加速回月亮
    for (const p of diffuse) {
      p.age += dt;
      if (p.recall) {
        if (p.age < p.delay) continue;
        const dx = moon.x - p.x;
        const dy = moon.y - p.y;
        const dist = Math.hypot(dx, dy) || 1;
        const acc = 1500;
        p.vx += (dx / dist) * acc * dt;
        p.vy += (dy / dist) * acc * dt;
        p.vx *= 1 - Math.min(1, dt * 1.9);
        p.vy *= 1 - Math.min(1, dt * 1.9);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (dist < moon.r * 0.55) p.dead = true;
      } else {
        const drag = 1 - Math.min(1, dt * 0.62);
        p.vx *= drag;
        p.vy *= drag;
        const curl = Math.sin(time * 0.8 + p.seed * 12.0) * 7;
        p.x += (p.vx + curl) * dt;
        p.y += (p.vy - 2.2) * dt;
        const mx = moon.r * 0.7;
        if (p.x < -mx || p.x > cssW + mx || p.y < -mx || p.y > cssH + mx) p.dead = true;
        // 显影稳定后，铺开的颜料逐渐退场，只留少量月尘
        if (p.age > p.life) p.dead = true;
      }
    }
    for (let i = diffuse.length - 1; i >= 0; i -= 1) if (diffuse[i].dead) diffuse.splice(i, 1);

    // 星屑：迸发时外扩，内收时回卷
    for (const s of sparks) {
      s.age += dt;
      if (s.converge) {
        const dx = moon.x - s.x;
        const dy = moon.y - s.y;
        const dist = Math.hypot(dx, dy) || 1;
        s.vx += (dx / dist) * 1500 * dt;
        s.vy += (dy / dist) * 1500 * dt;
        s.vx *= 1 - Math.min(1, dt * 1.5);
        s.vy *= 1 - Math.min(1, dt * 1.5);
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (dist < moon.r * 0.4) s.age = s.life;
      } else {
        const drag = 1 - Math.min(1, dt * 0.6);
        s.vx *= drag;
        s.vy *= drag;
        s.x += (s.vx + Math.sin(time * 1.7 + s.seed * 9.0) * 6) * dt;
        s.y += (s.vy - 8) * dt;
      }
    }
    for (let i = sparks.length - 1; i >= 0; i -= 1) if (sparks[i].age >= sparks[i].life) sparks.splice(i, 1);
  };

  /** 全页显影 / 内收的时间线与一次性特效 */
  const updateEffects = (dt: number) => {
    if (phase === 'expanding') {
      phaseT += dt;
      const t = Math.min(1, phaseT / EXPAND_SEC);
      // 后段加速：前 1/3 时间只推开一小片，越接近整页越快
      spread = Math.pow(t, 1.75);
      ringA = Math.min(1, ringA + dt * 5);
      if (!burstFired && spread >= 0.9) {
        burstFired = true;
        spawnBurst();
        flash = 1;
        shockR = moon.r * 0.8;
        shockA = 1;
      }
      if (t >= 1) {
        spread = 1;
        phase = 'expanded';
      }
    } else if (phase === 'recalling') {
      phaseT += dt;
      const t = Math.min(1, phaseT / RECALL_SEC);
      spread = 1 - Math.pow(t, 1.9);
      if (!implodeFired && t >= 0.86) {
        implodeFired = true;
        spawnImplode();
        flash = Math.max(flash, 0.6);
        shockR = maxSpreadR * 0.32;
        shockA = 0.9;
      }
      if (t >= 1) {
        spread = 0;
        phase = 'idle';
        clearMask = true;
        diffuse.length = 0;
        ringA = 0;
        flash = Math.max(flash, 0.22);
        shockR = moon.r * 0.6;
        shockA = 0.45;
      }
    } else if (phase === 'expanded') {
      ringA = Math.max(0, ringA - dt * 2.4);
    } else {
      ringA = Math.max(0, ringA - dt * 4);
    }
    flash = Math.max(0, flash - dt * 2.4);
    shockR += dt * Math.max(240, maxSpreadR * 1.9);
    shockA = Math.max(0, shockA - dt * 1.3);
  };

  const renderMask = () => {
    if (!programs.dots || !programs.fade || !maskFbo || !revealTex) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
    gl.viewport(0, 0, maskW, maskH);
    if (clearMask) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      clearMask = false;
    }

    // 空闲时缓慢回暗，指针离开后散开的夜色会自然合拢
    if (phase === 'idle') {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const fade = programs.fade;
      gl.useProgram(fade.program);
      gl.uniform1f(fade.uniforms.u_decay, 0.09);
      drawQuad(fade);
    }
    // 指针划过时落下的整片显影
    flushReveal();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const renderMain = () => {
    const main = programs.main;
    if (!main) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(main.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseTex);
    gl.uniform1i(main.uniforms.u_base, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, treeTex);
    gl.uniform1i(main.uniforms.u_tree, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, farTex);
    gl.uniform1i(main.uniforms.u_far, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, nearTex);
    gl.uniform1i(main.uniforms.u_near, 3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.uniform1i(main.uniforms.u_sky, 4);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, revealTex);
    gl.uniform1i(main.uniforms.u_reveal, 5);

    gl.uniform2f(main.uniforms.u_res, canvas.width, canvas.height);
    gl.uniform2f(main.uniforms.u_css, cssW, cssH);
    gl.uniform2f(main.uniforms.u_draw, drawW, drawH);
    gl.uniform2f(main.uniforms.u_offset, offsetX, offsetY);
    gl.uniform3f(main.uniforms.u_moon, moon.x, moon.y, moon.r);
    gl.uniform1f(main.uniforms.u_time, time);
    gl.uniform1f(main.uniforms.u_wind, wind);
    gl.uniform1f(main.uniforms.u_revealOn, revealOn);
    gl.uniform1f(main.uniforms.u_spread, spread);
    gl.uniform1f(main.uniforms.u_maxR, maxSpreadR);
    gl.uniform1f(main.uniforms.u_ring, ringA);
    gl.uniform1f(main.uniforms.u_flash, flash);
    gl.uniform1f(main.uniforms.u_shockR, shockR);
    gl.uniform1f(main.uniforms.u_shockA, shockA);
    drawQuad(main);
  };

  const renderDots = () => {
    const dots = programs.dots;
    if (!dots || !pointBuffer) return;
    let count = 0;
    for (const p of diffuse) {
      if (p.dead || p.recall || count >= MAX_POINTS) continue;
      const o = count * POINT_FLOATS;
      pointData[o] = p.x;
      pointData[o + 1] = p.y;
      pointData[o + 2] = p.size;
      pointData[o + 3] = p.alpha * Math.min(1, (1 - p.age / p.life) * 3.5);
      pointData[o + 4] = p.seed;
      pointData[o + 5] = p.color[0];
      pointData[o + 6] = p.color[1];
      pointData[o + 7] = p.color[2];
      // 以月亮为基准的放射方向再叠一个随机转角，避免整页笔触都朝上下
      pointData[o + 8] = Math.atan2(p.y - moon.y, p.x - moon.x) + p.seed * Math.PI;
      pointData[o + 9] = p.aspect;
      pointData[o + 10] = p.kind;
      pointData[o + 11] = 0;
      count += 1;
    }
    for (const s of sparks) {
      if (count >= MAX_POINTS) break;
      const o = count * POINT_FLOATS;
      pointData[o] = s.x;
      pointData[o + 1] = s.y;
      pointData[o + 2] = s.size;
      pointData[o + 3] = s.alpha * (1 - Math.min(1, s.age / s.life));
      pointData[o + 4] = s.seed;
      pointData[o + 5] = s.color[0];
      pointData[o + 6] = s.color[1];
      pointData[o + 7] = s.color[2];
      pointData[o + 8] = s.converge
        ? Math.atan2(moon.y - s.y, moon.x - s.x)
        : s.angle + Math.sin(time * 0.6 + s.seed * 6.283) * 0.15;
      pointData[o + 9] = s.aspect;
      pointData[o + 10] = s.kind;
      pointData[o + 11] = 0;
      count += 1;
    }
    if (!count) return;
    // 预乘 alpha 合成：颜料有实体感，不会叠成一团白光
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    bindPoints(dots);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pointData.subarray(0, count * POINT_FLOATS));
    gl.uniform2f(dots.uniforms.u_css, cssW, cssH);
    gl.uniform1f(dots.uniforms.u_scale, canvas.width / Math.max(1, cssW));
    gl.uniform1f(dots.uniforms.u_time, time);
    gl.uniform1f(dots.uniforms.u_white, 0);
    gl.drawArrays(gl.POINTS, 0, count);
  };

  const renderEmbers = () => {
    const ember = programs.ember;
    if (!ember || !emberBuffer || quality !== 'full' || wind < 0.5) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(ember.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, emberBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
    gl.uniform2f(ember.uniforms.u_css, cssW, cssH);
    gl.uniform3f(ember.uniforms.u_moon, moon.x, moon.y, moon.r);
    gl.uniform1f(ember.uniforms.u_time, time);
    gl.uniform1f(ember.uniforms.u_scale, canvas.width / Math.max(1, cssW));
    gl.drawArrays(gl.POINTS, 0, MOON_DUST);
  };

  const render = () => {
    if (!ready || !syncSize()) return;
    renderMask();
    renderMain();
    renderEmbers();
    renderDots();
  };

  const frame = (now: number) => {
    if (!active || disposed) return;
    raf = requestAnimationFrame(frame);
    if (!lastRender) lastRender = now;
    if (now - lastRender < FRAME_MS) return;
    const step = Math.min((now - lastRender) / 1000, MAX_STEP);
    lastRender = now;
    time += step;
    updateParticles(step);
    updateEffects(step);
    // 指针停在原地时也持续补印，夜色保持散开；离开后自然合拢
    if (hover.active && quality === 'full' && now - hover.lastAt > 90) {
      hover.lastAt = now;
      enqueueReveal(hover.x, hover.y, revealRadius(), REVEAL_STRENGTH * 0.9);
    }
    render();
  };

  const start = () => {
    if (raf || disposed) return;
    lastRender = 0;
    raf = requestAnimationFrame(frame);
  };

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    stop();
    ready = false;
  };

  const onContextRestored = () => {
    if (disposed) return;
    time = 0;
    lastRender = 0;
    ready = false;
    void boot();
  };

  canvas.addEventListener('webglcontextlost', onContextLost, false);
  canvas.addEventListener('webglcontextrestored', onContextRestored, false);

  const resizeObserver = new ResizeObserver(() => {
    if (!ready) return;
    render();
  });
  resizeObserver.observe(canvas);

  let booting = false;
  const boot = async () => {
    if (booting || disposed) return;
    booting = true;
    await Promise.all(images.map((image) => image.decode().catch(() => undefined)));
    if (disposed) return;
    if (!buildResources()) {
      console.warn('[moon] resources build failed');
      booting = false;
      onFail?.();
      return;
    }
    ready = true;
    booting = false;
    syncSize();
    if (maskW && maskH && revealTex && maskFbo) {
      gl.bindTexture(gl.TEXTURE_2D, revealTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, maskW, maskH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, revealTex, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    render();
    if (active) start();
  };

  void boot();

  return {
    setActive(next) {
      if (disposed || active === next) return;
      active = next;
      if (next) start();
      else stop();
    },
    setQuality(next) {
      quality = next;
      wind = next === 'full' ? 1 : 0;
      revealOn = next === 'full' ? 1 : 0;
      if (next !== 'full') {
        diffuse.length = 0;
        sparks.length = 0;
        revealQueue.length = 0;
        revealMark.has = false;
        phase = 'idle';
        spread = 0;
        phaseT = 0;
        ringA = 0;
        flash = 0;
        shockA = 0;
        burstFired = false;
        implodeFired = false;
        clearMask = true;
      }
      if (!active) render();
    },
    pointerMove(x, y) {
      if (quality !== 'full' || disposed) return;
      hover.x = x;
      hover.y = y;
      hover.active = true;
      const radius = revealRadius();
      if (!revealMark.has) {
        revealMark.x = x;
        revealMark.y = y;
        revealMark.has = true;
        enqueueReveal(x, y, radius, REVEAL_STRENGTH * 1.15);
        return;
      }
      const dx = x - revealMark.x;
      const dy = y - revealMark.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) return;
      // 沿指针轨迹等距补印，快速移动也不会拉出空隙；端点一定落在当前指针上
      const step = radius * REVEAL_STEP_RATIO;
      const count = Math.min(REVEAL_BATCH, Math.max(1, Math.ceil(dist / step)));
      for (let i = 1; i <= count; i += 1) {
        const t = i / count;
        enqueueReveal(revealMark.x + dx * t, revealMark.y + dy * t, radius, REVEAL_STRENGTH);
      }
      revealMark.x = x;
      revealMark.y = y;
    },
    pointerLeave() {
      revealMark.has = false;
      hover.active = false;
    },
    toggleDiffusion() {
      if (quality !== 'full' || disposed) return;
      if (phase === 'idle') {
        emit();
        phase = 'expanding';
        phaseT = 0;
        spread = 0;
        ringA = 1;
        burstFired = false;
        implodeFired = false;
      } else if (phase === 'expanded') {
        recall();
      }
    },
    phase() {
      return phase;
    },
    dispose() {
      disposed = true;
      active = false;
      stop();
      resizeObserver.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost, false);
      canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
      for (const info of Object.values(programs)) {
        if (info) gl.deleteProgram(info.program);
      }
      for (const texture of [baseTex, treeTex, farTex, nearTex, skyTex, revealTex]) {
        if (texture) gl.deleteTexture(texture);
      }
      if (maskFbo) gl.deleteFramebuffer(maskFbo);
      if (quadBuffer) gl.deleteBuffer(quadBuffer);
      if (pointBuffer) gl.deleteBuffer(pointBuffer);
      if (emberBuffer) gl.deleteBuffer(emberBuffer);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
}

function createProgramWithVertex(
  gl: WebGLRenderingContext,
  vertexSource: string,
  fragmentSource: string,
  uniformNames: string[]
): ProgramInfo | null {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  if (!vertex) return null;
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!fragment) {
    gl.deleteShader(vertex);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  const attribs: Record<string, number> = { a_pos: 0, a_size: 1, a_alpha: 2, a_seed: 3 };
  if (vertexSource === EMBER_VERT) {
    attribs.a_seed = 0;
  } else {
    attribs.a_color = 4;
    attribs.a_angle = 5;
    attribs.a_shape = 6;
    attribs.a_dry = 7;
  }
  for (const name of Object.keys(attribs)) gl.bindAttribLocation(program, attribs[name], name);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[moon] point program link failed', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}
