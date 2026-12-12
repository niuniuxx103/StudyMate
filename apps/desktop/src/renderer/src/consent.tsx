import '@cc/ui/tokens.css';
import './styles/consent.css';
import { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import momoUrl from '../../../resources/brand/momo/avatar-q-256.png';
import type { Snapshot } from './env';
import { BRAND } from '../../shared/brand';

type Action = 'allow' | 'deny' | 'mute';

const DEMO = new URLSearchParams(window.location.search).get('demo') === '1';

/** 预览用固定样本，不连课程库；结构与真实 scene 一致 */
const DEMO_SCENE = {
  title: '数据结构与算法 · 第3讲 栈与队列',
  confidence: 0.92,
  signals: ['命中知识区', '长时长', '满屏播放'],
  reason: '命中课程特征「数据结构」'
};

/** 页面标题常带“_哔哩哔哩_bilibili”后缀，弹窗只展示课程名 */
function displayTitle(raw: string) {
  const text = String(raw || '').trim();
  const cleaned = text
    .replace(/[_\-—|\s]*哔哩哔哩[_\-—|\s]*bilibili.*$/i, '')
    .replace(/[_\-—|\s]*bilibili.*$/i, '')
    .trim();
  return cleaned || text;
}

function Consent() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (DEMO) return;
    let alive = true;
    void window.cc.bootstrap().then((value) => {
      if (alive) setSnapshot(value);
    });
    const off = window.cc.onState((value) => {
      if (alive) setSnapshot(value);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  // 窗口复用：每次重新显示都复位 busy/error，避免第二次弹出时按钮仍显示“开启中…”
  useEffect(() => {
    if (DEMO) return;
    const off = window.cc.onConsentReset(() => {
      setBusy(null);
      setError(null);
      void window.cc.bootstrap().then((value) => setSnapshot(value));
    });
    return off;
  }, []);

  async function act(action: Action) {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      if (!DEMO) {
        const res = await window.cc.consent(action);
        const err = res?.result?.error || res?.error;
        if (err) {
          setError(err.message || '操作失败，请稍后再试');
          setBusy(null);
          return;
        }
      }
      // 成功路径同样先复位，再关闭窗口；即使隐藏时未收到 reset 也不会把 loading 态带到下一次
      setBusy(null);
      window.cc.petCloseConsent();
    } catch (err) {
      setError(`操作失败：${String(err)}`);
      setBusy(null);
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void act('allow');
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        void act('deny');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const scene = snapshot?.p1?.scene;
  const title = displayTitle(
    DEMO ? DEMO_SCENE.title : scene?.title || snapshot?.p1?.course?.title || '当前页面'
  );
  const confidence = DEMO ? DEMO_SCENE.confidence : Number(scene?.confidence || 0);
  const signals = (DEMO ? DEMO_SCENE.signals : scene?.signals || []).slice(0, 2);
  const reason = DEMO ? DEMO_SCENE.reason : scene?.reason || '';
  const heading = scene?.verdict === 'course_weak' ? '可能是课程' : '检测到课程';

  return (
    <section className="cc-consent" role="dialog" aria-label="是否开始伴学">
      <header className="cc-consent__head">
        <span className="cc-consent__avatar">
          <img src={momoUrl} alt="" draggable={false} />
        </span>
        <div className="cc-consent__heading">
          <span className="cc-consent__kicker">{BRAND} · 伴学询问</span>
          <strong>{heading}</strong>
        </div>
        <button
          className="cc-consent__close"
          type="button"
          aria-label="暂不开启"
          title="暂不（Esc）"
          disabled={Boolean(busy)}
          onClick={() => void act('deny')}
        >
          ×
        </button>
      </header>

      <div className="cc-consent__body">
        <p className="cc-consent__course" title={title}>
          {title}
        </p>
        <div className="cc-consent__meta">
          <span className="cc-chip cc-chip--conf">置信度 {Math.round(confidence * 100)}%</span>
          {signals.map((signal) => (
            <span className="cc-chip" key={signal}>
              {signal}
            </span>
          ))}
          <span className="cc-chip cc-chip--local">本机处理</span>
          {DEMO ? <span className="cc-chip cc-chip--demo">演示</span> : null}
        </div>
        <p className="cc-consent__why">{reason ? `判定依据：${reason}` : '按标题、时长与分区综合判定'}</p>
        <p className="cc-consent__desc">
          开启后记录课件页与字幕，用来生成重点和资料包；不上传视频，随时可以暂停。
        </p>
        {error ? <p className="cc-consent__error">{error}</p> : null}
      </div>

      <footer className="cc-consent__actions">
        <button
          className="cc-btn cc-btn--primary"
          type="button"
          title="开启伴学（Enter）"
          disabled={Boolean(busy)}
          onClick={() => void act('allow')}
        >
          {busy === 'allow' ? '开启中…' : '开启伴学'}
        </button>
        <button
          className="cc-btn"
          type="button"
          title="暂不（Esc）"
          disabled={Boolean(busy)}
          onClick={() => void act('deny')}
        >
          暂不
        </button>
        <button
          className="cc-btn cc-btn--ghost"
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void act('mute')}
        >
          本次不再询问
        </button>
      </footer>
    </section>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Consent />);
