import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { navIconMask } from './nav-icons';
import starPortalSource from '../shaders/neuform-isolated/sources/imaginie-starfield.html?raw';
import tactileSource from '../shaders/neuform-isolated/sources/nexus-tactile.html?raw';

export type NavShaderVariant = 'star-portal' | 'tactile-button';

export type NavShaderButtonProps = {
  variant: NavShaderVariant;
  text: string;
  active?: boolean;
  paused?: boolean;
  /** 所有主题统一沿用池塘导航的 6 枚 17px 线性图标（0..5）。 */
  iconIndex?: number;
  className?: string;
  onClick?: () => void;
};

/**
 * 池塘 / 基础白主题导航栏对 ThreeUI ShaderButtons 的宿主层适配。
 *
 * canonical 源（imaginie-starfield / nexus-tactile）中的 Canvas、WebGL、shader、
 * 指针倾斜/晃动与点击反馈保持不变；这里只做三件事：
 *   1. 离线化示例页外链（Tailwind / GSAP / 字体 / 视频图片），避免导航被外链样式污染；
 *   2. 把示例页的 250×70 / 大号 CTA 收敛到 StudyMate 的 32px 导航胶囊；
 *   3. 通过 postMessage 接收项目导航的文案、选中态与图标，并把点击回传给路由。
 */

function stripExternalAssets(source: string) {
  return source
    .replace(/<script\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>\s*<\/script>\s*/gi, '')
    .replace(/<link\b[^>]*\bhref=["']https?:\/\/[^"']*["'][^>]*>\s*/gi, '')
    .replace(/<video\b[\s\S]*?<\/video>\s*/gi, '')
    .replace(/<img\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>\s*/gi, '');
}

/* ------------------------------------------------------------------ *
 * Tactile (池塘) · 深墨蓝胶囊 + 青蓝液面
 * ------------------------------------------------------------------ */

const TACTILE_STYLE = `
<style id="studymate-nav-tactile">
  * { box-sizing: border-box; }
  html, body {
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
    background: transparent !important;
  }
  body {
    position: relative !important;
    display: block !important;
    font-family: "Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Source Han Sans SC", sans-serif !important;
    -webkit-font-smoothing: antialiased;
  }
  body > * { visibility: hidden !important; }
  #bg-canvas, header, .tag, h1, .subhead, .note { display: none !important; }
  main.content-layer {
    visibility: visible !important;
    position: fixed !important;
    inset: 0 !important;
    display: block !important;
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    transform: none !important;
  }
  main.content-layer > * { display: none !important; visibility: hidden !important; }
  main.content-layer > .intro {
    display: block !important;
    visibility: visible !important;
    position: absolute !important;
    inset: 0 !important;
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    opacity: 1 !important;
    transform: none !important;
  }
  .intro > div {
    display: block !important;
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 999px !important;
    background: none !important;
    box-shadow: none !important;
  }
  #btn {
    position: relative !important;
    display: flex !important;
    align-items: center !important;
    justify-content: flex-start !important;
    width: 100% !important;
    height: 100% !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0 11px !important;
    border: 0 !important;
    border-radius: 999px !important;
    overflow: hidden !important;
    background: #050b11 !important;
    box-shadow:
      inset 0 0 0 1px rgba(136, 226, 208, 0.24),
      inset 0 1px 0 rgba(255, 255, 255, 0.18),
      0 2px 5px -2px rgba(2, 20, 26, 0.55) !important;
    transform: none !important;
    cursor: pointer !important;
    outline: none !important;
    -webkit-appearance: none;
    appearance: none;
    transition: box-shadow 180ms ease, filter 180ms ease !important;
  }
  #btn:hover, #btn:active { transform: none !important; }
  #gl {
    position: absolute !important;
    inset: 0 !important;
    display: block !important;
    width: 100% !important;
    height: 100% !important;
    pointer-events: none !important;
  }
  #btn::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 2;
    border-radius: inherit;
    box-shadow:
      inset 0 0 0 1px rgba(154, 228, 212, 0.2),
      inset 0 1px 0 rgba(255, 255, 255, 0.22);
    pointer-events: none;
  }
  .nav-label {
    position: relative;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    color: rgba(236, 252, 248, 0.95);
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
    letter-spacing: 0.04em;
    text-shadow: 0 1px 8px rgba(0, 20, 24, 0.92), 0 0 2px rgba(0, 26, 30, 0.85);
    pointer-events: none;
    transition: color 150ms ease;
  }
  .nav-dot {
    flex: 0 0 auto;
    display: block;
    width: 17px;
    height: 17px;
    background: currentColor;
    opacity: 0.62;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-size: contain;
    mask-size: contain;
    transition: opacity 140ms ease;
  }
  .lbl {
    display: block;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-shadow: inherit;
  }
  body.hover .nav-label { color: #ffffff; }
  body.hover .nav-dot { opacity: 0.95; }
  body.hover #btn {
    box-shadow:
      inset 0 0 0 1px rgba(138, 231, 213, 0.46),
      inset 0 1px 0 rgba(255, 255, 255, 0.32),
      0 3px 8px -3px rgba(9, 82, 82, 0.62) !important;
  }
  body.nav-on .nav-label { color: #ffffff; font-weight: 600; }
  body.nav-on .nav-dot { opacity: 1; }
  body.nav-on #btn {
    box-shadow:
      inset 0 0 0 1px rgba(138, 231, 213, 0.52),
      inset 0 1px 0 rgba(255, 255, 255, 0.38),
      0 0 12px -4px rgba(48, 172, 156, 0.5) !important;
  }
  body.press #btn { filter: brightness(1.08); }
  @media (prefers-reduced-motion: reduce) {
    #btn, .nav-label, .nav-dot { transition: none !important; }
  }
</style>`;

