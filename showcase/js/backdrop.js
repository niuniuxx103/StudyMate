/* 深空背景：全屏 WebGL2 片元着色器（星云 / 星层 / 体积光 / 星球 / 轨道环）。
 * 时间只从外部传入，保证 seek(t) 可重复渲染同一帧。 */
(function () {
  const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uPlanet;
uniform float uWarm;
uniform float uNebula;
uniform vec2 uLight;
uniform float uOrbit;
uniform float uRays;

float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p){
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}

float starLayer(vec2 uv, float scale, float density, float t, float seed){
  vec2 g = uv * scale;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  float h = hash21(id + seed);
  vec2 off = vec2(hash21(id + seed + 3.1), hash21(id + seed + 8.7)) - 0.5;
  float d = length(f - off * 0.72);
  float tw = 0.55 + 0.45 * sin(t * (0.7 + h * 1.6) + h * 6.283 + seed);
  float core = smoothstep(0.055, 0.0, d);
  return core * step(1.0 - density, h) * tw;
}

vec3 starField(vec2 uv, float t){
  vec3 col = vec3(0.0);
  float s1 = starLayer(uv, 42.0, 0.16, t, 1.3);
  float s2 = starLayer(uv, 76.0, 0.2, t, 7.9);
  float s3 = starLayer(uv, 128.0, 0.24, t, 15.1);
  col += vec3(0.96, 0.9, 0.74) * s1 * 0.9;
  col += vec3(0.66, 0.86, 0.92) * s2 * 0.65;
  col += vec3(0.96, 0.88, 0.7) * s3 * 0.4;
  return col;
}

vec3 planetColor(vec2 p, float t, float amount, out float mask, out float halo){
  vec2 c = vec2(0.0, mix(-1.42, -0.98, amount));
  float R = mix(0.64, 0.9, amount);
  vec2 d = p - c;
  float rr = length(d);
  float aa = 0.004;
  float disc = 1.0 - smoothstep(R - aa, R + aa, rr);
  mask = disc;

  float z = sqrt(max(0.0, 1.0 - min(1.0, (rr * rr) / (R * R))));
  vec3 n = vec3(d / R, z);
  vec3 L = normalize(vec3(-0.52, 0.5, 0.7));
  float dif = clamp(dot(n, L), 0.0, 1.0);
  float rim = pow(1.0 - z, 2.2);
  float surf = fbm(d * 6.0 + vec2(t * 0.006, 0.0));
  float surf2 = fbm(d * 16.0 - vec2(0.0, t * 0.004));

  vec3 base = mix(vec3(0.008, 0.022, 0.03), vec3(0.048, 0.108, 0.118), dif * 0.92);
  base += vec3(0.16, 0.12, 0.06) * pow(dif, 4.0) * 0.45;
  base += vec3(0.022, 0.06, 0.068) * surf * 0.55;
  base += vec3(0.016, 0.04, 0.05) * surf2 * 0.3;
  base += vec3(0.018, 0.045, 0.05) * (0.5 + 0.5 * sin(d.y * 24.0 + surf * 7.0)) * smoothstep(0.06, 0.8, dif) * 0.28;
  base += vec3(0.15, 0.36, 0.4) * rim * 0.3;

  float term = smoothstep(0.02, 0.22, dif);
  base *= mix(0.32, 1.0, term);

  halo = (1.0 - disc) * exp(-max(0.0, rr - R) * 26.0) * 0.34;
  halo += rim * disc * 0.16;

  vec2 rd = vec2(d.x, d.y * 2.55);
  float ringD = abs(length(rd) - R * 1.6);
  float rings = smoothstep(0.018, 0.0, ringD);
  rings *= smoothstep(R * 1.02, R * 1.1, rr);
  base += vec3(0.62, 0.55, 0.4) * rings * 0.16 * amount;

  return base;
}

vec3 volumetric(vec2 p, float t){
  vec2 lp = p - uLight;
  float dist = length(lp);
  float ang = atan(lp.y, lp.x);
  float wob = fbm(p * 2.1 + vec2(t * 0.015, -t * 0.01));
  float beam = pow(max(0.0, sin(ang * 4.0 + wob * 1.8)), 14.0);
  beam += 0.45 * pow(max(0.0, sin(ang * 8.0 + 1.7 + wob * 2.2)), 24.0);
  float fall = exp(-dist * 2.8) * smoothstep(0.02, 0.3, dist);
  vec3 cool = vec3(0.18, 0.46, 0.5);
  vec3 warm = vec3(0.95, 0.72, 0.42);
  return mix(cool, warm, uWarm) * beam * fall * 0.085 * uRays;
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;

  vec3 col = vec3(0.012, 0.032, 0.042);

  vec2 q = p * 1.32 + vec2(uTime * 0.006, uTime * 0.0022);
  float n1 = fbm(q + fbm(q * 0.72 - uTime * 0.004));
  float n2 = fbm(q * 1.85 + vec2(5.2, 1.3) - uTime * 0.003);

  vec3 deep = vec3(0.012, 0.042, 0.052);
  vec3 teal = vec3(0.045, 0.14, 0.155);
  vec3 violet = vec3(0.16, 0.1, 0.24);
  vec3 goldHaze = vec3(0.26, 0.16, 0.07);

  vec3 neb = mix(deep, teal, smoothstep(0.32, 0.86, n1));
  neb += violet * pow(smoothstep(0.46, 0.95, n2), 2.0) * 0.5;
  neb += goldHaze * pow(smoothstep(0.62, 1.0, n1), 3.0) * 0.34;
  neb *= uNebula;

  float band = exp(-pow((p.y * 0.9 - p.x * 0.32 + 0.14) * 2.6, 2.0));
  neb += band * vec3(0.03, 0.055, 0.07) * fbm(p * 3.1 + 2.0) * 0.85 * uNebula;

  col = mix(col, neb, 0.92);
  col += starField(uv, uTime) * mix(0.5, 1.0, uNebula);

  float pm = 0.0;
  float halo = 0.0;
  vec3 planet = planetColor(p, uTime, uPlanet, pm, halo);
  col = mix(col, planet, pm * smoothstep(0.0, 0.25, uPlanet + 0.35));
  col += vec3(0.08, 0.28, 0.3) * halo * uPlanet * 0.55;

  col += volumetric(p, uTime);

  float vign = smoothstep(1.02, 0.28, length(p * vec2(0.82, 1.0)));
  col *= mix(0.45, 1.0, vign);
  col *= 1.0 - 0.16 * smoothstep(0.0, 0.55, p.y);

  col += (hash21(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * 0.012;
  outColor = vec4(col, 1.0);
}`;

  function compile(gl, type, source) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || 'shader compile failed');
    }
    return sh;
  }

  function create(canvas) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        powerPreference: 'high-performance'
      });
    } catch {
      gl = null;
    }
    if (!gl) {
      document.body.classList.add('no-gl');
      return null;
    }

    let program;
    try {
      program = gl.createProgram();
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || 'link failed');
      }
    } catch (err) {
      console.warn('[backdrop]', err);
      document.body.classList.add('no-gl');
      return null;
    }

    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const u = {
      res: gl.getUniformLocation(program, 'uRes'),
      time: gl.getUniformLocation(program, 'uTime'),
      planet: gl.getUniformLocation(program, 'uPlanet'),
      warm: gl.getUniformLocation(program, 'uWarm'),
      nebula: gl.getUniformLocation(program, 'uNebula'),
      light: gl.getUniformLocation(program, 'uLight'),
      orbit: gl.getUniformLocation(program, 'uOrbit'),
      rays: gl.getUniformLocation(program, 'uRays')
    };

    const state = {
      planet: 0.4,
      warm: 0.35,
      nebula: 1,
      light: [-0.58, 0.34],
      orbit: 0,
      rays: 1
    };

    function set(next) {
      if (!next) return;
      if (typeof next.planet === 'number') state.planet = next.planet;
      if (typeof next.warm === 'number') state.warm = next.warm;
      if (typeof next.nebula === 'number') state.nebula = next.nebula;
      if (Array.isArray(next.light)) state.light = next.light;
      if (typeof next.orbit === 'number') state.orbit = next.orbit;
      if (typeof next.rays === 'number') state.rays = next.rays;
    }

    function render(time) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.time, time);
      gl.uniform1f(u.planet, state.planet);
      gl.uniform1f(u.warm, state.warm);
      gl.uniform1f(u.nebula, state.nebula);
      gl.uniform2f(u.light, state.light[0], state.light[1]);
      gl.uniform1f(u.orbit, state.orbit);
      gl.uniform1f(u.rays, state.rays);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    return { set, render, state };
  }

  window.Backdrop = { create };
})();
