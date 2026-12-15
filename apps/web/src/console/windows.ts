/** 三个悬浮窗与气泡：按产品真实尺寸（336×400）与文案复刻，状态可按钮驱动。 */

import avatarUrl from '@resources/brand/momo/avatar-q-256.png';
import {
  AI_ANSWER,
  AI_ASK,
  AI_CITE,
  COURSE,
  KEY_POINTS,
  NOTES,
  NOTE_LABEL,
  type Note,
  type NoteKind
} from './fixtures';

export type WinId = 'panel' | 'note' | 'ai';
export type PanelMode = 'empty' | 'capturing' | 'generating' | 'list' | 'focus' | 'manual' | 'talk';

const WIN_TOP = 336;
const SLOT_X: Record<number, number[]> = { 1: [636], 2: [262, 636] };

const SCRAP_COLORS = ['#ffffff', '#f4fbf6', '#e8f6ec', '#c8e96b', '#9fd6b2', '#2f9e63'];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  rot: number;
  vr: number;
  color: string;
}

/** 舞台里的粒子层：纸屑与沙化共用。 */
export class FX {
  private ctx: CanvasRenderingContext2D;
  private parts: Particle[] = [];
  private raf = 0;
  private last = 0;
  private watchdog = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.canvas.width = 1920 * 1.5;
    this.canvas.height = 1080 * 1.5;
    this.ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.ctx.scale(1.5, 1.5);
  }

  add(list: Particle[]) {
    this.parts.push(...list);
    // 兜底：rAF 被节流（后台标签、headless）时也要自己收干净
    window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.clear(), 2600);
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  clear() {
    this.parts = [];
    this.ctx.clearRect(0, 0, 1920, 1080);
  }

  private tick = (now: number) => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, 1920, 1080);
    const alive: Particle[] = [];
    for (const p of this.parts) {
      p.life += dt;
      if (p.life >= p.max) continue;
      p.vy += 1400 * dt;
      p.vx *= 1 - 1.6 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      const k = 1 - p.life / p.max;
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 2.4);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.72);
      ctx.restore();
      alive.push(p);
    }
    this.parts = alive;
    if (alive.length) {
      this.raf = requestAnimationFrame(this.tick);
    } else {
      this.raf = 0;
      ctx.clearRect(0, 0, 1920, 1080);
    }
  };
}

function sand(x: number, y: number, w: number, h: number, n = 300): Particle[] {
  const out: Particle[] = [];
  for (let i = 0; i < n; i += 1) {
    const px = x + Math.random() * w;
    const py = y + Math.random() * h;
    out.push({
      x: px,
      y: py,
      vx: (Math.random() - 0.5) * 150,
      vy: 30 + Math.random() * 90,
      life: Math.random() * 0.34,
      max: 1.0 + Math.random() * 0.5,
      size: 1.8 + Math.random() * 2.6,
      rot: Math.random() * 6,
      vr: (Math.random() - 0.5) * 8,
      color: Math.random() < 0.08 ? '#cfe9a8' : Math.random() < 0.62 ? '#ffffff' : '#eef6f1'
    });
  }
  return out;
}

function scraps(x: number, y: number, w: number, h: number, n = 180): Particle[] {
  const out: Particle[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({
      x: x + Math.random() * w,
      y: y + Math.random() * h,
      vx: (Math.random() - 0.5) * 260,
      vy: -60 - Math.random() * 160,
      life: 0,
      max: 0.9 + Math.random() * 0.5,
      size: 3 + Math.random() * 5,
      rot: Math.random() * 6,
      vr: (Math.random() - 0.5) * 10,
      color: SCRAP_COLORS[(Math.random() * SCRAP_COLORS.length) | 0]
    });
  }
  return out;
}

export interface WindowsDeps {
  host: HTMLElement;
  bubbleHost: HTMLElement;
  fx: FX;
  toStage: (clientX: number, clientY: number) => [number, number];
  pet: { x: number; y: number; ball: number };
  onSpeak: (on: boolean, text?: string, durationMs?: number) => void;
  onExpression: (name: string) => void;
  onPlay: (name: string) => void;
}

