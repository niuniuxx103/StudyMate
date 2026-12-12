/**
 * 独立 SVG 导出：把当前主题的 --cc-* 计算值快照成具体色值，
 * 保证离开应用后双击仍能按原主题显示，不依赖 CSS 变量。
 */

import type { FontFamilies, LayoutNode, MindMapLayout } from './layout';
import type { MindMapModel } from './types';

const PALETTE_KEYS = [
  '--cc-map-bg',
  '--cc-surface',
  '--cc-surface-soft',
  '--cc-surface-sunken',
  '--cc-primary',
  '--cc-primary-mask',
  '--cc-primary-line',
  '--cc-text',
  '--cc-text-2',
  '--cc-line',
  '--cc-line-strong',
  '--cc-warn-soft',
  '--cc-warn-line',
  '--cc-warn-ink',
  '--cc-danger-soft',
  '--cc-danger-line',
  '--cc-danger-strong',
  '--cc-danger-solid',
  '--cc-on-danger',
  '--cc-on-primary',
  '--cc-map-1',
  '--cc-map-2',
  '--cc-map-3',
  '--cc-map-4',
  '--cc-map-5'
] as const;

type PaletteKey = (typeof PALETTE_KEYS)[number];
export type MapPalette = Record<PaletteKey, string>;

const FALLBACK: MapPalette = {
  '--cc-map-bg': '#f7faf8',
  '--cc-surface': '#ffffff',
  '--cc-surface-soft': '#fcfdfb',
  '--cc-surface-sunken': '#f7faf8',
  '--cc-primary': '#2f9e63',
  '--cc-primary-mask': 'rgba(88, 184, 132, 0.14)',
  '--cc-primary-line': '#b8ddc8',
  '--cc-text': '#1f2328',
  '--cc-text-2': '#5b6570',
  '--cc-line': '#e3efe7',
  '--cc-line-strong': '#cfe3d6',
  '--cc-warn-soft': '#fff8e6',
  '--cc-warn-line': '#f5e3b0',
  '--cc-warn-ink': '#8a6a12',
  '--cc-danger-soft': '#fff3f3',
  '--cc-danger-line': '#e7bcbc',
  '--cc-danger-strong': '#b64242',
  '--cc-danger-solid': '#b64242',
  '--cc-on-danger': '#ffffff',
  '--cc-on-primary': '#ffffff',
  '--cc-map-1': '#2f9e63',
  '--cc-map-2': '#3b82a0',
  '--cc-map-3': '#c08a2e',
  '--cc-map-4': '#8a6fb0',
  '--cc-map-5': '#b76b6b'
};

export function readPalette(element: Element | null): MapPalette {
  const target = element ?? (typeof document !== 'undefined' ? document.documentElement : null);
  const styles = target ? getComputedStyle(target) : null;
  const palette = { ...FALLBACK };
  if (!styles) return palette;
  for (const key of PALETTE_KEYS) {
    const value = styles.getPropertyValue(key).trim();
    if (value) palette[key] = value;
  }
  return palette;
}

function escapeXml(value: string) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function weakBadgeWidth(label: string) {
  return Array.from(label).length * 10 + 14;
}

function textMarkup(node: LayoutNode) {
  const isRoot = node.kind === 'root';
  const x = isRoot ? node.w / 2 : node.padX;
  const anchor = isRoot ? 'middle' : 'start';
  const startY =
    (node.h - node.lines.length * node.lineHeight) / 2 + node.fontSize * 0.82;
  return node.lines
    .map(
      (line, index) =>
        `<tspan x="${x}" y="${(startY + index * node.lineHeight).toFixed(2)}">${escapeXml(line)}</tspan>`
    )
    .join('');
}

function nodeMarkup(node: LayoutNode) {
  const classes = [`mm-node`, `mm-${node.kind}`];
  if (node.weak) classes.push('mm-weak');
  const weakLabel = node.weakCount > 1 ? `薄弱 ${node.weakCount}` : '薄弱';
  const badgeW = weakBadgeWidth(weakLabel);
  const cardClass =
    node.kind === 'root'
      ? 'mm-card mm-root-card'
      : node.weak
        ? 'mm-card mm-branch-card mm-weak-card'
        : node.kind === 'branch'
          ? 'mm-card mm-branch-card'
          : node.kind === 'point'
            ? 'mm-card mm-point-card'
            : 'mm-card mm-clue-card';
  const labelClass =
    node.kind === 'root'
      ? 'mm-label mm-root-label'
      : node.weak
        ? 'mm-label mm-weak-label'
        : node.kind === 'branch'
          ? 'mm-label mm-branch-label'
          : node.kind === 'point'
            ? 'mm-label mm-point-label'
            : 'mm-label mm-clue-label';

  const accent =
    node.kind === 'branch'
      ? `<rect class="mm-accent mm-accent-${node.weak ? 'weak' : node.tone}" x="0" y="8" width="4" height="${Math.max(4, node.h - 16)}" rx="2"/>`
      : '';

  const glow =
    node.kind === 'root'
      ? `<rect class="mm-root-glow" x="-12" y="-12" width="${node.w + 24}" height="${node.h + 24}" rx="28"/>`
      : '';

  const badge = node.weak
    ? `<g transform="translate(${node.w - badgeW}, -8)">
         <rect class="mm-badge" width="${badgeW}" height="17" rx="8.5"/>
         <text class="mm-badge-text" x="${badgeW / 2}" y="12.2" text-anchor="middle">${escapeXml(weakLabel)}</text>
       </g>`
    : '';

  return `<g class="${classes.join(' ')}" transform="translate(${node.x.toFixed(2)} ${node.y.toFixed(2)})">
    <title>${escapeXml(node.weak && node.weakCount > 1 ? `${node.label}（${weakLabel}）` : node.label)}</title>
    ${glow}
    ${accent}
    <rect class="${cardClass}" width="${node.w}" height="${node.h}" rx="${node.radius}"/>
    ${badge}
    <text class="${labelClass}" font-size="${node.fontSize}" font-weight="${node.weight}">${textMarkup(node)}</text>
  </g>`;
}

