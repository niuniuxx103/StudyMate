/**
 * 卡面重构实验室：只借参考卡的结构，不借图案与角色。
 * 两个方向各 6 张（同一批知识点），两个方向各 2 张 3× 特写。
 * 这里不接生产 GameCard；用户选定方向后再铺。
 */
import type { CSSProperties } from 'react';
import deskWood from '@renderer/assets/cardgame/desk-wood.webp';
import './ref-lab.css';

type Dir = 'r1' | 'r2';
type Craft = 'common' | 'silver' | 'gold' | 'prism';

const CRAFT_LABEL: Record<Craft, string> = {
  common: 'BASE · 普',
  silver: 'SILVER · 银',
  gold: 'GOLD · 金',
  prism: 'PRISM · 炫彩'
};

/** 每张卡一个主题色：深色底、亮一档的中心光、金属线色、队色。 */
const THEME: Record<string, Record<string, string>> = {
  emerald: {
    '--d0': '#03100c',
    '--d1': '#082b20',
    '--d2': '#196447',
    '--acc': '#e9c87e',
    '--team': '#2f9a74',
    '--edge1': '#e8d0a0',
    '--edge2': '#a9843c',
    '--edge3': '#6b501f'
  },
  wine: {
    '--d0': '#0a0205',
    '--d1': '#2c0910',
    '--d2': '#66182a',
    '--acc': '#f0cf8d',
    '--team': '#c0392b',
    '--edge1': '#ecd2a2',
    '--edge2': '#a8823c',
    '--edge3': '#684c1d'
  },
  indigo: {
    '--d0': '#04060f',
    '--d1': '#0d1738',
    '--d2': '#27407c',
    '--acc': '#dfe7f2',
    '--team': '#4a74c8',
    '--edge1': '#e2e9f0',
    '--edge2': '#94a4b5',
    '--edge3': '#5a6a7a'
  },
  teal: {
    '--d0': '#02100f',
    '--d1': '#07302f',
    '--d2': '#136a63',
    '--acc': '#e4cb92',
    '--team': '#1f8f86',
    '--edge1': '#e6d0a4',
    '--edge2': '#a2863f',
    '--edge3': '#66501f'
  },
  plum: {
    '--d0': '#0b030f',
    '--d1': '#2a0d33',
    '--d2': '#5c2470',
    '--acc': '#e7d8ec',
    '--team': '#8f56b5',
    '--edge1': '#e8e0ee',
    '--edge2': '#9d8caa',
    '--edge3': '#655672'
  },
  umber: {
    '--d0': '#0c0703',
    '--d1': '#2c1a08',
    '--d2': '#5c3a12',
    '--acc': '#f0d29a',
    '--team': '#a76b23',
    '--edge1': '#eed6a8',
    '--edge2': '#ad8842',
    '--edge3': '#6d5220'
  },
  steel: {
    '--d0': '#04070d',
    '--d1': '#0c1726',
    '--d2': '#1f4470',
    '--acc': '#dfe9f3',
    '--team': '#2f6fb8',
    '--edge1': '#dfe7ee',
    '--edge2': '#8e9daa',
    '--edge3': '#55636f'
  },
  charcoal: {
    '--d0': '#070808',
    '--d1': '#171a1d',
    '--d2': '#33383d',
    '--acc': '#e6c580',
    '--team': '#c8a24a',
    '--edge1': '#d9c49a',
    '--edge2': '#8e7a52',
    '--edge3': '#54462c'
  },
  forest: {
    '--d0': '#030b07',
    '--d1': '#0a1f17',
    '--d2': '#1c5138',
    '--acc': '#dfe9d8',
    '--team': '#1f8a5f',
    '--edge1': '#dde6dc',
    '--edge2': '#8b9a8b',
    '--edge3': '#53614f'
  },
  copper: {
    '--d0': '#0b0503',
    '--d1': '#2a1208',
    '--d2': '#6b3016',
    '--acc': '#f3d3a6',
    '--team': '#c2622c',
    '--edge1': '#eed3ad',
    '--edge2': '#a67a48',
    '--edge3': '#66472a'
  },
  slate: {
    '--d0': '#05070a',
    '--d1': '#121a22',
    '--d2': '#2b3d50',
    '--acc': '#dbe4ec',
    '--team': '#4d7ea8',
    '--edge1': '#dde5ec',
    '--edge2': '#8b99a6',
    '--edge3': '#525f6b'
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
  en: string;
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
    conf: '0.82',
    en: 'BIDIRECTIONAL BFS'
  },
  {
    glyph: '表',
    form: '结构',
    formEn: 'STRUCTURE',
    title: '哈希表负载因子',
    text: '装填因子超过 0.75 就扩容，桶内链表转红黑树，均摊 O(1)。',
    anchor: '12:05',
    serial: 'NO. 12',
    conf: '0.74',
    en: 'LOAD FACTOR'
  },
  {
    glyph: '序',
    form: '算法',
    formEn: 'ALGORITHM',
    title: '快排分区点选择',
    text: '三数取中避免有序输入退化，小区间切回插入排序。',
    anchor: '21:14',
    serial: 'NO. 19',
    conf: '0.68',
    en: 'PARTITION'
  },
  {
    glyph: '规',
    form: '方法',
    formEn: 'METHOD',
    title: '动态规划状态定义',
    text: '状态要满足无后效性：只依赖已决策的前缀，不回头改。',
    anchor: '05:52',
    serial: 'NO. 23',
    conf: '0.79',
    en: 'DP STATE'
  },
  {
    glyph: '程',
    form: '系统',
    formEn: 'SYSTEM',
    title: '进程与线程边界',
    text: '进程独占地址空间，线程共享堆，各自持有栈与寄存器。',
    anchor: '33:20',
    serial: 'NO. 31',
    conf: '0.71',
    en: 'PROCESS'
  },
  {
    glyph: '缓',
    form: '存储',
    formEn: 'STORAGE',
    title: '缓存命中与淘汰',
    text: 'LRU 用哈希表加双向链表，把最近未用挤到尾部淘汰。',
    anchor: '47:36',
    serial: 'NO. 42',
    conf: '0.76',
    en: 'LRU CACHE'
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
  // 光位固定：聚光在左上（与台面斜射光同向），宽光带压在左侧偏上，不糊住文字。
  const style = {
    ...THEME[theme],
    '--mx': '32%',
    '--my': '18%',
    '--sweep': '58%'
  } as CSSProperties;
  return { ...seed, id: `${dir}-${theme}`, dir, craft, style };
}

/** 手牌：主题色与工艺都不同，验证「每卡一色 + 四档递进」在同屏是否立得住。 */
const FAN_R1: Spec[] = [
  spec('r1', 0, 'emerald', 'gold'),
  spec('r1', 1, 'wine', 'prism'),
  spec('r1', 2, 'indigo', 'silver'),
  spec('r1', 3, 'teal', 'common'),
  spec('r1', 4, 'plum', 'gold'),
  spec('r1', 5, 'umber', 'prism')
];

const FAN_R2: Spec[] = [
  spec('r2', 0, 'steel', 'silver'),
  spec('r2', 1, 'charcoal', 'gold'),
  spec('r2', 2, 'wine', 'common'),
  spec('r2', 3, 'forest', 'prism'),
  spec('r2', 4, 'copper', 'silver'),
  spec('r2', 5, 'slate', 'gold')
];

const ZOOM: Spec[] = [FAN_R1[0], FAN_R1[1], FAN_R2[0], FAN_R2[1]];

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

/** 方向一：整卡 guilloche 雕花 + 角花 + 双细线框 + 竖排烫金书名。 */
function Ornament({ uid }: { uid: string }) {
  const gold = `rl-gold-${uid}`;
  const petals = Array.from({ length: 44 }, (_, i) => (
    <ellipse
      key={i}
      cx="150"
      cy="168"
      rx={104 - (i % 9) * 2.6}
      ry={58 + (i % 7) * 5.2}
      transform={`rotate(${i * 4.1} 150 168)`}
      opacity={(0.34 - (i % 9) * 0.028).toFixed(3)}
    />
  ));
  const corner = (
    <>
      <path d="M2 58 C2 30 13 11 38 4" />
      <path d="M2 45 C2 26 10 11 27 2" />
      <path d="M13 58 C13 39 21 25 37 18" />
      <path d="M2 58 L16 58" />
      <path d="M2 58 L2 44" />
    </>
  );
  return (
    <svg className="rl-orn" viewBox="0 0 300 420" aria-hidden>
      <defs>
        <linearGradient id={gold} x1="6%" y1="0%" x2="92%" y2="100%">
          <stop offset="0%" stopColor="#fff5d8" stopOpacity=".95" />
          <stop offset="34%" stopColor="#dcb26a" stopOpacity=".6" />
          <stop offset="70%" stopColor="#8a6326" stopOpacity=".8" />
          <stop offset="100%" stopColor="#f7e4ac" stopOpacity=".68" />
        </linearGradient>
      </defs>
      {/* 满版底纹：一整片会随角度变的雕花纹样，不留空纸 */}
      <g fill="none" stroke={`url(#${gold})`} strokeWidth=".55">
        {petals}
      </g>
      <g fill="none" stroke={`url(#${gold})`} strokeWidth="1">
        <circle cx="150" cy="168" r="112" opacity=".4" />
        <circle cx="150" cy="168" r="118" opacity=".2" strokeWidth=".5" />
        <circle cx="150" cy="82" r="46" opacity=".5" strokeWidth=".6" />
        <circle cx="150" cy="82" r="43" opacity=".9" />
        <circle cx="150" cy="82" r="49" opacity=".34" strokeWidth=".5" />
        <path d="M150 26 L150 40" opacity=".55" />
        <path d="M150 124 L150 138" opacity=".55" />
        <path d="M100 82 L114 82" opacity=".4" />
        <path d="M186 82 L200 82" opacity=".4" />
        <path d="M150 214 L150 226" opacity=".5" />
        <path d="M30 236 L30 330" opacity=".26" strokeWidth=".55" />
        <path d="M270 236 L270 330" opacity=".26" strokeWidth=".55" />
      </g>
      <g fill="none" stroke={`url(#${gold})`} strokeWidth=".8" opacity=".9">
        <g transform="translate(6 6)">{corner}</g>
        <g transform="translate(294 6) scale(-1 1)">{corner}</g>
        <g transform="translate(6 354) scale(1 -1)">{corner}</g>
        <g transform="translate(294 354) scale(-1 -1)">{corner}</g>
      </g>
    </svg>
  );
}

/** 方向二：照片窗里的聚光与斜束、半调网点、大号描边编号。 */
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
        {dir === 'r1' ? <Ornament uid={card.id} /> : null}
        <i className="rl-foil" aria-hidden />
        {craft === 'prism' ? <i className="rl-holo" aria-hidden /> : null}
        <i className="rl-glass" aria-hidden />
        <i className="rl-sheen" aria-hidden />
        <i className="rl-scrim" aria-hidden />
        <i className="rl-rim" aria-hidden />
        <i className="rl-frame" aria-hidden />

        {dir === 'r1' ? (
          <div className="rl-print rl-print-r1">
            <span className="rl-brand">
              STUDY<span>MATE</span>
            </span>
            <span className="rl-craft">{CRAFT_LABEL[craft]}</span>
            <div className="rl-emblem">
              <b>{card.glyph}</b>
            </div>
            <span className="rl-formline">
              {card.formEn} · {card.form}
            </span>
            <h3 className="rl-spine">{card.title}</h3>
            <p className="rl-abstract">{card.text}</p>
            <div className="rl-plate">
              <span className="rl-anchor">▶ {card.anchor}</span>
              <span className="rl-diamond" aria-hidden />
              <span className="rl-serial">{card.serial}</span>
            </div>
          </div>
        ) : (
          <div className="rl-print rl-print-r2">
            <span className="rl-brand">
              STUDY<span>MATE</span>
              <em>复习卡</em>
            </span>
            <span className="rl-craft-chip">{CRAFT_LABEL[craft]}</span>
            <div className="rl-photo">
              <Court />
              <span className="rl-ghost" aria-hidden>
                {card.serial.replace('NO. ', '')}
              </span>
              <div className="rl-hero">
                <b>{card.glyph}</b>
                <i className="rl-hero-ring" aria-hidden />
              </div>
              <span className="rl-stamp">{card.serial} / 24</span>
              <span className="rl-sign" aria-hidden>
                StudyMate
              </span>
            </div>
            <span className="rl-pos">
              {card.en} · {card.form}
            </span>
            <p className="rl-abstract">{card.text}</p>
            <div className="rl-plate">
              <b>{card.title}</b>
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
        )}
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

function Scene({ dir, cards }: { dir: Dir; cards: Spec[] }) {
  return (
    <div className={`rl-scene is-${dir}`}>
      <div className="rl-scene-desk" style={{ backgroundImage: `url(${deskWood})` }} />
      <div className="rl-scene-light" aria-hidden />
      <div className="rl-scene-grain" aria-hidden />
      <div className="rl-fan">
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

function Zoom({ card }: { card: Spec }) {
  return (
    <figure className="rl-zoom">
      <div className="rl-zoom-desk" style={{ backgroundImage: `url(${deskWood})` }} />
      <i className="rl-zoom-shade" aria-hidden />
      <div className="rl-zoom-card">
        <Card card={card} />
      </div>
    </figure>
  );
}

const ROWS = [
  ['满版', '底纹 / 插画铺满整卡，没有大片空纸', '整卡 guilloche 雕花 + 角花', '照片窗 + 斜束 + 半调网点'],
  ['装饰框当身份', '角花 / 细线 / 雕花边 / 几何底纹', '双细线框 + 四角花 + 菱点', '照片窗内框 + 四角切角 + 队色横条'],
  ['主题色', '每卡一色，整卡统一', '墨绿 / 酒红 / 靛蓝 / 松石 / 紫 / 棕', '钢蓝 / 炭黑 / 酒红 / 森林 / 铜 / 石板'],
  ['展示字', '大、重、可竖排、可烫金', '竖排衬线书名，烫金压凹', '粗体无衬线名牌，横向占满'],
  ['元数据条', '底部名牌或细字元数据条', '底线名牌：锚点 + 编号', '队色名牌 + 三格等宽数据'],
  ['材质', '叠在画面上，不是单独白卡', '箔压底纹 / 角花，四档按面积递增', '箔压照片窗 / 名牌，签名箔区']
];

/**
 * 三种打开方式：
 * - ?ref=1          完整实验室页（人看，可滚动）
 * - ?ref=1&dir=r1   只渲染一个方向的 6 张扇形场景（截图用，1440×880）
 * - ?ref=1&zoom=1   只渲染 4 张 3× 特写（截图用，DPR 3）
 */
export function RefLab() {
  const params = new URLSearchParams(location.search);
  const dir = params.get('dir');
  const zoom = params.has('zoom');

  if (dir === 'r1' || dir === 'r2') {
    return <Scene dir={dir} cards={dir === 'r1' ? FAN_R1 : FAN_R2} />;
  }
  if (zoom) {
    return (
      <div className="rl-zoom-stage">
        {ZOOM.map((card) => (
          <Zoom key={card.id} card={card} />
        ))}
      </div>
    );
  }

  return (
    <div className="rl-page">
      <header className="rl-page-head">
        <span className="rl-kicker">CARD FACE · STRUCTURE REFERENCE</span>
        <h1>借结构，不借图案</h1>
        <p>
          两张参考的共同结构：满版底纹、装饰框当卡的身份、每卡一个主题色、展示字标题 + 底部名牌、材质叠在画面上。
          下面两个方向各 6 张，全部直接放在 A 实木合成台上；尺寸仍是 300×420。
        </p>
      </header>
      <section>
        <h2>方向一 · 华丽纹样牌</h2>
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
        <h2>3× 特写</h2>
        <div className="rl-zoom-row">
          {ZOOM.map((card) => (
            <Zoom key={card.id} card={card} />
          ))}
        </div>
      </section>
      <section>
        <h2>结构对照</h2>
        <table className="rl-table">
          <tr>
            <th>结构</th>
            <th>参考里的做法</th>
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
