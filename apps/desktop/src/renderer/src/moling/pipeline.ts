import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

/**
 * 舞台 CSS 尺寸：只有球体，四周留出发光晕的扩散范围。
 * 透视相机按「屏幕高度 200px = 世界 200/130」标定，球心落在舞台正中。
 */
export const STAGE_WIDTH = 180;
export const STAGE_HEIGHT = 180;
/** 球体在屏幕上的直径（CSS px）：整体较上一版缩小约 10% */
export const BALL_PX = 117;
/** 球心在舞台内的像素位置 */
export const BALL_ANCHOR = { x: 90, y: 90 };
/** 按物理显示像素 1:1 渲染：DPR 上限 3，不再叠 1.5x SSAA 超采样（画面只占约 180 CSS px，超采样肉眼无收益但会多占 GPU 帧缓冲） */
export const MAX_DPR = 3;
export const SSAA = 1.0;

export interface MolingPipeline {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  resize(): void;
  pixelRatio(): number;
  /** 画布绘制缓冲尺寸（设备像素），描边等屏幕空间效果按它换算 */
  drawSize(): { width: number; height: number };
  render(): void;
  /** 渲染当前帧并立刻导出 PNG dataURL，供 A/B 基准脚本取图 */
  snapshot(): string;
  /** 完整一帧（含 bloom 等后处理）的 draw call / 三角形统计 */
  profile(): { calls: number; triangles: number };
  dispose(): void;
}

export interface PipelineOptions {
  /**
   * 固定像素比（默认按 DPR 自适应，1 个绘制像素对应 1 个物理像素）。
   * 基准脚本用它把「球体 117 CSS px」精确映射到 128/256/512 输出像素。
   */
  pixelRatio?: number;
}

/**
 * 最终合成：base + bloom 一起处理，明确输出预乘 alpha。
 * Bloom 会污染 alpha，所以这里用亮度反推发光区的覆盖度，再统一预乘，
 * 避免透明窗口在角色周围出现黑雾或方块底。
 */
