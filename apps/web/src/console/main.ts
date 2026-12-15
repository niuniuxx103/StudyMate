import './console.css';

import skin0 from '@resources/brand/pseudo3d/preview.png';
import skin1 from '@resources/brand/skins/lilac-glasses/flat.png';
import skin2 from '@resources/brand/skins/rain-frog/flat.png';
import skin3 from '@resources/brand/skins/orange-hat/flat.png';
import skin4 from '@resources/brand/skins/snow-bunny/flat.png';
import skin5 from '@resources/brand/skins/round-glasses/flat.png';

import { boostPixelRatio, PetStage, ZOOM } from './stage';
import { FX, Windows, type WinId } from './windows';
import { mountControls, KEY_HINT } from './controls';
import { createScenes } from './scenes';
import { ACTIONS } from '@renderer/moling/momo-actions';
import { BUBBLES } from './fixtures';

boostPixelRatio();

const SKINS = [
  { name: '默认蛙', src: skin0 },
  { name: '紫框蛙', src: skin1 },
  { name: '雨衣蛙', src: skin2 },
  { name: '橙帽蛙', src: skin3 },
  { name: '垂耳兔', src: skin4 },
  { name: '圆镜兔', src: skin5 }
];

const stageEl = document.getElementById('stage') as HTMLElement;
const viewport = document.getElementById('viewport') as HTMLElement;
const consoleEl = document.getElementById('console') as HTMLElement;
const petSlot = document.getElementById('pet-slot') as HTMLElement;

/** ?bare=1：只留舞台，用于录屏。 */
const params = new URLSearchParams(location.search);
const bare = params.get('bare') === '1';
if (bare) consoleEl.classList.add('hidden');

function fitStage() {
  const k = Math.min(viewport.clientWidth / 1920, viewport.clientHeight / 1080);
  if (!Number.isFinite(k) || k <= 0) return;
  stageEl.style.transform = `translate(-50%, -50%) scale(${k})`;
  stageEl.dataset.k = String(k);
}
window.addEventListener('resize', fitStage);
// 布局稳定后再量一次：首帧 clientWidth 可能还是 0 / 旧值
requestAnimationFrame(fitStage);
new ResizeObserver(fitStage).observe(viewport);
fitStage();

// ---------------------------------------------------------------- 舞台对象

const pet = new PetStage(petSlot, document.getElementById('pet-stage') as HTMLElement);
const petPos = { x: 1290, y: 640, ball: ZOOM.mid };
pet.setPosition(petPos.x, petPos.y);
pet.setZoom('mid');

const fx = new FX(document.getElementById('fx') as HTMLCanvasElement);

const toStage = (cx: number, cy: number): [number, number] => {
  const r = stageEl.getBoundingClientRect();
  const k = Number(stageEl.dataset.k || '1');
  return [(cx - r.left) / k, (cy - r.top) / k];
};

// 皮肤陈列条
const strip = document.createElement('div');
strip.className = 'skin-strip';
strip.innerHTML = SKINS.map(
  (s) => `<div class="skin-cell"><img src="${s.src}" alt="${s.name}" /><span>${s.name}</span></div>`
).join('');
stageEl.appendChild(strip);

// ---------------------------------------------------------------- 状态

let statusText = '就绪';
function status(t: string) {
  statusText = t;
  const el = document.getElementById('c-state');
  if (el) el.textContent = t;
}

function expr(name: string) {
  pet.get?.setExpression(name as never);
  status(`表情 · ${name}`);
}

function act(name: string | null) {
  if (!pet.get?.play) return;
  if (!name) {
    pet.get.play(null);
    status('动作 · 停');
    return;
  }
  pet.get.play(name as never);
  status(`动作 · ${(ACTIONS as Record<string, { label: string }>)[name]?.label ?? name}`);
}

function fadePet(v: number, ms = 400) {
  petSlot.style.transition = ms ? `opacity ${ms}ms ease` : 'none';
  petSlot.style.opacity = String(v);
}

