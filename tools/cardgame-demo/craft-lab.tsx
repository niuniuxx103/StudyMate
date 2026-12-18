import { GameCard, poseStyle } from '@renderer/review/cardgame/GameCard';
import { Workbench } from '@renderer/review/cardgame/Workbench';
import { rarityOf } from '@renderer/review/cardgame/meta';
import type { InferNode, InferRarity } from '@renderer/review/inference/types';
import './craft-lab.css';

/**
 * 受控演示数据：同一张卡给四个 depth，生产 GameCard 会把它翻成四档工艺。
 * 真实一局的初始手牌 depth 全是 0，所以扇形里几乎永远只有普卡；
 * 这一页只负责让四档同屏可见，不改 core 的稀有度规则。
 */
const NODE_BASE: Omit<InferNode, 'key' | 'depth'> = {
  kind: 'fact',
  text: '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径。',
  slot: 6,
  state: 'raw',
  title: '相遇即最短路径',
  form: 'derivation',
  formAlt: 'concept',
  at: 268,
  final: false
};

const FAN: Array<{ depth: number; note: string }> = [
  { depth: 0, note: 'L1 无箔 · 哑光纸面 + 单线框' },
  { depth: 1, note: 'L2 冷银镜面 + 57° 细密斜纹' },
  { depth: 2, note: 'L3 暖金拉丝 + 双层浮雕 + 金线' },
  { depth: 3, note: 'L4 虹彩衍射 + 镭射横纹' }
];

const NODES = FAN.map((item, index) => ({
  ...NODE_BASE,
  key: `craft-${index}`,
  depth: item.depth,
  slot: index
}));

/** 生产手牌几何：1440×880、卡 300×420、手牌 0.908、间距 125、焦点在第 2 张。 */
const HAND_SCALE = 0.908;
const FAN_TOP = 880 - 420 * HAND_SCALE - 24;
const SPACING = 125;
const originShiftY = (scale: number) => (1 - scale) * 420 * 0.88;

function fanPose(offset: number) {
  const dist = Math.abs(offset);
  const scale = HAND_SCALE * Math.max(0.87, 1 - dist * 0.03);
  return {
    x: 720 + offset * SPACING - 150,
    y: FAN_TOP + Math.min(dist, 6) * 3 * HAND_SCALE - originShiftY(scale),
    rot: Math.max(-15, Math.min(15, offset * 3.6)),
    scale,
    z: 300 - Math.round(dist * 10)
  };
}

const OFFSETS = [-1, 0, 1, 2];

const noop = () => {};

function LabCard({ node, rarity }: { node: InferNode; rarity: InferRarity }) {
  return (
    <GameCard
      node={node}
      rarity={rarity}
      focused={false}
      disabled={false}
      round={{ index: 1, total: 4 }}
      onPlay={noop}
      onFocus={noop}
    />
  );
}

function Fan({ view }: { view: 'fan' | 'fan70' }) {
  return (
    <div className={`craft-fan ${view === 'fan70' ? 'is-70' : ''}`}>
      {NODES.map((node, index) => {
        const rarity = rarityOf(node);
        return (
          <div key={node.key} className="craft-card" style={poseStyle(fanPose(OFFSETS[index]))}>
            <LabCard node={node} rarity={rarity} />
          </div>
        );
      })}
      <span className="craft-fan-order">← L1 普卡 · L2 银卡 · L3 金卡 · L4 炫彩 →</span>
    </div>
  );
}

function Row() {
  return (
    <div className="craft-row">
      {NODES.map((node, index) => {
        const rarity = rarityOf(node);
        return (
          <figure className="craft-cell" key={node.key}>
            <div className="craft-cell-card">
              <LabCard node={node} rarity={rarity} />
            </div>
            <figcaption>
              <b>{['L1', 'L2', 'L3', 'L4'][index]}</b>
              {FAN[index].note}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/**
 * 四档工艺对照：扇形同机位 1:1、同一扇形缩到 0.7、以及四张单卡并排。
 * 卡面就是生产 GameCard，不加任何实验室专用卡面样式。
 */
export function CraftLab() {
  const view = new URLSearchParams(location.search).get('view');
  const mode = view === 'fan70' || view === 'row' ? view : 'fan';
  return (
    <div className="craft-shell">
      <div className={`cg-stage cg-craft-stage is-${mode}`}>
        <Workbench variant="wood" />
        <header className="craft-head">
          <span className="craft-kicker">RARITY DIAGNOSIS · CONTROLLED BOARD</span>
          <h1>四档工艺同屏：先确认它到底出不出现</h1>
          <p>
            生产稀有度只由<b>合成深度</b>决定：depth 0 普卡、1 银卡、2 金卡、≥3 或终局炫彩。
            初始手牌 depth 全是 0，正常一局只会临时产出 1 银、1 金、1 炫彩，且很快被消耗或回槽，
            所以扇形里几乎永远只有普卡——不是箔面太弱，是分布看不到。
          </p>
          <p className="craft-rule">
            受控数据：同一张卡分别给 depth 0 / 1 / 2 / 3，卡面、字号、扇形 pose 全部走生产代码。
          </p>
        </header>
        {mode === 'row' ? <Row /> : <Fan view={mode} />}
        <p className="craft-note">
          {mode === 'fan70'
            ? '同一机位、同一扇形，整体缩到 0.7：不看小字，靠边材冷暖、框线层次与顶部主题区纹理分档。'
            : '同机位扇形：每张卡 300×420，按生产手牌 pose（0.908 / 间距 125 / 焦点第 2 张）叠放。'}
        </p>
      </div>
    </div>
  );
}
