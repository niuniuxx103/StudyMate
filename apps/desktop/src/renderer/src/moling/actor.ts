import * as THREE from 'three';
import { BALL_PX } from './pipeline';
import type { MolingPalette } from './theme';
import type { MolingExpression, MolingForm, MolingLook } from './types';

export interface ActorView {
  squash: number;
  tiltZ: number;
  tiltX: number;
  tailZ: number;
  tailX: number;
  gazeX: number;
  gazeY: number;
  eyeFlash: number;
  /** 指针悬停强度 0..1，用于很轻的亮度/光晕/上浮反馈 */
  hover: number;
  /** 动作库叠加的整体升降（身体高约 1） */
  lift?: number;
  /** 动作库叠加的整体转角（弧度） */
  spin?: number;
  /** 交互层：手脚外张 0..1（v2 专属；缺省 0 时形变与旧版一致） */
  spread?: number;
  shock: number;
  shockDir: THREE.Vector3;
  reduced: boolean;
}

export interface MolingActor {
  root: THREE.Group;
  worldPerPixel(): number;
  pick(clientX: number, clientY: number): THREE.Vector3;
  setExpression(name: MolingExpression): void;
  /** 动作临时钉死脸层/嘴型（只有 3D 墨墨实现）；传 null 撤销 */
  setFaceOverride?(next: { faceKey?: string; mouthTile?: number } | null): void;
  /** 气泡说话时的嘴型开合（只有 3D 墨墨实现）；只驱动嘴，不动眼睛 */
  setTalking?(on: boolean, opts?: { text?: string; durationMs?: number }): void;
  /** 交互层触发一次眨眼（v2 专属）；reduced-motion 下由 actor 自行忽略 */
  blink?(): void;
  update(dt: number, t: number, view: ActorView): void;
  /** 异步资产（新墨墨 GLB）加载完成；原版星球无此阶段 */
  ready?: Promise<void>;
  /** 验证用：测量 Body 与 Hand 两个 primitive 当前/静止状态下的接缝最近距离 */
  seamDebug?(): { gapNow: number; gapRest: number; bodyDelta: number; handDelta: number } | null;
  /** 桌宠着色模式切换（只有 3D 墨墨实现）；legacy 与 v2 共用同一套程序，切换不重编译 */
  setRenderMode?(mode: 'legacy' | 'v2'): void;
  renderMode?(): 'legacy' | 'v2';
  /** 基准用：关掉描边与接触阴影，只留本体剪影 */
  setEffects?(on: boolean): void;
  /** 贴图开关：关掉即纯程序化 v2（legacy 永远不用贴图） */
  setTextures?(on: boolean): void;
  /** 眼睛增强档：A 原版眼层 / B 轻度 / C 重度（只换脸层贴图，不动几何与坐标） */
  setEyeLevel?(level: 'A' | 'F' | 'G' | 'H'): void;
  eyeLevel?(): 'A' | 'F' | 'G' | 'H';
  /** 身体着色档：A 现行基准 / B 轻度去杂 / C 明显去杂（只改四个着色常量） */
  setBodyLevel?(level: 'A' | 'B' | 'C'): void;
  bodyLevel?(): 'A' | 'B' | 'C';
  /** 可选程序化重绘眼睛开关，默认关闭 */
  setEyeProcedural?(on: boolean): void;
  eyeProcedural?(): boolean;
  /** 诊断用：albedo 实际走的路径（ktx2 / png 兜底 / 无）与 AO 是否就绪 */
  textureInfo?(): { albedo: 'ktx2' | 'png' | 'none'; ao: boolean; on: boolean };
  /** 基准用：绕 Y/X 轴转模型，灯光与相机不动 */
  setOrbit?(yawDeg: number, pitchDeg?: number): void;
  dispose(): void;
}

/** 球体世界半径：球径 1.0 → 屏幕上正好 130px */
const BODY_RADIUS = 0.5;
/** 内层星云曲面相对外壳的内缩比例 */
const INNER_SCALE = 0.985;

interface SphereData {
  positions: Float32Array;
  dirs: Float32Array;
  indices: Uint32Array;
}

/** 完整球体网格：aDir 记录未折射的球面方向，供星云采样与边缘折射使用 */
function buildSphereData(thetaSeg = 168, phiSeg = 176): SphereData {
  const count = (thetaSeg + 1) * phiSeg;
  const positions = new Float32Array(count * 3);
  const dirs = new Float32Array(count * 3);
  const indices = new Uint32Array(thetaSeg * phiSeg * 6);

  for (let i = 0; i <= thetaSeg; i += 1) {
    const theta = (i / thetaSeg) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let j = 0; j < phiSeg; j += 1) {
      const phi = (j / phiSeg) * Math.PI * 2;
      const dx = sinT * Math.cos(phi);
      const dy = sinT * Math.sin(phi);
      const dz = cosT;
      const k = i * phiSeg + j;
      positions[k * 3] = dx * BODY_RADIUS;
      positions[k * 3 + 1] = dy * BODY_RADIUS;
      positions[k * 3 + 2] = dz * BODY_RADIUS;
      dirs[k * 3] = dx;
      dirs[k * 3 + 1] = dy;
      dirs[k * 3 + 2] = dz;
    }
  }

  let cursor = 0;
  for (let i = 0; i < thetaSeg; i += 1) {
    for (let j = 0; j < phiSeg; j += 1) {
      const jn = (j + 1) % phiSeg;
      const a = i * phiSeg + j;
      const b = (i + 1) * phiSeg + j;
      const c = i * phiSeg + jn;
      const d = (i + 1) * phiSeg + jn;
      indices[cursor++] = a;
      indices[cursor++] = b;
      indices[cursor++] = c;
      indices[cursor++] = b;
      indices[cursor++] = d;
      indices[cursor++] = c;
    }
  }

  return { positions, dirs, indices };
}

