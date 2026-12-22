import '@cc/ui/tokens.css';
import './styles/float.css';
import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import type { KnowledgePoint } from './env';
import { runSandDissolve } from './dissolve';
import { createParticleSystem, type ParticleSystem } from './particles';
import { isHttpUrl } from '@cc/shared/time';
import {
  DESKTOP_TIME_HINT,
  EXTENSION_OFF_HINT,
  courseTimeReliable,
  extensionConnected
} from './course/helpers';
import { formatTime, useSnapshot } from './use-snapshot';
import { FloatResizeGrip } from './float-resize-grip';

type Filter = 'all' | 'key' | 'question' | 'review';
type NoteKind = 'key' | 'question' | 'review';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'key', label: '重点' },
  { id: 'question', label: '疑问' },
  { id: 'review', label: '待复习' }
];

const KIND_LABEL: Record<NoteKind, string> = { key: '重点', question: '疑问', review: '待复习' };
const NOTE_DRAFT_KEY = 'studymate.float.note.draft';
const NOTE_FILTER_KEY = 'studymate.float.note.filter';
const NOTE_KIND_KEY = 'studymate.float.note.kind';

function readNoteStored(key: string) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function initialNoteFilter(): Filter {
  const stored = readNoteStored(NOTE_FILTER_KEY);
  return FILTERS.some((item) => item.id === stored) ? (stored as Filter) : 'all';
}

function initialNoteKind(): NoteKind {
  const stored = readNoteStored(NOTE_KIND_KEY);
  return stored === 'key' || stored === 'question' || stored === 'review' ? stored : 'key';
}

type Scrap = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  life: number;
  born: number;
};

const SCRAP_COLORS = ['#ffffff', '#f4fbf6', '#e8f6ec', '#c8e96b', '#9fd6b2', '#2f9e63'];

/** 删除笔记：卡片区域纸屑化。Canvas2D，30fps，reduced-motion 下不发射。 */
function spawnPaperScraps(host: HTMLDivElement, rect: DOMRect, duration = 1000) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.className = 'float-particle-canvas';
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  host.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  ctx.scale(dpr, dpr);
  const count = 120 + Math.round(Math.random() * 100);
  const scraps: Scrap[] = [];
  for (let i = 0; i < count; i += 1) {
    scraps.push({
      x: rect.left + Math.random() * rect.width,
      y: rect.top + Math.random() * rect.height,
      vx: (Math.random() - 0.5) * 90,
      vy: 30 + Math.random() * 90,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 9,
      w: 1.2 + Math.random() * 3,
      h: 2 + Math.random() * 5,
      color: SCRAP_COLORS[Math.floor(Math.random() * SCRAP_COLORS.length)],
      life: duration * (0.7 + Math.random() * 0.3),
      born: performance.now()
    });
  }
  let last = 0;
  let raf = 0;
  const draw = (now: number) => {
    if (now - last < 33) {
      raf = requestAnimationFrame(draw);
      return;
    }
    const dt = Math.min(40, now - (last || now)) / 1000;
    last = now;
    ctx.clearRect(0, 0, width, height);
    let alive = 0;
    for (const s of scraps) {
      const age = now - s.born;
      if (age > s.life) continue;
      alive += 1;
      s.vy += 180 * dt;
      s.vx *= 0.985;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.rot += s.vr * dt;
      const alpha = Math.max(0, 1 - age / s.life);
      ctx.save();
      ctx.globalAlpha = alpha * 0.92;
      ctx.translate(s.x, s.y);
      ctx.rotate(s.rot);
      ctx.fillStyle = s.color;
      ctx.fillRect(-s.w / 2, -s.h / 2, s.w, s.h);
      ctx.restore();
    }
    if (alive > 0) raf = requestAnimationFrame(draw);
    else canvas.remove();
  };
  raf = requestAnimationFrame(draw);
  window.setTimeout(() => {
    cancelAnimationFrame(raf);
    canvas.remove();
  }, duration + 120);
}

