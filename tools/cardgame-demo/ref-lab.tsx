/**
 * 卡面修订实验室 v29：两个方向都改，三条硬约束。
 * 1) 配色收敛：单卡 = 一个主题色 + 一种金属（方向一金 / 方向二银）+ 纸墨中性色。
 * 2) 字号版面：文字区 ≥ 卡面四成，标题 27–28px、正文 11.5px、锚点 ≥13px。
 * 3) 装饰让位：雕花只留在顶部主题区，线细、透明度低，信息区留白。
 * 这里不接生产 GameCard；用户选定后再铺。无贴图动画、无 rAF、无灯光循环。
 */
import type { CSSProperties } from 'react';
import deskWood from '@renderer/assets/cardgame/desk-wood.webp';
import './ref-lab.css';

type Dir = 'r1' | 'r2';
/** 四档改成「箔面工艺 + 覆盖面积」，金属统一由方向决定，避免金卡上再压银。 */
type Craft = 'l1' | 'l2' | 'l3' | 'l4';

/** 印章字：L1 普卡 / L2 哑箔 / L3 亮箔 / L4 小全息。 */
const CRAFT_MARK: Record<Craft, string> = { l1: '普', l2: '哑', l3: '亮', l4: '炫' };

/**
 * 方向一：三套同色系深青（墨绿 / 深青 / 墨蓝）+ 金 + 米白纸。
 * 方向二：三套同色系冷灰（钢蓝 / 石板 / 墨黑）+ 银 + 墨。
 */
const THEME: Record<string, Record<string, string>> = {
  pine: {
    '--d0': '#06110c',
    '--d1': '#0d2a20',
    '--d2': '#1d5a43',
    '--team': '#3f8f72',
    '--edge1': '#e3cd9d',
    '--edge2': '#a9843c',
    '--edge3': '#6b501f',
    '--paper': '#e9dfc8',
    '--ink': '#241b10'
  },
  teal: {
    '--d0': '#05100f',
    '--d1': '#0c2a2c',
    '--d2': '#17555a',
    '--team': '#3d8f92',
    '--edge1': '#e3cd9d',
    '--edge2': '#a9843c',
    '--edge3': '#6b501f',
    '--paper': '#e8dfcb',
    '--ink': '#241b10'
  },
  navy: {
    '--d0': '#050a12',
    '--d1': '#0e2032',
    '--d2': '#1d3f5c',
    '--team': '#4a7fa8',
    '--edge1': '#e3cd9d',
    '--edge2': '#a9843c',
    '--edge3': '#6b501f',
    '--paper': '#e7decd',
    '--ink': '#241b10'
  },
  steel: {
    '--d0': '#070c12',
    '--d1': '#122232',
    '--d2': '#26455f',
    '--team': '#4b86ad',
    '--edge1': '#e2e9f0',
    '--edge2': '#94a4b5',
    '--edge3': '#5a6a7a',
    '--paper': '#10161c',
    '--ink': '#e8eef5'
  },
  slate: {
    '--d0': '#080a0c',
    '--d1': '#1a2026',
    '--d2': '#38424b',
    '--team': '#7d8d99',
    '--edge1': '#e2e9f0',
    '--edge2': '#94a4b5',
    '--edge3': '#5a6a7a',
    '--paper': '#0f1316',
    '--ink': '#e8eef5'
  },
  graphite: {
    '--d0': '#050607',
    '--d1': '#121517',
    '--d2': '#262b2f',
    '--team': '#9aa3aa',
    '--edge1': '#e2e9f0',
    '--edge2': '#94a4b5',
    '--edge3': '#5a6a7a',
    '--paper': '#0c0f11',
    '--ink': '#e8eef5'
  }
};

type Seed = {
  glyph: string;
  form: string;
  formEn: string;
  title: string;
  text: string;
  anchor: string;
  serial: string;
  conf: string;
};

