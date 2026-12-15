/**
 * 深空舞台背景：程序化星云 + 远方行星临边 + 体积光束 + 暗角。
 * 全部由 uTime / uCam 驱动，同一个 t 出同一帧。
 * 为了软件渲染（CI 无 GPU）也跑得动：全屏只做 2 次 3 阶 fbm，帘幕/光束复用同一批噪声。
 */

const VERT = /* glsl */ `
  attribute vec2 aPos;
  void main() {
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  uniform vec2 uRes;
  uniform float uTime;
  uniform vec2 uCam;
  uniform float uFlash;
  uniform float uIntensity;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.55;
    for (int i = 0; i < 3; i++) {
      v += a * vnoise(p);
      p = p * 2.07 + vec2(13.7, 7.3);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / uRes;
    float aspect = uRes.x / uRes.y;
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
    vec2 cam = uCam * 0.06;

    // 深空底色
    vec3 col = mix(vec3(0.006, 0.010, 0.016), vec3(0.014, 0.030, 0.038), smoothstep(-0.55, 0.75, p.y));
    col += vec3(0.030, 0.018, 0.008) * smoothstep(0.15, 0.95, p.x + p.y * 0.35) * 0.5;

    // 星云：两层采样（第二层用第一层做域扭曲）
    vec2 q = (p + cam) * 1.35 + vec2(0.0, 0.12);
    float n1 = fbm(q * 0.9 + vec2(uTime * 0.010, uTime * 0.004));
    float n2 = fbm(q * 1.85 - vec2(uTime * 0.006, 0.0) + n1 * 0.9);
    float neb = smoothstep(0.26, 0.86, n2 * 0.78 + n1 * 0.66);
    vec3 nebCool = vec3(0.055, 0.265, 0.295);
    vec3 nebDeep = vec3(0.050, 0.062, 0.125);
    vec3 nebViolet = vec3(0.135, 0.085, 0.215);
    vec3 nebWarm = vec3(0.46, 0.31, 0.15);
    vec3 nebCol = mix(nebDeep, nebCool, smoothstep(0.28, 0.72, n1));
    nebCol = mix(nebCol, nebViolet, smoothstep(0.45, 0.85, n2) * 0.55);
    nebCol = mix(nebCol, nebWarm, smoothstep(0.68, 1.0, n1 * 0.6 + n2 * 0.55 + p.x * 0.12) * 0.6);
    col += nebCol * neb * 2.1 * uIntensity;

    // 极光帘幕：复用 n1，不再额外采样噪声
    float curtain = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float cx = p.x + fi * 0.26 - 0.18;
      float w = 0.13 + 0.05 * sin(uTime * 0.09 + fi * 1.7);
      float bandMask = exp(-pow(cx / w, 2.0));
      float wig = 0.5 + 0.5 * sin(p.y * 5.2 + uTime * 0.22 + n1 * 6.0 + fi);
      curtain += bandMask * wig * wig * wig;
    }
    col += vec3(0.13, 0.42, 0.44) * curtain * 0.11 * uIntensity;

    // 远方行星：左下临边 + 大气辉光
    vec2 pc = vec2(-0.96, -0.88) + cam * 0.5;
    float pr = 0.9;
    float dist = length(p - pc) - pr;
    float inside = smoothstep(0.004, -0.006, dist);
    vec3 body = vec3(0.004, 0.007, 0.011);
    body += vec3(0.02, 0.05, 0.05) * smoothstep(-0.55, 0.0, -dist) * 0.8;
    col = mix(col, body, inside * 0.94);
    float rim = exp(-abs(dist) * 42.0);
    col += vec3(0.34, 0.72, 0.70) * rim * 0.72;
    float atm = exp(-max(dist, 0.0) * 7.0) * step(-0.004, dist);
    col += vec3(0.12, 0.34, 0.37) * atm * 0.34;

    // 体积光：右上柔光 + 空气中亮带（复用 n1）
    vec2 lightPos = vec2(0.92, 0.72) + cam * 0.3;
    vec2 rel = p - lightPos;
    float ang = atan(rel.y, rel.x);
    float beams = pow(max(0.0, sin(ang * 6.0 + 1.2 + n1 * 3.6)), 14.0);
    float fall = exp(-length(rel) * 2.6);
    col += vec3(0.62, 0.86, 0.86) * beams * fall * 0.16 * uIntensity;
    col += vec3(0.30, 0.50, 0.52) * pow(max(0.0, dot(normalize(-rel), vec2(-1.0, -0.25))), 18.0) * fall * 0.24;
    col += vec3(0.95, 0.88, 0.66) * exp(-length(rel) * 30.0) * 0.38;
    col += vec3(0.22, 0.30, 0.36) * smoothstep(0.55, 0.95, n2) * 0.06;

    // 暗角：把注意力收回到中间
    float vig = smoothstep(1.25, 0.30, length(p * vec2(0.92, 1.05)));
    col *= mix(0.62, 1.0, vig);
    col += vec3(0.55, 0.85, 0.80) * uFlash * 0.025;

    float g = hash21(gl_FragCoord.xy * 0.5 + uTime * 60.0) - 0.5;
    col += g * 0.010;

    gl_FragColor = vec4(max(col, 0.0), 1.0);
  }
`;

export interface BgOptions {
  time: number;
  cam: { x: number; y: number };
  flash: number;
  intensity: number;
}

export class SpaceBackground {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private uRes: WebGLUniformLocation | null;
  private uTime: WebGLUniformLocation | null;
  private uCam: WebGLUniformLocation | null;
  private uFlash: WebGLUniformLocation | null;
  private uIntensity: WebGLUniformLocation | null;
  private buffer: WebGLBuffer | null;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram();
    if (!program) throw new Error('program');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'link failed');
    }
    this.program = program;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    this.buffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.uRes = gl.getUniformLocation(program, 'uRes');
    this.uTime = gl.getUniformLocation(program, 'uTime');
    this.uCam = gl.getUniformLocation(program, 'uCam');
    this.uFlash = gl.getUniformLocation(program, 'uFlash');
    this.uIntensity = gl.getUniformLocation(program, 'uIntensity');
  }

  resize(width: number, height: number) {
    const gl = this.gl;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.uniform2f(this.uRes, width, height);
  }

  render(o: BgOptions) {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.uniform1f(this.uTime, o.time);
    gl.uniform2f(this.uCam, o.cam.x, o.cam.y);
    gl.uniform1f(this.uFlash, o.flash);
    gl.uniform1f(this.uIntensity, o.intensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'compile failed');
  }
  return shader;
}
