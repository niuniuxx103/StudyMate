import type { InferNode, InferResult } from './types';

const REJECT = new Set<InferResult>(['invalid', 'foreign', 'softfail']);

export function Crucible({
  selectedNodes,
  busy,
  outcomeKind,
  successToken,
  dragActive,
  dragOverSlot,
  onCombine,
  onClear,
  onDragOverSlot,
  onDragLeaveSlot,
  onDropSlot
}: {
  selectedNodes: InferNode[];
  busy: boolean;
  outcomeKind: InferResult | null;
  successToken: number;
  dragActive: boolean;
  dragOverSlot: number | null;
  onCombine: () => void;
  onClear: () => void;
  onDragOverSlot: (slotIndex: number) => void;
  onDragLeaveSlot: () => void;
  onDropSlot: (slotIndex: number, key: string) => void;
}) {
  const ready = selectedNodes.length === 2 && !busy;
  const tone = outcomeKind === 'ok' ? 'is-ok' : outcomeKind && REJECT.has(outcomeKind) ? 'is-reject' : '';
  const slot = (node: InferNode | undefined, index: number) => (
    <span
      className={`infer-slot ${node ? 'is-filled' : ''} ${dragActive ? 'is-droppable' : ''} ${
        dragOverSlot === index ? 'is-drop' : ''
      }`}
      key={index}
      data-drop-slot={index}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        onDragOverSlot(index);
      }}
      onDragLeave={onDragLeaveSlot}
      onDrop={(event) => {
        event.preventDefault();
        const key = event.dataTransfer.getData('text/plain');
        if (key) onDropSlot(index, key);
        onDragLeaveSlot();
      }}
    >
      <span className="infer-slot-no" aria-hidden>
        {index + 1}
      </span>
      {node ? (
        <>
          <span className="infer-slot-kind">{node.kind === 'derived' ? '推断' : node.kind === 'claim' ? '主张' : '线索'}</span>
          <span className="infer-slot-text">{node.text}</span>
        </>
      ) : (
        <span className="infer-slot-empty">拖一张线索到这里，或点选卡面</span>
      )}
    </span>
  );

  return (
    <div className={`infer-crucible ${tone} ${dragActive ? 'is-drag' : ''}`} role="group" aria-label="合成槽">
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
          <kbd>Enter</kbd>
        </button>
        <button type="button" className="infer-clearselect" disabled={!selectedNodes.length || busy} onClick={onClear}>
          清空 <kbd>Esc</kbd>
        </button>
        <span className="infer-crucible-tip">
          拖入两槽，或 Tab 选卡后按 Enter 合成；C 也能合成，H 提示，R 回看原文
        </span>
      </div>
    </div>
  );
}
