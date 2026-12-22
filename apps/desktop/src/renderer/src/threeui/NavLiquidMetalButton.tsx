import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import liquidMetalButtonSource from '../shaders/liquid-metal-button/liquid-metal-button.html?raw';
import { navIconMask } from './nav-icons';

/**
 * Host-level adaptation of the authored ThreeUI LiquidMetalButton source.
 *
 * The WebGL2 shader, pass graph, bloom, pointer well and press ripple stay in
 * the canonical HTML. Only the host boundary is adjusted for StudyMate's
 * navigation: 32px row height, full-width pill, and the shared 17px line icon
 * instead of the Sign-up plus icon.
 */
const NAV_LIQUID_METAL_STYLE = `
<style id="studymate-nav-liquid-metal">
  html, body {
    height: 100%;
    overflow: hidden !important;
    background: var(--nav-surface, #131413) !important;
  }
  :root {
    --nav-surface: #131413;
  }
  body {
    display: block !important;
    margin: 0;
  }
  .stage {
    --h: 32px !important;
    --bw: 100% !important;
    --pad: 0px !important;
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    transform: none !important;
    width: 100% !important;
    height: 100% !important;
    display: grid !important;
    place-items: center !important;
    padding: 0 !important;
  }
  /* The iframe itself is sized and clipped to the 32px pill by the host, so its
     opaque surface can never leak as a 40px capsule behind the metal rim. */
  .plate {
    width: 100% !important;
    height: 32px !important;
    border-radius: 999px !important;
    background: var(--nav-surface) !important;
    box-shadow: none !important;
  }
  body.hot .plate,
  body.press .plate {
    background: var(--nav-surface) !important;
    box-shadow: none !important;
  }
  #fx {
    width: 100% !important;
    height: 100% !important;
    display: block;
  }
  .btn {
    width: 100% !important;
    height: 32px !important;
    padding: 0 11px 0 36px !important;
    justify-content: flex-start !important;
    gap: 8px !important;
    border-radius: 999px !important;
    font-family: inherit !important;
    font-size: 13px !important;
    font-weight: 500 !important;
    line-height: 1 !important;
    letter-spacing: 0.02em !important;
    outline: none;
  }
  .btn:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.58) !important;
    outline-offset: -2px !important;
  }
  .btn .ico {
    display: none !important;
  }
  .btn .lbl {
    display: block;
    transform: none !important;
    color: rgba(242, 240, 235, 0.92);
  }
  body.nav-on .btn .lbl {
    color: #fff7e8;
    font-weight: 600;
  }
</style>`;

const NAV_LIQUID_METAL_BRIDGE = `
<script id="liquid-metal-button-bridge">
  // Nav-scale tuning: keep the prismatic ribbons and travelling rim, but pull
  // the authored 52px hero glow back so 32px sidebar buttons never flash a
  // white wash over the label. The canonical shader and pass graph are untouched.
  (() => {
    const P = window.__P, E = window.__E, C = window.__C, R = window.__R;
    if (P) { P.gain = 0.96; P.gamma = 1.12; P.dim = 0.12; P.disp = 0.26; }
    if (E) { E.base = 0.24; E.hot = 0.56; E.press = 0.30; E.ripple = 0.30; }
    if (C) { C.glow = 0.26; C.glowR = 0.68; C.glowIn = 0.0; C.occl = 0.74; C.soften = 0.14; C.punch = 1.92; }
    if (R) { R.amp = 0.55; R.emit = 0.03; R.facet = 0.10; }
  })();

  window.addEventListener('message', event => {
    if (event.source !== parent) return;
    const config = event.data && event.data.liquidMetalButton;
    if (config) {
      const text = typeof config.text === 'string' ? config.text.slice(0, 24) : '';
      const label = document.querySelector('.lbl');
      if (label) label.textContent = text;
      const button = document.getElementById('btn');
      if (button) button.setAttribute('aria-label', text || 'Button');
    }
    const nav = event.data && event.data.navLiquidMetal;
    if (nav) {
      if (nav.active !== undefined) document.body.classList.toggle('nav-on', Boolean(nav.active));
      if (typeof nav.surface === 'string' && nav.surface) {
        document.documentElement.style.setProperty('--nav-surface', nav.surface);
      }
      if (nav.clearHover && window.__hover) window.__hover(false);
      if (nav.releasePress && window.__press) window.__press(false);
    }
    if (config || nav) reportState();
  });

  // Pointer leave across iframe boundaries is unreliable in Chromium, and a
  // press started inside the frame can end outside it. Clear both states on
  // every boundary so an old nav item never keeps a lit ghost highlight.
  const resetHover = () => { if (window.__hover) window.__hover(false); };
  const resetPress = () => { if (window.__press) window.__press(false); };
  const clearAll = () => { resetHover(); resetPress(); };
  window.addEventListener('pointerout', e => { if (!e.relatedTarget) resetHover(); }, true);
  document.addEventListener('mouseleave', resetHover);
  window.addEventListener('blur', clearAll);
  window.addEventListener('pointerup', resetPress, true);
  window.addEventListener('pointercancel', clearAll, true);

  const navButton = document.getElementById('btn');
  if (navButton) {
    navButton.addEventListener('pointerenter', e => {
      if (e.pointerType === 'mouse') parent.postMessage({ navLiquidMetalHover: true }, '*');
    });
    navButton.addEventListener('click', () => {
      parent.postMessage({ liquidMetalButton: { type: 'activate' } }, '*');
    });
  }

  const reportState = () => parent.postMessage({
    navLiquidMetalState: {
      hot: document.body.classList.contains('hot'),
      press: document.body.classList.contains('press')
    }
  }, '*');
  new MutationObserver(reportState).observe(document.body, {
    attributes: true,
    attributeFilter: ['class']
  });
  reportState();
</script>`;

