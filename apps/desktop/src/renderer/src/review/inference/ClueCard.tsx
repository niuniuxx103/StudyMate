import type { CSSProperties } from 'react';
import type { CardRect, InferNode } from './types';

const KIND_LABEL: Record<string, string> = {
  fact: '事实',
  condition: '条件',
  claim: '主张',
  derived: '推断',
  distractor: '线索'
};

const KIND_MARK: Record<string, string> = {
  fact: '述',
  condition: '限',
  claim: '待',
  derived: '合',
  distractor: '述'
};

export function ClueCard({
  node,
  rect,
  index,
  selected,
  dimmed,
  disabled,
  onPick,
  onHover
}: {
  node: InferNode;
  rect: CardRect;
  index: number;
  selected: boolean;
  dimmed: boolean;
  disabled: boolean;
  onPick: (key: string) => void;
  onHover: (rect: CardRect) => void;
}) {
  const derived = node.state === 'derived';
  const className = [
    'infer-card',
    `is-${node.kind}`,
    selected ? 'is-selected' : '',
    derived ? 'is-derived' : '',
    node.state === 'used' ? 'is-used' : '',
    dimmed ? 'is-dim' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={className}
      style={
        {
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          '--deal-delay': `${Math.min(index * 55, 500)}ms`
        } as CSSProperties
      }
      disabled={disabled}
      aria-pressed={selected}
      aria-label={`${KIND_LABEL[node.kind] || '线索'}：${node.text}`}
      onClick={() => onPick(node.key)}
      onPointerEnter={() => onHover(rect)}
      onFocus={() => onHover(rect)}
      title={node.text}
    >
      <span className="infer-card-mark" aria-hidden>
        {KIND_MARK[node.kind] || '述'}
      </span>
      <span className="infer-card-text">{node.text}</span>
      {derived ? (
        <span className="infer-card-stamp" aria-hidden>
          {node.kind === 'claim' ? '结论' : '合成'}
        </span>
      ) : null}
      {node.state === 'used' ? <span className="infer-card-used" aria-hidden /> : null}
    </button>
  );
}
