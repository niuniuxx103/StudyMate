import { useId } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import paperFiber from '../../assets/cardgame/paper-fiber.webp';
import type { InferNode, InferRarity } from '../inference/types';
import { FORM_META, RARITY_META, formatAnchor, formOf, nodeTitle } from './meta';

/**
 * 顶部 112px 主题区里的细线雕花：16 圈同心金线 + 两角小枝。
 * 方向一 v29 的原参数（线宽 .4–.7、层不透明度 .76），只画在卡的上四分之一。
 */
function Ornament({ uid }: { uid: string }) {
  const gold = `cg-orn-gold-${uid}`;
  const arcs = Array.from({ length: 16 }, (_, index) => (
    <circle key={index} cx="150" cy="104" r={40 + index * 4.6} opacity={(0.3 - index * 0.014).toFixed(3)} />
  ));
  const sprig = (
    <>
      <path d="M2 30 C2 16 9 7 22 3" />
      <path d="M2 22 C2 12 6 6 14 2" />
      <path d="M9 30 C9 21 13 14 21 10" />
    </>
  );
  return (
    <svg className="cg-orn" viewBox="0 0 300 420" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={gold} x1="6%" y1="0%" x2="92%" y2="100%">
          <stop offset="0%" stopColor="var(--orn-a, #fff5d8)" stopOpacity=".9" />
          <stop offset="38%" stopColor="var(--orn-b, #dcb26a)" stopOpacity=".5" />
          <stop offset="72%" stopColor="var(--orn-c, #8a6326)" stopOpacity=".7" />
          <stop offset="100%" stopColor="var(--orn-d, #f7e4ac)" stopOpacity=".6" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#${gold})`} strokeWidth=".4">
        {arcs}
      </g>
      <g fill="none" stroke={`url(#${gold})`} strokeWidth=".7" opacity=".85">
        <g transform="translate(3 3)">{sprig}</g>
        <g transform="translate(297 3) scale(-1 1)">{sprig}</g>
        <path d="M150 6 L150 16" opacity=".6" strokeWidth=".5" />
        <path d="M150 100 L150 110" opacity=".45" strokeWidth=".5" />
      </g>
    </svg>
  );
}

