/**
 * Web 版的桌宠台：桌面端桌宠住在独立置顶窗里，浏览器没有第二个窗口，
 * 所以用右下角一块常驻玻璃台承载同一套形象：
 * - 主形象 = StudyMate 3D 时，墨墨（GLB）或星球（程序化球体）由 moling 渲染；
 * - 主形象 = 经典形象时，用与桌面端同一套皮肤资源（flat / 伪 3D 分层）渲染。
 * 形象、皮肤、呈现方式都跟随快照，切换即时生效，刷新后按本地存储恢复。
 */
import { useEffect, useRef, useState } from 'react';
import type { MolingHandle } from '@renderer/moling';
import { resolveSkin } from '@renderer/pet-skins';
import brandUrl from '@resources/brand/capture-light-256.png';
import { watchSnapshot } from './live';

type Theme = 'moon' | 'pond';
type Avatar = 'momo' | 'planet';
const ACTIONS = ['hello', 'hop', 'think', 'cheer', 'pat'] as const;

export function MomoDock() {
  const stageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<MolingHandle | null>(null);
  const [theme, setTheme] = useState<Theme>('moon');
  const [avatar, setAvatar] = useState<Avatar>('momo');
  const [appearance, setAppearance] = useState<'frog' | 'moling'>('moling');
  const [skinId, setSkinId] = useState<string>('momo-ring');
  const [imageStyle, setImageStyle] = useState<'flat' | 'pseudo3d'>('pseudo3d');
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<number | null>(null);

  useEffect(
    () =>
      watchSnapshot((snapshot) => {
        setAvatar(snapshot.pet?.molingAvatar === 'planet' ? 'planet' : 'momo');
        setAppearance(snapshot.pet?.appearance === 'frog' ? 'frog' : 'moling');
        if (snapshot.pet?.skin) setSkinId(snapshot.pet.skin);
        if (snapshot.pet?.imageStyle) setImageStyle(snapshot.pet.imageStyle);
      }),
    []
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const settings = await window.cc.uiSettings();
        if (alive) setTheme(settings?.backgroundTheme === 'lotus' ? 'pond' : 'moon');
      } catch {
        /* 默认月夜 */
      }
    })();
    const onTheme = (event: Event) => {
      const next = (event as CustomEvent).detail;
      setTheme(next === 'lotus' || next === 'pond' ? 'pond' : 'moon');
    };
    window.addEventListener('cc:background-theme', onTheme);
    return () => {
      alive = false;
      window.removeEventListener('cc:background-theme', onTheme);
      if (hintTimer.current) window.clearTimeout(hintTimer.current);
    };
  }, []);

  useEffect(() => {
    if (appearance !== 'moling') {
      setReady(true);
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    let handle: MolingHandle | null = null;
    setReady(false);
    void (async () => {
      const mod = await import('@renderer/moling');
      if (disposed) return;
      // 与桌面端一致：墨墨形象先预加载 GLB，星球是程序化球体不需要
      if (avatar === 'momo') await mod.preloadMomoAssets?.();
      if (disposed) return;
      handle = mod.mountMoling(stage, { theme, avatar });
      handleRef.current = handle;
      handle.setExpression('happy');
      handle.play?.('hello', 0, { once: true });
      setReady(true);
    })();
    return () => {
      disposed = true;
      setReady(false);
      handleRef.current = null;
      handle?.dispose();
    };
  }, [theme, avatar, appearance]);

  const skin = resolveSkin(skinId);
  const petName = appearance === 'frog' ? '经典形象' : avatar === 'planet' ? '星球' : '墨墨';

  function poke() {
    const handle = handleRef.current;
    if (handle) {
      const action = ACTIONS[Math.floor(Math.random() * ACTIONS.length)];
      handle.play?.(action, 0, { once: true });
      handle.talk?.(true, { durationMs: 900 });
      handle.burst('click');
      setHint(
        action === 'hello'
          ? `${petName}：我在，接着讲这一节。`
          : action === 'pat'
            ? `${petName}：摸头收到，继续复习。`
            : action === 'cheer'
              ? `${petName}：这轮干得漂亮。`
              : action === 'hop'
                ? `${petName}：下一步去复习？`
                : `${petName}：先想清楚再开口。`
      );
    } else {
      setHint(`${petName}：${skin.name} · 点一下陪你复习。`);
    }
    if (hintTimer.current) window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => {
      setHint(null);
      handleRef.current?.talk?.(false);
    }, 2200);
  }

  return (
    <div
      className={`momo-dock ${theme === 'pond' ? 'is-pond' : 'is-moon'} ${
        appearance === 'frog' ? 'is-classic' : 'is-moling'
      } ${ready ? 'is-ready' : ''}`}
    >
      {hint ? <div className="momo-dock-hint">{hint}</div> : null}
      <button
        type="button"
        className="momo-dock-stage"
        aria-label={petName}
        title={`点一下${petName}`}
        onClick={poke}
        onPointerEnter={() => handleRef.current?.hover(true)}
        onPointerLeave={() => handleRef.current?.hover(false)}
      >
        {appearance === 'frog' ? (
          <div className="momo-dock-classic" aria-hidden="true">
            {imageStyle === 'flat' ? (
              <img className="momo-dock-classic-flat" src={skin.flat} alt="" draggable={false} />
            ) : (
              <div className="momo-dock-p3d">
                <img className="p3d-layer p3d-shadow" src={skin.layers.shadow} alt="" draggable={false} />
                <img className="p3d-layer p3d-glow" src={skin.layers.glow} alt="" draggable={false} />
                <img className="p3d-layer p3d-dots" src={skin.layers.dots} alt="" draggable={false} />
                <img className="p3d-layer p3d-strokes" src={skin.layers.strokes} alt="" draggable={false} />
                <img className="p3d-layer p3d-stars" src={skin.layers.stars} alt="" draggable={false} />
                <div className="p3d-breathe">
                  <img className="p3d-layer p3d-extrude" src={skin.layers.extrude} alt="" draggable={false} />
                  <img className="p3d-layer p3d-body" src={skin.layers.body} alt="" draggable={false} />
                  <img className="p3d-layer p3d-glint" src={skin.layers.glint} alt="" draggable={false} />
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="momo-dock-fallback" style={{ backgroundImage: `url(${brandUrl})` }} aria-hidden="true" />
            <div className="momo-dock-canvas" ref={stageRef} />
          </>
        )}
      </button>
    </div>
  );
}
