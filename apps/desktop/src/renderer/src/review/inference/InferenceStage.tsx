import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BoardSparks, type SparksHandle } from './BoardSparks';
import { ClueCard, type CardReason } from './ClueCard';
import { Crucible } from './Crucible';
import { EdgeLayer } from './EdgeLayer';
import { InlineReason } from './InlineReason';
import { RecipeBook } from './RecipeBook';
import { StaminaMeter } from './StaminaMeter';
import { edgePoints, layoutBoard } from './layout';
import { prefersReducedMotion } from './motion';
import type { CardRect, InferBoard } from './types';
import { useInferenceBoard } from './useInferenceBoard';

/** 合成成功：从两张输入卡的边缘各拉一条曲线到产出卡边缘，只描边一次。 */
function tracePath(from: CardRect, to: CardRect) {
  const { x1, y1, x2, y2 } = edgePoints(from, to);
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

/**
 * 线索合成台：暗场档案台 + 固定卡位 + 点选/拖拽 + 合成。
 * 渲染层只通过 window.cc.reviewInfer* 取数与判定，不本地判分、不本地生成。
 */
export function InferenceStage({
  taskId,
  initial,
  onDone,
  onPause
}: {
  taskId: number;
  initial: InferBoard;
  onDone: (message: string) => void;
  onPause?: () => void;
}) {
  const {
    board,
    phase,
    selected,
    outcome,
    hint,
    flash,
    successToken,
    source,
    busy,
    toggle,
    placeInSlot,
    clearSelection,
    combine,
    useHint,
    openSource,
    closeSource,
    dismissOutcome,
    dismissHint
  } = useInferenceBoard({ taskId, initial, onDone });

  const boardRef = useRef<HTMLDivElement | null>(null);
  const sparks = useRef<SparksHandle | null>(null);
  const hoverAt = useRef(0);
  const [width, setWidth] = useState(0);
  const [effects, setEffects] = useState<'full' | 'lite' | 'off'>('full');
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [trace, setTrace] = useState<{ token: number; from: CardRect[]; to: CardRect } | null>(null);
  const reduced = useMemo(() => prefersReducedMotion(), []);

  useLayoutEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    void window.cc
      .uiSettings()
      .then((value) => {
        if (!alive) return;
        const mode = value?.pondMode;
        if (mode === 'lite' || mode === 'off') setEffects(mode);
      })
      .catch(() => {});
    const onEffects = (event: Event) => {
      const mode = (event as CustomEvent).detail;
      if (mode === 'lite' || mode === 'off' || mode === 'full') setEffects(mode);
    };
    window.addEventListener('cc:background-effects', onEffects);
    return () => {
      alive = false;
      window.removeEventListener('cc:background-effects', onEffects);
    };
  }, []);

  const layout = useMemo(() => layoutBoard(board.nodes, width), [board.nodes, width]);
  const rectByKey = useMemo(() => new Map(layout.cards.map((card) => [card.key, card])), [layout.cards]);
  const selectedNodes = useMemo(
    () => board.nodes.filter((node) => selected.includes(node.key)),
    [board.nodes, selected]
  );
  const reasonByKey = useMemo(() => {
    const map = new Map<string, CardReason>();
    if (!outcome || outcome.kind === 'ok' || outcome.keys.length === 0) return map;
    for (const key of outcome.keys) {
      map.set(key, { kind: outcome.kind, message: outcome.message, nearMiss: outcome.nearMiss });
    }
    return map;
  }, [outcome]);
  const globalReason = outcome && outcome.kind !== 'ok' && outcome.keys.length === 0 ? outcome : null;
  const freshKey = outcome?.kind === 'ok' ? outcome.recipeKey ?? null : null;

  // 合成成功：先量出两张输入卡与产出卡的位置，画一次连线并打火花，然后自然停下。
  useEffect(() => {
    if (!successToken || !outcome?.recipeKey) return;
    const to = rectByKey.get(outcome.recipeKey);
    if (to) {
      sparks.current?.fire(to, 'success');
      const from = selected
        .map((key) => rectByKey.get(key))
        .filter((rect): rect is CardRect => Boolean(rect));
      if (from.length === 2) setTrace({ token: successToken, from, to });
    }
    const timer = window.setTimeout(() => setTrace(null), 360);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [successToken]);

  const hover = (rect: CardRect) => {
    const now = performance.now();
    if (now - hoverAt.current < 120) return;
    hoverAt.current = now;
    sparks.current?.fire(rect, 'hover');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.key === 'Escape') {
        if (source.open) closeSource();
        else if (outcome) dismissOutcome();
        else clearSelection();
        return;
      }
      // 已选两张时，Enter 直接合成；只选一张时仍由卡片按钮自己处理 Enter/Space。
      if (event.key === 'Enter' && selected.length === 2) {
        event.preventDefault();
        void combine();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'c') {
        event.preventDefault();
        void combine();
      } else if (key === 'h') {
        event.preventDefault();
        void useHint(1);
      } else if (key === 'r') {
        event.preventDefault();
        void openSource();
      } else if (key === 'p' && onPause) {
        event.preventDefault();
        onPause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearSelection, closeSource, combine, dismissOutcome, onPause, openSource, outcome, selected.length, source.open, useHint]);

  const empty = board.nodes.length === 0;

  return (
    <div className="infer-stage" data-effects={effects}>
      <div className="infer-lamp" aria-hidden />
      <div className="infer-grain" aria-hidden />

      <div className="infer-head">
        <div className="infer-head-text">
          <h3>线索推理 · 合成台</h3>
          <p>两张线索拖进合成槽（或点选两张卡），成立的组合会生出一张新线索，并留在台面上继续参与下一步。</p>
        </div>
        <div className="infer-head-meta">
          <span className="infer-chip">
            第 {Math.min(board.roundIndex + 1, board.roundTotal)}/{board.roundTotal} 轮
          </span>
          <span className="infer-chip">
            主干 {board.requiredDone}/{board.requiredTotal}
          </span>
          <span className="infer-chip">
            已推出 {board.discovered}/{board.total}
          </span>
          <StaminaMeter stamina={board.stamina} max={board.staminaMax} />
        </div>
      </div>

      <div className={`infer-board-wrap ${reasonByKey.size ? 'is-reasoning' : ''}`}>
        {empty ? (
          <p className="infer-empty">这一轮暂时没有可用线索，请稍后重建知识点。</p>
        ) : (
          <div
            className={`infer-board ${phase === 'committing' ? 'is-committing' : ''}`}
            ref={boardRef}
            style={{ height: width === 0 ? undefined : layout.height }}
          >
            {width === 0 ? null : (
              <>
                <div className="infer-wells" aria-hidden>
                  {layout.cards.map((card, index) => (
                    <span
                      key={card.key}
                      className="infer-card-well"
                      style={{ left: card.x, top: card.y, width: card.w, height: card.h }}
                    >
                      <i>{index + 1}</i>
                    </span>
                  ))}
                </div>
                <EdgeLayer cards={layout.cards} edges={board.edges} width={width} height={layout.height} />
                {board.nodes.map((node, index) => {
                  const rect = rectByKey.get(node.key);
                  if (!rect) return null;
                  return (
                    <ClueCard
                      key={node.key}
                      node={node}
                      rect={rect}
                      index={index}
                      selected={selected.includes(node.key)}
                      dimmed={selected.length === 2 && !selected.includes(node.key)}
                      disabled={busy}
                      fresh={freshKey === node.key}
                      reason={reasonByKey.get(node.key) || null}
                      dragging={dragKey === node.key}
                      onPick={toggle}
                      onHover={hover}
                      onDragStart={setDragKey}
                      onDragEnd={() => setDragKey(null)}
                    />
                  );
                })}
                {trace ? (
                  <svg
                    className="infer-trace"
                    width={width}
                    height={layout.height}
                    aria-hidden
                    focusable="false"
                    key={trace.token}
                  >
                    {trace.from.map((from, index) => (
                      <path
                        key={index}
                        className="infer-trace-path"
                        d={tracePath(from, trace.to)}
                        pathLength={1}
                        style={{ animationDelay: `${index * 40}ms` }}
                      />
                    ))}
                  </svg>
                ) : null}
                <BoardSparks ref={sparks} width={width} height={layout.height} reduced={reduced || effects === 'off'} />
              </>
            )}
          </div>
        )}
      </div>

      <Crucible
        selectedNodes={selectedNodes}
        busy={busy}
        outcomeKind={outcome?.kind ?? null}
        successToken={successToken}
        dragActive={Boolean(dragKey)}
        dragOverSlot={dragOverSlot}
        onCombine={() => void combine()}
        onClear={clearSelection}
        onDragOverSlot={setDragOverSlot}
        onDragLeaveSlot={() => setDragOverSlot(null)}
        onDropSlot={(slotIndex, key) => placeInSlot(slotIndex, key)}
      />

      {globalReason ? (
        <InlineReason
          kind={globalReason.kind}
          message={globalReason.message}
          nearMiss={globalReason.nearMiss}
          onDismiss={dismissOutcome}
        />
      ) : null}

      <p className="infer-sr" role="status" aria-live="polite">
        {outcome
          ? outcome.kind === 'ok'
            ? '合成成功，得到一条新线索'
            : `合成不成立：${outcome.message}`
          : ''}
      </p>

      <div className="infer-hints">
        <span className="infer-hints-label">提示</span>
        <button type="button" onClick={() => void useHint(1)} disabled={busy}>
          ①类型 −1
        </button>
        <button type="button" onClick={() => void useHint(2)} disabled={busy}>
          ②方向 −2
        </button>
        <button type="button" onClick={() => void useHint(3)} disabled={busy}>
          ③直给 −3
        </button>
        {hint ? (
          <span className="infer-hint-text" role="status" aria-live="polite">
            {hint}
            <button type="button" className="infer-hint-close" onClick={dismissHint} aria-label="关闭提示">
              ×
            </button>
          </span>
        ) : (
          <span className="infer-hint-keys">Tab 选卡 · Enter 合成 · Esc 取消 · C 合成 · H 提示 · R 回看原文</span>
        )}
      </div>

      <RecipeBook board={board} onOpenSource={() => void openSource()} />

      {flash ? (
        <div className="infer-flash" role="status">
          {flash}
        </div>
      ) : null}

      {source.open ? (
        <aside className="infer-source" aria-label="回看原文">
          <div className="infer-source-head">
            <span>回看原文</span>
            <button type="button" onClick={closeSource} aria-label="关闭原文">
              ×
            </button>
          </div>
          {source.loading ? <p className="infer-source-empty">正在取本节材料…</p> : null}
          {!source.loading && source.data?.derived?.length ? (
            <div className="infer-source-derived">
              <span className="infer-source-sub">已推出的理由</span>
              {source.data.derived.map((item, index) => (
                <p key={index}>
                  <b>{item.text}</b>
                  <em>{item.reason || item.evidence}</em>
                </p>
              ))}
            </div>
          ) : null}
          <pre className="infer-source-body">{source.data?.context || '本节暂无原文材料，可依据知识点继续推理。'}</pre>
        </aside>
      ) : null}
    </div>
  );
}
