import * as THREE from 'three';
import type { MolingPalette } from './theme';

const MAX = 520;

export interface DustSystem {
  points: THREE.Points;
  burst(dir: THREE.Vector3, count: number): void;
  implode(count: number): void;
  /** 拖动时从球缘甩出几粒墨点，表达惯性，不做条状拖尾 */
  rim(count: number, dx: number, dy: number): void;
  /** 甩动后的星星/螺旋粒子：复用同一张 Points 与同一次 draw call，不新建画布 */
  dizzy(count: number): void;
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
  /** 0 = 墨点，1 = 星星；同一个 Points 里用分支着色，不额外加 draw call */
  const kinds = new Float32Array(MAX);
  const velocities = new Float32Array(MAX * 3);
  const life = new Float32Array(MAX);
  const ttl = new Float32Array(MAX);
  const gravity = new Float32Array(MAX);
  const peak = new Float32Array(MAX);

  const ink = new THREE.Color('#04080b');
  const starColor = new THREE.Color('#ffd479');
  const rimColor = palette.fill.clone().lerp(new THREE.Color('#8ed6dd'), 0.55);

  let cursor = 0;

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  const seedAttr = new THREE.BufferAttribute(seeds, 1);
  const kindAttr = new THREE.BufferAttribute(kinds, 1);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('aSize', sizeAttr);
  geometry.setAttribute('aAlpha', alphaAttr);
  geometry.setAttribute('aSeed', seedAttr);
  geometry.setAttribute('aKind', kindAttr);
  geometry.setDrawRange(0, MAX);

  const uniforms = {
    uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 3) },
    uInk: { value: ink.clone() },
    uRim: { value: rimColor.clone() },
    uStar: { value: starColor.clone() }
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      attribute float aSeed;
      attribute float aKind;
      varying float vAlpha;
      varying float vSeed;
      varying float vKind;
      uniform float uPixelRatio;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float base = mix(150.0, 260.0, step(0.5, aKind));
        gl_PointSize = clamp(base * aSize * uPixelRatio / max(0.001, -mv.z), 1.2, 22.0);
        vAlpha = aAlpha;
        vSeed = aSeed;
        vKind = aKind;
      }
    `,
    fragmentShader: `
      uniform vec3 uInk;
      uniform vec3 uRim;
      uniform vec3 uStar;
      varying float vAlpha;
      varying float vSeed;
      varying float vKind;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        if (vKind > 0.5) {
          // 四芒星：十字 + 斜十字，中心提亮；小尺寸下也能看出是“星星”而不是圆点
          float r = length(q);
          float arms = min(min(abs(q.x), abs(q.y)), min(abs(q.x - q.y), abs(q.x + q.y)) * 0.7071);
          float spark = 1.0 - smoothstep(0.025, 0.15, arms);
          spark *= smoothstep(0.5, 0.14, r);
          float core = 1.0 - smoothstep(0.0, 0.17, r);
          float a = clamp(max(spark * 0.9, core), 0.0, 1.0);
          if (a <= 0.01) discard;
          vec3 color = mix(uStar, vec3(1.0), core * 0.65);
          gl_FragColor = vec4(color, a * vAlpha);
          return;
        }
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
    alpha: number,
    kind = 0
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
    kinds[i] = kind;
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

  /**
   * 甩动晕眩：一圈星星绕着脑袋螺旋扩散。
   * 复用上面同一份 BufferGeometry / Points / draw call，只把 aKind 标成 1；
   * 不新建画布，也不起第二个 rAF。
   */
  function dizzy(count: number): void {
    for (let i = 0; i < count; i += 1) {
      // 三圈星星错开角度，切线速度随半径递增 → 看起来是一圈圈绕头螺旋
      const ring = i % 3;
      const angle = (i / Math.max(1, count)) * Math.PI * 2 + ring * 0.42 + (Math.random() - 0.5) * 0.18;
      const radius = 0.25 + ring * 0.075 + Math.random() * 0.035;
      const x = Math.cos(angle) * radius;
      const y = 0.13 + Math.sin(angle) * radius * 0.72;
      const tangent = 0.5 + ring * 0.16 + Math.random() * 0.18;
      spawn(
        x,
        y,
        0.14 + Math.random() * 0.2,
        -Math.sin(angle) * tangent,
        Math.cos(angle) * tangent * 0.7 + 0.12,
        (Math.random() - 0.5) * 0.08,
        0.024 + Math.pow(Math.random(), 1.8) * 0.03,
        0.9 + Math.random() * 0.5,
        -0.16,
        0.95,
        1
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
      kindAttr.needsUpdate = true;
    }
  }

  function dispose(): void {
    geometry.dispose();
    material.dispose();
  }

  return { points, burst, implode, rim, dizzy, shift, setPixelRatio, update, dispose };
}
