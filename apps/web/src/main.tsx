import '@cc/ui/tokens.css';
import '@renderer/styles/app.css';
import '@renderer/styles/pond-skin.css';
import '@renderer/styles/basic-skin.css';
import '@renderer/styles/course.css';
import '@renderer/styles/settings.css';
import '@renderer/styles/inference.css';
import './web.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { App } from '@renderer/app';
import { installBridge } from './bridge';
import { mountComposerStatus } from './composer-status';
import { MomoDock } from './momo-dock';

/** 先装 window.cc，再挂载渲染层（组件在 effect 里立刻会调 bootstrap）。 */
installBridge();
/** 字幕覆盖提示收进问答卡内部（桌面端那条通栏提示在浏览器里会压住卡片上沿）。 */
mountComposerStatus();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <App />
      <MomoDock />
      <a className="web-home-link" href="../" title="返回 StudyMate 官网">
        ← 官网首页
      </a>
    </HashRouter>
  </React.StrictMode>
);

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    window.cc?.uiReady();
  });
});
