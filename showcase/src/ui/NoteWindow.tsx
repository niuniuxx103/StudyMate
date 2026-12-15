import React from 'react';
import { COURSE_TITLE, type NoteFilter, type NoteState } from '../timeline';

const FILTERS: Array<{ id: NoteFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'key', label: '重点' },
  { id: 'question', label: '疑问' },
  { id: 'review', label: '待复习' }
];

const KIND_LABEL: Record<string, string> = { key: '重点', question: '疑问', review: '待复习' };

/**
 * 笔记本悬浮窗：结构 / class / 文案与 float-note.tsx 一致，样式复用 float.css。
 * 与产品一致：顶部拖动条、筛选 chip、卡片列表、底部输入区、删除后的撤销条。
 */
export function NoteWindow({
  state,
  firstCardRef
}: {
  state: NoteState;
  firstCardRef?: React.Ref<HTMLElement>;
}) {
  if (state.alpha <= 0.001) return null;
  return (
    <div
      className="float-shell float-note"
      style={{
        animation: 'none',
        opacity: Math.min(1, state.alpha * 1.1),
        transform: `scale(${0.965 + 0.035 * state.open}) translateY(${(1 - state.open) * 14}px)`
      }}
    >
      <header className="float-head">
        <div className="float-head-main">
          <span className="float-kicker">笔记本</span>
          <span className="float-sub">{COURSE_TITLE}</span>
        </div>
        <button className="float-close" type="button" title="关闭">
          ×
        </button>
      </header>

      <div className="float-filters" role="group" aria-label="笔记类型">
        {FILTERS.map((item) => (
          <button key={item.id} type="button" className={`float-chip ${state.filter === item.id ? 'is-on' : ''}`}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="float-note-list">
        {state.notes.map((note, index) => {
          const isNew = state.added?.id === note.id;
          return (
            <article
              className="float-note-card"
              key={note.id}
              ref={index === 0 ? firstCardRef : undefined}
              style={
                isNew
                  ? {
                      borderColor: 'rgba(240, 201, 143, 0.45)',
                      boxShadow: '0 0 0 1px rgba(240, 201, 143, 0.18)',
                      transform: 'translateY(0)'
                    }
                  : undefined
              }
            >
              <div className="float-note-top">
                <button className="float-time" type="button" title="跳转到这个时间">
                  {note.time}
                </button>
                <span className={`float-kind is-${note.kind}`}>{KIND_LABEL[note.kind]}</span>
                <button className="float-note-del" type="button" title="删除">
                  ×
                </button>
              </div>
              <p className="float-note-text">{note.text}</p>
            </article>
          );
        })}
        {state.notes.length === 0 ? (
          <div className="float-empty">
            <span>这个分类下还没有笔记。</span>
            <span>记一句重点，会自动进资料包和对话检索。</span>
          </div>
        ) : null}
      </div>

      <footer className="float-compose is-note">
        <textarea rows={2} maxLength={500} readOnly value={state.compose} placeholder="记一句重点，Ctrl+Enter 保存" />
        <div className="float-note-actions">
          <div className="float-kind-seg" role="group" aria-label="笔记类型">
            {(['key', 'question', 'review'] as const).map((item) => (
              <button key={item} type="button" className={item === 'review' ? 'is-on' : ''}>
                {KIND_LABEL[item]}
              </button>
            ))}
          </div>
          <button
            className="float-send"
            type="button"
            style={{ opacity: state.saving ? 0.7 : 1 }}
          >
            {state.saving ? '保存中' : '保存'}
          </button>
        </div>
      </footer>

      {state.undo ? (
        <div className="float-undo" style={{ opacity: state.undo.alpha }}>
          <span>{state.undo.text}</span>
          <button type="button">撤销</button>
        </div>
      ) : null}
    </div>
  );
}
