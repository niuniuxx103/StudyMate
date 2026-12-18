import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { ActorView, MolingActor } from './actor';
import type { MolingExpression } from './types';
import type { MolingPalette } from './theme';

import glbUrl from '../../../../resources/brand/momo/MoMo_v4_2mat_toon.glb?url';
/**
 * 无贴图的旧 GLB：legacy 模式的唯一依赖，同时是「带贴图 GLB 加载失败」时的白模兜底。
 * 几何与新 GLB 逐点一致、且不依赖任何 KTX2 解码器，所以 legacy 与降级都靠它 —— 不要当历史文件删掉。
 */
import legacyGlbUrl from '../../../../resources/brand/momo/MoMo_v2_2mat_sub_mc.glb?url';
/** 2K albedo 主路径是 KTX2（154 KB），PNG 只在解码失败时兜底；两者由 3D 侧同批交付 */
import albedoKtx2Url from '../../../../resources/brand/momo/v3/albedo_2k.ktx2?url';
import albedoPngUrl from '../../../../resources/brand/momo/v3/albedo_2k.png?url';
import aoPngUrl from '../../../../resources/brand/momo/v3/ao_1k.png?url';
import face3Url from '../../../../resources/brand/momo/face3_nomouth.png';
import face4Url from '../../../../resources/brand/momo/face4_nomouth.png';
import face5Url from '../../../../resources/brand/momo/face5_nomouth.png';
import face6Url from '../../../../resources/brand/momo/face6_nomouth.png';
import face7Url from '../../../../resources/brand/momo/face7_nomouth.png';
import face8Url from '../../../../resources/brand/momo/face8_nomouth.png';
import face9Url from '../../../../resources/brand/momo/face9_nomouth.png';
/**
 * 眼睛增强档：A = 原版眼层（与 v3 基准逐像素一致），B = 轻度、C = 重度。
 * B/C 由 tools/momo/eye-enhance.py 在原图 RGB 上增量增强生成，alpha 与原图逐字节相同，
 * 所以轮廓、睫毛、瞳孔形状、笔触边缘一律不动；这里只换脸层贴图，不改几何与坐标基准。
 */
import eye3b from '../../../../resources/brand/momo/faces/v4/b/face3_nomouth.png';
import eye4b from '../../../../resources/brand/momo/faces/v4/b/face4_nomouth.png';
import eye5b from '../../../../resources/brand/momo/faces/v4/b/face5_nomouth.png';
import eye6b from '../../../../resources/brand/momo/faces/v4/b/face6_nomouth.png';
import eye7b from '../../../../resources/brand/momo/faces/v4/b/face7_nomouth.png';
import eye8b from '../../../../resources/brand/momo/faces/v4/b/face8_nomouth.png';
import eye9b from '../../../../resources/brand/momo/faces/v4/b/face9_nomouth.png';
import eye3c from '../../../../resources/brand/momo/faces/v4/c/face3_nomouth.png';
import eye4c from '../../../../resources/brand/momo/faces/v4/c/face4_nomouth.png';
import eye5c from '../../../../resources/brand/momo/faces/v4/c/face5_nomouth.png';
import eye6c from '../../../../resources/brand/momo/faces/v4/c/face6_nomouth.png';
import eye7c from '../../../../resources/brand/momo/faces/v4/c/face7_nomouth.png';
import eye8c from '../../../../resources/brand/momo/faces/v4/c/face8_nomouth.png';
import eye9c from '../../../../resources/brand/momo/faces/v4/c/face9_nomouth.png';
import eye3d from '../../../../resources/brand/momo/faces/v5/d/face3_nomouth.png';
import eye4d from '../../../../resources/brand/momo/faces/v5/d/face4_nomouth.png';
import eye5d from '../../../../resources/brand/momo/faces/v5/d/face5_nomouth.png';
import eye6d from '../../../../resources/brand/momo/faces/v5/d/face6_nomouth.png';
import eye7d from '../../../../resources/brand/momo/faces/v5/d/face7_nomouth.png';
import eye8d from '../../../../resources/brand/momo/faces/v5/d/face8_nomouth.png';
import eye9d from '../../../../resources/brand/momo/faces/v5/d/face9_nomouth.png';
import eye3e from '../../../../resources/brand/momo/faces/v5/e/face3_nomouth.png';
import eye4e from '../../../../resources/brand/momo/faces/v5/e/face4_nomouth.png';
import eye5e from '../../../../resources/brand/momo/faces/v5/e/face5_nomouth.png';
import eye6e from '../../../../resources/brand/momo/faces/v5/e/face6_nomouth.png';
import eye7e from '../../../../resources/brand/momo/faces/v5/e/face7_nomouth.png';
import eye8e from '../../../../resources/brand/momo/faces/v5/e/face8_nomouth.png';
import eye9e from '../../../../resources/brand/momo/faces/v5/e/face9_nomouth.png';
import mouthAtlasUrl from '../../../../resources/brand/momo/mouth_atlas.png';
import faceSpecJson from '../../../../resources/brand/momo/face_v2.json';
import mouthInfoJson from '../../../../resources/brand/momo/mouth.json';

/** 与产品球场同尺度：1 世界单位 = 117 CSS px。GLB 自身高 1.0，正好铺满 117px。 */
const BALL_PX = 117;

/** 桌宠着色模式：legacy 为线上现状，v2 为 toon 质感版；默认 legacy，可一键切回。 */
export type MomoRenderMode = 'legacy' | 'v2';

const CFG = {
  EYE_SEP: 0.335,
  EYE_MID: new THREE.Vector2(-0.015, 0.505),
  FACE_OFF: 0.0035,
  MOUTH_OFF: 0.0008
};

/** 贴图自带基色时把材质常量色收白，避免颜色被乘两次 */
const WHITE = new THREE.Color(1, 1, 1);

interface FaceSpec {
  srcNoMouth: string;
  w: number;
  h: number;
  sepNorm: number;
  midNorm: [number, number];
  mouthCenter: [number, number];
  eyesAlpha?: number[][];
  eyesInk?: number[][];
  eyesNorm?: number[][];
}

const FACE_SPEC = faceSpecJson as unknown as Record<string, FaceSpec>;
const MOUTH_INFO = mouthInfoJson as unknown as { quadFacePx: number };
const FACE_URL: Record<string, string> = {
  '3': face3Url,
  '4': face4Url,
  '5': face5Url,
  '6': face6Url,
  '7': face7Url,
  '8': face8Url,
  '9': face9Url
};
/**
 * 眼睛档：
 * A 原版 / B、C 原图 RGB 增量增强（eye-enhance.py）/ D、E 虹膜重绘材质（eye-remat.py，已否决）
 * F、G、H = 可爱档：贴图仍用 A 原图，只在着色器里按眼框坐标补「外缘暖边 + 瞳孔下半透光 +
 * 上眼睑投影 + 睫毛根加深 + 卧蚕微光 + 小高光」，深色大瞳与瞳孔比例一律不动。
 */
