import type { Snapshot } from '../env';
import { asrShort, desktopShort, elapsedMs, knowledgeTotal, type P1, type P2 } from './helpers';

interface Props {
  snapshot: Snapshot;
  p1: P1;
  p2: P2;
  onDiagnostics: () => void;
}

export function RuntimeRail({ snapshot, p1, p2, onDiagnostics }: Props) {
  const elapsed = elapsedMs(p1);
  const total = knowledgeTotal(p2);
  const rows = [
    {
      label: '本地服务',
      value: snapshot.coreConnected ? '正常 · 已连接' : '未连接',
      tone: snapshot.coreConnected ? 'ok' : 'bad'
    },
    {
      label: '浏览器扩展',
      value: snapshot.clients.extension
        ? `在线 · v${snapshot.extension?.version || '—'}`
        : snapshot.extension
          ? `已安装 · v${snapshot.extension.version || '—'}`
          : '未安装',
      tone: snapshot.clients.extension ? 'ok' : 'muted'
    },
    {
      label: 'B 站客户端',
      value: desktopShort(snapshot.capture.desktop),
      tone: snapshot.capture.desktop?.state === 'live' ? 'ok' : 'muted'
    },
    {
      label: '语音转写',
      value: asrShort(snapshot.capture.asr),
      tone: snapshot.capture.asr?.capture.state === 'recording' ? 'ok' : 'muted'
    },
    {
      label: '自动化',
      value: snapshot.automation.capture.label || '—',
      tone: snapshot.automation.capture.enabled ? 'ok' : 'muted'
    }
  ];

  return (
    <section className="card course-rail">
      <div className="course-card-head">
        <h2>运行状态</h2>
        {elapsed !== null ? (
          <span className="course-card-note">{Math.max(1, Math.round(elapsed / 60000))} 分钟</span>
        ) : null}
      </div>
      {rows.map((row) => (
        <div className="course-rail-row" key={row.label}>
          <span>{row.label}</span>
          <b className={row.tone} title={row.value}>
            {row.value}
          </b>
        </div>
      ))}
      <button className="course-rail-link" type="button" onClick={onDiagnostics}>
        打开诊断 →
      </button>
      <p className="course-rail-note">本次已收{total ? `${total} 个知识点` : '字幕与课件'}，全部写在本机。</p>
    </section>
  );
}
