/**
 * 双栏水平 tidy 树布局。
 * - 根节点居中，一级分支按子树块高做前缀平衡，分到左右两侧；
 * - 每侧独立做块布局，父节点垂直居中于子块；
 * - 折叠状态只影响可见子树，不写回导图 JSON。
 */

import type { MindEdgeKind, MindMapModel, MindNodeKind } from './types';

export type FontFamilies = {
  body: string;
  display: string;
};

export const DEFAULT_FONTS: FontFamilies = {
  body: '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif',
  display: '"Sitka Display", "Noto Serif SC", "Songti SC", Georgia, serif'
};

type Spec = {
  fontSize: number;
  lineHeight: number;
  maxW: number;
  minW: number;
  maxLines: number;
  padX: number;
  padY: number;
  radius: number;
  weight: number;
  display?: boolean;
};

const SPECS: Record<MindNodeKind, Spec> = {
  root: {
    fontSize: 18,
    lineHeight: 24,
    maxW: 248,
    minW: 176,
    maxLines: 2,
    padX: 20,
    padY: 14,
    radius: 18,
    weight: 600,
    display: true
  },
  branch: {
    fontSize: 14.5,
    lineHeight: 21,
    maxW: 214,
    minW: 138,
    maxLines: 2,
    padX: 14,
    padY: 10,
    radius: 12,
    weight: 600
  },
  point: {
    fontSize: 13.5,
    lineHeight: 20,
    maxW: 272,
    minW: 108,
    maxLines: 3,
    padX: 14,
    padY: 9,
    radius: 8,
    weight: 400
  },
  clueRoot: {
    fontSize: 14.5,
    lineHeight: 21,
    maxW: 206,
    minW: 138,
    maxLines: 2,
    padX: 16,
    padY: 11,
    radius: 12,
    weight: 600
  },
  clue: {
    fontSize: 13,
    lineHeight: 19,
    maxW: 252,
    minW: 118,
    maxLines: 3,
    padX: 14,
    padY: 10,
    radius: 8,
    weight: 400
  }
};

const GAP_ROOT = 84;
const GAP_LEVEL = 58;
const GAP_SIBLING = 12;
const GAP_BRANCH = 34;
const CANVAS_PADDING = 58;
const CLOSING_PUNCT = '，。、；：！？,.;:!?）)】]」』》〉”’';
const OPENING_PUNCT = '（(【[「『《〈“‘';

export const EMPTY_COLLAPSED: ReadonlySet<string> = new Set<string>();

export type Measured = {
  lines: string[];
  width: number;
  height: number;
  textWidth: number;
  fontSize: number;
  lineHeight: number;
  padX: number;
  padY: number;
  radius: number;
  weight: number;
  display: boolean;
};

export type TextMeasurer = (label: string, kind: MindNodeKind, fonts: FontFamilies) => Measured;

function fallbackCharWidth(ch: string, fontSize: number) {
  return /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize : fontSize * 0.56;
}

