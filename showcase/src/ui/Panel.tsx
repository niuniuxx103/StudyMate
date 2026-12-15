import React from 'react';
import { COURSE_TITLE, PANEL_KPS, type PanelState } from '../timeline';

/**
 * 课程重点面板：HTML 结构与 class 与 apps/desktop 的 overlay.tsx 一致，
 * 样式直接复用仓库里的 overlay.css（vendor/overlay.css），只把数据换成脚本数据。
 */
export function Panel({ state }: { state: PanelState }) {
  const visible = state.alpha > 0.001;
  if (!visible) return null;
  const revealed = state.revealed;
  return (
    <div
      className="pet-canvas is-moling side-right is-expanded"
      style={{ position: 'absolute', inset: 0, width: 550, height: 448 }}
    >
      <aside
        className="pet-panel cc-hit"
        aria-label="课程重点"
        style={{
          animation: 'none',
          opacity: Math.min(1, state.alpha * 1.15),
          transform: `translateX(${(1 - state.open) * -26}px) scale(${0.985 + 0.015 * state.open})`
        }}
      >
        <header className="pet-panel-head">
          <div className="pet-panel-title">
            <span className="pet-panel-kicker">课程重点</span>
            <strong title={COURSE_TITLE}>{COURSE_TITLE}</strong>
          </div>
          <button className="pet-icon-btn" type="button" aria-label="收起面板">
            ×
          </button>
        </header>

        <div className="pet-panel-meta">
          <span>课件 12 页</span>
          <span>字幕 86 段</span>
          <span>12:34 / 45:00</span>
          <span className="pet-source-tag">手动开启</span>
          <button className="pet-mode-tag" type="button">
            说话：文静
          </button>
        </div>

        {state.sessionMsg ? <div className="pet-panel-msg">{state.sessionMsg}</div> : null}

        <div className="pet-panel-list">
          <div className="pet-list-label">最近记下的</div>
          {PANEL_KPS.map((kp, index) => {
            const k = Math.max(0, Math.min(1, revealed - index));
            if (k <= 0) return null;
            const focus = state.focusId === kp.id;
            return (
              <div
                className={`pet-kp ${focus ? 'is-focus' : ''}`}
                key={kp.id}
                style={{
                  opacity: k,
                  transform: `translateY(${(1 - k) * 10}px)`,
                  borderColor: focus ? 'rgba(240, 201, 143, 0.52)' : undefined,
                  boxShadow: focus ? '0 0 0 2px rgba(240, 201, 143, 0.12)' : undefined
                }}
              >
                <div className="pet-kp-head">
                  <span className="pet-kp-time">{kp.time}</span>
                  <span className="pet-kp-title">{kp.title}</span>
                </div>
                {kp.points.map((point, i) => (
                  <p key={i}>{point}</p>
                ))}
              </div>
            );
          })}
        </div>

        <footer className="pet-panel-foot is-grid">
          <button className="pet-btn pet-entry" type="button">
            笔记本
          </button>
          <button className="pet-btn pet-entry" type="button">
            AI 对话
          </button>
          <button
            className="pet-btn pet-btn-primary"
            type="button"
            style={{ filter: state.pressAt > 0 ? 'brightness(1.12)' : undefined }}
          >
            {state.session === 'running' ? '结束伴学' : '开始伴学'}
          </button>
          <button className="pet-btn" type="button">
            工作台
          </button>
        </footer>
      </aside>
    </div>
  );
}