export class Windows {
  private els = new Map<WinId, HTMLElement>();
  private stack: WinId[] = [];
  private scale = 1;
  private panelMode: PanelMode = 'list';
  private panelFocus = -1;
  private notes: Note[] = NOTES.map((n) => ({ ...n }));
  private noteFilter: NoteKind | 'all' = 'all';
  private noteSaving = false;
  private undoTimer = 0;
  private aiText = '';
  private aiStreaming = false;
  private aiTimer = 0;
  private bubbleTimer = 0;

  constructor(private d: WindowsDeps) {
    this.build();
  }

  // ------------------------------------------------------------ 构建

  private build() {
    const panel = document.createElement('div');
    panel.className = 'win';
    panel.id = 'w-panel';
    panel.innerHTML = `
      <div class="win-head">
        <span class="win-kicker">课程重点</span>
        <span class="win-title">${COURSE}</span>
        <button class="win-x" data-close="panel" title="收起">×</button>
      </div>
      <div class="win-meta" id="panel-meta"></div>
      <div class="win-body" id="panel-body"></div>
      <div class="win-foot">
        <button class="win-btn" data-act="to-note">笔记本</button>
        <button class="win-btn" data-act="to-ai">AI 对话</button>
        <button class="win-btn primary" data-act="session">开始伴学</button>
        <button class="win-btn ghost" data-act="desk">工作台</button>
      </div>`;

    const note = document.createElement('div');
    note.className = 'win';
    note.id = 'w-note';
    note.innerHTML = `
      <div class="win-head">
        <span class="win-kicker">笔记本</span>
        <span class="win-title">${COURSE}</span>
        <button class="win-x" data-close="note" title="关闭">×</button>
      </div>
      <div class="chips" id="note-chips"></div>
      <div class="win-body" id="note-body"></div>
      <div class="note-input" id="note-input">
        <textarea id="note-ta" placeholder="记一条…（Ctrl+Enter 保存）"></textarea>
        <div class="note-input-row">
          <button class="chip-f on" data-kind="key">重点</button>
          <button class="chip-f" data-kind="ask">疑问</button>
          <button class="chip-f" data-kind="review">待复习</button>
          <button class="note-save" id="note-save">保存</button>
        </div>
      </div>
      <div id="note-undo"></div>`;

    const ai = document.createElement('div');
    ai.className = 'win';
    ai.id = 'w-ai';
    ai.innerHTML = `
      <div class="win-head">
        <span class="ai-ava" style="background-image:url('${avatarUrl}')"></span>
        <span class="win-kicker">AI 对话</span>
        <span class="win-title">第3讲 栈与队列</span>
        <button class="win-x" data-close="ai" title="关闭">×</button>
      </div>
      <div class="win-meta">
        <button class="chip talk" data-act="back-panel" style="cursor:pointer">← 重点</button>
        <span class="chip">结合当前页面</span>
      </div>
      <div class="win-body" id="ai-body"><div class="ai-msgs" id="ai-msgs"></div></div>
      <div class="ai-input">
        <textarea id="ai-ta" placeholder="有问题直接问（Enter 发送）"></textarea>
        <button class="ai-send" id="ai-send">↑</button>
      </div>
      <div id="ai-err"></div>`;

    for (const el of [panel, note, ai]) this.d.host.appendChild(el);

    this.els.set('panel', panel);
    this.els.set('note', note);
    this.els.set('ai', ai);

    // 事件委托
    this.d.host.addEventListener('click', (ev) => {
      const t = ev.target as HTMLElement;
      const close = t.closest('[data-close]') as HTMLElement | null;
      if (close) {
        this.close(close.dataset.close as WinId);
        return;
      }
      const act = t.closest('[data-act]') as HTMLElement | null;
      if (act) {
        const a = act.dataset.act;
        if (a === 'to-note') this.open('note');
        if (a === 'to-ai') {
          this.close('panel', true);
          setTimeout(() => this.open('ai'), 190);
        }
        if (a === 'back-panel') {
          this.close('ai');
          setTimeout(() => this.open('panel'), 120);
        }
        if (a === 'session') this.setPanelMode('capturing');
        return;
      }
      const chip = t.closest('[data-filter]') as HTMLElement | null;
      if (chip) {
        this.noteFilter = chip.dataset.filter as NoteKind | 'all';
        this.renderNotes();
        return;
      }
      const kind = t.closest('[data-kind]') as HTMLElement | null;
      if (kind) {
        this.d.host.querySelectorAll('[data-kind]').forEach((b) => b.classList.remove('on'));
        kind.classList.add('on');
        return;
      }
      const del = t.closest('[data-del]') as HTMLElement | null;
      if (del) {
        this.deleteNote(Number(del.dataset.del));
        return;
      }
    });

    (note.querySelector('#note-save') as HTMLElement).addEventListener('click', () => this.saveNote());
    (ai.querySelector('#ai-send') as HTMLElement).addEventListener('click', () => this.sendAi());

    this.renderPanel();
    this.renderNotes();
    this.renderAi();
  }

