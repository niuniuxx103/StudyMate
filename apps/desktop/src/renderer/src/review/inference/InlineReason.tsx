import type { InferResult } from './types';

const NOTE = new Set<InferResult>(['blocked', 'dup', 'self']);

export function InlineReason({
  kind,
  message,
  nearMiss,
  onDismiss
}: {
  kind: InferResult;
  message: string;
  nearMiss?: boolean;
  onDismiss: () => void;
}) {
  if (kind === 'ok') return null;
  const tone = NOTE.has(kind) ? 'is-note' : 'is-warn';
  return (
    <div className={`infer-reason ${tone}`} role="status" aria-live="polite">
      <span className="infer-reason-text">{message}</span>
      {nearMiss ? <span className="infer-reason-near">还有一条能接上的组合，换个搭配试试</span> : null}
      <button type="button" className="infer-reason-close" onClick={onDismiss} aria-label="关闭提示">
        ×
      </button>
    </div>
  );
}
