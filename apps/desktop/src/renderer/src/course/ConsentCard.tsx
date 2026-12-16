import {
  courseOwner,
  courseTitle,
  courseZone,
  formatClock,
  playerModeLabel,
  verdictLabel,
  type P1,
  type PageSnapshot
} from './helpers';

interface Props {
  p1: P1;
  page: PageSnapshot | null;
  busy: boolean;
  ack: string;
  onBegin: () => void;
  onDeny: () => void;
  onMute: () => void;
}

export function ConsentCard({ p1, page, busy, ack, onBegin, onDeny, onMute }: Props) {
  const scene = p1?.scene;
  const hasCourse = Boolean(p1?.course || scene?.title || page?.title);
  const candidate = Boolean(scene?.candidate);
  const title = hasCourse ? courseTitle(p1, page) : '在 B 站打开一节网课';
  const owner = courseOwner(p1, page);
  const zone = courseZone(p1, page);
  const duration = page?.duration;
  const eyebrow = !scene
    ? '等待课程页面'
    : candidate
      ? '检测到 B 站课程 · 尚未开始'
      : `${verdictLabel(scene.verdict)} · 可手动开始`;

  const steps = [
    {
      title: '采集课件与字幕',
      copy: '整段官方字幕，课件按画面变化去重，跳过静态画面和重复页。',
      aside: '开始后自动'
    },
    {
      title: '生成知识点',
      copy: '每条带视频时间点；桌面端为 OCR 估算，可复制时间码或打开课程页核对。',
      aside: '约 2 分钟'
    },
    {
      title: '生成课件与资料包',
      copy: '图片版 PPT、复习提纲与练习题，课后还能改。',
      aside: '学完后生成'
    }
  ];

  return (
    <section className="card course-consent">
      <div className="course-eyebrow">
        <i className={candidate ? 'course-dot' : 'course-dot is-idle'} />
        {eyebrow}
      </div>
      <h2 className="course-consent-title">{title}</h2>
      <p className="course-consent-sub">
        {[
          owner,
          zone,
          duration ? `共 ${formatClock(duration)}` : null,
          page?.playerMode ? playerModeLabel(page.playerMode) : null,
          scene ? `识别置信度 ${Math.round((scene.confidence || 0) * 100)}%` : null
        ]
          .filter(Boolean)
          .join(' · ') || '扩展或桌面客户端连上后，会自动识别当前播放的课程。'}
      </p>

      {hasCourse ? (
        <div className="course-steps">
          {steps.map((step, index) => (
            <div className="course-gstep" key={step.title}>
              <span className="course-gstep-no">{index + 1}</span>
              <div>
                <b>{step.title}</b>
                <p>{step.copy}</p>
              </div>
              <em>{step.aside}</em>
            </div>
          ))}
        </div>
      ) : (
        <p className="course-consent-hint">
          课程页打开、扩展连上后，这里会显示课程名、时长和将要采集的内容。也可以直接手动开始一段伴学。
        </p>
      )}

      <div className="course-consent-actions">
        <button className="btn btn-primary course-begin" type="button" onClick={onBegin} disabled={busy || !hasCourse}>
          {busy ? '正在开始…' : candidate ? '开始伴学' : hasCourse ? '仍然开始' : '等待课程页面'}
        </button>
        {candidate ? (
          <>
            <button className="course-text-btn" type="button" onClick={onDeny} disabled={busy}>
              暂不
            </button>
            <button className="course-text-btn" type="button" onClick={onMute} disabled={busy}>
              本次不再询问
            </button>
          </>
        ) : null}
      </div>

      <p className="course-privacy">
        <span className="course-lock" aria-hidden="true" />
        音频、画面和字幕只在本机处理，不上传。可以随时在课程页结束伴学。
      </p>

      {ack ? <p className="course-ack">{ack}</p> : null}
    </section>
  );
}
