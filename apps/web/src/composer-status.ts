/**
 * 输入区「字幕覆盖」状态条（Web 版）。
 *
 * 桌面端这条提示渲染在问答卡之外、按通栏宽度铺开；浏览器里它横贯整屏、直接压在问答卡上沿，
 * 窄窗口下还会和输入区抢空间。Web 版把它收进问答卡内部：卡片第一行的一行紧凑状态
 * （课程名 + 覆盖区间 + 关闭），随卡片正常下推，不覆盖输入区、不与发送按钮所在的底栏重叠。
 *
 * 渲染层源码不动：这里只按同一份 Snapshot 组装 DOM，并隐藏桌面端那条通栏提示。
 */

import { watchSnapshot, type LiveSnapshot } from './live';

/** 关闭过的状态条按「课程 + 区间」记住，换课程或覆盖区间变化后重新出现 */
const DISMISS_KEY = 'studymate.web.coverage.dismissed';
/** 覆盖比例低于该值与桌面端一致：才提示区间外可能缺少依据 */
const COVERAGE_THRESHOLD = 0.6;

type Desired = { key: string; course: string; range: string };

function clock(ms: number) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function readDismissed() {
  try {
    return sessionStorage.getItem(DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

function desiredFrom(snapshot: LiveSnapshot): Desired | null {
  const subtitle = snapshot.p2?.subtitle;
  if (!subtitle || !subtitle.segments) return null;
  const ratio = subtitle.coverageRatio ?? 1;
  if (ratio >= COVERAGE_THRESHOLD) return null;
  const course = (snapshot.p2?.courseTitle || '').trim() || '当前课程';
  const pct = Math.round(ratio * 100);
  const first = subtitle.firstMs || 0;
  const last = subtitle.lastMs || 0;
  return {
    key: `${snapshot.p2?.courseId ?? 0}|${first}|${last}|${pct}`,
    course,
    range: `覆盖 ${clock(first)}–${clock(last)}（约 ${pct}%）`
  };
}

function createChip(desired: Desired, onClose: () => void) {
  const chip = document.createElement('div');
  chip.className = 'web-coverage-chip';

  const dot = document.createElement('span');
  dot.className = 'web-coverage-dot';

  const course = document.createElement('span');
  course.className = 'web-coverage-course';
  course.textContent = desired.course;
  course.title = desired.course;

  const range = document.createElement('span');
  range.className = 'web-coverage-range';
  range.textContent = desired.range;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'web-coverage-close';
  close.title = '关闭字幕覆盖提示';
  close.setAttribute('aria-label', '关闭字幕覆盖提示');
  close.textContent = '×';
  close.addEventListener('click', onClose);

  chip.append(dot, course, range, close);
  return chip;
}

export function mountComposerStatus() {
  let dismissed = readDismissed();
  let latest: Desired | null = null;
  let chip: HTMLDivElement | null = null;
  let renderedKey = '';

  const clear = () => {
    chip?.remove();
    chip = null;
    renderedKey = '';
  };

  const sync = () => {
    const composer = document.querySelector<HTMLElement>('.chat-shell .composer');
    const want = latest && latest.key !== dismissed ? latest : null;
    if (!composer || !want) {
      clear();
      return;
    }
    if (chip && chip.isConnected && chip.parentElement === composer && renderedKey === want.key) return;
    clear();
    chip = createChip(want, () => {
      dismissed = want.key;
      try {
        sessionStorage.setItem(DISMISS_KEY, want.key);
      } catch {
        /* 隐私模式写不进就算了，本次会话内仍然记住 */
      }
      clear();
    });
    composer.prepend(chip);
    renderedKey = want.key;
  };

  const off = watchSnapshot((snapshot) => {
    latest = desiredFrom(snapshot);
    sync();
  });

  /**
   * 问答卡是渲染层按路由挂载的，快照可能比它先到；
   * 这里用观察器补挂，保证首屏（平台截图/冷启动）也能立刻带上状态条。
   * 用微任务而不是 rAF：背景 WebGL 初始化会长时间拦住 rAF，状态条不能跟着等。
   */
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  /** 路由切换的兜底轮询（观察器不监听属性变化，够用但便宜） */
  const timer = window.setInterval(sync, 1000);

  return () => {
    off();
    observer.disconnect();
    window.clearInterval(timer);
    clear();
  };
}