function makeSphereGeometry(data: SphereData, scale: number): THREE.BufferGeometry {
  const positions =
    Math.abs(scale - 1) < 1e-6
      ? data.positions
      : data.positions.map((value) => value * scale) as Float32Array;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aDir', new THREE.BufferAttribute(data.dirs, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * 贴身墨影：不是一块底板，而是从球体边缘渗出去的一圈暗墨。
 * 半径被低频噪声侵蚀出轻微不规则，向外快速衰减，
 * 深色壁纸上几乎看不见，浅色壁纸上刚好把月白光晕衬出来。
 */
function createInkShadowTexture(): THREE.CanvasTexture {
  const size = 384;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('ink shadow canvas unavailable');

  const hash = (x: number, y: number, seed: number) => {
    const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const noise = (x: number, y: number, seed: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, seed);
    const b = hash(xi + 1, yi, seed);
    const c = hash(xi, yi + 1, seed);
    const d = hash(xi + 1, yi + 1, seed);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
  const smooth = (edge0: number, edge1: number, x: number) => {
    const k = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return k * k * (3 - 2 * k);
  };

  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x / size - 0.5) * 2;
      const ny = (y / size - 0.5) * 2;
      const r = Math.hypot(nx, ny * 1.04);
      const ang = Math.atan2(ny, nx);
      // 沿角的低频起伏：边缘像墨在纸纤维上渗开，不是圆
      const wobble =
        (noise(Math.cos(ang) * 2.4 + 8.1, Math.sin(ang) * 2.4 + 3.7, 1.7) - 0.5) * 0.15 +
        (noise(Math.cos(ang) * 5.6 - 2.3, Math.sin(ang) * 5.6 + 6.2, 4.3) - 0.5) * 0.055;
      const rr = r + wobble;
      // 球体（半径 0.667）之外才可见；向外快速淡出
      const fall = (1 - smooth(0.58, 0.97, rr)) * smooth(0.30, 0.66, rr);
      const bottom = 0.78 + 0.22 * smooth(-0.5, 0.8, ny);
      const alpha = Math.max(0, fall * bottom * 0.34);
      const i = (y * size + x) * 4;
      img.data[i] = 3;
      img.data[i + 1] = 7;
      img.data[i + 2] = 14;
      img.data[i + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 月白外发光：中心不发光，向外先亮后衰减，模拟玻璃球在暗背景里的弥散光 */
function createGlowTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('glow canvas unavailable');
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, half * 0.34, half, half, half);
  g.addColorStop(0, 'rgba(255, 248, 236, 0.0)');
  g.addColorStop(0.30, 'rgba(255, 247, 230, 0.26)');
  g.addColorStop(0.48, 'rgba(238, 244, 242, 0.14)');
  g.addColorStop(0.70, 'rgba(150, 205, 214, 0.05)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A 外扩墨晕：球外一圈不规则水墨，边界像墨滴入水，极慢洇开 */
function createBleedMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmt: { value: 0 }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uAmt;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float ang = atan(p.y, p.x);
        // 三组低频沿角起伏：轮廓不是圆，也不是静止的锯齿
        float wob = sin(ang * 2.0 + uTime * 0.043) * 0.50
          + sin(ang * 3.0 - uTime * 0.031) * 0.30
          + sin(ang * 5.0 + uTime * 0.022) * 0.20;
        float edge = 0.72 + wob * 0.075;
        float body = 1.0 - smoothstep(edge - 0.34, edge, r);
        float grain = 0.70 + 0.30 * sin(p.x * 31.0 + uTime * 0.07) * sin(p.y * 37.0 - uTime * 0.06);
        float rim = smoothstep(edge - 0.12, edge - 0.015, r) * (1.0 - smoothstep(edge - 0.015, edge + 0.028, r));
        float beyond = smoothstep(edge, edge + 0.02, r) * (1.0 - smoothstep(edge + 0.02, edge + 0.14, r));
        vec3 col = mix(vec3(0.008, 0.018, 0.028), vec3(0.32, 0.48, 0.49), rim * 0.65);
        float alpha = body * 0.64 * grain * uAmt + rim * 0.18 * uAmt + beyond * 0.10 * uAmt;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false
  });
}

