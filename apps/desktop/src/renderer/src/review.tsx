import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import feynmanBg from '../../../resources/backgrounds/polar-lights.jpg';
import { readStoredCodeLang, writeStoredCodeLang, type CodeLang } from '@cc/shared/code-lang';
import { Markdown } from './markdown';
import {
  FEYNMAN_EXPRESSIONS,
  FeynmanCharacter,
  FEYNMAN_CANVAS,
  type FeynmanExpression
} from './feynman-character';
import { MindMapView } from './mindmap/MindMapView';
import type { MindMapSource } from './mindmap/types';
import { ParticleEdge } from './particle-edge';
import { CardGameStage } from './review/cardgame/CardGameStage';
import type { InferBoard } from './review/inference/types';
import {
  BugHuntQuestion,
  CaseApplyQuestion,
  CodeClozeQuestion,
  FormulaClozeQuestion,
  StepOrderQuestion,
  type BugHuntPayload,
  type BugHuntValue,
  type CaseApplyPayload,
  type CodeClozePayload,
  type FormulaClozePayload,
  type StepOrderPayload
} from './review/practice/PracticeQuestions';
import type { WeeklyFacts, WeeklyReport } from './env';

/** 复习页：当前月打卡、今日计划、完整计划与 4 轮执行器。 */

type TaskKind = 'inference' | 'mindmap' | 'feynman' | 'exercise' | 'summary';

type ReviewTask = {
  id: number;
  kind: TaskKind;
  label: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped';
  dayKey: string;
};

type ReviewRound = {
  id: number;
  roundNo: number;
  dueDate: string;
  status: 'locked' | 'available' | 'in_progress' | 'completed';
  taskTotal: number;
  taskDone: number;
  score?: number | null;
  tasks: ReviewTask[];
};

type TodayItem = {
  courseId: number;
  title: string;
  kind: 'memory' | 'skill';
  kpCount: number;
  canGenerate: boolean;
  roundId: number;
  roundNo: number;
  dueDate: string;
  overdueDays: number;
  status: string;
  currentTaskId?: number | null;
  taskTotal: number;
  taskDone: number;
  estimatedMin: number;
};

type CalendarDay = {
  day: string;
  checked: boolean;
  backfilled: boolean;
  future: boolean;
  today: boolean;
  missed: boolean;
  beforeStart: boolean;
};

type Calendar = {
  month: string;
  days: CalendarDay[];
  checkedCount: number;
  backfillCount: number;
  streak: { current: number; longest: number };
};

type FullPlan = {
  courseId: number;
  title: string;
  kind: 'memory' | 'skill';
  kpCount: number;
  canGenerate: boolean;
  rounds: ReviewRound[];
};

type Completion = {
  courseId: number;
  title: string;
  completedAt: number;
  lastScore: number | null;
};

type Bootstrap = {
  ok: boolean;
  today: string;
  calendar: Calendar;
  todayPlan: TodayItem[];
  fullPlan: FullPlan[];
  completions: Completion[];
  message?: string;
};

type PracticeAvailability = {
  stepOrder: { available: boolean; candidates: number; reason: string | null; applicable?: boolean };
  codeCloze: { available: boolean; candidates: number; reason: string | null; applicable?: boolean };
  formulaCloze?: { available: boolean; candidates: number; reason: string | null; applicable?: boolean };
  bugHunt?: { available: boolean; candidates: number; reason: string | null; applicable?: boolean };
  caseApply?: { available: boolean; candidates: number; reason: string | null; applicable?: boolean };
};

type Question = {
  id: number;
  type: 'single' | 'multi' | 'fill' | 'short' | 'code';
  subtype?: 'step_order' | 'code_cloze' | 'formula_cloze' | 'bug_hunt' | 'case_apply' | string | null;
  seq: number;
  stem: string;
  options: string[];
  payload?:
    | CodeClozePayload
    | StepOrderPayload
    | FormulaClozePayload
    | BugHuntPayload
    | CaseApplyPayload
    | null;
  codeLang?: string | null;
  answered?: boolean;
  lastCorrect?: boolean | null;
  lastAnswer?: {
    index?: number;
    indexes?: number[];
    text?: string;
    blanks?: string[];
    slots?: string[];
    order?: string[];
    locate?: number;
    value?: string;
    variantIndex?: number;
  } | null;
  lastFeedback?: string | null;
  explanation?: string | null;
};

type Clue = {
  id: number;
  seq: number;
  roundIndex: number;
  text: string;
  kpId: number | null;
  solved: boolean;
};

type ClueChainItem = {
  id: number;
  text: string;
  roundIndex: number;
  chainIndex: number | null;
  seq: number;
};

type FeynmanRefs = {
  gapType?: 'concept' | 'logic' | 'condition' | 'example' | string;
  gap?: string;
  quoted?: string;
  targets?: string[];
  hits?: string[];
  wrap?: boolean;
  focusKpId?: number | null;
  from?: 'opening' | 'followup' | 'wrap';
};

type ChatMessage = {
  id: number;
  role: string;
  content: string;
  refs?: FeynmanRefs | null;
  createdAt?: number;
};

type FeynmanKp = { id: number; title: string; summary: string; points: string[] };
type FeynmanClue = { id: number; text: string; roundIndex: number; chainIndex: number };

type TaskData = {
  ok: boolean;
  message?: string;
  task: ReviewTask;
  round: ReviewRound;
  course: { id: number; title: string; reviewKind: 'memory' | 'skill'; kpCount: number };
  startedAt?: number | null;
  questions?: Question[];
  clues?: Clue[];
  clueTotal?: number;
  clueSolved?: number;
  chain?: ClueChainItem[];
  roundIndex?: number;
  roundTotal?: number;
  roundValid?: number;
  roundSolved?: number;
  rounds?: { roundIndex: number; validTotal: number; validDone: number }[];
  mindmap?: MindMapSource;
  mindmapPath?: string;
  threadId?: number;
  messages?: ChatMessage[];
  maxTurns?: number;
  kps?: FeynmanKp[];
  notesPath?: string | null;
  summary?: { text: string; weak: string[]; rounds: { roundNo: number; status: string; score: number | null }[] };
  /** 线索推理模式：classic 走旧气泡流程，synthesis 走合成台 */
  inferMode?: 'classic' | 'synthesis';
  infer?: InferBoard;
  practice?: PracticeAvailability;
  emptyState?: { code: string; message: string };
};

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const ROUND_STATUS: Record<string, string> = {
  locked: '未开始',
  available: '可复习',
  in_progress: '进行中',
  completed: '已完成'
};

function fmtWhen(seconds: number) {
  const date = new Date(seconds * 1000);
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')}`;
}

function RoundBoxes({ rounds }: { rounds: ReviewRound[] }) {
  return (
    <div className="review-boxes" title="四轮复习进度">
      {[1, 2, 3, 4].map((no) => {
        const round = rounds.find((item) => item.roundNo === no);
        const done = round?.status === 'completed';
        const current = !done && (round?.status === 'available' || round?.status === 'in_progress');
        return (
          <span
            key={no}
            className={`review-box ${done ? 'is-on' : ''} ${current ? 'is-now' : ''}`}
            aria-label={`第 ${no} 轮 ${done ? '已完成' : current ? '进行中' : '未完成'}`}
          >
            {done ? '✓' : no}
          </span>
        );
      })}
    </div>
  );
}

type CheckinSeal = { day: string; backfilled: boolean };

function dayStatus(day: CalendarDay) {
  if (day.checked && day.backfilled) return '已补卡';
  if (day.checked) return '已打卡';
  if (day.missed) return '缺卡';
  if (day.today) return '今天';
  if (day.future) return '尚未到来';
  if (day.beforeStart) return '计划开始前';
  return '这一天没有打卡';
}

