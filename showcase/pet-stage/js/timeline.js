/**
 * 确定性时间轴：所有模块只依赖 t（秒），不依赖 performance.now / Math.random。
 * 页面通过 window.Stage.seek(t) 可逐帧重渲染；视频脚本按 1/fps 推进即可。
 */

export const TIMELINE = {
  fps: 30,
  width: 1920,
  height: 1080,
  scenes: {
    floats: {
      duration: 18,
      label: '三大悬浮窗',
      markers: [
        [0.0, 'baseline'],
        [1.0, 'panel-in'],
        [2.2, 'bubble-in'],
        [5.0, 'bubble-out'],
        [5.6, 'note-in'],
        [6.6, 'filter 疑问'],
        [7.0, 'typing'],
        [7.9, 'save'],
        [8.5, 'delete → scraps'],
        [9.4, 'note-dissolve'],
        [10.0, 'panel → AI'],
        [11.6, 'send Q2'],
        [14.6, 'AI → panel'],
        [16.0, 'panel-out'],
        [17.4, 'settle']
      ]
    },
    pet: {
      duration: 14,
      label: '星球桌宠',
      markers: [
        [0.0, 'baseline'],
        [0.6, 'rim 亮起'],
        [2.6, 'blink'],
        [4.2, 'trail 起'],
        [6.8, '轨道加速'],
        [8.2, 'blink'],
        [9.6, '光晕峰值'],
        [11.4, 'blink'],
        [12.6, 'settle']
      ]
    },
    space: {
      duration: 12,
      label: '深空背景',
      markers: [
        [0.0, 'baseline'],
        [1.2, 'nebula drift'],
        [3.0, 'volume beam'],
        [6.0, 'near bokeh'],
        [9.0, 'rim sweep'],
        [11.2, 'settle']
      ]
    },
    full: {
      duration: 40,
      label: '综合展示',
      markers: [
        [0.0, 'intro'],
        [2.4, 'floats in'],
        [7.6, 'note'],
        [12.0, 'AI'],
        [18.0, 'panel out'],
        [19.2, 'pet'],
        [30.8, 'space'],
        [37.6, 'outro']
      ]
    }
  },
  captions: [
    {
      start: 0.5,
      end: 2.8,
      center: true,
      kicker: 'STUDYMATE · PET & FLOATING WINDOWS',
      title: '在你旁边，一起看网课',
      sub: '墨墨 · 桌宠与悬浮窗动态展示'
    },
    {
      start: 3.2,
      end: 6.8,
      kicker: '01 / FLOATING WINDOWS',
      title: '三个悬浮窗，跟着课程出现',
      sub: '课程重点 · 笔记本 · AI 对话'
    },
    {
      start: 7.2,
      end: 11.2,
      kicker: 'KEEP IT WITHIN REACH',
      title: '重点、笔记和提问，都留在手边',
      sub: '不离开课程画面，也不用切换窗口'
    },
    {
      start: 15.0,
      end: 18.6,
      kicker: 'APPEAR / DISMISS / STATE',
      title: '出现 · 收起 · 状态切换',
      sub: '采集 / 生成 / 暂停，一眼可见'
    },
    {
      start: 19.6,
      end: 23.2,
      kicker: '02 / PLANET PET',
      title: '墨墨 · 星球形态',
      sub: '深空舞台与玻璃质感'
    },
    {
      start: 23.4,
      end: 27.2,
      kicker: 'IDLE / FLOAT / BLINK',
      title: '待机、漂浮、眨眼',
      sub: '呼吸感与视线跟随'
    },
    {
      start: 27.4,
      end: 30.8,
      kicker: 'TRAIL / ORBIT',
      title: '粒子尾迹与轨道光效',
      sub: '骨骼动画接口已预留'
    },
    {
      start: 31.2,
      end: 34.6,
      kicker: '03 / DEEP SPACE BACKDROP',
      title: '星云 · 体积光 · 粒子分层',
      sub: '远星 / 星云 / 尘埃 / 近景散景'
    },
    {
      start: 34.8,
      end: 37.4,
      kicker: 'RIM LIGHT',
      title: '亮边托住主体，不抢视线',
      sub: '冷暖双色轮廓光'
    },
    {
      start: 37.7,
      end: 42.0,
      center: true,
      kicker: 'STUDYMATE · 墨墨',
      title: '数据只留在本机',
      sub: 'Windows 桌面端 · 单机运行'
    }
  ]
};

/** 综合片的场景排布：combined 时间 → 模块内部时间 */
export const FULL_SCHEDULE = {
  floats: { in: 2.4, out: 19.2, map: (t) => t - 2.0 },
  pet: { in: 18.9, out: 30.9, map: (t) => t - 18.5 },
  space: { in: 30.5, out: 37.4, map: (t) => t - 29.8 }
};

export function sceneDuration(name) {
  return TIMELINE.scenes[name]?.duration ?? 0;
}

export function clamp(value, min = 0, max = 1) {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function easeOutCubic(t) {
  const x = clamp(t);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInCubic(t) {
  const x = clamp(t);
  return x * x * x;
}

export function easeInOutCubic(t) {
  const x = clamp(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t, overshoot = 1.18) {
  const x = clamp(t) - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}

/** 0→1→0 的钟形包络，用于一次性脉冲 */
export function pulse(t, center, halfWidth) {
  const x = Math.abs(t - center) / halfWidth;
  if (x >= 1) return 0;
  return Math.cos((x * Math.PI) / 2) ** 2;
}

/** 分段淡入淡出：返回透明度与进出进度 */
export function windowState(t, inAt, outAt, inDur = 0.32, outDur = 0.22) {
  if (t < inAt || t > outAt) return { opacity: 0, enter: 0, exit: 1, visible: false };
  const enter = clamp((t - inAt) / inDur);
  const exit = clamp((outAt - t) / outDur);
  return {
    opacity: Math.min(enter, exit),
    enter,
    exit,
    visible: true
  };
}

/** 周期性正弦，phase=0 时值为 0，便于无缝循环 */
export function wave(t, period, phase = 0) {
  return Math.sin((t / period + phase) * Math.PI * 2);
}

export function wave01(t, period, phase = 0) {
  return 0.5 + 0.5 * Math.sin((t / period + phase) * Math.PI * 2);
}

/** 固定种子随机数：同一 seed 永远得到同一序列 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a += 0x6d2b79f5;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function hexToRgb(hex) {
  const value = hex.replace('#', '');
  const n = parseInt(value.length === 3 ? value.split('').map((c) => c + c).join('') : value, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function formatTime(seconds) {
  const s = Math.max(0, seconds);
  const whole = Math.floor(s);
  const centis = Math.floor((s - whole) * 100);
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}
