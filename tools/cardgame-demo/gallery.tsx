import type { InferNode } from '../../apps/desktop/src/renderer/src/review/inference/types';
import { GameCard } from '../../apps/desktop/src/renderer/src/review/cardgame/GameCard';
import { Workbench } from '../../apps/desktop/src/renderer/src/review/cardgame/Workbench';
import { RARITY_META, rarityOf } from '../../apps/desktop/src/renderer/src/review/cardgame/meta';

type Sample = { node: InferNode; caption: string };

const base = {
  slot: 3,
  state: 'raw' as const,
  formAlt: 'concept' as const,
  at: 128,
  final: false
};

const RARITY_SAMPLES: Sample[] = [
  {
    caption: '普卡 · 哑光纸面 + 单线压边',
    node: {
      ...base,
      key: 'g-common',
      kind: 'fact',
      title: '状态去重与哈希表',
      text: '用哈希表记录已访问状态，两个方向共用同一份去重记录。',
      form: 'memory',
      depth: 0
    }
  },
  {
    caption: '银卡 · 拉丝银框 + 双层压线',
    node: {
      ...base,
      key: 'g-silver',
      kind: 'derived',
      state: 'derived',
      title: '队列与哈希的分工',
      text: '队列负责扩展顺序，哈希表负责去重，两者一起构成骨架。',
      form: 'code',
      depth: 1
    }
  },
  {
    caption: '金卡 · 烫金压纹 + 角花',
    node: {
      ...base,
      key: 'g-gold',
      kind: 'derived',
      state: 'derived',
      title: '相遇与最短路径',
      text: '两端在中间第一次相遇时，两条半程拼起来就是最短路径。',
      form: 'derivation',
      depth: 2
    }
  },
  {
    caption: '炫彩 · 虹彩描边 + 全息光泽',
    node: {
      ...base,
      key: 'g-rainbow',
      kind: 'claim',
      state: 'derived',
      final: true,
      title: '双向广搜的完整结论',
      text: '双端队列负责空间、哈希去重保证正确、相遇判定给出最短路径。',
      form: 'practice',
      depth: 3
    }
  }
];

const FORM_SAMPLES: Sample[] = [
  {
    caption: '记忆 · 赭石',
    node: {
      ...base,
      key: 'g-memory',
      kind: 'fact',
      title: '两端交替推进',
      text: '两端队列轮流推进一层，每层结束时成对比较，保证步数对齐。',
      form: 'memory',
      depth: 0
    }
  },
  {
    caption: '概念 · 雾蓝',
    node: {
      ...base,
      key: 'g-concept',
      kind: 'condition',
      title: '去重是正确性前提',
      text: '同一状态不能重复入队，否则队列会膨胀，复杂度退化。',
      form: 'concept',
      depth: 0
    }
  },
  {
    caption: '计算 · 青瓷',
    node: {
      ...base,
      key: 'g-derivation',
      kind: 'fact',
      title: '相遇即最短路径',
      text: '两端搜索在中间第一次相遇时，拼起来就是最短路径。',
      form: 'derivation',
      depth: 0
    }
  },
  {
    caption: '实践 · 苔绿',
    node: {
      ...base,
      key: 'g-practice',
      kind: 'distractor',
      title: '剪枝与复杂度',
      text: '剪枝能降低常数，但不会改变双向广搜的渐进复杂度。',
      form: 'practice',
      depth: 0
    }
  },
  {
    caption: '代码 · 紫棠',
    node: {
      ...base,
      key: 'g-code',
      kind: 'fact',
      title: '双向广搜 · 队列结构',
      text: '起点与终点同时入队，每次只扩展一层，搜索空间从 b^d 压到 b^(d/2)。',
      form: 'code',
      depth: 0
    }
  }
];

const noop = () => {};

function CardTile({ sample }: { sample: Sample }) {
  const rarity = rarityOf(sample.node);
  return (
    <figure className="gallery-item">
      <div className="gallery-card">
        <GameCard
          node={sample.node}
          rarity={rarity}
          focused={false}
          disabled
          onPlay={noop}
          onFocus={noop}
        />
      </div>
      <figcaption>
        <b>{RARITY_META[rarity].label}</b>
        {sample.caption}
      </figcaption>
    </figure>
  );
}

export function Gallery() {
  return (
    <div className="gallery-stage">
      <Workbench variant="photo" />
      <header className="gallery-head">
        <span className="gallery-kicker">CARD ATLAS</span>
        <h1>卡面与稀有度对照</h1>
        <p>同一套卡面组件：属性色 / 角标承载课程五型，稀有度靠卡框层次、烫金与全息光泽区分，而不是只换颜色。</p>
      </header>
      <section className="gallery-section">
        <h2>稀有度：普 / 银 / 金 / 炫彩</h2>
        <div className="gallery-row">
          {RARITY_SAMPLES.map((sample) => (
            <CardTile key={sample.node.key} sample={sample} />
          ))}
        </div>
      </section>
      <section className="gallery-section">
        <h2>属性：课程五型直接映射</h2>
        <div className="gallery-row">
          {FORM_SAMPLES.map((sample) => (
            <CardTile key={sample.node.key} sample={sample} />
          ))}
        </div>
      </section>
      <p className="gallery-note">卡面尺寸 196 × 268，扇形与卡槽共用同一组件；图中为静态对照，实际合成见演示页。</p>
    </div>
  );
}
