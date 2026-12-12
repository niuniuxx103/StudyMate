import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react';
import './mindmap.css';
import { computeLayout, createTextMeasurer, DEFAULT_FONTS, EMPTY_COLLAPSED, type BBox, type FontFamilies, type LayoutEdge, type LayoutNode } from './layout';
import { buildStandaloneSvg, readPalette } from './svg';
import { normalizeMindmap, type MindMapSource } from './types';

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 2;
const FIT_MAX = 1.2;
const VIEW_PADDING = 56;
const PAN_KEEP = 84;
const VIEW_KEY_PREFIX = 'cc.mindmap.view';

type ViewState = { scale: number; tx: number; ty: number };
type SavedView = { scale: number; cx: number; cy: number };

type ExportState = {
  status: 'idle' | 'working' | 'ok' | 'error';
  path?: string;
  message?: string;
};

type Props = {
  map: MindMapSource;
  taskId?: number;
  courseId?: number;
  roundNo?: number;
  mindmapPath?: string;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function fitView(bbox: BBox, size: { w: number; h: number }): ViewState {
  const k = Math.min(
    (size.w - VIEW_PADDING * 2) / Math.max(1, bbox.w),
    (size.h - VIEW_PADDING * 2) / Math.max(1, bbox.h)
  );
  const scale = clamp(k, ZOOM_MIN, FIT_MAX);
  return {
    scale,
    tx: size.w / 2 - (bbox.x + bbox.w / 2) * scale,
    ty: size.h / 2 - (bbox.y + bbox.h / 2) * scale
  };
}

function clampView(view: ViewState, bbox: BBox, size: { w: number; h: number }): ViewState {
  if (!size.w || !size.h) return view;
  const minTx = PAN_KEEP - (bbox.x + bbox.w) * view.scale;
  const maxTx = size.w - PAN_KEEP - bbox.x * view.scale;
  const minTy = PAN_KEEP - (bbox.y + bbox.h) * view.scale;
  const maxTy = size.h - PAN_KEEP - bbox.y * view.scale;
  const tx = minTx > maxTx ? (minTx + maxTx) / 2 : clamp(view.tx, minTx, maxTx);
  const ty = minTy > maxTy ? (minTy + maxTy) / 2 : clamp(view.ty, minTy, maxTy);
  return { scale: view.scale, tx, ty };
}

function defaultCollapsed(model: ReturnType<typeof normalizeMindmap>) {
  const next = new Set<string>();
  if (model.nodes.length > 80) {
    for (const node of model.nodes) {
      if (node.id !== model.root && node.children.length) next.add(node.id);
    }
  }
  return next;
}

function loadSavedView(key: string): SavedView | null {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const data = JSON.parse(raw) as SavedView;
    if (![data.scale, data.cx, data.cy].every((value) => Number.isFinite(Number(value)))) return null;
    return {
      scale: clamp(Number(data.scale), ZOOM_MIN, ZOOM_MAX),
      cx: Number(data.cx),
      cy: Number(data.cy)
    };
  } catch {
    return null;
  }
}

