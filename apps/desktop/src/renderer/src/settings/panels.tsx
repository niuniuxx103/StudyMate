import { useEffect, useState } from 'react';
import brandUrl from '../../../../resources/brand/capture-light-256.png';
import { BRAND } from '../../../shared/brand';
import type { LlmKeyState } from '../env';
import { PET_SKIN_ASSETS } from '../pet-skins';
import { THEMES, THEME_ORDER } from '../theme';
import { SkinGrid } from './SkinGrid';
import { Segmented, SettingsBadge, SettingsNote, SettingsPanelHead, SettingsRow } from './controls';
import type { SettingsModel } from './model';

const POND_LABEL: Record<SettingsModel['pondMode'], string> = {
  full: '完整',
  lite: '精简',
  off: '关闭'
};

const SPEECH_LABEL: Record<SettingsModel['speechMode'], string> = {
  silent: '静音',
  quiet: '文静',
  talkative: '话痨'
};

export function AppearancePanel({ model }: { model: SettingsModel }) {
  return (
    <>
      <SettingsPanelHead
        title="外观"
        desc="主题和动态效果只影响背景层，不改布局、字号与数据。"
        badge={
          <SettingsBadge>
            {THEMES[model.backgroundTheme].label} · {POND_LABEL[model.pondMode]}
          </SettingsBadge>
        }
      />
      <SettingsRow label="主题" desc={THEMES[model.backgroundTheme].blurb}>
        <Segmented
          ariaLabel="界面主题"
          value={model.backgroundTheme}
          onChange={model.pickBackgroundTheme}
          options={THEME_ORDER.map((theme) => ({ value: theme, label: THEMES[theme].label }))}
        />
      </SettingsRow>
      <SettingsRow
        label="动态效果"
        desc="完整保留背景动画；精简只留静态底；关闭用纯色底。低配设备会自动降为精简。"
      >
        <Segmented
          ariaLabel="动态效果"
          value={model.pondMode}
          onChange={model.pickPondMode}
          options={[
            { value: 'full', label: '完整' },
            { value: 'lite', label: '精简' },
            { value: 'off', label: '关闭' }
          ]}
        />
      </SettingsRow>
    </>
  );
}

export function PetPanel({ model }: { model: SettingsModel }) {
  return (
    <>
      <SettingsPanelHead
        title="桌宠"
        desc="一个形象、六套皮肤；说话方式与每课条数也在这里。"
        badge={<SettingsBadge>{model.appearance === 'moling' ? `${BRAND} 3D` : '经典形象'}</SettingsBadge>}
      />
      <SettingsRow label="主形象" desc="同一窗口只激活一个形象；青蛙的皮肤与呈现方式独立保留。">
        <Segmented
          ariaLabel="桌宠主形象"
          value={model.appearance}
          onChange={(value) => void window.cc.petAppearance(value)}
          options={[
            { value: 'moling', label: `${BRAND} 3D` },
            { value: 'frog', label: '经典形象' }
          ]}
        />
      </SettingsRow>
      <SettingsRow label={`${BRAND}形象`} desc="仅在选择「墨墨 3D」时生效；不改主题、布局与复习数据。">
        <Segmented
          ariaLabel={`${BRAND}形象`}
          value={model.molingAvatar}
          onChange={(value) => void window.cc.petAvatar(value)}
          options={(
            [
              { value: 'momo', label: `${BRAND}` },
              { value: 'planet', label: '星球' }
            ] as const
          ).map((option) => ({ ...option, disabled: model.appearance !== 'moling' }))}
        />
      </SettingsRow>
      <div className="settings-block">
        <div className="settings-block-head">
          <b>皮肤</b>
          <span>
            当前：{model.activeSkin.name} · {PET_SKIN_ASSETS.length} 套
          </span>
        </div>
        <SkinGrid
          items={PET_SKIN_ASSETS}
          activeId={model.activeSkin.id}
          switching={model.switching}
          onPick={model.pickSkin}
        />
      </div>
      <SettingsRow label="呈现方式" desc="伪 3D 立体保留光影层次；扁平贴纸更轻、更省性能。">
        <Segmented
          ariaLabel="桌宠呈现方式"
          value={model.imageStyle}
          onChange={(value) => void window.cc.petStyle(value)}
          options={[
            { value: 'pseudo3d', label: '伪 3D 立体' },
            { value: 'flat', label: '扁平贴纸' }
          ]}
        />
      </SettingsRow>
      <SettingsRow
        label="说话模式"
        desc="静音不弹气泡；文静用本地短句；话痨按知识点生成，首次开启会说明发送内容。"
      >
        <Segmented
          ariaLabel="桌宠说话模式"
          value={model.speechMode}
          onChange={model.pickSpeechMode}
          options={[
            { value: 'silent', label: '静音' },
            { value: 'quiet', label: '文静' },
            { value: 'talkative', label: '话痨' }
          ]}
        />
      </SettingsRow>
      <SettingsRow
        label="每课目标条数"
        desc="45–90，默认 45；长课按每分钟 1 条上调，硬上限为目标 +15。"
      >
        <div className="settings-stepper">
          <button type="button" onClick={() => model.changeBubbleTarget(-1)} aria-label="减少目标条数">
            −
          </button>
          <b>{model.bubbleTarget}</b>
          <button type="button" onClick={() => model.changeBubbleTarget(1)} aria-label="增加目标条数">
            +
          </button>
        </div>
      </SettingsRow>
      {model.downgradeReason ? <SettingsNote>{model.downgradeReason}</SettingsNote> : null}
      {model.speechMsg ? <SettingsNote>{model.speechMsg}</SettingsNote> : null}
    </>
  );
}

