import * as THREE from 'three';
import { createActor, type ActorView, type MolingActor } from './actor';
import { createMomoActor } from './momo-actor';
export { preloadMomoAssets } from './momo-actor';
import { createDust, type DustSystem } from './particles';
import { ACTIONS, sampleAction, type MolingAction } from './momo-actions';
import {
  createClickDirector,
  createHoverDirector,
  dragIntensity,
  dragPose,
  dizzyPose,
  edgePeekPose,
  edgeProximity,
  HOVER_EXPRESSION,
  isFling,
  matchInteraction,
  measureFling,
  type DragSample,
  type HoverMood,
  type ScreenEdge,
  type ScreenRect
} from './momo-interaction';
import { createPipeline } from './pipeline';
import { mountFallback } from './fallback';
import { paletteOf } from './theme';
import type {
  MolingAvatar,
  MolingBurst,
  MolingExpression,
  MolingFit,
  MolingForm,
  MolingHandle,
  MolingInteractionState,
  MolingInteractionTrigger,
  MolingLook,
  MolingTheme,
  MolingTriggerOptions
} from './types';

export type { MolingAvatar, MolingFit, MolingForm, MolingHandle, MolingLook, MolingTheme } from './types';
export type { MolingAction } from './momo-actions';

const SHOCK_DURATION = 0.42;

/** 墨墨着色开关的持久化键：默认 legacy，写成 v2 才启用，删掉即回到线上现状 */
const RENDER_MODE_KEY = 'studymate.momo.renderMode';
/** 交互层回滚开关：写成 off 即整层关闭（仅在 v2 下有意义），删掉恢复默认开启 */
const INTERACTION_KEY = 'studymate.momo.interactions';

function resolveInteraction(): boolean {
  try {
    return window.localStorage.getItem(INTERACTION_KEY) !== 'off';
  } catch {
    // 隐私模式/禁用存储时按默认开启，不影响 v2 的正常外观
    return true;
  }
}

function resolveRenderMode(explicit?: 'legacy' | 'v2'): 'legacy' | 'v2' {
  if (explicit) return explicit;
  try {
    return window.localStorage.getItem(RENDER_MODE_KEY) === 'v2' ? 'v2' : 'legacy';
  } catch {
    // 隐私模式/禁用存储时按默认走，绝不因为读设置失败改变外观
    return 'legacy';
  }
}

