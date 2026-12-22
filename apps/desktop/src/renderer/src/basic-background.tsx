import { useEffect, useState } from 'react';
import { LaserCollection } from './shaders/laser/LaserCollection';

type EffectsMode = 'full' | 'lite' | 'off';

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return reduced;
}

/**
 * 基本主题的全窗口背景层。
 *
 * - 只做装饰：整层 pointer-events:none，不吃点击 / 拖拽 / 滚动；
 * - 视觉沿用 ThreeUI 的 matrix-field：石墨灰底、单交点、三条极细光束；
 * - 完整档才挂 WebGL 激光，精简 / 关闭 / reduced-motion 全部退回石墨灰静态底；
 * - 画布自身会跟随 document.hidden 暂停，不参与前台滚动与输入链路。
 */
export function BasicBackground({ mode, active = true }: { mode: EffectsMode; active?: boolean }) {
  const reduced = useReducedMotion();
  const animated = mode === 'full' && !reduced;

  return (
    <div className={`basic-layer basic-layer--${mode} ${animated ? 'is-animated' : 'is-static'}`} aria-hidden="true">
      {animated ? (
        <LaserCollection className="basic-layer-laser" mode="dark" speed={0.6} opacity={0.9} saturation={0} paused={!active} />
      ) : null}
    </div>
  );
}
