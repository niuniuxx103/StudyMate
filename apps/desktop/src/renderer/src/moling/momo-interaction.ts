/**
 * 墨墨交互层（v2 专属）的纯逻辑。
 *
 * 这里只做数值与状态决策，不碰 three / DOM，便于用 `node --test` 直接验证：
 * - matchInteraction：同一帧里谁说了算（晕眩 > 拖动/贴边 > 按下 > 悬停 > 待机）
 * - 悬停表情导演：3 种情绪轮换 + 眨眼 + 进入/切表情冷却
 * - 拖动姿态 / 甩动判定 / 落地回弹 / 贴边探头
 * - 点击反馈：从动作库里抽一条，不连续重复
 *
 * 表情只用 `MolingExpression` 里已有的值，嘴型只用 mouth.json 的 9 格（0..8），
 * 不新增贴图、不改 face_v2.json 的贴合坐标。
 */
import type { MolingExpression } from './types';
import type { MolingAction } from './momo-actions';

/* ------------------------------------------------------------------ *
 * 1. matcher：一帧里只能有一个主交互状态
 * ------------------------------------------------------------------ */

export type InteractionMode = 'idle' | 'hover' | 'press' | 'drag' | 'edge' | 'fling';

export interface InteractionInput {
  hovering: boolean;
  pressed: boolean;
  dragging: boolean;
  edge: boolean;
  dizzy: boolean;
}

export interface InteractionMatch {
  mode: InteractionMode;
  /** 数值越大优先级越高，用于动作让位与表情归属 */
  priority: number;
}

const PRIORITY: Record<InteractionMode, number> = {
  idle: 0,
  hover: 1,
  press: 2,
  edge: 3,
  drag: 3,
  fling: 4
};

/** 交互状态匹配：晕眩期间任何新交互都不抢姿态；同优先级时贴边优先于普通拖动 */
export function matchInteraction(input: InteractionInput): InteractionMatch {
  let mode: InteractionMode = 'idle';
  if (input.dizzy) mode = 'fling';
  else if (input.dragging && input.edge) mode = 'edge';
  else if (input.dragging) mode = 'drag';
  else if (input.pressed) mode = 'press';
  else if (input.hovering) mode = 'hover';
  return { mode, priority: PRIORITY[mode] };
}

/* ------------------------------------------------------------------ *
 * 2. 悬停：视线跟随（gaze 仍走原有通道）+ 眨眼 + 3 种表情轮换
 * ------------------------------------------------------------------ */

export type HoverMood = 'curious' | 'happy' | 'sleepy';

/** 好奇 / 开心 / 困：全部映射到已有表情，不新增贴图坐标 */
export const HOVER_MOODS: readonly HoverMood[] = ['curious', 'happy', 'sleepy'];

export const HOVER_EXPRESSION: Record<HoverMood, MolingExpression> = {
  curious: 'thinking',
  happy: 'happy',
  sleepy: 'sleeping'
};

/** 指针落到墨墨身上后多久开始换表情 */
export const HOVER_ENTER_DELAY_MS = 220;
/** 两次随机换表情之间的冷却区间 */
export const HOVER_SWITCH_MIN_MS = 1900;
export const HOVER_SWITCH_MAX_MS = 3600;
/** 离开后短时间内重新进入不再立刻换表情，避免鼠标扫过时抖动 */
export const HOVER_REENTER_COOLDOWN_MS = 820;
/** 悬停期间额外眨眼间隔（actor 自身也会随机眨，这里只补一次“被注意到”的眨眼） */
export const HOVER_BLINK_MIN_MS = 1900;
export const HOVER_BLINK_MAX_MS = 3400;

export interface HoverUpdate {
  mood: HoverMood | null;
  changed: boolean;
  blink: boolean;
}