export function StartupPanel({ model }: { model: SettingsModel }) {
  return (
    <>
      <SettingsPanelHead
        title="启动"
        desc="开场动画和壁纸衬底；下一次启动生效。"
        badge={<SettingsBadge tone={model.splashEnabled ? 'ok' : 'idle'}>{model.splashEnabled ? '已开启' : '已关闭'}</SettingsBadge>}
      />
      <SettingsRow
        label="开场动画"
        desc="播放：首次启动「星尘聚形」，日常冷启动「墨落成珠」，热启动或低配「一线墨书」；关闭后直接进入工作台。"
      >
        <Segmented
          ariaLabel="开场动画"
          value={model.splashEnabled ? 'on' : 'off'}
          onChange={(value) => model.pickSplashEnabled(value === 'on')}
          options={[
            { value: 'on', label: '播放开场' },
            { value: 'off', label: '直接进入' }
          ]}
        />
      </SettingsRow>
      <SettingsRow
        label="壁纸衬底"
        desc="开场默认完全透明；浅色壁纸下可给墨珠周围加一层无边界径向压暗。"
      >
        <Segmented
          ariaLabel="壁纸衬底"
          value={model.splashBacking ? 'on' : 'off'}
          onChange={(value) => model.pickSplashBacking(value === 'on')}
          options={[
            { value: 'off', label: '关闭' },
            { value: 'on', label: '淡衬底' }
          ]}
        />
      </SettingsRow>
    </>
  );
}