const NAV_BRIDGE = `
<script id="studymate-nav-shader-bridge">
(() => {
  const body = document.body;
  const variant = document.documentElement.getAttribute('data-studymate-variant') || 'star-portal';
  const btn = variant === 'tactile-button' ? document.getElementById('btn') : document.querySelector('.holo-btn');
  const dot = document.querySelector('.nav-dot');
  const label = document.querySelector('.lbl');
  const maskUrl = document.documentElement.getAttribute('data-studymate-mask') || '';
  let iconIndex = -1;

  if (dot && maskUrl) {
    dot.style.webkitMaskImage = maskUrl;
    dot.style.maskImage = maskUrl;
    dot.classList.add('has-mask');
  }
  if (btn) {
    btn.setAttribute('aria-label', '导航');
    btn.setAttribute('tabindex', '-1');
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      parent.postMessage({ navShaderActivate: variant }, '*');
    });
    btn.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') {
        body.classList.add('hover');
        parent.postMessage({ navShaderHover: variant }, '*');
      }
    });
    btn.addEventListener('pointerleave', () => body.classList.remove('hover'));
    btn.addEventListener('pointercancel', () => body.classList.remove('hover'));
    btn.addEventListener('pointerdown', () => body.classList.add('press'));
  }
  const releasePress = () => body.classList.remove('press');
  window.addEventListener('pointerup', releasePress, true);
  window.addEventListener('pointercancel', releasePress, true);
  window.addEventListener('blur', () => { body.classList.remove('hover', 'press'); });
  window.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget) body.classList.remove('hover');
  }, true);

  window.addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const config = event.data && event.data.navShader;
    if (!config) return;
    if (typeof config.text === 'string' && label) {
      const text = config.text.slice(0, 24);
      label.textContent = text;
      if (btn) btn.setAttribute('aria-label', text || '导航');
    }
    if (config.active !== undefined) body.classList.toggle('nav-on', Boolean(config.active));
    if (config.paused !== undefined) document.documentElement.setAttribute('data-nav-paused', config.paused ? '1' : '0');
    if (config.iconIndex !== undefined) iconIndex = Number(config.iconIndex);
    if (config.iconMask !== undefined && dot) {
      if (config.iconMask) {
        dot.style.webkitMaskImage = config.iconMask;
        dot.style.maskImage = config.iconMask;
        dot.classList.add('has-mask');
      } else {
        dot.style.webkitMaskImage = '';
        dot.style.maskImage = '';
        dot.classList.remove('has-mask');
      }
    }
    if (config.clearHover) body.classList.remove('hover');
    if (config.releasePress) body.classList.remove('press');
  });

  // iframe 卸载/主题切换时主动释放 WebGL 上下文，避免 GPU 内存随切换累积
  window.addEventListener('pagehide', () => {
    const canvas = document.getElementById('gl');
    if (!canvas) return;
    try {
      const gl = canvas.getContext('webgl');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      /* 上下文已丢失则忽略 */
    }
  }, { once: true });
  // 宿主 iframe 尺寸变化后，让源内 WebGL/Canvas 重新读取 clientWidth/clientHeight。
  const notifyResize = () => window.dispatchEvent(new Event('resize'));
  notifyResize();
  requestAnimationFrame(notifyResize);
  requestAnimationFrame(() => requestAnimationFrame(notifyResize));
  window.addEventListener('load', () => {
    notifyResize();
    requestAnimationFrame(notifyResize);
  }, { once: true });
  setTimeout(notifyResize, 80);
  setTimeout(notifyResize, 260);
  // 保留变量引用，避免后续压缩器把图标序号误判为未使用。
  void iconIndex;
})();
</script>`;

