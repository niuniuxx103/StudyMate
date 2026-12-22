import '@cc/ui/tokens.css';
import './shaders/community.css';
import './styles/app.css';
import './styles/pond-skin.css';
import './styles/basic-skin.css';
import './styles/white-skin.css';
import './styles/course.css';
import './styles/settings.css';
import './styles/cardgame.css';
import './styles/threeui-buttons.css';
import './styles/threeui-buttons-white.css';
import './styles/threeui-nav-buttons.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { App } from './app';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>
);

// 壳层首帧（React 挂载 + 布局绘制完成）后通知主进程，用于结束开场动画。
// 只等壳层，不等课程/快照/网络数据。
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    if (window.cc && typeof window.cc.uiReady === 'function') window.cc.uiReady();
  });
});
