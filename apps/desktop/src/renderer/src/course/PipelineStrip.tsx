import { pipelineSteps, type P1, type P2 } from './helpers';

interface Props {
  p1: P1;
  p2: P2;
  busy: boolean;
  canGenerate: boolean;
  onGenerate: () => void;
}

export function PipelineStrip({ p1, p2, busy, canGenerate, onGenerate }: Props) {
  const steps = pipelineSteps(p1, p2);
  const showGenerate = canGenerate && (steps[3].state === 'pending' || steps[3].state === 'error');

  return (
    <section className="card course-pipeline">
      <div className="course-card-head">
        <h2>采集链路</h2>
        <span className="course-card-note">页面 → 字幕 → 课件 → 知识点</span>
      </div>
      <div className="course-pipes">
        {steps.map((step, index) => (
          <div className={`course-pipe ${step.state}`} key={step.key}>
            {index > 0 ? <span className={`course-link ${step.state === 'done' || step.state === 'active' ? 'is-on' : ''}`} /> : null}
            <div className="course-node">
              {step.state === 'done' ? '✓' : step.state === 'error' ? '!' : index + 1}
            </div>
            <div className="course-pipe-text">
              <b>{step.label}</b>
              <span title={step.value}>{step.value}</span>
              {step.key === 'kp' && step.progress !== undefined ? (
                <span className="course-mini-bar">
                  <i style={{ width: `${Math.max(3, Math.min(100, step.progress * 100))}%` }} />
                </span>
              ) : null}
              {step.key === 'kp' && showGenerate ? (
                <button className="course-link-btn" type="button" onClick={onGenerate} disabled={busy}>
                  生成知识点
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
