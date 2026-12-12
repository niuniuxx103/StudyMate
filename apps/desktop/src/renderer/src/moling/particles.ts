import * as THREE from 'three';
import type { MolingPalette } from './theme';

const MAX = 520;

export interface DustSystem {
  points: THREE.Points;
  burst(dir: THREE.Vector3, count: number): void;
  implode(count: number): void;
  /** 拖动时从球缘甩出几粒墨点，表达惯性，不做条状拖尾 */
  rim(count: number, dx: number, dy: number): void;
  shift(dx: number, dy: number, worldPerPixel: number): void;
  setPixelRatio(value: number): void;
  update(dt: number, t: number): void;
  dispose(): void;
}

/**
 * 事件墨花：点击时从球面甩出墨点，拖动时在尾巴附近留下细墨迹。
 * 不再有常驻金色外飘粒子；星点只存在于球内。
 */
export function createDust(palette: MolingPalette): DustSystem {
  const positions = new Float32Array(MAX * 3);
  const sizes = new Float32Array(MAX);
  const alphas = new Float32Array(MAX);
  const seeds = new Float32Array(MAX);
  const velocities = new Float32Array(MAX * 3);
  const life = new Float32Array(MAX);
  const ttl = new Float32Array(MAX);
  const gravity = new Float32Array(MAX);
  const peak = new Float32Array(MAX);

  const ink = new THREE.Color('#04080b');
  const rimColor = palette.fill.clone().lerp(new THREE.Color('#8ed6dd'), 0.55);

  let cursor = 0;

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  const seedAttr = new THREE.BufferAttribute(seeds, 1);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('aSize', sizeAttr);
  geometry.setAttribute('aAlpha', alphaAttr);
  geometry.setAttribute('aSeed', seedAttr);
  geometry.setDrawRange(0, MAX);

  const uniforms = {
    uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 3) },
    uInk: { value: ink.clone() },
    uRim: { value: rimColor.clone() }
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      attribute float aSeed;
      varying float vAlpha;
      varying float vSeed;
      uniform float uPixelRatio;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(150.0 * aSize * uPixelRatio / max(0.001, -mv.z), 1.2, 14.0);
        vAlpha = aAlpha;
        vSeed = aSeed;
      }
    `,
    fragmentShader: `
      uniform vec3 uInk;
      uniform vec3 uRim;
      varying float vAlpha;
      varying float vSeed;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        // 轻微不规则：两瓣叠加，避免完美圆点
        float d1 = length(q);
        float d2 = length(q - vec2(0.11, -0.07) * (vSeed - 0.5));
        float d = min(d1, d2 * 0.92);
        float a = 1.0 - smoothstep(0.30, 0.50, d);
        if (a <= 0.01) discard;
        float rimMask = smoothstep(0.30, 0.47, d);
        vec3 color = mix(uInk, uRim, rimMask * 0.75);
        gl_FragColor = vec4(color, a * vAlpha * 0.92);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 6;

  function spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    lifeSec: number,
    gravityValue: number,
    alpha: number
  ) {
    const i = cursor;
    cursor = (cursor + 1) % MAX;
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    velocities[i * 3] = vx;
    velocities[i * 3 + 1] = vy;
    velocities[i * 3 + 2] = vz;
    sizes[i] = size;
    life[i] = lifeSec;
    ttl[i] = lifeSec;
    peak[i] = alpha;
    alphas[i] = alpha;
    seeds[i] = Math.random();
    gravity[i] = gravityValue;
  }

  function burst(dir: THREE.Vector3, count: number): void {
    const origin = dir.clone();
    const length = Math.max(0.001, origin.length());
    origin.multiplyScalar(1.02 / length);
    const normal = origin.clone().normalize();
    const tangent = new THREE.Vector3(0, 1, 0).cross(normal).normalize();
    if (tangent.lengthSq() < 0.01) tangent.set(1, 0, 0);
    const bitangent = normal.clone().cross(tangent).normalize();

    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const spread = 0.12 + Math.random() * 0.62;
      const vx = (tangent.x * Math.cos(angle) + bitangent.x * Math.sin(angle)) * spread + normal.x * (0.10 + Math.random() * 0.30);
      const vy = (tangent.y * Math.cos(angle) + bitangent.y * Math.sin(angle)) * spread + normal.y * (0.10 + Math.random() * 0.30);
      const vz = (tangent.z * Math.cos(angle) + bitangent.z * Math.sin(angle)) * spread + normal.z * (0.10 + Math.random() * 0.30);
      const jitter = 0.06;
      spawn(
        origin.x + (Math.random() - 0.5) * jitter,
        origin.y + (Math.random() - 0.5) * jitter,
        origin.z + (Math.random() - 0.5) * jitter,
        vx,
        vy - 0.12,
        vz,
        0.012 + Math.pow(Math.random(), 1.6) * 0.050,
        0.42 + Math.random() * 0.55,
        1.5,
        0.72 + Math.random() * 0.28
      );
    }
  }

  function rim(count: number, dx: number, dy: number): void {
    const len = Math.hypot(dx, dy);
    if (len < 0.001) return;
    // 屏幕位移 → 世界方向（y 轴翻转），墨点从运动反方向的球缘甩出
    const nx = dx / len;
    const ny = -dy / len;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.atan2(ny, nx) + (Math.random() - 0.5) * 0.9;
      const r = 0.47 + Math.random() * 0.05;
      spawn(
        Math.cos(angle) * r,
        Math.sin(angle) * r,
        0.05 + Math.random() * 0.1,
        Math.cos(angle) * (0.06 + Math.random() * 0.1),
        Math.sin(angle) * (0.06 + Math.random() * 0.1) + 0.02,
        0,
        0.007 + Math.random() * 0.012,
        0.35 + Math.random() * 0.45,
        0.35,
        0.25 + Math.random() * 0.25
      );
    }
  }

  function implode(count: number): void {
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 0.55 + Math.random() * 0.25;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * 0.7;
      spawn(
        x,
        y,
        (Math.random() - 0.5) * 0.2,
        -x * 1.4,
        -y * 1.4,
        0,
        0.008 + Math.random() * 0.014,
        0.32 + Math.random() * 0.26,
        0,
        0.35
      );
    }
  }

  function shift(dx: number, dy: number, worldPerPixel: number): void {
    const sx = dx * worldPerPixel;
    const sy = -dy * worldPerPixel;
    for (let i = 0; i < MAX; i += 1) {
      positions[i * 3] -= sx;
      positions[i * 3 + 1] -= sy;
    }
    positionAttr.needsUpdate = true;
  }

  function setPixelRatio(value: number): void {
    uniforms.uPixelRatio.value = Math.min(value, 3);
  }

  function update(dt: number): void {
    let any = false;
    for (let i = 0; i < MAX; i += 1) {
      if (life[i] <= 0) continue;
      any = true;
      life[i] -= dt;
      if (life[i] <= 0) {
        alphas[i] = 0;
        continue;
      }
      velocities[i * 3 + 1] -= gravity[i] * dt;
      positions[i * 3] += velocities[i * 3] * dt;
      positions[i * 3 + 1] += velocities[i * 3 + 1] * dt;
      positions[i * 3 + 2] += velocities[i * 3 + 2] * dt;
      const k = life[i] / ttl[i];
      alphas[i] = peak[i] * Math.min(1, k * 3.2);
    }
    if (any) {
      positionAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      seedAttr.needsUpdate = true;
    }
  }

  function dispose(): void {
    geometry.dispose();
    material.dispose();
  }

  return { points, burst, implode, rim, shift, setPixelRatio, update, dispose };
}
