import { GameCard } from '@renderer/review/cardgame/GameCard';
import type { InferNode } from '@renderer/review/inference/types';
import './design-lab.css';

const NODE: InferNode = {
  key: 'design-demo',
  kind: 'claim',
  slot: 6,
  state: 'given',
  form: 'derivation',
  title: '相遇即最短路径',
  text: '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径。',
  at: 218,
  depth: 0
};

const VARIANT: Array<{ key: string; label: string; note: string }> = [
  { key: 'current', label: '当前生产卡', note: 'v26 金属玻璃，版式沿用旧稿' },
  { key: 'a', label: '方向 A · 藏书票', note: '衬线标题、上留白、盲压圆章、信息集中下三分之一' },
  { key: 'b', label: '方向 B · 仪器铭牌', note: '等宽小字、左侧属性柱、刻度脚注、去水印' }
];

function Card({ variant, rarity }: { variant: string; rarity: 'silver' | 'gold' }) {
  return (
    <div className={`dl-variant is-${variant}`}>
      <GameCard node={NODE} rarity={rarity} focused={false} disabled onPlay={() => {}} onFocus={() => {}} />
    </div>
  );
}

/**
 * 卡面设计评审：只改 1–2 张卡，比较当前版与两档方向。
 * 生产 GameCard 原样复用，差异全部由外层 class 驱动。
 */
export function DesignLab() {
  return (
    <div className="dl-stage">
      <header className="dl-head">
        <span className="dl-kicker">DESIGN REVIEW · 2026-12-18</span>
        <h2>卡面设计：当前版 vs 两档方向</h2>
        <p>同一张「相遇即最短路径」，银卡与金卡各一组；只改版式与装饰，材质层不动。</p>
      </header>
      {(['silver', 'gold'] as const).map((rarity) => (
        <section className="dl-row" key={rarity}>
          <h3>{rarity === 'silver' ? '银卡' : '金卡'}</h3>
          <div className="dl-cards">
            {VARIANT.map((variant) => (
              <figure className="dl-item" key={variant.key}>
                <div className={`dl-shot is-${variant.key}`}>
                  <Card variant={variant.key} rarity={rarity} />
                </div>
                <figcaption>
                  <b>{variant.label}</b>
                  <span>{variant.note}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