export type MomoEyeLevel = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
const FACE_URL_BY_LEVEL: Record<MomoEyeLevel, Record<string, string>> = {
  A: FACE_URL,
  B: { '3': eye3b, '4': eye4b, '5': eye5b, '6': eye6b, '7': eye7b, '8': eye8b, '9': eye9b },
  C: { '3': eye3c, '4': eye4c, '5': eye5c, '6': eye6c, '7': eye7c, '8': eye8c, '9': eye9c },
  D: { '3': eye3d, '4': eye4d, '5': eye5d, '6': eye6d, '7': eye7d, '8': eye8d, '9': eye9d },
  E: { '3': eye3e, '4': eye4e, '5': eye5e, '6': eye6e, '7': eye7e, '8': eye8e, '9': eye9e },
  // 可爱档共用 A 的原图：瞳孔轮廓、排线、睫毛笔触天然一致
  F: FACE_URL,
  G: FACE_URL,
  H: FACE_URL
};
const EYE_LEVELS: MomoEyeLevel[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
/**
 * D/E 的眼睛材质已经画在贴图里（虹膜分层、瞳孔渐变、高光、眼白），着色器那层
 * 「恒定金虹膜 + 香槟眼白 + 固定 catchlight」会把贴图细节洗平，所以按档退火：
 * 1 = A/B/C（原逻辑不变），0 = D/E（只留一点点提亮，避免 toon 暗部把眼睛压暗）。
 * F/G/H 走 A 的原逻辑（保留用户认可的香槟眼白与深色大瞳），只额外叠可爱档笔触。
 */
const EYE_TEX_MAT: Record<MomoEyeLevel, number> = { A: 1, B: 1, C: 1, D: 0, E: 0, F: 1, G: 1, H: 1 };
/**
 * D/E 的金色自发光：贴图里的金虹膜在 toon 暗部会被压成褐色，只对「暖色像素」补光
 * （r-b 越大越补），眼白/灰阶像素不受影响，所以不会把眼白冲成死白。
 */
const EYE_LIFT: Record<MomoEyeLevel, number> = { A: 0, B: 0, C: 0, D: 0.85, E: 1.05, F: 0, G: 0, H: 0 };
/**
 * 可爱档强度：0 = A~E 原逻辑完全不变；F 只做暖边 + 瞳孔透光，G 补齐眼睑/睫毛/卧蚕/小高光，
 * H 再浓一档。所有笔触都按眼框归一化坐标叠加，不改贴图与坐标基准。
 */
const EYE_CUTE: Record<MomoEyeLevel, number> = { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0.6, G: 1.0, H: 1.4 };
/** 脸层可选键（3/4/5 为原始三张，6 弯眼笑 / 7 困倦半闭 / 8 星星眼 / 9 弯眼笑+腮红） */
const FACE_KEYS = ['3', '4', '5', '6', '7', '8', '9'];

const NOISE_GLSL = /* glsl */ `
float hash31(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x),
                 mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
                 mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm3(vec3 p){ return vnoise(p) * 0.65 + vnoise(p * 2.03 + 11.3) * 0.35; }
vec3 hash33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float starLayer(vec3 p, float sc, float r){
  vec3 q = p * sc; vec3 c = floor(q); vec3 f = fract(q); vec3 h = hash33(c);
  vec3 d = f - (0.18 + 0.64 * h);
  float rad = r * (0.30 + 0.70 * h.z);
  float m = 1.0 - smoothstep(rad, rad + 0.055, length(d));
  return m * step(0.56, h.y);
}
float starField(vec3 p){
  return max(starLayer(p, 31.0, 0.080), starLayer(p + vec3(5.3, 9.1, 3.7), 55.0, 0.065));
}
`;

interface MomoUniforms {
  [key: string]: THREE.IUniform;
  uDuo: THREE.IUniform<number>;
  uBodyDuo: THREE.IUniform<number>;
  uEyeHi: THREE.IUniform<number>;
  uGold: THREE.IUniform<THREE.Color>;
  uGoldLo: THREE.IUniform<number>;
  uGoldHi: THREE.IUniform<number>;
  uGoldEmit: THREE.IUniform<number>;
  uRing: THREE.IUniform<number>;
  /** 0 = 默认（原版眼层 + 贴图增量增强，v3 路径）；1 = 可选程序化重绘眼睛，默认关闭 */
  uEyeProc: THREE.IUniform<number>;
  /** 1 = 贴图只是原图（A/B/C），着色器补金；0 = 贴图自带虹膜材质（D/E），着色器退火 */
  uEyeMat: THREE.IUniform<number>;
  /** D/E 暖色自发光强度（只作用在 r-b 大的金色像素上） */
  uEyeLift: THREE.IUniform<number>;
  /** 可爱档强度（F/G/H）：0 = A~E 原逻辑不变，>0 时按眼框坐标叠暖边 / 眼睑 / 卧蚕等笔触 */
  uEyeCute: THREE.IUniform<number>;
  uHandV2: THREE.IUniform<number>;
  uHandV3: THREE.IUniform<number>;
  uHandFix: THREE.IUniform<number>;
  uBlue: THREE.IUniform<THREE.Color>;
  uBlueDark: THREE.IUniform<THREE.Color>;
  uBlueLight: THREE.IUniform<THREE.Color>;
  uBlueRim: THREE.IUniform<THREE.Color>;
  uBlueY0: THREE.IUniform<number>;
  uBlueY1: THREE.IUniform<number>;
  uBlueGlow: THREE.IUniform<number>;
  uHandCol: THREE.IUniform<THREE.Color>;
  uHandSeam: THREE.IUniform<THREE.Color>;
  uHandEdge: THREE.IUniform<THREE.Color>;
  lidL: THREE.IUniform<number>;
  lidR: THREE.IUniform<number>;
  uTint: THREE.IUniform<THREE.Vector3>;
  uSkin: THREE.IUniform<THREE.Color>;
  uEyeGlow: THREE.IUniform<number>;
  uGrain: THREE.IUniform<number>;
  uGrainTex: THREE.IUniform<THREE.Texture>;
  uGrainScale: THREE.IUniform<number>;
  /** 0 = legacy（线上现状），1 = v2 toon */
  uV2: THREE.IUniform<number>;
  uRampSteps: THREE.IUniform<number>;
  uRim2Color: THREE.IUniform<THREE.Color>;
  uRim2: THREE.IUniform<number>;
  uV2Gain: THREE.IUniform<number>;
  uOutlineCol: THREE.IUniform<THREE.Color>;
  uOutlineWidth: THREE.IUniform<number>;
  uShadowCol: THREE.IUniform<THREE.Color>;
  uShadowOpacity: THREE.IUniform<number>;
  uAlbedo: THREE.IUniform<THREE.Texture | null>;
  uAlbedoOn: THREE.IUniform<number>;
  uAO: THREE.IUniform<THREE.Texture | null>;
  uAOOn: THREE.IUniform<number>;
  uResolution: THREE.IUniform<THREE.Vector2>;
}

function makeGrainTexture() {
  const data = new Uint8Array([128, 128, 128, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.needsUpdate = true;
  return tex;
}

function makeUniforms(): MomoUniforms {
  return {
    uTop: { value: new THREE.Color('#334b4f') },
    uBot: { value: new THREE.Color('#0a1214') },
    uRimColor: { value: new THREE.Color('#8fd3dd') },
    uRimStrength: { value: 0.55 },
    uWetColor: { value: new THREE.Color('#d6f3f8') },
    uWet: { value: 0.55 },
    uNoiseAmp: { value: 0.2 },
    uNoiseFreq: { value: 1.7 },
    uYMin: { value: 0 },
    uYMax: { value: 1 },
    uStarColor: { value: new THREE.Color('#ffd9a0') },
    uStar: { value: 1 },
    uGlowColor: { value: new THREE.Color('#2f7ad0') },
    uGlow: { value: 1 },
    uGrain: { value: 0 },
    uGrainTex: { value: makeGrainTexture() },
    uGrainScale: { value: 3.4 },
    uTrans: { value: 1 },
    uSSS: { value: 0.14 },
    uDuo: { value: 1 },
    uBodyDuo: { value: 1 },
    uEyeHi: { value: 0 },
    uGold: { value: new THREE.Color('#FFD801') },
    uGoldLo: { value: 0.2 },
    uGoldHi: { value: 0.6 },
    uGoldGlow: { value: 0.16 },
    uGoldEmit: { value: 0.95 },
    uRing: { value: 0 },
    uEyeProc: { value: 0 },
    uEyeMat: { value: 1 },
    uEyeLift: { value: 0 },
    uEyeCute: { value: 0 },
    uHandV2: { value: 0 },
    uHandV3: { value: 0 },
    uHandFix: { value: 0 },
    uBlue: { value: new THREE.Color('#2E6F94') },
    uBlueDark: { value: new THREE.Color('#123A52') },
    uBlueLight: { value: new THREE.Color('#57A0C4') },
    uBlueRim: { value: new THREE.Color('#B9E4EE') },
    uBlueY0: { value: 0.455 },
    uBlueY1: { value: 0.545 },
    uBlueGlow: { value: 0.2 },
    uHandCol: { value: new THREE.Color('#57A0C4') },
    uHandSeam: { value: new THREE.Color('#07080A') },
    uHandEdge: { value: new THREE.Color('#FFE8CF') },
    uTone: { value: 2.2 },
    lidL: { value: 0 },
    lidR: { value: 0 },
    uTint: { value: new THREE.Vector3(1, 1, 1) },
    uSkin: { value: new THREE.Color('#243a3d') },
    uEyeGlow: { value: 0.16 },
    uV2: { value: 0 },
    // 三档 toon：暗部 / 中间调 / 亮部；数值即分界处的档位数
    uRampSteps: { value: 3 },
    uRim2Color: { value: new THREE.Color('#bfeefc') },
    uRim2: { value: 1.15 },
    uV2Gain: { value: 0.94 },
    uOutlineCol: { value: new THREE.Color('#05080b') },
    // 描边宽度按 CSS px 记（117px 球基准），着色器里换算成设备像素，屏幕空间恒定
    uOutlineWidth: { value: 1.35 },
    uShadowCol: { value: new THREE.Color('#03060a') },
    uShadowOpacity: { value: 0.46 },
    uAlbedo: { value: null },
    uAlbedoOn: { value: 0 },
    uAO: { value: null },
    uAOOn: { value: 0 },
    uResolution: { value: new THREE.Vector2(180, 180) }
  };
}

/** v2 需要一张 1×1 白图占位，让 three 生成 vMapUv/vUv，后续换真 albedo 不用改 shader */
function makeWhiteTexture() {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function bodyMaterial(MU: MomoUniforms, isHand: boolean, whiteTex: THREE.Texture) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    // 1×1 白图：只为让 three 生成 vMapUv（albedo 到货后直接换 uAlbedo，不改 shader）
    map: whiteTex,
    roughness: 0.3,
    metalness: 0,
    clearcoat: 0,
    specularIntensity: 0.26,
    envMapIntensity: 1.0,
    transparent: true,
    depthWrite: true
  });
  const handPrim = { value: isHand ? 1 : 0 };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, MU);
    sh.uniforms.uHandPrim = handPrim;
    mat.userData.shader = sh;
    sh.vertexShader =
      'attribute vec3 color;\nvarying vec3 vObjPos; varying float vSeam; varying float vShadow;\n' +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vObjPos = transformed;\n  vSeam = color.r;\n  vShadow = color.g;'
      );
    sh.fragmentShader =
      'varying vec3 vObjPos; varying float vSeam; varying float vShadow;\n' +
      'uniform vec3 uTop; uniform vec3 uBot; uniform vec3 uRimColor; uniform float uRimStrength;\n' +
      'uniform vec3 uWetColor; uniform float uWet; uniform float uNoiseAmp; uniform float uNoiseFreq;\n' +
      'uniform float uYMin; uniform float uYMax;\n' +
      'uniform vec3 uStarColor; uniform float uStar; uniform vec3 uGlowColor; uniform float uGlow;\n' +
      'uniform sampler2D uGrainTex; uniform float uGrain; uniform float uGrainScale;\n' +
      'uniform float uTrans; uniform float uSSS;\n' +
      'uniform float uDuo; uniform float uBodyDuo; uniform float uEyeHi; uniform vec3 uGold;\n' +
      'uniform vec3 uBlue; uniform vec3 uBlueDark; uniform vec3 uBlueLight; uniform vec3 uBlueRim;\n' +
      'uniform float uBlueY0; uniform float uBlueY1; uniform float uBlueGlow; uniform float uHandPrim;\n' +
      'uniform vec3 uHandCol; uniform vec3 uHandSeam; uniform vec3 uHandEdge; uniform float uTone; uniform float uHandV2; uniform float uHandV3; uniform float uHandFix;\n' +
      'uniform float uV2; uniform float uRampSteps; uniform vec3 uRim2Color; uniform float uRim2; uniform float uV2Gain;\n' +
      'uniform sampler2D uAlbedo; uniform float uAlbedoOn; uniform sampler2D uAO; uniform float uAOOn;\n' +
      NOISE_GLSL +
      sh.fragmentShader
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
        #include <map_fragment>
        float inkH = clamp((vObjPos.y - uYMin) / max(0.0001, uYMax - uYMin), 0.0, 1.0);
        float inkN = fbm3(vObjPos * uNoiseFreq + vec3(0.0, 1.7, 0.0));
        vec3 inkCol = mix(uBot, uTop, smoothstep(0.0, 0.66, inkH));
        inkCol *= 1.0 + (inkN - 0.5) * uNoiseAmp;
        inkCol *= mix(0.60, 1.0, smoothstep(0.0, 0.34, inkH));
        float glowM = smoothstep(0.62, 0.04, inkH);
        glowM *= 0.62 + 0.38 * smoothstep(-0.35, 0.55, vObjPos.x);
        inkCol += uGlowColor * glowM * uGlow * 0.55;
        float tipM = smoothstep(0.60, 0.90, inkH);
        float fib = fbm3(vec3(vObjPos.x * 26.0, vObjPos.y * 4.2, vObjPos.z * 26.0));
        inkCol *= 1.0 + (fib - 0.5) * 0.55 * tipM;
        if (uGrain > 0.001) {
          float gm = texture2D(uGrainTex, vObjPos.xy * uGrainScale + 0.5).r;
          float gv = gm - 0.5;
          inkCol *= mix(1.0, 0.55 + 0.90 * gm, uGrain);
          inkCol += vec3(0.10, 0.085, 0.055) * gv * uGrain;
        }
        float blueMask = 0.0;
        float seam = 1.0 - smoothstep(0.10, 1.0, vSeam);
        if (uBodyDuo > 0.5) {
          blueMask = 1.0 - smoothstep(uBlueY0, uBlueY1, inkH);
          blueMask *= 1.0 - uHandPrim;
          float tBlue = clamp((uBlueY0 - inkH) / max(0.0001, uBlueY0), 0.0, 1.0);
          vec3 blueCol = mix(uBlueDark, uBlue, smoothstep(0.0, 0.22, tBlue));
          blueCol = mix(blueCol, uBlueLight, smoothstep(0.62, 1.0, tBlue));
          blueCol *= 1.0 + (inkN - 0.5) * uNoiseAmp * 0.80;
          inkCol = mix(inkCol, blueCol, blueMask);
          // one dark seam, on the body side of the material boundary only
          inkCol = mix(inkCol, uHandSeam, seam * 0.75);
        }
        if (uHandPrim > 0.5) {
          vec3 hv = normalize(vNormal);
          vec3 handCol = mix(inkCol, uHandCol, 0.72);
          handCol *= 1.0 + (inkN - 0.5) * 0.09;
          float dome = smoothstep(-0.20, 0.70, hv.y * 0.72 + hv.z * 0.36);
          if (uHandV3 > 0.5) {
            // 手部 v3：按视角深度压剪影暗边，再按朝上程度提亮内侧面。
            float keyH = clamp(dot(hv, normalize(vec3(-0.55, 0.75, 0.55))), 0.0, 1.0);
            float ndvH = clamp(abs(hv.z), 0.0, 1.0);
            float contour = smoothstep(0.50, 0.12, ndvH);
            float ao = mix(0.78, 1.0, smoothstep(0.02, 0.52, vSeam));
            vec3 deep = mix(uHandCol, uHandSeam, 0.40);
            vec3 lit = mix(uHandCol, vec3(1.0), 0.42);
            // 手部几何在整模归一化高度 0.265–0.432 之间，用实际高度做上下分色，不靠法线猜。
            float hy = smoothstep(0.265, 0.435, vObjPos.y);
            handCol = mix(deep, uHandCol, smoothstep(0.10, 0.55, hy));
            handCol = mix(handCol, lit, smoothstep(0.62, 0.95, hy) * 0.55);
            handCol = mix(handCol, deep * 0.80, contour * 0.80);
            handCol *= (0.94 + 0.10 * keyH) * ao;
            handCol *= mix(1.0, uTone, 0.45);
          } else if (uHandV2 > 0.5) {
            // 手部 v2：身体墨色打底 + 左上主光 + 接缝接触阴影；不再整块恒定蓝。
            float keyH = clamp(dot(hv, normalize(vec3(-0.55, 0.75, 0.55))), 0.0, 1.0);
            float fillH = clamp(dot(hv, normalize(vec3(0.65, -0.20, 0.30))), 0.0, 1.0);
            float ao = mix(0.82, 1.0, smoothstep(0.04, 0.58, vSeam));
            handCol *= (0.74 + 0.42 * keyH + 0.12 * fillH) * ao;
            if (uHandFix > 0.5) {
              // 右手内上缘是一层很薄的翻边，完全靠几何修会牵动整只手。
              // 这里把靠近身体的内上缘压进接触阴影，让薄边在 117px 和 4× 都读成手根，而不是一片鳍。
              float inner = 1.0 - smoothstep(0.240, 0.360, abs(vObjPos.x));
              float high = smoothstep(0.350, 0.432, vObjPos.y);
              float fin = inner * high;
              float side = smoothstep(-0.02, 0.06, vObjPos.x);
              handCol = mix(handCol, uHandSeam * 0.42, clamp(fin * 1.00 * side + inner * 0.24 * side, 0.0, 1.0));
            }
          } else {
            handCol *= 0.55 + 0.85 * dome;
          }
          inkCol = handCol;
        }
        // 产品后期走 ACES，暗部会被压暗；按参考 demo 的直接输出做线性补偿
        if (uHandPrim < 0.5) inkCol *= uTone;
        // 2K albedo / AO 到货后从这里接管底色（材质名不变，仅换贴图源；legacy 不受影响）
        if (uV2 > 0.5 && uAlbedoOn > 0.5) {
          vec3 alb = texture2D(uAlbedo, vMapUv).rgb;
          // albedo 里已经烘进 uTone 2.2 的线性补偿，这里不能再乘一次
          inkCol = mix(inkCol, alb, 0.88);
        }
        // AO 已按「抬底 0.5 + 0.5*ao」合成进 albedo；贴图路径再乘一次会把页芯压黑，
        // 所以只在没有 albedo（纯程序化兜底）时才单独用 AO 图。
        if (uV2 > 0.5 && uAOOn > 0.5) {
          inkCol *= mix(1.0, texture2D(uAO, vMapUv).r, 0.70);
        }
        diffuseColor.rgb = inkCol;
      `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + (inkN - 0.5) * 0.10, 0.08, 0.60);
      `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
        #include <emissivemap_fragment>
        {
          vec3 Nv = normalize(vNormal);
          vec3 Vv = normalize(vViewPosition);
          float ndv = abs(dot(Nv, Vv));
          float sil = 1.0 - ndv;
          float dir = smoothstep(-0.45, 0.85, -Nv.x * 0.78 + Nv.y * 0.58);
          float rimWide = smoothstep(0.45, 0.96, sil);
          float rimHot = smoothstep(0.80, 0.985, sil);
          vec3 rimCol = mix(uRimColor, uBlueRim, blueMask * 0.85);
          totalEmissiveRadiance += rimCol * (rimWide * 0.32 + rimHot * 1.85) * uRimStrength * (0.18 + 0.82 * dir);
          float sss = smoothstep(0.64, 0.985, sil);
          vec3 sssCol = mix(vec3(0.32, 0.60, 0.95), vec3(1.0, 0.92, 0.80), smoothstep(0.22, 0.86, inkH));
          totalEmissiveRadiance += sssCol * sss * uSSS * (0.40 + 0.60 * dir);
          float star = starField(vObjPos + vec3(3.1, 1.7, 0.0));
          float starMask = smoothstep(0.30, 0.62, inkH) * (1.0 - smoothstep(0.78, 0.97, inkH));
          starMask *= 0.30 + 0.70 * smoothstep(-0.6, 0.55, -vObjPos.x * 0.7 + inkH * 0.9);
          totalEmissiveRadiance += uStarColor * star * starMask * uStar * 1.1;
          float band = exp(-pow((vObjPos.y - 0.72 + 0.52 * vObjPos.x) / 0.030, 2.0));
          float wet = band * pow(1.0 - ndv, 1.6) * uWet;
          totalEmissiveRadiance += uWetColor * wet * 0.042;
          if (uHandPrim > 0.5 && uHandV3 > 0.5) {
            vec3 hvH = normalize(vNormal);
            float keyH = clamp(dot(hvH, normalize(vec3(-0.55, 0.75, 0.55))), 0.0, 1.0);
            float rimH = smoothstep(0.78, 0.985, 1.0 - abs(dot(hvH, normalize(vViewPosition))));
            totalEmissiveRadiance += mix(uHandCol, uBlueRim, 0.15) * (0.035 + 0.02 * keyH);
            totalEmissiveRadiance += uBlueRim * rimH * 0.06;
            totalEmissiveRadiance += vec3(1.0, 0.96, 0.86) * pow(keyH, 8.0) * 0.07;
          } else if (uHandPrim > 0.5 && uHandV2 > 0.5) {
            vec3 hvH = normalize(vNormal);
            float keyH = clamp(dot(hvH, normalize(vec3(-0.55, 0.75, 0.55))), 0.0, 1.0);
            float rimH = smoothstep(0.62, 0.96, 1.0 - abs(dot(hvH, normalize(vViewPosition))));
            float seamBand = 1.0 - smoothstep(0.00, 0.55, vSeam);
            float upSide = smoothstep(0.02, 0.55, hvH.y);
            float fixMask = 1.0;
            if (uHandFix > 0.5) {
              float inner = 1.0 - smoothstep(0.240, 0.360, abs(vObjPos.x));
              float high = smoothstep(0.350, 0.432, vObjPos.y);
              fixMask = 1.0 - inner * high * 0.96;
            }
            totalEmissiveRadiance += mix(uHandCol, uBlueRim, 0.40) * (0.28 + 0.10 * keyH) * fixMask;
            totalEmissiveRadiance += uBlueRim * rimH * 0.46 * fixMask;
            totalEmissiveRadiance += uHandEdge * seamBand * upSide * 0.16 * fixMask;
          }
          if (uBodyDuo > 0.5) {
            float tB = clamp((uBlueY0 - inkH) / max(0.0001, uBlueY0), 0.0, 1.0);
            totalEmissiveRadiance += uBlue * blueMask * (0.45 + 0.55 * tB) * uBlueGlow;
            if (uHandPrim > 0.5 && uHandV2 < 0.5) {
              vec3 hvH = normalize(vNormal);
              float domeH = smoothstep(-0.20, 0.70, hvH.y * 0.72 + hvH.z * 0.36);
              totalEmissiveRadiance += uHandCol * (0.34 + 0.12 * domeH);
              // warm edge only on the upper side of the same seam, not closed
              float seamBand = 1.0 - smoothstep(0.00, 0.55, vSeam);
              float upSide = smoothstep(0.02, 0.55, hvH.y);
              totalEmissiveRadiance += uHandEdge * seamBand * upSide * 0.55;
            }
          }
        }
      `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
        {
          vec3 NvA = normalize(vNormal);
          vec3 VvA = normalize(vViewPosition);
          float silA = 1.0 - abs(dot(NvA, VvA));
          float edgeT = smoothstep(0.90, 0.998, silA);
          float edgeFade = mix(0.70, 0.92, max(uHandV2, uHandV3) * uHandPrim);
          gl_FragColor.a *= mix(1.0, edgeFade, edgeT * uTrans);
        }
        #include <dithering_fragment>
      `
        )
        .replace(
          '#include <opaque_fragment>',
          /* glsl */ `
        if (uV2 > 0.5) {
          // v2：跳过物理光照，用视角无关的主光方向做三档 toon；
          // 档位分界用 fwidth 过渡 1px，128px 小尺寸下也不会锯齿
          vec3 Nw = normalize(transpose(mat3(viewMatrix)) * normalize(vNormal));
          // 主光方向与场景 key 光一致；不用 half-lambert，否则正面全落在亮档、分色看不出来
          vec3 Lk = normalize(vec3(-0.59, 0.56, 0.53));
          float ndl = clamp(dot(Nw, Lk), 0.0, 1.0);
          float x = ndl * uRampSteps;
          // 过渡窗口原本以「每档末尾」为中心（1-rw..1+rw），smoothstep 在 fract=1 只到 0.5，
          // 进到下一档又从头 0 起步 → 每 1/3 处留一次 1/6 的硬跳变（低模大面上就是一片片硬边）。
          // 改成以「每档中点」为中心且 rw 收敛到 0.5：相邻档在交界处取值都等于 n/3，连续且单调。
          float rw = clamp(fwidth(x) * 1.9, 0.05, 0.5);
          float band = (floor(x) + smoothstep(0.5 - rw, 0.5 + rw, fract(x))) / uRampSteps;
          vec3 base = diffuseColor.rgb;
          // 不再对 band 做二次 floor 量化：那一步会在球面上留下沿三角形边的锯齿硬边
          // （就是 v2 看起来「有褶皱/碎面」的来源）。三档的冷暖端点保留，中间连续过渡。
          float lv = clamp(band, 0.0, 1.0);
          vec3 v2Col = base * mix(vec3(0.34, 0.44, 0.62), vec3(0.99, 0.98, 0.96), lv);
          float spec = pow(clamp(dot(Nw, normalize(Lk + vec3(0.25, 0.15, 1.0))), 0.0, 1.0), 26.0);
          v2Col += vec3(0.20, 0.26, 0.30) * spec * smoothstep(0.55, 1.0, band);
          // 背光边缘光：从右后上方来的冷光，只出现在轮廓内侧
          float rimF = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.0);
          float back = clamp(dot(Nw, normalize(vec3(0.52, 0.38, -0.76))), 0.0, 1.0);
          v2Col += uRim2Color * rimF * back * uRim2;
          // 轮廓内侧压一道暗边，让剪影更"收"，也压住底色发灰
          v2Col *= mix(0.74, 1.0, smoothstep(0.0, 0.22, abs(dot(normalize(vNormal), normalize(vViewPosition)))));
          v2Col += base * vec3(0.08, 0.11, 0.14) * smoothstep(0.0, 1.0, Nw.y * 0.5 + 0.5);
          // 保留星点/水光等既有自发光，压到 0.6 免得盖过 toon 分色
          v2Col += totalEmissiveRadiance * 0.6;
          gl_FragColor = vec4(v2Col * uV2Gain, diffuseColor.a);
        } else {
          #include <opaque_fragment>
        }
      `
        );
  };
  mat.customProgramCacheKey = () => 'momo-body-v7';
  return mat;
}

