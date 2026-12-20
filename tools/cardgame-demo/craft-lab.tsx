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

/** 常驻光效静帧：四档各一张。 */
const GLOW4 = [0, 1, 2, 3].map((depth) => ({
  ...NODE_BASE,
  key: `glow-${depth}`,
  depth,
  slot: depth
}));

/** 性能采样：6 张高稀有度卡（2 银 / 2 金 / 2 炫彩）。 */
const GLOW6 = [1, 2, 3, 1, 2, 3].map((depth, index) => ({
  ...NODE_BASE,
  key: `glow6-${index}`,
  depth,
  slot: index
}));

/** 生产手牌：6 张里 1 银（core 下发 rarity）、1 金（15% 命中样例）、其余普卡。 */
const HAND6: InferNode[] = [0, 1, 2, 3, 4, 5].map((index) => ({
  ...NODE_BASE,
  key: `hand-${index}`,
  depth: 0,
  slot: index,
  rarity: index === 1 ? 'silver' : index === 4 ? 'gold' : null
}));

/** 五级合成链：depth 1→5，文本取 120 字上限，验证卡面不撑破。 */
const CHAIN_TEXT = (level: number) => {
  const head = `${['两条依据', '中间结论', '跨节主干', '整节结论', '本节主张'][level - 1]}：`;
  const body =
    '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径；这一步还要把队列按层展开、用哈希表记录访问过的节点，才能保证第一次相遇就是最优解。要讲清这一步，得先说明按层展开为什么能保证最短，再把两条半程的边界条件补齐。';
  return `${head}${body}`.slice(0, 110);
};