export function mountMoling(
  stage: HTMLElement,
  options: {
    theme?: MolingTheme;
    avatar?: MolingAvatar;
    look?: MolingLook;
    still?: boolean;
    form?: MolingForm;
    silhouette?: boolean;
    fit?: MolingFit;
    faceStyle?: 'gold' | 'paper' | 'ring';
    handStyle?: 'current' | 'v2' | 'v3' | 'm' | 'm2';
    glbUrl?: string;
    /** 预览用：钉死脸层键（'3'..'8'）与嘴型格（0..7） */
    faceOverride?: { faceKey?: string; mouthTile?: number; hideBook?: boolean };
    /** 着色模式：默认 legacy（线上现状），v2 为 toon 质感版，可随时一键切回 */
    renderMode?: 'legacy' | 'v2';
    /** v2 是否使用 2K albedo / AO；false 即纯程序化 v2（对比与回退用） */
    useTextures?: boolean;
    /** 眼睛档：A 原版眼层 / B、C 原图增量增强 / D 虹膜重绘（默认）/ E 更浓一档 */
    eyeLevel?: 'A' | 'F' | 'G' | 'H';
    /** 可选程序化重绘眼睛，默认关闭（只用于对比） */
    eyeProcedural?: boolean;
    /** 身体着色档：A 现行基准 / B 轻度去杂（默认）/ C 明显去杂 */
    bodyLevel?: 'A' | 'B' | 'C';
    /** 基准用：固定像素比，让 117px 球精确落在指定输出像素上 */
    pixelRatio?: number;
  } = {}
): MolingHandle {
  // 重建期间不先清空舞台：等新画布完成首帧渲染后再移除上一帧，避免闪白/虚影
  const previous = Array.from(stage.children);
  const theme: MolingTheme = options.theme === 'pond' ? 'pond' : 'moon';
  const avatar: MolingAvatar = options.avatar === 'planet' ? 'planet' : 'momo';
  const palette = paletteOf(theme);
  const canvas = document.createElement('canvas');
  canvas.className = 'moling-canvas';
  stage.appendChild(canvas);

  const pipeline = createPipeline(canvas, { pixelRatio: options.pixelRatio });
  if (!pipeline) {
    canvas.remove();
    previous.forEach((node) => node.remove());
    return mountFallback(stage, palette);
  }

  let actor: MolingActor;
  let dust: DustSystem;
  try {
    actor =
      avatar === 'planet'
        ? createActor(
            pipeline.scene,
            pipeline.camera,
            pipeline.renderer,
            canvas,
            palette,
            options.look,
            options.form || 'sphere',
            Boolean(options.silhouette)
          )
        : createMomoActor(
            pipeline.scene,
            pipeline.camera,
            pipeline.renderer,
            canvas,
            palette,
            options.faceStyle,
            options.handStyle,
            options.glbUrl,
            options.faceOverride,
            resolveRenderMode(options.renderMode),
            options.useTextures ?? true,
            options.eyeLevel ?? 'A',
            options.bodyLevel ?? 'B'
          );
    if (options.fit) {
      const scale = options.fit.scale ?? 1;
      pipeline.scene.scale.setScalar(scale);
      pipeline.scene.position.set(options.fit.x ?? 0, options.fit.y ?? 0, 0);
    }
    dust = createDust(palette);
    if (options.silhouette) dust.points.visible = false;
    actor.root.add(dust.points);
    dust.setPixelRatio(pipeline.pixelRatio());
    if (options.eyeProcedural) actor.setEyeProcedural?.(true);
    pipeline.renderer.compile(pipeline.scene, pipeline.camera);
    // 先渲染一帧再撤掉旧画布：同一帧内完成替换，画布不出现空窗
    pipeline.render();
    previous.forEach((node) => node.remove());
  } catch (error) {
    console.warn('[moling] WebGL 初始化失败，回退 2D', error);
    pipeline.dispose();
    canvas.remove();
    previous.forEach((node) => node.remove());
    return mountFallback(stage, palette);
  }

  const reduced = Boolean(options.still) || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let reducedMotion = reduced;

  const state = {
    pressed: false,
    dragging: false,
    squash: 0,
    squashVel: 0,
    tiltZ: 0,
    tiltZVel: 0,
    tiltX: 0,
    tiltXVel: 0,
    tailZ: 0,
    tailZVel: 0,
    tailX: 0,
    tailXVel: 0,
    dragVX: 0,
    dragVY: 0,
    gazeX: 0,
    gazeY: 0,
    gazeTargetX: 0,
    gazeTargetY: 0,
    hover: 0,
    hoverTarget: 0,
    eyeFlash: 0,
    lastReleaseAt: 0,
    shock: 1,
    shockActive: false,
    shockDir: new THREE.Vector3(0, 0, 1),
    trailAccum: 0,
    lastBurstAt: 0
  };

  const view: ActorView = {
    squash: 0,
    tiltZ: 0,
    tiltX: 0,
    tailZ: 0,
    tailX: 0,
    gazeX: 0,
    gazeY: 0,
    hover: 0,
    eyeFlash: 0,
    shock: 1,
    shockDir: state.shockDir,
    reduced: reducedMotion
  };

  let raf = 0;
  let elapsed = 0;
  let last = performance.now();
  let disposed = false;
  /** 动作库：叠加在基础姿态上的偏移量，由 play() 驱动 */
  let actionName: MolingAction | null = null;
  let actionPhase = 0;
  let actionAmount = 1;
  /** 动作播完要恢复的基础表情（overlay 的产品状态表情） */
  let lastBaseExpr: MolingExpression = 'idle';
  let actionOnce = false;
  /** 进行中动作的优先级：job 结果 2 > 抚摸 1 > 其他 0 */
  let actionPriority = 0;
  /** 动作来源：交互层播的点击反馈在 setInteraction(false) 时要一起收掉 */
  let actionSource: 'external' | 'interaction' = 'external';

  /**
   * v2 交互层。只在 renderMode === 'v2' 且 enabled 时写 ActorView / 表情；
   * legacy 下这里的所有字段保持中性，一个通道都不碰，线上外观与旧版一致。
   */
  const interaction = {
    enabled: resolveInteraction(),
    hoverMood: null as HoverMood | null,
    dizzyStart: -1,
    windowEdge: null as ScreenEdge | null,
    edgeDepth: 0,
    dragSpeed: 0,
    swayPhase: 0,
    lastReaction: null as MolingAction | null,
    /** 验证/录制用：trigger('hover') 后钉住指定情绪的时间点（ms），0 表示不钉 */
    hoverHoldUntil: 0
  };
  const hoverDir = createHoverDirector();
  const clickDir = createClickDirector();
  let dragSamples: DragSample[] = [];
  let dragTravel = { x: 0, y: 0 };
  /** 交互层是否真的改过表情；legacy 下保持 false，避免无意义地写一次 setExpression */
  let interactionEngaged = false;

  function interactionMode(): 'legacy' | 'v2' {
    return actor.renderMode?.() ?? 'legacy';
  }

  function interactionActive(): boolean {
    return interaction.enabled && interactionMode() === 'v2';
  }

  /** 交互层让出表情时的恢复目标：悬停情绪 > overlay 的产品状态表情 */
  function restoreBaseExpression() {
    if (actionOnce) return;
    actor.setExpression(interaction.hoverMood ? HOVER_EXPRESSION[interaction.hoverMood] : lastBaseExpr);
  }

  function applyHoverMood(mood: HoverMood | null) {
    interaction.hoverMood = mood;
    if (mood) {
      actor.setExpression(HOVER_EXPRESSION[mood]);
      interactionEngaged = true;
      return;
    }
    // 晕眩/一次性动作正在占用表情时先不抢，等它们收尾再恢复
    if (interaction.dizzyStart < 0 && !actionOnce) actor.setExpression(lastBaseExpr);
  }

  /** 回滚整层：姿态/表情/粒子都不留残影；external 动作保持不动 */
  function stopInteraction() {
    const hadVisual = interaction.hoverMood !== null || interaction.dizzyStart >= 0;
    const hadDizzy = interaction.dizzyStart >= 0;
    interaction.hoverMood = null;
    interaction.dizzyStart = -1;
    interaction.windowEdge = null;
    interaction.edgeDepth = 0;
    interaction.dragSpeed = 0;
    interaction.swayPhase = 0;
    interaction.hoverHoldUntil = 0;
    dragSamples = [];
    dragTravel = { x: 0, y: 0 };
    hoverDir.reset();
    clickDir.reset();
    if (actionOnce && actionSource === 'interaction') {
      actionName = null;
      actionPhase = 0;
      actionOnce = false;
      actionPriority = 0;
      actionSource = 'external';
      actor.setFaceOverride?.(null);
    }
    if (hadDizzy && !actionOnce) actor.setFaceOverride?.(null);
    if (hadVisual && !actionOnce) actor.setExpression(lastBaseExpr);
    interactionEngaged = false;
  }

  /** 甩动收尾：星星眼 + 星星粒子 + 落地回弹，2 秒内由 dizzyPose 自然归零 */
  function startDizzy(): boolean {
    if (!interactionActive() || reduced) return false;
    // 交互层接管表情：先收掉正在播的动作与专属脸层
    actionName = null;
    actionPhase = 0;
    actionOnce = false;
    actionPriority = 0;
    actionSource = 'external';
    actor.setFaceOverride?.(null);
    interaction.hoverMood = null;
    interaction.dizzyStart = elapsed;
    interactionEngaged = true;
    actor.setExpression('surprised');
    // 星星眼 + 圆嘴，比默认的惊讶嘴更接近「晕」
    actor.setFaceOverride?.({ faceKey: '8', mouthTile: 4 });
    dust.dizzy(56);
    state.squashVel -= 2.8;
    state.tailZVel += clamp(state.dragVX * 0.03, -1.6, 1.6);
    state.tailXVel += clamp(-state.dragVY * 0.03, -1.6, 1.6);
    state.eyeFlash = Math.max(state.eyeFlash, 0.9);
    return true;
  }

  /** 当前显示器工作区（DIP）；多屏时用 availLeft/availTop 保证负坐标屏也正确 */
  function currentWorkArea(): ScreenRect {
    const screenInfo = window.screen as Screen & { availLeft?: number; availTop?: number };
    return {
      x: screenInfo.availLeft ?? 0,
      y: screenInfo.availTop ?? 0,
      width: screenInfo.availWidth || window.innerWidth,
      height: screenInfo.availHeight || window.innerHeight
    };
  }

  function updateEdge(pointer?: { x: number; y: number }) {
    if (!interactionActive() || !state.dragging) {
      interaction.windowEdge = null;
      interaction.edgeDepth = 0;
      return;
    }
    let point = pointer;
    if (!point) {
      // 没给指针坐标时退回「球心在屏幕上的位置」，窗口跟着拖动走，等价
      const rect = canvas.getBoundingClientRect();
      point = { x: window.screenX + rect.left + rect.width / 2, y: window.screenY + rect.top + rect.height / 2 };
    }
    const hit = edgeProximity(point.x, point.y, currentWorkArea());
    interaction.windowEdge = hit.edge;
    interaction.edgeDepth = hit.depth;
  }

  /** 动作库统一入口：外部 play() 与交互层点击反馈共用，来源只影响回滚 */
  function runAction(
    name: MolingAction,
    phase: number | undefined,
    opts: { once?: boolean; priority?: number } | undefined,
    source: 'external' | 'interaction'
  ) {
    const prio = opts?.priority ?? 0;
    // 高优先级的一次性动作还没播完时，低优先级的动作（比如悬停抚摸）让位
    if (actionName && actionOnce && actionPriority > prio) return;
    actionName = name;
    actionPhase = phase ?? 0;
    actionOnce = Boolean(opts?.once);
    actionPriority = prio;
    actionSource = source;
    const spec = ACTIONS[name];
    if (spec) {
      actor.setExpression(spec.expression);
      if (spec.faceKey || typeof spec.mouthTile === 'number') {
        actor.setFaceOverride?.({ faceKey: spec.faceKey, mouthTile: spec.mouthTile });
      } else {
        actor.setFaceOverride?.(null);
      }
    }
  }

  const triggerShock = (dir: THREE.Vector3) => {
    state.shockDir.copy(dir);
    if (reduced) {
      state.shock = 1;
      state.shockActive = false;
      return;
    }
    state.shock = 0;
    state.shockActive = true;
  };

  const tick = (now: number) => {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    elapsed += dt;
    update(dt);
    pipeline.render();
  };

  const update = (dt: number) => {
    [state.squash, state.squashVel] = spring(
      state.squash,
      state.pressed ? -0.05 : 0,
      state.squashVel,
      250,
      17,
      dt
    );

    if (!state.dragging) {
      state.dragVX *= Math.exp(-dt * 7);
      state.dragVY *= Math.exp(-dt * 7);
    }
    const tiltTargetZ = state.dragging ? clamp(-state.dragVX * 0.006, -0.2, 0.2) : 0;
    const tiltTargetX = state.dragging ? clamp(state.dragVY * 0.004, -0.16, 0.16) : 0;
    [state.tiltZ, state.tiltZVel] = spring(state.tiltZ, tiltTargetZ, state.tiltZVel, 130, 12, dt);
    [state.tiltX, state.tiltXVel] = spring(state.tiltX, tiltTargetX, state.tiltXVel, 130, 12, dt);

    const tailTargetZ = state.dragging ? clamp(state.dragVX * 0.01, -0.38, 0.38) : 0;
    const tailTargetX = state.dragging ? clamp(-state.dragVY * 0.008, -0.3, 0.3) : 0;
    [state.tailZ, state.tailZVel] = spring(state.tailZ, tailTargetZ, state.tailZVel, 70, 6.5, dt);
    [state.tailX, state.tailXVel] = spring(state.tailX, tailTargetX, state.tailXVel, 70, 6.5, dt);

    state.gazeX += (state.gazeTargetX - state.gazeX) * Math.min(1, dt * 9);
    state.gazeY += (state.gazeTargetY - state.gazeY) * Math.min(1, dt * 9);
    // 悬停反馈用弹簧：进入略快、离开更慢，避免鼠标扫过时闪
    const hoverSpeed = state.hoverTarget > state.hover ? 11 : 5.5;
    state.hover += (state.hoverTarget - state.hover) * Math.min(1, dt * hoverSpeed);
    state.eyeFlash *= Math.exp(-dt * 4.2);
    if (state.shockActive) {
      state.shock += dt / SHOCK_DURATION;
      if (state.shock >= 1) {
        state.shock = 1;
        state.shockActive = false;
      }
    }

    view.squash = state.squash;
    view.tiltZ = state.tiltZ;
    view.tiltX = state.tiltX;
    view.tailZ = state.tailZ;
    view.tailX = state.tailX;
    view.gazeX = state.gazeX;
    view.gazeY = state.gazeY;
    view.hover = state.hover;
    view.eyeFlash = state.eyeFlash;
    view.shock = state.shockActive ? state.shock : 1;
    view.reduced = reducedMotion;

    // 动作库叠加：先推进相位，再把各通道偏移累积到基础姿态上
    if (actionName) {
      const spec = ACTIONS[actionName];
      if (spec) {
        if (!reducedMotion) actionPhase += dt / spec.duration;
        if (!spec.loop && actionPhase >= 1) actionPhase = 1;
        const off = sampleAction(spec, actionPhase);
        actionAmount = Math.min(1, actionAmount + dt * 6);
        view.squash = state.squash + off.squash * actionAmount;
        view.tiltZ = state.tiltZ + off.tiltZ * actionAmount;
        view.tiltX = state.tiltX + off.tiltX * actionAmount;
        view.gazeX = state.gazeX + off.gazeX * actionAmount;
        view.gazeY = state.gazeY + off.gazeY * actionAmount;
        view.lift = off.lift * actionAmount;
        view.spin = off.spin * actionAmount;
        // 一次性动作播完一轮就收：撤掉动作表情覆盖，姿态偏移在后续帧自然回零
        if (actionOnce && actionPhase >= 1) {
          actionName = null;
          actionPhase = 0;
          actionOnce = false;
          actionPriority = 0;
          actionSource = 'external';
          actor.setFaceOverride?.(null);
          // 动作收尾时如果还在悬停，优先回到悬停情绪，而不是产品状态表情
          actor.setExpression(interaction.hoverMood ? HOVER_EXPRESSION[interaction.hoverMood] : lastBaseExpr);
        }
      }
    } else {
      actionAmount = Math.min(1, actionAmount + dt * 6);
      view.lift = 0;
      view.spin = 0;
    }

    // ---- v2 交互层：悬停 / 拖动 / 甩动 / 贴边 ----
    const active = interactionActive();
    if (!active) {
      if (interactionEngaged) stopInteraction();
      view.spread = 0;
    } else {
      const match = matchInteraction({
        hovering: state.hoverTarget > 0.5,
        pressed: state.pressed,
        dragging: state.dragging,
        edge: Boolean(interaction.windowEdge),
        dizzy: interaction.dizzyStart >= 0
      });
      const tMs = elapsed * 1000;

      // 悬停：只有真正 hover 且没有动作/晕眩占用时才换情绪；离开立即回 idle
      if (match.mode === 'hover' && !actionOnce && interaction.dizzyStart < 0) {
        // trigger('hover') 会临时钉住指定情绪，方便抓帧；正常运行时 holdUntil 恒为 0
        if (tMs >= interaction.hoverHoldUntil) {
          const hovered = hoverDir.update(tMs, { hovering: true, suspended: false });
          if (hovered.blink) actor.blink?.();
          if (hovered.changed) applyHoverMood(hovered.mood);
          else interaction.hoverMood = hovered.mood;
        }
      } else {
        const hovered = hoverDir.update(tMs, { hovering: false, suspended: true });
        if (hovered.changed) applyHoverMood(hovered.mood);
      }

      if ((match.mode === 'drag' || match.mode === 'edge') && interaction.dizzyStart < 0) {
        const speed = Math.hypot(state.dragVX, state.dragVY) * 60;
        interaction.dragSpeed = speed;
        const pose = dragPose(speed, state.dragVX, state.dragVY, interaction.swayPhase);
        view.squash += pose.squash;
        view.tiltZ += pose.tiltZ + pose.swayZ;
        view.tiltX += pose.tiltX + pose.swayX;
        view.lift = (view.lift ?? 0) + pose.lift;
        view.spread = pose.spread;
        interaction.swayPhase += dt * (2.6 + 6 * dragIntensity(speed));
        if (match.mode === 'edge' && interaction.windowEdge) {
          const peek = edgePeekPose({ edge: interaction.windowEdge, depth: interaction.edgeDepth });
          view.tiltZ += peek.tiltZ;
          view.tiltX += peek.tiltX;
          view.gazeX = clamp(view.gazeX + peek.gazeX, -1.2, 1.2);
          view.gazeY = clamp(view.gazeY + peek.gazeY, -1.2, 1.2);
          view.spread = clamp(view.spread + peek.spread, 0, 1);
          view.lift += peek.lift;
        }
      } else {
        interaction.dragSpeed = state.dragging ? interaction.dragSpeed : 0;
        view.spread = 0;
      }

      // 甩动晕眩：星星眼 + 摆动 + 落地回弹，DIZZY_DURATION_MS 后严格归零
      if (interaction.dizzyStart >= 0) {
        const pose = dizzyPose((elapsed - interaction.dizzyStart) * 1000);
        if (!pose.active) {
          interaction.dizzyStart = -1;
          if (!actionOnce) actor.setFaceOverride?.(null);
          restoreBaseExpression();
        } else {
          view.squash += pose.squash;
          view.tiltZ += pose.tiltZ;
          view.tiltX += pose.tiltX;
          view.lift = (view.lift ?? 0) + pose.lift;
          view.spin = (view.spin ?? 0) + pose.spin;
        }
      }
    }

    actor.update(dt, elapsed, view);
    dust.update(dt, elapsed);
  };

  let ratio = pipeline.pixelRatio();
  const onDprChange = () => {
    const next = pipeline.pixelRatio();
    // 展开/收起只改窗口位置，只有 DPR 变化才重建渲染目标
    if (Math.abs(next - ratio) < 0.01) return;
    ratio = next;
    pipeline.resize();
    dust.setPixelRatio(next);
  };
  window.addEventListener('resize', onDprChange);
  raf = requestAnimationFrame(tick);
  let onVisibility: (() => void) | null = null;

  const handle: MolingHandle = {
    press(clientX: number, clientY: number) {
      state.pressed = true;
      state.shockDir.copy(actor.pick(clientX, clientY));
    },    release() {
      if (!state.pressed) return;
      state.pressed = false;
      const now = performance.now();
      // 双击/快速连点：保留按下回弹，但不重复叠冲击环与墨花，避免出现闪现虚影
      if (now - state.lastReleaseAt < 220) return;
      state.lastReleaseAt = now;
      state.squashVel += reduced ? 1.2 : 2.8;
      state.eyeFlash = reduced ? 0.35 : 1;
      triggerShock(state.shockDir);
      const count = reduced ? 0 : 200;
      dust.burst(state.shockDir, count);
      state.lastBurstAt = now;
      // 点击（不拖）随机播一条短反馈动作；晕眩期间不抢，冷却与防重复由 clickDir 统一管
      if (interactionActive() && !reduced && interaction.dizzyStart < 0) {
        const reaction = clickDir.pick(elapsed * 1000);
        if (reaction) {
          interaction.lastReaction = reaction;
          runAction(reaction, 0, { once: true, priority: 0 }, 'interaction');
        }
      }
    },
    drag(stepX: number, stepY: number, screen?: { x: number; y: number }) {
      if (!state.dragging) {
        state.dragging = true;
        state.pressed = false;
        dragSamples = [];
        dragTravel = { x: 0, y: 0 };
      }
      state.dragVX = state.dragVX * 0.7 + stepX * 0.3;
      state.dragVY = state.dragVY * 0.7 + stepY * 0.3;
      dust.shift(stepX, stepY, actor.worldPerPixel());
      if (!reduced) {
        state.trailAccum += Math.hypot(stepX, stepY);
        let emitted = 0;
        while (state.trailAccum > 12 && emitted < 3) {
          dust.rim(1, stepX, stepY);
          state.trailAccum -= 12;
          emitted += 1;
        }
      }
      // 甩动判定只保留最近 300ms 的位移；有屏幕坐标就用屏幕坐标，多屏也不会错
      dragTravel.x += stepX;
      dragTravel.y += stepY;
      const tMs = elapsed * 1000;
      dragSamples.push({ t: tMs, x: screen?.x ?? dragTravel.x, y: screen?.y ?? dragTravel.y });
      const cutoff = tMs - 300;
      while (dragSamples.length > 2 && dragSamples[0].t < cutoff) dragSamples.shift();
      if (dragSamples.length > 32) dragSamples.splice(0, dragSamples.length - 32);
      updateEdge(screen);
    },
    dragEnd() {
      const wasDragging = state.dragging;
      state.dragging = false;
      if (!wasDragging) return;
      const fling = measureFling(dragSamples, elapsed * 1000);
      state.squashVel += reduced ? 0.9 : 1.7;
      state.tailZVel += clamp(state.dragVX * 0.05, -2, 2);
      state.tailXVel += clamp(-state.dragVY * 0.04, -2, 2);
      if (!reduced) dust.burst(new THREE.Vector3(0, 0, 1), 90);
      state.dragVX = 0;
      state.dragVY = 0;
      state.trailAccum = 0;
      dragSamples = [];
      interaction.windowEdge = null;
      interaction.edgeDepth = 0;
      interaction.dragSpeed = 0;
      // 快速甩动后松手：晕眩 + 星星粒子 + 落地回弹，2 秒内恢复
      if (isFling(fling.speed) && interactionActive()) startDizzy();
    },
    burst(kind: MolingBurst) {
      if (kind === 'close') {
        if (!reduced) dust.implode(260);
        state.eyeFlash = Math.max(state.eyeFlash, 0.5);
        return;
      }
      // open / click：刚点过就不再叠一层
      if (performance.now() - state.lastBurstAt < 240) return;
      if (!reduced) dust.burst(new THREE.Vector3(0, 0, 1), 160);
      triggerShock(new THREE.Vector3(0, 0, 1));
      state.eyeFlash = Math.max(state.eyeFlash, 0.85);
      state.lastBurstAt = performance.now();
    },
    gaze(nx: number, ny: number) {
      state.gazeTargetX = clamp(nx, -1, 1);
      state.gazeTargetY = clamp(ny, -1, 1);
    },
    hover(on: boolean) {
      state.hoverTarget = on ? 1 : 0;
    },
    setExpression(name) {
      lastBaseExpr = name;
      // 一次性动作 / 晕眩 / 悬停情绪期间先记住基础表情，等它们收尾再切回产品状态
      if (actionOnce || interaction.dizzyStart >= 0 || interaction.hoverMood) return;
      actor.setExpression(name);
    },
    play(name, phase, opts) {
      if (!name) {
        actionName = null;
        actionPhase = 0;
        actionOnce = false;
        actionPriority = 0;
        actionSource = 'external';
        actor.setFaceOverride?.(null);
        actor.setExpression(interaction.hoverMood ? HOVER_EXPRESSION[interaction.hoverMood] : lastBaseExpr);
        return;
      }
      runAction(name, phase, opts, 'external');
    },
    talk(on, opts) {
      actor.setTalking?.(on, opts);
    },
    blink() {
      if (interactionActive() && !reducedMotion) actor.blink?.();
    },
    setInteraction(on) {
      interaction.enabled = on;
      try {
        window.localStorage.setItem(INTERACTION_KEY, on ? 'on' : 'off');
      } catch {
        // 存储不可用时只做本次会话的回滚
      }
      if (!on) stopInteraction();
    },
    interactionState(): MolingInteractionState {
      return {
        enabled: interaction.enabled,
        mode: interactionMode(),
        hoverMood: interaction.hoverMood,
        dizzy: interaction.dizzyStart >= 0,
        edge: interaction.windowEdge,
        dragSpeed: Math.round(interaction.dragSpeed),
        lastReaction: interaction.lastReaction
      };
    },
    trigger(kind: MolingInteractionTrigger, options?: MolingTriggerOptions) {
      if (!interactionActive()) return;
      switch (kind) {
        case 'reset':
          stopInteraction();
          return;
        case 'hover': {
          const mood = options?.mood && options.mood in HOVER_EXPRESSION ? options.mood : 'happy';
          state.hoverTarget = 1;
          interaction.hoverHoldUntil = elapsed * 1000 + 60_000;
          applyHoverMood(mood);
          return;
        }
        case 'drag': {
          state.pressed = false;
          state.dragging = true;
          const speed = Math.max(0, options?.speed ?? 1600);
          const dx = options?.dirX ?? 0.7;
          const dy = options?.dirY ?? -0.7;
          state.dragVX = (dx * speed) / 60;
          state.dragVY = (dy * speed) / 60;
          interaction.dragSpeed = speed;
          return;
        }
        case 'edge': {
          state.pressed = false;
          state.dragging = true;
          interaction.windowEdge = options?.edge ?? 'left';
          interaction.edgeDepth = clamp(options?.depth ?? 0.9, 0, 1);
          return;
        }
        case 'fling': {
          if (!startDizzy()) return;
          // 允许直接抓 0..2000ms 中任意一帧
          interaction.dizzyStart = elapsed - clamp(options?.elapsedMs ?? 0, 0, 1999) / 1000;
          return;
        }
        case 'click': {
          const reaction = (options?.reaction as MolingAction | undefined) ?? clickDir.pick(elapsed * 1000) ?? 'hop';
          if (!ACTIONS[reaction]) return;
          interaction.lastReaction = reaction;
          runAction(reaction, 0, { once: true, priority: 0 }, 'interaction');
          return;
        }
      }
    },
    ready() {
      return actor.ready || Promise.resolve();
    },
    stats() {
      let calls = 0;
      let triangles = 0;
      pipeline.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        let visible = true;
        let p: THREE.Object3D | null = mesh;
        while (p && p !== pipeline.scene) {
          if (!p.visible) visible = false;
          p = p.parent;
        }
        if (!visible) return;
        calls += 1;
        const g = mesh.geometry;
        const count = g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0;
        triangles += count / 3;
      });
      return { calls, triangles: Math.round(triangles) };
    },
    seamDebug() {
      return actor.seamDebug ? actor.seamDebug() : null;
    },
    setRenderMode(mode) {
      actor.setRenderMode?.(mode);
    },
    setEffects(on) {
      actor.setEffects?.(on);
    },
    setTextures(on) {
      actor.setTextures?.(on);
    },
    setEyeLevel(level) {
      actor.setEyeLevel?.(level);
    },
    eyeLevel() {
      return actor.eyeLevel?.() ?? 'A';
    },
    setBodyLevel(level) {
      actor.setBodyLevel?.(level);
    },
    bodyLevel() {
      return actor.bodyLevel?.() ?? 'B';
    },
    setEyeProcedural(on) {
      actor.setEyeProcedural?.(on);
    },
    eyeProcedural() {
      return actor.eyeProcedural?.() ?? false;
    },
    textureInfo() {
      return actor.textureInfo?.() ?? { albedo: 'none', ao: false, on: false };
    },
    renderMode() {
      return actor.renderMode?.() ?? 'legacy';
    },
    orbit(yawDeg, pitchDeg) {
      actor.setOrbit?.(yawDeg, pitchDeg);
    },
    snapshot() {
      pipeline.render();
      return pipeline.snapshot();
    },
    measure(frames = 24) {
      const gl = pipeline.renderer.getContext();
      // 读回 1 像素强制把队列跑完，否则量到的只是提交时间（软件光栅下会严重偏小）
      const probe = new Uint8Array(4);
      const samples: number[] = [];
      for (let i = 0; i < frames; i += 1) {
        const t0 = performance.now();
        pipeline.render();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe);
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const info = pipeline.profile();
      return {
        gpuMs: samples[Math.floor(samples.length / 2)] ?? 0,
        calls: info.calls,
        triangles: info.triangles,
        frames,
        drawSize: pipeline.drawSize()
      };
    },
    motion(on: boolean) {
      reducedMotion = !on;
      view.reduced = reducedMotion;
    },
    pause(value: boolean) {
      if (value) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else if (!raf && !disposed) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    },
    step(dtMs: number) {
      if (disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000));
      elapsed += dt;
      update(dt);
      pipeline.render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onDprChange);
      if (onVisibility) document.removeEventListener('visibilitychange', onVisibility);
      dust.dispose();
      actor.dispose();
      pipeline.dispose();
      canvas.remove();
    }
  };

  // 页面不可见时只暂停时钟，不销毁 renderer/scene/贴图；恢复时只重置 last，时间轴不跳变
  onVisibility = () => handle.pause(document.hidden);
  document.addEventListener('visibilitychange', onVisibility);
  if (document.hidden) handle.pause(true);

  // 录制/自检控制柄：截图与视频脚本直接驱动点击、拖动反馈。
  // 页面是本地 overlay，不承载外部内容，常驻暴露无安全影响。
  (window as unknown as { __moling?: MolingHandle }).__moling = handle;

  return handle;
}

function spring(value: number, target: number, vel: number, stiffness: number, damping: number, dt: number): [number, number] {
  const nextVel = vel + ((target - value) * stiffness - vel * damping) * dt;
  return [value + nextVel * dt, nextVel];
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