/**
 * v2 反向外壳描边：把 Body + Hand 合成一份「剪影几何」，在裁剪空间沿法线外扩固定像素。
 * 合成成一份是为了让描边只多 1 个 draw call；顶点位置每帧从源几何同步，形变（呼吸/摆臂）跟着走。
 */
interface OutlineHull {
  mesh: THREE.Mesh;
  sync(): void;
}

const OUTLINE_VERT = /* glsl */ `
  uniform vec2 uResolution;
  uniform float uWidthPx;
  void main() {
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec3 nView = normalize(normalMatrix * normal);
    vec2 dir = (projectionMatrix * vec4(nView, 0.0)).xy;
    float len = length(dir);
    dir = len > 1e-5 ? dir / len : vec2(0.0, 1.0);
    // 除以 w 之前先在裁剪空间外扩，宽度只跟像素有关，不随距离/缩放变粗
    clip.xy += dir * (uWidthPx * 2.0 / uResolution) * clip.w;
    gl_Position = clip;
  }
`;

const OUTLINE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  void main() {
    gl_FragColor = vec4(uColor, 1.0);
  }
`;

function buildOutlineHull(
  body: THREE.Mesh,
  hand: THREE.Mesh | null,
  MU: MomoUniforms,
  canvas: HTMLCanvasElement
): OutlineHull {
  const parts = hand ? [body, hand] : [body];
  const slices = parts.map((part) => {
    const geo = part.geometry;
    const index = geo.index;
    const count = index ? index.count : (geo.attributes.position as THREE.BufferAttribute).count;
    return { geo, count };
  });
  const total = slices.reduce((n, s) => n + s.count, 0);
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);

  const write = (geo: THREE.BufferGeometry, offset: number) => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nor = geo.attributes.normal as THREE.BufferAttribute;
    const index = geo.index;
    let o = offset * 3;
    const read = (i: number) => {
      positions[o] = pos.getX(i);
      positions[o + 1] = pos.getY(i);
      positions[o + 2] = pos.getZ(i);
      normals[o] = nor.getX(i);
      normals[o + 1] = nor.getY(i);
      normals[o + 2] = nor.getZ(i);
      o += 3;
    };
    if (index) {
      for (let i = 0; i < index.count; i += 1) read(index.getX(i));
    } else {
      for (let i = 0; i < pos.count; i += 1) read(i);
    }
  };

  let cursor = 0;
  const ranges = slices.map((slice) => {
    const start = cursor;
    cursor += slice.count;
    write(slice.geo, start);
    return { geo: slice.geo, start };
  });

  /**
   * 轮廓外壳的顶点是沿索引展开的，UV 缝/折边两侧同位置会有多份不同法线。
   * 直接按这些分裂法线外扩，会在腹部凹陷处把外壳推到正面，形成黑缝。
   * 这里按位置焊接法线并做两轮邻域平滑，让外扩方向连续。
   */
  const smoothHullNormals = (start: number, count: number) => {
    const ids = new Map<string, number>();
    const idOf = new Int32Array(count);
    const acc: number[][][] = [];
    for (let i = 0; i < count; i += 1) {
      const o = (start + i) * 3;
      const key = `${positions[o].toFixed(5)},${positions[o + 1].toFixed(5)},${positions[o + 2].toFixed(5)}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = acc.length;
        ids.set(key, id);
        acc.push([]);
      }
      idOf[i] = id;
      acc[id].push([normals[o], normals[o + 1], normals[o + 2]]);
    }
    const norm = (a: number[]) => {
      const l = Math.hypot(a[0], a[1], a[2]);
      return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null;
    };
    // 同一位置若是正反两层面，取数量占优的一簇，避免相加抵消成零向量
    const dirs = acc.map((list) => {
      const clusters: { dir: number[]; n: number }[] = [];
      for (const v of list) {
        let best = clusters.find((c) => c.dir[0] * v[0] + c.dir[1] * v[1] + c.dir[2] * v[2] > 0.5);
        if (!best) {
          best = { dir: v.slice(), n: 0 };
          clusters.push(best);
        }
        best.dir[0] += v[0];
        best.dir[1] += v[1];
        best.dir[2] += v[2];
        best.n += 1;
      }
      clusters.sort((a, b) => b.n - a.n);
      return norm(clusters[0].dir) || [0, 1, 0];
    });
    const adj: Set<number>[] = dirs.map(() => new Set<number>());
    for (let t = 0; t + 2 < count; t += 3) {
      const a = idOf[t];
      const b = idOf[t + 1];
      const c = idOf[t + 2];
      adj[a].add(b);
      adj[a].add(c);
      adj[b].add(a);
      adj[b].add(c);
      adj[c].add(a);
      adj[c].add(b);
    }
    let cur = dirs;
    for (let iter = 0; iter < 2; iter += 1) {
      const next = cur.map((a, id) => {
        const sum = [a[0] * 0.6, a[1] * 0.6, a[2] * 0.6];
        const nb = adj[id];
        if (nb.size) {
          const w = 0.4 / nb.size;
          for (const j of nb) {
            sum[0] += cur[j][0] * w;
            sum[1] += cur[j][1] * w;
            sum[2] += cur[j][2] * w;
          }
        }
        return norm(sum) || a;
      });
      cur = next;
    }
    for (let i = 0; i < count; i += 1) {
      const n = cur[idOf[i]];
      const o = (start + i) * 3;
      normals[o] = n[0];
      normals[o + 1] = n[1];
      normals[o + 2] = n[2];
    }
  };
  for (const range of ranges) smoothHullNormals(range.start, range.geo.index ? range.geo.index.count : 0);

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uResolution: MU.uResolution,
      uWidthPx: { value: 2 },
      uColor: MU.uOutlineCol
    },
    vertexShader: OUTLINE_VERT,
    fragmentShader: OUTLINE_FRAG,
    side: THREE.BackSide,
    transparent: false,
    depthWrite: true,
    depthTest: true
  });
  const scratch = new THREE.Vector2();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.onBeforeRender = (renderer) => {
    renderer.getDrawingBufferSize(scratch);
    mat.uniforms.uResolution.value.copy(scratch);
    // uOutlineWidth 以「117px 球基准」的 CSS px 记，换算成当前绘制缓冲的设备像素
    const cssH = canvas.clientHeight || 180;
    mat.uniforms.uWidthPx.value = MU.uOutlineWidth.value * (scratch.y / cssH);
  };

  return {
    mesh,
    sync() {
      for (const range of ranges) write(range.geo, range.start);
      posAttr.needsUpdate = true;
    }
  };
}

