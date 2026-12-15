import type { Snapshot } from '../env';
import {
  asrLabel,
  automationReason,
  consentLabel,
  desktopCaptureLabel,
  droppedDetail,
  formatClock,
  formatMs,
  knowledgeDone,
  knowledgeTotal,
  subtitleSegments,
  sumDropped,
  type P1,
  type P2
} from './helpers';

interface Props {
  snapshot: Snapshot;
  p1: P1;
  p2: P2;
  open: boolean;
  busy: boolean;
  onToggle: (open: boolean) => void;
  onRefresh: () => void;
  onConsent: (action: 'allow' | 'deny' | 'mute') => void;
  onStart: () => void;
  onEnd: () => void;
  onAutomation: (target: 'capture' | 'asr', mode: 'auto' | 'on' | 'off') => void;
  onAsr: (enabled: boolean) => void;
  onCaptureTest: () => void;
  onDanmaku: (on: boolean) => void;
  onGenerate: () => void;
  onArtifacts: () => void;
  onOpenLogs: () => void;
  onOpenData: () => void;
}

export function Diagnostics({
  snapshot,
  p1,
  p2,
  open,
  busy,
  onToggle,
  onRefresh,
  onConsent,
  onStart,
  onEnd,
  onAutomation,
  onAsr,
  onCaptureTest,
  onDanmaku,
  onGenerate,
  onArtifacts,
  onOpenLogs,
  onOpenData
}: Props) {
  const scene = p1?.scene;
  const page = snapshot.page;
  const canAllow = Boolean(scene?.candidate) && p1?.consent?.state !== 'allowed';
  const segments = subtitleSegments(p1, p2);
  const slides = p1?.capture?.slides || 0;
  const dropped = sumDropped(p1?.capture?.dropped);
  const total = knowledgeTotal(p2);
  const done = knowledgeDone(p2);
  const kps = p2?.kps || [];

  return (
    <details
      className="course-diag"
      id="course-diag"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary>
        <span>高级诊断</span>
        <span className="course-diag-summary">
          {snapshot.coreConnected ? '服务正常' : '服务未连接'} · {consentLabel(p1?.consent?.state)} · 规则{' '}
          {p1?.rulesVersion || '—'}
        </span>
        <i className="course-chevron" aria-hidden="true" />
      </summary>

      <div className="course-diag-body">
        <section>
          <h3>判定与授权</h3>
          <dl className="kv">
            <dt>判定结论</dt>
            <dd>
              {scene
                ? `${scene.verdict} · 置信度 ${Math.round((scene.confidence || 0) * 100)}%`
                : '尚未判定'}
            </dd>
            <dt>判定原因</dt>
            <dd className="ellipsis" title={scene?.reason}>
              {scene?.reason || '—'}
            </dd>
            <dt>命中信号</dt>
            <dd className="ellipsis">{scene?.signals?.length ? scene.signals.join('、') : '—'}</dd>
            <dt>阈值</dt>
            <dd>
              {p1?.thresholds
                ? `询问 ${p1.thresholds.ask} · 关键词 ${p1.thresholds.keyword} · 抑制 ${p1.thresholds.suppressHours}h`
                : '—'}
            </dd>
            <dt>抑制截止</dt>
            <dd>{p1?.consent?.suppressUntil ? new Date(p1.consent.suppressUntil).toLocaleString() : '—'}</dd>
            <dt>课程 ID</dt>
            <dd className="mono">
              {p1?.course ? `${p1.course.id} · ${p1.course.autoPolicy}` : '—'}
              {p1?.session ? ` · 会话 ${p1.session.id}` : ''}
            </dd>
            <dt>来源</dt>
            <dd>{p1?.course?.source || p1?.session?.source || p1?.consent?.source || '—'}</dd>
            <dt>数据库</dt>
            <dd className="ellipsis mono" title={p1?.dataDir}>
              {p1?.dataDir || '—'}
            </dd>
          </dl>
        </section>

        <section>
          <h3>采集</h3>
          <dl className="kv">
            <dt>覆盖区间</dt>
            <dd>
              {p1?.capture?.coverage?.length
                ? `${p1.capture.coverage.map(([start, end]) => `${formatMs(start)}-${formatMs(end)}`).join('、')}${
                    p1.capture.coverageMs ? `（共 ${formatMs(p1.capture.coverageMs)}）` : ''
                  }`
                : '—'}
            </dd>
            <dt>课件页</dt>
            <dd>
              {slides} 页
              {dropped ? ` · 丢弃 ${dropped}${droppedDetail(p1?.capture?.dropped) ? `（${droppedDetail(p1?.capture?.dropped)}）` : ''}` : ''}
            </dd>
            <dt>字幕</dt>
            <dd>
              {segments} 段 · {p2?.subtitle?.chars || p1?.capture?.chars || 0} 字
              {p1?.subtitle?.error ? ` · ${p1.subtitle.error}` : ''}
              {p1?.subtitle?.source ? ` · ${p1.subtitle.source}` : ''}
              {p1?.subtitle?.lang ? ` · ${p1.subtitle.lang}` : ''}
            </dd>
            <dt>字幕覆盖</dt>
            <dd>
              {p2?.subtitle?.coverageRatio != null
                ? `${Math.round(p2.subtitle.coverageRatio * 100)}%（${formatMs(p2.subtitle.coveredMs)} / ${formatMs(p2.subtitle.durationMs)}）`
                : '—'}
            </dd>
            <dt>字幕状态</dt>
            <dd className="ellipsis" title={p2?.degraded?.message}>
              {p2?.degraded?.message || '正常'}
            </dd>
            <dt>字幕粒度</dt>
            <dd>
              {p2?.subtitle?.medianCueMs != null
                ? `中位 ${p2.subtitle.medianCueMs} ms · P90 ${p2.subtitle.p90CueMs} ms`
                : '—'}
            </dd>
            <dt>满屏判定</dt>
            <dd>
              {(snapshot.capture.geometry.active ? '已进入' : '未进入') +
                ` · 占比 ${Math.round((snapshot.capture.geometry.ratio || 0) * 1000) / 10}%` +
                (snapshot.capture.geometry.reason ? ` · ${snapshot.capture.geometry.reason}` : '')}
            </dd>
            <dt>B 站客户端</dt>
            <dd className="ellipsis">{desktopCaptureLabel(snapshot.capture.desktop)}</dd>
            <dt>语音转写</dt>
            <dd className="ellipsis">{asrLabel(snapshot.capture.asr)}</dd>
            <dt>今日用量</dt>
            <dd>
              {p2?.usageToday
                ? `${p2.usageToday.requests} 次 · ${p2.usageToday.promptTokens + p2.usageToday.completionTokens} tokens · ¥${p2.usageToday.costCny.toFixed(4)}`
                : '—'}
            </dd>
            <dt>模型</dt>
            <dd className="ellipsis">
              {p2?.key?.ready
                ? `${p2.key.model}（${p2.key.origin === 'registry' ? '用户环境变量/注册表' : '进程环境变量'}）`
                : '未配置密钥'}
            </dd>
            <dt>知识点任务</dt>
            <dd>
              {p2?.pipeline
                ? `${done}/${p2.pipeline.total}${p2.pipeline.message ? ` · ${p2.pipeline.message}` : ''}${
                    p2.pipeline.error ? ` · ${p2.pipeline.error}` : ''
                  }`
                : '—'}
            </dd>
            <dt>最近截帧</dt>
            <dd>{p1?.capture?.lastAt ? new Date(p1.capture.lastAt).toLocaleTimeString() : '—'}</dd>
          </dl>
        </section>

        <section>
          <h3>自动化</h3>
          <div className="course-diag-row">
            <span>屏幕采集</span>
            <div className="course-seg">
              <button
                type="button"
                className={snapshot.automation.capture.mode === 'auto' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('capture', 'auto')}
              >
                自动
              </button>
              <button
                type="button"
                className={snapshot.automation.capture.mode === 'on' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('capture', 'on')}
              >
                手动开启
              </button>
              <button
                type="button"
                className={snapshot.automation.capture.mode === 'off' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('capture', 'off')}
              >
                手动关闭
              </button>
            </div>
            <b className="ellipsis">{snapshot.automation.capture.label || '—'}</b>
          </div>
          <div className="course-diag-row">
            <span>语音转写</span>
            <div className="course-seg">
              <button
                type="button"
                className={snapshot.automation.asr.mode === 'auto' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('asr', 'auto')}
              >
                自动
              </button>
              <button
                type="button"
                className={snapshot.automation.asr.mode === 'on' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('asr', 'on')}
              >
                手动开启
              </button>
              <button
                type="button"
                className={snapshot.automation.asr.mode === 'off' ? 'is-active' : ''}
                disabled={busy}
                onClick={() => onAutomation('asr', 'off')}
              >
                手动关闭
              </button>
            </div>
            <b className="ellipsis">{snapshot.automation.asr.label || '—'}</b>
          </div>
          <div className="course-diag-row">
            <span>语音开关</span>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={busy}
              onClick={() => onAsr(!snapshot.capture.asr?.enabled)}
            >
              {snapshot.capture.asr?.enabled ? '关闭语音转写' : '开启语音转写'}
            </button>
            <b className="ellipsis">{snapshot.capture.asr?.capture.state || 'off'}</b>
          </div>
          {snapshot.automationDecision ? (
            <p className="course-diag-note">
              上次判定：{automationReason(snapshot.automationDecision)} · 课程分 {snapshot.automationDecision.score}
            </p>
          ) : null}
        </section>

        <section>
          <h3>通道</h3>
          <dl className="kv">
            <dt>扩展连接</dt>
            <dd>
              {snapshot.clients.extension} 个客户端
              {snapshot.extension ? ` · v${snapshot.extension.version || '—'} · ${snapshot.extension.browser || '—'}` : ''}
            </dd>
            <dt>当前页面</dt>
            <dd className="ellipsis" title={page?.url}>
              {page?.url || '—'}
            </dd>
            <dt>标题</dt>
            <dd className="ellipsis">{page?.title || '—'}</dd>
            <dt>播放 / 时间</dt>
            <dd>
              {page ? `${page.playing ? '播放中' : '暂停'} · ${formatClock(page.currentTime)} / ${formatClock(page.duration)}` : '—'}
            </dd>
            <dt>视频区域</dt>
            <dd>
              {page?.videoRect
                ? `${page.videoRect.width}×${page.videoRect.height} @ ${page.videoRect.x},${page.videoRect.y}`
                : '—'}
            </dd>
            <dt>模式 / 分区</dt>
            <dd>
              {page?.playerMode || '—'} · {page?.zone || '—'}
            </dd>
            <dt>屏幕 / DPR</dt>
            <dd>
              {page?.screen ? `${page.screen.x},${page.screen.y} · ${page.screen.dpr}x` : '—'}
            </dd>
            <dt>更新</dt>
            <dd>{page?.updatedAt ? new Date(page.updatedAt).toLocaleTimeString() : '—'}</dd>
            <dt>日志</dt>
            <dd className="ellipsis mono" title={snapshot.paths.logs}>
              {snapshot.paths.logs}
            </dd>
            <dt>端点</dt>
            <dd className="ellipsis mono">{snapshot.paths.endpoint}</dd>
            <dt>版本</dt>
            <dd>{snapshot.appVersion}</dd>
          </dl>
        </section>

        {kps.length ? (
          <section>
            <h3>
              知识点 <span className="course-diag-count">{total || kps.length}</span>
            </h3>
            <ul className="course-kp-list">
              {kps.slice(0, 12).map((kp) => (
                <li key={kp.id}>
                  <span className="mono">
                    {formatMs(kp.startMs)}
                    {p1?.course?.platform === 'bilibili_desktop' || p1?.course?.timeReliable === false
                      ? ' 推算'
                      : ''}
                  </span>
                  <span className="ellipsis">{kp.title || kp.summary || `知识点 ${kp.seq}`}</span>
                </li>
              ))}
            </ul>
            {kps.length > 12 ? <p className="course-diag-note">仅列前 12 条，其余在资料包里。</p> : null}
          </section>
        ) : null}

        <div className="course-diag-actions">
          <button className="btn btn-ghost" type="button" disabled={busy} onClick={onRefresh}>
            刷新状态
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || !canAllow} onClick={() => onConsent('allow')}>
            允许采集
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || !scene?.candidate} onClick={() => onConsent('deny')}>
            暂不
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || !scene?.candidate} onClick={() => onConsent('mute')}>
            本次不再询问
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || p1?.session != null} onClick={onStart}>
            手动开始
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || !p1?.session} onClick={onEnd}>
            结束伴学
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy} onClick={onCaptureTest}>
            截屏自检
          </button>
          <button
            className="btn btn-ghost"
            type="button"
            disabled={!page?.hasDanmaku}
            onClick={() => onDanmaku(!page?.hasDanmaku)}
          >
            {page?.hasDanmaku ? '隐藏弹幕' : '显示弹幕'}
          </button>
          <button className="btn btn-ghost" type="button" disabled={busy || !p1?.course || !p2?.key?.ready} onClick={onGenerate}>
            生成知识点
          </button>
          <button className="btn btn-ghost" type="button" disabled={!p1?.course} onClick={onArtifacts}>
            资料文件夹
          </button>
          <button className="btn btn-ghost" type="button" onClick={onOpenLogs}>
            打开日志
          </button>
          <button className="btn btn-ghost" type="button" onClick={onOpenData}>
            打开数据目录
          </button>
        </div>
      </div>
    </details>
  );
}