const HOST_VARIANT_ATTRS_TACTILE = '<html lang="en" data-studymate-variant="tactile-button">';

// 源页面把入场动画、环境背景和按钮 shader 放在同一个 <script> 里；离线后只
// 用空实现的 gsap 承接示例页的 reveal/parallax，按钮 WebGL 源码保持完整。
const GSAP_STUB = `<script id="studymate-nav-gsap-stub">
window.gsap = { timeline: function () { return { to: function () { return this; } }; }, to: function () { return {}; } };
</script>`;

const TACTILE_NAV_SOURCE = (() => {
  let source = stripExternalAssets(tactileSource);
  source = source
    .replace('(function initAmbientBG() {', '(function initAmbientBG() { return;')
    .replace(/<button([^>]*\bid="btn"[^>]*)>[\s\S]*?<\/button>/i, (_match, attrs: string) => (
      `<button${attrs}><canvas id="gl" aria-hidden="true"></canvas><span class="nav-label"><span class="nav-dot" aria-hidden="true"></span><span class="lbl"></span></span></button>`
    ));
  // 源 shader 的深墨蓝上半部、液面层次与高光保留；水色从深蓝微调为略浅的
  // 果冻蓝绿（比原蓝色亮一档、偏青绿），与荷塘背景同一色系而不发淡。
  source = source
    .replace('linear-gradient(to top, #0284c7 0%, #06b6d4 52%, #a5f3fc 55%, #050b11 56%)',
      'linear-gradient(to top, #1f8f93 0%, #3ec9b8 52%, #b8f4e8 55%, #050b11 56%)')
    .replace('vec3(0.03, 0.06, 0.1), vec3(0.05, 0.09, 0.15)', 'vec3(0.02, 0.065, 0.085), vec3(0.04, 0.1, 0.125)')
    .replace('vec3(0.02, 0.05, 0.1)', 'vec3(0.02, 0.07, 0.09)')
    .replace('mix(vec3(0.0, 0.9, 1.0), vec3(0.02, 0.15, 0.45), depth)',
      'mix(vec3(0.28, 0.92, 0.82), vec3(0.04, 0.34, 0.4), depth)')
    .replace('vec3(0.02, 0.25, 0.35)', 'vec3(0.14, 0.42, 0.4)')
    .replace('vec3(0.4, 0.9, 1.0)', 'vec3(0.56, 0.98, 0.9)')
    .replace('vec3(0.8, 0.98, 1.0)', 'vec3(0.86, 1.0, 0.95)');
  source = source.replace(/<html\b[^>]*>/i, HOST_VARIANT_ATTRS_TACTILE);
  return source
    .replace('</head>', `${TACTILE_STYLE}\n${GSAP_STUB}\n</head>`)
    .replace('</body>', `${NAV_BRIDGE}\n</body>`);
})();

