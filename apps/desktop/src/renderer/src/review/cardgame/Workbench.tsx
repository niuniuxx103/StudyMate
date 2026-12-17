import deskWood from '../../assets/cardgame/desk-wood.webp';
import deskStone from '../../assets/cardgame/desk-stone.webp';

export type DeskVariant = 'wood' | 'stone';

/**
 * 卡牌工作台背景：两套不同构图，而不是同图换材质。
 * - wood：实木合成台，左上斜射暖光、木纹划痕、旧铜包角与工具；
 * - stone：深空墨色石台，冷顶光、星屑浮尘、远处极淡星图。
 */
export function Workbench({ variant }: { variant: DeskVariant }) {
  const image = variant === 'wood' ? deskWood : deskStone;
  return (
    <div className={`cg-desk is-${variant}`} aria-hidden>
      <div className="cg-desk-image" style={{ backgroundImage: `url(${image})` }} />
      <div className="cg-desk-wash" />
      <div className="cg-desk-vignette" />
      <div className="cg-desk-grain" />
    </div>
  );
}
