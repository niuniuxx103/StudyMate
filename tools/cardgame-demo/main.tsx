import '@cc/ui/tokens.css';
import '@renderer/styles/cardgame.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { CardGameStage } from '@renderer/review/cardgame/CardGameStage';
import { createDemoBridge } from './mock';
import { Gallery } from './gallery';
import { StyleLab } from './style-lab';
import { MaterialLab } from './material-lab';
import { DesignLab } from './design-lab';
import { RefLab } from './ref-lab';
import { CraftLab } from './craft-lab';
import { RoundFlow } from './roundflow';
import { createRoundBridge } from './roundflow';
import './demo.css';

declare global {
  interface Window {
    __cgPause?: boolean;
    __cgResume?: () => void;
  }
}

// 评审截图用慢放：只放慢定时器与 Web Animations，不改生产代码。
const slow = Number(new URLSearchParams(location.search).get('slow') || '1') || 1;
if (slow > 1) {
  // 评审截图用：暂停 JS 定时器 / rAF / CSS 动画，截图编码期间状态不会继续推进。
  const pendingTimers: Array<() => void> = [];
  const pendingRaf: Array<() => void> = [];
  const rawTimeout = window.setTimeout.bind(window);
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
    rawTimeout(() => {
      if (window.__cgPause) {
        pendingTimers.push(() => {
          if (typeof handler === 'function') handler(...args);
        });
        return;
      }
      if (typeof handler === 'function') handler(...args);
    }, Number(timeout || 0) * slow)) as typeof window.setTimeout;
  const rawRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    rawRaf((time) => {
      if (window.__cgPause) {
        pendingRaf.push(() => callback(time));
        return;
      }
      callback(time);
    })) as typeof window.requestAnimationFrame;
  window.__cgResume = () => {
    window.__cgPause = false;
    pendingTimers.splice(0).forEach((fn) => fn());
    pendingRaf.splice(0).forEach((fn) => fn());
  };
  const rawAnimate = Element.prototype.animate;
  Element.prototype.animate = function patchedAnimate(keyframes, options) {
    if (typeof options === 'number') {
      return rawAnimate.call(this, keyframes, options * slow);
    }
    const next = { ...(options || {}) };
    next.duration = Number(next.duration || 0) * slow;
    next.delay = Number(next.delay || 0) * slow;
    return rawAnimate.call(this, keyframes, next);
  } as typeof Element.prototype.animate;
}

const params = new URLSearchParams(location.search);
// 收口链路复现台：两轮 + 空台面回传，用来演「本轮结果 / 下一轮 / 返回复习」。
const roundflow = params.has('roundflow');

const bridge = roundflow ? createRoundBridge() : createDemoBridge();
// 评审演示只实现卡牌工坊用到的 window.cc 方法；生产仍走 preload → RPC。
(window as unknown as { cc: unknown }).cc = bridge;
const board = createDemoBridge().__board();

const deskParam = params.get('desk');
if (deskParam === 'wood' || deskParam === 'stone') {
  try {
    localStorage.setItem('studymate.cardgame.desk', deskParam);
  } catch {
    /* 演示环境允许禁用存储 */
  }
}
const gallery = params.has('gallery');
const lab = params.has('lab');
const design = params.has('design');
const mat = params.has('mat');
const ref = params.has('ref');
const craft = params.has('craft');
// 玩法速览在演示页默认不出（截图链路要看到台面本身），加 ?intro=1 才演一次。
const intro = params.get('intro') === '1';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {craft ? (
      <CraftLab />
    ) : roundflow ? (
      <RoundFlow bridge={bridge as ReturnType<typeof createRoundBridge>} />
    ) : ref ? (
      <RefLab />
    ) : mat ? (
      <MaterialLab />
    ) : design ? (
      <DesignLab />
    ) : lab ? (
      <StyleLab />
    ) : gallery ? (
      <Gallery />
    ) : (
      <div className="demo-shell">
        <CardGameStage
          taskId={1}
          initial={board}
          intro={intro}
          onDone={(message) => {
            const chip = document.createElement('div');
            chip.className = 'demo-done';
            chip.textContent = message;
            document.body.appendChild(chip);
            setTimeout(() => chip.remove(), 2600);
          }}
        />
      </div>
    )}
  </React.StrictMode>
);
