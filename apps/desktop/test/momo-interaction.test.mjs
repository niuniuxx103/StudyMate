/**
 * 墨墨交互层纯函数单测：node --test apps/desktop/test/*.test.mjs
 * 只依赖 momo-interaction.ts / momo-actions.ts，不加载 three / DOM。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CLICK_REACTIONS,
  DIZZY_DURATION_MS,
  HOVER_ENTER_DELAY_MS,
  HOVER_EXPRESSION,
  HOVER_MOODS,
  HOVER_REENTER_COOLDOWN_MS,
  HOVER_SWITCH_MAX_MS,
  MOUTH_TILE_COUNT,
  createClickDirector,
  createHoverDirector,
  dizzyPose,
  dragIntensity,
  dragPose,
  edgePeekPose,
  edgeProximity,
  isFling,
  isValidMouthTile,
  matchInteraction,
  measureFling
} from '../src/renderer/src/moling/momo-interaction.ts';
import { ACTIONS, ACTION_ORDER } from '../src/renderer/src/moling/momo-actions.ts';

const ALLOWED_EXPRESSIONS = [
  'idle',
  'listening',
  'thinking',
  'answering',
  'error',
  'sleeping',
  'happy',
  'surprised',
  'confused'
];

const MOUTH_JSON = JSON.parse(
  readFileSync(new URL('../resources/brand/momo/mouth.json', import.meta.url), 'utf8')
);

function sequence(values) {
  let index = 0;
  return () => values[index++ % values.length];
}

test('悬停表情：3 种情绪，全部落在已有表情表内', () => {
  assert.equal(HOVER_MOODS.length, 3);
  for (const mood of HOVER_MOODS) {
    assert.ok(ALLOWED_EXPRESSIONS.includes(HOVER_EXPRESSION[mood]));
  }
});

test('悬停导演：进入有延时、情绪不连续重复、离开回 idle', () => {
  const director = createHoverDirector(sequence([0.1, 0.9, 0.35, 0.7]));
  const enterAt = 1000;
  const idle = director.update(enterAt, { hovering: false, suspended: false });
  assert.deepEqual(idle, { mood: null, changed: false, blink: false });

  const entering = director.update(enterAt, { hovering: true, suspended: false });
  assert.equal(entering.mood, null, '刚进入不应立刻换表情');
  const tooEarly = director.update(enterAt + 40, { hovering: true, suspended: false });
  assert.equal(tooEarly.mood, null);

  const first = director.update(enterAt + HOVER_ENTER_DELAY_MS + 1, { hovering: true, suspended: false });
  assert.ok(HOVER_MOODS.includes(first.mood));
  assert.equal(first.changed, true);
  assert.equal(first.blink, true);

  const hold = director.update(enterAt + HOVER_ENTER_DELAY_MS + 2, { hovering: true, suspended: false });
  assert.equal(hold.changed, false);

  const switched = director.update(
    enterAt + HOVER_ENTER_DELAY_MS + 1 + HOVER_SWITCH_MAX_MS + 10,
    { hovering: true, suspended: false }
  );
  assert.notEqual(switched.mood, first.mood);

  const left = director.update(enterAt + 10_000, { hovering: false, suspended: false });
  assert.equal(left.mood, null);
  assert.equal(left.changed, true);
  assert.equal(director.current(), null);
});

test('悬停导演：离开后冷却内重新进入不会立刻换表情', () => {
  const director = createHoverDirector(sequence([0.2, 0.8]));
  const enterAt = 500;
  director.update(enterAt, { hovering: true, suspended: false });
  const first = director.update(enterAt + HOVER_ENTER_DELAY_MS + 1, { hovering: true, suspended: false });
  assert.ok(first.mood);

  const leftAt = enterAt + 5000;
  director.update(leftAt, { hovering: false, suspended: false });

  const reenter = director.update(leftAt + 100, { hovering: true, suspended: false });
  assert.equal(reenter.mood, null);

  const later = director.update(
    leftAt + 100 + HOVER_REENTER_COOLDOWN_MS + HOVER_ENTER_DELAY_MS + 20,
    { hovering: true, suspended: false }
  );
  assert.ok(HOVER_MOODS.includes(later.mood));
});

test('悬停导演：挂起（拖动/晕眩）时不换情绪，恢复后可继续', () => {
  const director = createHoverDirector(sequence([0.5, 0.1]));
  director.update(0, { hovering: true, suspended: false });
  const first = director.update(HOVER_ENTER_DELAY_MS + 1, { hovering: true, suspended: false });
  assert.ok(first.mood);
  const suspended = director.update(HOVER_ENTER_DELAY_MS + 500, { hovering: false, suspended: true });
  assert.equal(suspended.mood, null);
});

test('点击反馈：不连续重复，且受冷却限制', () => {
  const director = createClickDirector(sequence([0, 0, 0, 0, 0, 0]));
  const first = director.pick(1000);
  assert.ok(CLICK_REACTIONS.includes(first));
  assert.equal(director.pick(1100), null, '冷却内不应再触发');
  let last = first;
  for (let i = 0; i < 40; i += 1) {
    const next = director.pick(2000 + i * 1000);
    assert.ok(CLICK_REACTIONS.includes(next));
    assert.notEqual(next, last);
    last = next;
  }
});

test('点击动作只用已有动作库，且嘴型落在 mouth.json 的 9 格内', () => {
  assert.equal(MOUTH_JSON.count, MOUTH_TILE_COUNT);
  assert.equal(MOUTH_JSON.tiles.length, MOUTH_TILE_COUNT);
  for (const name of CLICK_REACTIONS) {
    assert.ok(ACTION_ORDER.includes(name), `${name} 必须在动作库内`);
    assert.ok(ACTIONS[name].duration <= 2.0, `${name} 必须是短反馈动作`);
    if (typeof ACTIONS[name].mouthTile === 'number') {
      assert.ok(isValidMouthTile(ACTIONS[name].mouthTile), `${name} 嘴型越界`);
    }
  }
  assert.equal(isValidMouthTile(0), true);
  assert.equal(isValidMouthTile(8), true);
  assert.equal(isValidMouthTile(9), false);
  assert.equal(isValidMouthTile(-1), false);
  assert.equal(isValidMouthTile(1.5), false);
});

test('拖动姿态：速度越快，挤压/外张/摆幅越大且不越界', () => {
  const slow = dragPose(150, 1, 0, 0.4);
  const fast = dragPose(2200, 1, 0, 0.4);
  assert.ok(Math.abs(fast.squash) > Math.abs(slow.squash));
  assert.ok(fast.spread > slow.spread);
  assert.ok(Math.abs(fast.tiltZ) > Math.abs(slow.tiltZ));
  assert.equal(dragIntensity(0), 0);
  assert.equal(dragIntensity(99999), 1);
  for (const pose of [slow, fast, dragPose(900, -1, 1, 1.7)]) {
    assert.ok(pose.spread >= 0 && pose.spread <= 1);
    assert.ok(Math.abs(pose.tiltZ) <= 0.3 + 1e-9);
    assert.ok(Math.abs(pose.tiltX) <= 0.22 + 1e-9);
    assert.ok(Math.abs(pose.swayZ) <= 0.05 + 1e-9);
    assert.ok(Math.abs(pose.swayX) <= 0.035 + 1e-9);
  }
});

test('甩动判定：按最近窗口计算速度并识别快速甩动', () => {
  const samples = [
    { t: 0, x: 0, y: 0 },
    { t: 50, x: 100, y: 0 },
    { t: 100, x: 200, y: 0 }
  ];
  const fling = measureFling(samples, 100);
  assert.equal(fling.speed, 2000);
  assert.equal(fling.dirX, 1);
  assert.equal(isFling(fling.speed), true);
  assert.equal(isFling(1000), false);

  const stale = measureFling(
    [
      { t: 0, x: 0, y: 0 },
      { t: 100, x: 200, y: 0 }
    ],
    900
  );
  assert.equal(stale.speed, 0, '窗口外的旧位移不应参与甩动判定');
});

test('晕眩：强度在 2 秒内严格归零', () => {
  const start = dizzyPose(0);
  assert.equal(start.active, true);
  assert.ok(start.amount < 0.05);
  const mid = dizzyPose(320);
  assert.equal(mid.active, true);
  assert.ok(mid.amount > 0.5);
  assert.ok(Math.abs(mid.tiltZ) <= 0.17 + 1e-9);
  const end = dizzyPose(DIZZY_DURATION_MS);
  assert.deepEqual(end, { active: false, amount: 0, squash: 0, tiltZ: 0, tiltX: 0, lift: 0, spin: 0 });
  assert.deepEqual(dizzyPose(DIZZY_DURATION_MS + 5000), end);
});

test('贴边：识别最近边缘并给出向内探头姿态', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  const left = edgeProximity(10, 500, area);
  assert.equal(left.edge, 'left');
  assert.ok(left.depth > 0.7 && left.depth <= 1);
  const right = edgeProximity(1912, 500, area);
  assert.equal(right.edge, 'right');
  const top = edgeProximity(900, 8, area);
  assert.equal(top.edge, 'top');
  const bottom = edgeProximity(900, 1072, area);
  assert.equal(bottom.edge, 'bottom');
  assert.deepEqual(edgeProximity(960, 540, area), { edge: null, depth: 0 });

  const leftPose = edgePeekPose(left);
  assert.ok(leftPose.tiltZ < 0, '左边缘要往屏幕内侧（右）倾');
  assert.ok(leftPose.gazeX < 0, '左边缘要往屏幕内侧看');
  assert.ok(edgePeekPose(right).tiltZ > 0);
  assert.ok(edgePeekPose(top).tiltX > 0);
  assert.ok(edgePeekPose(bottom).tiltX < 0);
  assert.deepEqual(edgePeekPose({ edge: null, depth: 1 }), {
    tiltZ: 0,
    tiltX: 0,
    gazeX: 0,
    gazeY: 0,
    spread: 0,
    lift: 0
  });
});

test('matcher：晕眩 > 贴边 > 拖动 > 按下 > 悬停 > 待机', () => {
  const base = { hovering: false, pressed: false, dragging: false, edge: false, dizzy: false };
  assert.equal(matchInteraction(base).mode, 'idle');
  assert.equal(matchInteraction({ ...base, hovering: true }).mode, 'hover');
  assert.equal(matchInteraction({ ...base, hovering: true, pressed: true }).mode, 'press');
  assert.equal(matchInteraction({ ...base, pressed: true, dragging: true }).mode, 'drag');
  assert.equal(matchInteraction({ ...base, dragging: true, edge: true }).mode, 'edge');
  const dizzy = matchInteraction({ ...base, hovering: true, dragging: true, edge: true, dizzy: true });
  assert.equal(dizzy.mode, 'fling');
  assert.ok(dizzy.priority >= matchInteraction({ ...base, dragging: true }).priority);
});
