import deskPhoto from '../../assets/cardgame/workbench-b.webp';

export type DeskVariant = 'procedural' | 'photo';

/**
 * 卡牌工作台背景：两版方向交给用户选。
 * - procedural：纯 CSS/SVG 叠出来的木案 + 皮革垫 + 黄铜角件，零图片体积；
 * - photo：生成插画（webp 263 KB），叠一层暗角保证卡面可读。
 */
export function Workbench({ variant }: { variant: DeskVariant }) {
  return (
    <div className={`cg-desk is-${variant}`} aria-hidden>
      {variant === 'photo' ? (
        <div className="cg-desk-photo" style={{ backgroundImage: `url(${deskPhoto})` }} />
      ) : (
        <div className="cg-desk-procedural">
          <div className="cg-desk-wood" />
          <div className="cg-desk-mat">
            <i className="cg-desk-stitch" />
            <i className="cg-desk-stud is-tl" />
            <i className="cg-desk-stud is-tr" />
            <i className="cg-desk-stud is-bl" />
            <i className="cg-desk-stud is-br" />
          </div>
          <div className="cg-desk-prop is-lamp">
            <i className="cg-lamp-arm" />
            <i className="cg-lamp-shade" />
            <i className="cg-lamp-glow" />
          </div>
          <div className="cg-desk-prop is-cards">
            <i />
            <i />
            <i />
          </div>
          <div className="cg-desk-prop is-ink">
            <i />
          </div>
          <div className="cg-desk-prop is-tool">
            <i />
            <i />
          </div>
          <div className="cg-desk-scroll" />
        </div>
      )}
      <div className="cg-desk-shade" />
      <div className="cg-desk-glow" />
      <div className="cg-desk-grain" />
      <div className="cg-desk-vignette" />
    </div>
  );
}
