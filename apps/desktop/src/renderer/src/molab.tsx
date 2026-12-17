import React, { useEffect, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import './styles/molab.css';
import type { MolingExpression, MolingForm, MolingHandle } from './moling/types';
export type MolingActionName = 'hello' | 'hop' | 'think' | 'nap' | 'cheer' | 'shy' | 'oops' | 'pat';

const FITS: Record<MolingForm, { scale: number; x: number; y: number }> = {
  sphere: { scale: 1, x: 0, y: 0 },
  drop: { scale: 0.82, x: 0, y: 0.014 },
  dropDown: { scale: 0.82, x: 0, y: -0.014 },
  crescent: { scale: 0.85, x: -0.075, y: 0 },
  inkfoot: { scale: 0.9, x: 0, y: 0.05 }
};

const params = new URLSearchParams(location.search);
const form = (params.get('form') as MolingForm) || 'sphere';
const silhouette = params.get('silhouette') === '1';
const expression = (params.get('expression') as string) || 'idle';
const avatar = params.get('avatar') === 'momo' ? 'momo' : 'planet';
const theme = params.get('theme') === 'pond' ? 'pond' : 'moon';
const faceStyle = params.get('face') === 'paper' ? 'paper' : params.get('face') === 'ring' ? 'ring' : 'gold';
const handParam = params.get('hand');
const action = params.get('act');
const actionPhase = Math.min(0.999, Math.max(0, Number(params.get('phase') ?? '0') || 0));
const eyesParam = params.get('eyes');
const mouthParam = params.get('mouth');
const hideBook = params.get('nobook') === '1';
const talkParam = params.get('talk');
const actionOnce = params.get('once') === '1';
const talkText = params.get('text') ?? '你好呀，我是墨墨，今天我们把这一章的重点过一遍。';
const talkMs = Number(params.get('ms') ?? '4200') || 4200;
/** 着色模式：默认 v2（toon）；mode=legacy 回到旧外观（A/B 基准脚本按这个切） */
const renderMode: 'legacy' | 'v2' = params.get('mode') === 'legacy' ? 'legacy' : 'v2';
/** 贴图开关：v2 默认用 2K albedo/AO，tex=0 强制纯程序化（A/B 的「程序化」列与降级预览） */
const useTextures = params.get('tex') !== '0';
/** 基准脚本用：把 117px 球精确渲染到 size 像素（128/256/512） */
const outSize = Number(params.get('size') ?? '0') || 0;
const pixelRatio = outSize > 0 ? outSize / 117 : undefined;
/** 基准脚本用：固定 8 个取景角度（灯光与相机不动，只转模型） */
const yaw = Number(params.get('yaw') ?? '0') || 0;
const pitch = Number(params.get('pitch') ?? '0') || 0;
const clearBg = params.get('bg') === 'clear';
const faceOverride =
  eyesParam || mouthParam || hideBook
    ? {
        faceKey: eyesParam ?? undefined,
        mouthTile: mouthParam === null ? undefined : Number(mouthParam),
        hideBook
      }
    : undefined;
const ACTION_DURATION: Record<string, number> = {
  hello: 2.0,
  hop: 1.15,
  think: 3.0,
  nap: 3.6,
  cheer: 1.5,
  shy: 2.4,
  oops: 1.0,
  pat: 1.8
};
const handStyle = handParam === 'v3' ? 'v3' : handParam === 'v2' ? 'v2' : 'current';
// 只剩线上这一颗模型：历史实验 GLB（v26/v29/v30/v32/v33/m/书候选）已归档到 p3\archive-glb
const glbUrl = undefined;

function Single() {
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    let handle: MolingHandle | null = null;
    void import('./moling')
      .then((mod) => {
        if (disposed) return;
        handle = mod.mountMoling(stage, {
          theme,
          avatar,
          form,
          silhouette,
          fit: FITS[form] || FITS.sphere,
          still: true,
          faceStyle,
          handStyle,
          glbUrl,
          faceOverride,
          renderMode,
          useTextures,
          pixelRatio
        });
        handle.setExpression((expression as MolingExpression) || 'idle');
        if (yaw || pitch) handle.orbit?.(yaw, pitch);
        handle.pause(true);
        for (let i = 0; i < 120; i += 1) handle.step(1000 / 24);
        if (action) {
          handle.play?.(action as MolingActionName, actionPhase, { once: actionOnce });
          // 从 0 推进到目标相位所需帧数，保证动作停在指定姿态
          const frames = Math.round(actionPhase * 24 * ACTION_DURATION[action]!);
          for (let i = 0; i < frames; i += 1) handle.step(1000 / 24);
        }
        if (talkParam) {
          handle.setExpression((expression as MolingExpression) || 'idle');
          handle.talk?.(true, { text: talkText, durationMs: talkMs });
        }
        (window as unknown as { __molabReady?: boolean }).__molabReady = true;
      })
      .catch((error) => {
        console.warn('[molab] 初始化失败', form, error);
      });
    return () => {
      disposed = true;
      handle?.dispose();
      handle = null;
    };
  }, []);

  return (
    <div className="single" style={clearBg ? { background: 'transparent' } : undefined}>
      <div className="stage" ref={stageRef} />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Single />);