/* ------------------------------------------------------------------ *
 * Star Portal (基础白) · 珠光白全息胶囊 + 星尘
 * ------------------------------------------------------------------ */

const STAR_PORTAL_STYLE = `
<style id="studymate-nav-star-portal">
  * { box-sizing: border-box; }
  html, body {
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
    background: transparent !important;
    background-image: none !important;
  }
  body {
    position: relative !important;
    display: block !important;
    font-family: "Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Source Han Sans SC", sans-serif !important;
    -webkit-font-smoothing: antialiased;
  }
  body > * { visibility: hidden !important; }
  #hero-desc, #hero-actions, #hero-proof {
    opacity: 1 !important;
    transform: none !important;
  }
  /* 源示例页在入场动画结束后会给 #hero-actions 写入 translateY(0)，即使为 0
     也会成为 fixed 后代的包含块，把按钮推到页面流之外；导航边界内强制去掉。 */
  #hero-actions { transform: none !important; }
  /* 源示例页的两片满屏星场属于页面背景，不是按钮本体；导航胶囊只保留
     .holo-btn 的珠光全息键面、深色文字与暖冷双侧辉光，星场画布隐藏并停表。 */
  #ambient-starfield, #portal-stars { display: none !important; visibility: hidden !important; }
  .holo-btn { visibility: visible !important; }
  .holo-btn {
    position: fixed !important;
    inset: 0 !important;
    z-index: 2 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: flex-start !important;
    gap: 8px !important;
    width: 100% !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 0 11px !important;
    overflow: hidden !important;
    border: 0 !important;
    border-radius: 999px !important;
    background:
      radial-gradient(130% 170% at 4% 0%, rgba(255, 255, 255, 1) 0%, rgba(255, 255, 255, 0) 50%),
      linear-gradient(135deg, #ffffff 0%, #fffaf6 28%, #f5e2d4 58%, #d9eaff 100%) !important;
    box-shadow:
      inset 0 0 0 1px rgba(255, 255, 255, 0.98),
      inset 0 1px 0 rgba(255, 255, 255, 0.95),
      inset 0 -1px 0 rgba(87, 107, 136, 0.18),
      0 0 0 1px rgba(86, 98, 114, 0.3),
      0 2px 5px -2px rgba(22, 35, 54, 0.28),
      -3px 0 8px -4px rgba(255, 189, 143, 0.45),
      3px 0 8px -4px rgba(136, 188, 255, 0.5) !important;
    color: #09080e !important;
    text-decoration: none !important;
    transform: none !important;
    cursor: pointer !important;
    outline: none !important;
    transition: background 240ms ease, box-shadow 220ms ease, filter 160ms ease !important;
  }
  .holo-btn:hover, .holo-btn:active { transform: none !important; }
  .holo-btn::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: inherit;
    background:
      linear-gradient(116deg, rgba(255, 255, 255, 0.86) 0%, rgba(255, 255, 255, 0.16) 30%, rgba(255, 255, 255, 0) 52%),
      radial-gradient(70% 140% at 100% 120%, rgba(164, 204, 255, 0.32), rgba(164, 204, 255, 0) 68%);
    opacity: 0.9;
    pointer-events: none;
    transition: opacity 220ms ease;
  }
  .holo-btn .lbl {
    position: relative;
    z-index: 3;
    display: block;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: rgba(16, 24, 38, 0.88);
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
    letter-spacing: 0.04em;
    text-shadow: none;
    pointer-events: none;
  }
  .nav-dot {
    flex: 0 0 auto;
    display: block;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: #18273d;
    opacity: 0;
    transform: scale(0.5);
    transition: opacity 140ms ease, transform 140ms ease;
  }
  .nav-dot.has-mask {
    width: 17px;
    height: 17px;
    border-radius: 0;
    opacity: 0.62;
    transform: none;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-size: contain;
    mask-size: contain;
  }
  body.hover .holo-btn .lbl { color: #0b1220; }
  body.hover .nav-dot { opacity: 0.94; transform: scale(1); }
  body.hover .nav-dot.has-mask { opacity: 0.94; transform: none; }
  body.hover .holo-btn {
    background:
      radial-gradient(130% 170% at 4% 0%, rgba(255, 255, 255, 1) 0%, rgba(255, 255, 255, 0) 52%),
      linear-gradient(135deg, #fffdfb 0%, #fffaf6 26%, #f3dfd0 58%, #cfe5ff 100%) !important;
    box-shadow:
      inset 0 0 0 1px rgba(255, 255, 255, 1),
      inset 0 1px 0 rgba(255, 255, 255, 0.98),
      inset 0 -1px 0 rgba(87, 107, 136, 0.14),
      0 0 0 1px rgba(86, 98, 114, 0.34),
      0 3px 8px -3px rgba(22, 35, 54, 0.3),
      -4px 0 10px -4px rgba(255, 182, 132, 0.62),
      4px 0 10px -4px rgba(128, 184, 255, 0.62) !important;
  }
  body.hover .holo-btn::before { opacity: 1; }
  body.nav-on .holo-btn .lbl { color: #080d16; font-weight: 600; }
  body.nav-on .nav-dot { opacity: 0.98; transform: scale(1); }
  body.nav-on .nav-dot.has-mask { opacity: 0.98; transform: none; }
  body.nav-on .holo-btn {
    background:
      radial-gradient(130% 170% at 4% 0%, rgba(255, 255, 255, 1) 0%, rgba(255, 255, 255, 0) 52%),
      linear-gradient(135deg, #fffdfb 0%, #fffaf6 24%, #f3ddcd 56%, #c9e2ff 100%) !important;
    box-shadow:
      inset 0 0 0 1px rgba(255, 255, 255, 1),
      inset 0 1px 0 rgba(255, 255, 255, 0.98),
      inset 0 -1px 0 rgba(82, 102, 132, 0.18),
      0 0 0 1px rgba(79, 118, 170, 0.44),
      0 3px 9px -3px rgba(22, 35, 54, 0.32),
      -3px 0 9px -4px rgba(255, 182, 132, 0.55),
      3px 0 9px -4px rgba(121, 176, 242, 0.6) !important;
  }
  body.press .holo-btn { filter: brightness(0.97) saturate(1.06); }
  @media (prefers-reduced-motion: reduce) {
    .holo-btn, .nav-dot, .holo-btn::before { transition: none !important; }
  }
</style>`;