function FloatNote() {
  const snapshot = useSnapshot();
  const courseId =
    snapshot?.p1?.session?.courseId ?? snapshot?.p1?.course?.id ?? snapshot?.p2?.courseId ?? null;
  const [filter, setFilter] = useState<Filter>(() => initialNoteFilter());
  const [notes, setNotes] = useState<KnowledgePoint[]>([]);
  const [text, setText] = useState(() => readNoteStored(NOTE_DRAFT_KEY));
  const [kind, setKind] = useState<NoteKind>(() => initialNoteKind());
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState('');
  const [undo, setUndo] = useState<{ ids: number[]; text: string } | null>(null);
  const timeReliable = courseTimeReliable(snapshot?.p1?.course);
  const extensionOn = extensionConnected(snapshot);
  const courseUrl = isHttpUrl(snapshot?.p1?.course?.url) ? String(snapshot?.p1?.course?.url) : null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particleRef = useRef<ParticleSystem | null>(null);
  const undoTimer = useRef<number | null>(null);

  useEffect(() => {
    try {
      if (text) localStorage.setItem(NOTE_DRAFT_KEY, text);
      else localStorage.removeItem(NOTE_DRAFT_KEY);
    } catch {
      /* localStorage 不可用时只保留当前会话 */
    }
  }, [text]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTE_FILTER_KEY, filter);
    } catch {
      /* 忽略存储失败 */
    }
  }, [filter]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTE_KIND_KEY, kind);
    } catch {
      /* 忽略存储失败 */
    }
  }, [kind]);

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

  function closeWindow(event: React.MouseEvent<HTMLButtonElement>) {
    if (closing) return;
    setClosing(true);
    const rect = event.currentTarget.getBoundingClientRect();
    const canvas = canvasRef.current;
    const shell = rootRef.current;
    if (!canvas || !shell) {
      void window.cc.floatNoteClose();
      return;
    }
    void runSandDissolve({
      canvas,
      shell,
      onDone: () => {
        setClosing(false);
        void window.cc.floatNoteClose();
      },
      onFallback: () => {
        // 截图失败：回退到 20–32 点爆散后关闭
        particleRef.current?.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, {
          count: 24,
          speed: 150,
          life: 260
        });
        window.setTimeout(() => {
          setClosing(false);
          void window.cc.floatNoteClose();
        }, 260);
      }
    });
  }

  async function load() {
    if (!courseId) {
      setNotes([]);
      return;
    }
    try {
      const res = await window.cc.noteList({ courseId, filter });
      if (res?.ok && Array.isArray(res.notes)) setNotes(res.notes);
    } catch {
      setNotes([]);
    }
  }

  useEffect(() => {
    void load();
  }, [courseId, filter]);

  async function addNote() {
    const clean = text.trim();
    if (!clean || !courseId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.cc.noteAdd({
        courseId,
        text: clean,
        kind,
        atMs: Math.round(Number(snapshot?.page?.currentTime || 0) * 1000)
      });
      const saved = res as { id?: number; ok?: boolean; message?: string } | null;
      if (!saved || !saved.id) {
        setError(saved?.message || '保存失败');
        return;
      }
      setText('');
      await load();
    } catch (err) {
      setError(`保存失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function removeNote(note: KnowledgePoint, card: HTMLElement) {
    const rect = card.getBoundingClientRect();
    if (rootRef.current) spawnPaperScraps(rootRef.current, rect);
    setNotes((prev) => prev.filter((item) => item.id !== note.id));
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo({ ids: [note.id], text: '已删除 · 撤销' });
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
    try {
      const res = await window.cc.noteDelete({ ids: [note.id] });
      if (!res?.ok) {
        setError('删除失败，已恢复');
        await load();
      }
    } catch (err) {
      setError(`删除失败：${String(err)}`);
      await load();
    }
  }

  async function restore() {
    if (!undo) return;
    setUndo(null);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    await window.cc.noteRestore({ ids: undo.ids });
    await load();
  }

  function seek(note: KnowledgePoint) {
    if (!timeReliable || !extensionOn) return;
    void window.cc.command('page.seek.to', { timeMs: note.startMs });
  }

  function timecodeOf(note: KnowledgePoint) {
    return formatTime(Number(note.startMs || 0) / 1000);
  }

  /** 扩展不可用或桌面端估算时，退回复制时间码，并明确说明不能精确跳转 */
  async function copyTimecode(note: KnowledgePoint) {
    const timecode = timecodeOf(note);
    try {
      await navigator.clipboard.writeText(timecode);
      setHint(
        timeReliable
          ? `浏览器扩展未连接，已复制时间码 ${timecode}；精确跳转请打开原片核对。`
          : `已复制时间码 ${timecode}。${DESKTOP_TIME_HINT}`
      );
    } catch {
      setHint('复制失败，请检查剪贴板权限');
    }
  }

  async function openCoursePage() {
    if (!courseUrl) return;
    const res = await window.cc.openExternal(courseUrl);
    setHint(
      res?.ok
        ? `已打开课程页。${timeReliable ? EXTENSION_OFF_HINT : DESKTOP_TIME_HINT}`
        : res?.message || '打开课程页失败，可复制时间码后核对'
    );
  }

  return (
    <>
      <canvas ref={canvasRef} className="float-particle-canvas" aria-hidden="true" />
      <div
        className="float-shell float-note"
        ref={rootRef}
        data-ui-theme={snapshot?.ui?.backgroundTheme ?? 'basic'}
      >
        <header className="float-head">
          <div className="float-head-main">
            <span className="float-kicker">笔记本</span>
            <span className="float-sub">
              {snapshot?.p1?.course?.title || '还没有打开课程'}
            </span>
          </div>
          <button className="float-close" type="button" title="关闭" onClick={closeWindow}>
            ×
          </button>
        </header>

      <div className="float-filters" role="group" aria-label="笔记类型">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`float-chip ${filter === item.id ? 'is-on' : ''}`}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="float-note-list">
        {!courseId ? (
          <div className="float-empty">
            <span>先在 B 站打开课程。</span>
            <span>课程上下文出现后就能记笔记。</span>
          </div>
        ) : notes.length ? (
          notes.map((note) => (
            <article className="float-note-card" key={note.id}>
              <div className="float-note-top">
                {timeReliable && extensionOn ? (
                  <button className="float-time" type="button" title="跳转到这个时间" onClick={() => seek(note)}>
                    {timecodeOf(note)}
                  </button>
                ) : (
                  <span
                    className="float-time is-static"
                    title={timeReliable ? EXTENSION_OFF_HINT : DESKTOP_TIME_HINT}
                  >
                    {timecodeOf(note)}
                  </span>
                )}
                {!timeReliable ? (
                  <span className="float-estimate" title={DESKTOP_TIME_HINT}>
                    估算
                  </span>
                ) : null}
                {!timeReliable || !extensionOn ? (
                  <>
                    <button
                      className="float-time-action"
                      type="button"
                      title="复制时间码"
                      onClick={() => void copyTimecode(note)}
                    >
                      复制时间码
                    </button>
                    {courseUrl ? (
                      <button
                        className="float-time-action"
                        type="button"
                        title="打开课程页"
                        onClick={() => void openCoursePage()}
                      >
                        打开课程页
                      </button>
                    ) : null}
                  </>
                ) : null}
                <span className={`float-kind is-${note.noteKind || 'key'}`}>
                  {KIND_LABEL[(note.noteKind as NoteKind) || 'key']}
                </span>
                <button
                  className="float-note-del"
                  type="button"
                  title="删除"
                  onClick={(event) => void removeNote(note, event.currentTarget.closest('article') as HTMLElement)}
                >
                  ×
                </button>
              </div>
              <p className="float-note-text">{note.summary || note.points?.[0] || note.title}</p>
            </article>
          ))
        ) : (
          <div className="float-empty">
            <span>{filter === 'all' ? '还没有笔记。' : '这个分类下还没有笔记。'}</span>
            <span>记一句重点，会自动进资料包和对话检索。</span>
          </div>
        )}
      </div>

      {hint ? (
        <div className="float-hint" role="status">
          <span>{hint}</span>
          <button type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setHint('')}>
            ×
          </button>
        </div>
      ) : null}

      <footer className="float-compose is-note">
        <textarea
          value={text}
          rows={2}
          maxLength={500}
          placeholder="记一句重点，Ctrl+Enter 保存"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void addNote();
            }
          }}
        />
        <div className="float-note-actions">
          <div className="float-kind-seg" role="group" aria-label="笔记类型">
            {(['key', 'question', 'review'] as NoteKind[]).map((item) => (
              <button
                key={item}
                type="button"
                className={kind === item ? 'is-on' : ''}
                onClick={() => setKind(item)}
              >
                {KIND_LABEL[item]}
              </button>
            ))}
          </div>
          <button className="float-send" type="button" disabled={!text.trim() || busy} onClick={() => void addNote()}>
            {busy ? '保存中' : '保存'}
          </button>
        </div>
        {error ? <div className="float-error">{error}</div> : null}
      </footer>

      {undo ? (
        <div className="float-undo">
          <span>{undo.text}</span>
          <button type="button" onClick={() => void restore()}>
            撤销
          </button>
        </div>
      ) : null}
      <FloatResizeGrip kind="note" />
      </div>
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FloatNote />
  </React.StrictMode>
);
