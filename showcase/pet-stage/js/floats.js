/**
 * 三大悬浮窗：课程重点面板 / 笔记本 / AI 对话。
 * 外观直接复刻产品 class；这里用确定性时间轴驱动出现、收起与状态切换。
 */
import {
  clamp,
  easeInCubic,
  easeOutCubic,
  pulse,
  smoothstep,
  windowState
} from './timeline.js';

const RECTS = {
  panel: { x: 1064, y: 286, w: 504, h: 600 },
  note: { x: 472, y: 286, w: 504, h: 600 },
  ai: { x: 1064, y: 286, w: 504, h: 600 },
  bubble: { x: 1490, y: 392, w: 360, h: 144 }
};

const PET_CENTER = { x: 1760, y: 730 };

const CURSOR_PATH = [
  { t: 0.2, x: 320, y: 930 },
  { t: 1.8, x: 1200, y: 860 },
  { t: 2.1, x: 1380, y: 840 },
  { t: 5.2, x: 1080, y: 700 },
  { t: 6.3, x: 655, y: 378 },
  { t: 6.85, x: 760, y: 790 },
  { t: 7.85, x: 938, y: 850 },
  { t: 8.4, x: 930, y: 528 },
  { t: 9.25, x: 936, y: 334 },
  { t: 10.1, x: 1300, y: 836 },
  { t: 11.45, x: 1180, y: 846 },
  { t: 14.5, x: 1468, y: 334 },
  { t: 15.9, x: 1527, y: 326 },
  { t: 17.0, x: 1980, y: 1130 }
];

const CLICKS = [
  { t: 6.32, x: 655, y: 378 },
  { t: 7.88, x: 938, y: 850 },
  { t: 8.43, x: 930, y: 528 },
  { t: 9.3, x: 936, y: 334 },
  { t: 10.18, x: 1300, y: 836 },
  { t: 14.55, x: 1468, y: 334 },
  { t: 15.95, x: 1527, y: 326 }
];

const NOTE_TEXT = 'λ 的几何意义：只拉伸，不转向。';
const AI_Q2 = '那什么时候可以对角化？';
const AI_A2 = '有 n 个线性无关的特征向量时，A 可相似对角化：P⁻¹AP = Λ。依据 12:31 的课件页。';

function el(id) {
  return document.getElementById(id);
}

