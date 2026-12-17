/**
 * 带时间锚点的 Markdown 双链导出。
 * 一课程一索引（index.md）+ 一知识点一文件（kp/*.md）+ wiki 双链（可选标准 Markdown 链接），
 * 媒体统一放 assets/，路径全部相对，整个目录可以整体移动。
 */
import { buildSeekUrl } from '@cc/shared/time';
import { displayTime, stripTags } from './pack.mjs';
import { linkKindLabel } from './note.mjs';

const FORMAT_VERSION = 'md-v2';
/** 文件名里的标题最多保留多少字，避免 Windows 260 字符路径限制 */
const NAME_LIMIT = 40;
const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 文件名去非法字符并截断；同一课程内重名由调用方补 -kp<id> */
export function fileBaseOf(kp) {
  const title = String(kp.title || '')
    .replace(/\[[tbs]:\d+\]/g, '')
    .replace(ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_LIMIT)
    .trim();
  const seq = String(Number(kp.seq) || Number(kp.id) || 0).padStart(4, '0');
  return `KP-${seq}${title ? `-${title.replace(/\s+/g, '-')}` : ''}`;
}

/** 同一课程内重名时追加 -kp<id>，保证双链目标唯一 */
export function nameMapOf(kps) {
  const map = new Map();
  const used = new Set();
  for (const kp of kps) {
    let base = fileBaseOf(kp);
    if (used.has(base)) base = `${base}-kp${kp.id}`;
    used.add(base);
    map.set(kp.id, base);
  }
  return map;
}

function labelOf(kp) {
  return `KP-${String(Number(kp.seq) || Number(kp.id) || 0).padStart(4, '0')} ${stripTags(kp.title)}`.trim();
}

function linkOf(kp, names, mode) {
  const base = names.get(kp.id);
  const label = labelOf(kp);
  if (mode === 'markdown') return `[${label}](../kp/${base}.md)`;
  // 别名写法保证 Obsidian 一定命中文件名，同时展示带序号的可读文本
  return `[[${base}|${label}]]`;
}

