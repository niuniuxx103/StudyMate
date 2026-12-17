import { useEffect, useState } from 'react';
import type { Snapshot, WorkbenchSettings } from '../env';
import { resolveSkin } from '../pet-skins';
import { AboutPanel, AppearancePanel, DataPanel, PetPanel, ServicePanel, StartupPanel } from './panels';
import type { PrimaryCodeLang, SettingsModel, SettingsSection, SpeechMode } from './model';

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'appearance', label: '外观' },
  { id: 'pet', label: '桌宠' },
  { id: 'startup', label: '启动' },
  { id: 'service', label: '服务' },
  { id: 'data', label: '数据' },
  { id: 'about', label: '关于' }
];

export function SettingsPage({ snapshot }: { snapshot: Snapshot | null }) {
  const activeSkin = resolveSkin(snapshot?.pet?.skin);
  const appearance = snapshot?.pet?.appearance === 'frog' ? 'frog' : 'moling';
  const molingAvatar = snapshot?.pet?.molingAvatar === 'planet' ? 'planet' : 'momo';
  const imageStyle = snapshot?.pet?.imageStyle === 'flat' ? 'flat' : 'pseudo3d';
  const speechMode = snapshot?.pet?.speechMode || 'quiet';
  const bubbleTarget = snapshot?.pet?.bubbleTarget ?? 45;
  const downgradeReason = snapshot?.pet?.downgradeReason || null;

  const [section, setSection] = useState<SettingsSection>('pet');
  const [switching, setSwitching] = useState<string | null>(null);
  const [speechMsg, setSpeechMsg] = useState<string | null>(null);
  const [pondMode, setPondMode] = useState<WorkbenchSettings['pondMode']>('full');
  const [backgroundTheme, setBackgroundTheme] = useState<WorkbenchSettings['backgroundTheme']>('basic');
  const [splashEnabled, setSplashEnabled] = useState(true);
  const [splashBacking, setSplashBacking] = useState(false);
  const [allowScreenCapture, setAllowScreenCapture] = useState(false);
  const [primaryLang, setPrimaryLang] = useState<PrimaryCodeLang>('auto');
  const [primaryLangMsg, setPrimaryLangMsg] = useState<string | null>(null);
  const [reviewMsg, setReviewMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.cc
      .uiSettings()
      .then((value) => {
        if (!alive) return;
        if (value?.pondMode) setPondMode(value.pondMode);
        if (value?.backgroundTheme) setBackgroundTheme(value.backgroundTheme);
        if (typeof value?.splashEnabled === 'boolean') setSplashEnabled(value.splashEnabled);
        if (typeof value?.splashBacking === 'boolean') setSplashBacking(value.splashBacking);
        if (typeof value?.allowScreenCapture === 'boolean') setAllowScreenCapture(value.allowScreenCapture);
      })
      .catch(() => {
        /* 使用默认值 */
      });
    void window.cc
      .reviewCodeLangGet?.()
      ?.then((value) => {
        if (alive && value?.primaryLang) setPrimaryLang(value.primaryLang);
      })
      .catch(() => {
        /* 使用默认跟随课程 */
      });
    return () => {
      alive = false;
    };
  }, []);

  async function pickSplashEnabled(enabled: boolean) {
    setSplashEnabled(enabled);
    try {
      await window.cc.uiSettingsSet({ splashEnabled: enabled });
    } catch {
      /* 写入失败时保持本次选择，下次启动回退到已保存值 */
    }
  }

  async function pickSplashBacking(enabled: boolean) {
    setSplashBacking(enabled);
    try {
      await window.cc.uiSettingsSet({ splashBacking: enabled });
    } catch {
      /* 写入失败时保持本次选择，下次启动回退到已保存值 */
    }
  }

  async function pickPrimaryLang(lang: PrimaryCodeLang) {
    setPrimaryLang(lang);
    setPrimaryLangMsg(null);
    try {
      const res = await window.cc.reviewCodeLangSet({ primaryLang: lang });
      if (!res?.ok) {
        setPrimaryLangMsg(res?.message || '保存失败');
        return;
      }
      setPrimaryLangMsg(
        res.invalidated
          ? '已切换主语言；未完成的旧代码题会按新偏好重新生成。'
          : '已保存，之后生成的代码题按此偏好选择语言。'
      );
    } catch {
      setPrimaryLangMsg('保存失败，请稍后再试');
    }
  }

  async function pickAllowScreenCapture(enabled: boolean) {
    setAllowScreenCapture(enabled);
    try {
      await window.cc.uiSettingsSet({ allowScreenCapture: enabled });
    } catch {
      /* 写入失败时保持本次选择，下次启动回退到已保存值 */
    }
  }

  async function pickPondMode(mode: WorkbenchSettings['pondMode']) {    setPondMode(mode);
    // 基本主题的激光层也要即时跟随“完整 / 精简 / 关闭”
    window.dispatchEvent(new CustomEvent('cc:background-effects', { detail: mode }));
    try {
      await window.cc.uiSettingsSet({ pondMode: mode });
    } catch {
      /* 写入失败时保持本次选择，下次启动回退到已保存值 */
    }
  }

  async function pickBackgroundTheme(theme: WorkbenchSettings['backgroundTheme']) {
    setBackgroundTheme(theme);
    // 让外层壳同步切换深色皮肤，资料 / 课程 / 用量 / 设置页不必等重新挂载
    window.dispatchEvent(new CustomEvent('cc:background-theme', { detail: theme }));
    try {
      await window.cc.uiSettingsSet({ backgroundTheme: theme });
    } catch {
      /* 写入失败时保持本次选择，下次启动回退到已保存值 */
    }
  }

  async function pickSpeechMode(mode: SpeechMode) {
    const res = await window.cc.petSpeechMode(mode);
    if (res?.canceled) setSpeechMsg('已取消：未开启话痨模式');
    else setSpeechMsg(null);
  }

  async function changeBubbleTarget(delta: number) {
    const next = Math.min(90, Math.max(45, bubbleTarget + delta));
    if (next === bubbleTarget) return;
    await window.cc.petBubbleTarget(next);
  }

  async function pickSkin(id: string) {
    if (switching) return;
    setSwitching(id);
    try {
      await window.cc.petSkin(id);
    } finally {
      setSwitching(null);
    }
  }

  async function clearReview() {
    if (!window.confirm('确定清空完整复习计划？笔记与打卡历史会保留。')) return;
    const res = await window.cc.reviewClear();
    setReviewMsg(res?.ok ? `已清空 ${res.cleared ?? 0} 门课程的复习计划` : res?.message || '清空失败');
  }

  const model: SettingsModel = {
    snapshot,
    activeSkin,
    appearance,
    molingAvatar,
    imageStyle,
    speechMode,
    bubbleTarget,
    downgradeReason,
    switching,
    speechMsg,
    pondMode,
    backgroundTheme,
    splashEnabled,
    splashBacking,
    allowScreenCapture,
    primaryLang,
    primaryLangMsg,
    reviewMsg,
    pickSpeechMode: (mode) => void pickSpeechMode(mode),
    changeBubbleTarget: (delta) => void changeBubbleTarget(delta),
    pickSkin: (id) => void pickSkin(id),
    pickPondMode: (mode) => void pickPondMode(mode),
    pickBackgroundTheme: (theme) => void pickBackgroundTheme(theme),
    pickSplashEnabled: (enabled) => void pickSplashEnabled(enabled),
    pickSplashBacking: (enabled) => void pickSplashBacking(enabled),
    pickAllowScreenCapture: (enabled) => void pickAllowScreenCapture(enabled),
    pickPrimaryLang: (lang) => void pickPrimaryLang(lang),
    clearReview: () => void clearReview()
  };

  const current = SECTIONS.find((item) => item.id === section) || SECTIONS[1];

  return (
    <div className="page settings-page">
      <div className="page-head settings-head">
        <div>
          <h1>设置</h1>
          <p>外观、桌宠、启动与服务，改完即时保存。</p>
        </div>
        <span className="settings-autosave">更改即时生效</span>
      </div>

      <nav className="settings-tabs" role="tablist" aria-label="设置分类">
        {SECTIONS.map((item) => (
          <button
            key={item.id}
            id={`settings-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            aria-controls="settings-panel"
            className={`settings-tab ${section === item.id ? 'is-active' : ''}`}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <section
        id="settings-panel"
        className="settings-panel"
        role="tabpanel"
        aria-labelledby={`settings-tab-${current.id}`}
      >
        {section === 'appearance' ? <AppearancePanel model={model} /> : null}
        {section === 'pet' ? <PetPanel model={model} /> : null}
        {section === 'startup' ? <StartupPanel model={model} /> : null}
        {section === 'service' ? <ServicePanel model={model} /> : null}
        {section === 'data' ? <DataPanel model={model} /> : null}
        {section === 'about' ? <AboutPanel model={model} /> : null}
      </section>
    </div>
  );
}
