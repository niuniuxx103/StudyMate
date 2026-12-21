import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { CardFx, type FxHandle } from './CardFx';
import { GameCard, poseStyle, type CardPose } from './GameCard';
import { Workbench, type DeskVariant } from './Workbench';
import { useCardGame } from './useCardGame';
import { INTRO_KEY, IntroSheet } from './Intro';
import { DUR, prefersReducedMotion } from './motion';
import { RARITY_META, nodeTitle, rarityOf } from './meta';
import type { InferBoard } from '../inference/types';

type Size = { w: number; h: number };

/**
 * 线索合成台（卡牌版）：扇形手牌 + 滚轮切换 + 两张落位合成。
 * 判定、体力、配方 DAG 仍在 core；这里只负责表现与操作。
 */
export function CardGameStage({
  taskId,
  initial,
  onDone,
  onPause,
  onExit,
  intro = true
}: {
  taskId: number;
  initial: InferBoard;
  onDone: (message: string) => void;
  onPause?: () => void;
  onExit?: () => void;
  intro?: boolean;
}) {
  const {
    board,
    hand,
    fanKeys,
    undealt,
    slots,
    phase,
    outcome,
    resultKey,
    successToken,
    focus,
    setFocus,
    deal,
    roundEnd,
    loadingNext,
    hint,
    flash,
    source,
    busy,
    play,
    returnCards,
    withdraw,
    startNext,
    restart,
    finishTask,
    discard,
    useHint,
    openSource,
    closeSource,
    dismissHint
  } = useCardGame({ taskId, initial, onDone });

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [tuningDismissed, setTuningDismissed] = useState(false);
  const [hintMenuOpen, setHintMenuOpen] = useState(false);
  const hintMenuRef = useRef<HTMLDivElement | null>(null);
  const prevStamina = useRef(board.stamina);
  const [fillToken, setFillToken] = useState(0);
  const [introOpen, setIntroOpen] = useState(() => {
    if (!intro) return false;
    try {
      return localStorage.getItem(INTRO_KEY) !== 'seen';
    } catch {
      return true;
    }
  });
  const markIntroSeen = () => {
    setIntroOpen(false);
    try {
      localStorage.setItem(INTRO_KEY, 'seen');
    } catch {
      // 隐私模式写不进去也不影响本局，下一次还会再出一次说明。
    }
  };

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fx = useRef<FxHandle | null>(null);
  const ranDeal = useRef(0);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [desk, setDesk] = useState<DeskVariant>(() => {
    try {
      const stored = localStorage.getItem('studymate.cardgame.desk');
      if (stored === 'stone' || stored === 'photo') return 'stone';
      if (stored === 'wood' || stored === 'procedural') return 'wood';
      return 'wood';
    } catch {
      return 'wood';
    }
  });
  const [effects, setEffects] = useState<'full' | 'lite' | 'off'>('full');
  const reduced = useMemo(() => prefersReducedMotion(), []);

  /** 体力回复（合成成功 / 重开本轮）时给能量槽一次自下而上的填充动画；扣减仍由 data-delta 驱动。 */
  useEffect(() => {
    if (board.stamina > prevStamina.current) setFillToken((value) => value + 1);
    prevStamina.current = board.stamina;
  }, [board.stamina]);

  const brokenKey = useMemo(() => {
    const inHand = board.nodes.find((node) => node.broken && hand.includes(node.key));
    return inHand?.key || null;
  }, [board.nodes, hand]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    void window.cc
      .uiSettings()
      .then((value) => {
        if (!alive) return;
        const mode = value?.pondMode;
        if (mode === 'lite' || mode === 'off') setEffects(mode);
      })
      .catch(() => {});
    const onEffects = (event: Event) => {
      const mode = (event as CustomEvent).detail;
      if (mode === 'lite' || mode === 'off' || mode === 'full') setEffects(mode);
    };
    window.addEventListener('cc:background-effects', onEffects);
    return () => {
      alive = false;
      window.removeEventListener('cc:background-effects', onEffects);
    };
  }, []);

  const handleCardClick = useCallback(
    (key: string) => {
      if (slots[0] === key || slots[1] === key) withdraw(key);
      else play(key);
    },
    [play, slots, withdraw]
  );

  const focusIndex = Math.min(Math.max(0, focus), Math.max(0, fanKeys.length - 1));
  const focusKey = fanKeys[focusIndex] || null;

  const metrics = useMemo(() => {
    const w = size.w;
    const h = size.h;
    // 卡牌元素始终是设计稿 300×420，只用 transform 缩放，内部字号与留白才和 v29 一致。
    const handScale = Math.max(0.52, Math.min(1, (h - 178) / 772.8, (w - 80) / 1400));
    const cardW = 300;
    const cardH = 420;
    const viewW = cardW * handScale;
    const viewH = cardH * handScale;
    // 槽位单独缩一档：落位与合成只需要看清箔面与金线，信息仍由手牌承担。
    const slotK = 0.84;
    const slotScale = handScale * slotK;
    const slotW = Math.round(cardW * slotScale);
    const slotH = Math.round(cardH * slotScale);
    const centerX = w / 2;
    const fanTop = h - viewH - Math.round(26 * handScale);
    const maxSide = Math.max(1, Math.max(focusIndex, fanKeys.length - 1 - focusIndex));
    // 手牌超过 6 张时，扇形两侧会超出视口；预留旋转外扩（sin15° × 420 ≈ 99px）后收紧间距。
    const spacing = Math.max(
      28 * handScale,
      Math.min(viewW * 0.46, (w / 2 - viewW * 0.55 - 100) / maxSide)
    );
    const slotGap = slotW * 1.16;
    const slotY = Math.max(
      Math.round(140 * handScale),
      Math.min(Math.round(h * 0.2), fanTop - slotH - Math.round(12 * handScale))
    );
    return {
      w,
      h,
      handScale,
      cardW,
      cardH,
      viewW,
      viewH,
      slotK,
      slotScale,
      slotW,
      slotH,
      centerX,
      fanTop,
      spacing,
      slotGap,
      slotY,
      slotX0: centerX - slotGap / 2 - slotW / 2,
      deckX: w - 64 * handScale,
      deckY: h - 68 * handScale
    };
  }, [size.w, size.h, focusIndex, fanKeys.length]);

  /**
   * 卡的 transform-origin 是 50% 88%，缩放后视觉位置会往右下漂。
   * 这里的 x/y 直接按「视觉左上角」反推，元素坐标 = 视觉坐标 − 原点偏移。
   */
  const originShiftY = (scale: number) => (1 - scale) * 420 * 0.88;

  const slotPose = useCallback(
    (index: 0 | 1): CardPose => {
      const dir = index === 0 ? -1 : 1;
      const fuse = phase === 'fusing' || phase === 'success';
      return {
        x:
          metrics.centerX +
          (dir * metrics.slotGap) / 2 -
          metrics.cardW / 2 +
          (fuse ? -dir * metrics.slotGap * 0.16 : 0),
        y: metrics.slotY - Math.round(originShiftY(metrics.slotScale)),
        rot: fuse ? 0 : dir * 1.6,
        scale: metrics.slotScale,
        z: 380 + index
      };
    },
    [metrics, phase]
  );

  const resultPose = useMemo<CardPose>(
    () => ({
      x: metrics.centerX - metrics.cardW / 2,
      y: metrics.slotY - 4 - Math.round(originShiftY(metrics.handScale)),
      rot: 0,
      scale: metrics.handScale,
      z: 430
    }),
    [metrics]
  );

  const poseFor = useCallback(
    (key: string): CardPose | null => {
      if (slots[0] === key) return slotPose(0);
      if (slots[1] === key) return slotPose(1);
      if (resultKey === key) return resultPose;
      const index = fanKeys.indexOf(key);
      if (index < 0) return null;
      const offset = index - focusIndex;
      const dist = Math.abs(offset);
      const scale = metrics.handScale * Math.max(0.87, 1 - dist * 0.03);
      return {
        x: metrics.centerX + offset * metrics.spacing - metrics.cardW / 2,
        y: metrics.fanTop + Math.min(dist, 6) * 3 * metrics.handScale - originShiftY(scale),
        rot: Math.max(-15, Math.min(15, offset * 3.6)),
        scale,
        z: 300 - dist
      };
    },
    [fanKeys, focusIndex, metrics, resultKey, resultPose, slotPose, slots]
  );

  const resultNode = resultKey ? board.nodes.find((node) => node.key === resultKey) || null : null;
  const resultRarity = outcome?.rarity || rarityOf(resultNode);

  /** 结果卡回手牌：叠一次落定投影与扫光，480ms 后自动摘掉，不常驻。 */
  const [returning, setReturning] = useState<string | null>(null);
  const prevResultKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = prevResultKey.current;
    prevResultKey.current = resultKey;
    if (!previous || previous === resultKey) return;
    setReturning(previous);
    const id = setTimeout(() => setReturning(null), 480);
    return () => clearTimeout(id);
  }, [resultKey]);

  /** 发牌：从右下牌堆划弧落桌，带惯性与轻微回弹；接触阴影与位移同一条时间线。 */
  useEffect(() => {
    if (reduced || size.w === 0) return;
    if (ranDeal.current === deal.token) return;
    const stage = stageRef.current;
    if (!stage) return;
    ranDeal.current = deal.token;
    const animations: Animation[] = [];
    deal.keys.forEach((key, index) => {
      const el = stage.querySelector<HTMLElement>(`.cg-card-deal[data-deal-key="${key}"]`);
      if (!el) return;
      // 卡位在 data-phase=dealing 时不做 transition，直接按 pose 反推牌堆位移；
      // 不读 boundingRect，避免量到「从 0 尺寸过渡到扇形」的中间态。
      const pose = poseFor(key);
      if (!pose) return;
      const centerX = pose.x + metrics.cardW / 2;
      const centerY = pose.y + metrics.cardH * 0.88 - metrics.cardH * 0.38 * pose.scale;
      const dx = (metrics.deckX - centerX) / pose.scale;
      const dy = (metrics.deckY - centerY) / pose.scale;
      const delay = index * DUR.dealStagger;
      const card = el.querySelector<HTMLElement>('.cg-card');
      // 弧线：中段向左上方鼓出，再落到扇位；末段 7px 过冲后回弹。
      const arcX = dx * 0.22 - 26 / pose.scale;
      const arcY = dy * 0.16 - 30 / pose.scale;
      const animation = el.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px) rotate(-17deg) scale(.58)`,
            opacity: 0.34,
            filter: 'brightness(.62)',
            offset: 0,
            easing: 'cubic-bezier(.16,.72,.36,1)'
          },
          {
            transform: `translate(${dx * 0.62 + arcX}px, ${dy * 0.5 + arcY}px) rotate(7deg) scale(.87)`,
            opacity: 0.88,
            filter: 'brightness(.9)',
            offset: 0.54,
            easing: 'cubic-bezier(.3,.72,.3,1)'
          },
          {
            transform: `translate(${dx * 0.07}px, ${dy * 0.05 + 7 / pose.scale}px) rotate(-3deg) scale(1.014)`,
            opacity: 1,
            filter: 'brightness(1)',
            offset: 0.84,
            easing: 'cubic-bezier(.2,.9,.4,1)'
          },
          {
            transform: 'translate(0, 0) rotate(0deg) scale(1)',
            opacity: 1,
            filter: 'brightness(1)',
            offset: 1
          }
        ],
        {
          duration: DUR.deal,
          delay,
          easing: 'linear',
          fill: 'backwards'
        }
      );
      animations.push(animation);
      if (card) {
        // 悬空时接触阴影收紧，落桌那一下压深再回到常驻投影。
        animations.push(
          card.animate(
            [
              {
                boxShadow: '0 2px 4px -1px rgba(26,13,3,.34), 0 0 0 1px rgba(58,37,14,.42)',
                offset: 0
              },
              {
                boxShadow: '5px 16px 26px -10px rgba(26,13,3,.46), 0 0 0 1px rgba(58,37,14,.46)',
                offset: 0.56
              },
              {
                boxShadow: '3px 6px 11px -2px rgba(26,13,3,.58), 0 0 0 1px rgba(58,37,14,.5)',
                offset: 0.85
              },
              {
                boxShadow:
                  '6px 10px 18px -3px rgba(26,13,3,.6), -6px 8px 15px -7px rgba(26,13,3,.45), 2px 3px 6px rgba(26,13,3,.38), 0 0 0 1px rgba(58,37,14,.5)',
                offset: 1
              }
            ],
            {
              duration: DUR.deal,
              delay,
              easing: 'cubic-bezier(.2,.8,.2,1)',
              fill: 'backwards'
            }
          )
        );
      }
    });
    return () => animations.forEach((animation) => animation.cancel());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.token, size.w, size.h, reduced]);

  /** 合成成功只放一次纸屑 + 金箔；失败完全交给卡面墨迹与下沉。 */
  useEffect(() => {
    if (!successToken) return;
    const target = resultKey ? resultPose : slotPose(0);
    const x = target.x + metrics.cardW / 2;
    const y = target.y + originShiftY(target.scale) + (metrics.cardH * target.scale) / 2;
    fx.current?.fire(x, y, resultRarity === 'rainbow' ? 'rainbow' : 'success');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [successToken]);

  const toggleDesk = useCallback(() => {
    setDesk((current) => {
      const next: DeskVariant = current === 'wood' ? 'stone' : 'wood';
      try {
        localStorage.setItem('studymate.cardgame.desk', next);
      } catch {
        /* 本地存储不可用不影响游戏 */
      }
      return next;
    });
  }, []);

  const moveFocus = useCallback(
    (delta: number, focusDom: boolean) => {
      const next = Math.min(Math.max(0, focusIndex + delta), Math.max(0, fanKeys.length - 1));
      setFocus(next);
      if (focusDom) {
        const key = fanKeys[next];
        if (key) {
          stageRef.current
            ?.querySelector<HTMLElement>(`.cg-card[data-card-key="${key}"]`)
            ?.focus({ preventScroll: true });
        }
      }
    },
    [fanKeys, focusIndex, setFocus]
  );

  useEffect(() => {
    if (!hintMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (hintMenuRef.current?.contains(event.target as Node)) return;
      setHintMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [hintMenuOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (hintMenuOpen) setHintMenuOpen(false);
        else if (source.open) closeSource();
        else if (hint) dismissHint();
        else if (slots[0] || slots[1]) returnCards();
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        moveFocus(event.key === 'ArrowRight' ? 1 : -1, true);
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        setFocus(event.key === 'Home' ? 0 : Math.max(0, fanKeys.length - 1));
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        if (target?.closest?.('.cg-card, .cg-source, .cg-toolbar')) return;
        if (phase === 'idle' || phase === 'placing') {
          event.preventDefault();
          if (focusKey) play(focusKey);
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'h') {
        event.preventDefault();
        setHintMenuOpen((open) => !open);
      } else if (key === 'r') {
        event.preventDefault();
        void openSource();
      } else if (key === 'b') {
        event.preventDefault();
        toggleDesk();
      } else if (key === 'p' && onPause) {
        event.preventDefault();
        onPause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    closeSource,
    dismissHint,
    fanKeys.length,
    focusKey,
    hint,
    hintMenuOpen,
    moveFocus,
    onPause,
    openSource,
    phase,
    play,
    returnCards,
    setFocus,
    slots,
    source.open,
    toggleDesk
  ]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let acc = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if ((event.target as HTMLElement | null)?.closest('.cg-source')) return;
      event.preventDefault();
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      acc += delta;
      if (Math.abs(acc) < 16) return;
      const step = acc > 0 ? 1 : -1;
      acc = 0;
      setFocus(Math.min(Math.max(0, focusIndex + step), Math.max(0, fanKeys.length - 1)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fanKeys.length, focusIndex, setFocus]);

  const empty = board.nodes.length === 0;
  const stamina = Array.from({ length: Math.max(1, board.staminaMax) }, (_, index) => index < board.stamina);

  return (
    <div
      className="cg-stage"
      ref={stageRef}
      data-phase={phase}
      data-effects={effects}
      data-desk={desk}
      style={
        {
          '--cg-slot-h': `${metrics.slotH}px`,
          '--cg-slot-y': `${metrics.slotY}px`,
          '--cg-table-y': `${metrics.slotY + metrics.slotH / 2}px`
        } as CSSProperties
      }
      aria-label="卡牌工坊：线索合成"
    >
      <Workbench variant={desk} />
      <div className="cg-table-emblem" aria-hidden />

      <header className="cg-hud">
        <div className="cg-hud-title">
          <span className="cg-kicker">第 {Math.min(board.roundIndex + 1, board.roundTotal)} / {board.roundTotal} 轮</span>
          <h3>线索合成 · 卡牌工坊</h3>
          <p>
            每轮 10 张普卡（8 张可配 + 2 张干扰），两两同级合成：普→银→金→炫彩。合出
            <span className="cg-hud-goal">炫彩卡</span>即本轮结束；合成成功回复 1 点体力（满体力不再加），
            体力耗尽也会结束本轮。
            <span className="cg-hud-keys">← → 选牌 · Enter 打出 · 点击台面卡牌 / Esc 收回 · H 提示 · R 原文 · B 台面</span>
          </p>
        </div>
        <div className="cg-hud-side">
          <div className="cg-chips">
            <span className="cg-chip" title="本轮主干进度">
              主链 {board.requiredDone}/{board.requiredTotal}
            </span>
            <span className="cg-chip" title="本轮已推出的线索">
              已推出 {board.discovered}/{board.total}
            </span>
            <span className="cg-chip" title="牌堆剩余">
              牌堆 {undealt.length}
            </span>
            <span className="cg-chip" title="当前手牌">
              手牌 {hand.length}
            </span>
            <div
              className="cg-energy"
              data-low={board.stamina <= 2 ? '1' : '0'}
              data-empty={board.stamina <= 0 ? '1' : '0'}
              data-delta={outcome?.staminaDelta ?? 0}
              role="group"
              aria-label={`体力 ${board.stamina} / ${board.staminaMax}`}
            >
              <span className="cg-energy-label">体力</span>
              <span className="cg-energy-track" aria-hidden key={fillToken} data-fill={fillToken}>
                {stamina.map((on, index) => (
                  <i key={index} className={on ? 'is-on' : ''} style={{ '--i': index } as CSSProperties} />
                ))}
              </span>
              <b className="cg-energy-value">
                {board.stamina}
                <em>/{board.staminaMax}</em>
              </b>
              {board.stamina <= 0 ? <span className="cg-energy-zero">耗尽</span> : null}
              {outcome?.staminaDelta ? (
                <em className={outcome.staminaDelta > 0 ? 'cg-energy-delta is-up' : 'cg-energy-delta is-down'} aria-hidden>
                  {outcome.staminaDelta > 0 ? `+${outcome.staminaDelta}` : outcome.staminaDelta}
                </em>
              ) : null}
            </div>
          </div>
          <div className="cg-toolbar">
            <div className="cg-hint-menu" ref={hintMenuRef}>
              <button
                type="button"
                className="cg-tool is-hint"
                aria-haspopup="menu"
                aria-expanded={hintMenuOpen}
                onClick={() => setHintMenuOpen((open) => !open)}
                disabled={busy}
              >
                提示
              </button>
              {hintMenuOpen ? (
                <div className="cg-menu cg-hint-panel" role="menu" aria-label="选择提示类型">
                  <span className="cg-hint-panel-title">用体力换更明确的提示</span>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHintMenuOpen(false);
                      void useHint(1);
                    }}
                    disabled={busy}
                  >
                    <span className="cg-hint-option-head">
                      给我方向 <em>−1 体力</em>
                    </span>
                    <small>告诉我还差几次合成，下一对需要什么等级</small>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHintMenuOpen(false);
                      void useHint(2);
                    }}
                    disabled={busy}
                  >
                    <span className="cg-hint-option-head">
                      点名一张牌 <em>−2 体力</em>
                    </span>
                    <small>指出该从哪张牌入手，再去找和它同节的同级牌</small>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHintMenuOpen(false);
                      void useHint(3);
                    }}
                    disabled={busy}
                  >
                    <span className="cg-hint-option-head">
                      直接给一对 <em>−3 体力</em>
                    </span>
                    <small>直接告诉左槽、右槽各放哪张牌</small>
                  </button>
                </div>
              ) : null}
            </div>
            <button type="button" className="cg-tool" onClick={() => setIntroOpen(true)} title="重看玩法">
              玩法
            </button>
            {brokenKey ? (
              <button
                type="button"
                className="cg-tool is-discard"
                onClick={() => void discard(brokenKey)}
                title="断链卡弃置不消耗体力"
              >
                弃置断链卡
              </button>
            ) : null}
            <button type="button" className="cg-tool" onClick={() => void openSource()}>
              回看原文
            </button>
            <button type="button" className="cg-tool" onClick={toggleDesk} title="切换工作台背景">
              台面 {desk === 'wood' ? 'A' : 'B'}
            </button>
            {onPause ? (
              <button type="button" className="cg-tool" onClick={onPause}>
                暂停
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {empty ? (
        <div className="cg-empty-panel" role="status">
          <p className="cg-empty">这一轮暂时没有可用线索，请稍后重建知识点。</p>
          <div className="cg-empty-actions">
            <button type="button" className="cg-round-primary" onClick={() => void startNext()} disabled={loadingNext}>
              {loadingNext ? '正在取…' : '重新载入'}
            </button>
            {onExit ? (
              <button type="button" className="cg-round-ghost" onClick={onExit}>
                返回复习
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div
            className="cg-deck"
            style={{ transform: `translate(${metrics.deckX - 37}px, ${metrics.deckY - 52}px)` }}
            aria-hidden
          >
            <i />
            <i />
            <i />
            <span className="cg-deck-count">{undealt.length}</span>
          </div>

          <div className="cg-slot-layer" aria-hidden>
            {([0, 1] as const).map((index) => {
              const key = slots[index];
              return (
                <div
                  key={index}
                  className={`cg-slot ${key ? 'is-filled' : ''}`}
                  style={
                    {
                      transform: `translate3d(${
                        index === 0 ? metrics.slotX0 : metrics.centerX + metrics.slotGap / 2 - metrics.slotW / 2
                      }px, ${metrics.slotY}px, 0)`,
                      width: metrics.slotW,
                      height: metrics.slotH
                    } as CSSProperties
                  }
                >
                  <span className="cg-slot-label">{index === 0 ? '左槽 · 先打出一张' : '右槽 · 再打出一张'}</span>
                  <i className="cg-slot-corner is-tl" />
                  <i className="cg-slot-corner is-tr" />
                  <i className="cg-slot-corner is-bl" />
                  <i className="cg-slot-corner is-br" />
                </div>
              );
            })}
          </div>

          <div className="cg-card-layer">
            {board.nodes.map((node) => {
              const pose = poseFor(node.key);
              if (!pose) return null;
              const inSlot = slots[0] === node.key || slots[1] === node.key;
              const slotSide = slots[0] === node.key ? 'is-left' : slots[1] === node.key ? 'is-right' : '';
              const pressed = inSlot && (phase === 'fusing' || phase === 'success');
              const inking = inSlot && phase === 'fail';
              const isResult = resultKey === node.key;
              const rarity = rarityOf(node);
              return (
                <div
                  key={node.key}
                  className={`cg-card-pos ${inSlot ? 'is-slotted' : ''} ${slotSide} ${
                    pressed ? 'is-pressed' : ''
                  } ${inking ? 'is-inking' : ''} ${isResult ? 'is-result-pos' : ''} ${
                    inSlot && phase === 'success' ? 'is-consumed' : ''
                  } ${returning === node.key ? 'is-returning' : ''}`}
                  style={{ ...poseStyle(pose), width: metrics.cardW, height: metrics.cardH }}
                  data-pos-key={node.key}
                  data-scale={pose.scale}
                >
                  <GameCard
                    node={node}
                    rarity={rarity}
                    focused={focusKey === node.key}
                    disabled={
                      phase === 'dealing' ||
                      phase === 'fail' ||
                      phase === 'success' ||
                      phase === 'done' ||
                      phase === 'fusing' ||
                      phase === 'settled' ||
                      phase === 'roundEnd'
                    }
                    result={isResult}
                    slotted={inSlot}
                    round={{ index: board.roundIndex + 1, total: board.roundTotal }}
                    onPlay={handleCardClick}
                    onFocus={(key) => {
                      const index = fanKeys.indexOf(key);
                      if (index >= 0) setFocus(index);
                    }}
                  />
                </div>
              );
            })}
          </div>

          <CardFx ref={fx} reduced={reduced || effects === 'off'} />

          {outcome && outcome.kind === 'ok' && phase === 'success' ? (
            <div className={`cg-result-banner is-${resultRarity}`} role="status">
              <span className="cg-result-ok" aria-hidden>
                ✓ 合成成功
              </span>
              <span className="cg-result-rarity">{RARITY_META[resultRarity].label}卡</span>
              <span className="cg-result-title">
                {resultNode ? nodeTitle(resultNode) : '本轮结论'}
              </span>
              {outcome.staminaDelta && outcome.staminaDelta > 0 ? (
                <em className="cg-result-energy">体力 +{outcome.staminaDelta}</em>
              ) : null}
              {resultRarity === 'rainbow' ? <em className="cg-result-final">终局 · 炫彩</em> : null}
            </div>
          ) : null}

          {outcome && outcome.kind !== 'ok' && (phase === 'fail' || phase === 'idle' || phase === 'settled') ? (
            <div className={`cg-reason is-${outcome.tone}`} role="status" aria-live="polite">
              <span className="cg-reason-tag">
                {outcome.ended
                  ? '体力耗尽 · 本轮结束'
                  : outcome.kind === 'broken'
                    ? '断链 · 不耗体力'
                    : outcome.tone === 'note'
                      ? '结构问题 · 不耗体力'
                      : outcome.tone === 'warn'
                        ? '判断偏差 · 体力 −1'
                        : '服务中断'}
              </span>
              <span className="cg-reason-text">{outcome.message}</span>
              {outcome.nearMiss ? <span className="cg-reason-near">有一条能接上的组合，换个搭配试试。</span> : null}
              {outcome.kind === 'broken' ? (
                <span className="cg-reason-near">点右上角「弃置断链卡」即可免费清掉，不扣体力。</span>
              ) : null}
            </div>
          ) : null}

          {flash ? (
            <div className="cg-flash" role="status" aria-live="polite">
              {flash}
            </div>
          ) : null}


          {hint ? (
            <div className="cg-hint" role="status" aria-live="polite">
              <b>提示</b>
              <span>{hint}</span>
              <button type="button" onClick={dismissHint} aria-label="关闭提示">
                ×
              </button>
            </div>
          ) : null}

          <p className="cg-sr" role="status" aria-live="polite">
            {outcome
              ? outcome.kind === 'ok'
                ? `合成成功，得到${RARITY_META[resultRarity].label}卡${resultNode ? `：${nodeTitle(resultNode)}` : ''}`
                : `合成不成立：${outcome.message}`
              : ''}
          </p>
        </>
      )}

      {roundEnd && (phase === 'roundEnd' || phase === 'done' || phase === 'settled') ? (
        <section
          className={`cg-settle is-${roundEnd.reason} ${roundEnd.final ? 'is-final' : ''}`}
          aria-label="本轮收口"
        >
          <div className="cg-settle-head">
            <span className="cg-settle-kicker">
              {roundEnd.reason === 'stamina'
                ? '体力耗尽 · 本轮结束'
                : roundEnd.final
                  ? '最后一轮 · 炫彩已现'
                  : `第 ${roundEnd.roundIndex + 1} / ${roundEnd.roundTotal} 轮完成`}
            </span>
            <h4>
              {roundEnd.reason === 'stamina'
                ? '这一轮先到这里'
                : roundEnd.final
                  ? '整条结论已经立住'
                  : '这一轮的线索已收束'}
            </h4>
            <p>
              {roundEnd.reason === 'stamina'
                ? '体力已扣到 0，本轮立即结束、不再自动回血。重开本轮会重置牌堆与体力。'
                : roundEnd.final
                  ? '炫彩卡出现，本轮推理完成。四轮复习的线索链已经写入复习记录。'
                  : '本轮的必做配方已全部产出，下一轮会重新发一手 6 张牌。'}
            </p>
          </div>

          <div className="cg-settle-levels">
            {(
              [
                ['silver', '银', '普 + 普'],
                ['gold', '金', '银 + 银'],
                ['rainbow', '炫彩', '金 + 金']
              ] as const
            ).map(([key, label, rule]) => {
              const level = roundEnd[key];
              const pct = level.total ? Math.round((level.done / level.total) * 100) : 0;
              return (
                <div className="cg-settle-level" data-level={key} key={key}>
                  <span className="cg-settle-level-name">
                    {label}
                    <em>{rule}</em>
                  </span>
                  <span className="cg-settle-bar" aria-hidden>
                    <i style={{ width: `${pct}%` }} />
                  </span>
                  <b>
                    {level.done}/{level.total}
                  </b>
                </div>
              );
            })}
          </div>

          <div className="cg-settle-stats">
            <span>
              错误合成 <b>{roundEnd.wrongCount}</b>
            </span>
            <span>
              体力 <b>{roundEnd.stamina}/{roundEnd.staminaMax}</b>
            </span>
            <span>
              已推出 <b>{roundEnd.discovered}/{roundEnd.total}</b>
            </span>
            <span>
              得分 <b>{roundEnd.score ?? '—'}</b>
            </span>
          </div>

          {detailsOpen ? (
            <ul className="cg-settle-cards">
              {roundEnd.cards.length ? (
                roundEnd.cards.map((card) => (
                  <li key={card.key}>
                    <span className="cg-settle-card-key">{card.key}</span>
                    <span>{card.text}</span>
                  </li>
                ))
              ) : (
                <li className="is-muted">本轮还没有产出结论卡。</li>
              )}
            </ul>
          ) : null}

          <div className="cg-settle-actions">
            <button
              type="button"
              className="cg-settle-ghost"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((value) => !value)}
            >
              {detailsOpen ? '收起本轮结果' : '查看本轮结果'}
            </button>
            {roundEnd.reason === 'stamina' ? (
              <button type="button" className="cg-settle-primary" onClick={() => void restart()} disabled={loadingNext}>
                {loadingNext ? '正在重开…' : '重开本轮'}
              </button>
            ) : null}
            {roundEnd.reason === 'round' ? (
              <button type="button" className="cg-settle-primary" onClick={() => void startNext()} disabled={loadingNext}>
                {loadingNext ? '正在起手牌…' : '下一轮'}
              </button>
            ) : null}
            {roundEnd.reason === 'final' || roundEnd.reason === 'stamina' ? (
              <button type="button" className="cg-settle-ghost" onClick={onExit ?? finishTask}>
                返回复习
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {board.tuningNotice && !tuningDismissed ? (
        <div className="cg-tuning" role="status">
          <span>{board.tuningNotice}</span>
          <button type="button" onClick={() => setTuningDismissed(true)} aria-label="关闭提示">
            ×
          </button>
        </div>
      ) : null}

      {introOpen ? <IntroSheet onClose={markIntroSeen} /> : null}

      {source.open ? (
        <aside className="cg-source" aria-label="回看原文">
          <div className="cg-source-head">
            <span>回看原文</span>
            <button type="button" onClick={closeSource} aria-label="关闭原文">
              ×
            </button>
          </div>
          {source.loading ? <p className="cg-source-empty">正在取本节材料…</p> : null}
          {!source.loading && source.data?.derived?.length ? (
            <div className="cg-source-derived">
              <span className="cg-source-sub">已推出的理由</span>
              {source.data.derived.map((item, index) => (
                <p key={index}>
                  <b>{item.text}</b>
                  <em>{item.reason || item.evidence}</em>
                </p>
              ))}
            </div>
          ) : null}
          <pre className="cg-source-body">{source.data?.context || '本节暂无原文材料，可依据知识点继续推理。'}</pre>
        </aside>
      ) : null}
    </div>
  );
}
