import * as THREE from 'three';
import { createActor, type ActorView, type MolingActor } from './actor';
import { createMomoActor } from './momo-actor';
export { preloadMomoAssets } from './momo-actor';
import { createDust, type DustSystem } from './particles';
import { ACTIONS, sampleAction, type MolingAction } from './momo-actions';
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
  MolingLook,
  MolingTheme
} from './types';

export type { MolingAvatar, MolingFit, MolingForm, MolingHandle, MolingLook, MolingTheme } from './types';
export type { MolingAction } from './momo-actions';

const SHOCK_DURATION = 0.42;

/** 墨墨着色开关的持久化键：当前构建默认启用 v2，本地写成 legacy 可退回旧版 */
const RENDER_MODE_KEY = 'studymate.momo.renderMode';

function resolveRenderMode(explicit?: 'legacy' | 'v2'): 'legacy' | 'v2' {
  if (explicit) return explicit;
  try {
    return window.localStorage.getItem(RENDER_MODE_KEY) === 'legacy' ? 'legacy' : 'v2';
  } catch {
    // 隐私模式/禁用存储时按默认走，绝不因为读设置失败改变外观
    return 'v2';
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
            options.useTextures ?? true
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
          actor.setFaceOverride?.(null);
          actor.setExpression(lastBaseExpr);
        }
      }
    } else {
      actionAmount = Math.min(1, actionAmount + dt * 6);
      view.lift = 0;
      view.spin = 0;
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
    },
    drag(stepX: number, stepY: number) {
      if (!state.dragging) {
        state.dragging = true;
        state.pressed = false;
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
    },
    dragEnd() {
      const wasDragging = state.dragging;
      state.dragging = false;
      if (!wasDragging) return;
      state.squashVel += reduced ? 0.9 : 1.7;
      state.tailZVel += clamp(state.dragVX * 0.05, -2, 2);
      state.tailXVel += clamp(-state.dragVY * 0.04, -2, 2);
      if (!reduced) dust.burst(new THREE.Vector3(0, 0, 1), 90);
      state.dragVX = 0;
      state.dragVY = 0;
      state.trailAccum = 0;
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
      // 一次性动作播放期间先记住基础表情，等动作收尾再切，避免动作里的表情被 2s 轮询打断
      if (actionOnce) return;
      actor.setExpression(name);
    },
    play(name, phase, opts) {
      if (!name) {
        actionName = null;
        actionPhase = 0;
        actionOnce = false;
        actionPriority = 0;
        actor.setFaceOverride?.(null);
        actor.setExpression(lastBaseExpr);
        return;
      }
      const prio = opts?.priority ?? 0;
      // 高优先级的一次性动作还没播完时，低优先级的动作（比如悬停抚摸）让位
      if (actionName && actionOnce && actionPriority > prio) return;
      actionName = name;
      actionPhase = phase ?? 0;
      actionOnce = Boolean(opts?.once);
      actionPriority = prio;
      const spec = ACTIONS[name];
      if (spec) {
        actor.setExpression(spec.expression);
        if (spec.faceKey || typeof spec.mouthTile === 'number') {
          actor.setFaceOverride?.({ faceKey: spec.faceKey, mouthTile: spec.mouthTile });
        } else {
          actor.setFaceOverride?.(null);
        }
      }
    },
    talk(on, opts) {
      actor.setTalking?.(on, opts);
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
