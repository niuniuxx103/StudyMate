import './style-lab.css';

const CARD = {
  glyph: '算',
  label: '计算',
  en: 'DERIVATION',
  title: '相遇即最短路径',
  text: '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径。',
  anchor: '03:38',
  serial: 'NO. 07',
  rarity: 'GOLD'
};

/**
 * 卡面方向探索：同一内容、同一机位、同一金卡稀有度，只比较边框 / 材质 / 排布。
 * 这里不是生产卡；选定后再落到 GameCard。
 */
export function StyleLab() {
  return (
    <div className="lab-stage" style={{ ['--attr' as string]: '#2f7f76' }}>
      <header className="lab-head">
        <span className="lab-kicker">CARD DIRECTION · 3 STUDIES</span>
        <h1>卡面方向：先选一种，再落地</h1>
        <p>
          同一内容、同一机位、同一金卡稀有度，只比较边框结构、材质与信息排布。三版都遵守：外细线 + 内浮雕台阶、四角轻收口、
          信息压在下三分之一、属性色只占角标与一线。
        </p>
      </header>

      <div className="lab-row">
        <figure className="lab-item">
          <figcaption>
            <b>S1 · 纸本档案</b>
            <span>纸纹 / 双压线 / 盲压圆章 / 居中式底部信息</span>
          </figcaption>
          <article className="sl-card sl-paper">
            <i className="sl-paper-grain" aria-hidden />
            <i className="sl-foil-corner" aria-hidden />
            <i className="sl-frame" aria-hidden />
            <i className="sl-inner" aria-hidden />
            <span className="sl-serial">{CARD.serial}</span>
            <span className="sl-blind" aria-hidden>
              {CARD.glyph}
            </span>
            <div className="sl-info">
              <span className="sl-attr">
                <i>{CARD.glyph}</i>
                <em>
                  {CARD.label} · {CARD.en}
                </em>
              </span>
              <h3>{CARD.title}</h3>
              <p>{CARD.text}</p>
              <span className="sl-attr-line" aria-hidden />
              <span className="sl-meta">
                <span>▶ {CARD.anchor}</span>
                <span>{CARD.rarity}</span>
              </span>
            </div>
          </article>
        </figure>

        <figure className="lab-item">
          <figcaption>
            <b>S2 · 金属铭牌</b>
            <span>拉丝钢 / 内倒角 / 四角铜栓 / 左对齐数据栏</span>
          </figcaption>
          <article className="sl-card sl-metal">
            <i className="sl-brush" aria-hidden />
            <i className="sl-frame" aria-hidden />
            <i className="sl-inner" aria-hidden />
            <i className="sl-screw is-tl" aria-hidden />
            <i className="sl-screw is-tr" aria-hidden />
            <i className="sl-screw is-bl" aria-hidden />
            <i className="sl-screw is-br" aria-hidden />
            <span className="sl-serial">{CARD.serial} / 24</span>
            <span className="sl-etch" aria-hidden>
              07
            </span>
            <div className="sl-info">
              <span className="sl-kicker">
                {CARD.en} / {CARD.label}
              </span>
              <h3>{CARD.title}</h3>
              <p>{CARD.text}</p>
              <span className="sl-attr-line" aria-hidden />
              <span className="sl-meta">
                <span>▶ {CARD.anchor}</span>
                <span>{CARD.rarity}</span>
              </span>
            </div>
          </article>
        </figure>

        <figure className="lab-item">
          <figcaption>
            <b>S3 · 朱砂索引</b>
            <span>米纸 / 朱砂双线 / 右侧竖标 / 点阵留白</span>
          </figcaption>
          <article className="sl-card sl-index">
            <i className="sl-dots" aria-hidden />
            <i className="sl-frame" aria-hidden />
            <i className="sl-inner" aria-hidden />
            <span className="sl-seal" aria-hidden>
              证
            </span>
            <i className="sl-gold-corner" aria-hidden />
            <span className="sl-vert">
              <b>{CARD.glyph}</b>
              <em>{CARD.label}</em>
              <em>{CARD.rarity}</em>
            </span>
            <div className="sl-info">
              <h3>{CARD.title}</h3>
              <p>{CARD.text}</p>
              <span className="sl-attr-line" aria-hidden />
              <span className="sl-meta">
                <span>▶ {CARD.anchor}</span>
                <span>{CARD.serial}</span>
              </span>
            </div>
          </article>
        </figure>
      </div>

      <p className="lab-note">
        S1 偏“档案纸卡”，S2 偏“金属铭牌”，S3 偏“朱砂索引”。三版都以金卡展示；正式实现时稀有度只替换材质与角花，
        S1/S2/S3 的排版方向保留。选一版后我再改生产 GameCard，其余两版只留档。
      </p>
    </div>
  );
}
