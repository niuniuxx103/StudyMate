import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** 专项练习：代码补全与步骤排序。渲染层只消费后端下发的 payload，不判分、不改答案。 */

export type CodeClozeBlank = {
  index: number;
  hint?: string;
  line: number;
  kind?: string;
};

export type CodeClozeVariant = {
  lang?: string;
  template: string;
  source?: string;
  sourceLabel?: string;
  blanks: CodeClozeBlank[];
  blankCount: number;
  fallbackNotice?: string | null;
  requestedLang?: string;
};

export type CodeClozePayload = CodeClozeVariant & {
  instruction?: string;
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

const LANGUAGE_LABELS: Record<string, string> = {
  python: 'Python',
  c: 'C',
  java: 'Java',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  cpp: 'C++',
  sql: 'SQL',
  go: 'Go',
  rust: 'Rust',
  shell: 'Shell'
};

const KEYWORDS: Record<string, Set<string>> = {
  python: new Set(
    'def class import from as return if elif else for while in not and or is None True False with try except finally raise lambda yield pass break continue global nonlocal assert del async await'.split(
      ' '
    )
  ),
  c: new Set(
    'int void char float double struct typedef union enum const static extern return if else for while switch case default break continue goto sizeof signed unsigned long short volatile register inline include define main'.split(
      ' '
    )
  ),
  java: new Set(
    'public private protected class interface enum extends implements static final void int long double float boolean char String return if else for while do switch case default break continue new try catch finally throw throws import package this super instanceof'.split(
      ' '
    )
  ),
  javascript: new Set(
    'function const let var return if else for while do switch case break continue new try catch finally throw class extends import from export default async await yield typeof instanceof in of null undefined true false this super'.split(
      ' '
    )
  ),
  typescript: new Set(
    'function const let var interface type enum namespace declare public private protected readonly return if else for while do switch case break continue new try catch finally throw class extends import from export default async await yield typeof instanceof in of null undefined true false this super string number boolean void any unknown'.split(
      ' '
    )
  ),
  cpp: new Set(
    'int void char float double bool class struct namespace using public private protected virtual override const constexpr static extern return if else for while switch case default break continue new delete try catch throw include define std cout cin endl nullptr true false template typename'.split(
      ' '
    )
  )
};

const BUILTINS: Record<string, Set<string>> = {
  python: new Set(
    'print input range len int str float list dict set tuple sorted sum min max open append extend pop enumerate zip map filter isinstance'.split(' ')
  ),
  c: new Set(
    'printf scanf malloc free calloc realloc puts gets strlen strcpy strcmp memcpy memset fopen fclose fprintf sprintf'.split(' ')
  ),
  java: new Set(
    'System out err println print printf main args Integer String Math List ArrayList HashMap Map Set HashSet Scanner'.split(' ')
  ),
  javascript: new Set('console log error warn JSON Math Object Array Promise Map Set'.split(' ')),
  typescript: new Set('console log error warn JSON Math Object Array Promise Map Set'.split(' ')),
  cpp: new Set('std cout cin endl string vector map set printf scanf'.split(' '))
};

function languageLabel(lang?: string) {
  if (!lang || lang === 'unknown') return '通用代码';
  return LANGUAGE_LABELS[lang] || lang.toUpperCase();
}

function tokenPattern(lang: string) {
  const hashComment = lang === 'python' || lang === 'shell' ? '#[^\\n]*|' : '';
  return new RegExp(
    `("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`|//[^\\n]*|/\\*[\\s\\S]*?\\*/|${hashComment}\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_$][\\w$]*\\b)`,
    'g'
  );
}

/** 轻量语法高亮：只标注释/字符串/数字/关键字/内置名，不改变任何文本内容。 */
function highlightCode(text: string, lang?: string): ReactNode[] {
  const key = (lang || 'unknown').toLowerCase();
  const keywords = KEYWORDS[key];
  const builtins = BUILTINS[key];
  if (!text || (!keywords && !builtins)) return [text];
  const pattern = tokenPattern(key);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    let kind: string | null = null;
    if (token.startsWith('//') || token.startsWith('/*') || (token.startsWith('#') && (key === 'python' || key === 'shell'))) {
      kind = 'comment';
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      kind = 'string';
    } else if (/^\d/.test(token)) {
      kind = 'number';
    } else if (keywords?.has(token)) {
      kind = 'keyword';
    } else if (builtins?.has(token)) {
      kind = 'builtin';
    }
    if (kind) {
      nodes.push(
        <span key={`tok-${index}`} className={`tok-${kind}`}>
          {token}
        </span>
      );
      index += 1;
    } else {
      nodes.push(token);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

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

const CODE_LANG_OPTIONS = ['python', 'c', 'java'] as const;

export function CodeClozeQuestion({
  payload,
  value,
  lang,
  loading = false,
  disabled,
  onChange,
  onPickLang
}: {
  payload: CodeClozePayload;
  value: string[];
  lang: string;
  loading?: boolean;
  disabled: boolean;
  onChange: (next: string[]) => void;
  onPickLang: (lang: 'python' | 'c' | 'java') => void;
}) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const [langOpen, setLangOpen] = useState(false);
  const active = payload;
  const blanks = active.blanks || [];
  const lines = useMemo(() => splitTemplate(active.template || ''), [active.template]);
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
      {active.fallbackNotice ? <div className="notice practice-lang-notice">{active.fallbackNotice}</div> : null}
      <div className="practice-code-toolbar">
        <p className="practice-hint">
          <span className="practice-lang-badge">{languageLabel(active.lang)}</span>
          {payload.instruction || '逐空填写；按 Tab 跳到下一个空。'}
        </p>
        <div className="practice-lang-menu">
          <button
            type="button"
            className="practice-lang-trigger"
            aria-haspopup="listbox"
            aria-expanded={langOpen}
            disabled={loading}
            onClick={() => setLangOpen((open) => !open)}
          >
            {loading ? '生成中…' : languageLabel(lang)}
            <span className="practice-lang-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {langOpen && !loading ? (
            <div className="practice-lang-options" role="listbox" aria-label="选择代码语言">
              {CODE_LANG_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="option"
                  aria-selected={option === lang}
                  className={`practice-lang-option ${option === lang ? 'is-active' : ''}`}
                  onClick={() => {
                    setLangOpen(false);
                    onPickLang(option);
                  }}
                >
                  {languageLabel(option)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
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
                  <span key={partIndex}>{highlightCode(part.text, active.lang)}</span>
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
      {active.sourceLabel ? <p className="practice-source">素材：{active.sourceLabel}</p> : null}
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