const POOL: Seed[] = [
  {
    glyph: '算',
    form: '计算',
    formEn: 'CALCULATION',
    title: '相遇即最短路径',
    text: '两端搜索在中间第一次相遇时，两条半程拼起来就是最短路径。',
    anchor: '03:38',
    serial: 'NO. 07',
    conf: '0.82'
  },
  {
    glyph: '表',
    form: '结构',
    formEn: 'STRUCTURE',
    title: '哈希表负载因子',
    text: '装填因子超过 0.75 就扩容，桶内链表转红黑树，均摊 O(1)。',
    anchor: '12:05',
    serial: 'NO. 12',
    conf: '0.74'
  },
  {
    glyph: '序',
    form: '算法',
    formEn: 'ALGORITHM',
    title: '快排分区点选择',
    text: '三数取中避免有序输入退化，小区间切回插入排序。',
    anchor: '21:14',
    serial: 'NO. 19',
    conf: '0.68'
  },
  {
    glyph: '规',
    form: '方法',
    formEn: 'METHOD',
    title: '动态规划状态定义',
    text: '状态要满足无后效性：只依赖已决策的前缀，不回头改。',
    anchor: '05:52',
    serial: 'NO. 23',
    conf: '0.79'
  },
  {
    glyph: '程',
    form: '系统',
    formEn: 'SYSTEM',
    title: '进程与线程边界',
    text: '进程独占地址空间，线程共享堆，各自持有栈与寄存器。',
    anchor: '33:20',
    serial: 'NO. 31',
    conf: '0.71'
  },
  {
    glyph: '缓',
    form: '存储',
    formEn: 'STORAGE',
    title: '缓存命中与淘汰',
    text: 'LRU 用哈希表加双向链表，把最近未用挤到尾部淘汰。',
    anchor: '47:36',
    serial: 'NO. 42',
    conf: '0.76'
  }
];

type Spec = Seed & {
  id: string;
  dir: Dir;
  craft: Craft;
  style: CSSProperties;
};

function spec(dir: Dir, index: number, theme: string, craft: Craft): Spec {
  const seed = POOL[index];
  // 光位固定左上，与台面斜射光同向；扫光只压在顶部主题区，不进入文字区。
  const style = {
    ...THEME[theme],
    '--mx': '32%',
    '--my': '14%',
    '--sweep': '52%'
  } as CSSProperties;
  return { ...seed, id: `${dir}-${theme}`, dir, craft, style };
}

/** 6 张手牌：3 套同色系 × 2，四档工艺都出现一次以上。 */
const FAN_R1: Spec[] = [
  spec('r1', 0, 'pine', 'l3'),
  spec('r1', 1, 'teal', 'l2'),
  spec('r1', 2, 'navy', 'l4'),
  spec('r1', 3, 'teal', 'l1'),
  spec('r1', 4, 'navy', 'l3'),
  spec('r1', 5, 'pine', 'l2')
];

const FAN_R2: Spec[] = [
  spec('r2', 0, 'steel', 'l2'),
  spec('r2', 1, 'slate', 'l3'),
  spec('r2', 2, 'graphite', 'l1'),
  spec('r2', 3, 'steel', 'l4'),
  spec('r2', 4, 'slate', 'l2'),
  spec('r2', 5, 'graphite', 'l3')
];

/** 指针位置驱动高光带；静止时用每张卡自带的默认光位，不跑常驻动画。 */
function trackLight(event: React.PointerEvent<HTMLElement>) {
  const host = event.currentTarget;
  const rect = host.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  host.style.setProperty('--mx', `${Math.round(x * 100)}%`);
  host.style.setProperty('--my', `${Math.round(y * 100)}%`);
  host.style.setProperty('--sweep', `${(0.2 + x * 0.66) * 100}%`);
}