const FINAL_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1.12 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure;
    varying vec2 vUv;

    vec3 aces(vec3 x) {
      const mat3 inputMat = mat3(
        vec3(0.59719, 0.07600, 0.02840),
        vec3(0.35458, 0.90834, 0.13383),
        vec3(0.04823, 0.01566, 0.83777)
      );
      const mat3 outputMat = mat3(
        vec3(1.60475, -0.10208, -0.00327),
        vec3(-0.53108, 1.10813, -0.07276),
        vec3(-0.07367, -0.00605, 1.07602)
      );
      vec3 v = inputMat * x;
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return clamp(outputMat * (a / b), 0.0, 1.0);
    }

    vec3 linearToSRGB(vec3 c) {
      return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    }

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec4 src = texture2D(tDiffuse, vUv);
      vec3 rgb = max(src.rgb, 0.0);
      float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      // 角色本体的 alpha + 发光/bloom 的亮度共同决定覆盖度
      float alpha = clamp(max(src.a, luma * 0.92), 0.0, 1.0);
      vec3 straight = rgb / max(alpha, 0.0001);
      straight *= uExposure;
      straight = aces(straight);
      straight = linearToSRGB(straight);
      // 8bit 深黑渐变的抖动，避免色带
      straight += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
      gl_FragColor = vec4(straight * alpha, alpha);
    }
  `
};

export function createPipeline(canvas: HTMLCanvasElement, options: PipelineOptions = {}): MolingPipeline | null {
  const fixedRatio = options.pixelRatio && options.pixelRatio > 0 ? options.pixelRatio : null;
  const ratioOf = () => fixedRatio ?? pixelRatio();
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false
  }) as WebGL2RenderingContext | null;
  if (!gl) return null;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    context: gl,
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false
  });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(ratioOf());
  renderer.setSize(STAGE_WIDTH, STAGE_HEIGHT, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const fov = 30;
  // 屏幕高 180px 对应世界 180/117；球直径 1.0 → 正好 117px
  const camDistance = STAGE_HEIGHT / BALL_PX / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
  // 球心落在 BALL_ANCHOR（这里正好是舞台正中）
  const aimX = (STAGE_WIDTH / 2 - BALL_ANCHOR.x) / BALL_PX;
  const aimY = -(STAGE_HEIGHT / 2 - BALL_ANCHOR.y) / BALL_PX;
  const camera = new THREE.PerspectiveCamera(fov, STAGE_WIDTH / STAGE_HEIGHT, 0.1, 20);
  camera.position.set(aimX, aimY, camDistance);
  camera.lookAt(aimX, aimY, 0);

  const maxSamples = Number(gl.getParameter(gl.MAX_SAMPLES)) || 0;
  const samples = Math.min(4, maxSamples);
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
    samples,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter
  });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(ratioOf());
  composer.setSize(STAGE_WIDTH, STAGE_HEIGHT);

  const renderPass = new RenderPass(scene, camera);
  const bloom = new UnrealBloomPass(new THREE.Vector2(STAGE_WIDTH, STAGE_HEIGHT), 0.34, 0.45, 0.88);
  // Bloom 的加法合成只加 RGB，不把模糊后的 alpha 铺满画布（否则透明底会出现方块）
  const bloomBlend = bloom.blendMaterial as THREE.Material & {
    blending: THREE.Blending;
    blendSrc: THREE.BlendingDstFactor;
    blendDst: THREE.BlendingDstFactor;
    blendEquation: THREE.BlendingEquation;
    blendSrcAlpha: THREE.BlendingDstFactor | null;
    blendDstAlpha: THREE.BlendingDstFactor | null;
    blendEquationAlpha: THREE.BlendingEquation | null;
  };
  bloomBlend.blending = THREE.CustomBlending;
  bloomBlend.blendEquation = THREE.AddEquation;
  bloomBlend.blendSrc = THREE.SrcAlphaFactor;
  bloomBlend.blendDst = THREE.OneFactor;
  bloomBlend.blendEquationAlpha = THREE.AddEquation;
  bloomBlend.blendSrcAlpha = THREE.ZeroFactor;
  bloomBlend.blendDstAlpha = THREE.OneFactor;
  const finalPass = new ShaderPass(FINAL_SHADER);
  finalPass.material.transparent = true;
  finalPass.material.depthTest = false;
  finalPass.material.depthWrite = false;
  finalPass.material.blending = THREE.NormalBlending;
  finalPass.renderToScreen = true;
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(finalPass);

  let disposed = false;

  return {
    renderer,
    scene,
    camera,
    composer,
    bloom,
    resize() {
      renderer.setPixelRatio(ratioOf());
      composer.setPixelRatio(ratioOf());
      composer.setSize(STAGE_WIDTH, STAGE_HEIGHT);
    },
    pixelRatio: ratioOf,
    drawSize() {
      const size = new THREE.Vector2();
      renderer.getDrawingBufferSize(size);
      return { width: Math.round(size.x), height: Math.round(size.y) };
    },
    render() {
      if (disposed) return;
      composer.render();
    },
    snapshot() {
      if (disposed) return '';
      // preserveDrawingBuffer 关闭时，必须在同一个任务里「渲染完立刻读」才有像素
      composer.render();
      return canvas.toDataURL('image/png');
    },
    profile() {
      if (disposed) return { calls: 0, triangles: 0 };
      const info = renderer.info;
      const prev = info.autoReset;
      // 关掉自动重置：一次 composer.render() 的所有 pass 累加，才是真实 draw call
      info.autoReset = false;
      info.reset();
      composer.render();
      const out = { calls: info.render.calls, triangles: info.render.triangles };
      info.autoReset = prev;
      return out;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const pass of composer.passes) pass.dispose();
      composer.dispose();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        /* 上下文已释放 */
      }
    }
  };
}

function pixelRatio() {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return Math.min(dpr, MAX_DPR) * SSAA;
}
