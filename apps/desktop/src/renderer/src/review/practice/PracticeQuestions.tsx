import { useMemo, useRef, useState, type KeyboardEvent } from 'react';

/** 专项练习：代码补全与步骤排序。渲染层只消费后端下发的 payload，不判分、不改答案。 */

export type CodeClozeBlank = {
  index: number;
  hint?: string;
  line: number;
  kind?: string;
};

export type CodeClozePayload = {
  instruction?: string;
  template: string;
  lang?: string;
  source?: string;
  sourceLabel?: string;
  blanks: CodeClozeBlank[];
  blankCount: number;
};

export type StepOrderItem = {
  id: string;
  text: string;
  kind?: string;
};

export type StepOrderPayload = {
  instruction?: string;
  steps: StepOrderItem[];
  stepCount: number;
};

type CodeLinePart = { text: string } | { blank: number };

/** 把模板按 [[n]] 切成「文本 / 空位」片段，空位内联在代码行里。 */
function splitTemplate(template: string) {
  return template.split('\n').map((line, lineIndex) => {
    const parts: CodeLinePart[] = [];
    const pattern = /\[\[(\d+)\]\]/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(line))) {
      if (match.index > cursor) parts.push({ text: line.slice(cursor, match.index) });
      parts.push({ blank: Number(match[1]) });
      cursor = match.index + match[0].length;
    }
    if (cursor < line.length) parts.push({ text: line.slice(cursor) });
    return { no: lineIndex + 1, parts };
  });
}

export function CodeClozeQuestion({
  payload,
  value,
  disabled,
  onChange
}: {
  payload: CodeClozePayload;
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const blanks = payload.blanks || [];
  const lines = useMemo(() => splitTemplate(payload.template || ''), [payload.template]);
  const hintOf = useMemo(() => new Map(blanks.map((blank) => [blank.index, blank.hint || ''])), [blanks]);

  function focusBlank(index: number) {
    const el = inputs.current[index];
    if (!el) return;
    el.focus();
    el.select();
  }

  function handleTab(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key !== 'Tab' || !blanks.length) return;
    event.preventDefault();
    const step = event.shiftKey ? -1 : 1;
    const next = ((index - 1 + step + blanks.length) % blanks.length) + 1;
    focusBlank(next);
  }

  function updateBlank(index: number, text: string) {
    const next = Array.from({ length: blanks.length }, (_, i) => value[i] ?? '');
    next[index - 1] = text;
    onChange(next);
  }

  return (
    <div className="practice-code-wrap">
      <p className="practice-hint">{payload.instruction || '逐空填写；按 Tab 跳到下一个空。'}</p>
      <div className="practice-code" role="group" aria-label="代码补全">
        {lines.map((line) => (
          <div className="practice-code-line" key={line.no}>
            <span className="practice-code-no" aria-hidden="true">
              {line.no}
            </span>
            <code className="practice-code-body">
              {line.parts.length === 0 ? ' ' : null}
              {line.parts.map((part, partIndex) =>
                'text' in part ? (
                  <span key={partIndex}>{part.text}</span>
                ) : (
                  <input
                    key={partIndex}
                    ref={(el) => {
                      inputs.current[part.blank] = el;
                    }}
                    className="practice-blank"
                    value={value[part.blank - 1] ?? ''}
                    disabled={disabled}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    aria-label={`第 ${part.blank} 空${hintOf.get(part.blank) ? `：${hintOf.get(part.blank)}` : ''}`}
                    title={hintOf.get(part.blank) || `第 ${part.blank} 空`}
                    placeholder="?"
                    style={{ width: `${Math.max(4, Math.min(24, String(value[part.blank - 1] ?? '').length + 2))}ch` }}
                    onChange={(event) => updateBlank(part.blank, event.target.value)}
                    onKeyDown={(event) => handleTab(event, part.blank)}
                  />
                )
              )}
            </code>
          </div>
        ))}
      </div>
      {blanks.some((blank) => blank.hint) ? (
        <div className="practice-blank-hints">
          {blanks.map((blank) =>
            blank.hint ? (
              <span key={blank.index}>
                第 {blank.index} 空 · {blank.hint}
              </span>
            ) : null
          )}
        </div>
      ) : null}
      {payload.sourceLabel ? <p className="practice-source">素材：{payload.sourceLabel}</p> : null}
    </div>
  );
}

export function StepOrderQuestion({
  payload,
  value,
  disabled,
  onChange
}: {
  payload: StepOrderPayload;
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const steps = payload.steps || [];
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const byId = useMemo(() => new Map(steps.map((step) => [step.id, step])), [steps]);
  const fallback = useMemo(() => steps.map((step) => step.id), [steps]);
  const order = value.length === steps.length ? value : fallback;

  function move(fromIndex: number, toIndex: number) {
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= order.length || toIndex >= order.length || fromIndex === toIndex) return;
    const next = [...order];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    onChange(next);
  }

  function moveBy(id: string, delta: number) {
    const index = order.indexOf(id);
    if (index < 0) return;
    move(index, index + delta);
  }

  function dropOn(id: string) {
    const fromIndex = dragId ? order.indexOf(dragId) : -1;
    const toIndex = order.indexOf(id);
    if (fromIndex >= 0 && toIndex >= 0) move(fromIndex, toIndex);
    setDragId(null);
    setOverId(null);
  }

  return (
    <div className="practice-step-wrap">
      <p className="practice-hint">
        {payload.instruction || '拖动条目排序；聚焦条目后按 ↑ / ↓ 也能移动。'}
      </p>
      <ol className="practice-steps">
        {order.map((id, index) => {
          const step = byId.get(id);
          if (!step) return null;
          return (
            <li
              key={id}
              className={`practice-step ${dragId === id ? 'is-dragging' : ''} ${overId === id && dragId !== id ? 'is-over' : ''}`}
              draggable={!disabled}
              tabIndex={disabled ? -1 : 0}
              onDragStart={(event) => {
                setDragId(id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', id);
              }}
              onDragOver={(event) => {
                if (!dragId || dragId === id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setOverId(id);
              }}
              onDragLeave={() => setOverId((prev) => (prev === id ? null : prev))}
              onDrop={(event) => {
                event.preventDefault();
                dropOn(id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              onKeyDown={(event) => {
                if (disabled) return;
                if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  moveBy(id, -1);
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  moveBy(id, 1);
                }
              }}
              aria-label={`第 ${index + 1} 位：${step.text}`}
            >
              <span className="practice-step-handle" aria-hidden="true">
                ⋮⋮
              </span>
              <span className="practice-step-no" aria-hidden="true">
                {index + 1}
              </span>
              <span className="practice-step-text">{step.text}</span>
              <span className="practice-step-move">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={disabled || index === 0}
                  aria-label={`上移「${step.text}」`}
                  onClick={(event) => {
                    event.stopPropagation();
                    moveBy(id, -1);
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={disabled || index === order.length - 1}
                  aria-label={`下移「${step.text}」`}
                  onClick={(event) => {
                    event.stopPropagation();
                    moveBy(id, 1);
                  }}
                >
                  ↓
                </button>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
