import dragonflyUrl from './assets/pond/dragonfly.webp';
import duckweedUrl from './assets/pond/duckweed.webp';
import lotusLargeUrl from './assets/pond/lotus-large.webp';
import lotusSmallUrl from './assets/pond/lotus-small.webp';
import reedsUrl from './assets/pond/reeds.webp';
import koiAFramesUrl from './assets/pond/fish/koi-a-frames.webp';
import koiBFramesUrl from './assets/pond/fish/koi-b-frames.webp';
import liftBloomStandaloneUrl from './assets/pond/lift/bloom-standalone.webp';
import liftBloomTopUrl from './assets/pond/lift/bloom-top-standalone.webp';
import liftLeafTopCenterUrl from './assets/pond/lift/leaf-top-center.webp';
import liftLeafTopLeftUrl from './assets/pond/lift/leaf-top-left.webp';
import liftLeafTopRightUrl from './assets/pond/lift/leaf-top-right.webp';
import base1xUrl from './assets/pond/pond-base.webp';
import base2xUrl from './assets/pond/pond-base@2x.webp';
import waterMaskUrl from './assets/pond/pond-water-mask.webp';

/** 逐帧摆尾精灵图规格（16 帧横排） */
export type FishSpec = {
  /** 精灵图鼻子朝向（屏幕坐标角度，0=右，90=下） */
  base: number;
  width: number;
  height: number;
  /** 一个摆尾循环的时长 */
  duration: number;
  /** 巡游基础速度 px/s */
  speed: number;
  /** 逐帧摆尾精灵图 */
  sheet: string;
};

/** 从烘焙底图里托起的荷叶/荷花：位置是相对主题底图的百分比 */
export type LiftSpec = {
  name: string;
  src: string;
  left: number;
  top: number;
  width: number;
  className: string;
  dew?: { left: number; top: number; delay: string };
};

/** 前景装饰素材 */
export type DecorAssets = {
  lotusLarge: string;
  lotusSmall: string;
  reeds: string;
  duckweed: string;
  dragonfly: string;
};

export type PondTheme = {
  id: string;
  name: string;
  /** 烘焙底图尺寸：托起层、露珠与 cover 映射都以它为基准 */
  base: { w: number; h: number; src1x: string; src2x: string };
  /** 与底图对齐的水面遮罩（白=水） */
  mask: string;
  lift: LiftSpec[];
  fish: FishSpec[];
  /** 鱼只在下半区游动，按宿主高度比例 */
  fishBand: { top: number; bottom: number };
  decor: DecorAssets;
};

/** 同屏两条：koi-b 扁平侧视，作为主游动鱼；koi-a 斜向，作为副鱼（体型小、游得更快）。 */
const LOTUS_FISH: FishSpec[] = [
  { sheet: koiBFramesUrl, base: 180, width: 92, height: 51, duration: 1.05, speed: 17 },
  { sheet: koiAFramesUrl, base: 45, width: 66, height: 63, duration: 0.92, speed: 23 }
];

const LOTUS_LIFT: LiftSpec[] = [
  {
    name: 'leaf-top-left',
    src: liftLeafTopLeftUrl,
    left: 10.94,
    top: 22,
    width: 10.19,
    className: 'is-sway-a',
    dew: { left: 70.9, top: 84.6, delay: '-2.4s' }
  },
  {
    name: 'leaf-top-center',
    src: liftLeafTopCenterUrl,
    left: 50.81,
    top: 0,
    width: 25.81,
    className: 'is-sway-b',
    dew: { left: 34.6, top: 45.9, delay: '-6.1s' }
  },
  {
    name: 'leaf-top-right',
    src: liftLeafTopRightUrl,
    left: 73.62,
    top: 12.44,
    width: 15.94,
    className: 'is-sway-c',
    dew: { left: 30.4, top: 43.9, delay: '-4.2s' }
  },
  {
    name: 'bloom-top',
    src: liftBloomTopUrl,
    left: 50.16,
    top: 9.93,
    width: 7.77,
    className: 'is-nod-late'
  },
  {
    name: 'bloom-left',
    src: liftBloomStandaloneUrl,
    left: 11.17,
    top: 60.56,
    width: 9.34,
    className: 'is-nod'
  }
];

export const LOTUS_THEME: PondTheme = {
  id: 'lotus',
  name: '荷塘',
  base: { w: 1600, h: 900, src1x: base1xUrl, src2x: base2xUrl },
  mask: waterMaskUrl,
  lift: LOTUS_LIFT,
  fish: LOTUS_FISH,
  fishBand: { top: 0.54, bottom: 0.72 },
  decor: {
    lotusLarge: lotusLargeUrl,
    lotusSmall: lotusSmallUrl,
    reeds: reedsUrl,
    duckweed: duckweedUrl,
    dragonfly: dragonflyUrl
  }
};

export const POND_THEMES: Record<string, PondTheme> = {
  lotus: LOTUS_THEME
};

export const DEFAULT_POND_THEME = LOTUS_THEME;
