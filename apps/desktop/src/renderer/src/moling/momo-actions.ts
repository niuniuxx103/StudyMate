import type { MolingExpression } from './types';

/** 墨墨动作库：每个动作是一组关键帧轨道，播放器把偏移量叠加到基础姿态上 */
export type MolingAction =
  | 'hello'
  | 'hop'
  | 'think'
  | 'nap'
  | 'cheer'
  | 'shy'
  | 'oops'
  | 'pat';

/** 一帧：t 为归一化时间 0..1，其余为通道偏移（缺省 0） */
export interface ActionKey {
  t: number;
  /** 垂直压扁/拉伸：负=压扁，正=拉长 */
  squash?: number;
  /** 左右歪头（弧度） */
  tiltZ?: number;
  /** 前后点头（弧度） */
  tiltX?: number;
  /** 整体升降（世界单位，身体高约 1） */
  lift?: number;
  /** 整体转角（弧度） */
  spin?: number;
  /** 视线 -1..1 */
  gazeX?: number;
  gazeY?: number;
}

export interface MomoActionSpec {
  name: MolingAction;
  label: string;
  /** 一轮时长（秒） */
  duration: number;
  loop: boolean;
  expression: MolingExpression;
  /** 可选：这一组动作期间临时钉死的脸层与嘴型（用来做专属表情，不污染全局表情表） */
  faceKey?: string;
  mouthTile?: number;
  keys: ActionKey[];
}

