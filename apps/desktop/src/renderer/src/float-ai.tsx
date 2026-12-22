import '@cc/ui/tokens.css';
import './styles/float.css';
import './styles/ai-mark.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import type { ChatMessage } from './env';
import { runSandDissolve } from './dissolve';
import { displayAnswer } from './course/helpers';
import { Markdown } from './markdown';
import { createParticleSystem, type ParticleSystem } from './particles';
import { useSnapshot } from './use-snapshot';
import { AiChatMark, type AiMarkVariant } from './ai-chat-mark';
import { FloatResizeGrip } from './float-resize-grip';

const AI_DRAFT_KEY = 'studymate.float.ai.draft';

function readAiDraft() {
  try {
    return localStorage.getItem(AI_DRAFT_KEY) || '';
  } catch {
    return '';
  }
}

function courseOf(snapshot: ReturnType<typeof useSnapshot>) {
  return (
    snapshot?.p1?.session?.courseId ??
    snapshot?.p1?.course?.id ??
    snapshot?.p2?.courseId ??
    null
  );
}

function FloatAi() {
  const snapshot = useSnapshot();
  const [threadId, setThreadId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState(() => readAiDraft());
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const particleRef = useRef<ParticleSystem | null>(null);
  const autoThread = snapshot?.windows?.aiThreadId ?? null;

  const courseId = courseOf(snapshot);
  const theme = snapshot?.pet?.molingTheme === 'pond' ? 'pond' : 'moon';
  const uiTheme = snapshot?.ui?.backgroundTheme ?? 'basic';
  const markVariant: AiMarkVariant =
    uiTheme === 'white'
      ? 'porcelain'
      : uiTheme === 'lotus'
        ? 'celadon'
        : uiTheme === 'moon'
          ? 'obsidian'
          : 'graphite';
  const streamState = snapshot?.chat?.streaming || null;
  // done/error 一律视为已结束：停止按钮只在真正流式期间出现
  const live =
    snapshot?.coreConnected &&
    streamState &&
    !streamState.done &&
    streamState.error == null &&
    threadId != null &&
    streamState.threadId === threadId
      ? streamState
      : null;

  useEffect(() => {
    try {
      if (text) localStorage.setItem(AI_DRAFT_KEY, text);
      else localStorage.removeItem(AI_DRAFT_KEY);
    } catch {
      /* localStorage 不可用时只保留当前会话 */
    }
  }, [text]);

  // 窗口隐藏期间暂停浮窗内的 CSS 动画，避免后台继续重合成
  useEffect(() => {
    const sync = () => document.documentElement.classList.toggle('is-window-hidden', document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      document.documentElement.classList.remove('is-window-hidden');
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sys = createParticleSystem(canvas);
    particleRef.current = sys;
    const onResize = () => sys.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      sys.dispose();
      particleRef.current = null;
    };
  }, []);

  function backToPanel(event: React.MouseEvent<HTMLButtonElement>) {
    if (closing) return;
    setClosing(true);
    const rect = event.currentTarget.getBoundingClientRect();
    const canvas = canvasRef.current;
    const shell = shellRef.current;
    // 先把重点面板垫在下面，AI 保持在上层碎散；碎散结束再隐藏 AI
    void window.cc.floatAiBack();
    if (!canvas || !shell) {
      void window.cc.floatAiClose();
      return;
    }
    void runSandDissolve({
      canvas,
      shell,
      onDone: () => {
        setClosing(false);
        void window.cc.floatAiClose();
      },
      onFallback: () => {
        particleRef.current?.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, {
          count: 24,
          speed: 150,
          life: 260
        });
        window.setTimeout(() => {
          setClosing(false);
          void window.cc.floatAiClose();
        }, 260);
      }
    });
  }

  function closeWindow(event: React.MouseEvent<HTMLButtonElement>) {
    if (closing) return;
    setClosing(true);
    const rect = event.currentTarget.getBoundingClientRect();
    const canvas = canvasRef.current;
    const shell = shellRef.current;
    if (!canvas || !shell) {
      void window.cc.floatAiClose();
      return;
    }
    void runSandDissolve({
      canvas,
      shell,
      onDone: () => {
        setClosing(false);
        void window.cc.floatAiClose();
      },
      onFallback: () => {
        particleRef.current?.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, {
          count: 26,
          speed: 160,
          life: 260
        });
        window.setTimeout(() => {
          setClosing(false);
          void window.cc.floatAiClose();
        }, 260);
      }
    });
  }

  // 主进程内存里的句柄优先；首次显示时同步一次
  useEffect(() => {
    if (autoThread && autoThread !== threadId) setThreadId(autoThread);
  }, [autoThread]);

  async function refresh(id: number) {
    try {
      const res = await window.cc.chatMessages({ threadId: id, limit: 200 });
      if (res?.ok && Array.isArray(res.messages)) setMessages(res.messages);
    } catch {
      /* 读取失败保留当前消息 */
    }
  }

  useEffect(() => {
    if (threadId != null) void refresh(threadId);
  }, [threadId]);

  // 窗口从隐藏恢复到可见时刷新当前线程（工作台可能改过同一条会话）
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && threadId != null) void refresh(threadId);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [threadId]);

  // 流式结束：用落库消息校准，避免增量拼接与实际存储不一致
  const wasStreaming = useRef(false);
  useEffect(() => {
    if (wasStreaming.current && !live && threadId != null) void refresh(threadId);
    wasStreaming.current = Boolean(live);
  }, [live, threadId]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, live?.text]);

  async function send() {
    const question = text.trim();
    if (!question || sending || live) return;
    setSending(true);
    setError(null);
    const useThread = threadId;
    const optimistic: ChatMessage = {
      id: -Date.now(),
      threadId: useThread ?? -1,
      role: 'user',
      content: question,
      createdAt: Date.now()
    } as ChatMessage;
    setMessages((prev) => [...prev, optimistic]);
    setText('');
    try {
      const payload = {
        courseId,
        message: question,
        threadId: useThread,
        freshThread: useThread == null,
        threadSource: 'float' as const
      };
      let res = await window.cc.chatSend(payload);
      if (!res?.ok && res?.error?.code === 'NO_THREAD' && useThread != null) {
        // 工作台删掉了这条会话：自动新开一段，不打断用户
        setThreadId(null);
        res = await window.cc.chatSend({ ...payload, threadId: null, freshThread: true });
      }
      if (!res?.ok) {
        setError(res?.error?.message || '发送失败');
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
        setText(question);
        return;
      }
      if (res.thread?.id) setThreadId(Number(res.thread.id));
    } catch (err) {
      setError(`发送失败：${String(err)}`);
      setText(question);
    } finally {
      setSending(false);
    }
  }

  const list = useMemo(() => messages.filter((m) => m.role !== 'system'), [messages]);

  return (
    <>
      <canvas ref={canvasRef} className="float-particle-canvas" aria-hidden="true" />
      <div className="float-shell float-ai" ref={shellRef} data-theme={theme} data-ui-theme={uiTheme}>
        <header className="float-head">
        <div className="float-head-id">
          <span className="float-head-avatar" aria-hidden="true">
            <AiChatMark variant={markVariant} />
          </span>
          <div className="float-head-main">
            <span className="float-kicker">AI 对话</span>
            <span className="float-sub">{snapshot?.p1?.course?.title || '随时提问，记录会留档到工作台'}</span>
          </div>
        </div>
        <div className="float-head-actions">
          <button className="float-back" type="button" title="返回重点笔记面板" onClick={backToPanel}>
            ← 重点
          </button>
          <button className="float-close" type="button" title="关闭" onClick={closeWindow}>
            ×
          </button>
        </div>
      </header>

      <div className="float-msg-list" ref={listRef}>
        {!list.length && !live ? (
          <div className="float-empty">
            <span className="float-empty-avatar" aria-hidden="true">
              <AiChatMark variant={markVariant} />
            </span>
            <span>有问题直接问。</span>
            <span>内容会同步到工作台的 AI 问答记录。</span>
          </div>
        ) : null}
        {list.map((message) => (
          <div key={message.id} className={`float-msg is-${message.role}`}>
            {message.role === 'assistant' ? (
              <span className="float-avatar is-pet" title="AI 对话">
                <AiChatMark variant={markVariant} />
              </span>
            ) : null}
            <div className="float-bubble">
              {message.role === 'assistant' ? (
                <Markdown source={displayAnswer(message.content, message.timeReliable)} />
              ) : (
                message.content
              )}
            </div>
            {message.role === 'user' ? (
              <span className="float-avatar is-user" title="我">
                我
              </span>
            ) : null}
          </div>
        ))}
        {live ? (
          <div className="float-msg is-assistant">
            <span className="float-avatar is-pet" title="AI 对话">
              <AiChatMark variant={markVariant} />
            </span>
            <div className="float-bubble">
              <Markdown source={displayAnswer(live.text || '…', live.timeReliable)} />
            </div>
          </div>
        ) : null}
        {error ? <div className="float-error">{error}</div> : null}
      </div>

      <footer className="float-compose">
        <textarea
          ref={inputRef}
          value={text}
          rows={2}
          placeholder="输入问题，Enter 发送"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        {live ? (
          <button
            className="float-send is-stop"
            type="button"
            onClick={() => void window.cc.chatCancel(live.requestId)}
          >
            停止
          </button>
        ) : (
          <button
            className="float-send"
            type="button"
            disabled={!text.trim() || sending}
            onClick={() => void send()}
          >
            {sending ? '发送中' : '发送'}
          </button>
        )}
      </footer>
      <FloatResizeGrip kind="ai" />
      </div>
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FloatAi />
  </React.StrictMode>
);
