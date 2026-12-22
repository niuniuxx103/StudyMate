import { useId } from 'react';

/**
 * 首页空状态的 AI 会话图标。
 *
 * 同一枚「墨滴星环」按主题切换材质：
 *   基础黑（graphite / 素环）  —— 烟灰玻璃 + 最细金环
 *   基础白（porcelain / 月白冰瓷）—— 珠光冰瓷底 + 黛蓝墨滴 + 香槟金细环
 *   荷塘（celadon / 水光青玉）—— 浅青玉水光底 + 墨青滴 + 淡古金墨环
 *   荷塘旧版 jade 保留兼容；月夜（obsidian / 曜石）—— 烟灰蓝玻璃 + 倾斜细金环
 *
 * 纯内联 SVG + CSS 动画，不引入位图或额外请求；
 * 系统开启「减少动态效果」时停掉 CSS 动画并移除沿环光点。
 */
export type AiMarkVariant = 'graphite' | 'porcelain' | 'celadon' | 'jade' | 'obsidian';

const DROP =
  'M60 15 C61.6 21.8 71.8 35.2 77.6 49.2 C80.2 55.6 81.5 60.8 81.5 66 C81.5 78.8 72.6 88 60 88 C47.4 88 38.5 78.8 38.5 66 C38.5 60.8 39.8 55.6 42.4 49.2 C48.2 35.2 58.4 21.8 60 15 Z';

function starPath(scale: number) {
  const v = 13 * scale;
  const cy = 58;
  return `M60 ${cy - v} L61.85 ${cy - 2.2 * scale} L71 ${cy} L61.85 ${cy + 2.2 * scale} L60 ${cy + v} L58.15 ${cy + 2.2 * scale} L49 ${cy} L58.15 ${cy - 2.2 * scale} Z`;
}

function usePrefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AiChatMark({ variant }: { variant: AiMarkVariant }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const reduceMotion = usePrefersReducedMotion();

  return (
    <div className={`empty-mark ai-mark ai-mark--${variant}`} aria-hidden="true">
      {variant === 'obsidian' ? (
        <svg className="ai-mark-svg" viewBox="0 0 120 120">
          <defs>
            <filter id={`grainUse-${uid}`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch" result="n" />
              <feColorMatrix in="n" type="saturate" values="0" />
            </filter>
            <clipPath id={`tileClip-${uid}`}>
              <rect width="120" height="120" rx="33.6" />
            </clipPath>
            <radialGradient id={`halo-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#84aebb" stopOpacity="0.32" />
              <stop offset="0.55" stopColor="#335f6f" stopOpacity="0.12" />
              <stop offset="1" stopColor="#102c3a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`dropFill-${uid}`} cx="36%" cy="22%" r="88%">
              <stop offset="0" stopColor="#d6e9ed" />
              <stop offset="0.17" stopColor="#9dc1c9" />
              <stop offset="0.43" stopColor="#557e8b" />
              <stop offset="0.7" stopColor="#274855" />
              <stop offset="0.88" stopColor="#132b36" />
              <stop offset="1" stopColor="#0a1a23" />
            </radialGradient>
            <linearGradient id={`dropShade-${uid}`} x1="18%" y1="8%" x2="88%" y2="96%">
              <stop offset="0.45" stopColor="#031016" stopOpacity="0" />
              <stop offset="1" stopColor="#031016" stopOpacity="0.5" />
            </linearGradient>
            <radialGradient id={`starFill-${uid}`} cx="50%" cy="50%" r="55%">
              <stop offset="0" stopColor="#f8efdc" />
              <stop offset="0.55" stopColor="#dbc18c" />
              <stop offset="1" stopColor="#a8884f" />
            </radialGradient>
            <filter id={`starGlow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="1" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`dotGlow-${uid}`} x="-120%" y="-120%" width="340%" height="340%">
              <feGaussianBlur stdDeviation="1.1" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <linearGradient id={`ringBack-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#8a7448" stopOpacity="0.1" />
              <stop offset="0.5" stopColor="#cbb384" stopOpacity="0.5" />
              <stop offset="1" stopColor="#8a7448" stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id={`ringFront-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#6f5b35" stopOpacity="0" />
              <stop offset="0.24" stopColor="#b79b66" stopOpacity="0.68" />
              <stop offset="0.52" stopColor="#efe2c6" stopOpacity="0.95" />
              <stop offset="0.78" stopColor="#b79b66" stopOpacity="0.72" />
              <stop offset="1" stopColor="#6f5b35" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`backClip-${uid}`}>
              <rect x="0" y="0" width="120" height="60" />
            </clipPath>
            <clipPath id={`frontClip-${uid}`}>
              <rect x="0" y="60" width="120" height="60" />
            </clipPath>
          </defs>
          <g clipPath={`url(#tileClip-${uid})`} opacity="0.055">
            <rect width="120" height="120" filter={`url(#grainUse-${uid})`} />
          </g>
          <circle className="ai-mark-halo" cx="60" cy="60" r="43" fill={`url(#halo-${uid})`} />
          <g transform="rotate(-24 60 60)">
            <g clipPath={`url(#backClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 1 105 60"
                fill="none"
                stroke={`url(#ringBack-${uid})`}
                strokeWidth="1"
                opacity="0.7"
              />
            </g>
            <g clipPath={`url(#frontClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 0 105 60"
                fill="none"
                stroke={`url(#ringFront-${uid})`}
                strokeWidth="1.25"
                strokeLinecap="round"
              />
              <circle className="ai-mark-dot" r="1.25" fill="#f4e8cf" filter={`url(#dotGlow-${uid})`}>
                {reduceMotion ? null : (
                  <animateMotion
                    dur="7.5s"
                    repeatCount="indefinite"
                    path="M15 60 A45 13 0 1 1 105 60 A45 13 0 1 1 15 60"
                  />
                )}
              </circle>
            </g>
          </g>
          <g className="ai-mark-drop">
            <path d={DROP} fill={`url(#dropFill-${uid})`} />
            <path d={DROP} fill={`url(#dropShade-${uid})`} />
            <path d={DROP} fill="none" stroke="rgba(210,233,237,.42)" strokeWidth="0.9" />
            <path
              d="M46.4 56.4 C47.3 45.4 52.4 36.2 58.8 28.6"
              fill="none"
              stroke="rgba(244,251,251,.48)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <circle cx="51" cy="45.8" r="1.05" fill="rgba(255,255,255,.32)" />
            <path
              d="M75.4 68.4 C74.4 75 70.4 81 64 84.6"
              fill="none"
              stroke="rgba(199,224,230,.24)"
              strokeWidth="1"
              strokeLinecap="round"
            />
            <path d="M50.6 75.6 C54.6 81 64.4 82.2 69.6 77 C64.8 79.6 56.6 79.6 50.6 75.6Z" fill="rgba(190,225,232,.11)" />
            <g className="ai-mark-star" filter={`url(#starGlow-${uid})`}>
              <path d={starPath(1)} fill={`url(#starFill-${uid})`} />
              <circle cx="60" cy="58" r="1.5" fill="#faf6ec" opacity="0.92" />
            </g>
          </g>
          <path
            className="ai-mark-glint"
            d="M92.5 25 L93.2 27.6 L95.8 28.3 L93.2 29 L92.5 31.6 L91.8 29 L89.2 28.3 L91.8 27.6Z"
            fill="#e7d5ad"
            opacity="0.6"
          />
        </svg>
      ) : null}

      {variant === 'jade' ? (
        <svg className="ai-mark-svg" viewBox="0 0 120 120">
          <defs>
            <filter id={`grainUse-${uid}`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch" result="n" />
              <feColorMatrix in="n" type="saturate" values="0" />
            </filter>
            <clipPath id={`tileClip-${uid}`}>
              <rect width="120" height="120" rx="33.6" />
            </clipPath>
            <radialGradient id={`halo-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#7fa99b" stopOpacity="0.28" />
              <stop offset="0.56" stopColor="#305a52" stopOpacity="0.1" />
              <stop offset="1" stopColor="#102b28" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`dropFill-${uid}`} cx="36%" cy="22%" r="86%">
              <stop offset="0" stopColor="#c8dbd4" />
              <stop offset="0.18" stopColor="#8bada4" />
              <stop offset="0.45" stopColor="#4b766d" />
              <stop offset="0.74" stopColor="#224642" />
              <stop offset="1" stopColor="#0b2224" />
            </radialGradient>
            <linearGradient id={`dropShade-${uid}`} x1="18%" y1="8%" x2="88%" y2="96%">
              <stop offset="0.48" stopColor="#031012" stopOpacity="0" />
              <stop offset="1" stopColor="#031012" stopOpacity="0.46" />
            </linearGradient>
            <linearGradient id={`ensoGold-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0" stopColor="#cbb384" stopOpacity="0.15" />
              <stop offset="0.35" stopColor="#d9c394" stopOpacity="0.78" />
              <stop offset="0.72" stopColor="#aa8c58" stopOpacity="0.62" />
              <stop offset="1" stopColor="#6f5b35" stopOpacity="0.08" />
            </linearGradient>
            <radialGradient id={`starFill-${uid}`} cx="50%" cy="50%" r="55%">
              <stop offset="0" stopColor="#f8efdb" />
              <stop offset="0.55" stopColor="#d8be88" />
              <stop offset="1" stopColor="#a4854d" />
            </radialGradient>
            <filter id={`starGlow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="0.9" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`dotGlow-${uid}`} x="-120%" y="-120%" width="340%" height="340%">
              <feGaussianBlur stdDeviation="1" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <g clipPath={`url(#tileClip-${uid})`} opacity="0.055">
            <rect width="120" height="120" filter={`url(#grainUse-${uid})`} />
          </g>
          <circle className="ai-mark-halo" cx="60" cy="60" r="42" fill={`url(#halo-${uid})`} />
          <g transform="rotate(-106 60 60)">
            <circle
              cx="60"
              cy="60"
              r="36.2"
              fill="none"
              stroke={`url(#ensoGold-${uid})`}
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeDasharray="172 55"
            />
          </g>
          <circle className="ai-mark-dot" r="1.15" fill="#efe1c2" filter={`url(#dotGlow-${uid})`}>
            {reduceMotion ? null : (
              <animateMotion
                dur="10s"
                repeatCount="indefinite"
                path="M60 23.8 A36.2 36.2 0 1 1 59.99 23.8"
              />
            )}
          </circle>
          <g className="ai-mark-drop">
            <path d={DROP} fill={`url(#dropFill-${uid})`} />
            <path d={DROP} fill={`url(#dropShade-${uid})`} />
            <path d={DROP} fill="none" stroke="rgba(224,205,164,.46)" strokeWidth="0.85" />
            <path
              d="M46.8 56.2 C47.6 46 52.4 37.2 58.6 29.8"
              fill="none"
              stroke="rgba(244,250,244,.36)"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
            <path
              d="M75.2 68.8 C74.2 75 70.4 80.8 64.2 84.2"
              fill="none"
              stroke="rgba(209,231,220,.22)"
              strokeWidth="1"
              strokeLinecap="round"
            />
            <g className="ai-mark-star" filter={`url(#starGlow-${uid})`}>
              <path d={starPath(0.92)} fill={`url(#starFill-${uid})`} />
              <circle cx="60" cy="58" r="1.4" fill="#faf5e8" opacity="0.92" />
            </g>
          </g>
        </svg>
      ) : null}

      {variant === 'porcelain' ? (
        <svg className="ai-mark-svg" viewBox="0 0 120 120">
          <defs>
            <filter id={`grainUse-${uid}`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch" result="n" />
              <feColorMatrix in="n" type="saturate" values="0" />
            </filter>
            <clipPath id={`tileClip-${uid}`}>
              <rect width="120" height="120" rx="33.6" />
            </clipPath>
            <radialGradient id={`halo-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#6f9fca" stopOpacity="0.3" />
              <stop offset="0.55" stopColor="#3d6f98" stopOpacity="0.12" />
              <stop offset="1" stopColor="#1e405f" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`dropFill-${uid}`} cx="36%" cy="22%" r="88%">
              <stop offset="0" stopColor="#eaf6fb" />
              <stop offset="0.18" stopColor="#abcde0" />
              <stop offset="0.44" stopColor="#5a8cab" />
              <stop offset="0.72" stopColor="#295675" />
              <stop offset="0.9" stopColor="#14364f" />
              <stop offset="1" stopColor="#0a2034" />
            </radialGradient>
            <linearGradient id={`dropShade-${uid}`} x1="18%" y1="8%" x2="88%" y2="96%">
              <stop offset="0.46" stopColor="#04131f" stopOpacity="0" />
              <stop offset="1" stopColor="#04131f" stopOpacity="0.46" />
            </linearGradient>
            <radialGradient id={`starFill-${uid}`} cx="50%" cy="50%" r="55%">
              <stop offset="0" stopColor="#fff5df" />
              <stop offset="0.55" stopColor="#d8ab62" />
              <stop offset="1" stopColor="#9a6d30" />
            </radialGradient>
            <filter id={`starGlow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="0.85" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`dotGlow-${uid}`} x="-120%" y="-120%" width="340%" height="340%">
              <feGaussianBlur stdDeviation="1.05" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <linearGradient id={`ringBack-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#8a7448" stopOpacity="0.18" />
              <stop offset="0.5" stopColor="#c7ac79" stopOpacity="0.62" />
              <stop offset="1" stopColor="#8a7448" stopOpacity="0.18" />
            </linearGradient>
            <linearGradient id={`ringFront-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#6f5b35" stopOpacity="0" />
              <stop offset="0.24" stopColor="#b08f59" stopOpacity="0.82" />
              <stop offset="0.52" stopColor="#f4e5c6" stopOpacity="1" />
              <stop offset="0.78" stopColor="#b08f59" stopOpacity="0.86" />
              <stop offset="1" stopColor="#6f5b35" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`backClip-${uid}`}>
              <rect x="0" y="0" width="120" height="60" />
            </clipPath>
            <clipPath id={`frontClip-${uid}`}>
              <rect x="0" y="60" width="120" height="60" />
            </clipPath>
          </defs>
          <g clipPath={`url(#tileClip-${uid})`} opacity="0.045">
            <rect width="120" height="120" filter={`url(#grainUse-${uid})`} />
          </g>
          <circle className="ai-mark-halo" cx="60" cy="60" r="43" fill={`url(#halo-${uid})`} />
          <g transform="rotate(-24 60 60)">
            <g clipPath={`url(#backClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 1 105 60"
                fill="none"
                stroke={`url(#ringBack-${uid})`}
                strokeWidth="1"
                opacity="0.8"
              />
            </g>
            <g clipPath={`url(#frontClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 0 105 60"
                fill="none"
                stroke={`url(#ringFront-${uid})`}
                strokeWidth="1.35"
                strokeLinecap="round"
              />
              <circle className="ai-mark-dot" r="1.35" fill="#fff4dc" filter={`url(#dotGlow-${uid})`}>
                {reduceMotion ? null : (
                  <animateMotion
                    dur="7.5s"
                    repeatCount="indefinite"
                    path="M15 60 A45 13 0 1 1 105 60 A45 13 0 1 1 15 60"
                  />
                )}
              </circle>
            </g>
          </g>
          <g className="ai-mark-drop">
            <path d={DROP} fill={`url(#dropFill-${uid})`} />
            <path d={DROP} fill={`url(#dropShade-${uid})`} />
            <path d={DROP} fill="none" stroke="rgba(224,242,250,.68)" strokeWidth="0.9" />
            <path
              d="M46.4 56.4 C47.3 45.4 52.4 36.2 58.8 28.6"
              fill="none"
              stroke="rgba(255,255,255,.72)"
              strokeWidth="1.55"
              strokeLinecap="round"
            />
            <circle cx="51" cy="45.8" r="1.05" fill="rgba(255,255,255,.5)" />
            <path
              d="M75.4 68.4 C74.4 75 70.4 81 64 84.6"
              fill="none"
              stroke="rgba(206,234,246,.3)"
              strokeWidth="1"
              strokeLinecap="round"
            />
            <path d="M50.6 75.6 C54.6 81 64.4 82.2 69.6 77 C64.8 79.6 56.6 79.6 50.6 75.6Z" fill="rgba(204,236,248,.16)" />
            <g className="ai-mark-star" filter={`url(#starGlow-${uid})`}>
              <path d={starPath(1)} fill={`url(#starFill-${uid})`} />
              <circle cx="60" cy="58" r="1.5" fill="#fffbf2" opacity="0.96" />
            </g>
          </g>
          <path
            className="ai-mark-glint"
            d="M92.5 25 L93.2 27.6 L95.8 28.3 L93.2 29 L92.5 31.6 L91.8 29 L89.2 28.3 L91.8 27.6Z"
            fill="#b58d52"
            opacity="0.78"
          />
        </svg>
      ) : null}

      {variant === 'celadon' ? (
        <svg className="ai-mark-svg" viewBox="0 0 120 120">
          <defs>
            <filter id={`grainUse-${uid}`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch" result="n" />
              <feColorMatrix in="n" type="saturate" values="0" />
            </filter>
            <clipPath id={`tileClip-${uid}`}>
              <rect width="120" height="120" rx="33.6" />
            </clipPath>
            <radialGradient id={`halo-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#69c4a9" stopOpacity="0.32" />
              <stop offset="0.56" stopColor="#2f8671" stopOpacity="0.12" />
              <stop offset="1" stopColor="#145446" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`dropFill-${uid}`} cx="36%" cy="22%" r="86%">
              <stop offset="0" stopColor="#effff8" />
              <stop offset="0.18" stopColor="#a9dbc8" />
              <stop offset="0.45" stopColor="#589e8a" />
              <stop offset="0.74" stopColor="#27685c" />
              <stop offset="0.93" stopColor="#133f37" />
              <stop offset="1" stopColor="#0a2926" />
            </radialGradient>
            <linearGradient id={`dropShade-${uid}`} x1="18%" y1="8%" x2="88%" y2="96%">
              <stop offset="0.46" stopColor="#031a18" stopOpacity="0" />
              <stop offset="1" stopColor="#031a18" stopOpacity="0.42" />
            </linearGradient>
            <linearGradient id={`ensoGold-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0" stopColor="#b08f55" stopOpacity="0.24" />
              <stop offset="0.35" stopColor="#d2b276" stopOpacity="0.92" />
              <stop offset="0.72" stopColor="#9f7d44" stopOpacity="0.78" />
              <stop offset="1" stopColor="#6b532b" stopOpacity="0.16" />
            </linearGradient>
            <radialGradient id={`starFill-${uid}`} cx="50%" cy="50%" r="55%">
              <stop offset="0" stopColor="#fff5df" />
              <stop offset="0.55" stopColor="#d9b271" />
              <stop offset="1" stopColor="#9a7035" />
            </radialGradient>
            <filter id={`starGlow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="0.85" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`dotGlow-${uid}`} x="-120%" y="-120%" width="340%" height="340%">
              <feGaussianBlur stdDeviation="1" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <g clipPath={`url(#tileClip-${uid})`} opacity="0.045">
            <rect width="120" height="120" filter={`url(#grainUse-${uid})`} />
          </g>
          <circle className="ai-mark-halo" cx="60" cy="60" r="42" fill={`url(#halo-${uid})`} />
          <g transform="rotate(-106 60 60)">
            <circle
              cx="60"
              cy="60"
              r="36.2"
              fill="none"
              stroke={`url(#ensoGold-${uid})`}
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeDasharray="172 55"
            />
          </g>
          <circle className="ai-mark-dot" r="1.3" fill="#fff0cf" filter={`url(#dotGlow-${uid})`}>
            {reduceMotion ? null : (
              <animateMotion
                dur="10s"
                repeatCount="indefinite"
                path="M60 23.8 A36.2 36.2 0 1 1 59.99 23.8"
              />
            )}
          </circle>
          <g className="ai-mark-drop">
            <path d={DROP} fill={`url(#dropFill-${uid})`} />
            <path d={DROP} fill={`url(#dropShade-${uid})`} />
            <path d={DROP} fill="none" stroke="rgba(232,255,248,.72)" strokeWidth="0.9" />
            <path
              d="M46.8 56.2 C47.6 46 52.4 37.2 58.6 29.8"
              fill="none"
              stroke="rgba(255,255,255,.7)"
              strokeWidth="1.45"
              strokeLinecap="round"
            />
            <path
              d="M75.2 68.8 C74.2 75 70.4 80.8 64.2 84.2"
              fill="none"
              stroke="rgba(214,245,234,.28)"
              strokeWidth="1"
              strokeLinecap="round"
            />
            <g className="ai-mark-star" filter={`url(#starGlow-${uid})`}>
              <path d={starPath(0.92)} fill={`url(#starFill-${uid})`} />
              <circle cx="60" cy="58" r="1.4" fill="#fffbf2" opacity="0.98" />
            </g>
          </g>
        </svg>
      ) : null}

      {variant === 'graphite' ? (
        <svg className="ai-mark-svg" viewBox="0 0 120 120">
          <defs>
            <filter id={`grainUse-${uid}`} x="0" y="0" width="100%" height="100%">
              <feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch" result="n" />
              <feColorMatrix in="n" type="saturate" values="0" />
            </filter>
            <clipPath id={`tileClip-${uid}`}>
              <rect width="120" height="120" rx="33.6" />
            </clipPath>
            <radialGradient id={`halo-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#a4b1b6" stopOpacity="0.24" />
              <stop offset="0.56" stopColor="#4a5a61" stopOpacity="0.09" />
              <stop offset="1" stopColor="#182126" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`dropFill-${uid}`} cx="36%" cy="22%" r="88%">
              <stop offset="0" stopColor="#c8d1d3" />
              <stop offset="0.17" stopColor="#8c999e" />
              <stop offset="0.43" stopColor="#4d5b62" />
              <stop offset="0.72" stopColor="#273238" />
              <stop offset="0.9" stopColor="#12191d" />
              <stop offset="1" stopColor="#090f12" />
            </radialGradient>
            <linearGradient id={`dropShade-${uid}`} x1="18%" y1="8%" x2="88%" y2="96%">
              <stop offset="0.48" stopColor="#030608" stopOpacity="0" />
              <stop offset="1" stopColor="#030608" stopOpacity="0.52" />
            </linearGradient>
            <radialGradient id={`starFill-${uid}`} cx="50%" cy="50%" r="55%">
              <stop offset="0" stopColor="#f7eedb" />
              <stop offset="0.58" stopColor="#d6bd8a" />
              <stop offset="1" stopColor="#a1834d" />
            </radialGradient>
            <filter id={`starGlow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="0.8" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={`dotGlow-${uid}`} x="-120%" y="-120%" width="340%" height="340%">
              <feGaussianBlur stdDeviation="1.1" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <linearGradient id={`ringBack-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#8a7448" stopOpacity="0.1" />
              <stop offset="0.5" stopColor="#cbb384" stopOpacity="0.5" />
              <stop offset="1" stopColor="#8a7448" stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id={`ringFront-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0" stopColor="#6f5b35" stopOpacity="0" />
              <stop offset="0.24" stopColor="#b79b66" stopOpacity="0.68" />
              <stop offset="0.52" stopColor="#efe2c6" stopOpacity="0.95" />
              <stop offset="0.78" stopColor="#b79b66" stopOpacity="0.72" />
              <stop offset="1" stopColor="#6f5b35" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`backClip-${uid}`}>
              <rect x="0" y="0" width="120" height="60" />
            </clipPath>
            <clipPath id={`frontClip-${uid}`}>
              <rect x="0" y="60" width="120" height="60" />
            </clipPath>
          </defs>
          <g clipPath={`url(#tileClip-${uid})`} opacity="0.05">
            <rect width="120" height="120" filter={`url(#grainUse-${uid})`} />
          </g>
          <circle className="ai-mark-halo" cx="60" cy="60" r="42" fill={`url(#halo-${uid})`} />
          <g transform="rotate(-24 60 60)">
            <g clipPath={`url(#backClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 1 105 60"
                fill="none"
                stroke={`url(#ringBack-${uid})`}
                strokeWidth="1"
                opacity="0.7"
              />
            </g>
            <g clipPath={`url(#frontClip-${uid})`}>
              <path
                d="M15 60 A45 13 0 0 0 105 60"
                fill="none"
                stroke={`url(#ringFront-${uid})`}
                strokeWidth="1.25"
                strokeLinecap="round"
              />
              <circle className="ai-mark-dot" r="1.25" fill="#f4e8cf" filter={`url(#dotGlow-${uid})`}>
                {reduceMotion ? null : (
                  <animateMotion
                    dur="7.5s"
                    repeatCount="indefinite"
                    path="M15 60 A45 13 0 1 1 105 60 A45 13 0 1 1 15 60"
                  />
                )}
              </circle>
            </g>
          </g>
          <g className="ai-mark-drop">
            <path d={DROP} fill={`url(#dropFill-${uid})`} />
            <path d={DROP} fill={`url(#dropShade-${uid})`} />
            <path d={DROP} fill="none" stroke="rgba(228,236,238,.34)" strokeWidth="0.8" />
            <path
              d="M47 56.6 C47.8 46.4 52.6 37.6 58.8 30.2"
              fill="none"
              stroke="rgba(242,246,246,.36)"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
            <path
              d="M75.2 68.8 C74.2 75 70.4 80.8 64.2 84.2"
              fill="none"
              stroke="rgba(214,225,229,.2)"
              strokeWidth="1"
              strokeLinecap="round"
            />
            <g className="ai-mark-star" filter={`url(#starGlow-${uid})`}>
              <path d={starPath(0.76)} fill={`url(#starFill-${uid})`} />
              <circle cx="60" cy="58" r="1.2" fill="#faf5e8" opacity="0.9" />
            </g>
          </g>
        </svg>
      ) : null}
    </div>
  );
}