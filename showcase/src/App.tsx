import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { mountMoling, type MolingHandle } from './moling';
import type { MolingExpression } from './moling/types';
import { SpaceBackground } from './space/background';
import {
  drawMotes,
  drawOrbitBack,
  drawOrbitFront,
  drawSand,
  drawScraps,
  drawShock,
  drawStars,
  mulberry32,
  type PetBox
} from './space/fx';
import { DURATIONS, MODULE_LABEL, petAt, sceneAt, type ModuleId, type SceneState } from './timeline';
import { Panel } from './ui/Panel';
import { NoteWindow } from './ui/NoteWindow';
import { AiWindow } from './ui/AiWindow';

export type StageMode = 'full' | 'transparent' | 'flat';

const DESIGN_W = 1280;
const DESIGN_H = 720;
const ROOT_SCALE = 1.5;
/** 桌宠渲染舞台（设备像素）：球体 585，展示时只做等比缩放，不做放大 */
const PET_STAGE = 900;
const PET_BALL_BACKING = 585;

interface WindowLayout {
  x: number;
  y: number;
  scale: number;
}

const LAYOUT: Record<ModuleId, WindowLayout> = {
  floats: { x: 340, y: 88, scale: 1.4 },
  pet: { x: 340, y: 88, scale: 1.4 },
  hero: { x: 300, y: 96, scale: 1.3 }
};

function seedRandom(seed: number) {
  Math.random = mulberry32(seed);
}

