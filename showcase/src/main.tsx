import React from 'react';
import ReactDOM from 'react-dom/client';
import './vendor/tokens.css';
import './vendor/overlay.css';
import './vendor/float.css';
import './stage.css';
import { App, type StageMode } from './App';
import { DURATIONS, type ModuleId } from './timeline';

const params = new URLSearchParams(window.location.search);
const moduleParam = params.get('module');
const moduleId: ModuleId = moduleParam === 'pet' || moduleParam === 'hero' ? moduleParam : 'floats';
const modeParam = params.get('mode');
const mode: StageMode = modeParam === 'transparent' || modeParam === 'flat' ? modeParam : 'full';
const capture = params.get('capture') === '1';
const initialT = Number(params.get('t') || '0');
const avatar = params.get('avatar') === 'planet' ? 'planet' : 'momo';

function Root() {
  const [current, setCurrent] = React.useState<ModuleId>(moduleId);
  const [currentMode, setCurrentMode] = React.useState<StageMode>(mode);
  React.useEffect(() => {
    document.title = `StudyMate 展示台 · ${current} · ${currentMode}`;
    if (capture) {
      window.__stageMeta = { module: current, mode: currentMode, duration: DURATIONS[current] };
    }
  }, [current, currentMode]);
  return (
    <App
      module={current}
      mode={currentMode}
      capture={capture}
      onModuleChange={setCurrent}
      avatar={avatar}
      initialT={initialT}
    />
  );
}

declare global {
  interface Window {
    __stageMeta?: { module: ModuleId; mode: StageMode; duration: number };
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Root />);

// 预览模式：把 1920×1080 的舞台等比缩放进窗口，方便直接看
if (!capture) {
  let stageEl: HTMLElement | null = null;
  const fit = () => {
    if (!stageEl) stageEl = document.querySelector('.stage');
    if (!stageEl) return;
    const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    const x = (window.innerWidth - 1920 * scale) / 2;
    const y = (window.innerHeight - 1080 * scale) / 2;
    stageEl.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    document.body.classList.add('fit');
  };
  window.addEventListener('resize', fit);
  const waitStage = () => {
    if (document.querySelector('.stage')) fit();
    else requestAnimationFrame(waitStage);
  };
  requestAnimationFrame(waitStage);
}

// 预热字体，避免首帧中文回退到占位字形
void document.fonts?.ready.then(() => {
  window.dispatchEvent(new Event('stage-fonts-ready'));
});
