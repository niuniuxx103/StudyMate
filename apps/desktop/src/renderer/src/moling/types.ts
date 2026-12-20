export type MolingTheme = 'basic' | 'moon' | 'pond';

/** 墨墨形象：momo = 新双色 GLB（默认），planet = 原版球形星球 */
export type MolingAvatar = 'momo' | 'planet';

export type MolingBurst = 'open' | 'close' | 'click';

/**
 * 形态实验开关：全部为 0 时与当前产品完全一致。
 * 仅用于对比页与后续灰度，不改变默认外观。
 */
export interface MolingLook {
  /** A 外扩墨晕：球外不规则水墨氤氲，随时间极缓慢洇开 */
  bleed?: number;
  /** B 球内墨核：玻璃里偏重的墨芯，缓慢自转与呼吸 */
  core?: number;
  /** C 轮廓微破：亚像素级表面张力起伏 + 高光位置漂移 */
  outline?: number;
  /** D 附属物：球下墨色水影与极慢涟漪 */
  ripple?: number;
}

/** 结构性形态：直接改剪影，而不是在球面上加细节 */
export type MolingForm = 'sphere' | 'drop' | 'dropDown' | 'crescent' | 'inkfoot';

/** 对比页用：把整个形态归一化到 117px，并居中 */
export interface MolingFit {
  scale?: number;
  x?: number;
  y?: number;
}


/** 表情按产品状态组织：待机/倾听/思考/回答/出错/睡着，另加三种瞬时情绪 */
export type MolingExpression =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'answering'
  | 'error'
  | 'sleeping'
  | 'happy'
  | 'surprised'
  | 'confused';

/** 交互层手动触发类型（验证/录制用，v2 专属） */
export type MolingInteractionTrigger = 'hover' | 'drag' | 'fling' | 'click' | 'edge' | 'reset';

export interface MolingTriggerOptions {
  /** hover 用：指定情绪，不传则按导演随机 */
  mood?: 'curious' | 'happy' | 'sleepy';
  /** click 用：指定动作库里的动作名 */
  reaction?: string;
  /** drag / fling 用：屏幕速度 px/s 与方向 */
  speed?: number;
  dirX?: number;
  dirY?: number;
  /** edge 用 */
  edge?: 'left' | 'right' | 'top' | 'bottom';
  depth?: number;
  /** fling 用：已经过去的时间，便于抓 0..2000ms 中任意一帧 */
  elapsedMs?: number;
}

export interface MolingInteractionState {
  enabled: boolean;
  mode: 'legacy' | 'v2';
  hoverMood: 'curious' | 'happy' | 'sleepy' | null;
  dizzy: boolean;
  edge: 'left' | 'right' | 'top' | 'bottom' | null;
  dragSpeed: number;
  lastReaction: string | null;
}