function yamlString(value) {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function cell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function codeFenceLang(text) {
  const body = String(text || '');
  if (/(public\s+static|System\.out|class\s+[A-Z]\w*|String\[\]|import\s+java)/.test(body)) return 'java';
  if (/(def\s+\w+|import\s+\w+$|print\()/.test(body)) return 'python';
  if (/(function\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|=>)/.test(body)) return 'javascript';
  return '';
}

/** 知识点锚点：取知识点起点，而不是某一句话的证据时间 */
function anchorOfKp(course, kp, reliable, durationMs) {
  const startMs = Math.max(0, Math.round(Number(kp.startMs) || 0));
  const text = reliable ? displayTime(startMs) : `约 ${displayTime(startMs)}`;
  const url = reliable ? buildSeekUrl(course.url, startMs, durationMs) : null;
  return { text, url, reliable, startMs };
}

/**
 * @param {{
 *   course: any, kp: any, section: Record<string, any>,
 *   anchors: any[], names: Map<number,string>, kps: any[],
 *   sectionOf: (kp:any)=>Record<string, any>,
 *   media: {file:string, caption:string}|null,
 *   mode: 'wiki'|'markdown', relatedById: Map<number, any>
 * }} input
 */
export function renderKpNote({ course, kp, section, anchors, names, kps, media, mode, relatedById, reliable, durationMs }) {
  const courseTitle = String(course.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
  const top = anchorOfKp(course, kp, reliable, durationMs);
  const anchorText = top.url ? `[${top.text}](${top.url})` : top.text;
  const lines = [
    '---',
    'studymate: 1',
    `course: ${yamlString(courseTitle)}`,
    `course_fingerprint: ${yamlString(String(course.fingerprint || '').slice(0, 12))}`,
    `kp_id: ${Number(kp.id)}`,
    `kp_seq: ${Number(kp.seq) || 0}`,
    `anchor: ${yamlString(top.text)}`,
    `anchor_ms: ${Math.max(0, Math.round(Number(kp.startMs) || 0))}`,
    `anchor_reliable: ${top.reliable ? 'true' : 'false'}`
  ];
  if (top.url) lines.push(`anchor_url: ${yamlString(top.url)}`);
  const tags = Array.isArray(kp.tags) ? kp.tags.filter(Boolean) : [];
  lines.push(`tags: [${tags.map(yamlString).join(', ')}]`);
  lines.push(`format_version: ${FORMAT_VERSION}`);
  lines.push('---', '');
  lines.push(`# ${stripTags(kp.title) || labelOf(kp)}`, '');
  lines.push(`> 视频位置：${anchorText} · 第 ${Number(kp.seq) || 0} 节`, '');

  const summary = stripTags(section.summary || kp.summary || '');
  if (summary) lines.push('## 一句话', '', summary, '');

  const explainParts = [];
  // 笔记深度（v20）：详细版的讲解来自 kp_note，优先于简洁版的三段式
  const deep = stripTags(section.explanationText || '');
  if (deep) explainParts.push(deep);
  for (const key of ['problem', 'idea']) {
    const value = stripTags(section[key] || '');
    if (value) explainParts.push(value);
  }
  const steps = (section.steps || []).map((item) => stripTags(item)).filter(Boolean);
  if (steps.length) explainParts.push('', ...steps.map((item) => `- ${item}`));
  if (!explainParts.length && (kp.points || []).length) {
    explainParts.push(...kp.points.map((item) => `- ${stripTags(item)}`));
  }
  if (explainParts.length) lines.push('## 讲解', '', ...explainParts, '');

  const example = stripTags(section.example || section.code || '');
  if (example) {
    const lang = codeFenceLang(example);
    lines.push('## 例子', '', `\`\`\`${lang}`, example.trimEnd(), '```', '');
  }

  const pitfalls = (section.pitfalls || []).map((item) => stripTags(item)).filter(Boolean);
  if (pitfalls.length) lines.push('## 易错', '', ...pitfalls.map((item) => `- ${item}`), '');

  const relations = [];
  const linked = new Set();
  // 笔记深度（v20）：kp_relation 的关联带理由；与相邻节重合时把理由并到那一行，不丢语义
  const links = Array.isArray(section.links) ? section.links : [];
  const linkOfKp = new Map(links.map((link) => [Number(link.toKpId), link]));
  const reasonOf = (id) => {
    const link = linkOfKp.get(Number(id));
    return link?.reason ? ` —— ${stripTags(link.reason)}` : '';
  };
  const index = kps.findIndex((item) => item.id === kp.id);
  if (index > 0) {
    const prev = kps[index - 1];
    linked.add(prev.id);
    relations.push(`- 上一节：${linkOf(prev, names, mode)}（${displayTime(prev.startMs)}）${reasonOf(prev.id)}`);
  }
  if (index >= 0 && index + 1 < kps.length) {
    const next = kps[index + 1];
    linked.add(next.id);
    relations.push(`- 下一节：${linkOf(next, names, mode)}（${displayTime(next.startMs)}）${reasonOf(next.id)}`);
  }
  const related = relatedById?.get(Number(kp.relatedKpId));
  if (related && related.id !== kp.id && !linked.has(related.id)) {
    relations.push(`- 关联：${linkOf(related, names, mode)}（${displayTime(related.startMs)}）${reasonOf(related.id)}`);
  }
  const byId = new Map(kps.map((item) => [item.id, item]));
  for (const link of links) {
    const target = byId.get(Number(link.toKpId));
    if (!target || target.id === kp.id || linked.has(target.id)) continue;
    linked.add(target.id);
    relations.push(
      `- ${linkKindLabel(link.kind)}：${linkOf(target, names, mode)}${link.reason ? ` —— ${stripTags(link.reason)}` : ''}`
    );
  }
  if (relations.length) lines.push('## 关联', '', ...relations, '');

  const evidence = [];
  for (const anchor of anchors.slice(0, 4)) {
    const time = anchor.url ? `[${anchor.display}](${anchor.url})` : anchor.display;
    if (anchor.kind === 'transcript') {
      const quote = String(anchor.quote || '').replace(/\r?\n/g, ' ').trim();
      evidence.push(`- ${time} 字幕：${quote ? `“${quote.slice(0, 120)}”` : '（无原文）'}`);
    } else {
      evidence.push(`- ${time} ${anchor.kind === 'board' ? '板书' : '课件'}`);
    }
  }
  if (evidence.length) lines.push('## 证据', '', ...evidence, '');

  if (media) {
    lines.push(`![${cell(media.caption || '板书')}](../assets/${media.file})`, '');
  } else if (section.code || pitfalls.length) {
    lines.push('> 板书图缺失：本知识点没有可用的板书/课件截图。', '');
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export function renderIndex({ course, kps, sections, names, meta, mode, reliable }) {
  const courseTitle = String(course.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
  const durationMs = Number(meta.durationMs || 0);
  const lines = [
    '---',
    'studymate: 1',
    `course: ${yamlString(courseTitle)}`,
    `course_fingerprint: ${yamlString(String(course.fingerprint || '').slice(0, 12))}`,
    `kps: ${kps.length}`,
    `generated_at: ${yamlString(new Date(Number(meta.generatedAt) || Date.now()).toISOString())}`,
    `format_version: ${FORMAT_VERSION}`,
    '---',
    '',
    `# ${courseTitle}`,
    '',
    `> 共 ${kps.length} 个知识点 · 课程时长 ${displayTime(meta.durationMs || 0)} · 本机生成，未上传。`,
    '',
    '## 知识点索引',
    '',
    '| # | 知识点 | 视频位置 | 一句话 |',
    '|---|---|---|---|'
  ];
  for (const kp of kps) {
    const anchor = anchorOfKp(course, kp, reliable, durationMs);
    const timeText = anchor.url ? `[${anchor.text}](${anchor.url})` : anchor.text;
    const summary = stripTags(sections.get(kp.id)?.summary || kp.summary || '');
    lines.push(
      `| ${Number(kp.seq) || 0} | ${linkOf(kp, names, mode)} | ${timeText} | ${cell(summary.slice(0, 60))} |`
    );
  }
  lines.push('');
  return `${lines.join('\n').trimEnd()}\n`;
}

export { FORMAT_VERSION as MD_FORMAT_VERSION };