function paintCtx(canvas: HTMLCanvasElement | null, dpr = ROOT_SCALE) {
  if (!canvas) return null;
  const w = Math.round(DESIGN_W * dpr);
  const h = Math.round(DESIGN_H * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function App({
  module,
  mode,
  onModuleChange,
  capture,
  avatar = 'momo',
  initialT = 0
}: {
  module: ModuleId;
  mode: StageMode;
  onModuleChange: (m: ModuleId) => void;
  capture: boolean;
  avatar?: 'planet' | 'momo';
  initialT?: number;
}) {
  const [scene, setScene] = useState<SceneState>(() => sceneAt(module, 0));
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [uiT, setUiT] = useState(initialT);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const starsRef = useRef<HTMLCanvasElement | null>(null);
  const fxBackRef = useRef<HTMLCanvasElement | null>(null);
  const orbitBackRef = useRef<HTMLCanvasElement | null>(null);
  const orbitFrontRef = useRef<HTMLCanvasElement | null>(null);
  const topRef = useRef<HTMLCanvasElement | null>(null);
  const petHolderRef = useRef<HTMLDivElement | null>(null);
  const petStageRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);

  const bgEngine = useRef<SpaceBackground | null>(null);
  const moduleRef = useRef(module);
  const avatarRef = useRef(avatar);
  avatarRef.current = avatar;
  const modeRef = useRef(mode);
  const pet = useRef({
    handle: null as MolingHandle | null,
    t: 0,
    expr: 'idle' as MolingExpression,
    actionKey: '',
    click: 0,
    drag: null as { x: number; y: number } | null,
    cardRect: null as { x: number; y: number; w: number; h: number } | null,
    mounting: false
  });

  moduleRef.current = module;
  modeRef.current = mode;

  /* ---------- 背景引擎：只在“电影感”模式创建 ---------- */
  useEffect(() => {
    if (mode === 'transparent' || mode === 'flat') {
      bgEngine.current?.render({ time: 0, cam: { x: 0, y: 0 }, flash: 0, intensity: 0 });
      return;
    }
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    try {
      bgEngine.current = new SpaceBackground(canvas);
      bgEngine.current.resize(480, 270);
    } catch (error) {
      console.warn('[stage] 背景 WebGL 初始化失败', String(error));
    }
    return () => {
      bgEngine.current = null;
    };
  }, [mode]);

  /* ---------- 桌宠挂载 ---------- */
  const mountPet = useCallback(async () => {
    const stage = petStageRef.current;
    if (!stage || pet.current.mounting) return;
    pet.current.mounting = true;
    try {
      pet.current.handle?.dispose();
      pet.current.handle = null;
      stage.innerHTML = '';
      seedRandom(20261215);
      const handle = mountMoling(stage, { avatar: avatarRef.current, theme: 'moon', form: 'sphere' });
      handle.pause(true);
      await handle.ready?.();
      pet.current.handle = handle;
      pet.current.t = 0;
      pet.current.expr = 'idle';
      pet.current.actionKey = '';
      pet.current.click = 0;
      pet.current.drag = null;
    } finally {
      pet.current.mounting = false;
    }
  }, []);

  useEffect(() => {
    void mountPet().then(() => {
      setReady(true);
      const start = initialT > 0 ? initialT : 0;
      advancePet(start);
      applyRef.current(start);
      setUiT(start);
    });
    return () => {
      pet.current.handle?.dispose();
      pet.current.handle = null;
    };
    // 模块切换时重挂载，保证每段都从 0 开始积分
  }, [mountPet, module, avatar]);

  /* ---------- 逐帧推进桌宠（确定性：从 0 开始按 60fps 步进） ---------- */
  const advancePet = useCallback((target: number) => {
    const h = pet.current.handle;
    if (!h) return;
    const m = moduleRef.current;
    const STEP = 1000 / 60;
    if (target < pet.current.t - 0.001) {
      // 回退：重挂载后从 0 快进，保证与首次渲染完全一致
      void mountPet().then(() => {
        applyRef.current(target);
      });
      return;
    }
    let guard = 0;
    while (pet.current.t + STEP <= target + 1e-6 && guard < 6000) {
      pet.current.t += STEP;
      applyPetFrame(m, pet.current.t);
      h.step(STEP, false);
      guard += 1;
    }
    // 补齐尾部不足一帧的部分（抓帧按 1/60 对齐时不会触发）
    const rest = target - pet.current.t;
    if (rest > 0.5) {
      pet.current.t = target;
      applyPetFrame(m, target);
      h.step(rest, false);
    }
    if (h.fastForward) h.fastForward(0);
    else h.step(0.001, true);
  }, [mountPet]);

  const applyPetFrame = (m: ModuleId, t: number) => {
    const h = pet.current.handle;
    if (!h) return;
    const f = petAt(m, t);
    if (f.expr !== pet.current.expr) {
      pet.current.expr = f.expr;
      h.setExpression(f.expr);
    }
    if (f.action) {
      if (f.action.key !== pet.current.actionKey) {
        pet.current.actionKey = f.action.key;
        h.play?.(f.action.name, f.action.phase, { once: f.action.once, priority: f.action.priority });
      }
    } else if (pet.current.actionKey) {
      // 一次性动作播完由内部收尾，这里只记录状态
      if (t > 0 && !f.action) pet.current.actionKey = '';
    }
    if (f.click > 0 && pet.current.click === 0) {
      const rect = petStageRef.current?.getBoundingClientRect();
      const cx = rect ? rect.left + rect.width / 2 : 0;
      const cy = rect ? rect.top + rect.height / 2 : 0;
      h.press(cx, cy);
      h.release();
    }
    pet.current.click = f.click;
    if (f.drag) {
      const prev = pet.current.drag;
      const dx = prev ? (f.drag.x - prev.x) * ROOT_SCALE : 0;
      const dy = prev ? (f.drag.y - prev.y) * ROOT_SCALE : 0;
      h.drag(dx, dy);
      pet.current.drag = f.drag;
    } else if (pet.current.drag) {
      pet.current.drag = null;
      h.dragEnd();
    }
  };

  const paintPet = (f: ReturnType<typeof petAt>) => {
    const holder = petHolderRef.current;
    if (!holder) return;
    const scale = (f.ball * ROOT_SCALE) / PET_BALL_BACKING;
    holder.style.opacity = String(f.alpha);
    holder.style.transform = `translate3d(${f.x * ROOT_SCALE - PET_STAGE / 2}px, ${f.y * ROOT_SCALE - PET_STAGE / 2}px, 0) scale(${scale})`;
  };

  /* ---------- 一帧：状态 + 画布 ---------- */
  const apply = useCallback((t: number) => {
    const m = moduleRef.current;
    const s = sceneAt(m, t);
    flushSync(() => {
      setScene(s);
      setUiT(t);
    });

    const f = petAt(m, t);
    paintPet(f);

    // 卡片位置（纸屑从真实 DOM 位置飞出）
    const cardEl = cardRef.current;
    if (cardEl) {
      const r = cardEl.getBoundingClientRect();
      pet.current.cardRect = {
        x: r.left / ROOT_SCALE,
        y: r.top / ROOT_SCALE,
        w: r.width / ROOT_SCALE,
        h: r.height / ROOT_SCALE
      };
    }

    const modeNow = modeRef.current;
    const bg = bgEngine.current;
    if (bg && modeNow === 'full') {
      bg.render({ time: s.bg.time, cam: s.bg.cam, flash: s.bg.flash, intensity: 0.85 + s.bg.reveal * 0.35 });
    }

    const starsCtx = paintCtx(starsRef.current);
    if (starsCtx) drawStars(starsCtx, t, modeNow === 'full' ? 1 : 0);

    const petBox: PetBox = {
      x: f.x,
      y: f.y,
      ball: f.ball,
      rim: f.rim,
      orbit: f.orbit * (modeNow === 'transparent' ? 0.9 : 1),
      orbitPhase: f.orbitPhase
    };

    // 星尘 + 轨道暗层：半分辨率渲染，给软件合成器省 3/4 像素
    const backCtx = paintCtx(fxBackRef.current, 0.75);
    if (backCtx) {
      backCtx.clearRect(0, 0, DESIGN_W, DESIGN_H);
      drawMotes(backCtx, t, modeNow === 'full' ? 1 : 0);
      drawOrbitBack(backCtx, petBox, t, f.alpha * (m === 'floats' ? 0.85 : 1), false);
    }

    const frontCtx = paintCtx(orbitFrontRef.current, 0.75);
    if (frontCtx) drawOrbitFront(frontCtx, petBox, t, f.alpha * (m === 'floats' ? 0.85 : 1));

    const topCtx = paintCtx(topRef.current, 0.75);
    const hasTop =
      (f.shock > 0 && f.shock < 1) ||
      (s.note.deleting && pet.current.cardRect) ||
      (s.panel.closing > 0 && s.panel.closing < 1) ||
      (s.note.closing > 0 && s.note.closing < 1) ||
      (s.ai.closing > 0 && s.ai.closing < 1);
    if (topRef.current) topRef.current.style.display = hasTop ? 'block' : 'none';
    if (topCtx) {
      topCtx.clearRect(0, 0, DESIGN_W, DESIGN_H);
      if (f.shock > 0 && f.shock < 1) drawShock(topCtx, petBox, f.shock, f.alpha);
      if (s.note.deleting && pet.current.cardRect) {
        drawScraps(topCtx, pet.current.cardRect, s.note.deleting.p, 1);
      }
      // 窗口退场：整窗碎散（对应产品 runSandDissolve 语义）
      if (s.panel.closing > 0 && s.panel.closing < 1) drawSand(topCtx, panelRect(m), s.panel.closing, 1);
      if (s.note.closing > 0 && s.note.closing < 1) drawSand(topCtx, winRect(m), s.note.closing, 1);
      if (s.ai.closing > 0 && s.ai.closing < 1) drawSand(topCtx, winRect(m), s.ai.closing, 1);
    }
  }, []);

  const applyRef = useRef(apply);
  applyRef.current = apply;

  /* ---------- 对外 seek 接口 ---------- */
  useEffect(() => {
    const api = {
      module,
      mode,
      duration: DURATIONS[module],
      ready: false,
      seek: (t: number) => {
        advancePet(t);
        applyRef.current(t);
      },
      renderAt: async (t: number) => {
        advancePet(t);
        applyRef.current(t);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      },
      setModule: (next: ModuleId) => onModuleChange(next),
      setMode: (next: StageMode) => {
        modeRef.current = next;
      }
    };
    (window as unknown as { __stage: typeof api }).__stage = api;
  }, [advancePet, module, mode, onModuleChange]);

  useEffect(() => {
    (window as unknown as { __stageReady?: boolean }).__stageReady = ready;
  }, [ready]);

  /* ---------- 预览播放 ---------- */
  useEffect(() => {
    if (capture || !playing || !ready) return;
    let raf = 0;
    let last = performance.now();
    let t = uiT;
    const loop = (now: number) => {
      const dt = now - last;
      last = now;
      t = (t + dt) % DURATIONS[module];
      advancePet(t);
      applyRef.current(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capture, playing, ready, module]);

  // 透明通道版：整页透明，方便直接叠到宣传片时间线上
  useEffect(() => {
    const bg = mode === 'transparent' ? 'transparent' : '#05080c';
    document.documentElement.style.background = bg;
    document.body.style.background = bg;
  }, [mode]);

  const layout = LAYOUT[module];
  const winStyle: React.CSSProperties = useMemo(
    () => ({
      position: 'absolute',
      left: 0,
      top: 0,
      width: 336,
      height: 400,
      transformOrigin: '0 0',
      transform: `translate(${layout.x}px, ${layout.y}px) scale(${layout.scale})`
    }),
    [layout]
  );

  const panelStyle: React.CSSProperties = {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 550,
    height: 448,
    transformOrigin: '0 0',
    transform: `translate(${layout.x - 190 * layout.scale}px, ${layout.y - 24 * layout.scale}px) scale(${layout.scale})`,
    filter: 'drop-shadow(0 26px 50px rgba(0, 0, 0, 0.55))'
  };

  return (
    <div className={`stage mode-${mode}`} ref={stageRef}>
      <canvas ref={bgCanvasRef} className="bg-canvas" />
      {mode === 'flat' ? <div className="flat-bg" /> : null}
      <canvas ref={starsRef} className="fx stars" />
      <canvas ref={fxBackRef} className="fx fx-back" />
      <canvas ref={orbitBackRef} className="fx orbit-back" />
      <div className="pet-holder" ref={petHolderRef}>
        <div className="moling-stage" ref={petStageRef} />
      </div>
      <canvas ref={orbitFrontRef} className="fx orbit-front" />

      <div className="ui">
        <div style={panelStyle}>
          <Panel state={scene.panel} />
        </div>
        <div className="win" style={winStyle}>
          <NoteWindow state={scene.note} firstCardRef={cardRef} />
        </div>
        <div className="win" style={winStyle}>
          <AiWindow state={scene.ai} t={scene.t} />
        </div>

        <div className="caption" style={{ opacity: scene.caption?.alpha ?? 0 }}>
          {scene.caption ? (
            <>
              <div className="caption-kicker">{scene.caption.kicker}</div>
              <div className="caption-sub">{scene.caption.sub}</div>
            </>
          ) : null}
        </div>

        <div className="brand-mark">
          <span className="brand-dot" />
          StudyMate · 墨墨
        </div>

        <div className="lockup" style={{ opacity: scene.title * (module === 'hero' && scene.t > 30000 ? 1 : 0) }}>
          <div className="lockup-main">StudyMate</div>
          <div className="lockup-sub">网课智能伴学 · 数据只留在本机</div>
        </div>
      </div>

      <canvas ref={topRef} className="fx top" />
      <div className="grade" />
      {mode === 'transparent' ? null : <div className="grain" />}

      {capture ? null : (
        <div className="hud">
          <div className="hud-row">
            {(['floats', 'pet', 'hero'] as ModuleId[]).map((id) => (
              <button
                key={id}
                className={`hud-btn ${module === id ? 'is-on' : ''}`}
                onClick={() => {
                  setPlaying(false);
                  onModuleChange(id);
                }}
              >
                {MODULE_LABEL[id]}
              </button>
            ))}
            <button className="hud-btn is-play" onClick={() => setPlaying((v) => !v)}>
              {playing ? '暂停' : '播放'}
            </button>
            <span className="hud-time">
              {(uiT / 1000).toFixed(2)}s / {(DURATIONS[module] / 1000).toFixed(0)}s
            </span>
          </div>
          <input
            className="hud-scrub"
            type="range"
            min={0}
            max={DURATIONS[module]}
            step={1000 / 60}
            value={Math.round(scene.t)}
            onChange={(event) => {
              setPlaying(false);
              const t = Number(event.target.value);
              advancePet(t);
              applyRef.current(t);
            }}
          />
        </div>
      )}
    </div>
  );
}

function winRect(m: ModuleId) {
  const l = LAYOUT[m];
  return { x: l.x, y: l.y, w: 336 * l.scale, h: 400 * l.scale };
}

function panelRect(m: ModuleId) {
  const l = LAYOUT[m];
  return { x: l.x, y: l.y, w: 336 * l.scale, h: 400 * l.scale };
}