export const ACTIONS: Record<MolingAction, MomoActionSpec> = {
  hello: {
    name: 'hello',
    label: '打招呼',
    duration: 2.0,
    loop: true,
    expression: 'happy',
    keys: [
      { t: 0, tiltX: 0 },
      { t: 0.18, tiltX: 0.30, squash: -0.06 },
      { t: 0.34, tiltX: -0.08, lift: 0.045 },
      { t: 0.5, tiltX: 0.30, squash: -0.06 },
      { t: 0.68, tiltX: -0.08, lift: 0.045 },
      { t: 0.85, tiltX: 0.06 },
      { t: 1, tiltX: 0 }
    ]
  },
  hop: {
    name: 'hop',
    label: '惊喜弹跳',
    duration: 1.15,
    loop: true,
    expression: 'surprised',
    keys: [
      { t: 0, squash: 0, lift: 0 },
      { t: 0.14, squash: -0.16, lift: -0.02 },
      { t: 0.3, squash: 0.12, lift: 0.16 },
      { t: 0.46, squash: 0.05, lift: 0.10 },
      { t: 0.62, squash: -0.13, lift: -0.008 },
      { t: 0.78, squash: 0.04, lift: 0.0455 },
      { t: 1, squash: 0, lift: 0 }
    ]
  },
  think: {
    name: 'think',
    label: '思考',
    duration: 3.0,
    loop: true,
    expression: 'thinking',
    keys: [
      { t: 0, tiltZ: 0.18, tiltX: 0.10, gazeX: 0.35, gazeY: 0.55 },
      { t: 0.3, tiltZ: 0.34, tiltX: 0.16, gazeX: 0.45, gazeY: 0.6 },
      { t: 0.55, tiltZ: 0.28, tiltX: 0.12, gazeX: 0.2, gazeY: 0.62 },
      { t: 0.78, tiltZ: 0.38, tiltX: 0.16, gazeX: 0.4, gazeY: 0.55 },
      { t: 1, tiltZ: 0.18, tiltX: 0.10, gazeX: 0.35, gazeY: 0.55 }
    ]
  },
  nap: {
    name: 'nap',
    label: '打盹',
    duration: 3.6,
    loop: true,
    expression: 'sleeping',
    keys: [
      { t: 0, tiltZ: -0.06, tiltX: 0.1, lift: -0.018, squash: -0.06 },
      { t: 0.35, tiltZ: -0.20, tiltX: 0.28, lift: -0.035, squash: -0.075 },
      { t: 0.6, tiltZ: -0.07, tiltX: 0.1, lift: -0.02, squash: -0.062 },
      { t: 0.85, tiltZ: -0.22, tiltX: 0.30, lift: -0.04, squash: -0.08 },
      { t: 1, tiltZ: -0.06, tiltX: 0.1, lift: -0.018, squash: -0.06 }
    ]
  },
  cheer: {
    name: 'cheer',
    label: '欢呼',
    duration: 1.5,
    loop: true,
    expression: 'happy',
    keys: [
      { t: 0, squash: 0, lift: 0, spin: 0 },
      { t: 0.12, squash: -0.1, lift: -0.014 },
      { t: 0.28, squash: 0.07, lift: 0.09, spin: 0.14 },
      { t: 0.45, squash: 0, lift: 0.01 },
      { t: 0.58, squash: -0.06, lift: -0.01 },
      { t: 0.74, squash: 0.05, lift: 0.06, spin: -0.14 },
      { t: 0.9, squash: 0, lift: 0 },
      { t: 1, squash: 0, lift: 0 }
    ]
  },
  shy: {
    name: 'shy',
    label: '害羞',
    duration: 2.4,
    loop: true,
    expression: 'confused',
    // 害羞专属：弯眼笑 + 抿嘴（腮红在 gold 金色脸层下会被发光逻辑染成暗金排线，暂时不接）
    faceKey: '6',
    mouthTile: 0,
    keys: [
      { t: 0, tiltZ: -0.18, tiltX: 0.10, lift: -0.012, gazeX: -0.45 },
      { t: 0.28, tiltZ: -0.34, tiltX: 0.18, lift: -0.030, squash: -0.10, gazeX: -0.85 },
      { t: 0.5, tiltZ: -0.2, tiltX: 0.08, lift: -0.02, squash: -0.04, gazeX: -0.5 },
      { t: 0.72, tiltZ: -0.36, tiltX: 0.20, lift: -0.034, squash: -0.11, gazeX: -0.90 },
      { t: 1, tiltZ: -0.18, tiltX: 0.10, lift: -0.012, gazeX: -0.45 }
    ]
  },
  oops: {
    name: 'oops',
    label: '出错',
    duration: 1.0,
    loop: true,
    expression: 'error',
    keys: [
      { t: 0, tiltZ: 0, squash: 0 },
      { t: 0.12, tiltZ: 0.12, squash: -0.05 },
      { t: 0.26, tiltZ: -0.12, squash: -0.02 },
      { t: 0.4, tiltZ: 0.09 },
      { t: 0.54, tiltZ: -0.06 },
      { t: 0.7, tiltZ: 0.03 },
      { t: 1, tiltZ: 0, squash: 0 }
    ]
  },
  pat: {
    name: 'pat',
    label: '被抚摸',
    duration: 1.8,
    loop: false,
    expression: 'happy',
    // 被摸头：闭眼弯成月牙 + 温和浅笑，不进全局表情表
    faceKey: '6',
    mouthTile: 8,
    keys: [
      // 被摸头：按压两下再弹起，以垂直位移为主、几乎不转头，保证闭眼笑一直是正面可见的
      { t: 0, squash: 0, lift: 0, tiltZ: 0, tiltX: 0, gazeY: 0 },
      { t: 0.10, squash: -0.12, lift: -0.032, tiltZ: 0.018, tiltX: 0.050, gazeY: 0.08 },
      { t: 0.24, squash: -0.05, lift: -0.008, tiltZ: -0.012, tiltX: 0.020, gazeY: 0.04 },
      { t: 0.38, squash: -0.11, lift: -0.028, tiltZ: 0.030, tiltX: 0.045, gazeY: 0.02 },
      { t: 0.52, squash: -0.04, lift: -0.006, tiltZ: -0.014, tiltX: 0.015, gazeY: 0 },
      { t: 0.68, squash: 0.040, lift: 0.050, tiltZ: 0.006, tiltX: -0.016, gazeY: -0.02 },
      { t: 0.84, squash: -0.006, lift: 0.010, tiltZ: -0.002, tiltX: 0.004, gazeY: 0 },
      { t: 1, squash: 0, lift: 0, tiltZ: 0, tiltX: 0, gazeY: 0 }
    ]
  }
};

export const ACTION_ORDER: MolingAction[] = ['hello', 'hop', 'think', 'nap', 'cheer', 'shy', 'oops', 'pat'];

const CHANNELS: (keyof ActionKey)[] = ['squash', 'tiltZ', 'tiltX', 'lift', 'spin', 'gazeX', 'gazeY'];

function smooth(x: number) {
  return x * x * (3 - 2 * x);
}

/** 按归一化相位采样：关键帧之间用 smoothstep 过渡，首尾自然衔接 */
export function sampleAction(spec: MomoActionSpec, phase: number): Record<string, number> {
  const p = spec.loop ? ((phase % 1) + 1) % 1 : Math.min(1, Math.max(0, phase));
  const keys = spec.keys;
  let a = keys[0];
  let b = keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (p >= keys[i].t && p <= keys[i + 1].t) {
      a = keys[i];
      b = keys[i + 1];
      break;
    }
  }
  const span = Math.max(1e-6, b.t - a.t);
  const k = smooth(Math.min(1, Math.max(0, (p - a.t) / span)));
  const out: Record<string, number> = {};
  for (const ch of CHANNELS) {
    const av = (a[ch] as number | undefined) ?? 0;
    const bv = (b[ch] as number | undefined) ?? 0;
    out[ch] = av + (bv - av) * k;
  }
  return out;
}



