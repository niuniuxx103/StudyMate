/**
 * 荷塘 v3 水光着色器（GLSL ES 1.00，WebGL1/2 通用）。
 * 全部程序化，不读纹理：三层正弦干涉场 + 低频域扭曲 + 8 条波纹剖面。
 */

export const VERTEX_SOURCE = `
attribute vec2 a_pos;
varying vec2 v_uv;

void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

export const FRAGMENT_SOURCE = `
precision highp float;

varying vec2 v_uv;

uniform vec2 u_css;
uniform float u_time;
uniform float u_aspect;
uniform int u_count;
// cx, cy, start(sec), strength
uniform vec4 u_ripple[8];
// x = 直径(px), y = 寿命(sec)
uniform vec2 u_rippleSize[8];

const float SQUASH = 0.62;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float waveLayer(vec2 p, float t, float freq, float seed) {
  p *= freq;
  float a = sin(p.x * 1.7 + t * 0.31 + seed * 2.3) * sin(p.y * 1.3 - t * 0.24 + seed * 1.7);
  float b = sin((p.x + p.y) * 1.1 + t * 0.19 - seed) * sin((p.x - p.y) * 0.95 - t * 0.17 + seed * 0.8);
  return a * 0.62 + b * 0.38;
}

float causticField(vec2 p, float t) {
  float f = waveLayer(p, t, 1.0, 0.0) * 0.55;
  f += waveLayer(p, t, 2.1, 1.7) * 0.30;
  f += waveLayer(p, t, 4.3, 3.1) * 0.15;
  return f;
}

void main() {
  // 顶左坐标系下的 CSS 像素坐标，与 DOM 波纹位置一致
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_css;
  vec2 puv = px / u_css;
  vec2 p = vec2(puv.x * u_aspect, puv.y) * 3.2;

  // 波纹剖面：亮脊 + 内侧暗槽 + 0.68 处二次谐波
  float rippleBright = 0.0;
  float rippleDark = 0.0;
  vec2 refract = vec2(0.0);

  for (int i = 0; i < 8; i++) {
    if (i >= u_count) break;
    vec4 r = u_ripple[i];
    float life = max(u_rippleSize[i].y, 0.6);
    float age = u_time - r.z;
    if (age < 0.0 || age > life) continue;

    vec2 d = px - r.xy;
    d.y /= SQUASH;
    float dist = length(d);
    float radius = (u_rippleSize[i].x * 0.5) * (age / life);
    float x = dist - radius;

    float ridge = exp(-(x * x) / (2.4 * 2.4));
    float harm = exp(-pow(dist - radius * 0.68, 2.0) / (2.0 * 2.0));
    float groove = exp(-pow(x + 6.5, 2.0) / (3.6 * 3.6));
    float decay = exp(-age / (life * 0.62)) * r.w;

    rippleBright += (ridge + harm * 0.4) * decay;
    rippleDark += groove * decay * 0.7;

    if (dist > 0.0001) {
      refract += (d / dist) * (ridge - groove * 0.7) * decay;
    }
  }
  rippleBright = min(rippleBright, 1.4);

  // 折射：让圈内的水光被推开一点
  p += (refract * 3.6) / u_css * vec2(u_aspect, 1.0) * 3.2;

  // 低频域扭曲，避免图案整体平移
  p += 0.32 * vec2(
    valueNoise(p * 0.8 + vec2(u_time * 0.03, 0.0)),
    valueNoise(p * 0.8 + vec2(7.0, -u_time * 0.025))
  );

  float field = causticField(p, u_time);
  float crest = pow(max(0.0, 1.0 - abs(field)), 7.0);
  float envelope = mix(0.55, 1.0, valueNoise(p * 0.55 + vec2(u_time * 0.018, u_time * 0.012)));
  float bright = crest * envelope * 0.8 + rippleBright * 1.0;

  // 暗槽：另一相位的水光带压暗，形成明暗层次
  float field2 = causticField(p + vec2(0.37, 0.21), u_time + 0.6);
  float grooveLine = pow(max(0.0, 1.0 - abs(field2)), 4.0) * envelope;
  float dark = grooveLine * 0.4 + rippleDark * 0.7;

  float signedC = bright - dark;
  vec3 brightColor = vec3(0.92, 1.0, 0.97);
  vec3 darkColor = vec3(0.02, 0.13, 0.09);
  vec3 col = signedC >= 0.0 ? brightColor : darkColor;
  float alpha = min(0.9, abs(signedC) * 0.7);

  // 预乘 alpha 输出，canvas 用普通 alpha 合成
  gl_FragColor = vec4(col * alpha, alpha);
}
`;
