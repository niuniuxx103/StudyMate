import { FRAGMENT_SOURCE, VERTEX_SOURCE } from './pond-water.glsl';

export type PondWater = {
  /** 推入一条波纹：x/y 为宿主 CSS 像素（左上原点），size 为直径，strength 0–1，life 秒 */
  ripple(x: number, y: number, size: number, strength: number, life: number): void;
  /** 空闲 / 隐藏时停止 rAF，画面冻结在最后一帧 */
  setActive(active: boolean): void;
  dispose(): void;
};

type RippleRecord = {
  x: number;
  y: number;
  start: number;
  size: number;
  strength: number;
  life: number;
};

const MAX_RIPPLES = 8;
const MAX_CANVAS_WIDTH = 1600;
const RESOLUTION_SCALE = 0.6;
const FRAME_MS = 1000 / 30;
/** 着色器里时间以秒计，画面冻结时也不跳变 */
const MAX_STEP = 0.1;

const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'low-power'
};

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * 在 canvas 上跑 WebGL 水光。初始化失败（无 WebGL / 编译失败）时返回 null，
 * 调用方保留 CSS 水光作为降级。
 */
export function createPondWater(canvas: HTMLCanvasElement): PondWater | null {
  const gl = (canvas.getContext('webgl2', CONTEXT_OPTIONS) ??
    canvas.getContext('webgl', CONTEXT_OPTIONS)) as WebGLRenderingContext | null;
  if (!gl) return null;

  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let raf = 0;
  let active = false;
  let disposed = false;
  let time = 0;
  let lastRender = 0;
  let cssWidth = 0;
  let cssHeight = 0;

  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const ripples: RippleRecord[] = [];

  const rippleData = new Float32Array(MAX_RIPPLES * 4);
  const rippleSizes = new Float32Array(MAX_RIPPLES * 2);

  const init = () => {
    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
    if (!vertex || !fragment) {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
      return false;
    }

    const next = gl.createProgram();
    if (!next) {
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      return false;
    }
    gl.attachShader(next, vertex);
    gl.attachShader(next, fragment);
    gl.linkProgram(next);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    if (!gl.getProgramParameter(next, gl.LINK_STATUS)) {
      gl.deleteProgram(next);
      return false;
    }

    const nextBuffer = gl.createBuffer();
    if (!nextBuffer) {
      gl.deleteProgram(next);
      return false;
    }

    program = next;
    buffer = nextBuffer;

    gl.useProgram(program);

    // 两个三角形覆盖裁剪空间
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const position = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    uniforms.u_css = gl.getUniformLocation(program, 'u_css');
    uniforms.u_time = gl.getUniformLocation(program, 'u_time');
    uniforms.u_aspect = gl.getUniformLocation(program, 'u_aspect');
    uniforms.u_count = gl.getUniformLocation(program, 'u_count');
    uniforms.u_ripple = gl.getUniformLocation(program, 'u_ripple');
    uniforms.u_rippleSize = gl.getUniformLocation(program, 'u_rippleSize');

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    return true;
  };

  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    cssWidth = width;
    cssHeight = height;
    const ratio = Math.min(RESOLUTION_SCALE, MAX_CANVAS_WIDTH / width);
    const backingWidth = Math.max(1, Math.round(width * ratio));
    const backingHeight = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
    }
  };

  const render = () => {
    if (!program || !buffer) return;
    resize();
    if (!cssWidth || !cssHeight) return;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);

    const alive = ripples.filter((item) => item.start + item.life >= time);
    if (alive.length !== ripples.length) {
      ripples.length = 0;
      ripples.push(...alive);
    }
    const batch = alive.slice(Math.max(0, alive.length - MAX_RIPPLES));
    rippleData.fill(0);
    rippleSizes.fill(0);
    for (let index = 0; index < batch.length; index += 1) {
      const item = batch[index];
      rippleData[index * 4] = item.x;
      rippleData[index * 4 + 1] = item.y;
      rippleData[index * 4 + 2] = item.start;
      rippleData[index * 4 + 3] = item.strength;
      rippleSizes[index * 2] = item.size;
      rippleSizes[index * 2 + 1] = item.life;
    }

    gl.uniform2f(uniforms.u_css, cssWidth, cssHeight);
    gl.uniform1f(uniforms.u_time, time);
    gl.uniform1f(uniforms.u_aspect, cssWidth / cssHeight);
    gl.uniform1i(uniforms.u_count, batch.length);
    gl.uniform4fv(uniforms.u_ripple, rippleData);
    gl.uniform2fv(uniforms.u_rippleSize, rippleSizes);

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  };

  const frame = (now: number) => {
    if (!active || disposed) return;
    raf = requestAnimationFrame(frame);
    if (!lastRender) lastRender = now;
    if (now - lastRender < FRAME_MS) return;
    const step = Math.min((now - lastRender) / 1000, MAX_STEP);
    lastRender = now;
    time += step;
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
  };

  const onContextRestored = () => {
    if (disposed) return;
    program = null;
    buffer = null;
    if (init() && active) start();
  };

  canvas.addEventListener('webglcontextlost', onContextLost, false);
  canvas.addEventListener('webglcontextrestored', onContextRestored, false);

  if (!init()) {
    canvas.removeEventListener('webglcontextlost', onContextLost, false);
    canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
    return null;
  }
  resize();

  const resizeObserver = new ResizeObserver(() => {
    resize();
    // 暂停时也重画一帧，避免窗口尺寸变化后画面被拉伸
    if (!active) render();
  });
  resizeObserver.observe(canvas);

  return {
    ripple(x, y, size, strength, life) {
      if (disposed) return;
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      ripples.push({ x, y, start: time, size, strength, life });
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      if (active) start();
      else stop();
    },
    dispose() {
      disposed = true;
      active = false;
      stop();
      resizeObserver.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost, false);
      canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
      if (program) gl.deleteProgram(program);
      if (buffer) gl.deleteBuffer(buffer);
      program = null;
      buffer = null;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
}
