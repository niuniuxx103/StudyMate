import type { Snapshot, WorkbenchSettings } from '../env';
import type { PetSkinAssets } from '../pet-skins';

export type SettingsSection = 'appearance' | 'pet' | 'startup' | 'service' | 'data' | 'about';

export type SpeechMode = 'silent' | 'quiet' | 'talkative';

/** 代码题主语言：auto=跟随课程语言 */
export type PrimaryCodeLang = 'auto' | 'python' | 'c' | 'java';

export interface SettingsModel {
  snapshot: Snapshot | null;
  activeSkin: PetSkinAssets;
  appearance: 'frog' | 'moling';
  molingAvatar: 'momo' | 'planet';
  imageStyle: 'flat' | 'pseudo3d';
  speechMode: SpeechMode;
  bubbleTarget: number;
  downgradeReason: string | null;
  switching: string | null;
  speechMsg: string | null;
  pondMode: WorkbenchSettings['pondMode'];
  backgroundTheme: WorkbenchSettings['backgroundTheme'];
  splashEnabled: boolean;
  splashBacking: boolean;
  allowScreenCapture: boolean;
  primaryLang: PrimaryCodeLang;
  primaryLangMsg: string | null;
  reviewMsg: string | null;
  pickSpeechMode: (mode: SpeechMode) => void;
  changeBubbleTarget: (delta: number) => void;
  pickSkin: (id: string) => void;
  pickPondMode: (mode: WorkbenchSettings['pondMode']) => void;
  pickBackgroundTheme: (theme: WorkbenchSettings['backgroundTheme']) => void;
  pickSplashEnabled: (enabled: boolean) => void;
  pickSplashBacking: (enabled: boolean) => void;
  pickAllowScreenCapture: (enabled: boolean) => void;
  pickPrimaryLang: (lang: PrimaryCodeLang) => void;
  clearReview: () => void;
}
