/**
 * 开机动画：白色软件标 + 品牌蓝光环。
 * 纯 DOM/CSS 动画，不依赖 WebGL / 着色器编译，首次冷启动也能按时出现。
 * 主进程只负责决定何时开始退场；退场时长由 cc:splash.reveal 传入。
 */
const params = new URLSearchParams(location.search);
const body = document.body;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (params.get('backing') === '1') body.classList.add('mode-backing');
if (params.get('plate') === '1') body.classList.add('mode-plate');
if (reduced) body.classList.add('mode-reduced');

const slowTimer = window.setTimeout(() => {
  document.getElementById('slowHint')?.classList.add('is-on');
}, 2600);

let revealed = false;

// 先注册退场监听，再通知主进程已就绪，避免极快路径下丢失 reveal 消息。
window.cc?.onSplashReveal((payload) => {
  if (revealed) return;
  revealed = true;
  window.clearTimeout(slowTimer);
  const rawExit = Number(payload?.exitMs);
  const exitMs = reduced ? Math.min(Number.isFinite(rawExit) ? rawExit : 220, 220) : Math.max(120, Number.isFinite(rawExit) ? rawExit : 480);
  document.documentElement.style.setProperty('--exit-ms', `${exitMs}ms`);
  window.cc?.splashRevealStarted();
  body.classList.add('is-exiting');
  window.setTimeout(() => window.cc?.splashDone(), exitMs + 40);
});

let readySent = false;
const sendReady = () => {
  if (readySent) return;
  readySent = true;
  window.cc?.splashReady({ reduced });
};
const notifyReady = () => {
  requestAnimationFrame(() => {
    requestAnimationFrame(sendReady);
  });
  // 兜底：窗口极端情况下没有排上 rAF 时，也不能让主进程等到 first-frame 超时。
  window.setTimeout(sendReady, 350);
};

const icon = document.getElementById('splashIcon') as HTMLImageElement | null;
if (icon && !icon.complete) {
  icon.addEventListener('load', notifyReady, { once: true });
  icon.addEventListener('error', notifyReady, { once: true });
} else {
  notifyReady();
}