const CHAIN5: InferNode[] = [1, 2, 3, 4, 5].map((depth) => ({
  ...NODE_BASE,
  key: `chain-${depth}`,
  depth,
  slot: depth,
  state: 'derived',
  kind: 'derived',
  text: CHAIN_TEXT(depth),
  title: `${depth} 级推断结论`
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

/** 四档常驻光效并排：留出卡外空间，静帧里能看清光晕与微粒。 */
function GlowRow() {
  return (
    <div className="craft-glow-row">
      {GLOW4.map((node) => {
        const rarity = rarityOf(node);
        return (
          <div className="craft-glow-cell" key={node.key}>
            <LabCard node={node} rarity={rarity} />
          </div>
        );
      })}
    </div>
  );
}

/** 6 张高稀有度卡同屏：2 银 / 2 金 / 2 炫彩，用于性能与全景。 */
function GlowFan() {
  return (
    <div className="craft-fan is-glow6">
      {GLOW6.map((node, index) => {
        const rarity = rarityOf(node);
        const offset = index - 2;
        return (
          <div key={node.key} className="craft-card" style={poseStyle(fanPose(offset))}>
            <LabCard node={node} rarity={rarity} />
          </div>
        );
      })}
      <span className="craft-fan-order">2 银 · 2 金 · 2 炫彩 · 相位按卡槽错开 1.7s</span>
    </div>
  );
}

/** 生产手牌 6 张：1 银 + 1 金（15% 命中样例）+ 4 普，稀有度全部来自 core 下发字段。 */
function HandFan() {
  return (
    <div className="craft-hand-row">
      {HAND6.map((node) => {
        const rarity = rarityOf(node);
        return (
          <figure className="craft-hand-cell" key={node.key}>
            <div className="craft-hand-card">
              <LabCard node={node} rarity={rarity} />
            </div>
            <figcaption>{rarity === 'silver' ? '银' : rarity === 'gold' ? '金' : '普'}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** 五级合成链：depth 1→5 并排，文本全部取 120 字上限。 */
function ChainRow() {
  return (
    <div className="craft-chain-row">
      {CHAIN5.map((node) => {
        const rarity = rarityOf(node);
        return (
          <figure className="craft-chain-cell" key={node.key}>
            <div className="craft-chain-card">
              <LabCard node={node} rarity={rarity} />
            </div>
            <figcaption>depth {node.depth} · {node.text.length} 字</figcaption>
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
  const mode =
    view === 'fan70' || view === 'row' || view === 'glow' || view === 'glow6' || view === 'hand' || view === 'chain5'
      ? view
      : 'fan';
  const isGlow = mode === 'glow' || mode === 'glow6';
  const isHand = mode === 'hand';
  const isChain = mode === 'chain5';
  return (
    <div className="craft-shell">
      <div className={`cg-stage cg-craft-stage is-${mode}`}>
        <Workbench variant="wood" />
        <header className="craft-head">
          <span className="craft-kicker">
            {isGlow
              ? 'AMBIENT CRAFT LIGHT · 1 / 2 / 3 LAYERS'
              : isHand
                ? 'DEALT HAND · RARITY IS DISPLAY ONLY'
                : isChain
                  ? 'FUSION CHAIN · DEPTH 1 → 5'
                  : 'RARITY DIAGNOSIS · CONTROLLED BOARD'}
          </span>
          <h1>
            {isGlow
              ? '高稀有度常驻光效：逐档更绚烂，但不抢文字'
              : isHand
                ? '高稀有度常驻手牌：6 张里 1 银，金卡按概率'
                : isChain
                  ? '五级合成链：文本到 110 字就截断，不撑破卡面'
                  : '四档工艺同屏：先确认它到底出不出现'}
          </h1>
          {isGlow ? (
            <>
              <p>
                银：冷银呼吸光晕 + 边缘细光（1 层）；金：暖金呼吸 + 框线流光 + 金尘上浮（2 层）；
                炫彩：虹彩环 + 彩色微粒环绕 + 边缘衍射光（3 层）。周期 5.2–7.6s，按卡槽错开 1.7s，不做频闪。
              </p>
              <p className="craft-rule">
                光层全部在卡体边材之外或顶部主题区，标题与时间锚点始终留在纸面上，不参与发光。
                动画只动 CSS box-shadow / background-position，不启 JS rAF。
              </p>
            </>
          ) : isHand ? (
            <>
              <p>
                首批 6 张手牌按 depth 分布放 1 张银卡（固定名额），金卡每张 15% 概率、单轮封顶 1 张，
                炫彩不进手牌、只留给终局产出。比例在 <code>review.rarity.tuning</code> 可调。
              </p>
              <p className="craft-rule">
                稀有度只是展示层：判分、难度、复习调度、知识点语义都不读这个字段；同一局刷新后分布不变。
              </p>
            </>
          ) : isChain ? (
            <>
              <p>
                合成卡文本来自配方 <code>out_text</code>，不是两张输入拼接；生成侧限 80–110 字，
                下发时再统一压到 120 字并加省略号。depth 1→5 逐级并排，验证不撑破卡面。
              </p>
              <p className="craft-rule">链深上限 5 层，超过的配方在 schema 校验阶段直接被拒、退回本地兜底。</p>
            </>
          ) : (
            <>
              <p>
                生产稀有度只由<b>合成深度</b>决定：depth 0 普卡、1 银卡、2 金卡、≥3 或终局炫彩。
                初始手牌 depth 全是 0，正常一局只会临时产出 1 银、1 金、1 炫彩，且很快被消耗或回槽，
                所以扇形里几乎永远只有普卡——不是箔面太弱，是分布看不到。
              </p>
              <p className="craft-rule">
                受控数据：同一张卡分别给 depth 0 / 1 / 2 / 3，卡面、字号、扇形 pose 全部走生产代码。
              </p>
            </>
          )}
        </header>
        {isGlow ? (
          mode === 'glow' ? <GlowRow /> : <GlowFan />
        ) : isHand ? (
          <HandFan />
        ) : isChain ? (
          <ChainRow />
        ) : mode === 'row' ? (
          <Row />
        ) : (
          <Fan view={mode} />
        )}
        <p className="craft-note">
          {isGlow
            ? mode === 'glow'
              ? '四档常驻光效静帧：左→右 L1 普 · L2 银 · L3 金 · L4 炫彩；光晕在静帧上保持可见。'
              : '6 张高稀有度同屏：2 银 / 2 金 / 2 炫彩，用于空闲帧时间与合成峰值复测。'
            : isHand
              ? '6 张生产手牌：左侧第 2 张银、右侧第 2 张金，其余普卡；稀有度来自 core 下发字段。'
              : isChain
                ? '五级合成链：depth 1–5，文本 120 字上限，卡面按 2 行标题 / 4 行正文裁切。'
                : mode === 'fan70'
                  ? '同一机位、同一扇形，整体缩到 0.7：不看小字，靠边材冷暖、框线层次与顶部主题区纹理分档。'
                  : '同机位扇形：每张卡 300×420，按生产手牌 pose（0.908 / 间距 125 / 焦点第 2 张）叠放。'}
        </p>
      </div>
    </div>
  );
}