/** B 球内墨核：偏重的一团墨，暗部沉在底部，边缘被玻璃吃掉 */
function createCoreMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmt: { value: 0 }
    },
    vertexShader: `
      varying vec3 vPos;
      varying vec3 vN;
      varying vec3 vView;
      uniform float uTime;
      uniform float uAmt;
      void main() {
        vec3 p = position;
        vec3 n = normalize(normal);
        float wob = sin(p.x * 14.0 + uTime * 0.31)
          * sin(p.y * 11.0 - uTime * 0.27)
          * sin(p.z * 15.0 + uTime * 0.23);
        p += n * wob * 0.020 * uAmt;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vPos = p;
        vN = normalize(normalMatrix * n);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vPos;
      varying vec3 vN;
      varying vec3 vView;
      uniform float uTime;
      uniform float uAmt;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float noise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i);
        float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }
      float fbm(vec3 p) {
        float sum = 0.0;
        float amp = 0.55;
        for (int i = 0; i < 4; i++) {
          sum += amp * noise3(p);
          p = p * 2.03 + vec3(9.1, 5.7, 7.3);
          amp *= 0.5;
        }
        return sum;
      }

      void main() {
        vec3 dir = normalize(vPos);
        vec3 N = normalize(vN);
        vec3 V = normalize(vView);
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.2);
        float grain = fbm(dir * 3.4 + vec3(0.0, uTime * 0.02, 0.0));
        float dense = smoothstep(0.26, 0.78, grain);
        vec3 col = mix(vec3(0.002, 0.005, 0.010), vec3(0.022, 0.075, 0.095), grain * 0.55);
        col += vec3(0.22, 0.42, 0.46) * fres * 0.55;
        float soft = 1.0 - smoothstep(0.45, 0.99, fres);
        // 边缘用低频噪声侵蚀：墨核不是一颗小黑球，而是会融进星云的一团墨
        float holes = smoothstep(0.30, 0.64, fbm(dir * 5.2 + vec3(0.0, uTime * 0.015, 0.0)));
        float alpha = (0.58 + 0.42 * dense) * (0.55 + 0.45 * holes) * soft * 0.95 * uAmt;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false
  });
}

/** D 附属物：球下的墨色水影与两圈极慢涟漪，给球一个落点 */
function createRippleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmt: { value: 0 }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uAmt;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float d = length(vec2(p.x * 1.25, p.y * 2.15));
        float ang = atan(p.y, p.x);
        float wob = sin(ang * 3.0 + uTime * 0.04) * 0.035 + sin(ang * 6.0 - uTime * 0.032) * 0.018;
        float pool = 1.0 - smoothstep(0.10, 0.98 + wob, d);
        float ringA = smoothstep(0.022, 0.0, abs(d - (0.62 + 0.015 * sin(uTime * 0.09))));
        float ringB = smoothstep(0.016, 0.0, abs(d - (0.82 + 0.012 * sin(uTime * 0.07 + 1.9))));
        float ink = (pool * 0.38 + (ringA * 0.30 + ringB * 0.18) * pool) * uAmt;
        vec3 col = mix(vec3(0.006, 0.012, 0.020), vec3(0.33, 0.58, 0.58), ringA * 0.8 + ringB * 0.6);
        gl_FragColor = vec4(col, ink);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false
  });
}

function createNebulaMaterial(palette: MolingPalette): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: new THREE.Vector2() },
      uBright: { value: 1 },
      uWarm: { value: 1 },
      uSwirl: { value: 1 },
      uChurn: { value: 1 },
      uStarAmt: { value: 1 },
      uVignette: { value: 0 },
      uDeep: { value: new THREE.Color('#02050b') },
      uBlue: { value: new THREE.Color('#0a3f8f') },
      uCyan: { value: new THREE.Color('#2aa9c9') },
      uStar: { value: new THREE.Color('#FFF4D6') },
      uGold: { value: palette.eye.clone().lerp(new THREE.Color('#ffffff'), 0.35) }
    },
    vertexShader: `
      attribute vec3 aDir;
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vNormalW;
      varying vec3 vViewV;
      void main() {
        vDir = aDir;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vNormalW;
      varying vec3 vViewV;
      uniform float uTime;
      uniform vec2 uFlow;
      uniform float uBright;
      uniform float uWarm;
      uniform float uSwirl;
      uniform float uChurn;
      uniform float uStarAmt;
      uniform float uVignette;
      uniform vec3 uDeep;
      uniform vec3 uBlue;
      uniform vec3 uCyan;
      uniform vec3 uStar;
      uniform vec3 uGold;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float noise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
        float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }

      float fbm(vec3 p) {
        float sum = 0.0;
        float amp = 0.55;
        for (int i = 0; i < 4; i++) {
          sum += amp * noise3(p);
          p = p * 2.03 + vec3(11.3, 7.7, 5.1);
          amp *= 0.5;
        }
        return sum;
      }

      float starLayer(vec3 dir, float freq, float threshold, float size) {
        vec3 q = dir * freq;
        vec3 cell = floor(q);
        float seed = hash31(cell);
        if (seed < threshold) return 0.0;
        vec3 f = fract(q) - 0.5;
        float core = smoothstep(size, 0.0, length(f));
        float twinkle = 0.72 + 0.28 * sin(uTime * 1.6 + seed * 42.0);
        return core * (0.30 + 0.70 * hash31(cell + 9.1)) * twinkle;
      }

      void main() {
        vec3 dir = normalize(vDir);
        vec3 N = normalize(vNormalV);
        vec3 V = normalize(vViewV);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float edge = pow(1.0 - ndv, 2.0);

        // 边缘折射：越靠球缘偏移越大，星点被玻璃壳压弯、挤密
        dir = normalize(dir + vec3(dir.x, dir.y, 0.0) * edge * 0.45 + vec3(0.0, 0.0, edge * 0.16));

        // 内部星云缓慢对流 + 拖动时的惯性流动
        float wob = 0.03;
        dir = normalize(dir + vec3(
          sin(uTime * 0.63 + dir.y * 3.1),
          cos(uTime * 0.51 + dir.z * 3.7),
          sin(uTime * 0.44 + dir.x * 2.9)
        ) * wob + vec3(uFlow.x, uFlow.y, 0.0));

        // 墨雾浓度：顶部浓黑，底部透蓝，云团边缘更薄
        float low = smoothstep(0.55, -0.95, dir.y);
        vec3 color = mix(uDeep, uBlue, low * 0.92);
        float cloud = fbm(dir * 3.2 + vec3(0.0, uTime * 0.012 * uSwirl, 0.0));
        color += uBlue * smoothstep(0.20, 0.72, cloud) * (0.22 + low * 0.95);
        color += uCyan * smoothstep(0.55, 0.95, fbm(dir * 6.0 + vec3(3.1, uTime * 0.01 * uSwirl, 1.7))) * 0.16 * (0.35 + low);
        // 情绪第二层：思考时墨流更快、出错时更暗，星点亮度同步收放
        float churn = fbm(dir * 5.4 + vec3(uTime * 0.035 * uChurn, -uTime * 0.024 * uChurn, 1.3));
        color += uCyan * smoothstep(0.52, 0.92, churn) * 0.12 * (0.4 + uChurn * 0.6);
        color += uCyan * smoothstep(0.62, 0.99, low) * 0.40 * (0.55 + 0.45 * smoothstep(0.5, -0.8, dir.x));
        color *= mix(0.26, 1.0, smoothstep(0.95, -0.35, dir.y));

        // 星点分层：大颗稀疏、中颗成团、小颗密集，越靠边缘越密
        float s1 = starLayer(dir, 74.0, 0.850, 0.26);
        float s2 = starLayer(dir + vec3(0.013, -0.008, 0.011), 44.0, 0.915, 0.22);
        float s3 = starLayer(dir + vec3(-0.021, 0.015, -0.006), 116.0, 0.868, 0.24);
        float s4 = starLayer(dir + vec3(0.004, 0.006, -0.003), 210.0, 0.905, 0.20);
        float nearHorizon = smoothstep(-0.6, 0.3, dir.y);
        float rimBoost = 0.7 + edge * 1.9;
        // 星点向月光一侧聚拢，颜色偏暖金
        float moonSide = smoothstep(-0.15, 0.9, dot(dir, normalize(vec3(-0.55, 0.65, 0.35))));
        float star = (s1 * 1.2 + s2 * 2.6 + s3 * 0.7 + s4 * 0.5)
          * (0.30 + 0.70 * nearHorizon) * rimBoost * (0.6 + 0.9 * moonSide);
        vec3 starColor = mix(uGold, uStar, clamp(0.3 + 0.5 * hash31(floor(dir * 28.0)) + (uWarm - 1.0) * 0.7, 0.0, 1.0));
        color += starColor * star * mix(0.9, 1.25, uWarm) * 2.1 * uStarAmt;

        // 球内缘更暗的反射弧：紧贴在左上亮边内侧
        float arcBand = 1.0 - smoothstep(0.03, 0.10, abs((1.0 - ndv) - 0.50));
        float arcSide = smoothstep(0.05, 0.88, dot(normalize(vNormalW), normalize(vec3(-0.58, 0.76, 0.16))));
        color *= 1.0 - 0.45 * arcBand * arcSide;

        // 边缘厚度：最外一圈压暗，边界不会像贴纸
        color *= mix(0.60, 1.0, smoothstep(0.02, 0.20, ndv)) * uBright;
        color *= 1.0 - uVignette * (0.18 + edge * 0.55);

        gl_FragColor = vec4(color, 1.0);
      }
    `
  });
}

function createGlassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uRimTop: { value: new THREE.Color('#ffe9c6') },
      uRimBottom: { value: new THREE.Color('#38cfe0') },
      uSpec: { value: new THREE.Color('#fff4e4') },
      uBreak: { value: 0 },
      uSpecShift: { value: new THREE.Vector2() }
    },
    vertexShader: `
      uniform float uTime;
      uniform float uBreak;
      varying vec3 vNormalV;
      varying vec3 vNormalW;
      varying vec3 vViewV;
      void main() {
        vec3 p = position;
        // 球面极轻微的呼吸起伏：静态轮廓仍是完整球，只让表面张力轻轻动
        p += normalize(p + vec3(0.0, 0.0, 1e-4)) *
          (0.0032 * sin(uTime * 2.1 + p.y * 8.0 + p.x * 4.5));
        // C 轮廓微破：亚像素级动态起伏，不是静态凹陷
        float dropWob = sin(p.y * 13.0 + uTime * 0.41)
          * sin(p.x * 17.0 - uTime * 0.33)
          * sin(p.z * 11.0 + uTime * 0.27);
        // 只做约 0.9px 的动态起伏：117px 下不破坏“完整球”的读法，静态看几乎仍是圆
        p += normalize(p + vec3(0.0, 0.0, 1e-4)) * dropWob * 0.008 * uBreak;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vNormalV;
      varying vec3 vNormalW;
      varying vec3 vViewV;
      uniform vec3 uRimTop;
      uniform vec3 uRimBottom;
      uniform vec3 uSpec;
      uniform vec2 uSpecShift;

      void main() {
        vec3 N = normalize(vNormalV);
        vec3 V = normalize(vViewV);
        float sEdge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
        // 概念图的主亮边偏左上：一段很厚的月牙，向右下逐渐变细变淡
        vec3 Nw = normalize(vNormalW);
        float crescent = smoothstep(0.10, 0.96, dot(Nw, normalize(vec3(-0.58, 0.76, 0.16))));
        float lower = smoothstep(-0.95, 0.45, Nw.y);
        // 月牙不是一条描边：从边缘往里逐渐淡出，左上最宽最亮
        float band = mix(0.16, 0.62, crescent);
        float line = smoothstep(1.0 - band, 1.0, sEdge) * (0.3 + 0.7 * pow(sEdge, 2.5));
        float fres = pow(sEdge, 6.0);
        vec3 rim = mix(uRimBottom, uRimTop, smoothstep(-0.5, 0.55, Nw.y));

        // 厚亮月牙 → 右下发丝；下缘压暗；内侧用 fres 撑出壳的厚度
        vec3 color = rim * fres * (0.55 + 1.10 * crescent) * (0.22 + 0.78 * lower);
        color += rim * line * mix(1.3, 3.4, crescent);

        vec3 L1 = normalize(vec3(-0.72 + uSpecShift.x, 0.62 + uSpecShift.y, 0.55));
        float soft = pow(max(dot(reflect(-V, N), L1), 0.0), 220.0);
        color += uSpec * soft * (0.25 + 0.45 * crescent);

        gl_FragColor = vec4(color, 0.0);
      }
    `,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false
  });
}

function smooth01(edge0: number, edge1: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 结构性形态直接改顶点，不靠表面细节。
 * 只改 x/z 的径向比例与 y 的纵向拉伸，球面保持连续、无凹陷。
 */
function applyFormToSphere(geometry: THREE.BufferGeometry, form: MolingForm) {
  if (form !== 'drop' && form !== 'dropDown') return;
  const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
  const source = attribute.array as Float32Array;
  const next = new Float32Array(source.length);
  for (let i = 0; i < attribute.count; i += 1) {
    const x = source[i * 3];
    const y = source[i * 3 + 1];
    const z = source[i * 3 + 2];
    const yn = y / BODY_RADIUS;
    let radial: number;
    if (form === 'drop') {
      // 悬挂水滴：下腹饱满、上颈收窄，最宽处落在赤道以下
      const bulge = 1 + 0.10 * (1 - yn);
      const neck = 1 - 0.32 * Math.pow(smooth01(0.18, 1, yn), 1.3);
      radial = bulge * neck;
    } else {
      // 上圆下收：上腹饱满、下缘收尖，作为“重心偏低”的对照
      const bulge = 1 + 0.10 * (1 + yn);
      const tip = 1 - 0.32 * Math.pow(smooth01(-0.18, -1, yn), 1.3);
      radial = bulge * tip;
    }
    const ny = yn * 1.22 - (form === 'drop' ? 0.035 : 0) + (form === 'dropDown' ? 0.035 : 0);
    next[i * 3] = x * radial;
    next[i * 3 + 1] = ny * BODY_RADIUS;
    next[i * 3 + 2] = z * radial;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(next, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
}

/** 月牙：一段光滑的弧形玻璃，抱在球的右侧，中间留一道负形缺口 */
function createCrescentMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vPos;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        vPos = position;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vPos;
      void main() {
        vec3 N = normalize(vN);
        vec3 V = normalize(vV);
        float edge = pow(1.0 - abs(dot(N, V)), 1.7);
        // 月牙是月白→青的薄玻璃，不是黑色鳍片
        float grad = smoothstep(-0.35, 0.5, vPos.y);
        vec3 fill = mix(vec3(0.06, 0.30, 0.34), vec3(0.42, 0.28, 0.14), grad) * 0.72;
        vec3 rim = mix(vec3(0.32, 0.86, 0.90), vec3(1.0, 0.82, 0.55), grad);
        vec3 col = fill + rim * edge * 1.15;
        gl_FragColor = vec4(col, 0.88);
      }
    `,
    transparent: true,
    depthWrite: true
  });
}