export function ServicePanel({ model }: { model: SettingsModel }) {
  const key = model.snapshot?.p2?.key;
  const extension = model.snapshot?.extension;
  const [state, setState] = useState<LlmKeyState | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'clear' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void window.cc
      .llmState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const origin = !key?.ready
    ? '—'
    : key.origin === 'settings'
      ? '应用内设置（仅本机）'
      : key.origin === 'registry'
        ? '用户环境变量（注册表兜底）'
        : '进程环境变量';

  async function saveKey() {
    const value = draft.trim();
    if (!value) {
      setMsg({ tone: 'warn', text: '请先粘贴密钥' });
      return;
    }
    setBusy('save');
    const res = await window.cc.llmSetKey(value).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setMsg({ tone: 'warn', text: res?.error || '保存失败' });
      return;
    }
    setState(res.state ?? null);
    setDraft('');
    setMsg({ tone: 'ok', text: '已保存，下一次提问立即生效' });
  }

  async function testKey() {
    setBusy('test');
    const res = await window.cc.llmTest(draft.trim() || undefined).catch(() => null);
    setBusy(null);
    if (!res) {
      setMsg({ tone: 'warn', text: '测试失败：没有收到结果' });
      return;
    }
    setMsg({ tone: res.ok ? 'ok' : 'warn', text: res.message || (res.ok ? '可用' : '不可用') });
  }

  async function clearKey() {
    setBusy('clear');
    const res = await window.cc.llmClearKey().catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setMsg({ tone: 'warn', text: '清除失败' });
      return;
    }
    setState(res.state ?? null);
    setDraft('');
    setMsg({ tone: 'ok', text: '已清除本机保存的密钥' });
  }

  return (
    <>
      <SettingsPanelHead
        title="服务"
        desc="本地服务、浏览器扩展与模型密钥。密钥只保存在本机用户目录，不上传、不写进课程数据。"
        badge={<SettingsBadge tone={model.snapshot?.coreConnected ? 'ok' : 'off'}>
          {model.snapshot?.coreConnected ? '本机服务已连接' : '本机服务未连接'}
        </SettingsBadge>}
      />
      <SettingsRow
        label="本地服务"
        desc={model.snapshot?.paths?.endpoint ? `本机 Node core · ${model.snapshot.paths.endpoint}` : '本机 Node core；课程、字幕与知识点都在这里处理。'}
      >
        <SettingsBadge tone={model.snapshot?.coreConnected ? 'ok' : 'off'}>
          {model.snapshot?.coreConnected ? '已连接' : '未连接'}
        </SettingsBadge>
      </SettingsRow>
      <SettingsRow
        label="浏览器扩展"
        desc={extension ? `${extension.browser || '浏览器'} · 版本 ${extension.version || '未知'}` : '未检测到已连接的浏览器扩展。'}
      >
        <SettingsBadge tone={extension ? 'ok' : 'off'}>{extension ? '已连接' : '未连接'}</SettingsBadge>
      </SettingsRow>
      <div className="settings-keybox">
        <div className="settings-keybox-head">
          <span className="settings-keybox-title">模型密钥</span>
          <SettingsBadge tone={key?.ready ? 'ok' : 'off'}>{key?.ready ? '已配置' : '未配置'}</SettingsBadge>
        </div>
        <p className="settings-keybox-desc">
          向 DeepSeek 申请密钥后粘贴到这里。没有密钥时，对话、知识点、笔记与复习都会停用；其余界面仍可正常浏览。
        </p>
        <div className="settings-keybox-input">
          <input
            type="password"
            className="settings-input"
            placeholder={state?.saved ? `已保存 ${state.masked}` : 'sk-...'}
            value={draft}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              setMsg(null);
            }}
          />
          <button type="button" className="settings-btn is-primary" disabled={busy !== null} onClick={() => void saveKey()}>
            {busy === 'save' ? '保存中…' : '保存'}
          </button>
          <button type="button" className="settings-btn" disabled={busy !== null} onClick={() => void testKey()}>
            {busy === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="settings-btn" disabled={busy !== null} onClick={() => void clearKey()}>
            清除
          </button>
        </div>
        {msg ? <p className={`settings-keybox-msg is-${msg.tone}`}>{msg.text}</p> : null}
        <dl className="settings-kv">
          <dt>读取来源</dt>
          <dd>{origin}</dd>
          <dt>模型</dt>
          <dd>{key?.model || state?.model || '—'}</dd>
          <dt>保存位置</dt>
          <dd className="settings-mono" title={state?.file}>
            {state?.file || '—'}
          </dd>
        </dl>
        <details className="settings-details">
          <summary>也可以用系统环境变量配置</summary>
          <p>
            在“系统属性 → 环境变量 → 用户变量”里新增 <code>DEEPSEEK_API_KEY</code>，或用 PowerShell 执行下面的命令，然后重启本应用。应用内设置的优先级更高。
          </p>
          <code>[Environment]::SetEnvironmentVariable('DEEPSEEK_API_KEY','&lt;你的密钥&gt;','User')</code>
        </details>
      </div>
    </>
  );
}

