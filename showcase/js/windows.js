/* 三大悬浮窗：课程重点 / 笔记本 / AI 对话
 * DOM 与尺寸按产品实现复刻（336×400、月夜玻璃），交互节奏由局部时间轴驱动。 */
(function () {
  const KPS = [
    {
      time: '08:12',
      title: '状态转移方程',
      points: ['dp[i][j] 表示前 i 个物品、容量 j 的最优值。', '边界：dp[0][*] = 0。']
    },
    {
      time: '13:36',
      title: '最优子结构',
      points: ['当前最优解由更小规模的最优解推出。']
    },
    {
      time: '21:05',
      title: '边界条件',
      points: ['容量为 0 或没有物品时，价值为 0。']
    }
  ];

  const NOTES = [
    { time: '04:18', kind: 'key', label: '重点', text: '状态定义要写清楚，不然后面全是猜的。' },
    { time: '09:42', kind: 'question', label: '疑问', text: '为什么贪心不能解 0/1 背包？' },
    {
      time: '15:07',
      kind: 'review',
      label: '待复习',
      text: '滚动数组从后往前更新，避免同一件物品被用两次。'
    }
  ];

  const TYPED = '贪心只选眼前最优，DP 会保留每个子问题的最优解。';
  const ANSWER_TIMES = [0.92, 1.62, 2.28, 2.95];

  const refs = {};

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function easeOut(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function seg(t, a, b) {
    return clamp((t - a) / Math.max(0.0001, b - a), 0, 1);
  }

  function place(el, slot, extra) {
    if (!el) return;
    const s = slot.s == null ? 1 : slot.s;
    const o = slot.opacity == null ? 1 : slot.opacity;
    const dx = extra && extra.dx ? extra.dx : 0;
    const dy = extra && extra.dy ? extra.dy : 0;
    const sc = s * (extra && extra.scale == null ? 1 : extra.scale);
    el.style.display = o <= 0.002 ? 'none' : 'flex';
    el.style.opacity = o.toFixed(4);
    el.style.transform = `translate3d(${(slot.x + dx).toFixed(2)}px, ${(slot.y + dy).toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
  }

  function openProgress(lt, dur) {
    return easeOut(seg(lt, 0, dur || 0.18));
  }

  function ripple(el, lt, start, dur) {
    if (!el) return;
    let r = el.querySelector(':scope > .ripple');
    if (!r) {
      r = document.createElement('span');
      r.className = 'ripple';
      el.appendChild(r);
    }
    const p = seg(lt, start, start + (dur || 0.5));
    const on = lt >= start && p < 1;
    r.style.opacity = on ? (0.85 * (1 - p)).toFixed(3) : '0';
    r.style.transform = `scale(${(0.35 + p * 1.4).toFixed(3)})`;
    el.style.filter = on && p < 0.4 ? 'brightness(1.14)' : '';
  }

  function buildPanel() {
    const kps = KPS.map(
      (kp) => `
      <div class="pet-kp">
        <div class="pet-kp-head">
          <span class="pet-kp-time">${kp.time}</span>
          <span class="pet-kp-title">${kp.title}</span>
        </div>
        ${kp.points.map((p) => `<p>${p}</p>`).join('')}
      </div>`
    ).join('');

    return `
    <div class="win win-panel" data-win="panel">
      <header class="pet-panel-head">
        <div class="pet-panel-title">
          <span class="pet-panel-kicker">课程重点</span>
          <strong>第 7 讲 · 动态规划入门</strong>
        </div>
        <button class="pet-icon-btn" type="button" aria-label="收起">×</button>
      </header>
      <div class="pet-panel-meta">
        <span>课件 12 页</span>
        <span>字幕 486 段</span>
        <span>12:48 / 46:20</span>
        <span class="pet-live-tag">采集中</span>
        <button class="pet-mode-tag" type="button">说话：文静</button>
      </div>
      <div class="pet-panel-list">
        <div class="pet-list-label">最近记下的</div>
        ${kps}
      </div>
      <footer class="pet-panel-foot">
        <button class="pet-btn pet-entry" type="button">笔记本</button>
        <button class="pet-btn pet-entry" type="button">AI 对话</button>
        <button class="pet-btn pet-btn-primary" type="button">开始伴学</button>
        <button class="pet-btn" type="button">工作台</button>
      </footer>
    </div>`;
  }

  function buildNote() {
    const cards = NOTES.map(
      (n) => `
      <article class="float-note-card" data-kind="${n.kind}">
        <div class="float-note-top">
          <button class="float-time" type="button">${n.time}</button>
          <span class="float-kind ${n.kind === 'question' ? 'is-question' : n.kind === 'review' ? 'is-review' : ''}">${n.label}</span>
          <button class="float-note-del" type="button">×</button>
        </div>
        <p class="float-note-text">${n.text}</p>
      </article>`
    ).join('');

    return `
    <div class="win win-note" data-win="note">
      <header class="float-head">
        <div class="float-head-main">
          <span class="float-kicker">笔记本</span>
          <span class="float-sub">第 7 讲 · 动态规划入门</span>
        </div>
        <button class="float-close" type="button" aria-label="关闭">×</button>
      </header>
      <div class="float-filters">
        <button class="float-chip is-on" type="button" data-filter="all">全部</button>
        <button class="float-chip" type="button" data-filter="key">重点</button>
        <button class="float-chip" type="button" data-filter="question">疑问</button>
        <button class="float-chip" type="button" data-filter="review">待复习</button>
      </div>
      <div class="float-note-list">
        <article class="float-note-card is-new" data-kind="key" style="display:none">
          <div class="float-note-top">
            <button class="float-time" type="button">18:42</button>
            <span class="float-kind">重点</span>
            <button class="float-note-del" type="button">×</button>
          </div>
          <p class="float-note-text">${TYPED}</p>
        </article>
        ${cards}
      </div>
      <footer class="float-compose">
        <div class="float-input"><span class="placeholder">记一句重点，Ctrl+Enter 保存</span></div>
        <div class="float-note-actions">
          <div class="float-kind-seg">
            <button class="is-on" type="button">重点</button>
            <button type="button">疑问</button>
            <button type="button">待复习</button>
          </div>
          <button class="float-send is-off" type="button">保存</button>
        </div>
      </footer>
      <div class="float-undo" style="display:none;opacity:0">
        <span>已删除</span>
        <button type="button">撤销</button>
      </div>
    </div>`;
  }

  function buildAI() {
    return `
    <div class="win win-ai" data-win="ai">
      <header class="float-head">
        <div class="float-head-id">
          <img class="float-head-avatar" src="./assets/momo-avatar.png" alt="墨墨" draggable="false" />
          <div class="float-head-main">
            <span class="float-kicker">AI 对话</span>
            <span class="float-sub">第 7 讲 · 动态规划入门</span>
          </div>
        </div>
        <div class="float-head-actions">
          <button class="float-back" type="button">← 重点</button>
          <button class="float-close" type="button" aria-label="关闭">×</button>
        </div>
      </header>
      <div class="float-msg-list">
        <div class="float-msg is-user" style="display:none">
          <div class="float-bubble">动态规划和贪心怎么区分？</div>
          <span class="float-avatar is-user">我</span>
        </div>
        <div class="float-msg is-assistant" style="display:none">
          <span class="float-avatar is-pet"><img src="./assets/momo-avatar.png" alt="墨墨" draggable="false" /></span>
          <div class="float-bubble">
            <p data-part="0">先看子问题会不会重叠、决策能不能回退。</p>
            <p data-part="1">动态规划保留每个子问题的最优解；贪心只保留当前看起来最好的选择。<span class="stream-caret" style="display:inline-block;width:5px;height:12px;margin-left:2px;background:#f0c98f;vertical-align:-2px"></span></p>
            <ul data-part="2">
              <li>0/1 背包：先拿性价比最高的，不一定全局最优。</li>
            </ul>
            <pre data-part="3">dp[i][j] = max(dp[i-1][j], dp[i-1][j-w] + v)</pre>
          </div>
        </div>
      </div>
      <footer class="float-compose">
        <div class="float-input"><span class="ph">输入问题，Enter 发送</span></div>
        <button class="float-send" type="button">发送</button>
      </footer>
    </div>`;
  }

  function init(layer) {
    layer.innerHTML = buildPanel() + buildNote() + buildAI();
    refs.layer = layer;
    refs.panel = layer.querySelector('[data-win="panel"]');
    refs.note = layer.querySelector('[data-win="note"]');
    refs.ai = layer.querySelector('[data-win="ai"]');

    refs.panelKps = Array.from(refs.panel.querySelectorAll('.pet-kp'));
    refs.panelTitle = refs.panel.querySelector('.pet-panel-title strong');
    refs.panelLive = refs.panel.querySelector('.pet-live-tag');
    refs.panelMode = refs.panel.querySelector('.pet-mode-tag');
    refs.panelPrimary = refs.panel.querySelector('.pet-btn-primary');
    refs.panelClose = refs.panel.querySelector('.pet-icon-btn');
    refs.panelEntries = Array.from(refs.panel.querySelectorAll('.pet-entry'));

    refs.noteChips = Array.from(refs.note.querySelectorAll('.float-chip'));
    refs.noteCards = Array.from(refs.note.querySelectorAll('.float-note-card'));
    refs.noteNew = refs.note.querySelector('.float-note-card.is-new');
    refs.noteInput = refs.note.querySelector('.float-input');
    refs.noteSend = refs.note.querySelector('.float-send');
    refs.noteUndo = refs.note.querySelector('.float-undo');
    refs.noteClose = refs.note.querySelector('.float-close');

    refs.aiUser = refs.ai.querySelector('.float-msg.is-user');
    refs.aiAssistant = refs.ai.querySelector('.float-msg.is-assistant');
    refs.aiParts = Array.from(refs.ai.querySelectorAll('[data-part]'));
    refs.aiCaret = refs.ai.querySelector('.stream-caret');
    refs.aiInput = refs.ai.querySelector('.float-input');
    refs.aiSend = refs.ai.querySelector('.float-send');
    refs.aiBack = refs.ai.querySelector('.float-back');
    refs.aiClose = refs.ai.querySelector('.float-close');

    for (const btn of layer.querySelectorAll('button')) {
      btn.style.position = 'relative';
    }
    for (const el of [refs.noteNew, ...refs.noteCards]) {
      if (el !== refs.noteNew) el.dataset.baseKind = el.dataset.kind;
    }
  }

  function hideAll() {
    for (const key of ['panel', 'note', 'ai']) {
      if (refs[key]) {
        refs[key].style.opacity = '0';
        refs[key].style.display = 'none';
      }
    }
  }

  function renderPanel(lt, slot, env) {
    const el = refs.panel;
    const open = openProgress(lt, 0.22);
    const listening = lt > 0.55;
    const modeTalk = lt > 2.55;
    const ended = lt > 0.95;

    refs.panelLive.style.opacity = listening ? '1' : '0';
    refs.panelLive.style.transform = listening ? 'translateY(0)' : 'translateY(-3px)';
    refs.panelPrimary.textContent = ended ? '结束伴学' : '开始伴学';
    refs.panelMode.textContent = modeTalk ? '说话：话痨' : '说话：文静';

    refs.panelKps.forEach((kp, i) => {
      kp.classList.toggle('is-focus', lt > 1.7 && lt < 2.65 && i === 1);
    });

    ripple(refs.panelPrimary, lt, 0.95, 0.55);
    ripple(refs.panelMode, lt, 2.55, 0.5);
    ripple(refs.panelClose, lt, 8.2, 0.5);

    const entryHot = lt > 1.2 && lt < 1.75 ? 0 : -1;
    refs.panelEntries.forEach((b, i) => {
      b.style.background = i === entryHot ? 'rgba(20, 52, 58, 0.75)' : '';
      b.style.borderColor = i === entryHot ? 'rgba(120, 220, 230, 0.5)' : '';
    });

    place(el, slot, { dy: (1 - open) * 8, dx: (1 - open) * -14, scale: 0.965 + open * 0.035 });
    el.style.opacity = (slot.opacity == null ? 1 : slot.opacity) * open;
    el.style.display = el.style.opacity <= 0.002 ? 'none' : 'flex';
    el.classList.toggle('is-live', lt > 0.55 && lt < 3.6);

    // 状态点在 0.55 / 1.9 / 2.8 切换：采集中 → 已暂停 → 生成中
    let dot = 'idle';
    if (lt > 0.55) dot = 'capturing';
    if (lt > 2.1) dot = 'paused';
    if (lt > 3.05) dot = 'generating';
    if (lt > 4.2) dot = 'capturing';
    return { dot, pulse: dot === 'capturing' || dot === 'generating' };
  }

  function noteFilter(lt) {
    if (lt < 0.9) return 'all';
    if (lt < 1.5) return 'key';
    if (lt < 2.1) return 'question';
    return 'all';
  }

  function renderNote(lt, slot, env) {
    const el = refs.note;
    const open = openProgress(lt);
    const filter = noteFilter(lt);
    const typedChars = Math.floor(seg(lt, 1.35, 2.75) * TYPED.length);
    const utext = TYPED.slice(0, typedChars);
    const saving = lt > 3.05;
    const deleted = lt > 4.25;
    const liveCardRect = rectOf(refs.noteNew);

    refs.noteChips.forEach((chip) => {
      const on = chip.dataset.filter === filter;
      chip.classList.toggle('is-on', on);
      chip.style.transform = on ? 'translateY(-1px)' : '';
    });

    for (const card of refs.noteCards) {
      if (card === refs.noteNew) continue;
      card.style.display = filter === 'all' || filter === card.dataset.kind ? '' : 'none';
    }

    refs.noteNew.style.display = saving && !deleted ? '' : 'none';
    refs.noteNew.style.opacity = saving ? '1' : '0';
    refs.noteNew.classList.toggle('is-new', lt < 3.9);

    if (lt < 1.35 || lt > 3.05) {
      refs.noteInput.innerHTML = '<span class="placeholder">记一句重点，Ctrl+Enter 保存</span>';
    } else {
      const caretOn = Math.floor(lt * 2.2) % 2 === 0;
      refs.noteInput.innerHTML =
        utext + (typedChars < TYPED.length && caretOn ? '<span class="caret"></span>' : '');
    }
    refs.noteInput.classList.toggle('is-typing', lt > 1.35 && lt < 3.0);

    refs.noteSend.classList.toggle('is-off', typedChars === 0 || lt > 3.05);
    refs.noteSend.textContent = lt > 2.95 && lt < 3.35 ? '保存中' : '保存';
    ripple(refs.noteSend, lt, 3.05, 0.55);

    refs.noteUndo.style.display = deleted ? 'flex' : 'none';
    refs.noteUndo.style.opacity = deleted ? String(clamp((lt - 4.25) / 0.2, 0, 1)) : '0';

    const delBtn = refs.noteNew.querySelector('.float-note-del');
    if (delBtn) delBtn.classList.toggle('is-hot', lt > 4.1 && lt < 4.5);

    if (deleted && env && env.fx) {
      env.fx.spawn({
        kind: 'scrap',
        key: 'note-scrap',
        rect: liveCardRect.w > 2 ? liveCardRect : rectOf(refs.note),
        start: 4.25,
        dur: 1.1,
        count: 120
      });
    }

    place(el, slot, { dy: (1 - open) * 10, scale: 0.96 + open * 0.04 });
    el.style.opacity = (slot.opacity == null ? 1 : slot.opacity) * open;
    el.style.display = el.style.opacity <= 0.002 ? 'none' : 'flex';

    return { dot: 'idle', pulse: false };
  }

  function renderAI(lt, slot, env) {
    const el = refs.ai;
    const open = openProgress(lt);
    const userOn = lt > 0.32;
    const assistOn = lt > 0.62;
    const streaming = lt > 0.72 && lt < 3.45;

    refs.aiUser.style.display = userOn ? 'flex' : 'none';
    refs.aiUser.style.opacity = userOn ? '1' : '0';
    refs.aiUser.style.transform = userOn ? 'translateY(0)' : 'translateY(6px)';

    refs.aiAssistant.style.display = assistOn ? 'flex' : 'none';
    refs.aiAssistant.style.opacity = assistOn ? '1' : '0';
    refs.aiAssistant.style.transform = assistOn ? 'translateY(0)' : 'translateY(6px)';

    refs.aiParts.forEach((part, i) => {
      const p = seg(lt, ANSWER_TIMES[i], ANSWER_TIMES[i] + 0.2);
      part.style.opacity = String(p);
      part.style.transform = `translateY(${(1 - p) * 4}px)`;
    });
    refs.aiCaret.style.opacity = streaming && Math.floor(lt * 4) % 2 === 0 ? '1' : '0';
    refs.aiCaret.style.display = streaming ? 'inline-block' : 'none';

    refs.aiInput.innerHTML =
      lt < 0.32
        ? '动态规划和贪心怎么区分？<span class="caret"></span>'
        : '<span class="ph">输入问题，Enter 发送</span>';

    refs.aiSend.textContent = streaming ? '停止' : '发送';
    refs.aiSend.classList.toggle('is-stop', streaming);
    refs.aiSend.classList.toggle('is-off', !streaming && lt > 3.6);
    ripple(refs.aiSend, lt, 0.62, 0.5);
    ripple(refs.aiBack, lt, 3.9, 0.55);
    refs.aiBack.classList.toggle('is-hot', lt > 3.9 && lt < 4.25);

    place(el, slot, { dy: (1 - open) * 10, scale: 0.96 + open * 0.04 });
    el.style.opacity = (slot.opacity == null ? 1 : slot.opacity) * open;
    el.style.display = el.style.opacity <= 0.002 ? 'none' : 'flex';

    return { dot: 'idle', pulse: false };
  }

  function rectOf(el) {
    if (!el) return { x: 0, y: 0, w: 0, h: 0 };
    const stage = document.getElementById('stage');
    const sr = stage.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const k = 1920 / sr.width;
    return {
      x: (er.left - sr.left) * k,
      y: (er.top - sr.top) * k,
      w: er.width * k,
      h: er.height * k
    };
  }

  window.WindowsUI = {
    init,
    hideAll,
    place,
    renderPanel,
    renderNote,
    renderAI,
    rect: rectOf,
    refs
  };
})();
