import { edgePoints } from './layout';
import type { CardRect, InferEdge } from './types';

export function EdgeLayer({
  cards,
  edges,
  width,
  height
}: {
  cards: CardRect[];
  edges: InferEdge[];
  width: number;
  height: number;
}) {
  if (!width || !height) return null;
  const byKey = new Map(cards.map((card) => [card.key, card]));
  return (
    <svg className="infer-edges" width={width} height={height} aria-hidden focusable="false">
      {edges.map((edge) => {
        const from = byKey.get(edge.from);
        const to = byKey.get(edge.to);
        if (!from || !to) return null;
        const { x1, y1, x2, y2 } = edgePoints(from, to);
        return (
          <line
            key={`${edge.from}-${edge.to}-${edge.relation}`}
            className={`infer-edge is-${edge.relation}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            pathLength={1}
          />
        );
      })}
    </svg>
  );
}
