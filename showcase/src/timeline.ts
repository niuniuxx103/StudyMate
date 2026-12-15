/**
 * 展示台时间轴：所有画面状态都是 t（毫秒）的纯函数。
 * 同一个 t 永远得到同一帧，方便 seek / 重渲染 / 逐帧导出。
 */
import type { MolingAction } from './moling/momo-actions';
import type { MolingExpression } from './moling/types';

export type ModuleId = 'floats' | 'pet' | 'hero';

export const DURATIONS: Record<ModuleId, number> = {
  floats: 20000,
  pet: 16000,
  hero: 40000
};

export const MODULE_LABEL: Record<ModuleId, string> = {
  floats: '三大悬浮窗',
  pet: '星球桌宠',
  hero: '综合展示'
};

/* ---------------- 数学 ---------------- */

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const smooth = (v: number) => {
  const x = clamp01(v);
  return x * x * (3 - 2 * x);
};
export const easeOut = (v: number) => 1 - Math.pow(1 - clamp01(v), 3);
export const easeOutQuint = (v: number) => 1 - Math.pow(1 - clamp01(v), 5);
export const easeIn = (v: number) => Math.pow(clamp01(v), 3);
export const easeInOut = (v: number) => {
  const x = clamp01(v);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
/** t 在 [a,b] 内的归一化进度 */
export const seg = (t: number, a: number, b: number) => clamp01((t - a) / Math.max(1, b - a));
/** 入场后再出场：窗口可见度包络 */
export const envelope = (t: number, inA: number, inB: number, outA: number, outB: number) =>
  Math.min(seg(t, inA, inB), 1 - seg(t, outA, outB));

/* ---------------- 内容数据（取自产品真实语义：课程重点 / 笔记 / AI 问答） ---------------- */

export interface Kp {
  id: number;
  time: string;
  title: string;
  points: string[];
}

export const PANEL_KPS: Kp[] = [
  {
    id: 1,
    time: '04:12',
    title: '梯度下降',
    points: ['沿负梯度方向更新参数，步长由学习率决定。']
  },
  {
    id: 2,
    time: '09:36',
    title: '学习率',
    points: ['过大会震荡，过小收敛慢；常用指数衰减 + warmup。']
  },
  {
    id: 3,
    time: '15:02',
    title: '反向传播',
    points: ['链式法则逐层回传误差，前向激活需要缓存。']
  },
  {
    id: 4,
    time: '22:48',
    title: '过拟合',
    points: ['训练集精度高、验证集掉点：早停、正则、数据增强。']
  },
  {
    id: 5,
    time: '31:20',
    title: '批量大小',
    points: ['小批量的噪声有正则效果，用显存换速度。']
  }
];

export type NoteKind = 'key' | 'question' | 'review';
export type NoteFilter = 'all' | 'key' | 'question' | 'review';

export interface NoteItem {
  id: number;
  time: string;
  kind: NoteKind;
  text: string;
}

export const NOTE_ITEMS: NoteItem[] = [
  { id: 11, time: '05:40', kind: 'review', text: '学习率衰减：每 5 轮 ×0.5，前 500 步先 warmup。' },
  { id: 12, time: '08:12', kind: 'review', text: '梯度消失：深层网络用 ReLU + 残差缓解。' },
  { id: 13, time: '12:30', kind: 'key', text: 'mini-batch 32 时收敛更稳，显存占用 4.2G。' },
  { id: 14, time: '18:05', kind: 'question', text: '验证集掉点，先排查数据泄漏还是过拟合？' },
  { id: 15, time: '24:10', kind: 'key', text: '动量 0.9 相当于对梯度做指数滑动平均。' }
];

export const COURSE_TITLE = '机器学习 · 第 3 讲 梯度下降';
export const AI_QUESTION = '这节课的重点能帮我串一下吗？';
export const AI_ANSWER =
  '可以。这一讲的主线是「怎么让参数朝正确的方向走」：\n\n1. 梯度下降：沿负梯度更新，学习率决定步长\n2. 学习率：过大会震荡、过小收敛慢，常用指数衰减\n3. 反向传播：链式法则回传误差，前向激活要缓存\n\n要不要从「学习率」开始复习？我可以直接跳回 09:36。';

/* ---------------- 画面状态 ---------------- */

export interface WidgetState {
  /** 0 = 完全收起，1 = 完全展开 */
  open: number;
  /** 0 = 透明，1 = 不透明 */
  alpha: number;
  /** 关闭期粒子/碎散进度 0..1 */
  closing: number;
}

export interface PanelState extends WidgetState {
  /** 已揭示的知识点数量（逐个浮现） */
  revealed: number;
  focusId: number | null;
  session: 'idle' | 'running';
  sessionMsg: string | null;
  pressAt: number;
}

export interface NoteState extends WidgetState {
  filter: NoteFilter;
  notes: NoteItem[];
  /** 正在纸屑化删除的卡片 */
  deleting: { id: number; p: number } | null;
  undo: { text: string; alpha: number } | null;
  compose: string;
  saving: boolean;
  added: NoteItem | null;
}

export interface AiState extends WidgetState {
  messages: { role: 'user' | 'assistant'; text: string; typed: number }[];
  streaming: { text: string; typed: number } | null;
  stopMode: boolean;
  typingQuestion: number;
}

export interface Caption {
  kicker: string;
  sub: string;
  alpha: number;
}

export interface SceneState {
  t: number;
  bg: { time: number; reveal: number; flash: number; cam: { x: number; y: number }; tint: number };
  panel: PanelState;
  note: NoteState;
  ai: AiState;
  caption: Caption | null;
  title: number;
}

/* ---------------- 悬浮窗编排 ---------------- */

function emptyPanel(): PanelState {
  return {
    open: 0,
    alpha: 0,
    closing: 0,
    revealed: 0,
    focusId: null,
    session: 'idle',
    sessionMsg: null,
    pressAt: 0
  };
}

function emptyNote(): NoteState {
  return {
    open: 0,
    alpha: 0,
    closing: 0,
    filter: 'all',
    notes: [],
    deleting: null,
    undo: null,
    compose: '',
    saving: false,
    added: null
  };
}

function emptyAi(): AiState {
  return { open: 0, alpha: 0, closing: 0, messages: [], streaming: null, stopMode: false, typingQuestion: 0 };
}

/** 窗口开合：入场 220ms（对应产品 panel-in），出场 160ms（panel-out） */
function widget(openAt: number, closeAt: number, t: number, inMs = 260, outMs = 200): WidgetState {
  const open = easeOut(seg(t, openAt, openAt + inMs));
  const close = easeIn(seg(t, closeAt, closeAt + outMs));
  return { open: 1 - close, alpha: open * (1 - close), closing: close };
}

export function windowOpen(t: number, openAt: number, closeAt: number, inMs = 242, outMs = 182) {
  return widget(openAt, closeAt, t, inMs, outMs).open;
}

/** 悬浮窗模块（20s）：重点面板 → 笔记本（含待复习）→ AI 对话 */
function floatsScene(t: number): SceneState {
  const panelW = widget(700, 5700, t);
  const noteW = widget(6350, 11900, t, 260, 240);
  const aiW = widget(12550, 18700, t, 260, 240);

  const panel: PanelState = {
    ...emptyPanel(),
    ...panelW,
    revealed: Math.max(0, Math.min(PANEL_KPS.length, (t - 1150) / 260)),
    focusId: t > 2900 && t < 4550 ? 2 : null,
    session: t > 3200 ? 'running' : 'idle',
    sessionMsg: t > 3550 ? '已开始记录 · 正在跟随字幕抓重点' : null,
    pressAt: t > 3140 && t < 3320 ? 1 : 0
  };

  const filter: NoteFilter = t < 7600 ? 'all' : t < 8900 ? 'review' : 'review';
  const deleted = t > 9250;
  const addedAt = 11150;
  const base = NOTE_ITEMS.filter((n) => (filter === 'all' ? true : n.kind === filter));
  const notes = (deleted ? base.filter((n) => n.id !== 11) : base).slice();
  const added: NoteItem | null =
    t > addedAt
      ? { id: 21, time: '09:36', kind: 'review', text: '复习：学习率先 warmup 再衰减，每 5 轮 ×0.5。' }
      : null;
  if (added) notes.unshift(added);

  const note: NoteState = {
    ...emptyNote(),
    ...noteW,
    filter,
    notes,
    deleting: t > 9100 && t < 9700 ? { id: 11, p: seg(t, 9100, 9700) } : null,
    undo: t > 9300 && t < 11500 ? { text: '已删除 · 撤销', alpha: Math.min(seg(t, 9300, 9500), 1 - seg(t, 11100, 11500)) } : null,
    compose: '复习：学习率先 warmup 再衰减，每 5 轮 ×0.5。'.slice(0, Math.round(seg(t, 9950, 11000) * 26)),
    saving: t > 11000 && t < 11150,
    added
  };

  const answerStart = 14200;
  const answerEnd = 17600;
  const typed = Math.round(seg(t, answerStart, answerEnd) * AI_ANSWER.length);
  const ai: AiState = {
    ...emptyAi(),
    ...aiW,
    typingQuestion: Math.round(seg(t, 13300, 14050) * AI_QUESTION.length),
    messages:
      t > 14050
        ? [
            { role: 'user', text: AI_QUESTION, typed: AI_QUESTION.length },
            { role: 'assistant', text: AI_ANSWER, typed }
          ]
        : [],
    streaming: t > answerStart && t < 17950 ? { text: AI_ANSWER, typed } : null,
    stopMode: t > answerStart && t < 17800
  };

  const caption =
    t > 950 && t < 5600
      ? {
          kicker: '01 / 课程重点面板',
          sub: '点桌宠展开 · 随字幕自动累积知识点',
          alpha: Math.min(seg(t, 950, 1400), 1 - seg(t, 5000, 5600))
        }
      : t > 6600 && t < 11700
        ? {
            kicker: '02 / 笔记本 · 待复习',
            sub: '筛选、删除可撤销、随手记一句',
            alpha: Math.min(seg(t, 6600, 7100), 1 - seg(t, 11100, 11700))
          }
        : t > 12800 && t < 18800
          ? {
              kicker: '03 / AI 对话',
              sub: '带着本课上下文追问，答案留档到工作台',
              alpha: Math.min(seg(t, 12800, 13300), 1 - seg(t, 18200, 18800))
            }
          : null;

  return {
    t,
    bg: {
      time: t / 1000,
      reveal: 1,
      flash: 0.35 * Math.exp(-Math.max(0, t - 5700) / 260) + 0.3 * Math.exp(-Math.max(0, t - 11900) / 260),
      cam: { x: Math.sin(t / 9000) * 0.5, y: Math.cos(t / 11000) * 0.25 },
      tint: 0
    },
    panel,
    note,
    ai,
    caption,
    title: Math.min(seg(t, 0, 700), 1 - seg(t, 19300, 19800))
  };
}

/** 桌宠模块（16s）：待机 → 点击 → 拖动 → 漂浮/轨道 */
function petScene(t: number): SceneState {
  const caption =
    t < 4200
      ? { kicker: '待机 · 眨眼', sub: '玻璃星球缓慢呼吸，星点在球内自转', alpha: Math.min(seg(t, 700, 1200), 1 - seg(t, 3600, 4200)) }
      : t < 6000
        ? { kicker: '点击 · 墨花爆散', sub: '冲击环 + 墨点从球面甩出', alpha: Math.min(seg(t, 4200, 4700), 1 - seg(t, 5400, 6000)) }
        : t < 9000
          ? { kicker: '拖动 · 粒子尾迹', sub: '惯性倾斜、墨迹拖尾与落点回弹', alpha: Math.min(seg(t, 6000, 6500), 1 - seg(t, 8400, 9000)) }
          : { kicker: '漂浮 · 轨道光效', sub: 'rim light 勾边，环带缓慢扫过', alpha: Math.min(seg(t, 9000, 9500), 1 - seg(t, 15600, 16000)) };

  return {
    t,
    bg: {
      time: t / 1000,
      reveal: 1,
      flash: 0.55 * Math.exp(-Math.max(0, t - 4300) / 240) + 0.32 * Math.exp(-Math.max(0, t - 8500) / 260),
      cam: { x: Math.cos(t / 10500) * 0.6, y: Math.sin(t / 13000) * 0.3 },
      tint: 0
    },
    panel: emptyPanel(),
    note: emptyNote(),
    ai: emptyAi(),
    caption,
    title: Math.min(seg(t, 0, 600), 1 - seg(t, 15700, 16000))
  };
}

/** 综合展示（40s） */
function heroScene(t: number): SceneState {
  const panelW = widget(4300, 10000, t);
  const noteW = widget(10900, 17000, t, 280, 260);
  const aiW = widget(17500, 23900, t, 280, 260);

  const panel: PanelState = {
    ...emptyPanel(),
    ...panelW,
    revealed: Math.max(0, Math.min(PANEL_KPS.length, (t - 4900) / 300)),
    focusId: t > 7200 && t < 9200 ? 2 : null,
    session: t > 7600 ? 'running' : 'idle',
    sessionMsg: t > 7950 ? '已开始记录 · 正在跟随字幕抓重点' : null,
    pressAt: t > 7500 && t < 7700 ? 1 : 0
  };

  const filter: NoteFilter = 'review';
  const deleted = t > 13100;
  const added = t > 15600;
  const base = NOTE_ITEMS.filter((n) => n.kind === filter);
  const notes = (deleted ? base.filter((n) => n.id !== 11) : base).slice();
  const addedItem: NoteItem | null = added
    ? { id: 21, time: '09:36', kind: 'review', text: '复习：学习率先 warmup 再衰减，每 5 轮 ×0.5。' }
    : null;
  if (addedItem) notes.unshift(addedItem);

  const note: NoteState = {
    ...emptyNote(),
    ...noteW,
    filter,
    notes,
    deleting: t > 13000 && t < 13600 ? { id: 11, p: seg(t, 13000, 13600) } : null,
    undo: t > 13200 && t < 15400 ? { text: '已删除 · 撤销', alpha: Math.min(seg(t, 13200, 13400), 1 - seg(t, 15100, 15400)) } : null,
    compose: '复习：学习率先 warmup 再衰减，每 5 轮 ×0.5。'.slice(0, Math.round(seg(t, 14100, 15500) * 26)),
    saving: t > 15450 && t < 15600,
    added: addedItem
  };

  const aStart = 19900;
  const aEnd = 23000;
  const typed = Math.round(seg(t, aStart, aEnd) * AI_ANSWER.length);
  const ai: AiState = {
    ...emptyAi(),
    ...aiW,
    typingQuestion: Math.round(seg(t, 18600, 19500) * AI_QUESTION.length),
    messages:
      t > 19500
        ? [
            { role: 'user', text: AI_QUESTION, typed: AI_QUESTION.length },
            { role: 'assistant', text: AI_ANSWER, typed }
          ]
        : [],
    streaming: t > aStart && t < 23300 ? { text: AI_ANSWER, typed } : null,
    stopMode: t > aStart && t < 23100
  };

  const caption =
    t > 4400 && t < 9800
      ? { kicker: '课程重点', sub: '边看边攒，时间锚点可跳回', alpha: Math.min(seg(t, 4400, 4900), 1 - seg(t, 9200, 9800)) }
      : t > 11000 && t < 16800
        ? { kicker: '笔记本 · 待复习', sub: '删除可撤销，笔记进资料包', alpha: Math.min(seg(t, 11000, 11500), 1 - seg(t, 16200, 16800)) }
        : t > 17600 && t < 23700
          ? { kicker: 'AI 对话', sub: '本课上下文 + 时间锚点', alpha: Math.min(seg(t, 17600, 18100), 1 - seg(t, 23100, 23700)) }
          : null;

  return {
    t,
    bg: {
      time: t / 1000,
      reveal: smooth(seg(t, 0, 2600)),
      flash:
        0.5 * Math.exp(-Math.max(0, t - 10000) / 300) +
        0.5 * Math.exp(-Math.max(0, t - 17000) / 300) +
        0.7 * Math.exp(-Math.max(0, t - 23900) / 380) +
        0.9 * Math.exp(-Math.max(0, t - 27500) / 420),
      cam: { x: Math.sin(t / 12000) * 0.8, y: Math.cos(t / 14000) * 0.3 },
      tint: 0
    },
    panel,
    note,
    ai,
    caption,
    title: Math.min(seg(t, 0, 1200), 1 - seg(t, 38600, 39800))
  };
}

export function sceneAt(module: ModuleId, t: number): SceneState {
  const tt = Math.max(0, Math.min(DURATIONS[module], t));
  if (module === 'floats') return floatsScene(tt);
  if (module === 'pet') return petScene(tt);
  return heroScene(tt);
}

/* ---------------- 桌宠编排 ---------------- */

export interface PetFrame {
  x: number;
  y: number;
  /** 球体直径（1280×720 设计坐标） */
  ball: number;
  alpha: number;
  expr: MolingExpression;
  /** 动作指令：key 变化时触发一次 play() */
  action: { key: string; name: MolingAction; phase?: number; once?: boolean; priority?: number } | null;
  /** >0 表示处于点击窗口（上升沿触发一次轻点） */
  click: number;
  drag: { x: number; y: number } | null;
  rim: number;
  orbit: number;
  /** 轨道扫光相位 0..1 */
  orbitPhase: number;
  /** 点击冲击环半径进度 */
  shock: number;
}

const basePet = (): PetFrame => ({
  x: 640,
  y: 356,
  ball: 380,
  alpha: 1,
  expr: 'idle',
  action: null,
  click: 0,
  drag: null,
  rim: 0.6,
  orbit: 0.5,
  orbitPhase: 0,
  shock: 0
});

function floatsPet(t: number): PetFrame {
  const p = basePet();
  p.x = 1000 + Math.sin(t / 2600) * 6;
  p.y = 360 + Math.sin(t / 1900) * 13;
  p.ball = 250;
  p.alpha = smooth(seg(t, 0, 600));
  p.rim = 0.62;
  p.orbit = 0.55;
  p.orbitPhase = (t / 9000) % 1;
  p.expr = t > 14200 ? 'happy' : t > 12700 ? 'thinking' : t > 6300 ? 'listening' : 'idle';
  if (t > 3100 && t < 4900) {
    p.action = { key: 'cheer', name: 'cheer', once: true, priority: 1 };
    p.expr = 'happy';
  }
  p.click = t > 5760 && t < 6060 ? 1 : t > 11960 && t < 12260 ? 1 : t > 18760 && t < 19060 ? 1 : 0;
  p.shock = Math.max(seg(t, 5760, 6500), seg(t, 11960, 12700), seg(t, 18760, 19500));
  return p;
}

function petPet(t: number): PetFrame {
  const p = basePet();
  p.ball = 400;
  p.alpha = smooth(seg(t, 200, 900));
  p.rim = 0.72 + 0.12 * Math.sin(t / 1400);
  p.orbit = 0.5 + 0.5 * smooth(seg(t, 900, 2600));
  p.orbitPhase = (t / 11000) % 1;
  p.x = 640 + Math.sin(t / 2400) * 10;
  p.y = 352 + Math.sin(t / 1700) * 16;

  // 拖动段：沿一条贝塞尔弧线来回，产生真实墨迹尾迹
  const dA = 5700;
  const dB = 8400;
  if (t > dA && t < dB) {
    const k = easeInOut(seg(t, dA + 240, dB - 240));
    const swing = Math.sin(Math.PI * k);
    p.x = 640 + 250 * swing;
    p.y = 352 - 140 * swing;
    p.drag = { x: p.x, y: p.y };
    p.expr = 'surprised';
  }

  if (t > 8600 && t < 10100) {
    p.action = { key: 'hop', name: 'hop', once: true, priority: 1 };
    p.expr = 'happy';
  }
  if (t > 10300 && t < 12900) {
    p.action = { key: 'think', name: 'think', once: true, priority: 1 };
    p.expr = 'thinking';
  }
  if (t > 4300 && t < 4620) p.click = 1;
  if (t > 4300) p.shock = seg(t, 4300, 5100);
  p.rim = 0.7 + 0.16 * smooth(seg(t, 12600, 13800)) + 0.1 * Math.sin(t / 1200);
  return p;
}

function heroPet(t: number): PetFrame {
  const p = basePet();
  const toCenter = easeInOut(seg(t, 23900, 27000));
  p.x = lerp(960, 640, toCenter);
  p.y = lerp(344, 300, toCenter) + Math.sin(t / 2100) * 8;
  p.ball = lerp(380, 400, toCenter);
  p.alpha = smooth(seg(t, 1400, 3400));
  p.rim = 0.66 + 0.18 * smooth(seg(t, 26500, 28800));
  p.orbit = lerp(0.45, 0.95, smooth(seg(t, 24500, 28500)));
  p.orbitPhase = (t / 12000) % 1;
  p.expr = t > 19500 ? 'happy' : t > 17700 ? 'thinking' : t > 4300 ? 'listening' : 'idle';
  if (t > 9500 && t < 11300) {
    p.action = { key: 'cheer', name: 'cheer', once: true, priority: 1 };
    p.expr = 'happy';
  }
  if (t > 12900 && t < 13100) p.click = 1;
  if (t > 27400 && t < 28100) p.click = 1;
  p.shock = Math.max(seg(t, 12900, 13700), seg(t, 27400, 28500));

  // 结束段：轻微抬头看向标题
  if (t > 28000) {
    p.y += Math.sin((t - 28000) / 2600) * 4;
  }
  return p;
}

export function petAt(module: ModuleId, t: number): PetFrame {
  if (module === 'floats') return floatsPet(t);
  if (module === 'pet') return petPet(t);
  return heroPet(t);
}