export function DataPanel({ model }: { model: SettingsModel }) {
  const dataDir = model.snapshot?.p1?.dataDir || '—';
  return (
    <>
      <SettingsPanelHead
        title="数据"
        desc="本机数据与复习计划维护；不会上传云端。"
        badge={<SettingsBadge tone="idle">本机</SettingsBadge>}
      />
      <SettingsRow label="数据目录" desc="课程、字幕、笔记、复习与打卡都保存在这里。">
        <code className="settings-path" title={dataDir}>
          {dataDir}
        </code>
      </SettingsRow>
      <SettingsRow
        label="笔记与打卡"
        desc="清空复习计划不会删除笔记、导图文件与打卡历史。"
      >
        <SettingsBadge tone="idle">保留</SettingsBadge>
      </SettingsRow>
      <SettingsRow
        label="我的主语言"
        desc="代码题优先使用该语言的示例；该知识点没有对应示例时回退课程语言，并在题目上标注。切换后未完成的旧代码题会按新偏好重出。"
      >
        <Segmented
          ariaLabel="我的主语言"
          value={model.primaryLang}
          onChange={(value) => model.pickPrimaryLang(value as 'auto' | 'python' | 'c' | 'java')}
          options={[
            { value: 'auto', label: '跟随课程' },
            { value: 'python', label: 'Python' },
            { value: 'c', label: 'C' },
            { value: 'java', label: 'Java' }
          ]}
        />
      </SettingsRow>
      {model.primaryLangMsg ? <SettingsNote>{model.primaryLangMsg}</SettingsNote> : null}
      <SettingsRow
        label="允许录屏与截图"
        desc="关闭时窗口带系统级采集排除（WDA_EXCLUDEFROMCAPTURE），录屏、截图里它不会出现，只会露出背后的桌面；要演示、录课或做自动化验收时打开。"
      >
        <Segmented
          ariaLabel="允许录屏与截图"
          value={model.allowScreenCapture ? 'on' : 'off'}
          onChange={(value) => model.pickAllowScreenCapture(value === 'on')}
          options={[
            { value: 'off', label: '不出现' },
            { value: 'on', label: '允许' }
          ]}
        />
      </SettingsRow>
      <SettingsRow
        label="线索推理"
        desc="未完成的推理任务统一使用合成台：两张线索合成一张新线索，带推演力与具体原因；已完成任务保留经典线索回看。"
      >
        <SettingsBadge tone="ok">合成台</SettingsBadge>
      </SettingsRow>
      <SettingsRow
        label="复习计划"
        desc="清空所有课程的复习计划、轮次、题目、作答与导图记录；清空后只有重新生成结构化笔记的课程才会再次进入。"
      >
        <div className="settings-danger">
          <button type="button" className="settings-danger-btn" onClick={model.clearReview}>
            清空复习计划
          </button>
          <span>需要二次确认</span>
        </div>
      </SettingsRow>
      {model.reviewMsg ? <SettingsNote>{model.reviewMsg}</SettingsNote> : null}
    </>
  );
}

export function AboutPanel({ model }: { model: SettingsModel }) {
  return (
    <>
      <SettingsPanelHead
        title="关于"
        desc="版本与当前连接状态。"
        badge={<SettingsBadge tone="idle">v{model.snapshot?.appVersion || '—'}</SettingsBadge>}
      />
      <div className="settings-about">
        <img src={brandUrl} alt="" draggable={false} />
        <div>
          <b>{BRAND}</b>
          <span>把网课收进一页笔记</span>
        </div>
      </div>
      <dl className="settings-kv">
        <dt>应用版本</dt>
        <dd>{model.snapshot?.appVersion || '—'}</dd>
        <dt>本地服务</dt>
        <dd>{model.snapshot?.coreConnected ? '已连接' : '未连接'}</dd>
        <dt>浏览器扩展</dt>
        <dd>
          {model.snapshot?.clients?.extension
            ? `已连接（${model.snapshot.extension?.version || '未知版本'}）`
            : '未连接'}
        </dd>
      </dl>
      <SettingsNote>
        所有课程与学习记录默认保存在本机；模型请求只发送当前对话所需的最小上下文。
      </SettingsNote>
    </>
  );
}
