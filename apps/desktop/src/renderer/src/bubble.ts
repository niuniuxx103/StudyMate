import '@cc/ui/tokens.css';
import './styles/bubble.css';

const root = document.getElementById('root');
let timer: number | null = null;
let leaveTimer: number | null = null;
let leaving = false;

function clearTimers() {
  if (timer != null) {
    window.clearTimeout(timer);
    timer = null;
  }
  if (leaveTimer != null) {
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
  }
}

function span(className: string): HTMLSpanElement {
  const node = document.createElement('span');
  node.className = className;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function render(payload: {
  text?: unknown;
  kind?: string;
  compact?: boolean;
  placement?: string;
}) {
  if (!root) return;
  root.replaceChildren();

  const card = document.createElement('div');
  card.className = `bubble${payload.compact ? ' is-compact' : ''}`;
  card.dataset.kind = String(payload.kind || 'chatter');
  card.dataset.placement = String(payload.placement || 'up');

  const sheen = span('bubble-sheen');
  const o1 = span('bubble-orbit o1');
  const o2 = span('bubble-orbit o2');
  const o3 = span('bubble-orbit o3');

  const content = document.createElement('div');
  content.className = 'bubble-content';
  const mark = span('bubble-mark');
  const text = document.createElement('span');
  text.className = 'bubble-text';
  text.textContent = String(payload.text || '');
  content.append(mark, text);

  card.append(sheen, o1, o2, o3, content);
  root.append(card);
}

function dismiss(reason: 'ttl' | 'click') {
  if (leaving) return;
  leaving = true;
  clearTimers();
  document.body.classList.add('is-leaving');
  // 先播完退出动画再通知主进程隐藏窗口；主进程另有 ttl+350ms 兜底
  leaveTimer = window.setTimeout(() => {
    leaveTimer = null;
    if (reason === 'click') window.cc.bubbleClick();
    else window.cc.bubbleHide('ttl');
  }, 160);
}

window.cc.onBubbleData((payload) => {
  clearTimers();
  leaving = false;
  render(payload);

  const body = document.body;
  body.classList.remove('is-leaving');
  body.classList.toggle('is-instant', Boolean(payload.instant));
  if (payload.instant) {
    body.classList.add('is-enter');
  } else {
    body.classList.remove('is-enter');
    // 强制一次样式计算，让连续两条气泡都能重新播放入场动画
    void body.offsetWidth;
    requestAnimationFrame(() => body.classList.add('is-enter'));
  }

  timer = window.setTimeout(() => {
    timer = null;
    dismiss('ttl');
  }, Math.max(800, Number(payload.ttl) || 6000));
});

document.addEventListener('click', () => dismiss('click'));

document.addEventListener('contextmenu', (event) => event.preventDefault());
window.cc.bubbleReady();
