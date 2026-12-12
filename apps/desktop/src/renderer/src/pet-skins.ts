/** 桌宠皮肤资源目录：构建期用 import.meta.glob 收集，新增皮肤只改 resources/brand/skins 与主进程白名单。 */
import type { PetSkin } from '../../main/pet-store';
import { BRAND } from '../../shared/brand';
import frogFlat from '../../../resources/brand/frog-256.png';
import frogThumb from '../../../resources/brand/pseudo3d/preview.png';
import frogShadow from '../../../resources/brand/pseudo3d/shadow.png';
import frogGlow from '../../../resources/brand/pseudo3d/glow.png';
import frogDots from '../../../resources/brand/pseudo3d/dots.png';
import frogStrokes from '../../../resources/brand/pseudo3d/strokes.png';
import frogStars from '../../../resources/brand/pseudo3d/stars.png';
import frogExtrude from '../../../resources/brand/pseudo3d/extrude.png';
import frogBody from '../../../resources/brand/pseudo3d/body.png';
import frogGlint from '../../../resources/brand/pseudo3d/glint.png';

export const LAYER_NAMES = ['shadow', 'glow', 'dots', 'strokes', 'stars', 'extrude', 'body', 'glint'] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

export interface SkinMeta {
  id: string;
  name: string;
  primary: string;
  scaleBasis?: { canvas?: [number, number]; visualRatio?: number };
}

export interface PetSkinAssets {
  id: PetSkin;
  name: string;
  primary: string;
  thumb: string;
  flat: string;
  layers: Record<LayerName, string>;
}

type UrlMap = Record<string, string>;

function bySkin(mods: Record<string, unknown>): UrlMap {
  const out: UrlMap = {};
  for (const [key, url] of Object.entries(mods)) {
    const id = key.split('/skins/')[1]?.split('/')[0];
    if (id) out[id] = url as string;
  }
  return out;
}

const layerUrls: Record<LayerName, UrlMap> = {
  shadow: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/shadow.png', { eager: true, query: '?url', import: 'default' })),
  glow: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/glow.png', { eager: true, query: '?url', import: 'default' })),
  dots: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/dots.png', { eager: true, query: '?url', import: 'default' })),
  strokes: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/strokes.png', { eager: true, query: '?url', import: 'default' })),
  stars: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/stars.png', { eager: true, query: '?url', import: 'default' })),
  extrude: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/extrude.png', { eager: true, query: '?url', import: 'default' })),
  body: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/body.png', { eager: true, query: '?url', import: 'default' })),
  glint: bySkin(import.meta.glob('../../../resources/brand/skins/*/layers/medium/glint.png', { eager: true, query: '?url', import: 'default' }))
};

const flatUrls = bySkin(
  import.meta.glob('../../../resources/brand/skins/*/flat.png', { eager: true, query: '?url', import: 'default' })
);
const thumbUrls = bySkin(
  import.meta.glob('../../../resources/brand/skins/*/thumb.png', { eager: true, query: '?url', import: 'default' })
);

const metaMods = import.meta.glob('../../../resources/brand/skins/*/skin.json', {
  eager: true,
  import: 'default'
}) as Record<string, SkinMeta>;

const metas: Record<string, SkinMeta> = {};
for (const [key, meta] of Object.entries(metaMods)) {
  const id = key.split('/skins/')[1]?.split('/')[0];
  if (id) metas[id] = meta;
}

const FROG: PetSkinAssets = {
  id: 'frog',
  name: `${BRAND}（默认）`,
  primary: '#8FE8B4',
  thumb: frogThumb,
  flat: frogFlat,
  layers: {
    shadow: frogShadow,
    glow: frogGlow,
    dots: frogDots,
    strokes: frogStrokes,
    stars: frogStars,
    extrude: frogExtrude,
    body: frogBody,
    glint: frogGlint
  }
};

function build(id: Exclude<PetSkin, 'frog'>): PetSkinAssets | null {
  const meta = metas[id];
  if (!meta) return null;
  const layers = {} as Record<LayerName, string>;
  for (const name of LAYER_NAMES) {
    const url = layerUrls[name][id];
    if (!url) return null;
    layers[name] = url;
  }
  return {
    id,
    name: meta.name || id,
    primary: meta.primary || '#8FE8B4',
    thumb: thumbUrls[id] || flatUrls[id] || frogThumb,
    flat: flatUrls[id] || frogFlat,
    layers
  };
}

/** 与主进程 PET_SKINS 同序；资源缺失的皮肤自动跳过，避免设置页出现空卡片。 */
export const PET_SKIN_ASSETS: PetSkinAssets[] = [
  FROG,
  ...(['lilac-glasses', 'rain-frog', 'orange-hat', 'snow-bunny', 'round-glasses'] as const)
    .map(build)
    .filter((item): item is PetSkinAssets => Boolean(item))
];

const byId = new Map<string, PetSkinAssets>(PET_SKIN_ASSETS.map((item) => [item.id, item]));

export function resolveSkin(id: string | undefined): PetSkinAssets {
  return (id && byId.get(id)) || FROG;
}