function skin(mode: 'off' | 'strip' | number) {
  if (mode === 'off') {
    strip.classList.remove('on');
    petSlot.style.opacity = '1';
    status('形象 · 墨墨');
    return;
  }
  if (mode === 'strip') {
    strip.classList.add('on');
    petSlot.style.opacity = '0';
    status('形象 · 六套陈列');
    return;
  }
  strip.classList.add('on');
  petSlot.style.opacity = '0';
  const cells = strip.querySelectorAll('.skin-cell');
  cells.forEach((c, i) => {
    (c as HTMLElement).style.opacity = i === mode ? '1' : '0.12';
  });
  status(`形象 · ${SKINS[mode]?.name ?? mode}`);
}

// ---------------------------------------------------------------- 三窗

const wins = new Windows({
  host: document.getElementById('win-host') as HTMLElement,
  bubbleHost: document.getElementById('bubble-host') as HTMLElement,
  fx,
  toStage,
  pet: petPos,
  onSpeak: (on, text, durationMs) => pet.get?.talk?.(on, { text, durationMs }),
  onExpression: (name) => pet.get?.setExpression(name as never),
  onPlay: (name) => act(name)
});

// ---------------------------------------------------------------- 场景

const scenes = createScenes({
  wins,
  setAvatar: async (a) => {
    await pet.mount(a);
    fadePet(1, 260);
    status(a === 'planet' ? '形态 · 星球' : '形态 · 墨墨');
  },
  setZoom: (z) => {
    pet.setZoom(z);
    petPos.ball = ZOOM[z];
  },
  setPosition: (where) => {
    petPos.x = where === 'center' ? 960 : 1290;
    petPos.y = where === 'center' ? 660 : 640;
    pet.setPosition(petPos.x, petPos.y);
  },
  expr,
  act,
  fadePet,
  skin: (m) => skin(m),
  status
});

// ---------------------------------------------------------------- 指令分发