function wrapText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines: number,
  fontSize: number
): string[] {
  const chars = Array.from(text || '');
  if (!chars.length) return [''];
  const tokens: string[] = [];
  for (let i = 0; i < chars.length; ) {
    if (/[A-Za-z0-9_@#%&+=/.:-]/.test(chars[i])) {
      let j = i + 1;
      while (j < chars.length && /[A-Za-z0-9_@#%&+=/.:-]/.test(chars[j])) j += 1;
      tokens.push(chars.slice(i, j).join(''));
      i = j;
    } else {
      tokens.push(chars[i]);
      i += 1;
    }
  }

  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (lines.length >= maxLines - 1) {
      const rest = current + tokens.slice(i).join('');
      if (measure(rest) <= maxWidth) {
        lines.push(rest);
        return lines;
      }
      let cut = rest;
      while (cut.length > 0 && measure(`${cut}…`) > maxWidth) cut = cut.slice(0, -1);
      lines.push(`${cut}…`);
      return lines;
    }

    const next = current + token;
    if (current && measure(next) > maxWidth) {
      let line = current;
      let nextToken = token;
      const last = line[line.length - 1];
      if (OPENING_PUNCT.includes(last)) {
        line = line.slice(0, -1);
        nextToken = last + token;
      }
      if (CLOSING_PUNCT.includes(token) && measure(line + token) <= maxWidth + fontSize) {
        line += token;
        nextToken = '';
      }
      lines.push(line);
      current = nextToken;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

export function createTextMeasurer(): TextMeasurer {
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const ctx = canvas ? canvas.getContext('2d') : null;
  const cache = new Map<string, Measured>();

  return (label, kind, fonts) => {
    const spec = SPECS[kind];
    const family = spec.display ? fonts.display : fonts.body;
    const key = `${kind}\u0000${label}\u0000${family}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const innerW = spec.maxW - spec.padX * 2;
    let lines: string[];
    let textWidth: number;

    if (ctx) {
      ctx.font = `${spec.weight} ${spec.fontSize}px ${family}`;
      const measure = (value: string) => ctx.measureText(value).width;
      lines = wrapText(measure, label, innerW, spec.maxLines, spec.fontSize);
      textWidth = Math.max(...lines.map((line) => measure(line)));
    } else {
      const measure = (value: string) =>
        Array.from(value).reduce((sum, ch) => sum + fallbackCharWidth(ch, spec.fontSize), 0);
      lines = wrapText(measure, label, innerW, spec.maxLines, spec.fontSize);
      textWidth = Math.max(...lines.map((line) => measure(line)));
    }

    const width = Math.min(spec.maxW, Math.max(spec.minW, Math.ceil(textWidth) + spec.padX * 2));
    const measured: Measured = {
      lines,
      width,
      height: spec.padY * 2 + lines.length * spec.lineHeight,
      textWidth,
      fontSize: spec.fontSize,
      lineHeight: spec.lineHeight,
      padX: spec.padX,
      padY: spec.padY,
      radius: spec.radius,
      weight: spec.weight,
      display: Boolean(spec.display)
    };
    cache.set(key, measured);
    return measured;
  };
}

export type LayoutNode = {
  id: string;
  label: string;
  kind: MindNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  padX: number;
  padY: number;
  radius: number;
  weight: number;
  display: boolean;
  depth: number;
  dir: 1 | -1;
  tone: number;
  weak: boolean;
  weakCount: number;
  childCount: number;
  hiddenCount: number;
  collapsed: boolean;
};

export type LayoutEdge = {
  id: string;
  from: string;
  to: string;
  kind: MindEdgeKind;
  path: string;
  tone: number;
  arrow: boolean;
};

export type BBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type MindMapLayout = {
  nodes: LayoutNode[];
  byId: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  bbox: BBox;
  rootId: string;
  visible: number;
  total: number;
};

export function computeLayout(
  model: MindMapModel,
  collapsed: ReadonlySet<string>,
  measure: TextMeasurer,
  fonts: FontFamilies
): MindMapLayout {
  const rootNode = model.byId.get(model.root);
  if (!rootNode) {
    return {
      nodes: [],
      byId: new Map(),
      edges: [],
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      rootId: model.root,
      visible: 0,
      total: model.nodes.length
    };
  }

  const measured = new Map<string, Measured>();
  for (const node of model.nodes) {
    measured.set(node.id, measure(node.label, node.kind, fonts));
  }

  const visibleKids = (id: string) => {
    const node = model.byId.get(id);
    if (!node) return [];
    if (id !== model.root && collapsed.has(id)) return [];
    return node.children;
  };

  const heightCache = new Map<string, number>();
  const blockHeight = (id: string): number => {
    const cached = heightCache.get(id);
    if (cached != null) return cached;
    const own = measured.get(id)?.height ?? 0;
    const kids = visibleKids(id);
    if (!kids.length) {
      heightCache.set(id, own);
      return own;
    }
    let total = 0;
    kids.forEach((kid, index) => {
      total += blockHeight(kid) + (index ? GAP_SIBLING : 0);
    });
    const height = Math.max(own, total);
    heightCache.set(id, height);
    return height;
  };

  const descendantCount = (id: string): number => {
    const node = model.byId.get(id);
    if (!node || !node.children.length) return 0;
    return node.children.reduce((sum, child) => sum + 1 + descendantCount(child), 0);
  };

  const layoutNodes: LayoutNode[] = [];
  const layoutById = new Map<string, LayoutNode>();

  const placeNode = (
    id: string,
    top: number,
    x: number,
    dir: 1 | -1,
    depth: number,
    inheritedTone: number
  ) => {
    const node = model.byId.get(id);
    const own = measured.get(id);
    if (!node || !own) return;

    const kids = visibleKids(id);
    const childTotal = kids.reduce(
      (sum, kid, index) => sum + blockHeight(kid) + (index ? GAP_SIBLING : 0),
      0
    );
    const blockH = Math.max(own.height, childTotal);
    const y = top + blockH / 2 - own.height / 2;
    const isCollapsed = id !== model.root && collapsed.has(id) && node.children.length > 0;

    let tone = inheritedTone;
    if (node.kind === 'point') tone = inheritedTone;
    else if (node.kind === 'branch' && id !== 'clue-root') tone = inheritedTone || 1;
    else if (node.kind === 'clueRoot' || node.kind === 'clue') tone = 0;

    const item: LayoutNode = {
      id,
      label: node.label,
      kind: node.kind,
      x,
      y,
      w: own.width,
      h: own.height,
      lines: own.lines,
      fontSize: own.fontSize,
      lineHeight: own.lineHeight,
      padX: own.padX,
      padY: own.padY,
      radius: own.radius,
      weight: own.weight,
      display: own.display,
      depth,
      dir,
      tone,
      weak: node.weak,
      weakCount: node.weakCount,
      childCount: node.children.length,
      hiddenCount: isCollapsed ? descendantCount(id) : 0,
      collapsed: isCollapsed
    };
    layoutNodes.push(item);
    layoutById.set(id, item);

    if (!kids.length) return;
    let cursor = top + (blockH - childTotal) / 2;
    for (const kid of kids) {
      const kidMeasured = measured.get(kid);
      if (!kidMeasured) continue;
      const kidX =
        dir > 0 ? x + own.width + GAP_LEVEL : x - GAP_LEVEL - kidMeasured.width;
      placeNode(kid, cursor, kidX, dir, depth + 1, tone);
      cursor += blockHeight(kid) + GAP_SIBLING;
    }
  };

  const rootMeasured = measured.get(rootNode.id);
  if (!rootMeasured) {
    return {
      nodes: [],
      byId: new Map(),
      edges: [],
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      rootId: model.root,
      visible: 0,
      total: model.nodes.length
    };
  }

  const rootLayout: LayoutNode = {
    id: rootNode.id,
    label: rootNode.label,
    kind: 'root',
    x: -rootMeasured.width / 2,
    y: -rootMeasured.height / 2,
    w: rootMeasured.width,
    h: rootMeasured.height,
    lines: rootMeasured.lines,
    fontSize: rootMeasured.fontSize,
    lineHeight: rootMeasured.lineHeight,
    padX: rootMeasured.padX,
    padY: rootMeasured.padY,
    radius: rootMeasured.radius,
    weight: rootMeasured.weight,
    display: rootMeasured.display,
    depth: 0,
    dir: 1,
    tone: 0,
    weak: false,
    weakCount: 0,
    childCount: rootNode.children.length,
    hiddenCount: 0,
    collapsed: false
  };
  layoutNodes.push(rootLayout);
  layoutById.set(rootNode.id, rootLayout);

  const rootKids = visibleKids(rootNode.id);
  const toneById = new Map<string, number>();
  let branchIndex = 0;
  for (const id of rootKids) {
    const node = model.byId.get(id);
    if (node && node.kind === 'branch' && id !== 'clue-root') {
      toneById.set(id, (branchIndex % 5) + 1);
      branchIndex += 1;
    } else {
      toneById.set(id, 0);
    }
  }

  const heights = rootKids.map((id) => blockHeight(id));
  const totalHeight = heights.reduce((sum, value) => sum + value, 0);
  let split = 1;
  if (rootKids.length > 1) {
    let bestDiff = Number.POSITIVE_INFINITY;
    let prefix = 0;
    for (let i = 1; i < rootKids.length; i += 1) {
      prefix += heights[i - 1];
      const diff = Math.abs(totalHeight - prefix * 2);
      if (diff < bestDiff) {
        bestDiff = diff;
        split = i;
      }
    }
  }

  const placeSide = (ids: string[], dir: 1 | -1) => {
    if (!ids.length) return;
    const sideHeight =
      ids.reduce((sum, id) => sum + blockHeight(id), 0) + GAP_BRANCH * (ids.length - 1);
    let cursor = -sideHeight / 2;
    for (const id of ids) {
      const own = measured.get(id);
      if (!own) continue;
      const x =
        dir > 0
          ? rootMeasured.width / 2 + GAP_ROOT
          : -rootMeasured.width / 2 - GAP_ROOT - own.width;
      placeNode(id, cursor, x, dir, 1, toneById.get(id) ?? 1);
      cursor += blockHeight(id) + GAP_BRANCH;
    }
  };

  placeSide(rootKids.slice(0, split), -1);
  placeSide(rootKids.slice(split), 1);

  const edgeKind = new Map<string, MindEdgeKind>();
  for (const edge of model.edges) edgeKind.set(`${edge.from}->${edge.to}`, edge.kind);

  const edges: LayoutEdge[] = [];
  for (const node of model.nodes) {
    if (node.id === model.root || !node.parent) continue;
    const from = layoutById.get(node.parent);
    const to = layoutById.get(node.id);
    if (!from || !to) continue;
    const kind = edgeKind.get(`${node.parent}->${node.id}`) || 'tree';
    edges.push({
      id: `edge-${node.parent}-${node.id}`,
      from: node.parent,
      to: node.id,
      kind,
      path: treePath(from, to),
      tone: termTone(from, to, kind),
      arrow: false
    });
  }

  // 跨枝证据边（线索 → 知识点）：不参与布局，只做虚线连接。
  for (const edge of model.edges) {
    if (edge.kind !== 'evidence') continue;
    const sourceNode = model.byId.get(edge.from);
    const targetNode = model.byId.get(edge.to);
    if (!sourceNode || !targetNode) continue;
    if (targetNode.parent === edge.from) continue;
    const from = layoutById.get(edge.from);
    const to = layoutById.get(edge.to);
    if (!from || !to) continue;
    edges.push({
      id: `evidence-${edge.from}-${edge.to}`,
      from: edge.from,
      to: edge.to,
      kind: 'evidence',
      path: crossEvidencePath(from, to),
      tone: 0,
      arrow: true
    });
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of layoutNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.w);
    maxY = Math.max(maxY, node.y + node.h);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 1;
    maxY = 1;
  }

  return {
    nodes: layoutNodes,
    byId: layoutById,
    edges,
    bbox: {
      x: minX - CANVAS_PADDING,
      y: minY - CANVAS_PADDING,
      w: maxX - minX + CANVAS_PADDING * 2,
      h: maxY - minY + CANVAS_PADDING * 2
    },
    rootId: model.root,
    visible: layoutNodes.length,
    total: model.nodes.length
  };
}

function termTone(from: LayoutNode, to: LayoutNode, kind: MindEdgeKind) {
  if (kind === 'evidence' && (from.kind === 'clueRoot' || from.kind === 'clue')) return 0;
  if (to.kind === 'point' || to.kind === 'branch') return to.tone || from.tone;
  return from.tone;
}

function treePath(parent: LayoutNode, child: LayoutNode) {
  const dir = child.x >= parent.x ? 1 : -1;
  const x1 = dir > 0 ? parent.x + parent.w : parent.x;
  const y1 = parent.y + parent.h / 2;
  const x2 = dir > 0 ? child.x : child.x + child.w;
  const y2 = child.y + child.h / 2;
  const dx = Math.max(28, Math.abs(x2 - x1) * 0.52) * dir;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function crossEvidencePath(source: LayoutNode, target: LayoutNode) {
  const sourceCenterX = source.x + source.w / 2;
  const targetCenterX = target.x + target.w / 2;
  const dir = targetCenterX >= sourceCenterX ? 1 : -1;
  const x1 = dir > 0 ? source.x + source.w : source.x;
  const y1 = source.y + source.h / 2;
  const x2 = dir > 0 ? target.x : target.x + target.w;
  const y2 = target.y + target.h / 2;
  const bend = Math.max(38, Math.min(120, Math.abs(x2 - x1) * 0.24));
  return `M ${x1} ${y1} C ${x1 + dir * bend} ${y1 - 14}, ${x2 - dir * bend} ${y2 + 14}, ${x2} ${y2}`;
}
