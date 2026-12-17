import '@cc/ui/tokens.css';
import '@renderer/styles/cardgame.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { CardGameStage } from '@renderer/review/cardgame/CardGameStage';
import { createDemoBridge } from './mock';
import { Gallery } from './gallery';
import './demo.css';

// 评审截图用慢放：只放慢定时器与 Web Animations，不改生产代码。
const slow = Number(new URLSearchParams(location.search).get('slow') || '1') || 1;
if (slow > 1) {
  const rawTimeout = window.setTimeout.bind(window);
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
    rawTimeout(handler, Number(timeout || 0) * slow, ...args)) as typeof window.setTimeout;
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

const bridge = createDemoBridge();
// 评审演示只实现卡牌工坊用到的 window.cc 方法；生产仍走 preload → RPC。
(window as unknown as { cc: unknown }).cc = bridge;
const board = bridge.__board();

const gallery = new URLSearchParams(location.search).has('gallery');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {gallery ? (
      <Gallery />
    ) : (
      <div className="demo-shell">
        <CardGameStage
          taskId={1}
          initial={board}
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
