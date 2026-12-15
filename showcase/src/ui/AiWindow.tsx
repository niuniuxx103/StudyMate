import React from 'react';
import avatarQ from '../assets/momo/avatar-q-256.png';
import { AI_QUESTION, COURSE_TITLE, type AiState } from '../timeline';

/** 只覆盖本展示用到的行内语法：**粗体** 与数字列表 / 短横线列表 */
function MarkdownLite({ source }: { source: string }) {
  const blocks = source.split('\n\n').filter((b) => b.trim().length > 0);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split('\n').filter((l) => l.trim().length > 0);
        const isList = lines.every((l) => /^\s*([-·]|\d+\.)\s+/.test(l));
        if (isList) {
          return (
            <ul key={i}>
              {lines.map((line, j) => (
                <li key={j}>{inline(line.replace(/^\s*([-·]|\d+\.)\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        return <p key={i}>{inline(block.replace(/\n/g, ' '))}</p>;
      })}
    </>
  );
}

function inline(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <React.Fragment key={i}>{part}</React.Fragment>
  );
}

/**
 * AI 对话悬浮窗：结构与 float-ai.tsx 一致（头像、返回重点、流式气泡、停止/发送切换）。
 */
export function AiWindow({ state, t }: { state: AiState; t: number }) {
  if (state.alpha <= 0.001) return null;
  const hasMessages = state.messages.length > 0;
  const partial = state.streaming ? state.streaming.text.slice(0, state.streaming.typed) : '';
  const showTyping = state.typingQuestion > 0 && !hasMessages;
  const caret = Math.sin((t / 1000) * 7.5) > -0.1;
  return (
    <div
      className="float-shell float-ai"
      data-theme="moon"
      style={{
        animation: 'none',
        opacity: Math.min(1, state.alpha * 1.1),
        transform: `scale(${0.965 + 0.035 * state.open}) translateY(${(1 - state.open) * 14}px)`
      }}
    >
      <header className="float-head">
        <div className="float-head-id">
          <img className="float-head-avatar" src={avatarQ} alt="StudyMate" draggable={false} />
          <div className="float-head-main">
            <span className="float-kicker">AI 对话</span>
            <span className="float-sub">{COURSE_TITLE}</span>
          </div>
        </div>
        <div className="float-head-actions">
          <button className="float-back" type="button" title="返回重点笔记面板">
            ← 重点
          </button>
          <button className="float-close" type="button" title="关闭">
            ×
          </button>
        </div>
      </header>

      <div className="float-msg-list">
        {!hasMessages && !state.streaming ? (
          <div className="float-empty">
            <img className="float-empty-avatar" src={avatarQ} alt="StudyMate" draggable={false} />
            <span>{showTyping ? AI_QUESTION.slice(0, state.typingQuestion) : '有问题直接问。'}</span>
            <span>内容会同步到工作台的 AI 问答记录。</span>
          </div>
        ) : null}

        {state.messages.map((message, i) => (
          <div key={i} className={`float-msg is-${message.role}`}>
            {message.role === 'assistant' ? (
              <span className="float-avatar is-pet" title="墨墨">
                <img src={avatarQ} alt="墨墨" draggable={false} />
              </span>
            ) : null}
            <div className="float-bubble">
              {message.role === 'assistant' ? (
                message.text.slice(0, message.typed).length > 0 ? (
                  state.streaming ? (
                    // 流式过程中按纯文本走，避免半截 Markdown（列表/加粗）闪成错行
                    <span style={{ whiteSpace: 'pre-wrap' }}>
                      {message.text.slice(0, message.typed).replace(/\*\*/g, '')}
                      {caret ? <span className="cc-caret" /> : null}
                    </span>
                  ) : (
                    <MarkdownLite source={message.text} />
                  )
                ) : (
                  <span className="cc-caret" />
                )
              ) : (
                message.text
              )}
            </div>
            {message.role === 'user' ? (
              <span className="float-avatar is-user" title="我">
                我
              </span>
            ) : null}
          </div>
        ))}
      </div>

      <footer className="float-compose">
        <textarea rows={2} readOnly value={state.stopMode ? '' : ''} placeholder="输入问题，Enter 发送" />
        {state.stopMode ? (
          <button className="float-send is-stop" type="button">
            停止
          </button>
        ) : (
          <button className="float-send" type="button">
            发送
          </button>
        )}
      </footer>
    </div>
  );
}
