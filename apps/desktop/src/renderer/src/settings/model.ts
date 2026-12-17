import type { Snapshot, WorkbenchSettings } from '../env';
import type { PetSkinAssets } from '../pet-skins';

export type SettingsSection = 'appearance' | 'pet' | 'startup' | 'service' | 'data' | 'about';

export type SpeechMode = 'silent' | 'quiet' | 'talkative';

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
  reviewMsg: string | null;
  inferMode: 'classic' | 'synthesis';
  pickSpeechMode: (mode: SpeechMode) => void;
  changeBubbleTarget: (delta: number) => void;
  pickSkin: (id: string) => void;
  pickPondMode: (mode: WorkbenchSettings['pondMode']) => void;
  pickBackgroundTheme: (theme: WorkbenchSettings['backgroundTheme']) => void;
  pickSplashEnabled: (enabled: boolean) => void;
  pickSplashBacking: (enabled: boolean) => void;
  pickAllowScreenCapture: (enabled: boolean) => void;
  clearReview: () => void;
  pickInferMode: (mode: 'classic' | 'synthesis') => void;
}