/** v2 脚下接触阴影：软椭圆，贴在球底下方，只在轮廓外露出 */
function makeShadowAlphaTexture() {
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const dx = (x + 0.5) / N * 2 - 1;
      const dy = ((y + 0.5) / N * 2 - 1) * 1.6;
      const r = Math.min(1, Math.hypot(dx, dy));
      const a = 1 - r;
      const v = Math.round(255 * a * a * (3 - 2 * a));
      const i = (y * N + x) * 4;
      // alphaMap 取绿通道，所以衰减要写进 g
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function buildContactShadow(MU: MomoUniforms): THREE.Mesh {
  const alpha = makeShadowAlphaTexture();
  const mat = new THREE.MeshBasicMaterial({
    color: MU.uShadowCol.value,
    alphaMap: alpha,
    transparent: true,
    opacity: MU.uShadowOpacity.value,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide
  });
  mat.userData.alphaTex = alpha;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.scale.set(0.74, 0.26, 1);
  mesh.position.set(0, -0.585, -0.55);
  mesh.renderOrder = 9;
  mesh.frustumCulled = false;
  return mesh;
}

function faceMaterial(MU: MomoUniforms, tex: THREE.Texture, spec: FaceSpec) {
  const mat = new THREE.MeshPhysicalMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.02,
    roughness: 0.5,
    metalness: 0,
    specularIntensity: 0.18,
    color: 0xffffff,
    depthWrite: false,
    side: THREE.FrontSide,
    envMapIntensity: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  const ea = spec.eyesAlpha || spec.eyesInk || spec.eyesNorm || [[0, 0, 1, 1]];
  const eyeUV = (b: number[]) =>
    new THREE.Vector4(
      (b[0] + b[2]) / 2,
      1 - (b[1] + b[3]) / 2,
      Math.max(1e-4, (b[2] - b[0]) / 2) * 1.06,
      Math.max(1e-4, (b[3] - b[1]) / 2) * 1.06
    );
  const eyeH = Math.max(1e-4, Math.max(ea[0][3] - ea[0][1], (ea[1] || ea[0])[3] - (ea[1] || ea[0])[1]));
  // 睁眼程度：闭眼/困倦脸（6/9）眼眶高度约 0.33，不画程序化瞳孔
  const eyeOpen = Math.min(1, Math.max(0, (eyeH - 0.34) / 0.05));
  // 可爱档只作用在普通睁眼的三张脸（3/4/5）：弯眼笑（6/9）、困倦半闭（7）、星星眼（8）
  // 的笔触就是表情本身，任何叠加都会破坏，整张保持原样。
  const cuteOn = ['face3_nomouth.png', 'face4_nomouth.png', 'face5_nomouth.png'].includes(spec.srcNoMouth) ? 1 : 0;
  const u = {
    uBlinkL: MU.lidL,
    uBlinkR: MU.lidR,
    uCuteOn: { value: cuteOn },
    uTint: MU.uTint,
    uSkin: MU.uSkin,
    uLash: { value: new THREE.Color(0x080b0f) },
    uEyeL: { value: eyeUV(ea[0]) },
    uEyeR: { value: eyeUV(ea[1] || ea[0]) },
    uEyeOpen: { value: eyeOpen },
    uV2: MU.uV2,
    uEyeGlow: MU.uEyeGlow,
    uGrain: MU.uGrain,
    uGrainTex: MU.uGrainTex,
    uGrainScale: MU.uGrainScale,
    uDuo: MU.uDuo,
    uGold: MU.uGold,
    uGoldLo: MU.uGoldLo,
    uGoldHi: MU.uGoldHi,
    uGoldGlow: MU.uGoldGlow,
    uGoldEmit: MU.uGoldEmit,
    uRing: MU.uRing,
    uEyeProc: MU.uEyeProc,
    uEyeMat: MU.uEyeMat,
    uEyeLift: MU.uEyeLift,
    uEyeCute: MU.uEyeCute
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    mat.userData.shader = sh;
    sh.vertexShader =
      'varying vec2 vLidUv;\n' +
      sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vLidUv = uv;');
    sh.fragmentShader =
      /* glsl */ `varying vec2 vLidUv;
      uniform float uBlinkL; uniform float uBlinkR;
      uniform vec3 uTint; uniform vec3 uSkin; uniform vec3 uLash;
      uniform vec4 uEyeL; uniform vec4 uEyeR;
      uniform float uEyeGlow; uniform float uGrain; uniform sampler2D uGrainTex; uniform float uGrainScale;
      uniform float uDuo; uniform vec3 uGold;
      uniform float uGoldLo; uniform float uGoldHi; uniform float uGoldGlow; uniform float uGoldEmit;
      uniform float uRing;
      uniform float uEyeProc;
      uniform float uEyeMat;
      uniform float uEyeLift;
      uniform float uEyeCute;
      uniform float uCuteOn;
      uniform float uEyeHi;
      uniform float uEyeOpen;
      uniform float uV2;
    ` +
      sh.fragmentShader.replace(
        '#include <map_fragment>',
        /* glsl */ `
      {
        vec4 texel = texture2D(map, vMapUv);
        float lum = max(max(texel.r, texel.g), texel.b);
        float lidClose = smoothstep(0.20, 0.90, max(uBlinkL, uBlinkR));
        vec3 inkCol = texel.rgb * uTint;
        if (uDuo > 0.5) {
          // 金脸模式：不再把整块亮部染成一坨金，而是按"墨瞳 / 金虹膜 / 白高光"三层分开，
          // 眼睛才有结构——中心是深墨瞳孔，外面一圈饱和金虹膜（保留手绘排线明暗），最亮处是高光。
          vec2 dLg = (vLidUv - uEyeL.xy) / uEyeL.zw;
          vec2 dRg = (vLidUv - uEyeR.xy) / uEyeR.zw;
          float rLg = length(dLg);
          float rRg = length(dRg);
          float eyeMaskG = max(1.0 - smoothstep(0.90, 1.06, rLg), 1.0 - smoothstep(0.90, 1.06, rRg));
          float rg = min(rLg, rRg);
          float lidG = 1.0 - lidClose;
          float gm = smoothstep(uGoldLo, uGoldHi, lum);
          texel.rgb = mix(inkCol, uGold * 0.05, gm);
          // 金虹膜环
          float irisG = smoothstep(0.28, 0.46, rg) * (1.0 - smoothstep(0.84, 1.00, rg)) * eyeMaskG * lidG;
          vec3 irisGold = mix(uGold * 0.40, uGold, smoothstep(0.24, 0.90, lum));
          texel.rgb = mix(texel.rgb, irisGold, irisG * 0.92);
          totalEmissiveRadiance += uGold * irisG * (0.10 + 0.16 * gm) * uGoldEmit;
          // 虹膜外缘压一道暗边：眼球才有"边缘收进去"的体积感，不然是一片金圆盘。
          // 可爱档把这条外缘改成 1~1.5px 的暖金边（用户要的那一圈暖边，不做整圈金环）。
          float irisEdge = smoothstep(0.86, 0.99, rg) * (1.0 - smoothstep(1.00, 1.08, rg)) * eyeMaskG * lidG;
          float cuteEdge = step(0.001, uEyeCute * uCuteOn);
          vec3 edgeCol = mix(vec3(0.06, 0.05, 0.03), uGold * 0.92, cuteEdge);
          texel.rgb = mix(texel.rgb, edgeCol, irisEdge * mix(0.55, 0.62, cuteEdge));
          totalEmissiveRadiance += uGold * irisEdge * 0.10 * cuteEdge;
          // 墨瞳：中心压深，保留一点点环境反光
          float pupilG = (1.0 - smoothstep(0.24, 0.44, rg)) * eyeMaskG * lidG;
          float coreG = 1.0 - smoothstep(0.55, 0.95, lum);
          texel.rgb = mix(texel.rgb, vec3(0.035, 0.045, 0.052), pupilG * coreG * 0.75);
          // 高光核心
          float hiG = smoothstep(0.86, 0.985, lum) * eyeMaskG * lidG;
          texel.rgb = mix(texel.rgb, vec3(1.0, 0.975, 0.92), hiG * 0.85);
          totalEmissiveRadiance += vec3(1.0, 0.96, 0.86) * hiG * 0.10;
        } else {
          texel.rgb = mix(inkCol, texel.rgb, smoothstep(0.45, 0.80, lum));
        }
        if (uRing > 0.5 && (uEyeProc < 0.5 || uEyeOpen < 0.5)) {
          // 暖金眼白 + 金色虹膜：眼白保留贴图明暗，叠一层低饱和香槟金；虹膜单独染金。
          vec2 dLr = (vLidUv - uEyeL.xy) / uEyeL.zw;
          vec2 dRr = (vLidUv - uEyeR.xy) / uEyeR.zw;
          float eyeMask = max(
            1.0 - smoothstep(0.88, 1.04, length(dLr)),
            1.0 - smoothstep(0.88, 1.04, length(dRr))
          );
          float sclera = smoothstep(0.55, 0.92, lum) * (1.0 - lidClose) * eyeMask;
          float matK = uEyeMat;
          texel.rgb = mix(texel.rgb, vec3(1.0, 0.88, 0.62), sclera * mix(0.06, 0.42, matK));
          totalEmissiveRadiance += vec3(1.0, 0.82, 0.50) * sclera * mix(0.02, 0.09, matK);
          // 恢复贴图里的白色高光核心，避免被香槟金一起染暖。
          float hiCore = smoothstep(0.90, 0.985, lum) * eyeMask * (1.0 - lidClose) * uEyeHi;
          texel.rgb = mix(texel.rgb, vec3(1.0, 0.985, 0.94), hiCore * 0.85);
          // 虹膜上的小 catchlight：软光圈 + 硬核心，位置避开贴图原有大高光。
          vec2 hl = vec2(0.13, -0.04);
          float softL = 1.0 - smoothstep(0.0, 0.30, length(dLr - hl));
          float coreL = 1.0 - smoothstep(0.0, 0.12, length(dLr - hl));
          float softR = 1.0 - smoothstep(0.0, 0.30, length(dRr - hl));
          float coreR = 1.0 - smoothstep(0.0, 0.12, length(dRr - hl));
          float catchHi = max(softL * 0.25 + coreL * 0.95, softR * 0.25 + coreR * 0.95);
          catchHi *= (1.0 - lidClose) * uEyeHi * matK;
          texel.rgb = mix(texel.rgb, vec3(1.0, 0.97, 0.88), clamp(catchHi, 0.0, 1.0) * 0.85);
          totalEmissiveRadiance += vec3(1.0, 0.94, 0.82) * clamp(catchHi, 0.0, 1.0) * 0.42;
          // 可爱档不重画金虹膜（原版的金就是可爱来源，一改就掉进恐怖谷），只在外缘补一条暖边
          float irisMask = smoothstep(0.04, 0.18, lum) * (1.0 - smoothstep(0.60, 0.80, lum));
          float iris = irisMask * eyeMask * (1.0 - lidClose);
          texel.rgb = mix(texel.rgb, uGold * 0.80, iris * 0.80 * matK);
          totalEmissiveRadiance += uGold * iris * mix(0.04, 0.14, matK);
          // 可爱档（F/G/H）：只按眼框归一化坐标做加法，不改贴图、瞳孔轮廓与坐标基准。
          // 三档各有侧重，盲测时才分得出来：
          //   F 0.6 只做瞳孔下半透光 + 轻卧蚕；G 1.0 起加上眼睑投影 / 睫毛根；
          //   H 1.4 起再加高光湿润光晕与柔和大反光。A~E 的 uEyeCute=0，整块不执行。
          if (uEyeCute * uCuteOn > 0.001) {
            vec2 dC = length(dLr) < length(dRr) ? dLr : dRr;
            float rC = length(dC);
            float inC = 1.0 - smoothstep(0.94, 1.04, rC);
            float kPupil = smoothstep(0.25, 0.65, uEyeCute);
            float kLid = smoothstep(0.75, 1.05, uEyeCute);
            float kWet = smoothstep(1.05, 1.30, uEyeCute);
            // 上眼睑投影：眼白与虹膜上半轻轻压暗，眼球才像被眼睑盖住（G 起）
            texel.rgb *= 1.0 - (0.24 * kLid + 0.12 * kWet) * smoothstep(0.02, 0.80, dC.y) * inC;
            // 睫毛根加深：贴着上缘 0~2px（G 起）
            texel.rgb *= 1.0 - (0.22 * kLid + 0.08 * kWet) * smoothstep(0.52, 0.98, dC.y) * inC;
            // 瞳孔下半一点点透光：仍是很深的暖褐，不缩小瞳孔、不整体提亮（F 起）
            float pupilLow = (1.0 - smoothstep(0.22, 0.50, rC)) * smoothstep(-0.02, -0.42, dC.y);
            texel.rgb = mix(texel.rgb, vec3(0.34, 0.20, 0.085), pupilLow * 0.38 * kPupil);
            // 下眼睑卧蚕微光：下缘内侧一条柔和暖白（F 起，轻）
            float lowBand = smoothstep(0.28, 0.70, -dC.y) * (1.0 - smoothstep(0.70, 0.95, rC)) * inC;
            texel.rgb += vec3(1.0, 0.88, 0.70) * lowBand * (0.16 * kPupil + 0.20 * kLid + 0.10 * kWet);
            // 柔和环境反光：虹膜下半一大片弱暖光，不是镜面点（H 起）
            float envRef = (1.0 - smoothstep(0.84, 1.00, rC)) * smoothstep(0.0, 0.85, -dC.y) * inC;
            texel.rgb += vec3(1.0, 0.97, 0.92) * envRef * 0.16 * kWet;
            // 原高光外缘的湿润光晕：让白高光像"水光"而不是贴上来的白块（H 起）
            float hiHalo = smoothstep(0.66, 0.88, lum) * (1.0 - smoothstep(0.93, 0.995, lum)) * inC;
            texel.rgb += vec3(1.0, 0.94, 0.84) * hiHalo * 0.26 * kWet;
            // 高光核心再亮一档：1:1 下眼睛更"水灵"，这是三档都有的唯一宏观改动
            float hiBoost = smoothstep(0.82, 0.97, lum) * inC * clamp(uEyeCute * 0.45, 0.0, 0.9);
            texel.rgb = mix(texel.rgb, vec3(1.0, 0.99, 0.96), hiBoost * 0.55);
            // 只把「金色」提饱满（r-b 大的像素），眼白与瞳孔一个像素都不动：
            // 1:1 下唯一能读出的宏观改动，方向是"更水灵"而不是"更亮白"。
            float goldWarm = smoothstep(0.04, 0.30, texel.r - texel.b);
            texel.rgb *= 1.0 + 0.20 * uEyeCute * goldWarm;
            // 旁边补一颗小高光：位置避开贴图原有大高光（原版 catchlight 会被上面的 iris 染色
            // 吞成金色，所以这里放在染色之后单独补，20px 下才读得出一颗"眼神光"）
            float kHi = smoothstep(0.25, 0.70, uEyeCute);
            vec2 hl = vec2(0.24, -0.28);
            float spot = 1.0 - smoothstep(0.0, 0.10, length(dC - hl));
            float spotCore = 1.0 - smoothstep(0.0, 0.048, length(dC - hl));
            float spotK = clamp(spot * 0.40 + spotCore * 0.80, 0.0, 0.90) * kHi;
            texel.rgb = mix(texel.rgb, vec3(1.0, 0.985, 0.95), spotK);
            totalEmissiveRadiance += vec3(1.0, 0.96, 0.88) * spotCore * 0.22 * kHi;
          }
          // D/E：只给暖色（金）像素补自发光，保住金属感又不冲掉眼白
          float warm = clamp((texel.rgb.r - texel.rgb.b) * 2.4, 0.0, 1.0);
          totalEmissiveRadiance += texel.rgb * warm * eyeMask * (1.0 - lidClose) * (1.0 - matK) * uEyeLift;
        }
        // 可选：按眼眶归一化坐标重画眼白 / 虹膜层次 / 瞳孔 / 高光（第一版程序化重绘，
        // 细节不如原版漫画眼，默认关闭；要对比时用 setEyeProcedural(true) 或 ?eyeproc=1）
        if (uEyeProc > 0.5 && uRing > 0.5 && uV2 > 0.5 && uEyeOpen > 0.01 && lidClose < 0.5) {
          vec2 dLp = (vLidUv - uEyeL.xy) / uEyeL.zw;
          vec2 dRp = (vLidUv - uEyeR.xy) / uEyeR.zw;
          float rLp = length(dLp);
          float rRp = length(dRp);
          float rr = min(rLp, rRp);
          vec2 d = rLp < rRp ? dLp : dRp;
          float inside = 1.0 - smoothstep(0.93, 1.04, rr);
          if (inside > 0.001) {
            vec2 q = d - vec2(0.0, -0.04);
            float ir = length(q);
            float ang = atan(q.y, q.x);
            vec3 deep = vec3(0.30, 0.12, 0.010);
            vec3 gold = vec3(0.98, 0.62, 0.08);
            vec3 bright = vec3(1.0, 0.82, 0.32);
            // 虹膜底：外深内亮，保留金色饱和度；radial striation 给手绘感
            vec3 irisCol = mix(deep, gold, smoothstep(0.14, 0.66, ir));
            irisCol = mix(irisCol, bright, smoothstep(0.52, 0.16, ir) * 0.50);
            float stri = 0.5 + 0.5 * sin(ang * 24.0 + 3.0 * sin(ang * 5.0));
            irisCol *= 0.90 + 0.20 * stri;
            // 上暗下亮，虹膜有球面感
            irisCol *= 1.0 + 0.14 * smoothstep(0.25, -0.55, q.y);
            // 内圈亮环（collarette）
            float ringIn = smoothstep(0.52, 0.58, ir) * (1.0 - smoothstep(0.62, 0.69, ir));
            irisCol = mix(irisCol, bright, ringIn * 0.55);
            // 外缘暗环（limbal）
            float limbal = smoothstep(0.76, 0.84, ir) * (1.0 - smoothstep(0.87, 0.94, ir));
            irisCol = mix(irisCol, vec3(0.12, 0.05, 0.006), limbal * 0.85);
            // 瞳孔边
            float pupEdge = smoothstep(0.21, 0.25, ir) * (1.0 - smoothstep(0.29, 0.34, ir));
            irisCol = mix(irisCol, vec3(0.05, 0.03, 0.012), pupEdge * 0.75);
            // 眼白：暖白，上眼睑略压暗
            vec3 sclera = vec3(1.0, 0.985, 0.95);
            sclera *= 1.0 - 0.14 * smoothstep(-0.10, 1.0, d.y);
            float irisMaskP = 1.0 - smoothstep(0.84, 0.93, ir);
            vec3 col = mix(sclera, irisCol, irisMaskP);
            float pupil = 1.0 - smoothstep(0.23, 0.27, ir);
            vec3 pupilCol = mix(vec3(0.012, 0.015, 0.022), vec3(0.06, 0.035, 0.012), smoothstep(0.15, 0.0, ir));
            col = mix(col, pupilCol, pupil);
            // 高光：左上软光 + 硬核，右下小反光；位置固定，不随贴图漂移
            vec2 hl = vec2(-0.34, 0.36);
            float soft = 1.0 - smoothstep(0.0, 0.40, length(q - hl));
            float core = 1.0 - smoothstep(0.105, 0.145, length(q - hl));
            col = mix(col, vec3(1.0, 0.995, 0.97), clamp(soft * 0.30 + core, 0.0, 0.99));
            float glint = 1.0 - smoothstep(0.0, 0.075, length(q - vec2(0.30, -0.34)));
            col = mix(col, vec3(1.0, 0.96, 0.88), glint * 0.75);
            // 上眼睑投影
            col *= 1.0 - smoothstep(0.35, 0.95, d.y) * 0.20;
            // 眼眶墨线：在贴图 lash 之外再压一圈清晰暗边，128px 也读得出眼形
            float outline = smoothstep(0.86, 0.97, rr) * (1.0 - smoothstep(1.00, 1.10, rr));
            float rim = smoothstep(0.72, 0.95, rr) * (1.0 - smoothstep(0.97, 1.06, rr));
            float ink = 1.0 - smoothstep(0.08, 0.22, lum);
            col = mix(col, vec3(0.05, 0.03, 0.02), rim * ink * 0.55 + outline * 0.85);
            texel.rgb = mix(texel.rgb, col, inside);
            // 眼白与金虹膜各自补一点自发光，避免被脸层光照压灰
            totalEmissiveRadiance += vec3(1.0, 0.97, 0.92) * (1.0 - irisMaskP) * inside * 0.28;
            totalEmissiveRadiance += vec3(1.0, 0.62, 0.08) * irisMaskP * (1.0 - pupil) * inside * 0.16;
          }
        }
        diffuseColor *= texel;
      }
      {
        vec2 dL = (vLidUv - uEyeL.xy) / uEyeL.zw;
        vec2 dR = (vLidUv - uEyeR.xy) / uEyeR.zw;
        float mL = 1.0 - smoothstep(0.98, 1.14, length(dL));
        float mR = 1.0 - smoothstep(0.98, 1.14, length(dR));
        float eL = mix(1.30, -1.10, uBlinkL);
        float eR = mix(1.30, -1.10, uBlinkR);
        float cL = smoothstep(eL - 0.03, eL + 0.03, dL.y) * mL;
        float cR = smoothstep(eR - 0.03, eR + 0.03, dR.y) * mR;
        float sL = smoothstep(0.0, 0.80, uBlinkL);
        float sR = smoothstep(0.0, 0.80, uBlinkR);
        float lL = mix(1.30, -0.55, sL) - 0.09 * (1.0 - dL.x * dL.x);
        float lR = mix(1.30, -0.55, sR) - 0.09 * (1.0 - dR.x * dR.x);
        float aL = (1.0 - smoothstep(0.22, 0.38, abs(dL.y - lL))) * mL;
        float aR = (1.0 - smoothstep(0.22, 0.38, abs(dR.y - lR))) * mR;
        float cover = max(cL, cR);
        float lash = max(aL, aR) * smoothstep(0.02, 0.18, max(uBlinkL, uBlinkR));
        diffuseColor.a *= 1.0 - cover;
        diffuseColor.rgb = mix(diffuseColor.rgb, uLash, lash);
        diffuseColor.a = max(diffuseColor.a, lash);
      }
    `
      );
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <dithering_fragment>',
      /* glsl */ `
      {
        vec4 ft = texture2D(map, vMapUv);
        float fl = max(max(ft.r, ft.g), ft.b);
        float eyeProc = 0.0;
        if (uEyeProc > 0.5 && uRing > 0.5 && uV2 > 0.5 && uEyeOpen > 0.5) {
          vec2 dLq = (vLidUv - uEyeL.xy) / uEyeL.zw;
          vec2 dRq = (vLidUv - uEyeR.xy) / uEyeR.zw;
          float rrq = min(length(dLq), length(dRq));
          eyeProc = 1.0 - smoothstep(0.96, 1.10, rrq);
        }
        if (uDuo <= 0.5) {
          // v2 程序化眼睛已重画，贴图高光不再二次叠暖光，避免眼白泛黄
          totalEmissiveRadiance += vec3(1.0, 0.84, 0.60) * smoothstep(0.55, 0.92, fl) * uEyeGlow * (1.0 - eyeProc);
        }
      }
      float ndvF = abs(dot(normalize(vNormal), normalize(vViewPosition)));
      gl_FragColor.a *= smoothstep(0.02, 0.22, ndvF);
      #include <dithering_fragment>
    `
    );
  };
  mat.customProgramCacheKey = () => 'momo-face-v7';
  return mat;
}

