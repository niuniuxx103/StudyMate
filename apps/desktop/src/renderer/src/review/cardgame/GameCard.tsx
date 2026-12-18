import type { CSSProperties, PointerEvent } from 'react';
import paperFiber from '../../assets/cardgame/paper-fiber.webp';
import type { InferNode, InferRarity } from '../inference/types';
import { FORM_META, RARITY_META, formatAnchor, formOf, nodeTitle } from './meta';

export function GameCard({
  node,
  rarity,
  focused,
  disabled,
  result,
  onPlay,
  onFocus
}: {
  node: InferNode;
  rarity: InferRarity;
  focused: boolean;
  disabled: boolean;
  result?: boolean;
  onPlay: (key: string) => void;
  onFocus: (key: string) => void;
}) {
  const form = formOf(node);
  const meta = FORM_META[form];
  const rarityMeta = RARITY_META[rarity];
  const anchor = formatAnchor(node.at);
  const used = node.state === 'used';
  const derived = node.state === 'derived';
  /** 左上光源：指针位置只写 CSS 变量，不跑 rAF、不触发重渲染。 */
  const trackLight = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const style = event.currentTarget.style;
    style.setProperty('--mx', `${Math.round(x * 100)}%`);
    style.setProperty('--my', `${Math.round(y * 100)}%`);
    style.setProperty('--sweep', `${Math.round(x * 100)}%`);
    style.setProperty('--light-angle', `${Math.round(Math.atan2(y - 0.2, x - 0.2) * (180 / Math.PI))}deg`);
  };

  const className = [
    'cg-card',
    `is-${rarity}`,
    `is-form-${form}`,
    focused ? 'is-focused' : '',
    result ? 'is-result' : '',
    used ? 'is-used' : '',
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
        tabIndex={focused ? 0 : -1}
        disabled={disabled}
        aria-label={`${meta.label}属性 ${rarityMeta.label}卡：${nodeTitle(node)}。${node.text}${
          anchor ? `，时间锚点 ${anchor}` : ''
        }${used ? '（已参与合成，仍可继续使用）' : ''}`}
        title={node.text}
        onClick={() => onPlay(node.key)}
        onFocus={() => onFocus(node.key)}
        onPointerMove={trackLight}
      >
        <span className="cg-card-wash" aria-hidden />
        <span className="cg-mat" aria-hidden>
          <i className="cg-mat-metal" />
          <i className="cg-mat-fiber" style={{ backgroundImage: `url(${paperFiber})` }} />
          <i className="cg-mat-deboss" />
          <i className="cg-mat-glass" />
          <i className="cg-mat-rim" />
          <i className="cg-mat-refract" />
          <i className="cg-mat-sheen" />
          <i className="cg-mat-spec" />
          <i className="cg-mat-window" />
          <i className="cg-mat-scrim" />
        </span>
        <span className="cg-card-mark" aria-hidden>
          {meta.glyph}
        </span>
        <span className="cg-card-frame" aria-hidden />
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
        {rarity !== 'common' ? (
          <span className="cg-card-corners" aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : null}
        {rarity === 'gold' || rarity === 'rainbow' ? <span className="cg-card-foil" aria-hidden /> : null}
        {rarity === 'rainbow' ? <span className="cg-card-holo" aria-hidden /> : null}

        <span className="cg-card-head">
          <span className="cg-attr">
            <b>{meta.glyph}</b>
            <em>{meta.label}</em>
          </span>
          <span className="cg-rarity">
            <span className="cg-pips" aria-hidden>
              {Array.from({ length: rarityMeta.pips }, (_, index) => (
                <i key={index} />
              ))}
            </span>
            <em>{rarityMeta.label}</em>
          </span>
        </span>

        <span className="cg-card-title">{nodeTitle(node)}</span>
        <span className="cg-card-rule" aria-hidden />
        <span className="cg-card-text">{node.text}</span>

        <span className="cg-card-foot">
          <span className="cg-anchor" aria-hidden>
            {anchor ? `▶ ${anchor}` : '· · ·'}
          </span>
          <span className="cg-slot-no" aria-hidden>
            {String(Number(node.slot) + 1).padStart(2, '0')}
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
