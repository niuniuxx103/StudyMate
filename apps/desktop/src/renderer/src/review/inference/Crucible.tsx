import type { InferNode, InferResult } from './types';

const REJECT = new Set<InferResult>(['invalid', 'foreign', 'softfail']);

export function Crucible({
  selectedNodes,
  busy,
  outcomeKind,
  successToken,
  onCombine,
  onClear
}: {
  selectedNodes: InferNode[];
  busy: boolean;
  outcomeKind: InferResult | null;
  successToken: number;
  onCombine: () => void;
  onClear: () => void;
}) {
  const ready = selectedNodes.length === 2 && !busy;
  const tone = outcomeKind === 'ok' ? 'is-ok' : outcomeKind && REJECT.has(outcomeKind) ? 'is-reject' : '';
  const slot = (node: InferNode | undefined, index: number) => (
    <span className={`infer-slot ${node ? 'is-filled' : ''}`} key={index}>
      {node ? (
        <>
          <span className="infer-slot-kind">{node.kind === 'derived' ? '推断' : node.kind === 'claim' ? '主张' : '线索'}</span>
          <span className="infer-slot-text">{node.text}</span>
        </>
      ) : (
        <span className="infer-slot-empty">放一张线索</span>
      )}
    </span>
  );

  return (
    <div className={`infer-crucible ${tone}`} role="group" aria-label="合成槽">
      <div className="infer-crucible-slots">
        {slot(selectedNodes[0], 0)}
        <span className="infer-crucible-link" aria-hidden>
          <i />
        </span>
        {slot(selectedNodes[1], 1)}
      </div>
      {outcomeKind === 'ok' ? <span className="infer-crucible-beam" key={successToken} aria-hidden /> : null}
      <div className="infer-crucible-actions">
        <button type="button" className="infer-combine" disabled={!ready} onClick={onCombine}>
          {busy ? '推演中…' : '合成'}
        </button>
        <button type="button" className="infer-clearselect" disabled={!selectedNodes.length || busy} onClick={onClear}>
          清空
        </button>
        <span className="infer-crucible-tip">选中两张线索，再合成一张新线索</span>
      </div>
    </div>
  );
}
