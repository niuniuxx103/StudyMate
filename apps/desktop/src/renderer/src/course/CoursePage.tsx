import { useEffect, useState } from 'react';
import type { Snapshot } from '../env';
import { isWebRuntime } from '../runtime';
import { CaptureStats } from './CaptureStats';
import { ConsentCard } from './ConsentCard';
import { CourseHero } from './CourseHero';
import { Diagnostics } from './Diagnostics';
import { PipelineStrip } from './PipelineStrip';
import { RuntimeRail } from './RuntimeRail';

interface Props {
  snapshot: Snapshot | null;
}

export function CoursePage({ snapshot }: Props) {
  const [liveP1, setLiveP1] = useState<Snapshot['p1']>(null);
  const [ack, setAck] = useState('');
  const [busy, setBusy] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);

  const p1 = liveP1 || snapshot?.p1 || null;
  const p2 = snapshot?.p2 || null;
  const page = snapshot?.page || null;
  const running = Boolean(p1?.session);
  const courseId = p1?.course?.id;
  /** Web 版没有主进程：不显示抓帧 / 字幕 / 截屏自检等只能在 Windows 桌面端执行的入口 */
  const web = isWebRuntime();

  useEffect(() => {
    setLiveP1(null);
  }, [snapshot?.p1, snapshot?.capture]);

  useEffect(() => {
    if (!ack) return;
    const timer = window.setTimeout(() => setAck(''), 6000);
    return () => window.clearTimeout(timer);
  }, [ack]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setAck(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    await run(async () => {
      const fresh = await window.cc.p1Status();
      setLiveP1(fresh);
      setAck(fresh ? '已刷新课程状态' : '本地服务未连接或数据库未就绪');
    });
  }

  async function decide(action: 'allow' | 'deny' | 'mute') {
    await run(async () => {
      const res = await window.cc.consent(action);
      const failure = res?.result?.error?.message || res?.error?.message;
      setAck(
        failure
          ? `提交失败：${failure}`
          : action === 'allow'
            ? '已允许伴学'
            : action === 'deny'
              ? '已暂不本次伴学'
              : '本次不再询问'
      );
      const fresh = await window.cc.p1Status();
      setLiveP1(fresh);
    });
  }

  async function begin() {
    await run(async () => {
      if (p1?.scene?.candidate && p1.consent.state !== 'allowed') {
        const res = await window.cc.consent('allow');
        const failure = res?.result?.error?.message || res?.error?.message;
        if (failure) {
          setAck(`授权失败：${failure}`);
          return;
        }
      }
      const res = await window.cc.startManualSession();
      const result = res?.result;
      setAck(
        result?.ok
          ? result.already
            ? '已经在伴学中'
            : '已开始伴学'
          : `开始失败：${result?.error?.message || '未知错误'}`
      );
      const fresh = await window.cc.p1Status();
      setLiveP1(fresh);
    });
  }

  async function startManual() {
    await run(async () => {
      const res = await window.cc.startManualSession();
      const result = res?.result;
      setAck(
        result?.ok
          ? result.already
            ? '已经在伴学中'
            : '已手动开始伴学'
          : `开始失败：${result?.error?.message || '未知错误'}`
      );
      const fresh = await window.cc.p1Status();
      setLiveP1(fresh);
    });
  }

  async function end() {
    await run(async () => {
      await window.cc.endSession();
      const fresh = await window.cc.p1Status();
      setLiveP1(fresh);
      setAck('已结束当前伴学会话');
    });
  }

  async function switchAutomation(target: 'capture' | 'asr', mode: 'auto' | 'on' | 'off') {
    await run(async () => {
      const res = await window.cc.setAutomation(target, mode);
      if (res?.canceled) {
        setAck('已取消授权');
        return;
      }
      const name = target === 'capture' ? '屏幕采集' : '语音转写';
      const label = { auto: '自动', on: '手动开启', off: '手动关闭' }[mode];
      setAck(`${name}已切换：${label}`);
    });
  }

  async function toggleAsr(enabled: boolean) {
    await run(async () => {
      const res = await window.cc.setAsr(enabled);
      if (res?.canceled) {
        setAck('已取消语音转写授权');
        return;
      }
      setAck(res?.ok ? (enabled ? '已开启语音转写' : '已关闭语音转写') : `切换失败：${res?.error || '未知错误'}`);
    });
  }

  async function captureTest() {
    await run(async () => {
      const result = (await window.cc.captureTest()) as {
        ok?: boolean;
        file?: string;
        quality?: { reason?: string };
      } | null;
      setAck(
        result?.ok
          ? `截屏自检通过：${result.file || ''}（质量 ${result.quality?.reason || 'ok'}）`
          : `截屏自检未通过：${JSON.stringify(result)}`
      );
    });
  }

  async function generate() {
    await run(async () => {
      const res = (await window.cc.kpRebuild(courseId)) as { ok?: boolean; error?: { message?: string } } | null;
      setAck(res?.ok ? '已触发知识点生成' : `触发失败：${res?.error?.message || '未知错误'}`);
    });
  }

  async function openArtifacts() {
    if (!courseId) {
      setAck('还没有关联课程，无法打开资料');
      return;
    }
    const res = await window.cc.revealArtifacts(courseId);
    setAck(res?.ok ? '已打开资料文件夹' : `打开失败：${res?.message || '未知错误'}`);
  }

  async function openPath(target?: string) {
    if (!target) return;
    const res = await window.cc.openPath(target);
    if (!res?.ok) setAck(`打开失败：${res?.message || '未知错误'}`);
  }

  async function danmaku(on: boolean) {
    await run(async () => {
      const result = (await window.cc.command('danmaku.set', { on })) as { forwarded?: boolean } | null;
      setAck(result?.forwarded ? `已${on ? '显示' : '隐藏'}弹幕` : '指令已发送，但当前没有连接的页面');
    });
  }

  function openDiagnostics() {
    setDiagOpen(true);
    window.requestAnimationFrame(() => {
      document.getElementById('course-diag')?.scrollIntoView({ block: 'nearest' });
    });
  }

  if (!snapshot) {
    return (
      <div className="page course-page">
        <div className="course-loading">正在读取课程状态…</div>
      </div>
    );
  }

  return (
    <div className="page course-page">
      <header className="course-head">
        <div>
          <h1>课程</h1>
          <p className="muted">
            {web
              ? '浏览器版只读：抓帧、字幕与知识点生成都在 Windows 桌面客户端本地完成。'
              : running
                ? '正在把这一节课收成可复习的资料。'
                : '打开 B 站课程，或手动开始一段伴学。'}
          </p>
        </div>
        <div className="course-head-actions">
          {running ? (
            <button className="btn btn-ghost" type="button" onClick={openDiagnostics}>
              诊断
            </button>
          ) : null}
          <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void refresh()}>
            刷新
          </button>
        </div>
      </header>

      {web && !running ? (
        <section className="card course-consent">
          <div className="course-eyebrow">
            <i className="course-dot is-idle" />
            只读预览 · 未连接桌面端
          </div>
          <h2 className="course-consent-title">采集需要 Windows 桌面端</h2>
          <p className="course-consent-sub">
            浏览器版不抓取课程窗口，也不读取字幕。安装并打开 StudyMate Windows 桌面端后，课程画面、字幕与知识点会在本机自动采集。
          </p>
          <p className="course-consent-hint">资料与复习页仍可浏览这里示例课程的已生成内容。</p>
        </section>
      ) : running ? (
        <>
          <CourseHero
            p1={p1}
            p2={p2}
            page={page}
            busy={busy}
            onEnd={() => void end()}
            onArtifacts={() => void openArtifacts()}
          />
          <PipelineStrip
            p1={p1}
            p2={p2}
            busy={busy}
            canGenerate={Boolean(courseId && p2?.key?.ready)}
            onGenerate={() => void generate()}
          />
          <div className="course-cols">
            <CaptureStats p1={p1} p2={p2} page={page} geometry={snapshot.capture.geometry} />
            <RuntimeRail snapshot={snapshot} p1={p1} p2={p2} onDiagnostics={openDiagnostics} />
          </div>
          {ack ? <p className="notice course-ack">{ack}</p> : null}
        </>
      ) : (
        <ConsentCard
          p1={p1}
          page={page}
          busy={busy}
          ack={ack}
          onBegin={() => void begin()}
          onDeny={() => void decide('deny')}
          onMute={() => void decide('mute')}
        />
      )}

      {web ? null : (
        <Diagnostics
          snapshot={snapshot}
          p1={p1}
          p2={p2}
          open={diagOpen}
          busy={busy}
          onToggle={setDiagOpen}
          onRefresh={() => void refresh()}
          onConsent={(action) => void decide(action)}
          onStart={() => void startManual()}
          onEnd={() => void end()}
          onAutomation={(target, mode) => void switchAutomation(target, mode)}
          onAsr={(enabled) => void toggleAsr(enabled)}
          onCaptureTest={() => void captureTest()}
          onDanmaku={(on) => void danmaku(on)}
          onGenerate={() => void generate()}
          onArtifacts={() => void openArtifacts()}
          onOpenLogs={() => void openPath(snapshot.paths.logs)}
          onOpenData={() => void openPath(p1?.dataDir)}
        />
      )}
    </div>
  );
}