  // ------------------------------------------------------------ 开关与布局

  isOpen(id: WinId) {
    return this.stack.includes(id);
  }

  open(id: WinId, silent = false) {
    if (!this.stack.includes(id)) {
      if (this.stack.length >= 2) {
        const oldest = this.stack[0];
        this.close(oldest, true);
      }
      this.stack.push(id);
    }
    const el = this.els.get(id) as HTMLElement;
    el.classList.add('on');
    this.layout();
    if (!silent) {
      this.d.onExpression(id === 'ai' ? 'answering' : 'listening');
    }
    if (id === 'panel') this.renderPanel();
    if (id === 'note') this.renderNotes();
    if (id === 'ai') this.renderAi();
  }

  close(id: WinId, instant = false) {
    if (!this.stack.includes(id)) return;
    this.stack = this.stack.filter((s) => s !== id);
    const el = this.els.get(id) as HTMLElement;
    if (instant) {
      el.classList.remove('on');
      this.layout();
      return;
    }
    // 重点面板是 panel-out 160ms 淡出，不走沙化；
    // 笔记本与 AI 是独立浮窗，关窗必须拍成整窗沙化碎散。
    if (id === 'panel') {
      el.classList.add('fast');
      el.classList.remove('on');
      setTimeout(() => el.classList.remove('fast'), 200);
      this.layout();
      return;
    }
    const r = el.getBoundingClientRect();
    const [x, y] = this.d.toStage(r.left, r.top);
    const [x2, y2] = this.d.toStage(r.right, r.bottom);
    this.d.fx.add(sand(x, y, x2 - x, y2 - y));
    setTimeout(() => el.classList.remove('on'), 90);
    this.layout();
  }

  private layout() {
    const n = Math.max(1, this.stack.length);
    const xs = SLOT_X[n] ?? SLOT_X[2];
    const s = this.scale;
    this.stack.forEach((id, i) => {
      const el = this.els.get(id) as HTMLElement;
      el.style.left = `${xs[i] / s}px`;
      el.style.top = `${WIN_TOP / s}px`;
      el.style.height = '400px';
    });
    // 单窗时补一点纵向变化，避免三张卡永远同一高度
    if (n === 1 && this.stack[0] === 'note') {
      (this.els.get('note') as HTMLElement).style.height = '408px';
    }
  }

  /** 整体放大浮窗（录制特写用）。产品真实尺寸是 336×400，这里只放大渲染，不改内部排版。 */
  setScale(s: number) {
    this.scale = s;
    this.d.host.style.transformOrigin = '0 0';
    this.d.host.style.transform = `scale(${s})`;
    this.layout();
  }

  // ------------------------------------------------------------ 重点面板

  setPanelMode(mode: PanelMode) {
    this.panelMode = mode;
    if (mode === 'focus') this.panelFocus = 2;
    if (!this.isOpen('panel')) this.open('panel', true);
    this.renderPanel();
    if (mode === 'generating') this.d.onExpression('thinking');
    if (mode === 'capturing' || mode === 'talk') this.d.onExpression('listening');
  }