export function buildStandaloneSvg(
  layout: MindMapLayout,
  model: MindMapModel,
  palette: MapPalette,
  fonts: FontFamilies
): string {
  const p = palette;
  const bbox = layout.bbox;
  const width = Math.max(1, Math.ceil(bbox.w));
  const height = Math.max(1, Math.ceil(bbox.h));
  const title = model.title || '复习导图';

  const edgeMarkup = layout.edges
    .map((edge) => {
      const classes = ['mm-edge', `mm-edge-${edge.kind}`];
      if (edge.kind === 'tree') classes.push(`mm-edge-tone-${edge.tone}`);
      const marker = edge.arrow ? ' marker-end="url(#mm-arrow)"' : '';
      return `<path class="${classes.join(' ')}" d="${edge.path}"${marker}/>`;
    })
    .join('\n');

  const toneRules = [1, 2, 3, 4, 5]
    .map(
      (tone) =>
        `.mm-accent-${tone}{fill:${p[`--cc-map-${tone}` as PaletteKey]}}` +
        `.mm-edge-tone-${tone}{stroke:${p[`--cc-map-${tone}` as PaletteKey]}}`
    )
    .join('\n');

  const style = `
    .mm-label{font-family:${fonts.body};letter-spacing:0.01em}
    .mm-root-label{font-family:${fonts.display};fill:${p['--cc-on-primary']}}
    .mm-branch-label{fill:${p['--cc-text']}}
    .mm-point-label{fill:${p['--cc-text-2']}}
    .mm-clue-label{fill:${p['--cc-warn-ink']}}
    .mm-weak-label{fill:${p['--cc-danger-strong']}}
    .mm-root-glow{fill:${p['--cc-primary-mask']}}
    .mm-root-card{fill:${p['--cc-primary']};stroke:${p['--cc-primary-line']};stroke-width:1}
    .mm-branch-card{fill:${p['--cc-surface']};stroke:${p['--cc-line-strong']};stroke-width:1.1}
    .mm-point-card{fill:${p['--cc-surface-sunken']};stroke:${p['--cc-line']};stroke-width:1}
    .mm-clue-card{fill:${p['--cc-warn-soft']};stroke:${p['--cc-warn-line']};stroke-width:1.2;stroke-dasharray:6 4}
    .mm-weak-card{fill:${p['--cc-danger-soft']};stroke:${p['--cc-danger-line']};stroke-width:1.2}
    .mm-accent-weak{fill:${p['--cc-danger-solid']}}
    ${toneRules}
    .mm-edge{fill:none;stroke-linecap:round}
    .mm-edge-tree{stroke-width:1.35}
    .mm-edge-evidence{stroke:${p['--cc-warn-line']};stroke-width:1.5;stroke-dasharray:6 5}
    .mm-badge{fill:${p['--cc-danger-solid']}}
    .mm-badge-text{font-family:${fonts.body};font-size:10px;font-weight:600;fill:${p['--cc-on-danger']}}
  `;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${bbox.x.toFixed(2)} ${bbox.y.toFixed(2)} ${bbox.w.toFixed(2)} ${bbox.h.toFixed(2)}" role="img" aria-label="${escapeXml(title)}">
  <title>${escapeXml(title)}</title>
  <defs>
    <marker id="mm-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${p['--cc-warn-ink']}"/>
    </marker>
  </defs>
  <style>${style}</style>
  <rect class="mm-bg" x="${bbox.x}" y="${bbox.y}" width="${bbox.w}" height="${bbox.h}" fill="${p['--cc-map-bg']}"/>
  <g class="mm-edges">${edgeMarkup}</g>
  <g class="mm-nodes">${layout.nodes.map(nodeMarkup).join('\n')}</g>
</svg>`;
}