const stripExternalAssets = (source: string) =>
  source
    .replace(/<script\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>\s*<\/script>\s*/gi, '')
    .replace(/<link\b[^>]*\bhref=["']https?:\/\/[^"']*["'][^>]*>\s*/gi, '');

const ADAPTED_NAV_SOURCE = stripExternalAssets(liquidMetalButtonSource)
  .replace('</head>', `${NAV_LIQUID_METAL_STYLE}\n</head>`)
  .replace('</body>', `${NAV_LIQUID_METAL_BRIDGE}\n</body>`);

/** 单上下文共享渲染墙使用的同一份适配源 */
export const NAV_LIQUID_METAL_SOURCE = ADAPTED_NAV_SOURCE;

/**
 * Chromium can drop pointerleave across iframe boundaries (and when a route
 * changes right as a nav item is clicked), leaving the WebGL hover well lit.
 * Once any nav frame reports pointer entry, the first pointermove handled by
 * the host document proves the pointer left every iframe, so clear all frames.
 */
const navFrameRegistry = new Set<HTMLIFrameElement>();
let navPointerDirty = false;
let navPointerGuardInstalled = false;

function installNavPointerGuard() {
  if (navPointerGuardInstalled || typeof document === 'undefined') return;
  navPointerGuardInstalled = true;
  const clearAll = () => {
    if (!navPointerDirty) return;
    navPointerDirty = false;
    for (const frame of navFrameRegistry) {
      frame.contentWindow?.postMessage({ navLiquidMetal: { clearHover: true, releasePress: true } }, '*');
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

export type NavLiquidMetalButtonProps = {
  text: string;
  active?: boolean;
  paused?: boolean;
  surface?: string;
  iconIndex?: number;
  className?: string;
  onClick?: () => void;
};

export function NavLiquidMetalButton({
  text,
  active = false,
  paused = false,
  surface = '#131413',
  iconIndex = -1,
  className = '',
  onClick
}: NavLiquidMetalButtonProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const intersectsRef = useRef(true);
  const [mounted, setMounted] = useState(true);
  const [ready, setReady] = useState(false);
  const safeText = useMemo(() => String(text).slice(0, 24), [text]);
  const source = useMemo(() => ADAPTED_NAV_SOURCE, []);
  const iconMask = useMemo(() => navIconMask(iconIndex), [iconIndex]);

  const syncConfig = useCallback(() => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ liquidMetalButton: { text: safeText } }, '*');
    win.postMessage({ navLiquidMetal: { active: Boolean(active), paused: Boolean(paused), surface } }, '*');
  }, [active, paused, safeText, surface]);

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
    installNavPointerGuard();
    navFrameRegistry.add(frame);
    return () => {
      navFrameRegistry.delete(frame);
    };
  }, [mounted]);

  useEffect(() => {
    if (!ready) return;
    syncConfig();
  }, [ready, syncConfig]);

  useEffect(() => {
    const sendToFrame = (payload: Record<string, unknown>) => {
      frameRef.current?.contentWindow?.postMessage({ navLiquidMetal: payload }, '*');
    };
    const receiveMessage = (event: MessageEvent) => {
      const own = frameRef.current?.contentWindow;
      if (!own) return;
      if (event.data?.navLiquidMetalHover) {
        navPointerDirty = true;
        installNavPointerGuard();
      }
      if (event.source === own) {
        const navState = event.data?.navLiquidMetalState;
        if (navState) {
          hostRef.current?.setAttribute('data-nav-hot', navState.hot ? '1' : '0');
          hostRef.current?.setAttribute('data-nav-press', navState.press ? '1' : '0');
          return;
        }
        if (event.data?.liquidMetalButton?.type !== 'activate' || !onClick) return;
        onClick();
        return;
      }
      // Only one nav pill may hold the hover sheen; entering a sibling frame
      // clears ours even if Chromium skips the boundary leave event.
      if (event.data?.navLiquidMetalHover) sendToFrame({ clearHover: true });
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
  }, [onClick]);

  return (
    <div
      ref={hostRef}
      className={`liquid-metal-button nav-metal-button${className ? ` ${className}` : ''}`}
      data-state={!mounted ? 'paused' : ready ? 'ready' : 'loading'}
      data-variant="pill"
      onPointerLeave={() => frameRef.current?.contentWindow?.postMessage({ navLiquidMetal: { clearHover: true } }, '*')}
    >
      {iconMask ? (
        <span
          className="nav-liquid-icon"
          aria-hidden="true"
          style={{ '--nav-icon-mask': iconMask } as CSSProperties}
        />
      ) : null}
      {mounted ? (
        <iframe
          ref={frameRef}
          className={`liquid-metal-button__frame${ready ? ' is-ready' : ''}`}
          title={`导航：${safeText}`}
          srcDoc={source}
          sandbox="allow-scripts"
          loading="eager"
          onLoad={() => {
            hostRef.current?.setAttribute('data-nav-hot', '0');
            hostRef.current?.setAttribute('data-nav-press', '0');
            setReady(true);
            syncConfig();
          }}
        />
      ) : null}
    </div>
  );
}