const HOST_VARIANT_ATTRS_STAR = '<html lang="en" data-studymate-variant="star-portal">';

const STAR_PORTAL_NAV_SOURCE = (() => {
  let source = stripExternalAssets(starPortalSource);
  // 两片星场原本铺满示例页；导航胶囊只保留 .holo-btn 键面，隐藏画布并停掉
  // 对应 rAF，避免 6 个导航 iframe 各跑两套无效的满屏星场。
  source = source.replace('function drawStars() {', 'function drawStars() { return;');
  source = source.replace('function drawAmbientStars() {', 'function drawAmbientStars() { return;');
  source = source.replace(
    /<a\b[^>]*\bclass="[^"]*\bholo-btn\b[^"]*"[^>]*>[\s\S]*?<\/a>/i,
    '<a href="#" class="holo-btn"><span class="nav-dot" aria-hidden="true"></span><span class="lbl"></span></a>'
  );
  source = source.replace(/<html\b[^>]*>/i, HOST_VARIANT_ATTRS_STAR);
  return source
    .replace('</head>', `${STAR_PORTAL_STYLE}\n</head>`)
    .replace('</body>', `${NAV_BRIDGE}\n</body>`);
})();

/** 单上下文共享渲染墙使用的池塘液面适配源 */
export const NAV_TACTILE_SOURCE = TACTILE_NAV_SOURCE;

const ADAPTED_SOURCES: Record<NavShaderVariant, string> = {
  'star-portal': STAR_PORTAL_NAV_SOURCE,
  'tactile-button': TACTILE_NAV_SOURCE
};

const shaderNavFrameRegistry = new Set<HTMLIFrameElement>();
let shaderNavPointerDirty = false;
let shaderNavPointerGuardInstalled = false;