/** 方向一：只在顶部主题区留一层细线雕花，圆环 + 两角小枝。 */
function Ornament({ uid }: { uid: string }) {
  const gold = `rl-gold-${uid}`;
  const arcs = Array.from({ length: 16 }, (_, i) => (
    <circle key={i} cx="150" cy="104" r={40 + i * 4.6} opacity={(0.3 - i * 0.014).toFixed(3)} />
  ));
  const sprig = (
    <>
      <path d="M2 30 C2 16 9 7 22 3" />
      <path d="M2 22 C2 12 6 6 14 2" />
      <path d="M9 30 C9 21 13 14 21 10" />
    </>
  );
  return (
    <svg className="rl-orn" viewBox="0 0 300 420" aria-hidden>
      <defs>
        <linearGradient id={gold} x1="6%" y1="0%" x2="92%" y2="100%">
          <stop offset="0%" stopColor="#fff5d8" stopOpacity=".9" />
          <stop offset="38%" stopColor="#dcb26a" stopOpacity=".5" />
          <stop offset="72%" stopColor="#8a6326" stopOpacity=".7" />
          <stop offset="100%" stopColor="#f7e4ac" stopOpacity=".6" />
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

/** 方向二：照片窗里的聚光与斜束，全部降对比，只做材质不抢字。 */
function Court() {
  return (
    <div className="rl-court" aria-hidden>
      <i className="rl-beams" />
      <i className="rl-halftone" />
      <i className="rl-spot" />
      <i className="rl-grid" />
    </div>
  );
}

function R1Print({ card }: { card: Spec }) {
  return (
    <div className="rl-print rl-print-r1">
      <span className="rl-brand">
        STUDY<span>MATE</span>
      </span>
      <div className="rl-emblem">
        <b>{card.glyph}</b>
      </div>
      <div className="rl-paper">
        <h3 className="rl-title">{card.title}</h3>
        <i className="rl-rule" aria-hidden />
        <p className="rl-abstract">{card.text}</p>
        <div className="rl-meta">
          <span>
            {card.form} · {card.formEn}
          </span>
          <span>置信 {card.conf}</span>
        </div>
        <span className="rl-round">
          第 1 轮 · 四轮复习
          <i aria-hidden />
        </span>
        <div className="rl-plate">
          <span className="rl-anchor">▶ {card.anchor}</span>
          <span className="rl-serial">{card.serial}</span>
        </div>
      </div>
    </div>
  );
}

function R2Print({ card }: { card: Spec }) {
  return (
    <div className="rl-print rl-print-r2">
      <span className="rl-brand">
        STUDY<span>MATE</span>
      </span>
      <div className="rl-photo">
        <Court />
        <div className="rl-hero">
          <b>{card.glyph}</b>
          <i className="rl-hero-ring" aria-hidden />
        </div>
      </div>
      <div className="rl-name">
        <b>{card.title}</b>
      </div>
      <p className="rl-abstract">{card.text}</p>
      <div className="rl-meta">
        <span>
          {card.form} · {card.formEn}
        </span>
        <span className="rl-round-mark">复习 1 / 4</span>
      </div>
      <div className="rl-stats">
        <span>
          <i>锚点</i>
          <b>{card.anchor}</b>
        </span>
        <span>
          <i>编号</i>
          <b>{card.serial}</b>
        </span>
        <span>
          <i>置信</i>
          <b>{card.conf}</b>
        </span>
      </div>
    </div>
  );
}

function Card({ card, className = '' }: { card: Spec; className?: string }) {
  const { dir, craft } = card;
  return (
    <article
      className={`rl-card rl-${dir} is-${craft} ${className}`}
      style={card.style}
      data-card={card.id}
      data-craft={craft}
      onPointerMove={trackLight}
    >
      <i className="rl-edge" aria-hidden />
      <div className="rl-face">
        <i className="rl-ground" aria-hidden />
        {dir === 'r1' ? <Ornament uid={card.id} /> : <Court />}
        <i className="rl-glass" aria-hidden />
        <i className="rl-sheen" aria-hidden />
        <i className="rl-rim" aria-hidden />
        <i className="rl-frame" aria-hidden />
        <span className="rl-seal" aria-hidden>
          <b>{CRAFT_MARK[craft]}</b>
        </span>
        {dir === 'r1' ? <R1Print card={card} /> : <R2Print card={card} />}
      </div>
    </article>
  );
}

const FAN_GEOM = [
  { x: -466, y: 44, r: -13, z: 5 },
  { x: -280, y: 15, r: -7.6, z: 6 },
  { x: -94, y: 0, r: -2.4, z: 7 },
  { x: 94, y: 0, r: 2.4, z: 7 },
  { x: 280, y: 15, r: 7.6, z: 6 },
  { x: 466, y: 44, r: 13, z: 5 }
];

function Scene({ dir, cards, scale = 1 }: { dir: Dir; cards: Spec[]; scale?: number }) {
  return (
    <div className={`rl-scene is-${dir}`}>
      <div className="rl-scene-desk" style={{ backgroundImage: `url(${deskWood})` }} />
      <div className="rl-scene-light" aria-hidden />
      <div className="rl-scene-grain" aria-hidden />
      <div className="rl-fan" style={{ transform: `scale(${scale})` }}>
        {cards.map((card, index) => {
          const g = FAN_GEOM[index];
          return (
            <div
              className="rl-fan-pos"
              key={card.id}
              style={{ transform: `translate(${g.x}px, ${g.y}px) rotate(${g.r}deg)`, zIndex: g.z }}
            >
              <Card card={card} />
            </div>
          );
        })}
      </div>
      <div className="rl-scene-grade" aria-hidden />
    </div>
  );
}

type Note = { y: number; name: string; px: string; note: string };

/** y 为卡面坐标上的文字行中线，标注跟在旁边；数值与 CSS 保持一致。 */
const NOTES: Record<Dir, Note[]> = {
  r1: [
    { y: 153, name: '标题', px: '28px', note: '宋体 900 / 行高 1.24 / 单行不折' },
    { y: 203, name: '题干摘要', px: '11.5px', note: '行高 1.85 / 深墨 88% / 每行 20 字' },
    { y: 271, name: '属性', px: '11px', note: '等宽 / 中文 + 英文全称' },
    { y: 374, name: '时间锚点', px: '13.5px', note: '等宽粗体 / 米白纸对深墨 ≈ 9:1' }
  ],
  r2: [
    { y: 220, name: '标题', px: '27px', note: '无衬线 900 / 行高 1.1 / 名牌内' },
    { y: 261, name: '题干摘要', px: '11.5px', note: '行高 1.72 / 白字 88% / 每行 22 字' },
    { y: 303, name: '属性', px: '11px', note: '等宽 / 中文 + 英文全称' },
    { y: 384, name: '锚点 / 编号 / 置信', px: '15px', note: '等宽 600 / 三格等宽数据条' }
  ]
};

const TYPE_SHARE: Record<Dir, string> = { r1: '文字区占卡面 65%', r2: '文字区占卡面 46%' };

const CARD_X = 45;
const CARD_Y = 55;
const CARD_S = 1.5;

function TypeSpec({ dir }: { dir: Dir }) {
  const card = dir === 'r1' ? FAN_R1[0] : FAN_R2[0];
  const notes = NOTES[dir];
  return (
    <div className="rl-typespec">
      <div className="rl-typespec-stage">
        <div className="rl-typespec-desk" style={{ backgroundImage: `url(${deskWood})` }} />
        <i className="rl-typespec-shade" aria-hidden />
        <div className="rl-typespec-card">
          <Card card={card} />
        </div>
        <span className="rl-typespec-cap">A 实木合成台 · 卡面 300 × 420 · 图示 1.5×</span>
      </div>
      <div className="rl-typespec-panel" aria-hidden />
      <header className="rl-typespec-head">
        <span className="rl-kicker">TYPE SPEC · {dir === 'r1' ? 'DIRECTION 01' : 'DIRECTION 02'}</span>
        <h4>字号与版面实测</h4>
        <p>标注值为该文字在 300 × 420 卡面上的实际像素字号，非放大后数值。</p>
      </header>
      <ul className="rl-typespec-notes">
        {notes.map((n) => (
          <li key={n.name} style={{ top: CARD_Y + n.y * CARD_S - 27 }}>
            <b>{n.name}</b>
            <em>{n.px}</em>
            <span>{n.note}</span>
          </li>
        ))}
      </ul>
      {notes.map((n) => (
        <i
          key={`g-${n.name}`}
          className="rl-typespec-guide"
          style={{ top: CARD_Y + n.y * CARD_S, left: CARD_X + 300 * CARD_S, width: 88 }}
          aria-hidden
        />
      ))}
      <span className="rl-typespec-share">{TYPE_SHARE[dir]}</span>
    </div>
  );
}

const ROWS = [
  ['主题色', '每卡一色，整卡统一', '墨绿 / 深青 / 墨蓝，统一金线', '钢蓝 / 石板 / 墨黑，统一银线'],
  ['金属', '只做点缀，不压文字', '金：只在线框、印章、锚点', '银：只在线框、印章、数据条'],
  ['文字区', '≥ 四成，1:1 可读', '米白纸面 65%，标题 28px', '名牌 + 摘要 + 数据条 46%，标题 27px'],
  ['装饰', '让位给字', '雕花只在顶部 112px，线宽 0.4–0.7', '照片窗压到 148px，网点与斜束降对比'],
  ['结构差异', '—', '裱纸牌：竖分主题区 / 纸面 / 韵脚条', '收藏卡：照片窗 / 名牌 / 数据条']
];

/**
 * 三种打开方式：
 * - ?ref=1                完整实验室页（人看，可滚动）
 * - ?ref=1&dir=r1[&scale=.8]  一个方向的 6 张扇形场景（截图 1440×880）
 * - ?ref=1&spec=r1        字号实测图（截图 1060×740，DPR 2）
 */
export function RefLab() {
  const params = new URLSearchParams(location.search);
  const dir = params.get('dir');
  const specDir = params.get('spec');
  const scale = Number(params.get('scale') || '1') || 1;

  if (dir === 'r1' || dir === 'r2') {
    return <Scene dir={dir} cards={dir === 'r1' ? FAN_R1 : FAN_R2} scale={scale} />;
  }
  if (specDir === 'r1' || specDir === 'r2') {
    return <TypeSpec dir={specDir} />;
  }

  return (
    <div className="rl-page">
      <header className="rl-page-head">
        <span className="rl-kicker">CARD FACE · REVISION 29</span>
        <h1>收色、放字、让装饰退后</h1>
        <p>
          两个方向都改：三套同色系主题、单卡一色一金属、金属只压在框线和 26px 印章上。
          文字区提到卡面四成以上，标题 27–28px、正文 11.5px、锚点 13.5px。
          雕花只留在顶部主题区，线宽 0.4–0.7，信息区留白。
        </p>
      </header>
      <section>
        <h2>方向一 · 裱纸纹样牌</h2>
        <div className="rl-scene-wrap">
          <Scene dir="r1" cards={FAN_R1} />
        </div>
      </section>
      <section>
        <h2>方向二 · 收藏体育卡</h2>
        <div className="rl-scene-wrap">
          <Scene dir="r2" cards={FAN_R2} />
        </div>
      </section>
      <section>
        <h2>字号实测</h2>
        <div className="rl-spec-row">
          <TypeSpec dir="r1" />
          <TypeSpec dir="r2" />
        </div>
      </section>
      <section>
        <h2>修订对照</h2>
        <table className="rl-table">
          <tr>
            <th>项</th>
            <th>约束</th>
            <th>方向一</th>
            <th>方向二</th>
          </tr>
          {ROWS.map((row) => (
            <tr key={row[0]}>
              {row.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </table>
      </section>
    </div>
  );
}