/** 墨墨渲染层对外的极薄门面：overlay 只认这几个动作，不关心 WebGL / 2D 回退 */
export interface MolingHandle {
  /** 指针按下：球体压扁，记录点击落点，不触发粒子 */
  press(clientX: number, clientY: number): void;
  /** 指针抬起且未拖动：回弹 + 墨花 + 冲击环 */
  release(): void;
  /** 拖动中：step 为本次窗口位移（CSS px），用于反向补偿与倾斜；
   *  screen 为指针的屏幕坐标（可选），交互层用它判断是否拖到了屏幕边缘 */
  drag(stepX: number, stepY: number, screen?: { x: number; y: number }): void;
  /** 拖动结束：保留惯性回弹 */
  dragEnd(): void;
  /** 面板开合等一次性事件 */
  burst(kind: MolingBurst): void;
  /** 视线跟随（-1..1） */
  gaze(nx: number, ny: number): void;
  /** 指针悬停：很轻的亮度/光晕/上浮反馈，移开自然回落 */
  hover(on: boolean): void;
  /** 切换表情；内部会平滑过渡，不会硬切 */
  setExpression(name: MolingExpression): void;
  /** 播放动作库里的动作；phase 可直接指定起始相位（0..1），用于抓帧；
   *  once=true 时播完一轮自动收尾并恢复原表情（产品事件用），否则按 spec.loop 持续；
   *  priority 越大越不会被低优先级的动作打断（job 结果 2 > 抚摸 1 > 其他 0） */
  play?(
    name: import('./momo-actions').MolingAction | null,
    phase?: number,
    opts?: { once?: boolean; priority?: number }
  ): void;
  /** 气泡说话：true 开始按音节开合嘴型，false 立即收口（只影响嘴，不改表情） */
  talk?(on: boolean, opts?: { text?: string; durationMs?: number }): void;
  /** 交互层开关（v2 专属）：false 立即回滚到基础姿态与表情；legacy 下始终不生效 */
  setInteraction?(on: boolean): void;
  /** 交互层当前状态（验证/录制用） */
  interactionState?(): MolingInteractionState;
  /** 验证/录制用：直接进入某条交互状态；legacy 或已关闭交互层时不做任何事 */
  trigger?(kind: MolingInteractionTrigger, options?: MolingTriggerOptions): void;
  /** 交互层触发一次眨眼（v2 专属） */
  blink?(): void;
  /** 录制脚本用：暂停实时循环，之后由 step() 逐帧推进 */
  pause(value: boolean): void;
  /** 录制脚本用：按固定步长推进一帧并渲染（不受真实帧率影响） */
  step(dtMs: number): void;
  /** 新墨墨 GLB/贴图异步就绪；星球立即完成 */
  ready?(): Promise<void>;
  /** 渲染统计（draw call / 三角形），供验证脚本读取 */
  stats?(): { calls: number; triangles: number };
  /** 验证用：Body 与 Hand 接缝最近距离（当前 / 静止），单位世界坐标 */
  seamDebug?(): { gapNow: number; gapRest: number; bodyDelta: number; handDelta: number } | null;
  /** 验证用：临时忽略系统「减少动态效果」设置，强制播放呼吸/待机动画 */
  motion?(on: boolean): void;
  /** 着色模式：legacy（线上现状，默认）/ v2（toon 质感版），切换即时生效 */
  setRenderMode?(mode: 'legacy' | 'v2'): void;
  renderMode?(): 'legacy' | 'v2';
  /** 基准用：关掉描边与接触阴影，只量本体剪影 */
  setEffects?(on: boolean): void;
  /** 贴图开关：关掉即纯程序化 v2（legacy 永远不用贴图），贴图出问题可一键回退 */
  setTextures?(on: boolean): void;
  /** 眼睛档：A 原版眼层 / B 轻度 / C 重度 / D、E 虹膜重绘（已否决）/ F、G、H 可爱档 */
  setEyeLevel?(level: 'A' | 'F' | 'G' | 'H'): void;
  eyeLevel?(): 'A' | 'F' | 'G' | 'H';
  /** 身体着色档：A 现行基准 / B 轻度去杂 / C 明显去杂（只改四个着色常量，不动几何与锚点） */
  setBodyLevel?(level: 'A' | 'B' | 'C'): void;
  bodyLevel?(): 'A' | 'B' | 'C';
  /** 可选程序化重绘眼睛开关，默认关闭 */
  setEyeProcedural?(on: boolean): void;
  eyeProcedural?(): boolean;
  /** 诊断用：albedo 实际走的路径（ktx2 / png 兜底 / 无）与 AO 是否就绪 */
  textureInfo?(): { albedo: 'ktx2' | 'png' | 'none'; ao: boolean; on: boolean };
  /** 基准用：绕 Y/X 轴转模型，灯光与相机保持不动（8 角度回归） */
  orbit?(yawDeg: number, pitchDeg?: number): void;
  /** 基准用：渲染当前帧并导出 PNG dataURL（同任务内渲染后立刻读像素） */
  snapshot?(): string;
  /** 基准用：连续渲染并 gl.finish() 取中位耗时，同时回读 draw call / 三角形 */
  measure?(frames?: number): {
    gpuMs: number;
    calls: number;
    triangles: number;
    frames: number;
    drawSize: { width: number; height: number };
  };
  dispose(): void;
}