function installShaderNavPointerGuard() {
  if (shaderNavPointerGuardInstalled || typeof document === 'undefined') return;
  shaderNavPointerGuardInstalled = true;
  const clearAll = () => {
    if (!shaderNavPointerDirty) return;
    shaderNavPointerDirty = false;
    for (const frame of shaderNavFrameRegistry) {
      frame.contentWindow?.postMessage({ navShader: { clearHover: true, releasePress: true } }, '*');
    }
  };
  document.addEventListener('pointermove', clearAll, true);
  document.addEventListener('pointerleave', clearAll, true);
  document.addEventListener('mouseleave', clearAll, true);
  window.addEventListener('blur', clearAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') clearAll();
  });
}

export function NavShaderButton({
  variant,
  text,
  active = false,
  paused = false,
  iconIndex = -1,
  className = '',
  onClick
}: NavShaderButtonProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const intersectsRef = useRef(true);
  const [mounted, setMounted] = useState(true);
  const [ready, setReady] = useState(false);
  const safeText = useMemo(() => String(text).slice(0, 24), [text]);
  const source = useMemo(() => ADAPTED_SOURCES[variant], [variant]);
  const iconMask = useMemo(() => navIconMask(iconIndex), [iconIndex]);

  const syncConfig = useCallback(() => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({
      navShader: {
        text: safeText,
        active: Boolean(active),
        paused: Boolean(paused),
        iconIndex,
        iconMask
      }
    }, '*');
  }, [active, iconIndex, iconMask, paused, safeText]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const sync = () => setMounted(intersectsRef.current && document.visibilityState !== 'hidden');
    const observer = new IntersectionObserver(
      ([entry]) => {
        intersectsRef.current = entry.isIntersecting;
        sync();
      },
      { rootMargin: '80px' }
    );
    observer.observe(host);
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  useEffect(() => {
    if (!mounted) setReady(false);
  }, [mounted]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    installShaderNavPointerGuard();
    shaderNavFrameRegistry.add(frame);
    return () => {
      shaderNavFrameRegistry.delete(frame);
    };
  }, [mounted]);

  useEffect(() => {
    if (!ready) return;
    syncConfig();
  }, [ready, syncConfig]);

  useEffect(() => {
    const sendToFrame = (payload: Record<string, unknown>) => {
      frameRef.current?.contentWindow?.postMessage({ navShader: payload }, '*');
    };
    const receiveMessage = (event: MessageEvent) => {
      const own = frameRef.current?.contentWindow;
      if (!own) return;
      if (event.data?.navShaderHover) {
        shaderNavPointerDirty = true;
        installShaderNavPointerGuard();
      }
      if (event.source === own) {
        if (event.data?.navShaderActivate === variant && onClick) onClick();
        return;
      }
      if (event.data?.navShaderHover) sendToFrame({ clearHover: true });
    };
    const releasePress = () => sendToFrame({ releasePress: true });
    window.addEventListener('message', receiveMessage);
    window.addEventListener('pointerup', releasePress, true);
    window.addEventListener('pointercancel', releasePress, true);
    return () => {
      window.removeEventListener('message', receiveMessage);
      window.removeEventListener('pointerup', releasePress, true);
      window.removeEventListener('pointercancel', releasePress, true);
    };
  }, [onClick, variant]);

  return (
    <div
      ref={hostRef}
      className={`nav-shader-button nav-shader-button--${variant}${className ? ` ${className}` : ''}`}
      data-state={!mounted ? 'paused' : ready ? 'ready' : 'loading'}
      data-variant={variant}
      role="button"
      tabIndex={0}
      aria-label={safeText}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onClick?.();
      }}
      onPointerLeave={() => frameRef.current?.contentWindow?.postMessage({ navShader: { clearHover: true, releasePress: true } }, '*')}
    >
      {mounted ? (
        <iframe
          ref={frameRef}
          className={`nav-shader-button__frame${ready ? ' is-ready' : ''}`}
          title={`导航：${safeText}`}
          srcDoc={source}
          sandbox="allow-scripts"
          loading="eager"
          tabIndex={-1}
          onLoad={() => {
            setReady(true);
            syncConfig();
          }}
        />
      ) : null}
    </div>
  );
}