/**
 * @cc/capture —— 课件截帧的纯图像能力（无 Electron 依赖，可被 Node 脚本直接测试）
 * 由桌面主进程负责"取图/裁剪"，这里负责"判断与落盘"。
 */
export { encodePng, decodePng, resizeBitmap } from './png.js';
export { toGray, dhash, hammingDistance, laplacianVariance, contentStats, qualityGate, QUALITY_DEFAULTS } from './hash.js';
export {
  visibleRatio,
  aspectOk,
  judgeGeometry,
  FullscreenTracker,
  GEOMETRY_DEFAULTS,
  PLAYER_MODES
} from './geometry.js';
export { SlideStore } from './store.js';
export { cropIntegrity } from './integrity.js';
export { createSlidePipeline, PIPELINE_DEFAULTS } from './pipeline.js';
export {
  analyzePage,
  createPageTracker,
  textSimilarity,
  PAGE_SIGNAL_DEFAULTS
} from './page-signals.js';