function mouthMaterial(MU: MomoUniforms, atlas: THREE.Texture) {
  const mat = new THREE.MeshPhysicalMaterial({
    map: atlas,
    transparent: true,
    alphaTest: 0.02,
    roughness: 0.58,
    metalness: 0,
    specularIntensity: 0.1,
    depthWrite: false,
    side: THREE.FrontSide,
    envMapIntensity: 0.25,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4
  });
  const u = {
    uTileA: { value: 2 },
    uTileB: { value: 2 },
    uMix: { value: 0 },
    uTileCount: { value: (MOUTH_INFO as unknown as { count?: number }).count ?? 8 },
    uTint: MU.uTint,
    uDuo: MU.uDuo,
    uGold: MU.uGold,
    uGoldLo: MU.uGoldLo,
    uGoldHi: MU.uGoldHi,
    uGoldGlow: MU.uGoldGlow,
    uGoldEmit: MU.uGoldEmit
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader =
      /* glsl */ `uniform float uTileA; uniform float uTileB; uniform float uMix; uniform float uTileCount;
      uniform vec3 uTint;
      uniform float uDuo; uniform vec3 uGold;
      uniform float uGoldLo; uniform float uGoldHi; uniform float uGoldGlow; uniform float uGoldEmit;
    ` +
      sh.fragmentShader.replace(
        '#include <map_fragment>',
        /* glsl */ `
      {
        vec4 ma = texture2D(map, vec2((uTileA + vMapUv.x) / uTileCount, vMapUv.y));
        vec4 mb = texture2D(map, vec2((uTileB + vMapUv.x) / uTileCount, vMapUv.y));
        vec4 mc = mix(ma, mb, uMix);
        float lum = max(max(mc.r, mc.g), mc.b);
        vec3 inkCol = mc.rgb * uTint;
        if (uDuo > 0.5) {
          float closedM = 1.0 - smoothstep(0.001, 0.5, max(uTileA, uTileB));
          float gm = smoothstep(0.06, 0.30, lum) * (1.0 - closedM);
          mc.rgb = mix(inkCol, uGold * 0.05, gm);
          totalEmissiveRadiance += uGold * gm * uGoldEmit;
        } else {
          mc.rgb = mix(inkCol, mc.rgb, smoothstep(0.45, 0.80, lum));
        }
        diffuseColor *= mc;
      }
    `
      );
  };
  mat.userData.u = u;
  return mat;
}

interface DeformTarget {
  geo: THREE.BufferGeometry;
  rest: Float32Array;
  wT1: Float32Array;
  wT2: Float32Array;
  wArmL: Float32Array;
  wArmR: Float32Array;
  /** 交互层「手脚外张」权重：只有真实手臂/手有值，书本等道具恒为 0 */
  wSpread: Float32Array;
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function prepareRest(geo: THREE.BufferGeometry): DeformTarget {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const rest = new Float32Array(pos.count * 3);
  const wT1 = new Float32Array(pos.count);
  const wT2 = new Float32Array(pos.count);
  const wArmL = new Float32Array(pos.count);
  const wArmR = new Float32Array(pos.count);
  const wSpread = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    rest[i * 3] = x;
    rest[i * 3 + 1] = y;
    rest[i * 3 + 2] = z;
    wT1[i] = smoothstep(0.6, 0.8, y);
    wT2[i] = smoothstep(0.76, 0.93, y);
    // 手部权重覆盖 Body 与 Hand 共用的接缝区：两个 primitive 用同一套权重，动作时不会分开
    const dl = Math.hypot(Math.abs(x) - 0.3, y - 0.36, z - 0.28);
    const wA = 1 - smoothstep(0.055, 0.15, dl);
    wArmL[i] = x < 0 ? wA : 0;
    wArmR[i] = x > 0 ? wA : 0;
    wSpread[i] = wA;
  }
  return { geo, rest, wT1, wT2, wArmL, wArmR, wSpread };
}

function bakeTransforms(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  for (const mesh of meshes) {
    const g = mesh.geometry;
    // gltfpack 量化后可能是 Uint16/Int16 + 父节点缩放；先转 Float32，再烘世界矩阵
    for (const name of ['position', 'normal']) {
      const a = g.attributes[name] as THREE.BufferAttribute | undefined;
      if (!a || a.array instanceof Float32Array) continue;
      const out = new Float32Array(a.count * 3);
      for (let i = 0; i < a.count; i += 1) {
        out[i * 3] = a.getX(i);
        out[i * 3 + 1] = a.getY(i);
        out[i * 3 + 2] = a.getZ(i);
      }
      g.setAttribute(name, new THREE.Float32BufferAttribute(out, 3));
    }
    mesh.updateWorldMatrix(true, false);
    g.applyMatrix4(mesh.matrixWorld);
    const nr = g.attributes.normal as THREE.BufferAttribute | undefined;
    if (nr) {
      for (let i = 0; i < nr.count; i += 1) {
        const l = Math.hypot(nr.getX(i), nr.getY(i), nr.getZ(i)) || 1;
        nr.setXYZ(i, nr.getX(i) / l, nr.getY(i) / l, nr.getZ(i) / l);
      }
    }
  }
  // 世界矩阵已写进顶点，清空层级变换，避免二次缩放
  root.traverse((o) => {
    o.position.set(0, 0, 0);
    o.quaternion.identity();
    o.scale.set(1, 1, 1);
    o.updateMatrix();
  });
}

function makeEnvironment(renderer: THREE.WebGLRenderer) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  if (!g) return null;
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#243440');
  grd.addColorStop(0.4, '#101920');
  grd.addColorStop(1, '#04070a');
  g.fillStyle = grd;
  g.fillRect(0, 0, 512, 256);
  const band = g.createLinearGradient(0, 64, 0, 78);
  band.addColorStop(0, 'rgba(212,241,251,0)');
  band.addColorStop(0.5, 'rgba(230,249,255,0.95)');
  band.addColorStop(1, 'rgba(212,241,251,0)');
  g.fillStyle = band;
  g.fillRect(0, 64, 512, 14);
  const spot = g.createRadialGradient(118, 52, 1, 118, 52, 20);
  spot.addColorStop(0, 'rgba(235,250,255,0.50)');
  spot.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = spot;
  g.fillRect(0, 0, 512, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pm = new THREE.PMREMGenerator(renderer);
  const env = pm.fromEquirectangular(tex).texture;
  pm.dispose();
  tex.dispose();
  return env;
}

const FACE_BY_EXPR: Record<MolingExpression, string> = {
  idle: '3',
  listening: '3',
  answering: '3',
  // happy 用新弯眼笑，surprised 用星星眼，sleeping 用困倦半闭，confused 走原第三张（撇嘴靠嘴型）
  happy: '6',
  thinking: '4',
  confused: '4',
  error: '5',
  surprised: '8',
  sleeping: '7'
};