  setPanelFocus(index: number) {
    this.panelFocus = index;
    this.panelMode = 'focus';
    this.renderPanel();
  }

  private renderPanel() {
    const el = this.els.get('panel');
    if (!el) return;
    const meta = el.querySelector('#panel-meta') as HTMLElement;
    const body = el.querySelector('#panel-body') as HTMLElement;
    const mode = this.panelMode;
    const capturing = mode === 'capturing' || mode === 'generating';
    const manual = mode === 'manual';

    meta.innerHTML = `
      <span class="dot ${capturing ? 'live' : ''}"></span>
      <span>${capturing ? '采集中' : mode === 'empty' ? '未开课' : '已就绪'}</span>
      <span>课件 ${mode === 'empty' ? 0 : 12} 页</span>
      <span>字幕 ${mode === 'empty' ? 0 : 348} 段</span>
      <span style="font-variant-numeric:tabular-nums">${capturing ? '00:12:34' : '00:00:00'} / 01:02:00</span>
      ${manual ? '<span class="chip manual">手动开启</span>' : ''}
      <span class="chip talk">说话：${mode === 'talk' ? '话痨' : '文静'}</span>`;

    if (mode === 'empty') {
      body.innerHTML = `<div class="kp-empty">还没有开课<br/><span style="font-size:11px">开始伴学后，这里会自己攒重点</span></div>`;
      return;
    }

    const items = KEY_POINTS.map((p, i) => {
      const focus = mode === 'focus' && i === this.panelFocus ? 'focus' : '';
      return `<div class="kp-item ${focus}">
        <div class="kp-top"><span class="kp-time">${p.time}</span><span class="kp-title">${p.title}</span></div>
        ${p.dots.map((t) => `<div class="kp-dot">${t}</div>`).join('')}
      </div>`;
    }).join('');

    body.innerHTML = `<div class="kp-label">最近记下的 · ${KEY_POINTS.length}</div><div class="kp-list">${items}</div>`;

    if (mode === 'generating') {
      body.querySelectorAll('.kp-item').forEach((n, i) => {
        if (i === KEY_POINTS.length - 1) n.classList.add('focus');
      });
    }
    if (mode === 'focus') {
      const target = body.querySelector('.kp-item.focus') as HTMLElement;
      if (target) body.scrollTop = Math.max(0, target.offsetTop - 60);
    }
  }

  // ------------------------------------------------------------ 笔记本

  setNoteFilter(k: NoteKind | 'all') {
    this.noteFilter = k;
    this.renderNotes();
  }

  focusNoteInput() {
    const box = this.els.get('note')?.querySelector('#note-input') as HTMLElement;
    box?.classList.add('focus');
    (this.els.get('note')?.querySelector('#note-ta') as HTMLTextAreaElement)?.focus();
  }

  typeNote(text: string, speed = 55) {
    const ta = this.els.get('note')?.querySelector('#note-ta') as HTMLTextAreaElement;
    if (!ta) return;
    this.focusNoteInput();
    ta.value = '';
    let i = 0;
    const timer = setInterval(() => {
      ta.value = text.slice(0, ++i);
      if (i >= text.length) {
        clearInterval(timer);
        // 打完自动失焦：录制时后续热键要能继续生效，画面里也不会一直闪光标
        setTimeout(() => ta.blur(), 260);
      }
    }, speed);
  }

  saveNote() {
    const ta = this.els.get('note')?.querySelector('#note-ta') as HTMLTextAreaElement;
    const btn = this.els.get('note')?.querySelector('#note-save') as HTMLElement;
    const text = (ta?.value ?? '').trim();
    if (!text || this.noteSaving) return;
    this.noteSaving = true;
    btn.textContent = '保存中';
    btn.classList.add('saving');
    const kindEl = this.els.get('note')?.querySelector('[data-kind].on') as HTMLElement;
    const kind = (kindEl?.dataset.kind as NoteKind) ?? 'key';
    setTimeout(() => {
      this.notes.unshift({ kind, time: '00:14:02', text });
      if (ta) ta.value = '';
      this.noteSaving = false;
      btn.textContent = '保存';
      btn.classList.remove('saving');
      this.renderNotes();
    }, 620);
  }

