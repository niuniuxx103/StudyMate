import paperFiber from '@renderer/assets/cardgame/paper-fiber.webp';
import './material-lab.css';

type Rarity = 'common' | 'silver' | 'gold' | 'rainbow';

const RARITY: Array<{ key: Rarity; label: string; en: string; note: string }> = [
  { key: 'common', label: '普卡', en: 'COMMON', note: '银白金属 + 玻璃，单条光带' },
  { key: 'silver', label: '银卡', en: 'SILVER', note: '更亮银面 + 局部压印，双光带' },
  { key: 'gold', label: '金卡', en: 'GOLD', note: '暖金流光 + 烫印，三光带' },
  { key: 'rainbow', label: '炫彩', en: 'PRISM', note: '虹彩衍射 + 四角全息，四光带' }
];

const CARD = {
  glyph: '算',
  form: '计算',
  en: 'DERIVATION',
  title: '相遇即最短路径',
  text: '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径。',
  anchor: '03:38',
  serial: 'NO. 07'
};

/** 指针位置驱动整卡高光带与烫印角度；静止时用默认值，不跑任何常驻动画。 */
function trackLight(event: React.PointerEvent<HTMLElement>) {
  const host = event.currentTarget;
  const rect = host.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  const angle = Math.round(Math.atan2(y - 0.25, x - 0.25) * (180 / Math.PI));
  host.style.setProperty('--mx', `${Math.round(x * 100)}%`);
  host.style.setProperty('--my', `${Math.round(y * 100)}%`);
  host.style.setProperty('--sweep', `${Math.round(x * 100)}%`);
  host.style.setProperty('--light-angle', `${angle}deg`);
}

function MaterialCard({ rarity }: { rarity: Rarity }) {
  return (
    <article className={`mc-card is-${rarity}`} data-rarity={rarity} onPointerMove={trackLight}>
      <i className="mc-edge" aria-hidden />
      <span className="mc-face">
        <i className="mc-base" aria-hidden />
        <i className="mc-fiber" aria-hidden style={{ backgroundImage: `url(${paperFiber})` }} />
        <i className="mc-fiber is-coarse" aria-hidden style={{ backgroundImage: `url(${paperFiber})` }} />
        <i className="mc-deboss" aria-hidden />
        {rarity === 'silver' ? <i className="mc-emboss" aria-hidden /> : null}
        {rarity !== 'common' ? <i className="mc-foil" aria-hidden /> : null}
        {rarity === 'gold' ? <i className="mc-hot" aria-hidden /> : null}
        {rarity === 'rainbow' ? <i className="mc-diffract" aria-hidden /> : null}
        <i className="mc-glass" aria-hidden />
        <i className="mc-rim" aria-hidden />
        <i className="mc-refract" aria-hidden />
        <i className="mc-sheen" aria-hidden />
        <i className="mc-spec" aria-hidden />
        <i className="mc-window" aria-hidden />
        <i className="mc-scrim" aria-hidden />
        {rarity === 'rainbow' ? <i className="mc-holo" aria-hidden /> : null}
        <span className="mc-serial" aria-hidden>
          {CARD.serial}
        </span>

        <div className="mc-print">
          <span className="mc-attr">
            <b>{CARD.glyph}</b>
            <em>
              {CARD.form} · {CARD.en}
            </em>
          </span>
          <h3 className="mc-title">{CARD.title}</h3>
          <p className="mc-text">{CARD.text}</p>
          <span className="mc-rule" aria-hidden />
          <span className="mc-meta">
            <span className="mc-anchor" data-reg={`▶ ${CARD.anchor}`}>
              ▶ {CARD.anchor}
            </span>
            <span className="mc-no" data-reg={CARD.serial}>
              {CARD.serial}
            </span>
          </span>
        </div>
      </span>
    </article>
  );
}

/**
 * 材质特写：同一张卡、300×420，只比较稀有度工艺。
 * 这里只评审材质，不接生产 GameCard；确认后再铺全部卡面。
 */
export function MaterialLab() {
  return (
    <div className="mat-stage">
      <header className="mat-head">
        <span className="mat-kicker">CARD MATERIAL · 4 CRAFTS</span>
        <h1>整卡金属 + 玻璃，四档递进</h1>
        <p>
          同一张卡、同一机位、300×420：保留暖纸坡度、1–2px 边材、方向性投影与深墨蓝印刷字，
          再把金属渐变、玻璃反射与内发光铺到整张卡面。四档从银白金属到暖金流光再到虹彩全息，亮度、光带数量与扫光范围逐级增强；
          高光只跟指针走，不开常驻动画。
        </p>
      </header>

      <div className="mat-row">
        {RARITY.map((item) => (
          <figure className="mat-item" key={item.key}>
            <div className="mat-shot">
              <MaterialCard rarity={item.key} />
            </div>
            <figcaption>
              <b>
                {item.label} · {item.en}
              </b>
              <span>{item.note}</span>
            </figcaption>
          </figure>
        ))}
      </div>

      <section className="mat-sweep" id="mat-sweep">
        <h2>指针扫过：普卡 → 炫彩</h2>
        <div className="mat-row is-pair">
          <figure className="mat-item">
            <div className="mat-shot">
              <MaterialCard rarity="common" />
            </div>
            <figcaption>
              <b>普卡 · 银白金属</b>
              <span>单条高光带，玻璃内发光</span>
            </figcaption>
          </figure>
          <figure className="mat-item">
            <div className="mat-shot">
              <MaterialCard rarity="rainbow" />
            </div>
            <figcaption>
              <b>炫彩 · 虹彩全息</b>
              <span>四条高光带 + 衍射 + 四角全息</span>
            </figcaption>
          </figure>
        </div>
      </section>

      <section className="mat-shadow">
        <h2>落地 / 抬起：阴影方向固定来自左上</h2>
        <div className="mat-row is-pair">
          <figure className="mat-item">
            <div className="mat-shot">
              <MaterialCard rarity="gold" />
            </div>
            <figcaption>
              <b>落地</b>
              <span>7px / 10px 投射 + 2px 接触阴影，边材压在台面上</span>
            </figcaption>
          </figure>
          <figure className="mat-item">
            <div className="mat-shot is-lifted">
              <MaterialCard rarity="gold" />
            </div>
            <figcaption>
              <b>抬起</b>
              <span>15px / 25px 更散、更淡，接触阴影收窄</span>
            </figcaption>
          </figure>
        </div>
      </section>

      <p className="mat-note">
        这一页只做材质特写，生产 <code>GameCard</code> 尚未替换。确认后按同一套层铺到全部卡面，并补发牌 / 落位 / 合成三处的阴影状态。
      </p>
    </div>
  );
}