const MOUTH_BY_EXPR: Record<MolingExpression, number> = {
  // 待机默认用 8 温和浅笑（抿嘴月牙）；原来的 2 是上拱的开口洞，130px 下读成撇嘴不开心
  idle: 8,
  listening: 8,
  answering: 8,
  happy: 5,
  thinking: 1,
  confused: 7,
  error: 0,
  surprised: 6,
  sleeping: 0
};

interface MomoAssets {
  scene: THREE.Group;
  faceTex: Record<MomoEyeLevel, Record<string, THREE.Texture>>;
  atlas: THREE.Texture;
  albedo: THREE.Texture | null;
  /** 实际生效的 albedo 来源：ktx2 主路径 / png 兜底 / 无（纯程序化） */
  albedoSource: 'ktx2' | 'png' | 'none';
  ao: THREE.Texture | null;
}

/**
 * KTX2 转码器（basis transcoder 由 public/basis/ 提供）。
 * 只用来解外部 albedo：GLB 内嵌的那份 KHR_texture_basisu 在解析前就被摘掉了（见 stripEmbeddedTextures），
 * 避免同一张 2K 图被解两次（一次进显存再丢掉），也避免不挂解码器时 GLTFLoader 把 image/ktx2 当普通图片解失败。
 */
let ktx2Loader: KTX2Loader | null = null;

function ktx2Transcoder(renderer: THREE.WebGLRenderer): KTX2Loader {
  if (!ktx2Loader) {
    // 路径按「页面所在目录」算，不能写死 /basis/：桌面打包版页面是 file://、web 预览是子路径部署，
    // 写死绝对路径这两种情况都会 404 —— KTX2 会静默退回 PNG（不白模，但白丢 260KB 体积优势）。
    const transcoderPath = new URL('./basis/', document.baseURI).href;
    ktx2Loader = new KTX2Loader().setTranscoderPath(transcoderPath).detectSupport(renderer);
  }
  return ktx2Loader;
}

/**
 * 把 GLB 里内嵌的 KTX2 贴图摘掉再解析。
 * - 渲染层统一走外部 albedo（KTX2 主路径 / PNG 兜底），内嵌那份只会被重复解码一次再丢掉；
 * - 不挂 KTX2Loader 时 GLTFLoader 仍会拿 image/ktx2 当普通图片解，控制台会留一条失败报错。
 * 只删 JSON 里的 images/textures 与材质的 baseColorTexture 引用，几何 / UV / 顶点色字节一律不动。
 */
function stripEmbeddedTextures(buf: ArrayBuffer): ArrayBuffer {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) return buf; // 不是 GLB，原样交给 loader
  const jsonLen = dv.getUint32(12, true);
  interface GlbJson {
    images?: unknown[];
    textures?: unknown[];
    materials?: { pbrMetallicRoughness?: { baseColorTexture?: unknown } }[];
  }
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen))) as GlbJson;
  if (!json.images && !json.textures) return buf;
  delete json.images;
  delete json.textures;
  for (const mat of json.materials ?? []) {
    if (mat.pbrMetallicRoughness) delete mat.pbrMetallicRoughness.baseColorTexture;
  }
  // 重建 GLB：JSON chunk 用空格补齐到 4 字节，BIN chunk（含自己的头）原样搬到后面
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  padded.set(text);
  const binChunk = new Uint8Array(buf, 20 + jsonLen);
  const out = new Uint8Array(12 + 8 + padded.length + binChunk.length);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, 0x46546c67, true); // glTF
  outDv.setUint32(4, 2, true);
  outDv.setUint32(8, out.length, true);
  outDv.setUint32(12, padded.length, true);
  outDv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(padded, 20);
  out.set(binChunk, 20 + padded.length);
  return out.buffer;
}

/** 加载模型：先取二进制、摘掉内嵌贴图，再交给 GLTFLoader.parse */
async function loadBodyScene(url: string): Promise<THREE.Group> {
  const buf = (await new THREE.FileLoader().setResponseType('arraybuffer').loadAsync(url)) as ArrayBuffer;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return new Promise<THREE.Group>((resolve, reject) => {
    loader.parse(stripEmbeddedTextures(buf), '', (gltf) => resolve(gltf.scene), reject);
  });
}

/** 贴图统一按 sRGB 解码、开 mip 与 4x 各向异性；AO 等线性数据由调用方改回 NoColorSpace */
function loadTex(url: string, renderer?: THREE.WebGLRenderer): Promise<THREE.Texture> {
  return new Promise<THREE.Texture>((resolve, reject) => {
    new THREE.TextureLoader().load(
      url,
      (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.generateMipmaps = true;
        t.anisotropy = renderer ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 4;
        resolve(t);
      },
      undefined,
      reject
    );
  });
}

interface MomoBase {
  scene: THREE.Group;
  faceTex: Record<MomoEyeLevel, Record<string, THREE.Texture>>;
  atlas: THREE.Texture;
  ao: THREE.Texture | null;
}

/** 与 WebGL 无关的部分（几何 + 眼嘴贴图 + AO）只加载一次；预加载与真正挂载共用这份缓存 */
const basePromises = new Map<string, Promise<MomoBase>>();

function loadMomoBase(url: string = glbUrl): Promise<MomoBase> {
  const cached = basePromises.get(url);
  if (cached) return cached;
  const pending = (async () => {
    const scene = await loadBodyScene(url);
    const faceTex = {} as Record<MomoEyeLevel, Record<string, THREE.Texture>>;
    await Promise.all(
      EYE_LEVELS.map(async (level) => {
        const map: Record<string, THREE.Texture> = {};
        await Promise.all(
          FACE_KEYS.map(async (key) => {
            if (FACE_SPEC[key]) map[key] = await loadTex(FACE_URL_BY_LEVEL[level][key]);
          })
        );
        faceTex[level] = map;
      })
    );
    const atlas = await loadTex(mouthAtlasUrl);
    atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping;
    // AO 是线性数据，不能按 sRGB 解码；它已经合成进 albedo，仅在没有 albedo 时单独使用
    const ao = await loadTex(aoPngUrl).catch((err) => {
      console.warn('[momo] AO 贴图加载失败，v2 只用 albedo', err);
      return null;
    });
    if (ao) {
      ao.colorSpace = THREE.NoColorSpace;
      ao.flipY = false;
      ao.needsUpdate = true;
    }
    return { scene, faceTex, atlas, ao };
  })();
  basePromises.set(url, pending);
  return pending;
}

/**
 * albedo 跟 renderer 绑定（KTX2 需要 WebGL 上下文转码），所以单独缓存：
 * 预加载阶段没有 renderer，绝不能把「PNG/空」的结果写进桌宠要用的那份缓存。
 */
const albedoPromises = new Map<string, Promise<{ tex: THREE.Texture | null; source: MomoAssets['albedoSource'] }>>();

