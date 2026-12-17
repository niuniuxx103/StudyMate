import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { CardFx, type FxHandle } from './CardFx';
import { GameCard, poseStyle, type CardPose } from './GameCard';
import { Workbench, type DeskVariant } from './Workbench';
import { useCardGame } from './useCardGame';
import { DUR, EASE, prefersReducedMotion } from './motion';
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
  onPause
}: {
  taskId: number;
  initial: InferBoard;
  onDone: (message: string) => void;
  onPause?: () => void;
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
    hint,
    flash,
    source,
    busy,
    play,
    returnCards,
    useHint,
    openSource,
    closeSource,
    dismissHint,
    dismissOutcome
  } = useCardGame({ taskId, initial, onDone });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fx = useRef<FxHandle | null>(null);
  const ranDeal = useRef(0);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [desk, setDesk] = useState<DeskVariant>(() => {
    try {
      return localStorage.getItem('studymate.cardgame.desk') === 'procedural' ? 'procedural' : 'photo';
    } catch {
      return 'photo';
    }
  });
  const [effects, setEffects] = useState<'full' | 'lite' | 'off'>('full');
  const reduced = useMemo(() => prefersReducedMotion(), []);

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

  const focusIndex = Math.min(Math.max(0, focus), Math.max(0, fanKeys.length - 1));
  const focusKey = fanKeys[focusIndex] || null;

  const metrics = useMemo(() => {
    const w = size.w;
    const h = size.h;
    const scale = Math.max(0.56, Math.min(1.06, Math.min(w / 1120, (h - 150) / 536)));
    const cardW = Math.round(196 * scale);
    const cardH = Math.round(268 * scale);
    const centerX = w / 2;
    const fanTop = h - cardH - Math.round(38 * scale);
    const maxSide = Math.max(1, Math.max(focusIndex, fanKeys.length - 1 - focusIndex));
    const spacing = Math.max(32 * scale, Math.min(cardW * 0.46, (w / 2 - cardW * 0.55) / maxSide));
    const slotGap = cardW * 1.14;
    const slotY = Math.max(64 * scale, Math.min(h * 0.26, fanTop - cardH - 30 * scale));
    return {
      w,
      h,
      scale,
      cardW,
      cardH,
      centerX,
      fanTop,
      spacing,
      slotGap,
      slotY,
      deckX: w - 64 * scale,
      deckY: h - 68 * scale
    };
  }, [size.w, size.h, focusIndex, fanKeys.length]);

  const slotPose = useCallback(
    (index: 0 | 1): CardPose => {
      const dir = index === 0 ? -1 : 1;
      const fuse = phase === 'fusing' || phase === 'success';
      return {
        x: metrics.centerX + (dir * metrics.slotGap) / 2 - metrics.cardW / 2 + (fuse ? -dir * metrics.slotGap * 0.16 : 0),
        y: metrics.slotY,
        rot: fuse ? 0 : dir * 1.6,
        scale: 1,
        z: 380 + index
      };
    },
    [metrics, phase]
  );

  const resultPose = useMemo<CardPose>(
    () => ({
      x: metrics.centerX - metrics.cardW / 2,
      y: metrics.slotY + 4 * metrics.scale,
      rot: 0,
      scale: 1.05,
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
      return {
        x: metrics.centerX + offset * metrics.spacing - metrics.cardW / 2,
        y: metrics.fanTop + Math.min(dist, 6) * 3 * metrics.scale,
        rot: Math.max(-15, Math.min(15, offset * 3.6)),
        scale: Math.max(0.8, 1 - dist * 0.035),
        z: 300 - dist
      };
    },
    [fanKeys, focusIndex, metrics, resultKey, resultPose, slotPose, slots]
  );

  const resultNode = resultKey ? board.nodes.find((node) => node.key === resultKey) || null : null;
  const resultRarity = outcome?.rarity || rarityOf(resultNode);

  /** 发牌：从右下牌堆飞到各自扇形位置；只跑一次，不等常 rAF。 */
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
      const rect = el.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const dx = metrics.deckX - (rect.left - stageRect.left + rect.width / 2);
      const dy = metrics.deckY - (rect.top - stageRect.top + rect.height / 2);
      const animation = el.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px) rotate(-14deg) scale(.6)`,
            opacity: 0.1,
            filter: 'brightness(.4)'
          },
          { transform: 'translate(0, 0) rotate(0deg) scale(1)', opacity: 1, filter: 'brightness(1)' }
        ],
        {
          duration: DUR.deal,
          delay: index * DUR.dealStagger,
          easing: EASE.out,
          fill: 'backwards'
        }
      );
      animations.push(animation);
    });
    return () => animations.forEach((animation) => animation.cancel());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.token, size.w, size.h, reduced]);

  /** 合成成功：金火花 / 炫彩礼花；失败：卡面抖墨。 */
  useEffect(() => {
    if (!successToken) return;
    const target = resultKey ? resultPose : slotPose(0);
    const x = target.x + metrics.cardW / 2;
    const y = target.y + metrics.cardH / 2;
    fx.current?.fire(x, y, resultRarity === 'rainbow' ? 'rainbow' : 'success');
    if (resultRarity === 'rainbow' && !reduced) {
      const timers = [
        setTimeout(() => fx.current?.fire(x, y, 'rainbow'), 260),
        setTimeout(() => fx.current?.fire(metrics.centerX, metrics.slotY + metrics.cardH * 0.4, 'success'), 520)
      ];
      return () => timers.forEach(clearTimeout);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [successToken]);

  useEffect(() => {
    if (phase !== 'fail' || !outcome) return;
    if (reduced) return;
    const centers: { x: number; y: number }[] = [];
    for (const slot of [0, 1] as const) {
      const key = slots[slot];
      if (!key) continue;
      const pose = slotPose(slot);
      centers.push({ x: pose.x + metrics.cardW / 2, y: pose.y + metrics.cardH / 2 });
    }
    if (!centers.length) centers.push({ x: metrics.centerX, y: metrics.slotY + metrics.cardH / 2 });
    for (const point of centers) fx.current?.fire(point.x, point.y, 'ink');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, outcome]);

  const toggleDesk = useCallback(() => {
    setDesk((current) => {
      const next: DeskVariant = current === 'photo' ? 'procedural' : 'photo';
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
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (source.open) closeSource();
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
        void useHint(1);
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
    moveFocus,
    onPause,
    openSource,
    phase,
    play,
    returnCards,
    setFocus,
    slots,
    source.open,
    toggleDesk,
    useHint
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
          '--cg-card-w': `${metrics.cardW}px`,
          '--cg-card-h': `${metrics.cardH}px`,
          '--cg-slot-y': `${metrics.slotY}px`,
          '--cg-table-y': `${metrics.slotY + metrics.cardH / 2}px`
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
            滚轮切换手牌，左键打出两张，落位即合成。目标：合出<span className="cg-hud-goal">炫彩卡</span>。
            <span className="cg-hud-keys">← → 选牌 · Enter 打出 · Esc 收回 · H 提示 · R 原文 · B 台面</span>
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
            <div className="cg-stamina" aria-label={`体力 ${board.stamina}/${board.staminaMax}`}>
              <span className="cg-stamina-label">体力</span>
              <span className="cg-pips is-stamina" aria-hidden>
                {stamina.map((on, index) => (
                  <i key={index} className={on ? 'is-on' : ''} />
                ))}
              </span>
              <b aria-hidden>
                {board.stamina}/{board.staminaMax}
              </b>
              {outcome?.staminaDelta ? (
                <em className={outcome.staminaDelta > 0 ? 'is-up' : 'is-down'} aria-hidden>
                  {outcome.staminaDelta > 0 ? `+${outcome.staminaDelta}` : outcome.staminaDelta}
                </em>
              ) : null}
            </div>
          </div>
          <div className="cg-toolbar">
            <details className="cg-tool is-hint">
              <summary>提示</summary>
              <div className="cg-menu">
                <button type="button" onClick={() => void useHint(1)} disabled={busy}>
                  ① 属性方向 <span>−1 体力</span>
                </button>
                <button type="button" onClick={() => void useHint(2)} disabled={busy}>
                  ② 相邻线索 <span>−2 体力</span>
                </button>
                <button type="button" onClick={() => void useHint(3)} disabled={busy}>
                  ③ 直接给一对 <span>−3 体力</span>
                </button>
              </div>
            </details>
            <button type="button" className="cg-tool" onClick={() => void openSource()}>
              回看原文
            </button>
            <button type="button" className="cg-tool" onClick={toggleDesk} title="切换工作台背景">
              台面 {desk === 'photo' ? 'B' : 'A'}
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
        <p className="cg-empty">这一轮暂时没有可用线索，请稍后重建知识点。</p>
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
              const pose = slotPose(index);
              return (
                <div
                  key={index}
                  className={`cg-slot ${key ? 'is-filled' : ''}`}
                  style={
                    {
                      transform: `translate3d(${pose.x}px, ${pose.y}px, 0)`,
                      width: metrics.cardW,
                      height: metrics.cardH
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
              const isResult = resultKey === node.key;
              const rarity = rarityOf(node);
              return (
                <div
                  key={node.key}
                  className={`cg-card-pos ${inSlot ? 'is-slotted' : ''} ${isResult ? 'is-result-pos' : ''} ${
                    inSlot && phase === 'success' ? 'is-consumed' : ''
                  }`}
                  style={{ ...poseStyle(pose), width: metrics.cardW, height: metrics.cardH }}
                  data-pos-key={node.key}
                >
                  <GameCard
                    node={node}
                    rarity={rarity}
                    focused={focusKey === node.key}
                    disabled={
                      phase === 'dealing' || phase === 'fail' || phase === 'success' || phase === 'done' || phase === 'fusing'
                    }
                    result={isResult}
                    onPlay={play}
                    onFocus={(key) => {
                      const index = fanKeys.indexOf(key);
                      if (index >= 0) setFocus(index);
                    }}
                  />
                </div>
              );
            })}
          </div>

          {phase === 'fusing' || phase === 'success' ? (
            <div
              className={`cg-fusion is-${resultRarity} ${phase === 'success' ? 'is-burst' : ''}`}
              style={
                {
                  left: metrics.centerX,
                  top: metrics.slotY + metrics.cardH * 0.5
                } as CSSProperties
              }
              aria-hidden
            >
              <i className="cg-ring is-outer" />
              <i className="cg-ring is-inner" />
              <i className="cg-beam" />
            </div>
          ) : null}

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
              {resultRarity === 'rainbow' ? <em className="cg-result-final">终局 · 炫彩</em> : null}
            </div>
          ) : null}

          {outcome && outcome.kind !== 'ok' && (phase === 'fail' || phase === 'idle') ? (
            <div className={`cg-reason is-${outcome.tone}`} role="status" aria-live="polite">
              <span className="cg-reason-tag">
                {outcome.tone === 'note'
                  ? '结构问题 · 不耗体力'
                  : outcome.tone === 'warn'
                    ? '判断偏差 · 体力 −1'
                    : '服务中断'}
              </span>
              <span className="cg-reason-text">{outcome.message}</span>
              {outcome.nearMiss ? <span className="cg-reason-near">有一条能接上的组合，换个搭配试试。</span> : null}
              {outcome.refilled ? <span className="cg-reason-refill">体力归零，已自动回到 2 点。</span> : null}
              {phase === 'fail' ? (
                <button type="button" className="cg-reason-close" onClick={dismissOutcome}>
                  收回卡牌
                </button>
              ) : null}
            </div>
          ) : null}

          {resultRarity === 'rainbow' && phase === 'success' ? (
            <div className="cg-celebrate" aria-hidden>
              <i className="cg-rainbow-rays" />
              <span>炫彩合成</span>
            </div>
          ) : null}

          {flash ? (
            <div className="cg-flash" role="status" aria-live="polite">
              {flash}
            </div>
          ) : null}


          {hint ? (
            <div className="cg-hint" role="status" aria-live="polite">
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