function saveView(key: string, view: ViewState, size: { w: number; h: number }) {
  if (!key || !size.w || !size.h) return;
  try {
    const payload: SavedView = {
      scale: view.scale,
      cx: (size.w / 2 - view.tx) / view.scale,
      cy: (size.h / 2 - view.ty) / view.scale
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // localStorage 不可用时只保留当前会话。
  }
}

function textPosition(node: LayoutNode) {
  return {
    x: node.kind === 'root' ? node.w / 2 : node.padX,
    anchor: node.kind === 'root' ? ('middle' as const) : ('start' as const),
    y: (node.h - node.lines.length * node.lineHeight) / 2 + node.fontSize * 0.82
  };
}

function weakBadgeLabel(node: LayoutNode) {
  return node.weakCount > 1 ? `薄弱 ${node.weakCount}` : '薄弱';
}

function badgeWidth(label: string) {
  return Array.from(label).length * 10 + 14;
}

function toggleWidth(node: LayoutNode) {
  if (!node.collapsed) return 20;
  return node.hiddenCount > 9 ? 34 : 28;
}

export function MindMapView({ map, taskId, courseId, roundNo, mindmapPath }: Props) {
  const model = useMemo(() => normalizeMindmap(map), [map]);
  const measurer = useMemo(() => createTextMeasurer(), []);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => defaultCollapsed(model));
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [fonts, setFonts] = useState<FontFamilies>(DEFAULT_FONTS);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<ViewState>({ scale: 1, tx: 0, ty: 0 });
  const [viewReady, setViewReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [themeRev, setThemeRev] = useState(0);
  const [exportState, setExportState] = useState<ExportState>({ status: 'idle' });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef(view);
  const prevSizeRef = useRef(size);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startView: ViewState;
    moved: boolean;
  } | null>(null);
  const exportSigRef = useRef('');
  const exportFnRef = useRef<(silent: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const persistKey = useMemo(() => {
    const cid = courseId ?? model.courseId;
    const rn = roundNo ?? model.round;
    return cid && rn ? `${VIEW_KEY_PREFIX}.${cid}.${rn}` : '';
  }, [courseId, model.courseId, model.round, roundNo]);

  const layout = useMemo(
    () => computeLayout(model, collapsed, measurer, fonts),
    [model, collapsed, measurer, fonts]
  );
  const fullLayout = useMemo(
    () => computeLayout(model, EMPTY_COLLAPSED, measurer, fonts),
    [model, measurer, fonts]
  );

  useEffect(() => {
    setCollapsed(defaultCollapsed(model));
  }, [model]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => setSize({ w: element.clientWidth, h: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const styles = getComputedStyle(element);
    const body = styles.getPropertyValue('--cc-font').trim() || DEFAULT_FONTS.body;
    const display = styles.getPropertyValue('--cc-font-display').trim() || DEFAULT_FONTS.display;
    setFonts((previous) =>
      previous.body === body && previous.display === display ? previous : { body, display }
    );
  }, [themeRev]);

  useEffect(() => {
    const shell = containerRef.current?.closest('.shell');
    if (!shell) return;
    const observer = new MutationObserver(() => setThemeRev((value) => value + 1));
    observer.observe(shell, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  // 首次进入：有上次视图就恢复，否则自动适应画布。
  useEffect(() => {
    if (viewReady || !size.w || !size.h) return;
    const saved = loadSavedView(persistKey);
    if (saved) {
      setView({
        scale: saved.scale,
        tx: size.w / 2 - saved.cx * saved.scale,
        ty: size.h / 2 - saved.cy * saved.scale
      });
    } else {
      setView(fitView(layout.bbox, size));
    }
    setViewReady(true);
  }, [layout.bbox, persistKey, size, viewReady]);

  // 窗口尺寸变化时保持视野中心，避免缩放平移丢失。
  useEffect(() => {
    const previous = prevSizeRef.current;
    prevSizeRef.current = size;
    if (!viewReady || !previous.w || !previous.h) return;
    if (previous.w === size.w && previous.h === size.h) return;
    setView((current) => {
      const cx = (previous.w / 2 - current.tx) / current.scale;
      const cy = (previous.h / 2 - current.ty) / current.scale;
      return {
        scale: current.scale,
        tx: size.w / 2 - cx * current.scale,
        ty: size.h / 2 - cy * current.scale
      };
    });
  }, [size, viewReady]);

  useEffect(() => {
    if (!viewReady) return;
    const timer = window.setTimeout(() => saveView(persistKey, view, size), 240);
    return () => window.clearTimeout(timer);
  }, [persistKey, size, view, viewReady]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!viewReady) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0015);
      setView((current) => {
        const nextScale = clamp(current.scale * factor, ZOOM_MIN, ZOOM_MAX);
        const ratio = nextScale / current.scale;
        return clampView(
          {
            scale: nextScale,
            tx: px - (px - current.tx) * ratio,
            ty: py - (py - current.ty) * ratio
          },
          layout.bbox,
          size
        );
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [layout.bbox, size, viewReady]);

  const fit = useCallback(() => {
    setView(fitView(layout.bbox, size));
  }, [layout.bbox, size]);

  const zoomBy = useCallback(
    (factor: number) => {
      if (!size.w || !size.h) return;
      const px = size.w / 2;
      const py = size.h / 2;
      setView((current) => {
        const nextScale = clamp(current.scale * factor, ZOOM_MIN, ZOOM_MAX);
        const ratio = nextScale / current.scale;
        return clampView(
          {
            scale: nextScale,
            tx: px - (px - current.tx) * ratio,
            ty: py - (py - current.ty) * ratio
          },
          layout.bbox,
          size
        );
      });
    },
    [layout.bbox, size]
  );

  const toggleNode = useCallback((id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const collapsibleIds = useMemo(
    () => model.nodes.filter((node) => node.id !== model.root && node.children.length).map((node) => node.id),
    [model]
  );
  const allCollapsed =
    collapsibleIds.length > 0 && collapsibleIds.every((id) => collapsed.has(id));

  const toggleAll = useCallback(() => {
    setCollapsed((previous) => {
      if (collapsibleIds.length && collapsibleIds.every((id) => previous.has(id))) return new Set();
      return new Set(collapsibleIds);
    });
  }, [collapsibleIds]);

  const ancestors = useMemo(() => {
    if (!hoverId) return null;
    const set = new Set<string>();
    let cursor: string | null = hoverId;
    let guard = 0;
    while (cursor && guard <= model.nodes.length) {
      set.add(cursor);
      cursor = model.byId.get(cursor)?.parent ?? null;
      guard += 1;
    }
    return set;
  }, [hoverId, model]);

  const runExport = useCallback(
    async (silent: boolean) => {
      const bridge = typeof window !== 'undefined' ? window.cc : undefined;
      if (!bridge?.reviewMindmapExport) {
        if (!silent) setExportState({ status: 'error', message: '当前环境不支持写入课程资料目录' });
        return;
      }
      if (!courseId || !roundNo) {
        if (!silent) setExportState({ status: 'error', message: '缺少课程或轮次信息' });
        return;
      }
      if (!silent) setExportState({ status: 'working' });
      try {
        const palette = readPalette(containerRef.current);
        const svg = buildStandaloneSvg(fullLayout, model, palette, fonts);
        const json = JSON.stringify(map, null, 2);
        const result = await bridge.reviewMindmapExport({ courseId, roundNo, svg, json, mindmapPath });
        if (result?.ok) {
          setExportState({ status: 'ok', path: result.path });
        } else {
          setExportState({ status: 'error', message: result?.message || '导出失败' });
        }
      } catch (error) {
        setExportState({
          status: 'error',
          message: error instanceof Error ? error.message : '导出失败'
        });
      }
    },
    [courseId, fonts, fullLayout, map, model, roundNo]
  );

  useEffect(() => {
    exportFnRef.current = runExport;
  }, [runExport]);

  // 首次打开与主题切换时自动导出；同名文件覆盖，不堆版本。
  useEffect(() => {
    if (!viewReady || !courseId || !roundNo) return;
    const bridge = typeof window !== 'undefined' ? window.cc : undefined;
    if (!bridge?.reviewMindmapExport) return;
    const signature = `${themeRev}|${courseId}|${roundNo}|${model.title}|${fullLayout.nodes.length}`;
    if (exportSigRef.current === signature) return;
    exportSigRef.current = signature;
    const timer = window.setTimeout(() => void exportFnRef.current(true), 420);
    return () => window.clearTimeout(timer);
  }, [courseId, fullLayout.nodes.length, model.title, roundNo, themeRev, viewReady]);

  function onCanvasPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((event.target as Element).closest('.mm-node')) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startView: viewRef.current,
      moved: false
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onCanvasPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    setDragging(true);
    setView(
      clampView(
        { scale: drag.startView.scale, tx: drag.startView.tx + dx, ty: drag.startView.ty + dy },
        layout.bbox,
        size
      )
    );
  }

  function endCanvasDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  const edgeInPath = (edge: LayoutEdge) => {
    if (!ancestors) return true;
    if (edge.kind === 'evidence') return ancestors.has(edge.from) || ancestors.has(edge.to);
    return ancestors.has(edge.from) && ancestors.has(edge.to);
  };

  const exportText =
    exportState.status === 'ok'
      ? `已自动导出 SVG${exportState.path ? ` · ${exportState.path.split(/[\\/]/).pop()}` : ''}`
      : exportState.status === 'working'
        ? '正在导出 SVG…'
        : exportState.status === 'error'
          ? `导出失败：${exportState.message || '未知原因'}`
          : '';

  return (
    <div className="mm-shell" data-task={taskId ?? undefined}>
      <div className="mm-toolbar">
        <div className="mm-heading">
          <strong>{model.title || '复习导图'}</strong>
          <span>
            {layout.visible}/{layout.total} 节点 · 第 {roundNo ?? model.round ?? 1} 轮
          </span>
        </div>
        <div className="mm-actions">
          <button type="button" className="mm-btn" title="缩小" onClick={() => zoomBy(1 / 1.18)}>
            −
          </button>
          <button
            type="button"
            className="mm-btn mm-scale"
            title="滚轮以光标为中心缩放：deltaY 每 100 约 1.16×，范围 0.3×–2×；点击适应画布"
            onClick={fit}
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button type="button" className="mm-btn" title="放大" onClick={() => zoomBy(1.18)}>
            +
          </button>
          <button type="button" className="mm-btn" onClick={fit}>
            适应画布
          </button>
          <button type="button" className="mm-btn" onClick={toggleAll}>
            {allCollapsed ? '展开全部' : '折叠全部'}
          </button>
          <button type="button" className="mm-btn" disabled={exportState.status === 'working'} onClick={() => void runExport(false)}>
            {exportState.status === 'working' ? '导出中…' : '导出 SVG'}
          </button>
          {exportState.status === 'ok' && exportState.path ? (
            <button type="button" className="mm-btn" onClick={() => void window.cc?.openPath(exportState.path || '')}>
              打开 SVG
            </button>
          ) : null}
          {courseId ? (
            <button type="button" className="mm-btn" onClick={() => void window.cc?.revealArtifacts(courseId)}>
              文件夹
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="mm-viewport"
        ref={containerRef}
        onPointerDown={onCanvasPointerDown}
        onPointerMove={onCanvasPointerMove}
        onPointerUp={endCanvasDrag}
        onPointerCancel={endCanvasDrag}
      >
        <svg className={`mm-svg ${dragging ? 'is-dragging' : ''} ${ancestors ? 'mm-has-hover' : ''}`} role="img" aria-label={model.title}>
          <defs>
            <marker
              id="mm-arrow"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path className="mm-arrow" d="M0,0 L10,5 L0,10 z" />
            </marker>
          </defs>
          <g transform={`translate(${view.tx} ${view.ty}) scale(${view.scale})`}>
            <g className="mm-edges">
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.path}
                  data-from={edge.from}
                  data-to={edge.to}
                  className={[
                    'mm-edge',
                    `mm-edge-${edge.kind}`,
                    edge.kind === 'tree' ? `mm-tone-${edge.tone}` : '',
                    edgeInPath(edge) ? 'is-path' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  markerEnd={edge.arrow ? 'url(#mm-arrow)' : undefined}
                />
              ))}
            </g>
            <g className="mm-nodes">
              {layout.nodes.map((node) => {
                const text = textPosition(node);
                const width = badgeWidth(weakBadgeLabel(node));
                const tWidth = toggleWidth(node);
                const toggleX = node.dir > 0 ? node.w + 3 : -tWidth - 3;
                const isPath = !ancestors || ancestors.has(node.id);
                const canToggle = node.id !== model.root && node.childCount > 0;
                return (
                  <g
                    key={node.id}
                    data-node-id={node.id}
                    className={[
                      'mm-node',
                      `mm-node-${node.kind}`,
                      node.weak ? 'is-weak' : '',
                      isPath ? 'is-path' : '',
                      node.collapsed ? 'is-collapsed' : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    transform={`translate(${node.x} ${node.y})`}
                    tabIndex={0}
                    role="button"
                    aria-label={`${node.label}${node.weak ? `（${weakBadgeLabel(node)}）` : ''}`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerEnter={() => setHoverId(node.id)}
                    onPointerLeave={() => setHoverId((current) => (current === node.id ? null : current))}
                    onDoubleClick={() => {
                      if (canToggle) toggleNode(node.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        if (canToggle) toggleNode(node.id);
                      }
                    }}
                  >
                    <title>
                      {node.weak && node.weakCount > 1
                        ? `${node.label}（${weakBadgeLabel(node)}）`
                        : node.label}
                    </title>
                    {node.kind === 'root' ? (
                      <rect
                        className="mm-root-glow"
                        x={-12}
                        y={-12}
                        width={node.w + 24}
                        height={node.h + 24}
                        rx={28}
                      />
                    ) : null}
                    {node.kind === 'branch' ? (
                      <rect
                        className={`mm-accent ${node.weak ? 'is-weak' : `tone-${node.tone}`}`}
                        x={0}
                        y={8}
                        width={4}
                        height={Math.max(4, node.h - 16)}
                        rx={2}
                      />
                    ) : null}
                    <rect className="mm-card" width={node.w} height={node.h} rx={node.radius} />
                    <text
                      className="mm-label"
                      x={text.x}
                      y={text.y}
                      textAnchor={text.anchor}
                      fontSize={node.fontSize}
                      fontWeight={node.weight}
                    >
                      {node.lines.map((line, index) => (
                        <tspan key={`${node.id}-${index}`} x={text.x} y={text.y + index * node.lineHeight}>
                          {line}
                        </tspan>
                      ))}
                    </text>
                    {node.weak ? (
                      <g transform={`translate(${node.w - width} -8)`}>
                        <rect className="mm-badge" width={width} height={17} rx={8.5} />
                        <text className="mm-badge-text" x={width / 2} y={12.2} textAnchor="middle">
                          {weakBadgeLabel(node)}
                        </text>
                      </g>
                    ) : null}
                    {canToggle ? (
                      <g
                        className="mm-toggle"
                        transform={`translate(${toggleX} ${node.h / 2 - 9})`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleNode(node.id);
                        }}
                      >
                        <rect className="mm-toggle-card" width={tWidth} height={18} rx={9} />
                        <text className="mm-toggle-text" x={tWidth / 2} y={12.6} textAnchor="middle">
                          {node.collapsed ? `+${node.hiddenCount}` : '−'}
                        </text>
                      </g>
                    ) : null}
                  </g>
                );
              })}
            </g>
          </g>
        </svg>
        {!viewReady ? <div className="mm-loading">正在布局…</div> : null}
      </div>

      <div className="mm-foot">
        <div className="mm-legend">
          <span className="mm-legend-item">
            <i className="dot root" />中心
          </span>
          <span className="mm-legend-item">
            <i className="dot branch" />分支
          </span>
          <span className="mm-legend-item">
            <i className="dot point" />要点
          </span>
          <span className="mm-legend-item">
            <i className="dot clue" />线索
          </span>
          <span className="mm-legend-item">
            <i className="dot weak" />薄弱
          </span>
        </div>
        <div className="mm-foot-right">
          <span className={`mm-export is-${exportState.status}`}>{exportText}</span>
          <span className="mm-hint">滚轮以光标为中心缩放 0.3×–2× · 拖拽空白平移</span>
          {mindmapPath ? <span className="mm-path" title={mindmapPath}>JSON 已同步</span> : null}
        </div>
      </div>
    </div>
  );
}
