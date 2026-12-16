import type { InferBoard } from './types';

/** 底部「配方簿」：只显示已发现数量与已推出的结论，理由在「回看原文」里展开。 */
export function RecipeBook({ board, onOpenSource }: { board: InferBoard; onOpenSource: () => void }) {
  const derived = board.chain.filter((item) => item.roundIndex === board.roundIndex);
  return (
    <div className="infer-ledger">
      <div className="infer-ledger-head">
        <span className="infer-ledger-title">线索链</span>
        <span className="infer-ledger-meta">
          已推出 {board.discovered}/{board.total}
          {board.score == null ? '' : ` · 本轮 ${board.score} 分`}
        </span>
        <button type="button" className="infer-ledger-source" onClick={onOpenSource}>
          回看原文
        </button>
      </div>
      <div className="infer-ledger-list">
        {derived.length === 0 ? (
          <span className="infer-ledger-empty">合成成功的线索会留在这里，可以继续参与下一步。</span>
        ) : (
          derived.map((item, index) => (
            <span key={item.key} className="infer-ledger-item" title={item.text}>
              <span className="infer-ledger-dot" aria-hidden />
              <span className="infer-ledger-text">{item.text}</span>
              {index === derived.length - 1 ? <span className="infer-ledger-fresh">最新</span> : null}
            </span>
          ))
        )}
      </div>
    </div>
  );
}