async function dispatch(cmd: string) {
  if (cmd.startsWith('scene:')) {
    const id = cmd.slice(6);
    await (scenes as unknown as Record<string, () => Promise<void>>)[id]?.();
    return;
  }
  const [head, ...rest] = cmd.split(':');
  const arg = rest.join(':');

  switch (head) {
    case 'avatar': {
      const a = arg === 'planet' ? 'planet' : 'momo';
      // 切形态前先收起皮肤条，否则六套立绘会和 3D 形象叠在一起
      skin('off');
      if (pet.current === a) return;
      status(`切换形态 · ${a}`);
      await pet.mount(a);
      fadePet(1, 260);
      return;
    }
    case 'zoom': {
      pet.setZoom(arg as 'far');
      petPos.ball = ZOOM[arg as 'far'] ?? ZOOM.mid;
      status(`景别 · ${arg}`);
      return;
    }
    case 'pos': {
      petPos.x = arg === 'center' ? 960 : 1290;
      petPos.y = arg === 'center' ? 660 : 640;
      pet.setPosition(petPos.x, petPos.y);
      status(`位置 · ${arg}`);
      return;
    }
    case 'expr':
      expr(arg);
      return;
    case 'act':
      act(arg === 'stop' ? null : arg);
      return;
    case 'bubble': {
      if (arg === 'hide') {
        wins.hideBubble();
        status('气泡 · 收起');
        return;
      }
      if (arg === 'custom') {
        const input = document.getElementById('bubble-text') as HTMLInputElement | null;
        const text = (input?.value || '').trim() || BUBBLES[0];
        wins.showBubble(text);
        status('气泡 · 自定义');
        return;
      }
      wins.showBubble(BUBBLES[Number(arg)] ?? BUBBLES[0]);
      status(`气泡 · ${Number(arg) + 1}`);
      return;
    }
    case 'panel': {
      if (arg === 'open') wins.open('panel');
      else if (arg === 'close') wins.close('panel');
      else wins.setPanelMode(arg as never);
      status(`重点面板 · ${arg}`);
      return;
    }
    case 'note': {
      if (arg === 'open') wins.open('note');
      else if (arg === 'close') wins.close('note');
      else if (arg === 'type') wins.typeNote('循环队列判满要留一个空位，笔记里标一下。');
      else if (arg === 'save') wins.saveNote();
      else if (arg === 'del') wins.deleteNote(1);
      else if (arg === 'undo') wins.deleteNote(0);
      else if (arg.startsWith('filter:')) wins.setNoteFilter(arg.slice(7) as never);
      status(`笔记本 · ${arg}`);
      return;
    }
    case 'ai': {
      if (arg === 'open') wins.open('ai');
      else if (arg === 'close') wins.close('ai');
      else if (arg === 'ask') wins.askAi();
      else if (arg === 'done') wins.stopAi();
      else if (arg === 'error') wins.showAiError();
      else if (arg === 'back') {
        wins.close('ai');
        setTimeout(() => wins.open('panel'), 120);
      } else if (arg === 'empty') {
        wins.resetAi();
        wins.open('ai');
      }
      status(`AI 对话 · ${arg}`);
      return;
    }
    case 'skin': {
      if (arg === 'off') skin('off');
      else if (arg === 'strip') skin('strip');
      else if (arg.startsWith('solo:')) skin(Number(arg.slice(5)));
      return;
    }
    case 'winscale': {
      wins.setScale(Number(arg) || 1);
      status(`浮窗缩放 · ${arg}×`);
      return;
    }
    case 'ui': {
      if (arg === 'fullscreen') {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
        status('全屏切换');
      } else if (arg === 'hide') {
        consoleEl.classList.add('hidden');
        status('面板已收起 · 按 H 恢复');
      } else if (arg === 'reset') {
        wins.close('panel', true);
        wins.close('note', true);
        wins.close('ai', true);
        wins.hideBubble();
        skin('off');
        pet.setZoom('mid');
        petPos.ball = ZOOM.mid;
        petPos.x = 1290;
        petPos.y = 640;
        pet.setPosition(petPos.x, petPos.y);
        fadePet(1, 0);
        expr('idle');
        status('已复位');
      } else if (arg === 'shows') {
        void scenes.s1().then(() => setTimeout(() => skin('strip'), 2600));
      }
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- 控制台

const controls = mountControls(consoleEl, {
  dispatch: (cmd) => {
    scenes.cancel();
    void dispatch(cmd);
  },
  status
});

// ---------------------------------------------------------------- 键盘

window.addEventListener('keydown', (ev) => {
  if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
  const k = ev.key.toLowerCase();
  if (k === 'h') {
    consoleEl.classList.toggle('hidden');
    return;
  }
  if (k === 'escape') {
    const top = wins.top as WinId | null;
    if (top) wins.close(top);
    return;
  }
  const cmd = controls.keymap[k];
  if (cmd) {
    ev.preventDefault();
    scenes.cancel();
    void dispatch(cmd);
  }
});

// ---------------------------------------------------------------- 启动

// 自动化 / 录制脚本入口（先挂上，不等 GLB）
(window as unknown as { __console: unknown }).__console = {
  dispatch,
  wins,
  pet,
  skin,
  status,
  getStatus: () => statusText,
  keyHint: KEY_HINT
};

wins.setPanelMode('list');
try {
  await pet.mount('momo');
  pet.get?.setExpression('idle');
  status('就绪 · 墨墨 3D 已加载');
} catch (err) {
  status(`加载失败：${String(err)}`);
  console.error(err);
}

/** ?do=a|b|c：按顺序执行指令，每步间隔 420ms（给验收截图与自动化用）。 */
const doList = params.get('do');
if (doList) {
  void (async () => {
    for (const cmd of doList.split('|')) {
      await dispatch(decodeURIComponent(cmd));
      await new Promise((r) => setTimeout(r, 420));
    }
  })();
}

// 自动化 / 录制脚本入口
(window as unknown as { __console: unknown }).__console = {
  dispatch,
  wins,
  pet,
  skin,
  status,
  getStatus: () => statusText,
  keyHint: KEY_HINT
};