import type { Snapshot } from '../env';
import {
  coverageBars,
  droppedDetail,
  formatClock,
  knowledgeDone,
  knowledgeTotal,
  percent,
  subtitleChars,
  subtitleSegments,
  sumDropped,
  type P1,
  type P2,
  type PageSnapshot
} from './helpers';

interface Props {
  p1: P1;
  p2: P2;
  page: PageSnapshot | null;
  geometry: Snapshot['capture']['geometry'];
}

export function CaptureStats({ p1, p2, page, geometry }: Props) {
  const segments = subtitleSegments(p1, p2);
  const chars = subtitleChars(p1, p2);
  const coverage = percent(p2?.subtitle?.coverageRatio, 1);
  const median = p2?.subtitle?.medianCueMs;
  const slides = p1?.capture?.slides || 0;
  const dropped = sumDropped(p1?.capture?.dropped);
  const dropText = droppedDetail(p1?.capture?.dropped);
  const total = knowledgeTotal(p2);
  const done = knowledgeDone(p2);
  const bars = coverageBars(p1, page);
  const totalMs = (page?.duration || 0) * 1000;

  return (
    <section className="card course-live">
      <div className="course-card-head">
        <h2>本次采集</h2>
        <span className="course-card-note">
          {p1?.capture?.active
            ? '持续写入本地'
            : p1?.capture?.paused?.message || '采集已停止'}{' '}
          · {coverage || '无字幕覆盖数据'}
        </span>
      </div>

      <div className="course-tiles">
        <div className="course-tile">
          <b>字幕</b>
          <strong>
            {segments.toLocaleString()} <small>段</small>
          </strong>
          <span title={chars ? `${chars.toLocaleString()} 字` : ''}>
            {chars ? `${chars.toLocaleString()} 字` : '—'}
            {coverage ? ` · 覆盖 ${coverage}` : ''}
            {median ? ` · 中位 ${(median / 1000).toFixed(1)}s` : ''}
          </span>
        </div>
        <div className="course-tile">
          <b>课件</b>
          <strong>
            {slides} <small>页</small>
          </strong>
          <span title={dropText}>{dropped ? `丢弃 ${dropped}${dropText ? ` · ${dropText}` : ''}` : '未丢弃画面'}</span>
        </div>
        <div className="course-tile">
          <b>知识点</b>
          <strong>
            {done} / {total || '—'}
          </strong>
          <span>{p2?.pipeline?.state === 'running' ? '生成中，完成后可查看' : total ? '带视频时间点' : '尚未开始'}</span>
        </div>
        <div className="course-tile">
          <b>满屏判定</b>
          <strong>{geometry?.active ? `${Math.round((geometry.ratio || 0) * 1000) / 10}%` : '—'}</strong>
          <span title={geometry?.reason}>
            {geometry?.active ? '已进入可采集区域' : geometry?.reason ? `未进入 · ${geometry.reason}` : '未进入满屏画面'}
          </span>
        </div>
      </div>

      <div className="course-cover">
        <div className="course-cover-head">
          <span>字幕覆盖区间</span>
          <span className="mono">{totalMs ? `${formatClock(totalMs / 1000)} 正片` : '时长未知'}</span>
        </div>
        <div className="course-cover-track">
          {bars.length ? (
            bars.map((bar, index) => (
              <i key={index} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
            ))
          ) : (
            <span className="course-cover-empty">暂无覆盖数据</span>
          )}
        </div>
      </div>
    </section>
  );
}
