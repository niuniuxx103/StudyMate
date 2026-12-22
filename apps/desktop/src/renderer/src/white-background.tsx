import { useEffect, useState } from 'react';
import { ConstellationField } from './shaders/constellation-field/ConstellationField';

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
 * 基础白主题的全窗口背景层。
 *
 * - 只做装饰：整层 pointer-events:none，不吃点击 / 拖拽 / 滚动；
 * - 视觉基于 ThreeUI ConstellationField 的 Particle Drift 变体（light 模式），
 *   用 multiply 与纸白底融合，保留原始 iframe 渲染器与粒子运动；
 * - 完整档才挂粒子场；精简 / 关闭 / reduced-motion 退回纸白静态底；
 * - 静态态用轻量 CSS 点线纹呼应粒子场，不额外分配 iframe 或动画循环。
 */
export function WhiteBackground({ mode, active = true }: { mode: EffectsMode; active?: boolean }) {
  const reduced = useReducedMotion();
  const animated = mode === 'full' && !reduced;

  return (
    <div className={`white-layer white-layer--${mode} ${animated ? 'is-animated' : 'is-static'}`} aria-hidden="true">
      {animated ? (
        <ConstellationField
          variant="particle-drift"
          paused={!active}
          className="white-layer-drift"
          mode="light"
          speed={0.3}
          size={0.96}
          strokeWidth={0.88}
          length={1}
          density={0.95}
          opacity={0.92}
          saturation={0.82}
          brightness={1.04}
        />
      ) : null}
      <div className="white-layer-veil" />
    </div>
  );
}