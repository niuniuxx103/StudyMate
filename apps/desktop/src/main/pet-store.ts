import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export type PetImageStyle = 'flat' | 'pseudo3d';
export type SpeechMode = 'silent' | 'quiet' | 'talkative';
export type PetAppearance = 'frog' | 'moling';
export type MolingTheme = 'basic' | 'moon' | 'pond';
/** 墨墨形象：momo = 新双色 GLB（默认），planet = 原版球形星球 */
export type MolingAvatar = 'momo' | 'planet';
export const SPEECH_MODES: SpeechMode[] = ['silent', 'quiet', 'talkative'];

/** 皮肤 id 白名单：与 resources/brand/skins/<id> 一一对应，未知值一律回落 frog */
export const PET_SKINS = ['frog', 'lilac-glasses', 'rain-frog', 'orange-hat', 'snow-bunny', 'round-glasses'] as const;
export type PetSkin = (typeof PET_SKINS)[number];

export function normalizeSkin(value: unknown): PetSkin {
  return typeof value === 'string' && (PET_SKINS as readonly string[]).includes(value) ? (value as PetSkin) : 'frog';
}

export interface PetSettings {
  muted: boolean;
  speechMode: SpeechMode;
  speechConsentAt: number | null;
  bubbleTarget: number;
  downgradeReason: string | null;
  imageStyle: PetImageStyle;
  /** 主形象：墨墨 3D 或旧版青蛙形象；skins/imageStyle 只服务青蛙 */
  appearance: PetAppearance;
  molingTheme: MolingTheme;
  /** 墨墨形态：新双色墨墨或原版星球；只影响 moling 的几何与材质 */
  molingAvatar: MolingAvatar;
  skin: PetSkin;
  positions: Record<string, { x: number; y: number }>;
}

const DEFAULT_SETTINGS: PetSettings = {
  muted: false,
  speechMode: 'quiet',
  speechConsentAt: null,
  bubbleTarget: 45,
  downgradeReason: null,
  imageStyle: 'pseudo3d',
  appearance: 'moling',
  molingTheme: 'moon',
  molingAvatar: 'momo',
  skin: 'frog',
  positions: {}
};

function normalizeSpeechMode(value: unknown): SpeechMode | null {
  return typeof value === 'string' && (SPEECH_MODES as string[]).includes(value) ? (value as SpeechMode) : null;
}

/** 基本主题的桌宠沿用月夜配色，不做新调色板；这里只负责把三值原样存下 */
function normalizeMolingTheme(value: unknown): MolingTheme {
  return value === 'pond' || value === 'basic' ? value : 'moon';
}

function normalizeBubbleTarget(value: unknown) {
  const n = Math.round(Number(value));
  // 话痨听课压到 25–60s 一条后，旧默认 12 条会明显偏少，这里把下限提到 45
  return Number.isFinite(n) ? Math.min(90, Math.max(45, n)) : 45;
}

let settingsCache: PetSettings | null = null;

function settingsFile() {
  return path.join(app.getPath('userData'), 'pet-settings.json');
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as object) } as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
  } catch {
    // 设置写失败不能影响采集主链路
  }
}

export function getPetSettings(): PetSettings {
  if (!settingsCache) {
    const file = settingsFile();
    const raw = readJson<PetSettings>(file, DEFAULT_SETTINGS);
    // readJson 会合并默认值，旧文件里缺失的 speechMode 会被补成 quiet；
    // 因此这里直接看原始文件是否真的有 speechMode，再决定是否按 muted 迁移。
    let legacyMuted: boolean | null = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (!parsed || !('speechMode' in parsed)) legacyMuted = Boolean(parsed?.muted);
    } catch {
      legacyMuted = null;
    }
    const mode = legacyMuted == null ? normalizeSpeechMode(raw.speechMode) || 'quiet' : legacyMuted ? 'silent' : 'quiet';
    settingsCache = {
      ...raw,
      speechMode: mode,
      speechConsentAt: Number.isFinite(Number(raw.speechConsentAt)) ? Number(raw.speechConsentAt) : null,
      bubbleTarget: normalizeBubbleTarget(raw.bubbleTarget),
      downgradeReason: typeof raw.downgradeReason === 'string' ? raw.downgradeReason : null,
      // 旧配置文件没有 imageStyle，或手改成未知值时回落到伪 3D
      imageStyle: raw.imageStyle === 'flat' ? 'flat' : 'pseudo3d',
      // 默认形象直接切墨墨；青蛙保留为可切换的旧形象
      appearance: raw.appearance === 'frog' ? 'frog' : 'moling',
      molingTheme: normalizeMolingTheme(raw.molingTheme),
      molingAvatar: raw.molingAvatar === 'planet' ? 'planet' : 'momo',
      skin: normalizeSkin(raw.skin)
    };
    if (legacyMuted != null || Number(raw.bubbleTarget) !== settingsCache.bubbleTarget) writeJson(file, settingsCache);
  }
  return settingsCache;
}

export function setPetMuted(muted: boolean): PetSettings {
  // 兼容旧 IPC/托盘：布尔值映射到三档
  return setPetSpeechMode(muted ? 'silent' : 'quiet');
}

export function setPetSpeechMode(mode: SpeechMode, { reason = null }: { reason?: string | null } = {}): PetSettings {
  const next: PetSettings = {
    ...getPetSettings(),
    speechMode: normalizeSpeechMode(mode) || 'quiet',
    muted: mode === 'silent',
    speechConsentAt: mode === 'talkative' ? Date.now() : getPetSettings().speechConsentAt,
    downgradeReason: reason
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetBubbleTarget(value: number): PetSettings {
  const next: PetSettings = { ...getPetSettings(), bubbleTarget: normalizeBubbleTarget(value) };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetImageStyle(style: string): PetSettings {
  const next: PetSettings = {
    ...getPetSettings(),
    imageStyle: style === 'flat' ? 'flat' : 'pseudo3d'
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetSkin(skin: string): PetSettings {
  const next: PetSettings = { ...getPetSettings(), skin: normalizeSkin(skin) };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetAppearance(appearance: string): PetSettings {
  const next: PetSettings = {
    ...getPetSettings(),
    appearance: appearance === 'frog' ? 'frog' : 'moling'
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetMolingTheme(theme: string): PetSettings {
  const next: PetSettings = {
    ...getPetSettings(),
    molingTheme: normalizeMolingTheme(theme)
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function setPetMolingAvatar(avatar: string): PetSettings {
  const next: PetSettings = {
    ...getPetSettings(),
    molingAvatar: avatar === 'planet' ? 'planet' : 'momo'
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
  return next;
}

export function savePetPosition(displayId: string, x: number, y: number) {
  const current = getPetSettings();
  const next: PetSettings = {
    ...current,
    positions: { ...current.positions, [displayId]: { x: Math.round(x), y: Math.round(y) } }
  };
  settingsCache = next;
  writeJson(settingsFile(), next);
}

export function loadPetPosition(displayId: string) {
  return getPetSettings().positions[displayId] || null;
}