function loadAlbedo(renderer?: THREE.WebGLRenderer) {
  const key = renderer ? 'ktx2' : 'none';
  const cached = albedoPromises.get(key);
  if (cached) return cached;
  const pending = (async () => {
    if (!renderer) return { tex: null as THREE.Texture | null, source: 'none' as const };
    try {
      const tex = await ktx2Transcoder(renderer).loadAsync(albedoKtx2Url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      return { tex, source: 'ktx2' as const };
    } catch (err) {
      // KTX2 失败退 PNG；再失败就纯程序化——三档都不会白模
      console.warn('[momo] KTX2 albedo 解码失败，退回 PNG 兜底', err);
      try {
        const tex = await loadTex(albedoPngUrl, renderer);
        // glTF 的 UV 原点在左上，和 KTX2 的 rd 方向一致；TextureLoader 默认 flipY=true 会整体上下翻
        tex.flipY = false;
        tex.needsUpdate = true;
        return { tex, source: 'png' as const };
      } catch (err2) {
        console.warn('[momo] albedo PNG 也失败，v2 保持纯程序化着色', err2);
        return { tex: null as THREE.Texture | null, source: 'none' as const };
      }
    }
  })();
  albedoPromises.set(key, pending);
  return pending;
}

function loadMomoAssets(renderer?: THREE.WebGLRenderer, url: string = glbUrl): Promise<MomoAssets> {
  return Promise.all([loadMomoBase(url), loadAlbedo(renderer)]).then(([base, albedo]) => ({
    ...base,
    albedo: albedo.tex,
    albedoSource: albedo.source
  }));
}

/** 首帧前预加载 GLB、眼嘴贴图与 AO；贴图留给真正挂载时按 renderer 能力决定 KTX2 / PNG */
export function preloadMomoAssets() {
  return loadMomoBase();
}

/**
 * 新双色墨墨：MoMo_v2_2mat.glb（Body + Hand 两个 primitive）。
 * 形变逐帧同时写回两个 primitive 的 position，避免手在呼吸/动作时脱离。
 */
export function createMomoActor(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
  canvas: HTMLCanvasElement,
  _palette: MolingPalette,
  faceStyle: 'gold' | 'paper' | 'ring' = 'ring',
  handStyle: 'current' | 'v2' | 'v3' | 'm' | 'm2' = 'current',
  glbUrlOverride?: string,
  /** 预览用：不按表情走映射，直接钉死脸层键与嘴型格，方便看单张贴图效果 */
  faceOverride?: { faceKey?: string; mouthTile?: number; hideBook?: boolean },
  /** 着色模式：legacy = 线上现状（默认），v2 = toon 分色 + 描边 + 接触阴影 */
  renderMode: MomoRenderMode = 'legacy',
  /** v2 是否接管 2K albedo / AO；关掉即「纯程序化 v2」，用于 A/B 对比与贴图出问题时回退 */
  useTextures = true,
  /** 眼睛增强档：默认 B（轻度），A = 原版眼层，C = 重度 */
  eyeLevel: MomoEyeLevel = 'G'
): MolingActor {
  const MU = makeUniforms();
  // gold：现行双色（五官发光金）；paper：保留纸白；ring：暖金眼白 + 金虹膜
  const faceDuo = faceStyle === 'gold' ? 1 : 0;
  MU.uDuo.value = faceDuo;
  MU.uBodyDuo.value = 1;
  MU.uRing.value = faceStyle === 'ring' ? 1 : 0;
  MU.uEyeHi.value = faceStyle === 'ring' ? 1 : 0;
  MU.uHandV2.value = handStyle === 'v2' || handStyle === 'm' || handStyle === 'm2' ? 1 : 0;
  MU.uHandV3.value = handStyle === 'v3' ? 1 : 0;
  MU.uHandFix.value = handStyle === 'm2' ? 1 : 0;
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = -0.5;
  root.add(bodyGroup);
  scene.add(root);

  const env = makeEnvironment(renderer);
  if (env) scene.environment = env;
  const hemi = new THREE.HemisphereLight(0xd6dde8, 0x0a0c10, 0.72);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff8ee, 0.55);
  key.position.set(-1.8, 1.7, 1.6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xeaf2ff, 2.35);
  rim.position.set(-2.2, 1.1, -1.7);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0x6e7684, 0.6);
  fill.position.set(2.0, 0.4, -1.2);
  scene.add(fill);
  const bounce = new THREE.DirectionalLight(0x3a4048, 0.42);
  bounce.position.set(0.4, -2.0, 1.2);
  scene.add(bounce);

  let bodyMesh: THREE.Object3D | null = null;
  let bodyOnly: THREE.Mesh | null = null;
  let handMesh: THREE.Mesh | null = null;
  let bodyMat: THREE.MeshPhysicalMaterial | null = null;
  let handMat: THREE.MeshPhysicalMaterial | null = null;
  const whiteTex = makeWhiteTexture();
  let outline: OutlineHull | null = null;
  let contactShadow: THREE.Mesh | null = null;
  let mode: MomoRenderMode = renderMode;
  let effectsOn = true;
  /** v2 下是否用 2K 贴图（legacy 永远不用） */
  let texturesOn = useTextures;
  /** 当前眼睛增强档（切档只换脸层贴图 + 一个恒定金系数，不动几何/坐标） */
  let eyeLevelNow: MomoEyeLevel = eyeLevel;
  /** 可选程序化重绘眼睛开关，默认关闭 */
  let eyeProcedural = false;
  let albedoAsset: THREE.Texture | null = null;
  let albedoFrom: MomoAssets['albedoSource'] = 'none';
  let aoAsset: THREE.Texture | null = null;
  /** 书本三槽：贴图路径下换成 atlas（色值已烘进图里），否则回到运行时常量色 */
  const bookSlots: { mat: THREE.MeshStandardMaterial; base: THREE.Color }[] = [];
  const deforms: DeformTarget[] = [];
  let bodyRest: Float32Array | null = null;
  let handRest: Float32Array | null = null;
  const faces = new Map<string, THREE.Mesh>();
  const mouths = new Map<string, THREE.Mesh>();
  let mouthMat: ReturnType<typeof mouthMaterial> | null = null;
  let faceSpec: Record<string, FaceSpec> = FACE_SPEC;
  let mouthInfo = MOUTH_INFO;

  let disposed = false;
  let expr: MolingExpression = 'idle';
  let currentFace = '3';
  let mouthFrom = 2;
  let mouthTo = 2;
  let mouthT = 1;
  let mouthMix = 1;
  let blinkCountdown = 2.4;
  let blinkPhase = 0;
  let lid = 0;
  let idleT = 0;
  let armSpring = 0;
  let armVel = 0;
  /** 交互层手脚外张的平滑值：0 = 基础姿态 */
  let spreadNow = 0;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  // 动作临时覆盖（例如害羞专属脸）：只在播放该组动作时生效，setExpression 会清掉
  let actionFace: { faceKey?: string; mouthTile?: number } | null = null;

  // 说话嘴型：气泡出现时按音节开合，与表情层解耦（眼睛不跟着变）
  let talk: { start: number; duration: number; syllables: number; seed: number } | null = null;
  let talkFade = 0;
  let talkLevel = 0;

  /** 确定性伪随机：同一条气泡每次开口节奏一致，重放不会跳 */
  function hash01(seed: number, i: number): number {
    let h = (seed ^ Math.imul(i + 1, 374761393)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function hashText(text: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  /** 开口量 0..1：音节脉冲（正弦半波）+ 每 5–8 个音节一次换气停顿 */
  function talkLevelAt(t: number): number {
    if (!talk) return 0;
    const local = t - talk.start;
    if (local < 0 || local > talk.duration) return 0;
    const step = (talk.duration * 0.94) / talk.syllables;
    const idx = Math.floor(local / step);
    const phase = local / step - idx;
    const breathMod = 5 + Math.floor(hash01(talk.seed, 9001) * 4);
    if (idx % breathMod === breathMod - 1) return 0;
    const peak = 0.44 + hash01(talk.seed, idx) * 0.56;
    const len = 0.54 + hash01(talk.seed, idx + 500) * 0.32;
    if (phase > len) return 0.05;
    const env = Math.sin(Math.PI * (phase / len));
    return Math.max(0.05, peak * Math.pow(env, 0.62));
  }

  function setTalking(on: boolean, opts?: { text?: string; durationMs?: number }) {
    if (!on) {
      talk = null;
      return;
    }
    const text = String(opts?.text ?? '');
    const chars = Array.from(text).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
    const syllables = Math.max(3, Math.min(60, chars || 6));
    const duration = Math.max(0.55, (opts?.durationMs ?? 4200) / 1000);
    talk = { start: idleT, duration, syllables, seed: hashText(text) };
  }

  function applyExpression(name: MolingExpression) {
    expr = name;
    const forced = faceOverride?.faceKey ?? actionFace?.faceKey;
    const next = (forced && FACE_SPEC[forced] ? forced : FACE_BY_EXPR[name]) || '3';
    const mouthForce = typeof faceOverride?.mouthTile === 'number' ? faceOverride.mouthTile : actionFace?.mouthTile;
    const mouth = typeof mouthForce === 'number' ? mouthForce : MOUTH_BY_EXPR[name] ?? 2;
    if (next !== currentFace) {
      faces.forEach((mesh, key) => {
        mesh.visible = key === next;
      });
      mouths.forEach((mesh, key) => {
        mesh.visible = key === next;
      });
      currentFace = next;
    }
    if (mouth !== mouthTo) {
      mouthFrom = mouthTo;
      mouthTo = mouth;
      mouthT = 0;
      mouthMix = 0;
    }
  }

  function stepMouth(dt: number) {
    if (!mouthMat) return;
    if (mouthT < 1) {
      mouthT = Math.min(1, mouthT + dt / 0.12);
      mouthMix = smoothstep(0, 1, mouthT);
    } else {
      mouthMix = 0;
    }
    const u = mouthMat.userData.u as Record<string, THREE.IUniform<number>>;

    // 说话：音节开合（tile 1 小圆 ↔ 3 张开），进出各有 ~0.14s 淡变，不会硬切
    const wantTalk = talk ? 1 : 0;
    talkFade += (wantTalk - talkFade) * Math.min(1, dt / 0.14);
    if (talkFade > 0.002) {
      const target = talk ? talkLevelAt(idleT) : 0;
      talkLevel += (target - talkLevel) * Math.min(1, dt * 26);
      // 0 闭口细弧 ↔ 3 张开：开合跨度最大，小尺寸下也能看出在说话
      u.uTileA.value = 0;
      u.uTileB.value = 3;
      u.uMix.value = Math.max(0, Math.min(1, talkLevel * talkFade));
    } else {
      u.uTileA.value = mouthT < 1 ? mouthFrom : mouthTo;
      u.uTileB.value = mouthTo;
      u.uMix.value = mouthMix;
      if (expr === 'answering') {
        const idleTalk = (Math.sin(idleT * 9.5) * 0.5 + 0.5) * 0.55;
        u.uTileA.value = 1;
        u.uTileB.value = 3;
        u.uMix.value = idleTalk;
      }
    }
    mouths.forEach((mesh) => {
      const base = mouthT < 1 ? 0.97 + 0.03 * smoothstep(0, 0.2, mouthT) : 1;
      // 说话时嘴整体放大约 6%，提升小尺寸下的可读性
      const s = base * (1 + 0.06 * talkLevel * talkFade);
      mesh.scale.set(s, s, 1);
    });
  }

  function conform(geo: THREE.PlaneGeometry, cx: number, cy: number, offset: number, target: THREE.Object3D) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const n = pos.count;
    const inv = new THREE.Matrix4().copy(bodyGroup.matrixWorld).invert();
    const q = new THREE.Quaternion();
    bodyGroup.getWorldQuaternion(q);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const orgL = new THREE.Vector3();
    const orgW = new THREE.Vector3();
    const hitL = new THREE.Vector3();
    const zs = new Float32Array(n).fill(NaN);
    const nrm = new Float32Array(n * 3);
    const okN = new Uint8Array(n);
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const p2 = new THREE.Vector3();
    const n0 = new THREE.Vector3();
    const n1 = new THREE.Vector3();
    const n2 = new THREE.Vector3();
    const nn = new THREE.Vector3();
    for (let i = 0; i < n; i += 1) {
      orgL.set(pos.getX(i) + cx, pos.getY(i) + cy, 2);
      orgW.copy(orgL).applyMatrix4(bodyGroup.matrixWorld);
      raycaster.set(orgW, dir);
      const hit = raycaster.intersectObject(target, true);
      if (!hit.length) continue;
      const h = hit[0];
      hitL.copy(h.point).applyMatrix4(inv);
      zs[i] = hitL.z + offset;
      const g = (h.object as THREE.Mesh).geometry;
      const pa = g.attributes.position as THREE.BufferAttribute;
      const na = g.attributes.normal as THREE.BufferAttribute;
      if (!pa || !na || !h.face) continue;
      p0.fromBufferAttribute(pa, h.face.a);
      p1.fromBufferAttribute(pa, h.face.b);
      p2.fromBufferAttribute(pa, h.face.c);
      const v0x = p1.x - p0.x;
      const v0y = p1.y - p0.y;
      const v0z = p1.z - p0.z;
      const v1x = p2.x - p0.x;
      const v1y = p2.y - p0.y;
      const v1z = p2.z - p0.z;
      const v2x = hitL.x - p0.x;
      const v2y = hitL.y - p0.y;
      const v2z = hitL.z - p0.z;
      const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
      const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
      const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
      const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
      const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
      const den = d00 * d11 - d01 * d01 || 1e-9;
      const wb = (d11 * d20 - d01 * d21) / den;
      const wc = (d00 * d21 - d01 * d20) / den;
      const wa = 1 - wb - wc;
      n0.fromBufferAttribute(na, h.face.a);
      n1.fromBufferAttribute(na, h.face.b);
      n2.fromBufferAttribute(na, h.face.c);
      nn.set(n0.x * wa + n1.x * wb + n2.x * wc, n0.y * wa + n1.y * wb + n2.y * wc, n0.z * wa + n1.z * wb + n2.z * wc).normalize();
      nrm[i * 3] = nn.x;
      nrm[i * 3 + 1] = nn.y;
      nrm[i * 3 + 2] = nn.z;
      okN[i] = 1;
    }
    for (let i = 0; i < n; i += 1) {
      if (!Number.isNaN(zs[i])) continue;
      let acc = 0;
      let cnt = 0;
      for (let j = Math.max(0, i - 12); j < Math.min(n, i + 13); j += 1) {
        if (!Number.isNaN(zs[j])) {
          acc += zs[j];
          cnt += 1;
        }
      }
      zs[i] = cnt ? acc / cnt : 0.36;
    }
    for (let i = 0; i < n; i += 1) {
      if (okN[i]) continue;
      let best = -1;
      let bd = 1e9;
      for (let j = Math.max(0, i - 40); j < Math.min(n, i + 41); j += 1) {
        if (!okN[j]) continue;
        const d = Math.abs(j - i);
        if (d < bd) {
          bd = d;
          best = j;
        }
      }
      if (best >= 0) {
        nrm[i * 3] = nrm[best * 3];
        nrm[i * 3 + 1] = nrm[best * 3 + 1];
        nrm[i * 3 + 2] = nrm[best * 3 + 2];
      } else {
        nrm[i * 3 + 2] = 1;
      }
    }
    for (let i = 0; i < n; i += 1) pos.setZ(i, zs[i]);
    pos.needsUpdate = true;
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  }

  function sampleFace(mesh: THREE.Mesh, x: number, y: number) {
    const g = mesh.geometry;
    const pos = g.attributes.position as THREE.BufferAttribute;
    const nor = g.attributes.normal as THREE.BufferAttribute;
    const faceW = (mesh.userData.faceW as number) || 1;
    const faceH = (mesh.userData.faceH as number) || 1;
    const u = (x - mesh.position.x) / faceW + 0.5;
    const v = (y - mesh.position.y) / faceH + 0.5;
    const gx = THREE.MathUtils.clamp(u, 0, 1) * 40;
    const gy = (1 - THREE.MathUtils.clamp(v, 0, 1)) * 24;
    const ix = Math.min(39, Math.floor(gx));
    const iy = Math.min(23, Math.floor(gy));
    const fx = gx - ix;
    const fy = gy - iy;
    const idx = (yy: number, xx: number) => yy * 41 + xx;
    const z: number[] = [];
    const nx: number[] = [];
    const ny: number[] = [];
    const nz: number[] = [];
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1]
    ]) {
      const i = idx(iy + dy, ix + dx);
      z.push(pos.getZ(i));
      nx.push(nor.getX(i));
      ny.push(nor.getY(i));
      nz.push(nor.getZ(i));
    }
    const w0 = (1 - fx) * (1 - fy);
    const w1 = fx * (1 - fy);
    const w2 = (1 - fx) * fy;
    const w3 = fx * fy;
    const zz = z[0] * w0 + z[1] * w1 + z[2] * w2 + z[3] * w3;
    const ax = nx[0] * w0 + nx[1] * w1 + nx[2] * w2 + nx[3] * w3;
    const ay = ny[0] * w0 + ny[1] * w1 + ny[2] * w2 + ny[3] * w3;
    const az = nz[0] * w0 + nz[1] * w1 + nz[2] * w2 + nz[3] * w3;
    const l = Math.hypot(ax, ay, az) || 1;
    return { z: zz, nx: ax / l, ny: ay / l, nz: az / l };
  }

  function buildFace(spec: FaceSpec, tex: THREE.Texture) {
    const faceW = CFG.EYE_SEP / spec.sepNorm;
    const faceH = (faceW * spec.h) / spec.w;
    const cx = CFG.EYE_MID.x + (spec.midNorm[0] - 0.5) * faceW;
    const cy = CFG.EYE_MID.y + (0.5 - spec.midNorm[1]) * faceH;
    const geo = new THREE.PlaneGeometry(faceW, faceH, 40, 24);
    conform(geo, cx, cy, CFG.FACE_OFF, bodyOnly!);
    const mesh = new THREE.Mesh(geo, faceMaterial(MU, tex, spec));
    mesh.position.set(cx, cy, 0);
    mesh.renderOrder = 10;
    mesh.frustumCulled = false;
    mesh.userData = { cx, cy, faceW, faceH };
    return mesh;
  }

  function buildMouth(faceMesh: THREE.Mesh, spec: FaceSpec) {
    const { cx, cy, faceW, faceH } = faceMesh.userData as { cx: number; cy: number; faceW: number; faceH: number };
    const u = spec.mouthCenter[0];
    const v = 1 - spec.mouthCenter[1];
    const mx = cx + (u - 0.5) * faceW;
    const my = cy + (v - 0.5) * faceH;
    const q = (mouthInfo.quadFacePx / spec.w) * faceW;
    const geo = new THREE.PlaneGeometry(q, q, 10, 10);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nor = geo.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i += 1) {
      const ox = pos.getX(i);
      const oy = pos.getY(i);
      const s = sampleFace(faceMesh, mx + ox, my + oy);
      pos.setXYZ(i, ox, oy, s.z + CFG.MOUTH_OFF);
      nor.setXYZ(i, s.nx, s.ny, s.nz);
    }
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mouthMat!);
    mesh.position.set(mx, my, 0);
    mesh.renderOrder = 11;
    mesh.frustumCulled = false;
    return mesh;
  }

  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  async function boot() {
    try {
      // 新 GLB 带 2K 贴图；万一加载链路本身出问题，退回几何逐点一致的旧 GLB，
      // 宁可少一层细节也不能出现空模/白模，模型一定要能出来。
      const assets = await loadMomoAssets(renderer, glbUrlOverride).catch((err) => {
        if (glbUrlOverride) throw err;
        console.warn('[momo] 带贴图 GLB 加载失败，回退无贴图 GLB', err);
        return loadMomoAssets(renderer, legacyGlbUrl);
      });
      if (disposed) return;
      const gltf = assets.scene.clone(true);
      gltf.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          (o as THREE.Mesh).geometry = (o as THREE.Mesh).geometry.clone();
        }
      });
      bodyMesh = gltf;
      bakeTransforms(gltf);
      bodyOnly = null;
      gltf.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const matName = (mesh.material as THREE.Material | undefined)?.name ?? '';
        // 道具（笔记本）走普通 PBR，不参与身体着色与形变
        if (matName === 'Book' || matName === 'BookCover' || matName === 'BookInk' || matName === 'BookGold') {
          if (faceOverride?.hideBook) {
            mesh.visible = false;
            return;
          }
          const src = mesh.material as THREE.MeshStandardMaterial;
          // 桌面端环境光偏暗，GLB 里的基色直接搬过来会发黑，这里按运行时重新定色
          const tuned: Record<string, [number, number, number, number, number, number]> = {
            // r,g,b,roughness,metalness,emissive 强度（桌面端场景偏暗，靠一点自发光把纸色提起来）
            // Book = 页芯（哑光纸），BookCover = 墨绿布封面，两者分色，书才不会糊成一块塑料
            Book: [1.0, 0.97, 0.92, 0.92, 0, 0.42],
            BookCover: [1.0, 0.87, 0.66, 0.86, 0, 0.34],
            BookInk: [0.090, 0.140, 0.120, 0.60, 0, 0.05],
            BookGold: [1.0, 0.78, 0.32, 0.26, 1, 0.34]
          };
          const t = tuned[matName] ?? [1, 1, 1, 0.8, 0, 0.05];
          const [r, g, b, rough, metal, emi] = t;
          const bookMat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(r, g, b),
            roughness: rough,
            metalness: metal,
            emissive: new THREE.Color(r * emi, g * emi, b * emi),
            vertexColors: false,
            envMapIntensity: 0.85
          });
          mesh.material = bookMat;
          // v2 用 atlas（折痕/书脊阴影/金环渐变都烘在图里），legacy 仍用上面这套常量色
          bookSlots.push({ mat: bookMat, base: new THREE.Color(r, g, b) });
          void src;
          mesh.frustumCulled = false;
          // 道具跟随身体的臂摆微形变，但整块刚性平移（权重取均值），避免书面被剪切变形
          const propTarget = prepareRest(mesh.geometry);
          let wSum = 0;
          for (let i = 0; i < propTarget.wArmL.length; i += 1) wSum += propTarget.wArmL[i] + propTarget.wArmR[i];
          const wMean = propTarget.wArmL.length ? wSum / propTarget.wArmL.length : 0;
          propTarget.wArmL.fill(0);
          propTarget.wArmR.fill(wMean);
          // 道具跟着臂摆整体平移，但不参与「手脚外张」，否则书会从手里飞出去
          propTarget.wSpread.fill(0);
          deforms.push(propTarget);
          return;
        }
        const isHand = Boolean(mesh.material && (mesh.material as THREE.Material).name === 'Hand');
        const mat = bodyMaterial(MU, isHand, whiteTex);
        mesh.material = mat;
        mesh.frustumCulled = false;
        const target = prepareRest(mesh.geometry);
        deforms.push(target);
        if (isHand) {
          handMesh = mesh;
          handMat = mat;
          handRest = target.rest;
        } else {
          bodyOnly = mesh;
          bodyMat = mat;
          bodyRest = target.rest;
        }
      });
      if (!bodyOnly) throw new Error('body primitive not found');
      const body = bodyOnly as THREE.Mesh;
      body.geometry.computeBoundingBox();
      const bb = body.geometry.boundingBox!;
      MU.uYMin.value = bb.min.y;
      MU.uYMax.value = bb.max.y;
      bodyGroup.add(gltf);
      bodyGroup.updateMatrixWorld(true);

      // v2 资源：描边外壳（只取 Body）与脚下接触阴影
      // 手是开口薄壳，反向外壳在腕口/折痕处会穿到正面形成黑缝，故手不参与外壳描边
      outline = buildOutlineHull(bodyOnly as unknown as THREE.Mesh, null, MU, canvas);
      bodyGroup.add(outline.mesh);
      contactShadow = buildContactShadow(MU);
      scene.add(contactShadow);

      // 2K albedo / AO：只建立资源引用，是否真的参与着色由 applyRenderMode()/setTextures() 决定
      albedoAsset = assets.albedo;
      albedoFrom = assets.albedoSource;
      aoAsset = assets.ao;
      MU.uAlbedo.value = assets.albedo;
      MU.uAO.value = assets.ao;
      applyRenderMode(mode);

      mouthMat = mouthMaterial(MU, assets.atlas);
      for (const key of FACE_KEYS) {
        const spec = faceSpec[key];
        const tex = assets.faceTex[eyeLevelNow][key];
        if (!spec || !tex) continue;
        const mesh = buildFace(spec, tex);
        // 三档贴图都挂在 mesh 上，切档只换 material.map，不重建几何
        mesh.userData.eyeTex = assets.faceTex;
        mesh.visible = key === currentFace;
        faces.set(key, mesh);
        bodyGroup.add(mesh);
        const mouth = buildMouth(mesh, spec);
        mouth.visible = key === currentFace;
        mouths.set(key, mouth);
        bodyGroup.add(mouth);
      }
      applyExpression(expr);
      renderer.compile(scene, camera);
    } catch (err) {
      console.error('[momo] 新墨墨加载失败', err);
    } finally {
      resolveReady();
    }
  }
  void boot();

  function deform() {
    if (!deforms.length) return;
    for (const d of deforms) {
      const pos = d.geo.attributes.position as THREE.BufferAttribute;
      const rest = d.rest;
      for (let i = 0; i < pos.count; i += 1) {
        const i3 = i * 3;
        const w = d.wArmL[i] + d.wArmR[i];
        // 交互层：spread 让手臂/手向两侧外张（x 沿自身方向，y 略抬），legacy 下 spreadNow 恒 0
        const sw = d.wSpread[i];
        const out = sw > 0 ? (rest[i3] < 0 ? -1 : 1) * spreadNow * sw * 0.1 : 0;
        pos.setXYZ(
          i,
          rest[i3] + armSpring * w * 0.5 + out,
          rest[i3 + 1] + armSpring * w * 0.5 + sw * spreadNow * 0.05,
          rest[i3 + 2]
        );
      }
      pos.needsUpdate = true;
    }
    // 描边是独立几何，形变后必须同步，否则边缘会和身体错开
    if (mode === 'v2') outline?.sync();
  }

  function applyRenderMode(next: MomoRenderMode) {
    mode = next;
    MU.uV2.value = next === 'v2' ? 1 : 0;
    applyTextures();
    applyEffects();
  }

  /**
   * 贴图只在 v2 且 texturesOn 时接管，legacy 一行都不碰。
   * albedo 有则用 albedo（AO 已烘进去），没有才单独用 AO；两者都没有就是纯程序化，仍然有墨色，不会白模。
   */
  function applyTextures() {
    const useAlbedo = mode === 'v2' && texturesOn && albedoAsset !== null;
    const useAo = mode === 'v2' && texturesOn && !useAlbedo && aoAsset !== null;
    MU.uAlbedoOn.value = useAlbedo ? 1 : 0;
    MU.uAOOn.value = useAo ? 1 : 0;
    for (const slot of bookSlots) {
      const map = useAlbedo ? albedoAsset : null;
      if (slot.mat.map !== map) {
        slot.mat.map = map;
        slot.mat.needsUpdate = true;
      }
      // atlas 里三个书槽的基色就是下面这张 tuned 表，换成贴图时把常量色收白，避免叠暗两次
      slot.mat.color.copy(map ? WHITE : slot.base);
    }
  }

  /** 基准/回退用：关掉贴图即「纯程序化 v2」，贴图出问题时一键退回 */
  function setTextures(on: boolean) {
    texturesOn = on;
    applyTextures();
  }

  /**
   * 眼睛增强档切换：只换脸层贴图 + 恒定金系数。
   * 几何、UV、face_v2.json 的坐标基准一律不动，所以叠加位置与 A 档完全一致。
   */
  function applyEyeLevel(level: MomoEyeLevel) {
    eyeLevelNow = level;
    MU.uEyeMat.value = EYE_TEX_MAT[level];
    MU.uEyeLift.value = EYE_LIFT[level];
    MU.uEyeCute.value = EYE_CUTE[level];
    for (const [key, mesh] of faces) {
      const all = mesh.userData.eyeTex as Record<MomoEyeLevel, Record<string, THREE.Texture>> | undefined;
      const map = all?.[level]?.[key];
      if (!map) continue;
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      if (mat.map !== map) {
        mat.map = map;
        mat.needsUpdate = true;
      }
    }
  }

  /** 可选程序化重绘眼睛：默认关闭，只在对比/回归时打开 */
  function setEyeProcedural(on: boolean) {
    eyeProcedural = on;
    MU.uEyeProc.value = on ? 1 : 0;
  }

  /** 基准用：单独关掉描边/阴影，量「几何剪影」是否真的没动 */
  function applyEffects() {
    const on = effectsOn && mode === 'v2';
    if (outline) outline.mesh.visible = on;
    if (contactShadow) contactShadow.visible = on;
  }

  function update(dt: number, t: number, view: ActorView) {
    idleT = t;
    MU.lidL.value = lid;
    MU.lidR.value = lid;
    if (!view.reduced) {
      blinkCountdown -= dt;
      if (blinkCountdown <= 0) {
        blinkPhase = 0.0001;
        blinkCountdown = 2.6 + Math.random() * 2.8;
      }
      if (blinkPhase > 0) {
        blinkPhase += dt / 0.16;
        if (blinkPhase >= 1) blinkPhase = 0;
      }
    }
    const blink = blinkPhase > 0 ? 1 - Math.sin(Math.PI * Math.min(1, blinkPhase)) * 0.94 : 1;
    const sleep = expr === 'sleeping' ? 1 : 0;
    // 弯眼笑那张本来就是闭合弧，再叠眨眼会多出一条眼睑线
    const targetLid = currentFace === '6' ? 0 : sleep ? 1 : 1 - blink;
    lid += (targetLid - lid) * Math.min(1, dt * 9);

    // 呼吸：整组缩放 + 手/身体共用权重的逐顶点微形变
    const breathRate = 1.55 - sleep * 0.85;
    const breathAmp = 0.012 + sleep * 0.01;
    const breath = view.reduced ? 0 : Math.sin(t * breathRate) * breathAmp;
    const sway = view.reduced ? 0 : Math.sin(t * 1.7) * 0.004;
    const targetArm = view.reduced ? 0 : Math.sin(t * 1.6) * 0.004;
    armVel += ((targetArm - armSpring) * 120 - armVel * 16) * dt;
    armSpring += armVel * dt;
    if (view.reduced) {
      armSpring = 0;
      armVel = 0;
    }
    const squashY = 1 + view.squash * 0.9 - breath;
    const squashXZ = 1 / Math.sqrt(Math.max(0.6, squashY));
    bodyGroup.scale.set(squashXZ * (1 + sway * 0.2), squashY, squashXZ);
    bodyGroup.position.y = -0.5 + view.hover * 0.012 + sway * 0.4 + (view.lift ?? 0);
    bodyGroup.rotation.z = view.tiltZ * 0.9;
    bodyGroup.rotation.x = view.tiltX * 0.9;
    bodyGroup.rotation.y = -view.gazeX * 0.10 + (view.spin ?? 0);
    spreadNow += ((view.spread ?? 0) - spreadNow) * Math.min(1, dt * 12);
    deform();
    stepMouth(dt);
    MU.uDuo.value = faceDuo;
  }

  /** 最近接缝距离：Body 与 Hand 顶点两两最小距离；形变前后都应保持稳定 */
  function seamDebug() {
    if (!bodyOnly || !handMesh || !bodyRest || !handRest) return null;
    const bp = bodyOnly.geometry.attributes.position as THREE.BufferAttribute;
    const hp = handMesh.geometry.attributes.position as THREE.BufferAttribute;
    const minDist = (ax: THREE.BufferAttribute | Float32Array, bx: THREE.BufferAttribute | Float32Array, aCount: number, bCount: number) => {      const get = (arr: THREE.BufferAttribute | Float32Array, i: number) => {
        const j = i * 3;
        if (arr instanceof Float32Array) return [arr[j], arr[j + 1], arr[j + 2]] as const;
        return [arr.getX(i), arr.getY(i), arr.getZ(i)] as const;
      };
      let best = Infinity;
      for (let i = 0; i < aCount; i += 1) {
        const [ax0, ay0, az0] = get(ax, i);
        for (let j = 0; j < bCount; j += 1) {
          const [bx0, by0, bz0] = get(bx, j);
          const dx = ax0 - bx0;
          const dy = ay0 - by0;
          const dz = az0 - bz0;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < best) best = d;
        }
      }
      return Math.sqrt(best);
    };
    const maxDelta = (attr: THREE.BufferAttribute, rest: Float32Array) => {
      let best = 0;
      for (let i = 0; i < attr.count; i += 1) {
        const dx = attr.getX(i) - rest[i * 3];
        const dy = attr.getY(i) - rest[i * 3 + 1];
        const dz = attr.getZ(i) - rest[i * 3 + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > best) best = d;
      }
      return best;
    };
    return {
      gapNow: minDist(hp, bp, hp.count, bp.count),
      gapRest: minDist(handRest, bodyRest, hp.count, bp.count),
      bodyDelta: maxDelta(bp, bodyRest),
      handDelta: maxDelta(hp, handRest)
    };
  }

  function pick(clientX: number, clientY: number): THREE.Vector3 {    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    if (bodyOnly) {
      const hits = raycaster.intersectObject(bodyOnly, false);
      if (hits.length) return root.worldToLocal(hits[0].point.clone());
    }
    return new THREE.Vector3(0, 0, 0.5);
  }

  function dispose() {
    disposed = true;
    scene.remove(root);
    if (contactShadow) {
      scene.remove(contactShadow);
      contactShadow.geometry.dispose();
      const shadowMat = contactShadow.material as THREE.MeshBasicMaterial;
      shadowMat.alphaMap?.dispose();
      shadowMat.dispose();
      contactShadow = null;
    }
    scene.remove(hemi);
    scene.remove(key);
    scene.remove(rim);
    scene.remove(fill);
    scene.remove(bounce);
    if (env) {
      scene.environment = null;
      env.dispose();
    }
    bodyMesh?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    });
    faces.forEach((mesh) => {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    });
    mouths.forEach((mesh) => mesh.geometry.dispose());
    mouthMat?.dispose();
    bodyMat?.dispose();
    handMat?.dispose();
    if (outline) {
      outline.mesh.geometry.dispose();
      (outline.mesh.material as THREE.Material).dispose();
      outline = null;
    }
    whiteTex.dispose();
    MU.uGrainTex.value.dispose();
  }

  return {
    root,
    worldPerPixel: () => 1 / BALL_PX,
    pick,
    setExpression(name) {
      actionFace = null;
      applyExpression(name);
    },
    setFaceOverride(next) {
      actionFace = next ?? null;
      applyExpression(expr);
    },
    setTalking,
    blink() {
      // 与 update 里的随机眨眼共用同一段动画；reduced-motion 下由 update 的 !view.reduced 分支拦住
      if (!disposed) blinkPhase = 0.0001;
    },
    setRenderMode(next) {
      applyRenderMode(next);
    },
    setEffects(on: boolean) {
      effectsOn = on;
      applyEffects();
    },
    setTextures(on: boolean) {
      setTextures(on);
    },
    setEyeLevel(level: MomoEyeLevel) {
      applyEyeLevel(level);
    },
    eyeLevel: () => eyeLevelNow,
    setEyeProcedural(on: boolean) {
      setEyeProcedural(on);
    },
    eyeProcedural: () => eyeProcedural,
    textureInfo() {
      return { albedo: albedoFrom, ao: aoAsset !== null, on: MU.uAlbedoOn.value > 0.5 };
    },
    renderMode: () => mode,
    /** 基准/预览用：绕 Y 轴（yaw）与 X 轴（pitch）转模型，灯光与相机保持不动 */
    setOrbit(yawDeg: number, pitchDeg = 0) {
      root.rotation.set(THREE.MathUtils.degToRad(pitchDeg), THREE.MathUtils.degToRad(yawDeg), 0);
    },
    update,
    ready,
    seamDebug,
    dispose
  };
}






