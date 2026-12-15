/* 同砚 StudyMate · 体积光背景层（真 WebGL）
   一张全屏四边面 + 一个片元着色器：体积光柱、雾、光斑、色散。
   完全由 u_t 推导，不依赖 rAF，逐帧渲染可复现。
   只在 1280×720 上跑（CSS 拉伸到 1920×1080），把开销压到 1/2.25。 */

(function () {
  const cv = document.getElementById('gl');
  if (!cv) return;
  if (new URLSearchParams(location.search).get('nogl')) { cv.style.display = 'none'; window.GLFX = { render() {}, set() {}, jump() {} }; return; }
  const W = 640, H = 360;
  cv.width = W; cv.height = H;
  const gl = cv.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: false });
  if (!gl) { window.GLFX = { render() {} }; return; }

  const VS = `
    attribute vec2 p;
    void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

  const FS = `
    precision mediump float;
    uniform vec2  u_res;
    uniform float u_t;
    uniform float u_amp;
    uniform float u_warm;
    uniform vec2  u_org;
    uniform float u_rays;

    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p){
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                 mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float fbm(vec2 p){
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 3; i++){ v += a * noise(p); p *= 2.03; a *= 0.5; }
      return v;
    }

    void main(){
      vec2 uv = gl_FragCoord.xy / u_res;
      vec2 c  = (uv - 0.5) * vec2(u_res.x / u_res.y, 1.0);
      vec2 o  = (u_org   - 0.5) * vec2(u_res.x / u_res.y, 1.0);

      // 1. 体积光柱：以光源为原点，几束带角度的高斯带
      vec2  d  = c - o;
      float a  = atan(d.y, d.x);
      float dist = length(d) + 0.0001;
      float shafts = 0.0;
      for (int i = 0; i < 3; i++){
        float fi = float(i);
        float ang = 0.55 + fi * 0.46 + sin(u_t * 0.11 + fi * 1.7) * 0.035;
        float wid = 0.055 + fi * 0.035;
        float band = exp(-pow((a - ang) / wid, 2.0));
        shafts += band * (0.62 + 0.38 * sin(u_t * 0.33 + fi * 2.1));
      }
      shafts *= u_rays / (1.0 + dist * 1.35);

      // 2. 雾：两层慢速漂移的 fbm
      float fog = fbm(uv * vec2(2.4, 3.1) + vec2(u_t * 0.021, u_t * 0.013));
      fog = pow(fog, 1.7) * 0.55;

      // 3. 光源辉光 + 远处光斑（伪景深）
      float glow = exp(-dist * 3.4) * 0.85;
      float bokeh = 0.0;
      for (int i = 0; i < 4; i++){
        float fi = float(i);
        vec2 bp = o + vec2(cos(fi * 2.2 + u_t * 0.08) * (0.30 + fi * 0.07),
                           sin(fi * 1.7 + u_t * 0.06) * (0.18 + fi * 0.05));
        float br = 0.045 + fi * 0.014;
        float dd = length(c - bp);
        bokeh += smoothstep(br, br * 0.15, dd) * (0.10 - fi * 0.017);
      }

      // 4. 色散：在光柱边缘做轻微偏移
      float disp = shafts * 0.10;
      vec3 cool = vec3(0.42, 0.90, 0.72);
      vec3 warmv = vec3(1.00, 0.90, 0.74);
      vec3 col = mix(cool, warmv, u_warm);
      vec3 tint = col * vec3(1.0 + disp * 0.9, 1.0, 1.0 - disp * 0.7);

      float streak = exp(-abs(d.y) * 42.0) * exp(-length(d) * 2.2) * 0.45;
      float v = shafts * 1.05 + fog * 0.46 + glow * 0.72 + bokeh + streak;
      v *= u_amp;

      // 边缘暗角，避免与 CSS 背景抢亮
      v *= smoothstep(1.15, 0.35, length((uv - 0.5) * vec2(0.92, 1.0)));

      gl_FragColor = vec4(tint * v, v * 0.92);
    }`;

  function sh(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const U = {
    res: gl.getUniformLocation(prog, 'u_res'),
    t: gl.getUniformLocation(prog, 'u_t'),
    amp: gl.getUniformLocation(prog, 'u_amp'),
    warm: gl.getUniformLocation(prog, 'u_warm'),
    org: gl.getUniformLocation(prog, 'u_org'),
    rays: gl.getUniformLocation(prog, 'u_rays'),
  };
  gl.uniform2f(U.res, W, H);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

  const def = { amp: 0.55, warm: 0, ox: 0.2, oy: 0.82, rays: 1.0 };
  const cur = { ...def };

  window.GLFX = {
    // 由场景推入的关键帧决定；渲染只用当前值，保证任意时刻 seek 结果一致
    set(o) { Object.assign(cur, o); },
    jump(o) { Object.assign(cur, o); },
    render(t) {
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(U.t, t);
      gl.uniform1f(U.amp, cur.amp);
      gl.uniform1f(U.warm, cur.warm);
      gl.uniform2f(U.org, cur.ox, cur.oy);
      gl.uniform1f(U.rays, cur.rays);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
})();
