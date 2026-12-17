import type { CardRect, InferNode } from './types';

/** 固定卡位：只按容器宽度决定列数，同 task/轮/尺寸坐标完全一致，暂停重进不跳位。 */
export const CARD_H = 104;
export const CARD_GAP = 16;
export const BOARD_PAD = 18;
const MIN_CARD_W = 150;

export function columnsFor(width: number) {
  if (width >= 980) return 4;
  if (width >= 700) return 3;
  return 2;
}

export function layoutBoard(nodes: InferNode[], width: number) {
  const cols = columnsFor(width);
  const usable = Math.max(MIN_CARD_W, width - BOARD_PAD * 2);
  const cardW = Math.max(MIN_CARD_W, (usable - CARD_GAP * (cols - 1)) / cols);
  const ordered = [...nodes].sort((a, b) => a.slot - b.slot || a.key.localeCompare(b.key));
  const cards: CardRect[] = ordered.map((node, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    return {
      key: node.key,
      x: Math.round(BOARD_PAD + col * (cardW + CARD_GAP)),
      y: Math.round(BOARD_PAD + row * (CARD_H + CARD_GAP)),
      w: Math.round(cardW),
      h: CARD_H
    };
  });
  const rows = Math.max(1, Math.ceil(ordered.length / cols));
  return { cards, cols, cardW, height: BOARD_PAD * 2 + rows * CARD_H + (rows - 1) * CARD_GAP };
}

/** 从矩形中心朝目标方向取边界点，连线贴边而不是穿字。 */
function edgePoint(rect: CardRect, dx: number, dy: number) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const sx = dx === 0 ? Number.POSITIVE_INFINITY : rect.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Number.POSITIVE_INFINITY : rect.h / 2 / Math.abs(dy);
  const t = Math.min(sx, sy);
  return { x: cx + dx * t, y: cy + dy * t };
}

export function edgePoints(a: CardRect, b: CardRect) {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  const from = edgePoint(a, dx, dy);
  const to = edgePoint(b, -dx, -dy);
  return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
}