  deleteNote(index: number) {
    const el = this.els.get('note');
    const cards = el?.querySelectorAll('.note-item');
    const card = cards?.[index] as HTMLElement | undefined;
    if (card) {
      const r = card.getBoundingClientRect();
      const [x, y] = this.d.toStage(r.left, r.top);
      const [x2, y2] = this.d.toStage(r.right, r.bottom);
      this.d.fx.add(scraps(x, y, x2 - x, y2 - y, 150));
    }
    const removed = this.notes.splice(index, 1)[0];
    this.renderNotes();
    if (!removed) return;
    this.showUndo(removed);
  }

  private showUndo(note: Note) {
    const box = this.els.get('note')?.querySelector('#note-undo') as HTMLElement;
    if (!box) return;
    box.innerHTML = `<div class="undo-bar">已删除 · 撤销<b data-undo="1">撤销</b></div>`;
    box.querySelector('[data-undo]')?.addEventListener('click', () => {
      this.notes.unshift(note);
      box.innerHTML = '';
      this.renderNotes();
    });
    window.clearTimeout(this.undoTimer);
    this.undoTimer = window.setTimeout(() => {
      box.innerHTML = '';
    }, 5000);
  }

  private renderNotes() {
    const el = this.els.get('note');
    if (!el) return;
    const chips = el.querySelector('#note-chips') as HTMLElement;
    const opts: Array<[NoteKind | 'all', string]> = [
      ['all', '全部'],
      ['key', '重点'],
      ['ask', '疑问'],
      ['review', '待复习']
    ];
    chips.innerHTML = opts
      .map(
        ([k, label]) =>
          `<button class="chip-f ${this.noteFilter === k ? 'on' : ''}" data-filter="${k}">${label}</button>`
      )
      .join('');

    const list = this.notes
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => this.noteFilter === 'all' || n.kind === this.noteFilter);

