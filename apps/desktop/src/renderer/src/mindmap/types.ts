/**
 * 复习导图数据模型：兼容 v1（扁平 nodes + parent + edges）与 v2（增量字段）。
 * 布局坐标不写回事实数据，只在渲染层派生。
 */

export type MindNodeKind = 'root' | 'branch' | 'point' | 'clueRoot' | 'clue';

export type MindWeakPoint = {
  id?: number;
  text?: string;
  roundNo?: number;
};

export type MindNodeMeta = {
  kpId?: number;
  clueId?: number;
  chainIndex?: number;
  pointIndex?: number;
  source?: string;
  weakPoints?: MindWeakPoint[];
  tags?: string[];
};

export type RawMindNode = {
  id: string;
  label: string;
  parent?: string | null;
  kind?: string;
  weak?: boolean;
  weakCount?: number;
  order?: number;
  meta?: MindNodeMeta;
};

export type RawMindEdge = {
  id?: string;
  from: string;
  to: string;
  kind?: string;
  label?: string;
};

export type MindMapSource = {
  version?: number;
  courseId?: number;
  round?: number;
  generatedAt?: string;
  title?: string;
  root?: string;
  nodes: RawMindNode[];
  edges?: RawMindEdge[];
  view?: {
    mode?: string;
    overrides?: Record<string, { dx: number; dy: number }>;
  };
};

export type MindNode = {
  id: string;
  label: string;
  kind: MindNodeKind;
  parent: string | null;
  order: number;
  weak: boolean;
  weakCount: number;
  meta: MindNodeMeta;
  children: string[];
};

export type MindEdgeKind = 'tree' | 'evidence';

export type MindEdge = {
  id: string;
  from: string;
  to: string;
  kind: MindEdgeKind;
  label?: string;
};

export type MindMapModel = {
  version: number;
  courseId?: number;
  round?: number;
  title: string;
  root: string;
  nodes: MindNode[];
  byId: Map<string, MindNode>;
  edges: MindEdge[];
};

function nodeKindOf(raw: RawMindNode): MindNodeKind {
  if (raw.id === 'clue-root' || String(raw.label || '').trim() === '线索链') return 'clueRoot';
  if (raw.kind === 'root' || raw.kind === 'branch' || raw.kind === 'point' || raw.kind === 'clue') {
    return raw.kind;
  }
  if (raw.parent == null) return 'root';
  return 'point';
}

function finiteOrder(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * 纯函数适配器：
 * - 旧文件不改写；
 * - 多根 / 孤儿 / 环 / 重名 id 都在内存里修复；
 * - 线索链的入边标记为 evidence，若有 kpId 再补一条线索 → 知识点的证据边。
 */
export function normalizeMindmap(raw: MindMapSource): MindMapModel {
  const sourceNodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
  const nodes: MindNode[] = [];
  const byId = new Map<string, MindNode>();
  const usedIds = new Set<string>();

  sourceNodes.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const baseId = String(item.id || `node-${index + 1}`);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}~${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    const weak = Boolean(item.weak);
    const weakPoints = Array.isArray(item.meta?.weakPoints) ? item.meta?.weakPoints ?? [] : [];
    const weakCount = Number.isFinite(item.weakCount)
      ? Math.max(0, Number(item.weakCount))
      : weakPoints.length || (weak ? 1 : 0);
    const node: MindNode = {
      id,
      label: String(item.label ?? ''),
      kind: nodeKindOf(item),
      parent: item.parent == null ? null : String(item.parent),
      order: finiteOrder(item.order, index),
      weak,
      weakCount,
      meta: item.meta && typeof item.meta === 'object' ? item.meta : {},
      children: []
    };
    nodes.push(node);
    byId.set(id, node);
  });

  const preferredRoot = raw?.root && byId.has(String(raw.root)) ? String(raw.root) : null;
  const rootNode =
    (preferredRoot ? byId.get(preferredRoot) : null) ||
    nodes.find((node) => node.id === 'root') ||
    nodes.find((node) => node.parent == null) ||
    nodes[0];
  if (!rootNode) {
    return {
      version: Number(raw?.version) || 1,
      courseId: raw?.courseId,
      round: raw?.round,
      title: String(raw?.title || '复习导图'),
      root: '',
      nodes: [],
      byId,
      edges: []
    };
  }
  const rootId = rootNode.id;
  rootNode.parent = null;
  if (rootNode.kind !== 'root' && rootNode.kind !== 'clueRoot') rootNode.kind = 'root';

  // 多根 / 孤儿 / 自引用：统一挂到根，避免渲染时断树。
  for (const node of nodes) {
    if (node.id === rootId) continue;
    if (!node.parent || node.parent === node.id || !byId.has(node.parent)) {
      node.parent = rootId;
    }
  }

  // 环修复：沿 parent 链走，遇到自身走过的节点就把当前节点挂回根。
  for (const node of nodes) {
    if (node.id === rootId) continue;
    const chain = new Set<string>([node.id]);
    let cursor = node.parent;
    let guard = 0;
    while (cursor && guard <= nodes.length) {
      if (chain.has(cursor)) {
        node.parent = rootId;
        break;
      }
      chain.add(cursor);
      cursor = byId.get(cursor)?.parent ?? null;
      guard += 1;
    }
  }

  for (const node of nodes) node.children = [];
  for (const node of nodes) {
    if (node.id === rootId) continue;
    const parent = byId.get(node.parent || '');
    if (parent) parent.children.push(node.id);
  }
  for (const node of nodes) {
    node.children.sort((a, b) => {
      const left = byId.get(a);
      const right = byId.get(b);
      return (left?.order ?? 0) - (right?.order ?? 0) || a.localeCompare(b);
    });
  }

  const edges: MindEdge[] = [];
  const edgeKeys = new Set<string>();
  const pushEdge = (from: string, to: string, kind: MindEdgeKind, label?: string) => {
    if (!from || !to || !byId.has(from) || !byId.has(to)) return;
    const key = `${kind}:${from}->${to}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ id: `e-${from}-${to}-${kind}`, from, to, kind, label });
  };

  for (const node of nodes) {
    if (node.id === rootId || !node.parent) continue;
    pushEdge(node.parent, node.id, node.kind === 'clueRoot' ? 'evidence' : 'tree');
  }

  if (Array.isArray(raw?.edges)) {
    for (const edge of raw.edges) {
      if (!edge || edge.kind !== 'evidence') continue;
      pushEdge(String(edge.from || ''), String(edge.to || ''), 'evidence', edge.label);
    }
  }

  // v2 线索卡带 kpId 时，额外画一条跨分支的虚线证据边。
  for (const node of nodes) {
    if (node.kind !== 'clue') continue;
    const kpId = node.meta?.kpId;
    if (!Number.isFinite(Number(kpId))) continue;
    const target = `kp-${Number(kpId)}`;
    if (byId.has(target)) pushEdge(node.id, target, 'evidence', '证据');
  }

  return {
    version: Number(raw?.version) || 1,
    courseId: raw?.courseId,
    round: raw?.round,
    title: String(raw?.title || rootNode.label || '复习导图'),
    root: rootId,
    nodes,
    byId,
    edges
  };
}