export function GameCard({
  node,
  rarity,
  focused,
  disabled,
  result,
  slotted,
  round,
  onPlay,
  onFocus
}: {
  node: InferNode;
  rarity: InferRarity;
  focused: boolean;
  disabled: boolean;
  result?: boolean;
  /** 已落在工作台槽位：点击卡牌可撤回手牌。 */
  slotted?: boolean;
  /** 轮次只进卡面韵脚行，不参与判定；缺省按第一轮显示。 */
  round?: { index: number; total: number };
  onPlay: (key: string) => void;
  onFocus: (key: string) => void;
}) {
  const form = formOf(node);
  const meta = FORM_META[form];
  const rarityMeta = RARITY_META[rarity];
  const anchor = formatAnchor(node.at);
  const used = node.state === 'used';
  const derived = node.state === 'derived';
  const uid = useId().replace(/:/g, '');
  const roundIndex = Math.max(1, Math.min(round?.total || 4, round?.index || 1));
  const serial = String(Number(node.slot) + 1).padStart(2, '0');
  /** 常驻光效的相位：按卡槽错开 1.7s，相邻卡不会整齐同闪。 */
  const glowPhase = `${(((Number(node.slot) || 0) * 1.7) % 6).toFixed(2)}s`;
  /** 左上光源：指针位置只写 CSS 变量，不跑 rAF、不触发重渲染。 */
  const trackLight = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const style = event.currentTarget.style;
    style.setProperty('--mx', `${Math.round(x * 100)}%`);
    style.setProperty('--my', `${Math.round(y * 100)}%`);
    style.setProperty('--sweep', `${Math.round((0.2 + x * 0.66) * 100)}%`);
  };

  const className = [
    'cg-card',
    `is-${rarity}`,
    `is-form-${form}`,
    focused ? 'is-focused' : '',
    result ? 'is-result' : '',
    used ? 'is-used' : '',
    node.broken ? 'is-broken' : '',
    derived ? 'is-derived' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="cg-card-deal" data-deal-key={node.key}>
      <button
        type="button"
        className={className}
        data-card-key={node.key}
        data-rarity={rarity}
        data-form={form}
        style={{ '--cg-phase': glowPhase } as CSSProperties}
        tabIndex={focused ? 0 : -1}
        disabled={disabled}
        aria-label={`${meta.label}属性 ${node.broken ? '断链' : rarityMeta.craft}卡：${nodeTitle(node)}。${node.text}${
          anchor ? `，时间锚点 ${anchor}` : ''
        }${used ? '（已参与合成）' : ''}${slotted ? '（已放上工作台，点击可撤回手牌）' : ''}${
          node.broken ? '（断链卡，可免费弃置）' : ''
        }`}
        title={slotted ? `${node.text}（点击卡牌可撤回手牌）` : node.text}
        onClick={() => onPlay(node.key)}
        onFocus={() => onFocus(node.key)}
        onPointerMove={trackLight}
      >
        {rarity === 'rainbow' ? <span className="cg-orbit" aria-hidden /> : null}
        <span className="cg-face">
          <span className="cg-mat" aria-hidden>
            <i className="cg-mat-ground" />
            <i className="cg-mat-fiber" style={{ backgroundImage: `url(${paperFiber})` }} />
            <i className="cg-mat-glass" />
            <i className="cg-mat-sheen" />
            <i className="cg-mat-rim" />
          </span>
          <Ornament uid={uid} />
          <span className="cg-card-frame" aria-hidden />
          {rarity !== 'common' ? <span className={`cg-card-foil is-${rarity}`} aria-hidden /> : null}
          {rarity === 'rainbow' ? <span className="cg-card-holo" aria-hidden /> : null}
          {rarity !== 'common' ? <span className="cg-card-sweep" aria-hidden /> : null}
          <span className="cg-ink" aria-hidden />
          {result ? (
            <svg className="cg-gold-trace" viewBox="0 0 100 136" preserveAspectRatio="none" aria-hidden>
              <rect
                x="1.4"
                y="1.4"
                width="97.2"
                height="133.2"
                rx="4.6"
                pathLength={100}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          ) : null}

          <span className="cg-card-brand" aria-hidden>
            STUDY<b>MATE</b>
          </span>
          <span className="cg-emblem" aria-hidden>
            <b>{meta.glyph}</b>
          </span>
          <span className="cg-seal" aria-hidden>
            <b>{rarityMeta.mark}</b>
          </span>

          <span className="cg-paper">
            <span className="cg-card-title">{nodeTitle(node)}</span>
            <i className="cg-card-rule" aria-hidden />
            <span className="cg-card-text">{node.text}</span>
            <span className="cg-card-meta">
              <span className="cg-attr">
                <em>{meta.label}</em>
                <b>{meta.en}</b>
              </span>
              <span className="cg-rarity">{rarityMeta.craft}</span>
            </span>
            <span className="cg-round">
              第 {roundIndex} 轮 · 四轮复习
              <i aria-hidden />
            </span>
            <span className="cg-card-foot">
              <span className="cg-anchor" aria-hidden>
                {anchor ? `▶ ${anchor}` : '· · ·'}
              </span>
              <span className="cg-slot-no" aria-hidden>
                NO. {serial}
              </span>
            </span>
          </span>

          {derived && !node.final ? (
            <span className="cg-card-stamp" aria-hidden>
              {node.kind === 'claim' ? '结论' : '合成'}
            </span>
          ) : null}
          {node.final ? (
            <span className="cg-card-final" aria-hidden>
              终局
            </span>
          ) : null}
          {used ? (
            <span className="cg-used" aria-hidden>
              已参与
            </span>
          ) : null}
          {node.broken ? (
            <span className="cg-broken" aria-hidden>
              断链
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}

/** 卡牌在舞台里的坐标（左上角，px）。 */
export type CardPose = { x: number; y: number; rot: number; scale: number; z: number };

export function poseStyle(pose: CardPose): CSSProperties {
  return {
    transform: `translate3d(${Math.round(pose.x)}px, ${Math.round(pose.y)}px, 0) rotate(${pose.rot}deg) scale(${pose.scale})`,
    zIndex: pose.z
  };
}