    const body = el.querySelector('#note-body') as HTMLElement;
    body.innerHTML = list.length
      ? list
          .map(
            ({ n, i }) => `<div class="note-item">
        <div class="note-top">
          <span class="kp-time">${n.time}</span>
          <span class="tag ${n.kind}">${NOTE_LABEL[n.kind]}</span>
          <button class="note-del" data-del="${i}" title="删除">×</button>
        </div>
        <div class="note-text">${n.text}</div>
      </div>`
          )
          .join('')
      : `<div class="kp-empty" style="padding-bottom:12px">还没有笔记<br/><span style="font-size:11px">看到重点随手记一句，会自动带上时间</span></div>`;
  }

  // ------------------------------------------------------------ AI

  setAiMessages(msgs: Array<{ role: 'me' | 'bot'; text: string; cite?: string }>) {
    const box = this.els.get('ai')?.querySelector('#ai-msgs') as HTMLElement;
    if (!box) return;
    box.innerHTML = msgs
      .map(
        (m) => `<div class="ai-row ${m.role}">
      ${m.role === 'bot' ? `<span class="ai-ava" style="background-image:url('${avatarUrl}')"></span>` : ''}
      <div class="ai-msg" data-raw="${encodeURIComponent(m.text)}">${this.md(m.text)}${
          m.cite ? `<div class="ai-cite">${m.cite}</div>` : ''
        }</div>
    </div>`
      )
      .join('');
  }

  resetAi() {
    this.aiStreaming = false;
    window.clearInterval(this.aiTimer);
    this.aiText = '';
    this.setAiMessages([]);
    this.renderAi();
  }

  askAi(question = AI_ASK) {
    this.setAiMessages([{ role: 'me', text: question }]);
    this.aiText = '';
    this.aiStreaming = true;
    this.renderAiStream();
    this.d.onExpression('answering');
    const chips = this.els.get('ai')?.querySelector('#ai-err');
    if (chips) chips.innerHTML = '';

    let i = 0;
    window.clearInterval(this.aiTimer);
    this.aiTimer = window.setInterval(() => {
      i += 1;
      this.aiText = AI_ANSWER.slice(0, i);
      this.renderAiStream();
      if (i >= AI_ANSWER.length) {
        window.clearInterval(this.aiTimer);
        this.aiStreaming = false;
        this.setAiMessages([
          { role: 'me', text: question },
          { role: 'bot', text: AI_ANSWER, cite: AI_CITE }
        ]);
      }
    }, 1000 / 26);
  }

  stopAi() {
    window.clearInterval(this.aiTimer);
    this.aiStreaming = false;
    this.renderAi();
  }

  showAiError() {
    const box = this.els.get('ai')?.querySelector('#ai-err') as HTMLElement;
    if (box) box.innerHTML = `<div class="ai-err">没有可用密钥，先在设置里填一个再问。</div>`;
    this.d.onExpression('error');
  }

  private renderAiStream() {
    const box = this.els.get('ai')?.querySelector('#ai-msgs') as HTMLElement;
    if (!box) return;
    box.innerHTML = `
      <div class="ai-row me"><div class="ai-msg">${this.md(AI_ASK)}</div></div>
      <div class="ai-row bot">
        <span class="ai-ava" style="background-image:url('${avatarUrl}')"></span>
        <div class="ai-msg ai-typing">${this.md(this.aiText)}</div>
      </div>
      <button class="ai-stop">停止</button>`;
  }

  private renderAi() {
    const box = this.els.get('ai')?.querySelector('#ai-msgs') as HTMLElement;
    if (!box) return;
    if (this.aiText && !this.aiStreaming) {
      this.setAiMessages([
        { role: 'me', text: AI_ASK },
        { role: 'bot', text: AI_ANSWER, cite: AI_CITE }
      ]);
      return;
    }
    if (this.aiText) {
      this.renderAiStream();
      return;
    }
    box.innerHTML = `<div class="kp-empty" style="padding-bottom:0">
      墨墨在这节课里
      <div style="margin-top:6px;font-size:11px">有问题直接问，答不上来它会说</div>
    </div>`;
  }

  sendAi() {
    const ta = this.els.get('ai')?.querySelector('#ai-ta') as HTMLTextAreaElement;
    this.askAi((ta?.value || AI_ASK).trim());
  }

  /** 极简 Markdown：只处理 **粗体** 与 `代码`。 */
  private md(s: string) {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
  }

  // ------------------------------------------------------------ 气泡

  showBubble(text: string, ttl = 6000) {
    const host = this.d.bubbleHost;
    const el = document.createElement('div');
    el.className = 'bubble';
    el.innerHTML = `<span>${text}</span>`;
    host.innerHTML = '';
    host.appendChild(el);

    // 同步量宽定位（不依赖 rAF，headless 录制也稳），然后再上入场类
    const w = el.offsetWidth || 360;
    host.style.left = `${this.d.pet.x - w / 2}px`;
    host.style.top = `${this.d.pet.y - this.d.pet.ball / 2 - el.offsetHeight - 26}px`;
    setTimeout(() => el.classList.add('on'), 20);

    this.d.onSpeak(true, text, ttl * 0.82);
    window.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = window.setTimeout(() => {
      el.classList.remove('on');
      this.d.onSpeak(false);
      window.setTimeout(() => {
        if (host.contains(el)) host.innerHTML = '';
      }, 220);
    }, ttl);
  }

  hideBubble() {
    window.clearTimeout(this.bubbleTimer);
    const el = this.d.bubbleHost.querySelector('.bubble');
    if (el) el.classList.remove('on');
    this.d.onSpeak(false);
  }

  /** 供键盘操作：当前最上面的窗。 */
  get top(): WinId | null {
    return this.stack[this.stack.length - 1] ?? null;
  }
}