import baseUrl from './assets/moon/moon-base.jpg';
import farMaskUrl from './assets/moon/mask-grass-far.png';
import nearMaskUrl from './assets/moon/mask-grass-near.png';
import skyMaskUrl from './assets/moon/mask-sky.png';
import treeMaskUrl from './assets/moon/mask-tree.png';

/**
 * 月夜油画主题的静态配置。
 * 坐标都以烘焙底图（1920×1097）为基准，运行时按 cover 规则映射到宿主区域。
 */
export type MoonTheme = {
  id: 'moon';
  name: string;
  base: { w: number; h: number; src: string };
  masks: { tree: string; far: string; near: string; sky: string };
  /** 月亮：x/y 为底图归一化坐标（y 从上往下），r 为底图宽度的比例 */
  moon: { x: number; y: number; r: number };
};

export const MOON_THEME: MoonTheme = {
  id: 'moon',
  name: '月夜',
  base: { w: 1920, h: 1097, src: baseUrl },
  masks: { tree: treeMaskUrl, far: farMaskUrl, near: nearMaskUrl, sky: skyMaskUrl },
  moon: { x: 0.51, y: 0.125, r: 0.06 }
};