/** 墨足：从球底露出来的那截墨，顶部有一道湿边 */
function createFootMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vPos;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        vPos = position;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vPos;
      void main() {
        vec3 N = normalize(vN);
        vec3 V = normalize(vV);
        float fres = pow(1.0 - abs(dot(N, V)), 2.2);
        float wet = smoothstep(0.088, 0.118, vPos.y) * (1.0 - smoothstep(0.118, 0.132, vPos.y));
        vec3 L = normalize(vec3(-0.45, 0.82, 0.65));
        float spec = pow(max(dot(reflect(-V, N), L), 0.0), 58.0);
        vec3 deep = vec3(0.007, 0.013, 0.021);
        vec3 sheen = vec3(0.26, 0.50, 0.50);
        vec3 col = deep + sheen * fres * 0.55 + vec3(0.55, 0.72, 0.66) * wet * 0.55;
        col += vec3(0.62, 0.82, 0.80) * spec * 0.85;
        gl_FragColor = vec4(col, 0.97);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false
  });
}

function createEyeMaterial(palette: MolingPalette): THREE.ShaderMaterial {
  const cream = new THREE.Color('#FFE9C4');
  const gold = palette.eye.clone().lerp(new THREE.Color('#ffffff'), 0.3);
  return new THREE.ShaderMaterial({
    uniforms: {
      uFlash: { value: 0 },
      uShift: { value: new THREE.Vector2() },
      uSize: { value: 1 },
      uGap: { value: 0.155 },
      uLift: { value: 0 },
      uBand: { value: 0 },
      uDot: { value: 0 },
      uRing: { value: 0 },
      uOpenY: { value: 1 },
      uRot: { value: new THREE.Vector2(0.1, -0.1) },
      uFlip: { value: new THREE.Vector2(1, 1) },
      uCream: { value: cream },
      uGold: { value: gold },
      uSpec: { value: 1 }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      uniform float uFlash;
      uniform vec2 uShift;
      uniform float uSize;
      uniform float uGap;
      uniform float uLift;
      uniform float uBand;
      uniform float uDot;
      uniform float uRing;
      uniform float uOpenY;
      uniform vec2 uRot;
      uniform vec2 uFlip;
      uniform vec3 uCream;
      uniform vec3 uGold;
      uniform float uSpec;

      float crescent(vec2 p, float r, float band, float flip) {
        float a = mix(0.56, 0.84, band);
        float outer = length(p) - r;
        // band 越大内圆越大、越靠上：月牙从厚弧逐渐收成一条细线（闭眼）
        float inner = length(p - vec2(0.0, flip * r * a)) - r * mix(1.10, 1.80, band);
        return max(outer, -inner);
      }

      vec2 rot(vec2 p, float a) {
        float c = cos(a);
        float s = sin(a);
        return vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
      }

      void main() {
        vec2 p = vec2((vUv.x - 0.5) * 1.1, (vUv.y - 0.5) * 0.52);
        p += uShift;
        // 眨眼：纵向压缩整只眼，闭合时仍保留一条细线
        p.y = (p.y - uLift) / max(0.05, uOpenY);

        float r = 0.080 * uSize;
        vec2 l = rot(p - vec2(-uGap, 0.0), uRot.x);
        vec2 rr = rot(p - vec2(uGap, 0.0), uRot.y);
        float dl = crescent(l, r, uBand, uFlip.x);
        float dr = crescent(rr, r, uBand, uFlip.y);

        // 圆环眼（惊讶）与实心眼（倾听）都是同一个 SDF 的插值，不会跳变
        if (uRing > 0.001) {
          float ringL = abs(length(l) - r * 1.02) - r * 0.20;
          float ringR = abs(length(rr) - r * 1.02) - r * 0.20;
          dl = mix(dl, ringL, uRing);
          dr = mix(dr, ringR, uRing);
        }
        if (uDot > 0.001) {
          dl = mix(dl, length(l) - r * 0.92, uDot);
          dr = mix(dr, length(rr) - r * 0.92, uDot);
        }

        float d = min(dl, dr);
        // 实心核心收得更紧，外面再叠一层柔光：117px 下边缘更利，但不发糊
        float fill = 1.0 - smoothstep(-0.004, 0.002, d);
        float glow = 1.0 - smoothstep(-0.030, 0.004, d);
        float core = fill * (0.72 + 0.28 * smoothstep(-0.11, 0.07, p.y));
        vec3 color = mix(uGold, uCream, core);
        vec3 emit = color * fill * 1.70 * (1.0 + uFlash * 1.5);
        emit += mix(uGold, uCream, 0.45) * glow * 0.22;
        // 上外眼角一点高光：给眼形一个方向，不靠加形状
        float specL = smoothstep(0.013, 0.0, length(l - vec2(-0.018, 0.020)));
        float specR = smoothstep(0.013, 0.0, length(rr - vec2(-0.018, 0.020)));
        emit += uCream * (specL + specR) * 0.55 * uSpec;

        gl_FragColor = vec4(emit, 0.0);
      }
    `,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false
  });
}

/** 每种表情的完整参数：眼形 + 球内氛围 + 附加形变；切换时逐项插值，不会硬切 */
interface ExpressionSpec {
  rot: [number, number];
  flip: [number, number];
  band: number;
  dot: number;
  ring: number;
  size: number;
  gap: number;
  lift: number;
  openY: number;
  bright: number;
  warm: number;
  swirl: number;
  rotZ: number;
  bob: number;
  blink: boolean;
  churn: number;
  starAmt: number;
  vignette: number;
  sleep: number;
  spec: number;
}

const EXPRESSIONS: Record<MolingExpression, ExpressionSpec> = {
  // 待机：下弧压平、重心略上提，外眼角不再下垂；眨眼沿用同一套纵向压缩
  idle: { rot: [-0.02, 0.02], flip: [-1, -1], band: 0, dot: 0, ring: 0, size: 1.04, gap: 0.155, lift: 0.012, openY: 0.46, bright: 1.02, warm: 1.02, swirl: 1, rotZ: 0, bob: 0, blink: true, churn: 1, starAmt: 1, vignette: 0, sleep: 0, spec: 0.35 },
  listening: { rot: [0.03, -0.03], flip: [1, 1], band: 0.12, dot: 0.55, ring: 0, size: 1.05, gap: 0.16, lift: 0.004, openY: 1.18, bright: 1.06, warm: 1.14, swirl: 1.1, rotZ: 0, bob: 0.004, blink: true, churn: 1.2, starAmt: 1.15, vignette: 0, sleep: 0, spec: 0.9 },
  thinking: { rot: [-0.26, 0.26], flip: [1, 1], band: 0.3, dot: 0, ring: 0, size: 0.9, gap: 0.15, lift: 0.02, openY: 0.9, bright: 0.95, warm: 0.9, swirl: 2.1, rotZ: 0.04, bob: 0, blink: true, churn: 2.2, starAmt: 0.9, vignette: 0, sleep: 0, spec: 0.25 },
  answering: { rot: [0.1, -0.1], flip: [1, 1], band: 0, dot: 0.15, ring: 0, size: 1.03, gap: 0.155, lift: 0, openY: 1.06, bright: 1.1, warm: 1.18, swirl: 1.3, rotZ: 0, bob: 0.006, blink: true, churn: 1.5, starAmt: 1.15, vignette: 0, sleep: 0, spec: 0.7 },
  error: { rot: [0.2, -0.2], flip: [-1, -1], band: 0.1, dot: 0, ring: 0, size: 0.94, gap: 0.155, lift: -0.004, openY: 0.96, bright: 0.82, warm: 0.55, swirl: 1.6, rotZ: 0, bob: 0, blink: false, churn: 1.3, starAmt: 0.35, vignette: 0.55, sleep: 0, spec: 0.15 },
  sleeping: { rot: [0.06, -0.06], flip: [-1, -1], band: 0.9, dot: 0, ring: 0, size: 0.9, gap: 0.155, lift: -0.012, openY: 0.9, bright: 0.45, warm: 0.8, swirl: 0.35, rotZ: 0, bob: 0.01, blink: false, churn: 0.3, starAmt: 0.35, vignette: 0.35, sleep: 1, spec: 0 },
  happy: { rot: [0.16, -0.16], flip: [-1, -1], band: 0.05, dot: 0, ring: 0, size: 1.05, gap: 0.158, lift: 0.006, openY: 1.04, bright: 1.15, warm: 1.22, swirl: 1.25, rotZ: 0, bob: 0.008, blink: false, churn: 1.4, starAmt: 1.4, vignette: 0, sleep: 0, spec: 1.1 },
  surprised: { rot: [0, 0], flip: [1, 1], band: 0, dot: 0, ring: 1, size: 1.12, gap: 0.162, lift: 0.006, openY: 1.22, bright: 1.22, warm: 1.05, swirl: 1.7, rotZ: 0, bob: 0.008, blink: false, churn: 2, starAmt: 1.35, vignette: 0, sleep: 0, spec: 1.2 },
  confused: { rot: [-0.18, 0.3], flip: [1, -1], band: 0.12, dot: 0, ring: 0, size: 1, gap: 0.155, lift: 0, openY: 1, bright: 1, warm: 1, swirl: 1.35, rotZ: 0.02, bob: 0, blink: true, churn: 1.5, starAmt: 1, vignette: 0.08, sleep: 0, spec: 0.4 }
};

export function createActor(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  _renderer: THREE.WebGLRenderer,
  canvas: HTMLCanvasElement,
  palette: MolingPalette,
  look: MolingLook = {},
  form: MolingForm = 'sphere',
  silhouette = false
): MolingActor {
  const amount = (value: number | undefined) =>
    Math.max(0, Math.min(1, typeof value === 'number' && Number.isFinite(value) ? value : 0));
  const bleedAmt = amount(look.bleed);
  const coreAmt = amount(look.core);
  const outlineAmt = amount(look.outline);
  const rippleAmt = amount(look.ripple);

  const root = new THREE.Group();
  scene.add(root);

  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const sphere = buildSphereData();

  // ---------- 玻璃壳：完整球面 ----------
  // 真实 transmission 会把 0.5px 的球内星点在半分辨率缓冲里糊掉，
  // 这里用「球内星云 + 边缘位移折射 + 加法高光/轮廓壳」保住 130px 的星点。
  const glassGeometry = makeSphereGeometry(sphere, 1);
  const glassMaterial = createGlassMaterial();
  const glass = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(glassGeometry, glassMaterial);
  glass.renderOrder = 5;
  bodyPivot.add(glass);

  // ---------- 球内星云：同一曲面向内缩一点 ----------
  const nebulaGeometry = makeSphereGeometry(sphere, INNER_SCALE);
  const nebulaMaterial = createNebulaMaterial(palette);
  const nebula = new THREE.Mesh(nebulaGeometry, nebulaMaterial);
  nebula.renderOrder = 1;
  bodyPivot.add(nebula);

  // 结构性形态：玻璃壳与内部星云必须一起变形，否则会露出缝
  applyFormToSphere(glassGeometry, form);
  applyFormToSphere(nebulaGeometry, form);

  const flatMaterial = silhouette ? new THREE.MeshBasicMaterial({ color: 0x000000 }) : null;
  if (flatMaterial) glass.material = flatMaterial;

  // ---------- 月牙咬口：弧形玻璃抱在右侧，中间留负形缺口 ----------
  let crescent: THREE.Mesh | null = null;
  let crescentBridge: THREE.Mesh | null = null;
  let crescentMaterial: THREE.ShaderMaterial | null = null;
  if (form === 'crescent') {
    const shape = new THREE.Shape();
    const outer = 0.68;
    const inner = 0.58;
    const a0 = -1.02;
    const a1 = 1.02;
    shape.absarc(0, 0, outer, a0, a1, false);
    shape.absarc(0, 0, inner, a1, a0, true);
    const crescentGeometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.18,
      bevelEnabled: true,
      bevelSize: 0.022,
      bevelThickness: 0.022,
      bevelSegments: 4,
      curveSegments: 72
    });
    crescentGeometry.translate(0, 0, -0.09);
    crescentMaterial = createCrescentMaterial();
    crescent = new THREE.Mesh(
      crescentGeometry,
      flatMaterial || crescentMaterial
    );
    crescent.renderOrder = 6;
    bodyPivot.add(crescent);

    // 下侧尖端与球体咬合：一小段桥，避免月牙看起来是悬浮的
    const bridgeGeometry = new THREE.SphereGeometry(0.10, 24, 24);
    crescentBridge = new THREE.Mesh(bridgeGeometry, flatMaterial || crescentMaterial);
    crescentBridge.position.set(Math.cos(a0) * 0.52, Math.sin(a0) * 0.52, 0);
    crescentBridge.renderOrder = 6;
    bodyPivot.add(crescentBridge);
  }

  // ---------- 墨核外露：球壳底部伸出一小截墨足 ----------
  let foot: THREE.Mesh | null = null;
  let footMaterial: THREE.ShaderMaterial | null = null;
  let inkInner: THREE.Mesh | null = null;
  let inkInnerMaterial: THREE.ShaderMaterial | null = null;
  if (form === 'inkfoot') {
    // 玻璃里的墨先升到球腹，再从底部露出一小截
    inkInnerMaterial = createCoreMaterial();
    inkInnerMaterial.uniforms.uAmt.value = 1;
    inkInner = new THREE.Mesh(new THREE.SphereGeometry(0.36, 64, 48), inkInnerMaterial);
    inkInner.scale.set(1, 0.55, 1);
    inkInner.position.set(0, -0.20, 0);
    inkInner.renderOrder = 2;
    bodyPivot.add(inkInner);

    const footGeometry = new THREE.SphereGeometry(0.31, 64, 48);
    footGeometry.scale(1, 0.42, 1);
    footMaterial = createFootMaterial();
    foot = new THREE.Mesh(footGeometry, flatMaterial || footMaterial);
    foot.position.set(0, -0.48, 0.02);
    foot.renderOrder = 2.5;
    bodyPivot.add(foot);
  }

  // ---------- 眼睛 ----------
  const eyeMaterial = createEyeMaterial(palette);
  const eyes = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.52), eyeMaterial);
  eyes.position.set(0, 0.052, 0.56);
  eyes.renderOrder = 8;
  bodyPivot.add(eyes);



  // ---------- 月白光晕与贴身墨影 ----------
  const haloTexture = createGlowTexture();
  const haloMaterial = new THREE.MeshBasicMaterial({
    map: haloTexture,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), haloMaterial);
  halo.position.set(0.02, -0.02, -1.1);
  halo.renderOrder = 0;
  scene.add(halo);

  // 墨影不是底板：贴在球体正后方，只有球外一圈可见，边缘被噪声侵蚀
  const shadowTexture = createInkShadowTexture();
  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    depthWrite: false,
    depthTest: false
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), shadowMaterial);
  shadow.position.set(0.0, 0.0, -1.2);
  shadow.renderOrder = -1;
  scene.add(shadow);

  if (silhouette) {
    halo.visible = false;
    shadow.visible = false;
    eyes.visible = false;
    nebula.visible = false;
    if (inkInner) inkInner.visible = false;
  }

  // ---------- 实验层：全部默认关闭；只由对比页/灰度开关打开 ----------
  let bleed: THREE.Mesh | null = null;
  let bleedMaterial: THREE.ShaderMaterial | null = null;
  if (bleedAmt > 0) {
    bleedMaterial = createBleedMaterial();
    bleedMaterial.uniforms.uAmt.value = bleedAmt;
    bleed = new THREE.Mesh(new THREE.PlaneGeometry(1.95, 1.95), bleedMaterial);
    bleed.position.set(0.0, -0.01, -1.0);
    // 画在月白光晕之后：否则加法光晕会把墨色重新提亮，1x 下几乎看不见
    bleed.renderOrder = 0.3;
    scene.add(bleed);
  }

  let core: THREE.Mesh | null = null;
  let coreMaterial: THREE.ShaderMaterial | null = null;
  if (coreAmt > 0) {
    coreMaterial = createCoreMaterial();
    coreMaterial.uniforms.uAmt.value = coreAmt;
    core = new THREE.Mesh(new THREE.SphereGeometry(0.33, 72, 84), coreMaterial);
    core.position.set(0.0, -0.12, 0.0);
    core.renderOrder = 2;
    bodyPivot.add(core);
  }

  let ripple: THREE.Mesh | null = null;
  let rippleMaterial: THREE.ShaderMaterial | null = null;
  if (rippleAmt > 0) {
    rippleMaterial = createRippleMaterial();
    rippleMaterial.uniforms.uAmt.value = rippleAmt;
    ripple = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.0), rippleMaterial);
    ripple.position.set(0.0, -0.62, -0.55);
    ripple.renderOrder = 0.5;
    scene.add(ripple);
  }

  // ---------- 环境与光 ----------
  const env = createEnvironment();
  const pmrem = new THREE.PMREMGenerator(_renderer);
  const envTexture = pmrem.fromScene(env.scene, 0.035).texture;
  scene.environment = envTexture;

  const keyLight = new THREE.DirectionalLight(new THREE.Color('#fff0d2'), 1.6);
  keyLight.position.set(-2.0, 2.6, 2.2);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(new THREE.Color('#46d8e8'), 1.8);
  rimLight.position.set(-0.6, -0.2, -2.6);
  scene.add(rimLight);

  const backLight = new THREE.DirectionalLight(new THREE.Color('#1a7f95'), 0.9);
  backLight.position.set(1.6, 0.4, -1.6);
  scene.add(backLight);

  // ---------- 拾取 ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickPoint = new THREE.Vector3();
  const worldPerPixel = 1 / BALL_PX;

  function pick(clientX: number, clientY: number): THREE.Vector3 {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(glass, false);
    if (hits.length > 0) {
      pickPoint.copy(hits[0].point);
      bodyPivot.worldToLocal(pickPoint);
      return pickPoint.clone();
    }
    return new THREE.Vector3(0, 0, BODY_RADIUS);
  }

  // ---------- 表情状态：目标 + 当前插值 ----------
  let exprName: MolingExpression = 'idle';
  const expr: ExpressionSpec = {
    ...EXPRESSIONS.idle,
    rot: [...EXPRESSIONS.idle.rot] as [number, number],
    flip: [...EXPRESSIONS.idle.flip] as [number, number]
  };
  let sinceSwitch = 0;
  let blinkCountdown = 2.4;
  let blinkPhase = 0;

  function setExpression(name: MolingExpression): void {
    if (name === exprName) return;
    exprName = EXPRESSIONS[name] ? name : 'idle';
    // 只改目标；当前值由 update 逐帧逼近，形状与氛围都是连续过渡
    sinceSwitch = 0;
  }

  function update(dt: number, t: number, view: ActorView): void {
    const spec = EXPRESSIONS[exprName] || EXPRESSIONS.idle;
    const k = 1 - Math.exp(-dt * 7);
    expr.rot[0] += (spec.rot[0] - expr.rot[0]) * k;
    expr.rot[1] += (spec.rot[1] - expr.rot[1]) * k;
    expr.flip[0] += (spec.flip[0] - expr.flip[0]) * k;
    expr.flip[1] += (spec.flip[1] - expr.flip[1]) * k;
    expr.band += (spec.band - expr.band) * k;
    expr.dot += (spec.dot - expr.dot) * k;
    expr.ring += (spec.ring - expr.ring) * k;
    expr.size += (spec.size - expr.size) * k;
    expr.gap += (spec.gap - expr.gap) * k;
    expr.lift += (spec.lift - expr.lift) * k;
    expr.openY += (spec.openY - expr.openY) * k;
    expr.bright += (spec.bright - expr.bright) * k;
    expr.warm += (spec.warm - expr.warm) * k;
    expr.swirl += (spec.swirl - expr.swirl) * k;
    expr.rotZ += (spec.rotZ - expr.rotZ) * k;
    expr.bob += (spec.bob - expr.bob) * k;
    expr.churn += (spec.churn - expr.churn) * k;
    expr.starAmt += (spec.starAmt - expr.starAmt) * k;
    expr.vignette += (spec.vignette - expr.vignette) * k;
    expr.sleep += (spec.sleep - expr.sleep) * k;
    expr.spec += (spec.spec - expr.spec) * k;
    sinceSwitch += dt;

    // 眨眼：随表情启用，闭合 0.16s
    if (expr.blink && !view.reduced) {
      blinkCountdown -= dt;
      if (blinkCountdown <= 0) {
        blinkPhase = 0.0001;
        blinkCountdown = 2.6 + Math.random() * 2.8;
      }
    }
    if (blinkPhase > 0) {
      blinkPhase += dt / 0.16;
      if (blinkPhase >= 1) blinkPhase = 0;
    }
    const blinkMul = blinkPhase > 0 ? 1 - Math.sin(Math.PI * Math.min(1, blinkPhase)) * 0.94 : 1;

    const sleep = view.reduced ? 0 : expr.sleep;
    const breathRate = 1.55 - sleep * 0.85;
    const breathAmp = 0.012 + sleep * 0.010;
    const breath = view.reduced ? 0 : Math.sin(t * breathRate) * breathAmp;
    // 极轻的各向异性起伏：像液体表面在自重下轻轻晃，不改变"是个球"的读法
    const wob = view.reduced ? 0 : Math.sin(t * 2.3) * 0.005 + Math.sin(t * 1.41 + 0.9) * 0.004;
    // 情绪形变：出错时短促抖动，惊讶时快速鼓一下
    const shake =
      exprName === 'error' && sinceSwitch < 0.55
        ? Math.sin(sinceSwitch * 46) * 0.02 * (1 - sinceSwitch / 0.55)
        : 0;
    const pop = exprName === 'surprised' && sinceSwitch < 0.42 ? Math.sin((sinceSwitch / 0.42) * Math.PI) * 0.05 : 0;

    // 体态动作：克制、带惯性，不做弹簧式来回弹跳
    const gT = sinceSwitch;
    let gsx = 0;
    let gsy = 0;
    let gy = 0;
    let grot = 0;
    if (!view.reduced) {
      if (exprName === 'thinking') {
        // 先缩再弹：负半波先收，再轻微过冲，随后回正
        const wave = -Math.sin(gT * 15) * Math.exp(-gT * 4.6) * 0.03 * smooth01(0, 0.12, gT);
        gsx = wave;
        gsy = wave;
      } else if (exprName === 'answering') {
        // 轻微点头：一次前倾再回正，不连续点头
        const nod = Math.sin(Math.min(gT, 0.6) / 0.6 * Math.PI);
        grot = -nod * 0.05;
        gy = -nod * 0.006;
      } else if (exprName === 'listening') {
        // 被唤起：鼓一下，随后落回
        const puff = Math.sin(Math.min(gT, 0.42) / 0.42 * Math.PI) * 0.022;
        gsx = puff;
        gsy = puff;
      } else if (exprName === 'happy') {
        gsy = Math.sin(Math.min(gT, 0.5) / 0.5 * Math.PI) * 0.018;
      }
    }
    const sleepSink = -sleep * (0.006 + Math.sin(t * 0.9) * 0.004);
    // 拖拽惯性：身体比窗口晚半拍，最多 2px，松手后自然回正
    const lagX = Math.max(-0.02, Math.min(0.02, -view.tailZ * 0.03));
    const lagY = Math.max(-0.015, Math.min(0.015, -view.tailX * 0.02));
    bodyPivot.scale.set(
      1 - view.squash * 0.7 + breath * 0.4 + wob + pop + gsx,
      1 + view.squash - breath - wob * 0.6 + pop + gsy,
      1 - view.squash * 0.25
    );
    // 悬停只抬 1.2% 球径，移开后随同一弹簧自然落回
    bodyPivot.position.x = lagX;
    bodyPivot.position.y =
      Math.sin(t * 1.9) * expr.bob + view.hover * 0.012 + sleepSink + gy + lagY;
    bodyPivot.rotation.z = view.tiltZ + expr.rotZ + shake;
    bodyPivot.rotation.x = view.tiltX + grot;

    glassMaterial.uniforms.uTime.value = t;
    glassMaterial.uniforms.uBreak.value = outlineAmt;
    (glassMaterial.uniforms.uSpecShift.value as THREE.Vector2).set(
      Math.sin(t * 0.11) * 0.12 * outlineAmt,
      Math.cos(t * 0.09) * 0.085 * outlineAmt
    );
    if (bleedMaterial) {
      bleedMaterial.uniforms.uTime.value = t;
      bleedMaterial.uniforms.uAmt.value = bleedAmt;
    }
    if (core && coreMaterial) {
      coreMaterial.uniforms.uTime.value = t;
      coreMaterial.uniforms.uAmt.value = coreAmt;
      core.rotation.y = t * 0.055;
      core.rotation.z = Math.sin(t * 0.18) * 0.10;
      const beat = 1 + Math.sin(t * 0.62) * 0.045;
      // 压扁成墨池：横向铺开、纵向收敛，避免读成“球里还有一颗球”
      core.scale.set(beat, beat * 0.76, beat);
    }
    if (rippleMaterial) {
      rippleMaterial.uniforms.uTime.value = t;
      rippleMaterial.uniforms.uAmt.value = rippleAmt;
    }
    nebulaMaterial.uniforms.uTime.value = t;
    nebulaMaterial.uniforms.uBright.value = expr.bright * (1 + view.hover * 0.06);
    nebulaMaterial.uniforms.uWarm.value = expr.warm;
    nebulaMaterial.uniforms.uSwirl.value = expr.swirl;
    nebulaMaterial.uniforms.uChurn.value = expr.churn;
    nebulaMaterial.uniforms.uStarAmt.value = expr.starAmt;
    nebulaMaterial.uniforms.uVignette.value = expr.vignette;
    // 拖动惯性：球内墨雾朝运动反方向缓慢流动
    (nebulaMaterial.uniforms.uFlow.value as THREE.Vector2).set(-view.tailZ * 0.8, view.tailX * 0.55);

    eyeMaterial.uniforms.uFlash.value = view.eyeFlash;
    (eyeMaterial.uniforms.uShift.value as THREE.Vector2).set(view.gazeX * 0.024, view.gazeY * 0.016);
    (eyeMaterial.uniforms.uRot.value as THREE.Vector2).set(expr.rot[0], expr.rot[1]);
    (eyeMaterial.uniforms.uFlip.value as THREE.Vector2).set(expr.flip[0], expr.flip[1]);
    eyeMaterial.uniforms.uBand.value = expr.band;
    eyeMaterial.uniforms.uDot.value = expr.dot;
    eyeMaterial.uniforms.uRing.value = expr.ring;
    eyeMaterial.uniforms.uSize.value = expr.size;
    eyeMaterial.uniforms.uGap.value = expr.gap;
    eyeMaterial.uniforms.uLift.value = expr.lift;
    // 回答态：随“说话”轻微张合，读起来像在出声
    const talk = exprName === 'answering' ? (Math.sin(t * 9.5) * 0.5 + 0.5) * 0.1 : 0;
    eyeMaterial.uniforms.uOpenY.value = expr.openY * blinkMul * (1 + talk);
    eyeMaterial.uniforms.uSpec.value = expr.spec;

    haloMaterial.opacity = 0.28 + Math.sin(t * 1.1) * 0.03 + view.eyeFlash * 0.06 + view.hover * 0.05;
    const haloScale = 1 + view.hover * 0.015;
    halo.scale.set(haloScale, haloScale, 1);
    // 光晕跟着惯性稍稍落后，拖动时能看出重量
    halo.position.x = -view.tailZ * 0.5 + Math.sin(t * 0.7) * 0.012;
    halo.position.y = 0.02 + view.tailX * 0.4;
    // 墨影贴球走：比光晕更贴身、更快跟上
    shadow.position.x = -view.tailZ * 0.28;
    shadow.position.y = view.tailX * 0.22;
    shadowMaterial.opacity = 0.95;
  }

  function dispose(): void {
    scene.environment = null;
    scene.remove(root);
    scene.remove(halo);
    scene.remove(shadow);
    if (bleed) scene.remove(bleed);
    if (ripple) scene.remove(ripple);
    envTexture.dispose();
    pmrem.dispose();
    env.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
    glassGeometry.dispose();
    glassMaterial.dispose();
    nebulaGeometry.dispose();
    nebulaMaterial.dispose();
    eyes.geometry.dispose();
    eyeMaterial.dispose();
    halo.geometry.dispose();
    haloTexture.dispose();
    haloMaterial.dispose();
    shadow.geometry.dispose();
    shadowTexture.dispose();
    shadowMaterial.dispose();
    crescent?.geometry.dispose();
    crescentBridge?.geometry.dispose();
    crescentMaterial?.dispose();
    foot?.geometry.dispose();
    footMaterial?.dispose();
    inkInner?.geometry.dispose();
    inkInnerMaterial?.dispose();
    flatMaterial?.dispose();
    if (bleed) {
      bleed.geometry.dispose();
      bleedMaterial?.dispose();
    }
    if (core) {
      core.geometry.dispose();
      coreMaterial?.dispose();
    }
    if (ripple) {
      ripple.geometry.dispose();
      rippleMaterial?.dispose();
    }
  }

  return {
    root,
    worldPerPixel: () => worldPerPixel,
    pick,
    setExpression,
    update,
    dispose
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/** 暗棚 + 顶部柔光箱 + 底部青光的 PMREM 环境 */
function createEnvironment(): { scene: THREE.Scene } {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#02070a');

  const panel = (
    w: number,
    h: number,
    color: string,
    intensity: number,
    x: number,
    y: number,
    z: number
  ) => {
    const geometry = new THREE.PlaneGeometry(w, h);
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };

  panel(3.2, 1.7, '#fff4e2', 4.2, -3.0, 3.4, 2.4);
  panel(3.4, 0.55, '#ffffff', 2.6, 0.2, 4.2, 0.6);
  panel(4.6, 1.0, '#30c9dd', 1.5, 0.3, -3.4, 1.1);
  panel(1.0, 4.2, '#4fe6f2', 0.8, 3.2, 0.2, -3.4);
  return { scene };
}
