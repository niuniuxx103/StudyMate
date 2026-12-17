import type { CSSProperties } from 'react';
import type { CardRect, InferNode, InferResult } from './types';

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

const REASON_LABEL: Record<string, string> = {
  blocked: '缺前置',
  dup: '已合成',
  self: '同源自证',
  foreign: '跨知识点',
  invalid: '无推导'
};

export type CardReason = { kind: InferResult; message: string; nearMiss?: boolean };

export function ClueCard({
  node,
  rect,
  index,
  selected,
  dimmed,
  disabled,
  fresh,
  reason,
  dragging,
  onPick,
  onHover,
  onDragStart,
  onDragEnd
}: {
  node: InferNode;
  rect: CardRect;
  index: number;
  selected: boolean;
  dimmed: boolean;
  disabled: boolean;
  fresh?: boolean;
  reason?: CardReason | null;
  dragging?: boolean;
  onPick: (key: string) => void;
  onHover: (rect: CardRect) => void;
  onDragStart: (key: string) => void;
  onDragEnd: () => void;
}) {
  const derived = node.state === 'derived';
  const className = [
    'infer-card',
    `is-${node.kind}`,
    selected ? 'is-selected' : '',
    derived ? 'is-derived' : '',
    fresh ? 'is-fresh' : '',
    node.state === 'used' ? 'is-used' : '',
    dimmed ? 'is-dim' : '',
    reason ? 'has-reason' : '',
    dragging ? 'is-dragging' : ''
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
          '--deal-delay': `${Math.min(index * 16, 112)}ms`
        } as CSSProperties
      }
      disabled={disabled}
      draggable={!disabled}
      data-card-key={node.key}
      data-card-kind={node.kind}
      aria-pressed={selected}
      aria-label={`${KIND_LABEL[node.kind] || '线索'}：${node.text}${selected ? '（已选中）' : ''}${
        reason ? `。${REASON_LABEL[reason.kind] || '不成立'}：${reason.message}` : ''
      }`}
      onClick={() => onPick(node.key)}
      onPointerEnter={() => onHover(rect)}
      onFocus={() => onHover(rect)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', node.key);
        onDragStart(node.key);
      }}
      onDragEnd={onDragEnd}
      title={node.text}
    >
      <span className="infer-card-mark" aria-hidden>
        {KIND_MARK[node.kind] || '述'}
      </span>
      <span className="infer-card-slot" aria-hidden>
        {String(node.slot + 1).padStart(2, '0')}
      </span>
      <span className="infer-card-text">{node.text}</span>
      {derived && !fresh ? (
        <span className="infer-card-stamp" aria-hidden>
          {node.kind === 'claim' ? '结论' : '合成'}
        </span>
      ) : null}
      {fresh ? (
        <span className="infer-seal" aria-hidden>
          合成
        </span>
      ) : null}
      {node.state === 'used' ? <span className="infer-card-used" aria-hidden /> : null}
      {reason ? (
        <span className={`infer-card-reason is-${reason.kind}`} role="note">
          <b>{REASON_LABEL[reason.kind] || '不成立'}</b>
          <span>{reason.message}</span>
          {reason.nearMiss ? <i>还有一条能接上的组合，换个搭配试试</i> : null}
        </span>
      ) : null}
    </button>
  );
}
