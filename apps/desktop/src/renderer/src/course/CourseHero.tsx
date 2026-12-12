import type { Snapshot } from '../env';
import {
  courseOwner,
  courseTitle,
  courseZone,
  durationOf,
  elapsedMs,
  formatClock,
  knowledgeTotal,
  percent,
  playerModeLabel,
  progressRatio,
  sourceLabel,
  subtitleSegments,
  type P1,
  type P2,
  type PageSnapshot
} from './helpers';

interface Props {
  p1: P1;
  p2: P2;
  page: PageSnapshot | null;
  busy: boolean;
  onEnd: () => void;
  onArtifacts: () => void;
}

export function CourseHero({ p1, p2, page, busy, onEnd, onArtifacts }: Props) {
  const title = courseTitle(p1, page);
  const owner = courseOwner(p1, page);
  const zone = courseZone(p1, page);
  const duration = durationOf(p1, page);
  const progress = progressRatio(p1, page);
  const watched = page?.currentTime || 0;
  const segments = subtitleSegments(p1, p2);
  const slides = p1?.capture?.slides || 0;
  const kps = knowledgeTotal(p2);
  const elapsed = elapsedMs(p1);
  const playing = page?.playing !== false;
  const part = zone || playerModeLabel(page?.playerMode);

  return (
    <section className="card course-hero">
      <div className="course-thumb" aria-hidden="true">
        <span className="course-thumb-part">{zone ? zone.slice(0, 6) : '课程'}</span>
        <span className="course-thumb-play" />
        <span className="course-thumb-time mono">{duration ? formatClock(duration) : '—'}</span>
      </div>

      <div className="course-hero-main">
        <div className="course-eyebrow">
          <i className={playing ? 'course-dot' : 'course-dot is-idle'} />
          {playing ? '正在伴学' : '已暂停采集'} · {sourceLabel(p1, page)}
        </div>
        <h2 className="course-hero-title" title={title}>
          {title}
        </h2>
        <div className="course-hero-sub">
          {[owner, part, owner ? null : p1?.course ? null : p1?.scene?.normalizedUrl ? 'B 站' : null]
            .filter(Boolean)
            .join(' · ') || '本地课程'}
        </div>
        <div className="course-hero-stats">
          <span>
            已学 <b>{formatClock(watched)}</b>
          </span>
          <span>
            字幕 <b>{segments.toLocaleString()}</b> 段
          </span>
          <span>
            课件 <b>{slides}</b> 页
          </span>
          <span>
            知识点 <b>{kps}</b>
          </span>
          <span className="course-hero-cover">
            覆盖 <b>{percent(p2?.subtitle?.coverageRatio) || '—'}</b>
          </span>
        </div>
        <div className="course-progress" aria-label="课程进度">
          <span className="course-progress-fill" style={{ width: `${(progress || 0) * 100}%` }} />
        </div>
        <div className="course-progress-meta mono">
          <span>{formatClock(watched)}</span>
          <span>{duration ? formatClock(duration) : '直播 / 未知时长'}</span>
        </div>
      </div>

      <div className="course-hero-side">
        <span className={playing ? 'badge badge-ok' : 'badge badge-idle'}>
          <span className={playing ? 'course-dot' : 'course-dot is-idle'} />
          {playing ? '采集中' : '已暂停'}
        </span>
        <button className="btn btn-primary" type="button" onClick={onArtifacts} disabled={busy}>
          打开资料
        </button>
        <button className="btn btn-ghost" type="button" onClick={onEnd} disabled={busy}>
          结束伴学
        </button>
        <span className="course-hero-note">
          {elapsed !== null ? `本次 ${Math.max(1, Math.round(elapsed / 60000))} 分钟 · ` : ''}本地保存
        </span>
      </div>
    </section>
  );
}