export function createFloats({ pet }) {
  const desk = el('desk');
  const petSlot = el('petFloats');
  const petCanvas = el('petFloatsCanvas');
  const panelHost = el('panelHost');
  const panel = panelHost.querySelector('.pet-panel');
  const panelMsg = el('panelMsg');
  const panelList = el('panelList');
  const kpCards = Array.from(panelList.querySelectorAll('.pet-kp'));
  const noteWin = el('noteWin');
  const noteShell = noteWin.querySelector('.float-shell');
  const noteCards = Array.from(el('noteList').querySelectorAll('.float-note-card'));
  const noteNew = el('noteNew');
  const noteInput = el('noteInput');
  const noteSend = el('noteSend');
  const noteUndo = el('noteUndo');
  const chips = Array.from(noteWin.querySelectorAll('.float-chip'));
  const aiWin = el('aiWin');
  const aiShell = aiWin.querySelector('.float-shell');
  const aiList = el('aiList');
  const aiQ2 = el('aiQuestion2');
  const aiA2 = el('aiAnswer2');
  const aiA2Text = el('aiAnswer2Text');
  const aiCite = el('aiCite');
  const aiCaret = el('aiCaret');
  const aiInput = el('aiInput');
  const aiSend = el('aiSend');
  const bubbleHost = el('bubbleHost');
  const bubble = bubbleHost.querySelector('.bubble');
  const bubbleText = el('bubbleText');
  const statePill = el('petStatePill');
  const statePillText = statePill.querySelector('b');

  const questionCard = noteCards.find((card) => card.dataset.kind === 'question');
  let lastPill = '';

  function petOpacity() {
    return 1;
  }

  function stateAt(t) {
    if (t >= 15.2 && t < 16.1) return { key: 'offline', label: '离线', cls: 'is-offline' };
    if (t >= 8.4 && t < 10.2) return { key: 'paused', label: '已暂停', cls: 'is-paused' };
    if (t >= 5.2 && t < 8.4) return { key: 'generating', label: '生成中', cls: 'is-generating' };
    if (t >= 1.0 && t < 15.2) return { key: 'capturing', label: '采集中', cls: '' };
    return null;
  }

  function moodAt(t) {
    if (t >= 5.2 && t < 8.4) return 'thinking';
    if (t >= 8.4 && t < 10.2) return 'paused';
    if (t >= 14.6 && t < 16.0) return 'happy';
    if (t >= 1.0 && t < 16.0) return 'listening';
    return 'idle';
  }

  function cursorAt(t) {
    if (t < CURSOR_PATH[0].t) return null;
    for (let i = 0; i < CURSOR_PATH.length - 1; i += 1) {
      const a = CURSOR_PATH[i];
      const b = CURSOR_PATH[i + 1];
      if (t >= a.t && t <= b.t) {
        const k = smoothstep(a.t, b.t, t);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
    }
    return { x: CURSOR_PATH[CURSOR_PATH.length - 1].x, y: CURSOR_PATH[CURSOR_PATH.length - 1].y };
  }

  function setTransform(node, { x = 0, y = 0, scale = 1 } = {}) {
    node.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
  }

  function render(t) {
    // 桌面背景：轻微推近
    desk.style.opacity = '0.62';
    desk.style.transform = `scale(${1 + 0.0045 * Math.sin((t / 18) * Math.PI)})`;

    // 课程重点面板
    const panelState = windowState(t, 1.0, 16.0, 0.32, 0.34);
    const panelEnter = easeOutCubic(panelState.enter);
    const panelExit = easeInCubic(1 - panelState.exit);
    const panelShiftX = (1 - panelEnter) * 26 + panelExit * 26;
    const panelScale = 1 - (1 - panelEnter) * 0.015 - panelExit * 0.03;
    const aiOverlay = smoothstep(10.0, 10.18, t) * (1 - smoothstep(14.58, 15.05, t));
    panel.style.opacity = String(panelState.opacity * (1 - aiOverlay));
    setTransform(panel, { x: panelShiftX - aiOverlay * 10, scale: panelScale - aiOverlay * 0.008 });
    panelMsg.style.display = t >= 8.55 && t < 10.1 ? 'block' : 'none';
    kpCards.forEach((card, index) => {
      card.classList.toggle('is-focus', index === 0 && t >= 2.2 && t < 5.0);
    });

    // 气泡
    const bubbleState = windowState(t, 2.2, 5.0, 0.24, 0.2);
    const bubbleEnter = easeOutCubic(bubbleState.enter);
    const bubbleExit = easeInCubic(1 - bubbleState.exit);
    bubble.style.opacity = String(bubbleState.opacity);
    setTransform(bubble, {
      y: (1 - bubbleEnter) * 8 - bubbleExit * 6,
      scale: 0.94 + bubbleEnter * 0.06 - bubbleExit * 0.03
    });

    // 笔记本
    const noteState = windowState(t, 5.6, 9.4, 0.36, 0.32);
    const noteEnter = easeOutCubic(noteState.enter);
    const noteExit = easeInCubic(1 - noteState.exit);
    noteShell.style.opacity = String(noteState.opacity);
    setTransform(noteShell, {
      y: (1 - noteEnter) * 12 - noteExit * 8,
      scale: 0.96 + noteEnter * 0.04 - noteExit * 0.03
    });

    const filter = t >= 6.6 && t < 7.2 ? 'question' : 'all';
    chips.forEach((chip) => chip.classList.toggle('is-on', chip.dataset.filter === filter));
    for (const card of noteCards) {
      if (card === noteNew) continue;
      const show = filter === 'all' || card.dataset.kind === filter;
      card.style.display = show ? '' : 'none';
    }
    const typing = clamp((t - 7.0) / 0.72);
    if (t >= 7.0 && t < 7.9) {
      noteInput.value = NOTE_TEXT.slice(0, Math.round(typing * NOTE_TEXT.length));
    } else if (t >= 7.9 || t < 7.0) {
      if (noteInput.value && t >= 7.9) noteInput.value = '';
    }
    noteSend.disabled = !noteInput.value.trim();
    noteNew.hidden = t < 7.95;
    questionCard.style.display =
      t >= 8.5 ? 'none' : filter === 'all' || questionCard.dataset.kind === filter ? '' : 'none';
    noteUndo.hidden = !(t >= 8.5 && t < 9.25);

    // AI 对话
    const aiState = windowState(t, 10.0, 14.6, 0.36, 0.32);
    const aiEnter = easeOutCubic(aiState.enter);
    const aiExit = easeInCubic(1 - aiState.exit);
    aiShell.style.opacity = String(aiState.opacity);
    setTransform(aiShell, {
      y: (1 - aiEnter) * 12 - aiExit * 8,
      scale: 0.96 + aiEnter * 0.04 - aiExit * 0.03
    });

    const q2Visible = t >= 11.6;
    aiQ2.hidden = !q2Visible;
    aiA2.hidden = t < 11.72;
    if (q2Visible) aiList.scrollTop = aiList.scrollHeight;

    if (t >= 11.45 && t < 11.62) aiInput.value = AI_Q2;
    else if (t >= 11.62) aiInput.value = '';
    else aiInput.value = '';

    const streamStart = 11.78;
    const streamEnd = 14.2;
    const streamProgress = clamp((t - streamStart) / (streamEnd - streamStart));
    aiA2Text.textContent = AI_A2.slice(0, Math.round(streamProgress * AI_A2.length));
    aiCite.hidden = streamProgress < 0.985;
    const streaming = t >= 11.72 && t < 14.2;
    aiWin.classList.toggle('is-streaming', streaming);
    aiSend.classList.toggle('is-stop', streaming);
    aiSend.textContent = streaming ? '停止' : '发送';

    // 桌宠状态与气泡文本
    const state = stateAt(t);
    const pillVisible = Boolean(state) && t >= 1.0 && t < 16.1;
    statePill.style.opacity = pillVisible ? String(0.92 * smoothstep(1.0, 1.4, t) * (1 - smoothstep(15.9, 16.1, t))) : '0';
    if (state) {
      if (lastPill !== state.key) {
        statePill.className = `pet-state-pill ${state.cls}`;
        statePillText.textContent = state.label;
        lastPill = state.key;
      }
    }

    // 桌宠
    petSlot.style.opacity = String(petOpacity(t));
    const cursor = cursorAt(t);
    const gazeX = cursor ? clamp((cursor.x - PET_CENTER.x) / 520, -1, 1) : Math.sin(t * 0.6) * 0.4;
    const gazeY = cursor ? clamp((cursor.y - PET_CENTER.y) / 420, -1, 1) : Math.cos(t * 0.5) * 0.25;
    const energy =
      1 +
      0.3 * pulse(t, 10.2, 0.5) +
      0.24 * pulse(t, 14.7, 0.45) +
      0.12 * pulse(t, 5.2, 0.6);
    pet.draw(t, {
      key: `floats-${Math.round(t * 30)}`,
      mood: moodAt(t),
      gazeX,
      gazeY,
      energy,
      trail: 0.62,
      floatAmp: 9,
      period: 18,
      blinkTimes: [3.2, 9.8, 15.4]
    });

    // 特效层参数
    const ops = {
      glows: [
        { start: 1.0, rect: RECTS.panel, duration: 0.8 },
        { start: 2.2, rect: RECTS.bubble, duration: 0.6 },
        { start: 5.6, rect: RECTS.note, duration: 0.8 },
        { start: 10.0, rect: RECTS.ai, duration: 0.8 }
      ],
      sweeps: [
        { start: 1.1, rect: RECTS.panel, duration: 0.9 },
        { start: 5.7, rect: RECTS.note, duration: 0.9 },
        { start: 10.1, rect: RECTS.ai, duration: 0.9 }
      ],
      dissolves: [
        { key: 'note', start: 9.4, rect: RECTS.note, duration: 0.62 },
        { key: 'ai', start: 14.6, rect: RECTS.ai, duration: 0.62 }
      ],
      scraps: [{ key: 'card-question', start: 8.5, rect: { x: 491, y: 497, w: 456, h: 86 }, duration: 1.05 }],
      rings: [
        { start: 5.2, x: PET_CENTER.x, y: PET_CENTER.y, r: 120, grow: 90, color: 'rgba(106, 155, 255, 0.55)' },
        { start: 8.4, x: PET_CENTER.x, y: PET_CENTER.y, r: 116, grow: 80, color: 'rgba(240, 201, 143, 0.55)' },
        { start: 10.2, x: PET_CENTER.x, y: PET_CENTER.y, r: 128, grow: 110, color: 'rgba(135, 235, 224, 0.62)' },
        { start: 14.7, x: PET_CENTER.x, y: PET_CENTER.y, r: 120, grow: 130, color: 'rgba(240, 201, 143, 0.5)' }
      ],
      cursorPath: CURSOR_PATH,
      clicks: CLICKS
    };

    return ops;
  }

  return { render, rects: RECTS, cursorPath: CURSOR_PATH };
}
