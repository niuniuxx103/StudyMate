import { useMemo, useState, type ReactNode } from 'react';

/**
 * 轻量 Markdown 渲染：只覆盖对话需要的子集（标题、列表、表格、引用、围栏代码、行内样式）。
 * 不引入第三方依赖，代码块带语言标签与复制按钮。
 */

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    return;
  }
  fallbackCopy(text);
}

function fallbackCopy(text: string) {
  const box = document.createElement('textarea');
  box.value = text;
  box.style.position = 'fixed';
  box.style.opacity = '0';
  document.body.appendChild(box);
  box.select();
  try {
    document.execCommand('copy');
  } catch {
    /* 剪贴板不可用时静默失败 */
  }
  document.body.removeChild(box);
}

function inline(text: string, prefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = re.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const key = `${prefix}-i${index++}`;
    if (match[1] != null) {
      nodes.push(
        <code key={key} className="md-inline-code">
          {match[1]}
        </code>
      );
    } else if (match[2] != null) {
      nodes.push(<strong key={key}>{match[2]}</strong>);
    } else if (match[3] != null) {
      nodes.push(<em key={key}>{match[3]}</em>);
    } else if (match[4] != null && match[5]) {
      nodes.push(
        <a key={key} href={match[5]} target="_blank" rel="noreferrer">
          {match[4]}
        </a>
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className="code-copy"
          onClick={() => {
            copyText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="code-body">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function splitRow(line: string) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSep(line: string) {
  return /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-');
}

function MarkdownTable({ head, rows, prefix }: { head: string[]; rows: string[][]; prefix: string }) {
  return (
    <div className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th key={`${prefix}-h${i}`}>{inline(cell, `${prefix}-h${i}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={`${prefix}-r${r}`}>
              {head.map((_, c) => (
                <td key={`${prefix}-r${r}c${c}`}>{inline(row[c] || '', `${prefix}-r${r}c${c}`)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Markdown({ source }: { source: string }) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trimStart().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(<CodeBlock key={`b${key++}`} lang={lang} code={code.join('\n')} />);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = inline(heading[2], `b${key}`);
      const hKey = `b${key++}`;
      if (level <= 2) blocks.push(<h3 key={hKey} className="md-heading md-h1">{content}</h3>);
      else if (level === 3) blocks.push(<h4 key={hKey} className="md-heading md-h2">{content}</h4>);
      else blocks.push(<h5 key={hKey} className="md-heading md-h3">{content}</h5>);
      i += 1;
      continue;
    }

    if (/^\s*([-*+])\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+])\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`b${key++}`} className="md-list">
          {items.map((item, idx) => (
            <li key={`l${idx}`}>{inline(item, `b${key}-${idx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`b${key++}`} className="md-list">
          {items.map((item, idx) => (
            <li key={`l${idx}`}>{inline(item, `b${key}-${idx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    if (line.trimStart().startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`b${key++}`} className="md-quote">
          {inline(quote.join(' '), `b${key}`)}
        </blockquote>
      );
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push(<MarkdownTable key={`b${key++}`} head={head} rows={rows} prefix={`b${key}`} />);
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s-]*$/.test(line)) {
      blocks.push(<hr key={`b${key++}`} className="md-hr" />);
      i += 1;
      continue;
    }

    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*([-*+])\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>') &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`b${key++}`} className="md-p">
        {para.map((row, idx) => (
          <span key={`p${idx}`}>
            {inline(row, `b${key}-${idx}`)}
            {idx < para.length - 1 ? <br /> : null}
          </span>
        ))}
      </p>
    );
  }

  return <div className="md">{blocks}</div>;
}

/**
 * 流式 Markdown：把已经稳定的前缀（最后一个独立空行之前）缓存起来，
 * 只重新解析仍在增长的尾部，避免每个增量都重解全量文本造成长回答卡顿。
 * 空行切分刻意避开代码围栏和表格，保证渲染结果与一次性渲染一致。
 */
function stableCut(source: string) {
  const lines = source.split('\n');
  let fence = false;
  let offset = 0;
  let cut = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) fence = !fence;
    const next = lines[i + 1] || '';
    if (!fence && !line.trim() && i < lines.length - 2 && !next.includes('|')) {
      cut = offset + line.length + 1;
    }
    offset += line.length + 1;
  }
  return cut;
}

export function MarkdownStream({ source }: { source: string }) {
  const text = String(source || '');
  const cut = stableCut(text);
  const head = text.slice(0, cut);
  const tail = text.slice(cut);
  const stable = useMemo(() => <Markdown source={head} />, [head]);
  return (
    <>
      {stable}
      {tail ? <Markdown source={tail} /> : null}
    </>
  );
}