function CalendarCard({ calendar, seal }: { calendar: Calendar; seal?: CheckinSeal | null }) {
  // 月历从周一开始；月初补空格。连续打卡在相邻格之间连线。
  const first = calendar.days[0]?.day;
  const leading = first ? (new Date(`${first}T00:00:00`).getDay() + 6) % 7 : 0;
  const cells: Array<{ pad: true } | { pad: false; day: CalendarDay }> = [
    ...Array.from({ length: leading }, () => ({ pad: true as const })),
    ...calendar.days.map((day) => ({ pad: false as const, day }))
  ];
  const [picked, setPicked] = useState<string | null>(null);
  const [hovering, setHovering] = useState<string | null>(null);
  const focusKey = hovering || picked;
  const focusDay = calendar.days.find((day) => day.day === focusKey) || null;
  return (
    <section className="card review-calendar">
      <div className="card-head">
        <h2>{calendar.month} 打卡</h2>
        <span className="badge badge-ok">{calendar.checkedCount} 天</span>
      </div>
      <div className="review-cal-board">
        <div className="review-cal-head">
          {WEEKDAYS.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="review-cal-grid">
          {cells.map((cell, index) => {
            if (cell.pad) return <span key={`pad-${index}`} className="review-day is-empty" />;
            const day = cell.day;
            const col = index % 7;
            const right = col < 6 ? cells[index + 1] : undefined;
            const below = cells[index + 7];
            const linkRight = Boolean(day.checked && right && !right.pad && right.day.checked);
            const linkDown = Boolean(day.checked && below && !below.pad && below.day.checked);
            const bursting = Boolean(seal && seal.day === day.day && day.checked);
            const showSeal = day.checked || day.missed || day.today;
            const status = dayStatus(day);
            return (
              <button
                key={day.day}
                type="button"
                className={[
                  'review-day',
                  day.checked ? 'is-checked' : '',
                  day.backfilled ? 'is-backfill' : '',
                  day.today ? 'is-today' : '',
                  day.missed ? 'is-missed' : '',
                  day.beforeStart ? 'is-before' : '',
                  day.future ? 'is-future' : '',
                  picked === day.day ? 'is-picked' : '',
                  bursting ? (seal?.backfilled ? 'is-mend' : 'is-seal') : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-current={day.today ? 'date' : undefined}
                aria-pressed={picked === day.day}
                aria-label={`${day.day} ${status}`}
                onPointerMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.style.setProperty('--px', `${event.clientX - rect.left}px`);
                  event.currentTarget.style.setProperty('--py', `${event.clientY - rect.top}px`);
                }}
                onPointerEnter={() => setHovering(day.day)}
                onPointerLeave={() => setHovering((current) => (current === day.day ? null : current))}
                onClick={() => setPicked((current) => (current === day.day ? null : day.day))}
              >
                {showSeal ? (
                  <span className="review-day-seal">
                    <span className="review-day-num">{Number(day.day.slice(-2))}</span>
                    {day.backfilled ? <span className="review-day-mark">补</span> : null}
                  </span>
                ) : (
                  <span className="review-day-num">{Number(day.day.slice(-2))}</span>
                )}
                {bursting && !seal?.backfilled ? (
                  <span className="review-day-sparks" aria-hidden="true">
                    {Array.from({ length: 8 }).map((_, spark) => (
                      <i key={spark} />
                    ))}
                  </span>
                ) : null}
                {linkRight ? <span className="review-day-bridge is-right" aria-hidden="true" /> : null}
                {linkDown ? <span className="review-day-bridge is-down" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
        <p className={`review-cal-caption ${focusDay ? 'is-on' : ''}`}>
          {focusDay ? `${focusDay.day} · ${dayStatus(focusDay)}` : '悬停或点一下日期'}
        </p>
      </div>
      <ul className="review-cal-legend">
        <li>
          <i className="is-checked" />
          已打卡
        </li>
        <li>
          <i className="is-backfill" />
          补卡
        </li>
        <li>
          <i className="is-missed" />
          缺卡
        </li>
        <li>
          <i className="is-today" />
          今天
        </li>
      </ul>
      <div className="review-cal-foot">
        <p className="review-cal-streak">
          <strong>{calendar.streak.current}</strong>
          <span>连续天数</span>
        </p>
        <span>本月最长 {calendar.streak.longest} 天</span>
        {calendar.backfillCount > 0 ? <span>含补卡 {calendar.backfillCount} 天</span> : null}
      </div>
    </section>
  );
}

function PlanCard({
  items,
  plans,
  completions,
  onStart,
  busy
}: {
  items: TodayItem[];
  plans: FullPlan[];
  completions: Completion[];
  onStart: (item: TodayItem) => void;
  busy: boolean;
}) {
  const [mode, setMode] = useState<'today' | 'full'>('today');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [remaining, setRemaining] = useState(0);

  // 只统计滚动容器下方还没露出的条目，滚动时实时更新剩余条数。
  function measure() {
    const box = scrollRef.current;
    if (!box) {
      setRemaining(0);
      return;
    }
    const bottom = box.getBoundingClientRect().bottom;
    const rows = box.querySelectorAll<HTMLElement>('.review-plan-row');
    let hidden = 0;
    rows.forEach((row) => {
      if (row.getBoundingClientRect().bottom > bottom + 2) hidden += 1;
    });
    setRemaining(hidden);
  }

  useEffect(() => {
    const id = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, items, plans, completions]);

  return (
    <section className="card review-plan-card">
      <div className="card-head review-plan-head">
        <div>
          <h2>复习计划</h2>
          <p className="muted review-plan-sub">
            {mode === 'today'
              ? '今天到期的课程与轮次，逾期优先；卡片内可滚动查看全部。'
              : '每门课 4 轮，完成一轮勾一个；已完成课程保留在下方。'}
          </p>
        </div>
        <div className="review-mode-switch" role="tablist" aria-label="复习计划视图">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'today'}
            className={mode === 'today' ? 'is-active' : ''}
            onClick={() => setMode('today')}
          >
            今日任务
            <span className="review-mode-count">{items.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'full'}
            className={mode === 'full' ? 'is-active' : ''}
            onClick={() => setMode('full')}
          >
            完整计划
            <span className="review-mode-count">{plans.length + completions.length}</span>
          </button>
        </div>
      </div>

      <div className="review-plan-scroll" ref={scrollRef} onScroll={measure}>
        {mode === 'today' ? (
          items.length === 0 ? (
            <p className="muted review-empty">
              到期任务会按 D+1 / D+3 / D+7 / D+15 自动出现；当天全部任务完成才算打卡。
            </p>
          ) : (
            <div className="review-plan-list">
              {items.map((item) => (
                <div key={`${item.courseId}-${item.roundId}`} className="review-plan-row is-today">
                  <div className="review-plan-main">
                    <div className="review-plan-title">
                      <span className="review-plan-course">{item.title}</span>
                      <span className="badge">{item.kind === 'skill' ? '技能型' : '记忆型'}</span>
                      {item.overdueDays > 0 ? <span className="badge badge-off">逾期 {item.overdueDays} 天</span> : null}
                    </div>
                    <div className="muted">
                      第 {item.roundNo} 轮 · {item.overdueDays > 0 ? `原定 ${item.dueDate}` : item.dueDate} · 约{' '}
                      {item.estimatedMin} 分钟
                    </div>
                  </div>
                  <div className="review-plan-side">
                    <span className="muted">
                      {item.taskTotal ? `${item.taskDone}/${item.taskTotal}` : '未开始'}
                    </span>
                    <button className="btn btn-primary" disabled={busy} onClick={() => onStart(item)}>
                      {item.status === 'in_progress' ? '继续复习' : '开始复习'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : plans.length === 0 && completions.length === 0 ? (
          <p className="muted review-empty">还没有课程进入复习计划。课程生成结构化笔记后会自动进入。</p>
        ) : (
          <div className="review-plan-list">
            {plans.map((plan) => (
              <div key={plan.courseId} className="review-plan-row">
                <div className="review-plan-main">
                  <div className="review-plan-title">
                    <span className="review-plan-course">{plan.title}</span>
                    <span className="badge">{plan.kind === 'skill' ? '技能型' : '记忆型'}</span>
                  </div>
                  <div className="muted">
                    {plan.rounds
                      .map((round) => `${round.roundNo}:${ROUND_STATUS[round.status] || round.status}`)
                      .join(' · ')}
                    {plan.kpCount === 0 ? ' · 知识点不足，出题会降级' : ''}
                  </div>
                </div>
                <div className="review-plan-side">
                  <RoundBoxes rounds={plan.rounds} />
                </div>
              </div>
            ))}
            {completions.map((item) => (
              <div key={`done-${item.courseId}`} className="review-plan-row is-done">
                <div className="review-plan-main">
                  <div className="review-plan-title">
                    <span className="review-plan-course">{item.title}</span>
                    <span className="badge badge-ok">已完成复习</span>
                  </div>
                  <div className="muted">
                    完成于 {fmtWhen(item.completedAt)}
                    {item.lastScore == null ? '' : ` · 平均得分 ${item.lastScore}`} · 笔记与导图已保留
                  </div>
                </div>
                <div className="review-plan-side">
                  <RoundBoxes
                    rounds={[1, 2, 3, 4].map((no) => ({
                      id: no,
                      roundNo: no,
                      dueDate: '',
                      status: 'completed',
                      taskTotal: 0,
                      taskDone: 0,
                      tasks: []
                    }))}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {remaining > 0 ? (
        <button
          type="button"
          className="review-more"
          onClick={() => scrollRef.current?.scrollBy({ top: 280, behavior: 'smooth' })}
        >
          下方还有 {remaining} 条 · 继续滚动
        </button>
      ) : null}
    </section>
  );
}

/* ---------- 线索推理：确定性散点布局 + 粒子气泡 ---------- */

type ClueState = {
  clues: Clue[];
  chain: ClueChainItem[];
  clueTotal: number;
  clueSolved: number;
  roundIndex: number;
  roundTotal: number;
  roundValid: number;
  roundSolved: number;
};

type BubbleLayout = {
  clue: Clue;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** 数值是布局契约：气泡之间至少 18px，外侧安全边距 26/18px，宽 150–420px。 */
const CLUE_SAFE_X = 30;
const CLUE_SAFE_Y = 20;
const CLUE_MIN_GAP = 18;
const CLUE_LINE = 23;
const CLUE_FONT = '500 14.5px "Sitka Display", "Sitka Text", "Noto Serif SC", "Source Han Serif SC", serif';

let clueMeasure: CanvasRenderingContext2D | null = null;

function measureContext() {
  if (!clueMeasure) clueMeasure = document.createElement('canvas').getContext('2d');
  return clueMeasure;
}

function mulberry32(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let next = value;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

function clueStateOf(source: Partial<TaskData>): ClueState {
  return {
    clues: Array.isArray(source.clues) ? source.clues : [],
    chain: Array.isArray(source.chain) ? source.chain : [],
    clueTotal: Number(source.clueTotal) || 0,
    clueSolved: Number(source.clueSolved) || 0,
    roundIndex: Math.max(0, Number(source.roundIndex) || 0),
    roundTotal: Math.max(1, Number(source.roundTotal) || 1),
    roundValid: Number(source.roundValid) || 0,
    roundSolved: Number(source.roundSolved) || 0
  };
}

function bubbleLineCount(text: string, width: number) {
  const ctx = measureContext();
  if (!ctx) return Math.max(1, Math.ceil(String(text).length / 10));
  ctx.font = CLUE_FONT;
  let lines = 1;
  let line = '';
  for (const char of String(text)) {
    if (char === '\n') {
      lines += 1;
      line = '';
      continue;
    }
    const next = line + char;
    if (ctx.measureText(next).width > width && line) {
      lines += 1;
      line = char;
    } else {
      line = next;
    }
  }
  return lines;
}

/** 先按字数估宽，再用 canvas 实测换行数，保证布局高度与真实渲染一致。 */
function bubbleSize(text: string, fieldWidth: number) {
  // 窄窗也要保证三列能并排（三倍宽 + 两道 18px 间距），否则只能重叠。
  const maxWidth = Math.max(
    170,
    Math.min(440, fieldWidth * 0.46, (fieldWidth - CLUE_SAFE_X * 2 - CLUE_MIN_GAP * 2 - 12) / 3)
  );
  // 短句窄、长句宽，避免所有气泡同宽形成网格感；高度交给 canvas 实测换行。
  const desired = 60 + Math.min(String(text).length, 80) * 4.8;
  const w = Math.round(Math.max(170, Math.min(maxWidth, desired)));
  const lines = bubbleLineCount(text, Math.max(80, w - 58));
  return { w, h: Math.max(64, lines * CLUE_LINE + 30) };
}

function rectGap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
  const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
  return dx === 0 && dy === 0 ? 0 : Math.hypot(dx, dy);
}

function minGapOf(rect: { x: number; y: number; w: number; h: number }, placed: BubbleLayout[]) {
  let min = Number.POSITIVE_INFINITY;
  for (const item of placed) min = Math.min(min, rectGap(rect, item));
  return Number.isFinite(min) ? min : 999;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

type SizedClue = { clue: Clue; w: number; h: number };

function placedMinGap(placed: BubbleLayout[]) {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) min = Math.min(min, rectGap(placed[i], placed[j]));
  }
  return Number.isFinite(min) ? min : 999;
}

function insideField(placed: BubbleLayout[], fieldWidth: number, fieldHeight: number) {
  return placed.every(
    (item) =>
      item.x >= CLUE_SAFE_X - 0.5 &&
      item.y >= CLUE_SAFE_Y - 0.5 &&
      item.x + item.w <= fieldWidth - CLUE_SAFE_X + 0.5 &&
      item.y + item.h <= fieldHeight - CLUE_SAFE_Y + 0.5
  );
}

/**
 * 带种子的最佳候选散点：四周随机铺开、避开中心过亮区域、矩形间保留最小间距；
 * 同一 task/轮次/窗口尺寸下坐标完全一致，暂停重进不会跳位。
 */
function scatterClues(items: SizedClue[], fieldWidth: number, fieldHeight: number, rand: () => number): BubbleLayout[] {
  const placed: BubbleLayout[] = [];
  const boundsW = Math.max(1, fieldWidth - CLUE_SAFE_X * 2);
  const boundsH = Math.max(1, fieldHeight - CLUE_SAFE_Y * 2);
  const ordered = [...items].sort((a, b) => b.w * b.h - a.w * a.h);

  for (const item of ordered) {
    let best: { x: number; y: number; score: number } | null = null;
    // 分阶段扫描：先按 18px 间距并避开中心，找不到再逐步放宽，最后只求不叠。
    const phases: [number, number, boolean][] = [
      [260, CLUE_MIN_GAP, true],
      [260, CLUE_MIN_GAP, false],
      [220, 14, false],
      [200, 10, false],
      [200, 0, false]
    ];
    for (const [attempts, wanted, avoidCenter] of phases) {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const x = CLUE_SAFE_X + rand() * Math.max(1, boundsW - item.w);
        const y = CLUE_SAFE_Y + rand() * Math.max(1, boundsH - item.h);
        const gap = minGapOf({ x, y, w: item.w, h: item.h }, placed);
        if (gap < wanted - 0.01) continue;
        const edge = Math.min(
          x - CLUE_SAFE_X,
          fieldWidth - CLUE_SAFE_X - (x + item.w),
          y - CLUE_SAFE_Y,
          fieldHeight - CLUE_SAFE_Y - (y + item.h)
        );
        const nx = (x + item.w / 2 - fieldWidth / 2) / (fieldWidth / 2);
        const ny = (y + item.h / 2 - fieldHeight / 2) / (fieldHeight / 2);
        const radius = Math.min(1, Math.hypot(nx, ny));
        const score =
          (Math.min(gap, 90) / 90) * 1.2 +
          (Math.min(Math.max(edge, 0), 54) / 54) * 0.45 +
          (avoidCenter && radius < 0.26 ? -0.7 : radius * 0.3) +
          rand() * 0.12;
        if (!best || score > best.score) best = { x, y, score };
      }
      if (best) break;
    }
    if (!best) best = { x: CLUE_SAFE_X, y: CLUE_SAFE_Y, score: 0 };
    placed.push({
      clue: item.clue,
      x: best.x,
      y: best.y,
      w: item.w,
      h: item.h
    });
  }

  // 轻量松弛：把仍小于最小间距的一对轻轻推开，边界内收住。
  for (let pass = 0; pass < 8; pass += 1) {
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i];
        const b = placed[j];
        const gap = rectGap(a, b);
        if (gap >= CLUE_MIN_GAP) continue;
        const dx = a.x + a.w / 2 - (b.x + b.w / 2) || rand() - 0.5;
        const dy = a.y + a.h / 2 - (b.y + b.h / 2) || rand() - 0.5;
        const length = Math.hypot(dx, dy) || 1;
        const push = (CLUE_MIN_GAP - gap) / 2 + 0.6;
        a.x = clamp(a.x + (dx / length) * push, CLUE_SAFE_X, fieldWidth - CLUE_SAFE_X - a.w);
        a.y = clamp(a.y + (dy / length) * push, CLUE_SAFE_Y, fieldHeight - CLUE_SAFE_Y - a.h);
        b.x = clamp(b.x - (dx / length) * push, CLUE_SAFE_X, fieldWidth - CLUE_SAFE_X - b.w);
        b.y = clamp(b.y - (dy / length) * push, CLUE_SAFE_Y, fieldHeight - CLUE_SAFE_Y - b.h);
      }
    }
  }
  return placed.map((item) => ({ ...item, x: Math.round(item.x), y: Math.round(item.y) }));
}

/**
 * 兜底排布：按列装箱，列宽随内容变化、列内纵向错落，仍保留 18px 间距。
 * 只在散点算法无法保证零重叠时启用，避免窄窗出现压字。
 */
function shelfClues(items: SizedClue[], fieldWidth: number, fieldHeight: number, seed: number): BubbleLayout[] {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const ordered = [...items].sort((a, b) => b.w * b.h - a.w * a.h);
  const usableW = fieldWidth - CLUE_SAFE_X * 2;
  const shelfGap = CLUE_MIN_GAP + 2;

  for (let columnCount = 3; columnCount >= 1; columnCount -= 1) {
    const columns: SizedClue[][] = Array.from({ length: columnCount }, () => []);
    ordered.forEach((item, index) => columns[index % columnCount].push(item));
    const widths = columns.map((column) => Math.max(0, ...column.map((item) => item.w)));
    const totalWidth = widths.reduce((sum, value) => sum + value, 0) + shelfGap * (columnCount - 1);
    if (totalWidth > usableW) continue;

    const placed: BubbleLayout[] = [];
    let x = CLUE_SAFE_X + Math.max(0, (usableW - totalWidth) / 2);
    for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      let y = CLUE_SAFE_Y + rand() * 6;
      for (const item of columns[columnIndex]) {
        const slack = Math.max(0, widths[columnIndex] - item.w);
        const px = x + (slack ? rand() * slack : 0);
        const py = y + rand() * 5;
        placed.push({
          clue: item.clue,
          x: px,
          y: py,
          w: item.w,
          h: item.h
        });
        y = py + item.h + shelfGap;
      }
      x += widths[columnIndex] + shelfGap;
    }
    if (insideField(placed, fieldWidth, fieldHeight)) {
      return placed.map((item) => ({ ...item, x: Math.round(item.x), y: Math.round(item.y) }));
    }
  }
  return [];
}

function layoutClues(clues: Clue[], fieldWidth: number, fieldHeight: number, seed: number): BubbleLayout[] {
  if (!fieldWidth || !fieldHeight || !clues.length) return [];
  const items = clues.map((clue) => ({ clue, ...bubbleSize(clue.text, fieldWidth) }));
  const scattered = scatterClues(items, fieldWidth, fieldHeight, mulberry32(seed));
  if (placedMinGap(scattered) >= CLUE_MIN_GAP - 0.5 && insideField(scattered, fieldWidth, fieldHeight)) {
    return scattered;
  }
  return shelfClues(items, fieldWidth, fieldHeight, seed);
}

function ClueStage({
  task,
  initial,
  onDone
}: {
  task: ReviewTask;
  initial: TaskData;
  onDone: (message: string) => void;
}) {
  const [state, setState] = useState<ClueState>(() => clueStateOf(initial));
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const [exiting, setExiting] = useState<Set<number>>(() => new Set());
  const [pulse, setPulse] = useState<{ x: number; y: number; key: number } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [fieldSize, setFieldSize] = useState({ w: 0, h: 0 });
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const later = (fn: () => void, delay: number) => {
    const id = setTimeout(fn, delay);
    timers.current.push(id);
    return id;
  };

  useEffect(
    () => () => {
      if (tipTimer.current) clearTimeout(tipTimer.current);
      timers.current.forEach(clearTimeout);
    },
    []
  );

  // 暂停回来或切换步骤后重新拉一次，确保轮次与已成立线索来自数据库而不是旧 props。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await window.cc.reviewTaskGet({ taskId: task.id });
        if (alive && res?.ok) {
          setState(clueStateOf(res));
          setExiting(new Set());
        }
      } catch {
        // 保留 initial，不打断当前画面。
      }
    })();
    return () => {
      alive = false;
    };
  }, [task.id]);

  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    const update = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      setFieldSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const visibleClues = useMemo(
    () => state.clues.filter((clue) => !clue.solved || exiting.has(clue.id)),
    [state.clues, exiting]
  );
  // 布局用整轮线索（含已成立），点掉一条时其余气泡保持原位，不会整盘跳动。
  const layout = useMemo(
    () => layoutClues(state.clues, fieldSize.w, fieldSize.h, task.id * 1009 + state.roundIndex * 733),
    [state.clues, fieldSize.w, fieldSize.h, task.id, state.roundIndex]
  );
  const visibleIds = useMemo(() => new Set(visibleClues.map((clue) => clue.id)), [visibleClues]);
  const visibleLayout = useMemo(() => layout.filter((item) => visibleIds.has(item.clue.id)), [layout, visibleIds]);
  const rectById = useMemo(() => new Map(layout.map((item) => [item.clue.id, item])), [layout]);

  function showTip(text: string) {
    setTip(text);
    if (tipTimer.current) clearTimeout(tipTimer.current);
    tipTimer.current = setTimeout(() => setTip(null), 2800);
  }

  async function pick(clue: Clue) {
    if (busy || clue.solved) return;
    setBusy(true);
    setTip(null);
    if (tipTimer.current) clearTimeout(tipTimer.current);
    try {
      const res = await window.cc.reviewClueSubmit({ clueId: clue.id });
      if (!res?.ok) {
        showTip(res?.message || '线索提交失败');
        return;
      }
      if (!res.isCorrect) {
        showTip(res.hint || '这条线索还差一点，再回原文核对一下。');
        return;
      }
      const rect = rectById.get(clue.id);
      if (rect) setPulse({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, key: Date.now() });
      setExiting((prev) => {
        const next = new Set(prev);
        next.add(clue.id);
        return next;
      });
      setState((prev) => ({
        ...prev,
        clues: prev.clues.map((item) => (item.id === clue.id ? { ...item, solved: true } : item)),
        chain: Array.isArray(res.chain) ? res.chain : prev.chain,
        clueSolved: res.clueSolved == null ? prev.clueSolved : Number(res.clueSolved),
        clueTotal: res.clueTotal == null ? prev.clueTotal : Number(res.clueTotal),
        roundSolved: res.roundSolved == null ? prev.roundSolved : Number(res.roundSolved)
      }));
      if (res.taskCompleted) {
        setFlash('线索链已全部成立');
        later(() => {
          setFlash(null);
          onDone('线索链已全部成立');
        }, 950);
        return;
      }
      if (res.roundAdvanced) {
        setFlash(`第 ${state.roundIndex + 1} 轮完成 · 思路推进`);
        later(() => {
          void (async () => {
            try {
              const next = await window.cc.reviewTaskGet({ taskId: task.id });
              if (next?.ok) {
                setState(clueStateOf(next));
                setExiting(new Set());
              }
            } finally {
              setFlash(null);
            }
          })();
        }, 760);
        return;
      }
      later(() => {
        setExiting((prev) => {
          const next = new Set(prev);
          next.delete(clue.id);
          return next;
        });
      }, 900);
    } catch (err) {
      showTip(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="review-clue-stage">
      <div className="review-clue-scene" aria-hidden />
      <div className="review-clue-motes" aria-hidden>
        {Array.from({ length: 8 }).map((_, index) => (
          <span key={index} className="review-clue-mote" />
        ))}
      </div>

      <div className="review-clue-stage-head">
        <div>
          <h3>线索推理</h3>
          <p>点出本轮成立的线索；每点对一条，它就会连入下方的线索链。</p>
        </div>
        <div className="review-clue-stage-meta">
          <span className="review-clue-chip">
            第 {state.roundIndex + 1}/{state.roundTotal} 轮
          </span>
          <span className="review-clue-chip">
            本轮 {state.roundSolved}/{state.roundValid}
          </span>
        </div>
      </div>

      <div className="review-clue-field" ref={fieldRef}>
        {fieldSize.w > 0
          ? visibleLayout.map((item, index) => {
              const delay = Math.min(index * 90, 640);
              return (
              <button
                key={item.clue.id}
                type="button"
                className={`review-clue-bubble ${item.clue.solved ? 'is-leaving' : ''}`}
                style={
                  {
                    left: item.x,
                    top: item.y,
                    width: item.w,
                    minHeight: item.h,
                    '--clue-delay': `${delay}ms`
                  } as CSSProperties
                }
                disabled={busy || item.clue.solved}
                onPointerMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.style.setProperty('--px', `${event.clientX - rect.left}px`);
                  event.currentTarget.style.setProperty('--py', `${event.clientY - rect.top}px`);
                }}
                onClick={() => void pick(item.clue)}
                aria-label={`线索：${item.clue.text}`}
              >
                <span className="review-clue-bubble-plate" aria-hidden />
                <span className="review-clue-bubble-halo" aria-hidden />
                <ParticleEdge
                  className="review-clue-bubble-particles"
                  seed={item.clue.id}
                  density={1.45}
                  dotRadius={2.2}
                  aggregateMs={780}
                  edgeOffset={46}
                  delayMs={delay}
                  colorToken="--cc-clue-particle"
                  colorFallback="#fff8e2"
                  leaving={item.clue.solved}
                />
                <span className="review-clue-bubble-text">{item.clue.text}</span>
                <span className="review-clue-bubble-mark" aria-hidden />
              </button>
              );
            })
          : null}
        {fieldSize.w > 0 && visibleLayout.length === 0 && state.clues.length === 0 ? (
          <p className="review-clue-empty">这一轮暂时没有可用线索，请稍后重建知识点。</p>
        ) : null}
        {pulse ? (
          <span
            key={pulse.key}
            className="review-clue-pulse"
            style={{ left: pulse.x, top: pulse.y } as CSSProperties}
            aria-hidden
          />
        ) : null}
        {flash ? <div className="review-clue-flash">{flash}</div> : null}
        {tip ? (
          <div className="review-clue-tip" role="status">
            {tip}
          </div>
        ) : null}
      </div>

      <div className="review-clue-chain">
        <div className="review-clue-chain-head">
          <span>线索链</span>
          <span className="review-clue-chain-count">
            {state.clueSolved}/{state.clueTotal}
          </span>
        </div>
        <div className="review-clue-chain-list">
          {state.chain.length === 0 ? (
            <span className="review-clue-chain-empty">点对成立的线索，会在这里连成链</span>
          ) : (
            state.chain.map((item, index) => (
              <span key={item.id} className="review-clue-chain-item" title={item.text}>
                {index === 0 || state.chain[index - 1].roundIndex !== item.roundIndex ? (
                  <span className="review-clue-chain-round">R{item.roundIndex + 1}</span>
                ) : null}
                <span className="review-clue-chain-dot" aria-hidden />
                <span className="review-clue-chain-text">{item.text}</span>
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 费曼讲解：目标条 + 讲解流 + 追问 + 输入卡 ---------- */

type StructureKey = 'what' | 'why' | 'how' | 'pitfall';

const FEYN_STRUCTURES: { key: StructureKey; label: string; hint: string }[] = [
  { key: 'what', label: '是什么', hint: '它指什么、定义与边界' },
  { key: 'why', label: '为什么', hint: '为什么需要它、因果与目的' },
  { key: 'how', label: '怎么用', hint: '在什么场景、按什么步骤用' },
  { key: 'pitfall', label: '易错点', hint: '容易混淆、漏条件或想当然的地方' }
];

const GAP_LABELS: Record<string, string> = {
  concept: '概念没定义',
  logic: '因果没接上',
  condition: '漏了条件',
  example: '例子不成立'
};

const OPENING_STEPS: Record<StructureKey, string> = {
  what: '边界',
  why: '目的',
  how: '步骤',
  pitfall: '漏条件'
};

/** 本地语义兜底：按结构线索判断，不按字数；AI 返回的 hits 会再并进来。 */
function detectFeynStructures(text: string): Set<StructureKey> {
  const value = String(text || '');
  const hits = new Set<StructureKey>();
  if (/是什么|指的是|所谓|定义|概念|本质|意思是|意味着|叫做|称为|就是/.test(value)) hits.add('what');
  if (/为什么|因为|所以|因此|由于|导致|原因|目的|为了|作用|好处|解决/.test(value)) hits.add('why');
  if (/怎么用|如何|用法|步骤|做法|操作|实现|可以|通过|场景|流程|先.{0,12}再|使用/.test(value)) hits.add('how');
  if (/易错|注意|别把|不要|容易|误|坑|区别|前提|条件|边界|反例|例外|陷阱|小心|必须/.test(value)) {
    hits.add('pitfall');
  }
  return hits;
}

function readJsonStore<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStore(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 本地存储不可用时不影响讲解；草稿仍在当前会话里。
  }
}

function chatTime(ms?: number) {
  if (!ms) return '';
  const date = new Date(ms);
  const now = new Date();
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === now.toDateString()) return `今天 ${time}`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${time}`;
}

/** 开场消息：老数据没有 refs.from，首条 assistant 也按开场处理。 */
function isOpeningAssistant(message: ChatMessage, index: number, all: ChatMessage[]) {
  if (message.role !== 'assistant') return false;
  if (message.refs?.from === 'opening') return true;
  if (index !== 0) return false;
  return !all.slice(0, index).some((item) => item.role === 'user');
}

type ExpressionPlan = { expr: FeynmanExpression; holdMs?: number };

/**
 * 表情状态机（calm / curious / think / confused / encourage）：
 * - 开场等待作答 → curious；
 * - 正在生成、或前端 8s 停顿计时 → think；
 * - 追问缺口是“概念没定义” → confused；
 * - 一次通过（只有一轮作答）或连续两轮被追问 → encourage，2.4–2.6s 回 calm。
 */
function deriveFeynmanExpression(
  messages: ChatMessage[],
  sending: boolean,
  userCount: number,
  followUpCount: number
): ExpressionPlan {
  if (sending) return { expr: 'think' };
  let lastIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'assistant') {
      lastIndex = index;
      break;
    }
  }
  if (lastIndex < 0) return { expr: 'calm' };
  const last = messages[lastIndex];
  if (last.refs?.wrap) {
    const encourage = userCount === 1 || followUpCount >= 2;
    return encourage ? { expr: 'encourage', holdMs: 2600 } : { expr: 'calm' };
  }
  if (isOpeningAssistant(last, lastIndex, messages) && userCount === 0) return { expr: 'curious' };
  if (followUpCount >= 2) return { expr: 'encourage', holdMs: 2400 };
  if (last.refs?.gapType === 'concept') return { expr: 'confused' };
  return { expr: 'calm' };
}

type SourceCard = {
  kind: 'kp' | 'clue' | 'quote' | 'clues';
  title: string;
  summary?: string;
  points?: string[];
  text?: string;
  quote?: string;
  gap?: string;
  list?: string[];
};

/** 费曼正文：复用对话的轻量 Markdown（React 节点，不用 innerHTML）；公式不额外解析，保持原文本。 */
function FeynBody({ text, caret }: { text: string; caret?: ReactNode }) {
  return (
    <div className="feyn-card-body feyn-md">
      <Markdown source={text} />
      {caret}
    </div>
  );
}

function FeynmanStage({
  data,
  onDone
}: {
  data: TaskData;
  onDone: () => Promise<void>;
}) {
  const taskId = data.task.id;
  const kps = data.kps || [];
  const clues = data.clues || [];
  const draftKey = `cc:feynman:draft:${taskId}`;
  const foldKey = `cc:feynman:fold:${taskId}`;
  const editKey = `cc:feynman:edit:${taskId}`;

  const [messages, setMessages] = useState<ChatMessage[]>(() => data.messages || []);
  const [draft, setDraft] = useState(() => {
    try {
      return localStorage.getItem(draftKey) || '';
    } catch {
      return '';
    }
  });
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<{ text: string; message: string } | null>(null);
  const [stream, setStream] = useState<{ id: number; full: string; shown: number } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set(readJsonStore<number[]>(foldKey, [])));
  const [overrides, setOverrides] = useState<Record<number, string>>(() => readJsonStore<Record<number, string>>(editKey, {}));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [source, setSource] = useState<SourceCard | null>(null);
  const [toolMenu, setToolMenu] = useState<'menu' | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  const streamRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const personRef = useRef<HTMLElement | null>(null);
  const textRef = useRef<HTMLElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickRef = useRef(true);
  const tempIdRef = useRef(-1);

  const [expression, setExpression] = useState<FeynmanExpression>('calm');
  const [guide, setGuide] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [personWidth, setPersonWidth] = useState<number | null>(null);
  const [gapOk, setGapOk] = useState(true);
  const devExprRef = useRef<FeynmanExpression | null>(null);
  const exprTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        if (draft) localStorage.setItem(draftKey, draft);
        else localStorage.removeItem(draftKey);
      } catch {
        // 忽略
      }
    }, 260);
    return () => clearTimeout(timer);
  }, [draft, draftKey]);

  useEffect(() => {
    writeJsonStore(foldKey, [...collapsed]);
  }, [collapsed, foldKey]);

  useEffect(() => {
    writeJsonStore(editKey, overrides);
  }, [overrides, editKey]);

  // 旧消息里没有结构元数据时，仍然按内容把结构点恢复出来。
  const structureHits = useMemo(() => {
    const hits = new Set<StructureKey>();
    for (const message of messages) {
      const text = overrides[message.id] ?? message.content;
      if (message.role === 'user') {
        for (const key of detectFeynStructures(text)) hits.add(key);
      } else if (message.refs?.hits?.length) {
        for (const key of message.refs.hits) {
          if (FEYN_STRUCTURES.some((item) => item.key === key)) hits.add(key as StructureKey);
        }
      }
    }
    return hits;
  }, [messages, overrides]);

  const userMessages = useMemo(() => messages.filter((message) => message.role === 'user'), [messages]);
  const assistantMessages = useMemo(() => messages.filter((message) => message.role === 'assistant'), [messages]);
  const followUpCount = useMemo(() => {
    let count = 0;
    messages.forEach((message, index) => {
      if (message.role !== 'assistant' || message.refs?.wrap) return;
      if (isOpeningAssistant(message, index, messages)) return;
      count += 1;
    });
    return count;
  }, [messages]);
  const lastAssistantIndex = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'assistant') return index;
    }
    return -1;
  }, [messages]);
  // 本轮最多问几次：后端给值，老数据回落到 3。
  const maxTurns = Number(data.maxTurns || 3);
  const wrapped = useMemo(() => assistantMessages.some((message) => message.refs?.wrap), [assistantMessages]);
  const turnsLeft = Math.max(0, maxTurns - userMessages.length);
  const recordOpenedRef = useRef(false);
  useEffect(() => {
    if (!wrapped || recordOpenedRef.current || userMessages.length === 0) return;
    recordOpenedRef.current = true;
    setRecordOpen(true);
  }, [wrapped, userMessages.length]);
  const hints = useMemo(() => {
    const questions = assistantMessages
      .map((message) => message.refs?.gap || '')
      .filter(Boolean)
      .filter((item, index, list) => list.indexOf(item) === index)
      .slice(0, 5);
    const supplements = userMessages
      .slice(1)
      .map((message) => String(overrides[message.id] ?? message.content).replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(-3);
    return { questions, supplements };
  }, [assistantMessages, overrides, userMessages]);

  // 表情触发：消息/发送状态变化时落到基础状态；encourage 到点回 calm。
  useEffect(() => {
    if (devExprRef.current) return;
    const plan = deriveFeynmanExpression(messages, sending, userMessages.length, followUpCount);
    setExpression(plan.expr);
    if (exprTimerRef.current) {
      window.clearTimeout(exprTimerRef.current);
      exprTimerRef.current = null;
    }
    if (plan.holdMs) {
      exprTimerRef.current = window.setTimeout(() => {
        exprTimerRef.current = null;
        setExpression('calm');
      }, plan.holdMs);
    }
  }, [messages, sending, userMessages.length, followUpCount]);

  // 追问抛出来后用户一直不开口：8s 进入 think；一开始打字就退出。
  useEffect(() => {
    if (sending || draft.trim() || devExprRef.current) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || last.refs?.wrap) return;
    const timer = window.setTimeout(() => {
      if (!devExprRef.current) setExpression('think');
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [messages, draft, sending]);

  useEffect(() => {
    if (!draft.trim() || sending || devExprRef.current) return;
    const plan = deriveFeynmanExpression(messages, false, userMessages.length, followUpCount);
    if (plan.expr === 'encourage') return;
    setExpression((prev) => (prev === 'think' ? plan.expr : prev));
  }, [draft, messages, sending, userMessages.length, followUpCount]);

  useEffect(
    () => () => {
      if (exprTimerRef.current) window.clearTimeout(exprTimerRef.current);
    },
    []
  );

  // 开发态验收钩子：锁一帧表情拍五连图；生产构建会被移除。
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const target = window as unknown as Record<string, unknown>;
    target.__feynmanExprTest = (state: string) => {
      if (!(FEYNMAN_EXPRESSIONS as readonly string[]).includes(state)) return;
      devExprRef.current = state as FeynmanExpression;
      if (exprTimerRef.current) {
        window.clearTimeout(exprTimerRef.current);
        exprTimerRef.current = null;
      }
      setExpression(state as FeynmanExpression);
    };
    target.__feynmanExprRelease = () => {
      devExprRef.current = null;
      setExpression('calm');
    };
    return () => {
      delete target.__feynmanExprTest;
      delete target.__feynmanExprRelease;
    };
  }, []);

  // 人物列 / 文本列：ResizeObserver 守住 personRight + 24 <= textLeft，并换算肩部锚点。
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const person = personRef.current;
    const text = textRef.current;
    if (!stage || !person || !text) return;
    let disposed = false;

    const measure = () => {
      if (disposed) return;
      const stageRect = stage.getBoundingClientRect();
      const personRect = person.getBoundingClientRect();
      const textRect = text.getBoundingClientRect();
      const gap = textRect.left - personRect.right;
      setGapOk(gap >= 23.5);
      if (gap < 23.5) {
        const nextWidth = Math.max(200, Math.round(personRect.width - (24 - gap)));
        setPersonWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }

      // 与 object-fit: contain 的居中立绘一致，将引线连到星墨学长的右肩外沿。
      const scale = Math.min(personRect.width / FEYNMAN_CANVAS.w, personRect.height / FEYNMAN_CANVAS.h);
      const imageW = FEYNMAN_CANVAS.w * scale;
      const imageH = FEYNMAN_CANVAS.h * scale;
      const imageLeft = personRect.left - stageRect.left + (personRect.width - imageW) / 2;
      const imageTop = personRect.top - stageRect.top + (personRect.height - imageH) / 2;
      const shoulderX = imageLeft + 506 * scale;
      const shoulderY = imageTop + 264 * scale;
      const anchorRect = anchorRef.current?.getBoundingClientRect();
      let y1 = anchorRect ? anchorRect.top - stageRect.top + anchorRect.height * 0.55 : shoulderY;
      y1 = Math.max(28, Math.min(stageRect.height - 28, y1));
      const next = { x1: textRect.left - stageRect.left, y1, x2: shoulderX, y2: shoulderY };
      setGuide((prev) =>
        prev &&
        Math.abs(prev.x1 - next.x1) < 0.5 &&
        Math.abs(prev.y1 - next.y1) < 0.5 &&
        Math.abs(prev.x2 - next.x2) < 0.5 &&
        Math.abs(prev.y2 - next.y2) < 0.5
          ? prev
          : next
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [stage, person, text, anchorRef.current]) {
      if (el) observer.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [messages.length, sending, failed, expression, personWidth, userMessages.length]);

  useLayoutEffect(() => {
    const box = streamRef.current;
    if (!box) return;
    if (userMessages.length === 0) {
      box.scrollTop = 0;
      return;
    }
    if (!stickRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, [messages, sending, failed, stream?.shown, userMessages.length]);

  // 流式显示：每帧合并一次更新，避免逐字 setState 把长段讲解卡住。
  useEffect(() => {
    if (!stream) return;
    const full = stream.full;
    if (!full || full.length <= 24) {
      setStream(null);
      return;
    }
    let raf = 0;
    let last = performance.now();
    let shown = stream.shown;
    const duration = Math.min(2400, Math.max(360, full.length * 8));
    const speed = full.length / duration;
    const frames: number[] = [];
    const tick = (time: number) => {
      const delta = Math.max(0, time - last);
      last = time;
      frames.push(delta);
      shown = Math.min(full.length, shown + Math.max(1, speed * delta));
      setStream((prev) => (prev && prev.id === stream.id ? { ...prev, shown: Math.floor(shown) } : prev));
      if (shown < full.length) {
        raf = requestAnimationFrame(tick);
      } else {
        if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__feynmanFrames = frames;
        setStream(null);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream?.id]);

  // 开发态验证钩子：注入长文本，走同一条 rAF 流式通路；生产构建会被移除。
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const target = window as unknown as Record<string, unknown>;
    target.__feynmanStreamTest = (text: string) => {
      const id = tempIdRef.current--;
      setMessages((prev) => [
        ...prev,
        { id, role: 'assistant', content: text, refs: { gapType: 'logic', gap: '长文本流式验证' } }
      ]);
      setStream({ id, full: String(text || ''), shown: 0 });
    };
    return () => {
      delete target.__feynmanStreamTest;
      delete target.__feynmanFrames;
    };
  }, []);

  async function send(text: string, appendUser = true) {
    const value = String(text || '').trim();
    if (!value || sending) return;
    setSending(true);
    setFailed(null);
    stickRef.current = true;
    if (appendUser) {
      const tempId = tempIdRef.current--;
      setMessages((prev) => [...prev, { id: tempId, role: 'user', content: value }]);
      setDraft('');
      try {
        localStorage.removeItem(draftKey);
      } catch {
        // 忽略
      }
    }
    try {
      const res = await window.cc.reviewFeynmanMessage({ taskId, message: value });
      if (!res?.ok) throw new Error(res?.message || '发送失败');
      const next = (Array.isArray(res.messages) ? res.messages : []) as ChatMessage[];
      setMessages(next);
      const lastAssistant = [...next].reverse().find((message) => message.role === 'assistant');
      if (lastAssistant?.content) setStream({ id: lastAssistant.id, full: lastAssistant.content, shown: 0 });
    } catch (err) {
      setFailed({ text: value, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSending(false);
    }
  }

  async function finish() {
    if (finishing) return;
    setFinishing(true);
    setFinishError(null);
    try {
      const res = await window.cc.reviewFeynmanFinish({ taskId });
      if (!res?.ok) throw new Error(res?.message || '结束失败');
      setFinished(true);
      if (!devExprRef.current) setExpression('calm');
      await onDone();
    } catch (err) {
      setFinishError(err instanceof Error ? err.message : String(err));
    } finally {
      setFinishing(false);
    }
  }

  function toggleFold(id: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function beginEdit(message: ChatMessage) {
    setEditingId(message.id);
    setEditText(overrides[message.id] ?? message.content);
  }

  function saveEdit(id: number) {
    setOverrides((prev) => ({ ...prev, [id]: editText }));
    setEditingId(null);
  }

  function focusInput(prefix?: string) {
    if (prefix) setDraft((prev) => (prev.trim() ? `${prev}\n${prefix}` : prefix));
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const length = el.value.length;
      el.setSelectionRange(length, length);
      el.scrollIntoView({ block: 'nearest' });
    });
  }

  function openKp(kp: FeynmanKp) {
    setSource({ kind: 'kp', title: kp.title, summary: kp.summary, points: kp.points });
  }

  function openFollowUpSource(refs?: FeynmanRefs | null) {
    const target = refs?.targets?.[0];
    const kp = kps.find((item) => item.title === target) || kps[0];
    if (kp) {
      setSource({
        kind: 'kp',
        title: kp.title,
        summary: kp.summary,
        points: kp.points,
        quote: refs?.quoted,
        gap: refs?.gap
      });
      return;
    }
    setSource({ kind: 'quote', title: '原文', text: refs?.quoted || refs?.gap || '' });
  }

  function insertText(text: string) {
    setDraft((prev) => (prev.trim() ? `${prev}\n「${text}」` : `「${text}」`));
    setToolMenu(null);
    focusInput();
  }

  const timeMarks = new Set<number>();
  let lastMark = 0;
  for (const message of messages) {
    const at = Number(message.createdAt || 0);
    if (!at) continue;
    if (!lastMark || at - lastMark >= 10 * 60 * 1000) timeMarks.add(message.id);
    lastMark = at;
  }

  return (
    <div
      className="review-feynman"
      data-gap-ok={gapOk ? 'true' : 'false'}
      style={personWidth ? ({ '--feyn-person-w': `${personWidth}px` } as CSSProperties) : undefined}
    >
      <div className="feyn-bg" style={{ backgroundImage: `url("${feynmanBg}")` }} aria-hidden />
      <header className="feyn-goal">
        {kps[0] ? (
          <button type="button" className="feyn-kp-name" onClick={() => openKp(kps[0])} title={kps[0].title}>
            {kps[0].title}
          </button>
        ) : null}
      </header>

      <div className="feyn-body">
        <div className="feyn-stage" ref={stageRef}>
          <section className="feyn-person" ref={personRef} aria-label="费曼讲解伙伴">
            <FeynmanCharacter expression={expression} />
          </section>
          <section className="feyn-dialog" ref={textRef} aria-label="讲解与追问">
            <div
              className="feyn-stream"
              ref={streamRef}
              onScroll={(event) => {
                const box = event.currentTarget;
                stickRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 96;
                box.classList.toggle('is-scrolled', box.scrollTop > 4);
              }}
            >
              <div className="feyn-stream-inner">
          {messages.length === 0 ? (
            <div className="feyn-empty">
              <p className="feyn-empty-line">用你自己的话讲一遍，我来当那个没听懂的人</p>
              <div className="feyn-empty-points">
                {FEYN_STRUCTURES.map((item) => (
                  <span key={item.key} className="feyn-empty-point">
                    <strong>{item.label}</strong>
                    {item.hint}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {messages.map((message, index) => {
            const edited = overrides[message.id] ?? message.content;
            const shown = stream?.id === message.id ? stream.full.slice(0, stream.shown) : edited;
            if (message.role === 'user') {
              const hits = detectFeynStructures(shown);
              const primary = FEYN_STRUCTURES.find((item) => hits.has(item.key));
              const folded = collapsed.has(message.id);
              return (
                <Fragment key={message.id}>
                  {timeMarks.has(message.id) ? <div className="feyn-time">{chatTime(message.createdAt)}</div> : null}
                  <article className={`feyn-msg is-self is-lecture ${folded ? 'is-folded' : ''}`}>
                    <div className="feyn-bubble is-self">
                      <div className="feyn-card-top">
                        <span className={`feyn-structure ${primary ? '' : 'is-plain'}`}>{primary?.label || '讲解'}</span>
                      </div>
                      <div className="feyn-card-tools">
                        <button
                          type="button"
                          className="feyn-icon-btn"
                          title={folded ? '展开' : '折叠'}
                          aria-label={folded ? '展开' : '折叠'}
                          onClick={() => toggleFold(message.id)}
                        >
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                            {folded ? <path d="M4 10l4-4 4 4" /> : <path d="M4 6l4 4 4-4" />}
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="feyn-icon-btn"
                          title="编辑"
                          aria-label="编辑"
                          onClick={() => (editingId === message.id ? setEditingId(null) : beginEdit(message))}
                        >
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                            <path d="M3.2 12.8h2.5l6.6-6.6a1.3 1.3 0 0 0-1.9-1.9L3.8 10.9l-.6 1.9Z" />
                            <path d="M9.5 5.2l1.9 1.9" />
                          </svg>
                        </button>
                      </div>
                      {editingId === message.id ? (
                        <div className="feyn-edit">
                          <textarea value={editText} rows={4} onChange={(event) => setEditText(event.target.value)} />
                          <div className="feyn-edit-actions">
                            <button type="button" className="btn btn-primary" onClick={() => saveEdit(message.id)}>
                              保存
                            </button>
                            <button type="button" className="btn btn-ghost" onClick={() => setEditingId(null)}>
                              取消
                            </button>
                          </div>
                        </div>
                      ) : folded ? (
                        <p className="feyn-folded-line">{shown.replace(/\s+/g, ' ').slice(0, 46)}…</p>
                      ) : (
                        <FeynBody text={shown} />
                      )}
                    </div>
                  </article>
                </Fragment>
              );
            }

            const refs = message.refs || null;
            const gapType = refs?.gapType || 'logic';
            const gapLabel = GAP_LABELS[gapType] || '缺口';
            const isOpening = isOpeningAssistant(message, index, messages);
            const isWrap = Boolean(refs?.wrap);
            const setAnchor = (el: HTMLElement | null) => {
              if (index === lastAssistantIndex) anchorRef.current = el;
            };
            const caret =
              stream?.id === message.id && stream.shown < stream.full.length ? (
                <span className="feyn-caret" aria-hidden />
              ) : null;

            if (isOpening) {
              return (
                <Fragment key={message.id}>
                  {timeMarks.has(message.id) ? <div className="feyn-time">{chatTime(message.createdAt)}</div> : null}
                  <article className="feyn-msg is-momo is-opening" ref={setAnchor}>
                    <div className="feyn-opening">
                      <span className="feyn-opening-kicker">开场 · 第 1 问</span>
                      <FeynBody text={shown} caret={caret} />
                      <div className="feyn-opening-steps">
                        {FEYN_STRUCTURES.map((item) => (
                          <span key={item.key} className="feyn-opening-step">
                            <b>{item.label}</b>
                            {OPENING_STEPS[item.key]}
                          </span>
                        ))}
                      </div>
                    </div>
                  </article>
                </Fragment>
              );
            }

            if (isWrap) {
              return (
                <Fragment key={message.id}>
                  {timeMarks.has(message.id) ? <div className="feyn-time">{chatTime(message.createdAt)}</div> : null}
                  <article className="feyn-msg is-momo is-wrap" ref={setAnchor}>
                    <div className="feyn-bubble is-momo" title="本轮收尾">
                      <span className="feyn-wrap-tag">本轮收尾</span>
                      <FeynBody text={shown} caret={caret} />
                    </div>
                  </article>
                </Fragment>
              );
            }

            const questionNo = messages
              .slice(0, index + 1)
              .filter((item) => item.role === 'assistant' && !item.refs?.wrap).length;

            return (
              <Fragment key={message.id}>
                {timeMarks.has(message.id) ? <div className="feyn-time">{chatTime(message.createdAt)}</div> : null}
                <article className="feyn-msg is-momo is-question" ref={setAnchor}>
                  <div className="feyn-bubble is-momo" title={gapLabel}>
                    <div className="feyn-question-kicker">
                      <i aria-hidden />
                      追问 · 第 {questionNo} 问
                    </div>
                    <FeynBody text={shown} caret={caret} />
                    {refs?.gap ? <span className="feyn-gap-chip">◆ {refs.gap}</span> : null}
                    <div className="feyn-question-actions">
                      <button
                        type="button"
                        className="is-primary"
                        onClick={() =>
                          focusInput(`接着讲：「${refs?.quoted || refs?.gap || '刚才那一步'}」这一点我补一句：`)
                        }
                      >
                        接着讲
                      </button>
                      <button type="button" onClick={() => openFollowUpSource(refs)}>
                        看原文
                      </button>
                    </div>
                  </div>
                </article>
              </Fragment>
            );
          })}

          {sending ? (
            <article className="feyn-msg is-momo is-question is-thinking" aria-live="polite">
              <div className="feyn-bubble is-momo is-thinking-bubble">
                <div className="feyn-thinking">
                  <span className="feyn-dots" aria-hidden>
                    <i />
                    <i />
                    <i />
                  </span>
                  在找个破绽
                </div>
              </div>
            </article>
          ) : null}

          {failed ? (
            <article className="feyn-msg is-momo is-question is-failed">
              <div className="feyn-bubble is-momo">
                <p className="feyn-card-body">这次没接住：{failed.message}</p>
                <div className="feyn-question-actions">
                  <button type="button" onClick={() => void send(failed.text, false)} disabled={sending}>
                    重试
                  </button>
                </div>
              </div>
            </article>
          ) : null}

              </div>
            </div>
          </section>

          {guide ? (
            <svg
              className={`feyn-thread${userMessages.length === 0 ? ' is-opening' : ''}`}
              width="100%"
              height="100%"
              aria-hidden
            >
              <line x1={guide.x1} y1={guide.y1} x2={guide.x2} y2={guide.y2} />
              <circle cx={guide.x2} cy={guide.y2} r={userMessages.length === 0 ? 3.2 : 4.2} />
            </svg>
          ) : null}
        </div>

        <div className="feyn-composer">
        {recordOpen && userMessages.length > 0 ? (
          <div className="feyn-record-pop">
            <section className="feyn-record">
              <header className="feyn-record-head">
                <div>
                  <h4>讲解记录</h4>
                  <p>回顾这次讲到的和没讲到的点，再决定要不要收进本轮。</p>
                </div>
                <button
                  type="button"
                  className="feyn-record-close"
                  aria-label="收起讲解记录"
                  onClick={() => setRecordOpen(false)}
                >
                  ×
                </button>
              </header>
              <div className="feyn-record-points">
                <h5>结构点回顾</h5>
                <div className="feyn-record-point-list">
                  {FEYN_STRUCTURES.map((item) => (
                    <span key={item.key} className={structureHits.has(item.key) ? 'is-hit' : ''}>
                      {item.label} · {structureHits.has(item.key) ? '讲到' : '没讲到'}
                    </span>
                  ))}
                </div>
              </div>
              <div className="feyn-record-grid">
                <div>
                  <h5>被追问的点</h5>
                  {hints.questions.length ? (
                    <ul>
                      {hints.questions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">这一轮没有留下追问。</p>
                  )}
                </div>
                <div>
                  <h5>补充内容</h5>
                  {hints.supplements.length ? (
                    <ul>
                      {hints.supplements.map((item, index) => (
                        <li key={`${index}-${item.slice(0, 8)}`}>{item.slice(0, 80)}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">还没有第二轮补充，可以接着讲。</p>
                  )}
                </div>
              </div>
              {finishError ? <p className="feyn-finish-error">{finishError}</p> : null}
              <button
                type="button"
                className="btn btn-primary feyn-record-btn"
                disabled={finishing || finished}
                onClick={() => void finish()}
              >
                {finished ? '已接进导图' : finishing ? '正在接进导图…' : '接进导图 · 完成本轮'}
              </button>
            </section>
          </div>
        ) : null}
        <div className="feyn-composer-card">
          <div className="feyn-input-row">
            <button
              type="button"
              className={`feyn-plus ${toolMenu ? 'is-open' : ''}`}
              title="插入内容"
              aria-label="插入内容"
              disabled={!kps.length && !clues.length}
              onClick={() => setToolMenu((prev) => (prev ? null : 'menu'))}
            >
              +
            </button>
            <textarea
              ref={textareaRef}
              value={draft}
              rows={3}
              placeholder={
                wrapped
                  ? '想补充就接着写；不补充直接点「讲完了」，我把这轮接进导图。'
                  : '用你自己的话讲这一步；讲不清的地方，我会追问。'
              }
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
            />
          </div>
          {toolMenu ? (
            <div className="feyn-tool-menu">
              <div className="feyn-tool-group">
                <span className="feyn-tool-label">导图节点</span>
                {kps.slice(0, 8).map((kp) => (
                  <button key={kp.id} type="button" onClick={() => insertText(kp.title)}>
                    {kp.title}
                  </button>
                ))}
              </div>
              <div className="feyn-tool-group">
                <span className="feyn-tool-label">原文引用</span>
                {clues.slice(0, 5).map((clue) => (
                  <button key={`c-${clue.id}`} type="button" onClick={() => insertText(clue.text)}>
                    {clue.text.slice(0, 32)}
                  </button>
                ))}
                {kps.slice(0, 4).map((kp) => (
                  <button
                    key={`k-${kp.id}`}
                    type="button"
                    onClick={() => insertText(kp.summary || kp.points[0] || kp.title)}
                  >
                    {kp.title}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="feyn-composer-foot">
            {userMessages.length > 0 ? (
              <span className={`feyn-budget ${wrapped ? 'is-done' : turnsLeft <= 1 ? 'is-tight' : ''}`}>
                {wrapped ? '问完了 · 收个尾' : `还剩 ${turnsLeft} 次追问`}
              </span>
            ) : null}
            {userMessages.length > 0 ? (
              <button
                type="button"
                className={`feyn-done ${recordOpen ? 'is-open' : ''}`}
                aria-expanded={recordOpen}
                onClick={() => setRecordOpen((prev) => !prev)}
              >
                {recordOpen ? '收起记录' : '讲完了'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary feyn-send"
              disabled={sending || !draft.trim()}
              onClick={() => void send(draft)}
            >
              {sending ? '我在听…' : '发送讲解'}
            </button>
          </div>
        </div>
      </div>
      </div>

      {source ? (
        <div className="feyn-source-layer" role="dialog" aria-modal="true" aria-label="原文">
          <button type="button" className="feyn-source-scrim" aria-label="关闭原文" onClick={() => setSource(null)} />
          <aside className="feyn-source">
            <header>
              <div>
                <span className="feyn-source-kind">
                  {source.kind === 'clue' || source.kind === 'clues' ? '线索' : source.kind === 'quote' ? '引用' : '知识点'}
                </span>
                <h4>{source.title}</h4>
              </div>
              <button type="button" className="feyn-source-close" onClick={() => setSource(null)}>
                关闭
              </button>
            </header>
            {source.quote ? <blockquote className="feyn-source-quote">{source.quote}</blockquote> : null}
            {source.gap ? <p className="feyn-source-gap">被追问的缺口：{source.gap}</p> : null}
            {source.summary ? <p className="feyn-source-summary">{source.summary}</p> : null}
            {source.points?.length ? (
              <ul className="feyn-source-points">
                {source.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            ) : null}
            {source.text ? <p className="feyn-source-summary">{source.text}</p> : null}
            {source.list?.length ? (
              <ol className="feyn-source-list">
                {source.list.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ol>
            ) : null}
            {data.notesPath ? (
              <button
                type="button"
                className="btn btn-ghost feyn-source-open"
                onClick={() => void window.cc.openPath(String(data.notesPath))}
              >
                打开笔记原文
              </button>
            ) : null}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

/** 素材缺失时说明降级原因；不能把新题型悄悄换成简答。 */
function practiceNoticeOf(data: TaskData | null) {
  if (!data?.practice) return null;
  const questions = data.questions || [];
  const has = (subtype: string) => questions.some((question) => question.subtype === subtype);
  const practice = data.practice;
  const notices: string[] = [];

  if (practice.stepOrder?.available === false && !has('step_order')) {
    notices.push('可用步骤不足 3 条，本次没有步骤排序。');
  }
  if (practice.codeCloze?.applicable !== false && practice.codeCloze?.available === false && !has('code_cloze')) {
    notices.push(
      practice.codeCloze?.reason === 'code_not_reliable'
        ? '代码素材未通过健全性检查，本次没有代码补全。'
        : '本知识点没有可信代码，本次没有代码补全。'
    );
  }
  if (practice.formulaCloze?.applicable && practice.formulaCloze.available === false && !has('formula_cloze')) {
    notices.push(
      practice.formulaCloze.reason === 'no_formula_material'
        ? '本课没有可信公式素材（笔记公式或讲解公式句），本次没有公式填空。'
        : '公式素材未通过可信度检查，本次没有公式填空。'
    );
  }
  if (practice.bugHunt?.applicable && practice.bugHunt.available === false && !has('bug_hunt')) {
    notices.push(
      practice.bugHunt.reason === 'no_pitfall_material'
        ? '本课没有可用易错素材，本次没有错误定位题。'
        : practice.bugHunt.reason === 'too_few_steps'
          ? '步骤不足 3 条，本次没有错误定位题。'
          : '没有可改写的可信代码行，本次没有错误定位题。'
    );
  }
  if (practice.caseApply?.applicable && practice.caseApply.available === false && !has('case_apply')) {
    notices.push(
      practice.caseApply.reason === 'no_rule_material'
        ? '本课缺少可用的讲解或规则句，本次没有案例判断题。'
        : practice.caseApply.reason === 'no_case_material'
          ? '本课缺少可用的案例场景（案例例子/易错句/条件句），本次没有案例判断题。'
          : '同课程可用于干扰项的知识点不足，本次没有案例判断题。'
    );
  }
  return notices.length ? notices.join(' ') : null;
}

function isPracticeQuestion(question: Question) {
  return (
    question.subtype === 'code_cloze' ||
    question.subtype === 'step_order' ||
    question.subtype === 'formula_cloze' ||
    question.subtype === 'bug_hunt' ||
    question.subtype === 'case_apply'
  );
}

function Runner({
  round,
  initialTaskId,
  onClose,
  onRefresh,
  onCheckin
}: {
  round: ReviewRound;
  initialTaskId?: number | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onCheckin?: (seal: CheckinSeal) => void;
}) {
  const [current, setCurrent] = useState<ReviewRound>(round);
  const [taskId, setTaskId] = useState<number>(() => {
    if (initialTaskId && round.tasks.some((task) => task.id === initialTaskId && task.status !== 'done')) {
      return initialTaskId;
    }
    return round.tasks.find((task) => task.status !== 'done')?.id || round.tasks[0]?.id || 0;
  });
  const [data, setData] = useState<TaskData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [seal, setSeal] = useState<CheckinSeal | null>(null);
  const [answers, setAnswers] = useState<Record<number, unknown>>({});
  const [feedback, setFeedback] = useState<Record<number, { correct: boolean; explanation?: string; message?: string }>>({});
  const [codeLang, setCodeLang] = useState<CodeLang>(() => readStoredCodeLang(window.localStorage));
  const [codeLangLoading, setCodeLangLoading] = useState(0);
  // 防作弊元数据：首次聚焦开始计时，本题内发生粘贴就记 pasted。
  const startedAtRef = useRef<Record<number, number>>({});
  const pastedRef = useRef<Set<number>>(new Set());

  function markStarted(questionId: number) {
    if (!startedAtRef.current[questionId]) startedAtRef.current[questionId] = Date.now();
  }

  function markPasted(questionId: number) {
    markStarted(questionId);
    pastedRef.current.add(questionId);
  }

  async function loadTask(id: number) {
    setBusy(true);
    setError(null);
    setFeedback({});
    setAnswers({});
    startedAtRef.current = {};
    pastedRef.current = new Set();
    try {
      const res = (await window.cc.reviewTaskGet({ taskId: id })) as TaskData;
      if (!res?.ok) {
        setError(res?.message || '任务加载失败');
        return;
      }
      // 重新进入时把已答题目、选择和判定恢复出来，不要求从头再做。
      const nextAnswers: Record<number, unknown> = {};
      const nextFeedback: Record<number, { correct: boolean; explanation?: string; message?: string }> = {};
      for (const question of res.questions || []) {
        if (question.subtype === 'step_order') {
          const ids = ((question.payload as StepOrderPayload | null)?.steps || []).map((step) => step.id);
          const last = Array.isArray(question.lastAnswer?.order) ? question.lastAnswer.order.map(String) : [];
          nextAnswers[question.id] = last.length === ids.length ? last : ids;
        } else if (question.subtype === 'code_cloze') {
          const payload = question.payload as CodeClozePayload | null;
          const count = payload?.blankCount || 0;
          const last = Array.isArray(question.lastAnswer?.blanks) ? question.lastAnswer.blanks.map(String) : [];
          nextAnswers[question.id] = last.length === count ? last : Array.from({ length: count }, () => '');
        } else if (question.subtype === 'formula_cloze') {
          const count = (question.payload as FormulaClozePayload | null)?.slotCount || 0;
          const last = Array.isArray(question.lastAnswer?.slots) ? question.lastAnswer.slots.map(String) : [];
          nextAnswers[question.id] = last.length === count ? last : Array.from({ length: count }, () => '');
        } else if (question.subtype === 'bug_hunt') {
          nextAnswers[question.id] = {
            locate: question.lastAnswer?.locate ?? null,
            value: String(question.lastAnswer?.value ?? '')
          } satisfies BugHuntValue;
        } else if (question.subtype === 'case_apply') {
          const multi = Boolean((question.payload as CaseApplyPayload | null)?.multi);
          if (multi) {
            nextAnswers[question.id] = Array.isArray(question.lastAnswer?.indexes)
              ? question.lastAnswer.indexes
              : [];
          } else {
            nextAnswers[question.id] = question.lastAnswer?.index != null ? Number(question.lastAnswer.index) : null;
          }
        } else if (question.answered && question.lastAnswer) {
          if (question.type === 'single') nextAnswers[question.id] = Number(question.lastAnswer.index);
          else if (question.type === 'multi') {
            nextAnswers[question.id] = Array.isArray(question.lastAnswer.indexes)
              ? question.lastAnswer.indexes
              : [];
          } else nextAnswers[question.id] = String(question.lastAnswer.text ?? '');
        }
        if (!question.answered || !question.lastAnswer) continue;
        nextFeedback[question.id] = {
          correct: Boolean(question.lastCorrect),
          explanation: question.explanation || undefined,
          message: question.lastFeedback || undefined
        };
      }
      setAnswers(nextAnswers);
      setFeedback(nextFeedback);
      setData(res);
      // 记住的语言与题目实际语言不一致时，按记忆语言重出一次；回退过的题不再自动重试。
      const codeQuestion = (res.questions || []).find((question) => question.subtype === 'code_cloze');
      if (
        codeQuestion &&
        codeQuestion.codeLang !== codeLang &&
        (codeQuestion.payload as CodeClozePayload | null)?.requestedLang !== codeLang
      ) {
        void switchCodeLang(codeQuestion, codeLang, false);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function switchCodeLang(question: Question, target: CodeLang, remember = true) {
    if (codeLangLoading) return;
    if (target === question.codeLang) {
      if (remember) {
        setCodeLang(target);
        writeStoredCodeLang(window.localStorage, target);
      }
      return;
    }
    if (!window.cc.reviewCodeLangGenerate) {
      setError('当前版本不支持切换代码语言');
      return;
    }
    if (remember) {
      setCodeLang(target);
      writeStoredCodeLang(window.localStorage, target);
    }
    setError(null);
    setCodeLangLoading(question.id);
    try {
      const res = await window.cc.reviewCodeLangGenerate({ questionId: question.id, lang: target });
      if (!res?.ok || !res.question) {
        setError(res?.message || '切换语言失败');
        return;
      }
      const updated = res.question as Question;
      setData((prev) =>
        prev
          ? {
              ...prev,
              questions: (prev.questions || []).map((item) =>
                item.id === question.id ? { ...item, ...updated } : item
              )
            }
          : prev
      );
      const count = Number((updated.payload as CodeClozePayload | null)?.blankCount || 0);
      setAnswers((prev) => ({ ...prev, [question.id]: Array.from({ length: count }, () => '') }));
      setFeedback((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setCodeLangLoading(0);
    }
  }

  async function refreshRound() {
    const res = await window.cc.reviewStartRound({ roundId: current.id });
    if (res?.ok && res.round) {
      setCurrent(res.round as ReviewRound);
      const next = (res.round as ReviewRound).tasks.find((task) => task.status !== 'done');
      const nextId = Number(res.currentTaskId) || next?.id || null;
      if (nextId) {
        setTaskId(nextId);
        await loadTask(nextId);
      } else {
        setToast('本轮已完成');
      }
    }
    await onRefresh();
  }

  useEffect(() => {
    if (taskId) void loadTask(taskId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  async function submitQuestion(question: Question) {
    const value = answers[question.id];
    const type = question.type;
    let answer: unknown;
    if (question.subtype === 'code_cloze') {
      const payload = question.payload as CodeClozePayload | null;
      const count = payload?.blankCount || 0;
      const blanks = Array.isArray(value) ? value.map((item) => String(item ?? '')) : [];
      if (!count || blanks.length !== count || blanks.some((item) => !item.trim())) {
        return setError('请先补全所有空');
      }
      answer = { blanks };
    } else if (question.subtype === 'formula_cloze') {
      const payload = question.payload as FormulaClozePayload | null;
      const count = payload?.slotCount || 0;
      const slots = Array.isArray(value) ? value.map((item) => String(item ?? '')) : [];
      if (!count || slots.length !== count || slots.some((item) => !item.trim())) {
        return setError('请先补全所有空');
      }
      answer = { slots };
    } else if (question.subtype === 'bug_hunt') {
      const picked = (value || {}) as BugHuntValue;
      if (picked.locate == null) return setError('请先指出错在哪一步');
      if (!String(picked.value || '').trim()) return setError('请写出正确做法');
      answer = { locate: Number(picked.locate), value: picked.value };
    } else if (question.subtype === 'case_apply') {
      const multi = Boolean((question.payload as CaseApplyPayload | null)?.multi);
      if (multi) {
        if (!Array.isArray(value) || value.length === 0) return setError('请至少选择一个选项');
        answer = { indexes: value };
      } else {
        if (value == null) return setError('请选择一个选项');
        answer = { index: Number(value) };
      }
    } else if (question.subtype === 'step_order') {
      const ids = ((question.payload as StepOrderPayload | null)?.steps || []).map((step) => step.id);
      const picked = Array.isArray(value) ? value.map(String) : [];
      const order = picked.length === ids.length ? picked : ids;
      if (!order.length) return setError('请先把所有步骤排进列表');
      answer = { order };
    } else {
      if (type === 'single' && value == null) return setError('请选择一个选项');
      if (type === 'multi' && (!Array.isArray(value) || value.length === 0)) return setError('请至少选择一个选项');
      if ((type === 'fill' || type === 'short' || type === 'code') && !String(value || '').trim()) {
        return setError('请先作答');
      }
      answer = type === 'single' ? { index: Number(value) } : type === 'multi' ? { indexes: value } : { text: value };
    }
    const startedAt = startedAtRef.current[question.id];
    const durationMs = startedAt ? Math.max(0, Date.now() - startedAt) : null;
    const pasted = pastedRef.current.has(question.id);
    setBusy(true);
    setError(null);
    try {
      const res = await window.cc.reviewAnswerSubmit({
        questionId: question.id,
        answer,
        durationMs,
        pasted
      });
      if (!res?.ok) {
        setError(res?.message || '提交失败');
        return;
      }
      setFeedback((prev) => ({
        ...prev,
        [question.id]: {
          correct: Boolean(res.isCorrect),
          explanation: res.explanation,
          message: res.feedback || undefined
        }
      }));
      if (res.completion?.roundCompleted) {
        setToast(`第 ${current.roundNo} 轮已完成`);
      }
      if (res.completion?.task?.status === 'done') {
        await refreshRound();
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function completeCurrent() {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.cc.reviewTaskComplete({ taskId: data.task.id });
      if (!res?.ok) {
        setError(res?.message || '完成失败');
        return;
      }
      if (res.checkin) {
        const next: CheckinSeal = {
          day: String(res.checkin.day),
          backfilled: Boolean(res.checkin.backfilled)
        };
        setSeal(next);
        setToast(next.backfilled ? `已补 ${next.day} 的打卡` : `${next.day} 已打卡`);
        onCheckin?.(next);
      } else {
        setSeal(null);
      }
      await refreshRound();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function pauseAndExit() {
    if (busy) return;
    setBusy(true);
    try {
      if (taskId) await window.cc.reviewPause({ taskId });
    } catch {
      // 暂停记录失败也允许退出；已答题目和对话本身都在库里，不会丢。
    } finally {
      setBusy(false);
      onClose();
    }
  }

  const activeTask = current.tasks.find((task) => task.id === taskId);
  const allDone = current.tasks.every((task) => task.status === 'done');
  const practiceNotice = data && (data.questions || []).length ? practiceNoticeOf(data) : null;

  return (
    <div className="review-runner-overlay">
      <div className="review-runner">
        <div className="review-runner-head">
          <div>
            <h2>{data?.course?.title || '复习'}</h2>
            <div className="muted">
              第 {current.roundNo} 轮 · 原定 {current.dueDate} · 已完成 {current.taskDone}/{current.taskTotal} 步
              {allDone ? ' · 本轮已完成' : ' · 暂停后可从原步骤继续'}
            </div>
          </div>
          <button className="btn btn-ghost review-pause-btn" disabled={busy} onClick={() => void pauseAndExit()}>
            暂停并退出
          </button>
        </div>

        <div className="review-steps">
          {current.tasks.map((task, index) => (
            <button
              key={task.id}
              type="button"
              className={`review-step ${task.id === taskId ? 'is-active' : ''} ${task.status === 'done' ? 'is-done' : ''}`}
              onClick={() => setTaskId(task.id)}
            >
              <span className="review-step-no">{task.status === 'done' ? '✓' : index + 1}</span>
              {task.label}
            </button>
          ))}
        </div>

        {seal && toast ? (
          <div className={`review-seal-toast ${seal.backfilled ? 'is-mend' : 'is-burst'}`} role="status">
            <span className="review-seal-mark" aria-hidden="true">
              {seal.backfilled ? null : (
                <span className="review-day-sparks">
                  {Array.from({ length: 8 }).map((_, spark) => (
                    <i key={spark} />
                  ))}
                </span>
              )}
            </span>
            <span>{toast}</span>
          </div>
        ) : toast ? (
          <div className="notice review-notice">{toast}</div>
        ) : null}
        {error ? <div className="notice notice-error">{error}</div> : null}

        <div
          className={`review-runner-body ${activeTask?.kind === 'inference' ? 'is-clue-stage' : ''} ${
            activeTask?.kind === 'feynman' ? 'is-feynman-stage' : ''
          }`}
        >
          {busy && !data ? <p className="muted">正在准备内容…</p> : null}
          {!data || !activeTask ? null : activeTask.kind === 'inference' ? (
            data.inferMode === 'synthesis' && data.infer ? (
              <CardGameStage
                key={`${data.task.id}-${data.infer.roundIndex}`}
                taskId={data.task.id}
                initial={data.infer}
                onDone={(message) => {
                  setToast(message);
                  void refreshRound();
                }}
                onPause={() => void pauseAndExit()}
                onExit={() => void pauseAndExit()}
              />
            ) : (
              <ClueStage
                key={data.task.id}
                task={data.task}
                initial={data}
                onDone={(message) => {
                  setToast(message);
                  void refreshRound();
                }}
              />
            )
          ) : activeTask.kind === 'mindmap' ? (
            <div className="review-panel">
              <p className="muted">先看导图，薄弱点会用强调色标出；看完点下面按钮。</p>
              {data.mindmap ? (
                <MindMapView
                  map={data.mindmap}
                  taskId={data.task.id}
                  courseId={data.course.id}
                  roundNo={data.round.roundNo}
                  mindmapPath={data.mindmapPath}
                />
              ) : (
                <p className="muted">导图生成中…</p>
              )}
              <button className="btn btn-primary" disabled={busy} onClick={() => void completeCurrent()}>
                我看完了
              </button>
            </div>
          ) : activeTask.kind === 'feynman' ? (
            <FeynmanStage
              key={data.task.id}
              data={data}
              onDone={async () => {
                setToast('讲解已记入本轮复习');
                await refreshRound();
              }}
            />
          ) : activeTask.kind === 'summary' ? (
            <div className="review-panel">
              <p>{data.summary?.text || '四轮复习已完成。'}</p>
              <div className="review-summary-rounds">
                {(data.summary?.rounds || []).map((row) => (
                  <span key={row.roundNo} className="badge">
                    第 {row.roundNo} 轮 · {ROUND_STATUS[row.status] || row.status}
                    {row.score == null ? '' : ` · ${row.score}`}
                  </span>
                ))}
              </div>
              <button className="btn btn-primary" disabled={busy} onClick={() => void completeCurrent()}>
                完成复习
              </button>
            </div>
          ) : (
            <div className="review-panel">
              <div className="review-q-head">
                <span className="muted">
                  已答 {Object.keys(feedback).length}/{data.questions?.length || 0}
                </span>
                {data.course.kpCount === 0 ? <span className="badge badge-idle">知识点不足</span> : null}
              </div>
              {practiceNotice ? <div className="notice review-practice-notice">{practiceNotice}</div> : null}
              {(data.questions || []).map((question) => (
                <div
                  key={question.id}
                  className="review-q"
                  onFocusCapture={() => markStarted(question.id)}
                  onPasteCapture={() => markPasted(question.id)}
                >
                  <div className="review-q-stem">
                    {question.seq}. {question.stem}
                  </div>
                  {question.subtype === 'code_cloze' && question.payload ? (
                    <CodeClozeQuestion
                      payload={question.payload as CodeClozePayload}
                      value={Array.isArray(answers[question.id]) ? (answers[question.id] as string[]) : []}
                      lang={codeLang}
                      loading={codeLangLoading === question.id}
                      disabled={Boolean(feedback[question.id])}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [question.id]: next }))}
                      onPickLang={(next) => void switchCodeLang(question, next)}
                    />
                  ) : question.subtype === 'step_order' && question.payload ? (
                    <StepOrderQuestion
                      payload={question.payload as StepOrderPayload}
                      value={Array.isArray(answers[question.id]) ? (answers[question.id] as string[]) : []}
                      disabled={Boolean(feedback[question.id])}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [question.id]: next }))}
                    />
                  ) : question.subtype === 'formula_cloze' && question.payload ? (
                    <FormulaClozeQuestion
                      payload={question.payload as FormulaClozePayload}
                      value={Array.isArray(answers[question.id]) ? (answers[question.id] as string[]) : []}
                      disabled={Boolean(feedback[question.id])}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [question.id]: next }))}
                    />
                  ) : question.subtype === 'bug_hunt' && question.payload ? (
                    <BugHuntQuestion
                      payload={question.payload as BugHuntPayload}
                      value={
                        (answers[question.id] as BugHuntValue | undefined) || { locate: null, value: '' }
                      }
                      disabled={Boolean(feedback[question.id])}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [question.id]: next }))}
                    />
                  ) : question.subtype === 'case_apply' && question.payload ? (
                    <CaseApplyQuestion
                      payload={question.payload as CaseApplyPayload}
                      stem={question.stem}
                      value={
                        (answers[question.id] as number | number[] | null | undefined) ?? null
                      }
                      disabled={Boolean(feedback[question.id])}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [question.id]: next }))}
                    />
                  ) : question.type === 'single' || question.type === 'multi' ? (
                    <div className="review-options">
                      {question.options.map((option, index) => {
                        const checked =
                          question.type === 'single'
                            ? Number(answers[question.id]) === index
                            : Array.isArray(answers[question.id]) && (answers[question.id] as number[]).includes(index);
                        return (
                          <label key={index} className={`review-option ${checked ? 'is-picked' : ''}`}>
                            <input
                              type={question.type === 'single' ? 'radio' : 'checkbox'}
                              name={`q-${question.id}`}
                              checked={checked}
                              disabled={Boolean(feedback[question.id])}
                              onChange={(event) => {
                                setAnswers((prev) => {
                                  if (question.type === 'single') return { ...prev, [question.id]: index };
                                  const list = new Set<number>(
                                    Array.isArray(prev[question.id]) ? (prev[question.id] as number[]) : []
                                  );
                                  if (event.target.checked) list.add(index);
                                  else list.delete(index);
                                  return { ...prev, [question.id]: [...list].sort((a, b) => a - b) };
                                });
                              }}
                            />
                            <span>{option}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <textarea
                      rows={question.type === 'code' ? 5 : 3}
                      value={String(answers[question.id] || '')}
                      disabled={Boolean(feedback[question.id])}
                      onChange={(event) => setAnswers((prev) => ({ ...prev, [question.id]: event.target.value }))}
                      placeholder={question.type === 'code' ? '写出关键代码或步骤…' : '用自己的话作答…'}
                    />
                  )}
                  {feedback[question.id] ? (
                    <div className={`review-feedback ${feedback[question.id].correct ? 'is-ok' : 'is-bad'}`}>
                      {feedback[question.id].correct ? (feedback[question.id].message ? '已通过' : '正确') : '再想想'}
                      {feedback[question.id].message ? ` · ${feedback[question.id].message}` : ''}
                      {!isPracticeQuestion(question) && feedback[question.id].explanation
                        ? ` · ${feedback[question.id].explanation}`
                        : null}
                    </div>
                  ) : (
                    <button className="btn btn-primary" disabled={busy} onClick={() => void submitQuestion(question)}>
                      提交本题
                    </button>
                  )}
                </div>
              ))}
              {data.questions?.length === 0 ? (
                <p className="muted">
                  {data.emptyState?.message || '这一轮暂时没有可用题目，请稍后重建知识点。'}
                </p>
              ) : null}
              {activeTask.status === 'done' ? <p className="muted">本任务已完成。</p> : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function shiftWeekDay(key: string, delta: number) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const date = new Date(y, m - 1, d + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function weeklyRangeText(startKey?: string, endKey?: string) {
  if (!startKey || !endKey) return '';
  return `${startKey.slice(5)} 至 ${shiftWeekDay(endKey, -1).slice(5)}`;
}

function weeklyDuration(seconds?: number | null) {
  if (seconds == null) return '—';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function weeklyDeltaLine(facts: WeeklyFacts) {
  const parts: string[] = [];
  const push = (label: string, value: number | null, format: (n: number) => string) => {
    if (value == null) return;
    parts.push(`${label} ${value > 0 ? '+' : ''}${format(value)}`);
  };
  push('在场', facts.compare.sessionSeconds.delta, (n) => weeklyDuration(Math.abs(n)));
  push('学习天数', facts.compare.studyDays.delta, String);
  push('新增知识点', facts.compare.kpAdded.delta, String);
  push('打卡', facts.compare.checkinDays.delta, String);
  return parts.length ? `较上周：${parts.join(' · ')}` : '上周暂无可比数据。';
}

/** 复习页本周复盘：与资料页卡片、桌宠播报共用 report.weekly.get 的同一份事实 */
function WeeklyReviewCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<WeeklyReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function load() {
    try {
      const res = await window.cc.weeklyReportGet();
      setData(res);
    } catch {
      setNote('周报读取失败，稍后再试。');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  async function generate(useLlm: boolean) {
    setBusy(true);
    setNote(null);
    try {
      const res = await window.cc.weeklyReportGenerate({ useLlm });
      if (res?.ok) {
        setData(res);
        if (useLlm && res.llm && !res.llm.ok) setNote('润色未通过数字校验，已回退本地模板。');
      } else {
        setNote(res?.message || '生成失败');
      }
    } finally {
      setBusy(false);
    }
  }

  const facts = data?.facts;
  return (
    <details className="card weekly-detail" open>
      <summary>
        <h2>本周复盘</h2>
        <span className="muted">{data ? weeklyRangeText(data.weekStart, data.weekEnd) : '加载中…'}</span>
      </summary>
      <div className="weekly-detail-body">
        {note ? <div className="notice">{note}</div> : null}
        {!facts ? (
          <p className="muted">正在汇总本周学习与复习记录…</p>
        ) : !facts.hasData ? (
          <p className="muted">本周还没有可统计的学习记录；看课或完成复习后这里会自动更新。</p>
        ) : (
          <>
            <p className="weekly-narrative">{data?.narrative}</p>
            <div className="weekly-stats">
              <div className="weekly-stat">
                <strong>{facts.study.days ?? '—'}</strong>
                <span>学习天数</span>
              </div>
              <div className="weekly-stat">
                <strong>{weeklyDuration(facts.session.onSiteSeconds)}</strong>
                <span>在场时长</span>
              </div>
              <div className="weekly-stat">
                <strong>{facts.kp.added ?? '—'}</strong>
                <span>新增知识点</span>
              </div>
              <div className="weekly-stat">
                <strong>{facts.checkin.days == null ? '—' : `${facts.checkin.days}/${facts.checkin.total}`}</strong>
                <span>复习打卡</span>
              </div>
              <div className="weekly-stat">
                <strong>{facts.task.rate == null ? '—' : `${Math.round(facts.task.rate * 100)}%`}</strong>
                <span>任务完成</span>
              </div>
              <div className="weekly-stat">
                <strong>{facts.completion.count ?? '—'}</strong>
                <span>四轮完成</span>
              </div>
            </div>
            <p className="muted weekly-caveat">
              时长口径：会话墙钟（单次最多 4 小时），含暂停/挂机，不等同于有效观看时长。
              {facts.task.partial ? ' 部分轮次尚未开始，任务完成率仅供参考。' : ''}
            </p>
            <div className="weekly-weak">
              <strong>薄弱章节</strong>
              {facts.weak.length ? (
                <ul>
                  {facts.weak.map((item) => (
                    <li key={`${item.courseId || 0}-${item.kpId || 0}-${item.kpTitle}`}>
                      {item.kpTitle}
                      <span className="muted">
                        {item.courseTitle ? ` · ${item.courseTitle}` : ''} · {item.count} 次
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">本周没有新增或仍待解决的薄弱章节。</p>
              )}
            </div>
            <p className="muted">{weeklyDeltaLine(facts)}</p>
            <div className="weekly-actions">
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void load()}>
                刷新
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void generate(false)}>
                重新生成
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void generate(true)}>
                DeepSeek 润色（可选）
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  );
}

export function ReviewPage() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runner, setRunner] = useState<{ round: ReviewRound; initialTaskId: number | null } | null>(null);
  const [seal, setSeal] = useState<CheckinSeal | null>(null);
  const pendingSeal = useRef<CheckinSeal | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = (await window.cc.reviewBootstrap()) as Bootstrap;
      if (!res?.ok) setError(res?.message || '复习数据加载失败');
      else setData(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!seal) return;
    const timer = window.setTimeout(() => setSeal(null), 900);
    return () => window.clearTimeout(timer);
  }, [seal]);

  async function start(item: TodayItem) {
    setBusy(true);
    setError(null);
    try {
      const res = await window.cc.reviewStartRound({ courseId: item.courseId });
      if (!res?.ok) {
        setError(res?.message || '无法开始复习');
        return;
      }
      setRunner({
        round: res.round as ReviewRound,
        initialTaskId: res.currentTaskId == null ? null : Number(res.currentTaskId)
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page review-page">
      <div className="page-head">
        <div>
          <h1>复习</h1>
          <p className="muted">间隔重复 · D+1 / D+3 / D+7 / D+15；当天全部任务完成才算打卡。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn btn-ghost" disabled={loading} onClick={() => void load()}>
            刷新
          </button>
        </div>
      </div>

      {error ? <div className="notice notice-error">{error}</div> : null}
      {loading && !data ? <p className="muted">正在加载复习计划…</p> : null}

      {data ? (
        <div className="review-layout">
          <CalendarCard calendar={data.calendar} seal={seal} />
          <WeeklyReviewCard refreshKey={data.calendar.checkedCount} />
          <PlanCard
            items={data.todayPlan}
            plans={data.fullPlan}
            completions={data.completions}
            onStart={start}
            busy={busy}
          />
        </div>
      ) : null}

      {runner ? (
        <Runner
          round={runner.round}
          initialTaskId={runner.initialTaskId}
          onClose={() => {
            setSeal(pendingSeal.current);
            pendingSeal.current = null;
            setRunner(null);
            void load();
          }}
          onCheckin={(next) => {
            pendingSeal.current = next;
          }}
          onRefresh={load}
        />
      ) : null}
    </div>
  );
}