export interface HoverDirector {
  update(
    nowMs: number,
    state: { hovering: boolean; suspended: boolean }
  ): HoverUpdate;
  reset(): void;
  current(): HoverMood | null;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function range(rng: () => number, min: number, max: number) {
  return min + clamp(rng(), 0, 1) * (max - min);
}

/** 从候选里抽一个，永远避开当前值；rng 注入便于测试 */
export function pickHoverMood(rng: () => number, current: HoverMood | null): HoverMood {
  const pool = HOVER_MOODS.filter((mood) => mood !== current);
  const index = Math.min(pool.length - 1, Math.floor(clamp(rng(), 0, 0.9999) * pool.length));
  return pool[Math.max(0, index)];
}

export function createHoverDirector(rng: () => number = Math.random): HoverDirector {
  let mood: HoverMood | null = null;
  let wasHovering = false;
  let enteredAt = 0;
  let nextSwitchAt = 0;
  let nextBlinkAt = 0;
  let leftAt = -Infinity;

  const reset = () => {
    mood = null;
    wasHovering = false;
    enteredAt = 0;
    nextSwitchAt = 0;
    nextBlinkAt = 0;
    leftAt = -Infinity;
  };

  const update = (nowMs: number, state: { hovering: boolean; suspended: boolean }): HoverUpdate => {
    const hovering = state.hovering && !state.suspended;
    if (!hovering) {
      const changed = mood !== null;
      mood = null;
      if (!state.hovering && wasHovering) leftAt = nowMs;
      wasHovering = false;
      return { mood, changed, blink: false };
    }

    if (!wasHovering) {
      wasHovering = true;
      enteredAt = nowMs;
      nextBlinkAt = nowMs + range(rng, HOVER_BLINK_MIN_MS, HOVER_BLINK_MAX_MS);
    }

    // 离开后冷却未过：保持 idle，等冷却结束再开始计进入延时
    const reenterReadyAt = leftAt + HOVER_REENTER_COOLDOWN_MS;
    if (mood === null && nowMs < reenterReadyAt) return { mood, changed: false, blink: false };

    if (mood === null) {
      if (nowMs - Math.max(enteredAt, reenterReadyAt) < HOVER_ENTER_DELAY_MS) {
        return { mood, changed: false, blink: false };
      }
      mood = pickHoverMood(rng, null);
      nextSwitchAt = nowMs + range(rng, HOVER_SWITCH_MIN_MS, HOVER_SWITCH_MAX_MS);
      return { mood, changed: true, blink: true };
    }

    if (nowMs >= nextSwitchAt) {
      mood = pickHoverMood(rng, mood);
      nextSwitchAt = nowMs + range(rng, HOVER_SWITCH_MIN_MS, HOVER_SWITCH_MAX_MS);
      return { mood, changed: true, blink: true };
    }

    if (nowMs >= nextBlinkAt) {
      nextBlinkAt = nowMs + range(rng, HOVER_BLINK_MIN_MS, HOVER_BLINK_MAX_MS);
      return { mood, changed: false, blink: true };
    }

    return { mood, changed: false, blink: false };
  };

  return { update, reset, current: () => mood };
}

/* ------------------------------------------------------------------ *
 * 3. 点击反馈：从已有动作库里随机抽，不连续重复
 * ------------------------------------------------------------------ */

/** 只取 2 秒以内的短动作，避免一次点击把小宠物锁住太久 */
export const CLICK_REACTIONS: readonly MolingAction[] = ['hello', 'hop', 'cheer', 'oops', 'pat'];
export const CLICK_COOLDOWN_MS = 380;

export interface ClickDirector {
  pick(nowMs: number): MolingAction | null;
  last(): MolingAction | null;
  reset(): void;
}

export function createClickDirector(rng: () => number = Math.random): ClickDirector {
  let last: MolingAction | null = null;
  let lastAt = -Infinity;
  return {
    pick(nowMs) {
      if (nowMs - lastAt < CLICK_COOLDOWN_MS) return null;
      const pool = CLICK_REACTIONS.filter((name) => name !== last);
      const index = Math.min(pool.length - 1, Math.floor(clamp(rng(), 0, 0.9999) * pool.length));
      last = pool[Math.max(0, index)];
      lastAt = nowMs;
      return last;
    },
    last: () => last,
    reset: () => {
      last = null;
      lastAt = -Infinity;
    }
  };
}

/* ------------------------------------------------------------------ *
 * 4. 拖动姿态：挤压拉伸 + 手脚外张 + 随速度增长的惯性摆动
 * ------------------------------------------------------------------ */

export const DRAG_SPEED_MAX = 2200;

export interface DragPose {
  /** 叠加到基础 squash 上 */
  squash: number;
  tiltZ: number;
  tiltX: number;
  /** 手脚外张 0..1 */
  spread: number;
  lift: number;
  /** 惯性摆动，叠加在 tilt 上 */
  swayZ: number;
  swayX: number;
}

/** 速度归一化：拖动越快，外张与摆幅越大 */
export function dragIntensity(speedPxPerSec: number): number {
  return clamp(speedPxPerSec / DRAG_SPEED_MAX, 0, 1);
}

export function dragPose(
  speedPxPerSec: number,
  dirX: number,
  dirY: number,
  swayPhase: number
): DragPose {
  const k = dragIntensity(speedPxPerSec);
  const len = Math.hypot(dirX, dirY) || 1;
  const nx = dirX / len;
  const ny = dirY / len;
  const amp = 0.35 + 0.65 * k;
  return {
    squash: -0.05 - 0.06 * k,
    tiltZ: clamp(-nx * 0.14 * amp, -0.18, 0.18),
    tiltX: clamp(ny * 0.1 * amp, -0.14, 0.14),
    spread: 0.4 + 0.6 * k,
    lift: 0.05 + 0.02 * k,
    swayZ: Math.sin(swayPhase) * 0.05 * k,
    swayX: Math.cos(swayPhase * 0.8) * 0.035 * k
  };
}

/* ------------------------------------------------------------------ *
 * 5. 甩动：松手瞬间用最近 130ms 的位移判速度
 * ------------------------------------------------------------------ */

export interface DragSample {
  t: number;
  x: number;
  y: number;
}

export const FLING_WINDOW_MS = 130;
export const FLING_SPEED_THRESHOLD = 1250;

export interface FlingMeasure {
  speed: number;
  dirX: number;
  dirY: number;
}

export function measureFling(
  samples: readonly DragSample[],
  nowMs: number,
  windowMs = FLING_WINDOW_MS
): FlingMeasure {
  const recent = samples.filter((sample) => nowMs - sample.t <= windowMs);
  if (recent.length < 2) return { speed: 0, dirX: 0, dirY: 0 };
  const first = recent[0];
  const last = recent[recent.length - 1];
  const seconds = Math.max(0.001, (last.t - first.t) / 1000);
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const len = Math.hypot(dx, dy);
  return {
    speed: len / seconds,
    dirX: len > 0.001 ? dx / len : 0,
    dirY: len > 0.001 ? dy / len : 0
  };
}

export function isFling(speed: number): boolean {
  return speed >= FLING_SPEED_THRESHOLD;
}

/* ------------------------------------------------------------------ *
 * 6. 晕眩：星星眼 + 摆动 + 落地回弹，2 秒内必回零
 * ------------------------------------------------------------------ */

export const DIZZY_DURATION_MS = 2000;
const DIZZY_WOBBLE_HZ = 2.15;

export interface DizzyPose {
  active: boolean;
  /** 0..1 整体强度，收尾时回到 0 */
  amount: number;
  squash: number;
  tiltZ: number;
  tiltX: number;
  lift: number;
  spin: number;
}

/** 纯时间函数：elapsedMs >= DIZZY_DURATION_MS 时所有通道严格为 0 */
export function dizzyPose(elapsedMs: number): DizzyPose {
  const t = clamp(elapsedMs, 0, DIZZY_DURATION_MS);
  if (t >= DIZZY_DURATION_MS) {
    return { active: false, amount: 0, squash: 0, tiltZ: 0, tiltX: 0, lift: 0, spin: 0 };
  }
  const fadeIn = Math.min(1, t / 90);
  const fadeOut = t > 1520 ? (DIZZY_DURATION_MS - t) / (DIZZY_DURATION_MS - 1520) : 1;
  const amount = fadeIn * fadeOut;
  const wobble = Math.sin((t / 1000) * Math.PI * 2 * DIZZY_WOBBLE_HZ) * 0.17 * amount;
  // 被拎起后第一次落地：压缩 → 回弹 → 收敛
  const landing = Math.exp(-t / 170) * Math.cos(t / 78);
  return {
    active: true,
    amount,
    squash: -0.15 * landing * amount,
    tiltZ: wobble,
    tiltX: Math.cos((t / 1000) * Math.PI * 2 * 1.55) * 0.05 * amount,
    lift: 0.085 * Math.exp(-t / 190) * Math.cos(t / 92) * amount,
    spin: 0.07 * amount
  };
}

/* ------------------------------------------------------------------ *
 * 7. 贴边探头：靠近屏幕边缘时向内歪头、看向屏内
 * ------------------------------------------------------------------ */

export type ScreenEdge = 'left' | 'right' | 'top' | 'bottom';

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EdgeHit {
  edge: ScreenEdge | null;
  /** 0..1，越靠边越大 */
  depth: number;
}

export const EDGE_MARGIN_PX = 46;

export function edgeProximity(
  pointerX: number,
  pointerY: number,
  area: ScreenRect,
  margin = EDGE_MARGIN_PX
): EdgeHit {
  const distances: Array<{ edge: ScreenEdge; distance: number }> = [
    { edge: 'left', distance: pointerX - area.x },
    { edge: 'right', distance: area.x + area.width - pointerX },
    { edge: 'top', distance: pointerY - area.y },
    { edge: 'bottom', distance: area.y + area.height - pointerY }
  ];
  let nearest = distances[0];
  for (const item of distances) if (item.distance < nearest.distance) nearest = item;
  if (nearest.distance > margin) return { edge: null, depth: 0 };
  return {
    edge: nearest.edge,
    depth: clamp(1 - Math.max(0, nearest.distance) / margin, 0, 1)
  };
}

export interface EdgePeekPose {
  tiltZ: number;
  tiltX: number;
  gazeX: number;
  gazeY: number;
  spread: number;
  lift: number;
}

export function edgePeekPose(hit: EdgeHit): EdgePeekPose {
  if (!hit.edge || hit.depth <= 0) {
    return { tiltZ: 0, tiltX: 0, gazeX: 0, gazeY: 0, spread: 0, lift: 0 };
  }
  const d = clamp(hit.depth, 0, 1);
  switch (hit.edge) {
    // 贴左边缘：身体向屏内（右）倾、眼睛看向屏内；右边缘镜像
    case 'left':
      return { tiltZ: -0.26 * d, tiltX: 0, gazeX: -0.68 * d, gazeY: 0.08 * d, spread: 0.28 * d, lift: 0.018 * d };
    case 'right':
      return { tiltZ: 0.26 * d, tiltX: 0, gazeX: 0.68 * d, gazeY: 0.08 * d, spread: 0.28 * d, lift: 0.018 * d };
    // 贴上边缘：向前点头；下边缘向后仰，都是把脸留在屏幕内
    case 'top':
      return { tiltZ: 0, tiltX: 0.2 * d, gazeX: 0, gazeY: -0.62 * d, spread: 0.24 * d, lift: 0.03 * d };
    default:
      return { tiltZ: 0, tiltX: -0.2 * d, gazeX: 0, gazeY: 0.62 * d, spread: 0.24 * d, lift: -0.012 * d };
  }
}

/* ------------------------------------------------------------------ *
 * 8. 嘴型守卫：交互层允许出现的嘴型必须落在 mouth.json 的 9 格里
 * ------------------------------------------------------------------ */

/** mouth.json：closed / small / medium / open / round / grin / tinyo / pout / smile */
export const MOUTH_TILE_COUNT = 9;

export function isValidMouthTile(tile: number): boolean {
  return Number.isInteger(tile) && tile >= 0 && tile < MOUTH_TILE_COUNT;
}
