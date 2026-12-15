/** 控制台：所有按钮在这里声明，行为转成 data-cmd 交给 dispatch。 */

import type { ZoomPreset } from './stage';

export type Cmd = string;

export interface ControlsDeps {
  dispatch: (cmd: Cmd, el: HTMLElement) => void;
  status: (text: string) => void;
}

interface Btn {
  cmd: Cmd;
  label: string;
  cls?: string;
  title?: string;
  key?: string;
}

interface Group {
  id: string;
  title: string;
  open?: boolean;
  rows: Array<Btn[] | { html: string }>;
  hint?: string;
}

const EXPR: Btn[] = [
  { cmd: 'expr:idle', label: '待机' },
  { cmd: 'expr:listening', label: '倾听' },
  { cmd: 'expr:thinking', label: '思考' },
  { cmd: 'expr:answering', label: '回答' },
  { cmd: 'expr:happy', label: '开心' },
  { cmd: 'expr:surprised', label: '惊讶' },
  { cmd: 'expr:confused', label: '困惑' },
  { cmd: 'expr:sleeping', label: '睡着' },
  { cmd: 'expr:error', label: '出错' }
];

const ACTS: Btn[] = [
  { cmd: 'act:hello', label: '打招呼' },
  { cmd: 'act:hop', label: '惊喜弹跳' },
  { cmd: 'act:think', label: '思考' },
  { cmd: 'act:nap', label: '打盹' },
  { cmd: 'act:cheer', label: '欢呼' },
  { cmd: 'act:shy', label: '害羞' },
  { cmd: 'act:oops', label: '出错' },
  { cmd: 'act:pat', label: '被抚摸' },
  { cmd: 'act:stop', label: '停', cls: 'warn' }
];

const GROUPS: Group[] = [
  {
    id: 'form',
    title: '形态 · 景别',
    open: true,
    rows: [
      [
        { cmd: 'avatar:momo', label: '墨墨 3D' },
        { cmd: 'avatar:planet', label: '星球 3D' }
      ],
      [
        { cmd: 'zoom:far', label: '全景 150' },
        { cmd: 'zoom:mid', label: '中景 264' },
        { cmd: 'zoom:near', label: '近景 404' }
      ],
      [
        { cmd: 'pos:right', label: '右下三分点' },
        { cmd: 'pos:center', label: '居中' }
      ],
      [
        { cmd: 'winscale:1', label: '窗 1.0×' },
        { cmd: 'winscale:1.25', label: '窗 1.25×' },
        { cmd: 'winscale:1.6', label: '窗 1.6×' }
      ]
    ],
    hint: '墨墨是产品 GLB（双材质 + 金瞳 shader），星球是程序化球体；两者都由 three 实时渲染。'
  },
  {
    id: 'expr',
    title: '表情 · 9 种',
    open: true,
    rows: [EXPR],
    hint: '对应 MolingExpression，切换走参数插值，不硬切。'
  },
  {
    id: 'act',
    title: '动作 · 8 个',
    open: true,
    rows: [ACTS],
    hint: '产品动作库原样播放；害羞与被抚摸会临时钉死「弯眼笑 + 抿嘴」的专属脸层。'
  },
  {
    id: 'bubble',
    title: '气泡',
    open: true,
    rows: [
      [
        { cmd: 'bubble:0', label: '① 记下了' },
        { cmd: 'bubble:1', label: '② 截到了' }
      ],
      [
        { cmd: 'bubble:2', label: '③ 进度我盯着' },
        { cmd: 'bubble:hide', label: '收起', cls: 'warn' }
      ],
      {
        html: `<div class="c-row">
          <input class="c-in" id="bubble-text" placeholder="自定义一句…" />
          <button class="c-btn" data-cmd="bubble:custom">发</button>
        </div>`
      }
    ],
    hint: '气泡出现时桌宠按音节开合嘴型，收口停在 TTL 的 82%。'
  },
  {
    id: 'panel',
    title: '① 课程重点面板',
    open: true,
    rows: [
      [
        { cmd: 'panel:open', label: '展开' },
        { cmd: 'panel:close', label: '收起', cls: 'warn' }
      ],
      [
        { cmd: 'panel:empty', label: '空态·未开课' },
        { cmd: 'panel:capturing', label: '采集中' }
      ],
      [
        { cmd: 'panel:generating', label: '生成中' },
        { cmd: 'panel:list', label: '5 条重点' }
      ],
      [
        { cmd: 'panel:focus', label: '定位高亮' },
        { cmd: 'panel:manual', label: '手动开启' }
      ],
      [{ cmd: 'panel:talk', label: '说话：话痨', cls: 'wide' }]
    ]
  },
  {
    id: 'note',
    title: '② 笔记本浮窗',
    open: true,
    rows: [
      [
        { cmd: 'note:open', label: '打开' },
        { cmd: 'note:close', label: '沙化关闭', cls: 'warn' }
      ],
      [
        { cmd: 'note:filter:all', label: '全部' },
        { cmd: 'note:filter:key', label: '重点' },
        { cmd: 'note:filter:ask', label: '疑问' },
        { cmd: 'note:filter:review', label: '待复习' }
      ],
      [
        { cmd: 'note:type', label: '逐字输入' },
        { cmd: 'note:save', label: '保存' }
      ],
      [
        { cmd: 'note:del', label: '删除 → 纸屑' },
        { cmd: 'note:undo', label: '撤销条' }
      ]
    ],
    hint: '真实尺寸 336×400，白卡 18px 圆角，无标题栏。删除会落纸屑，关闭是整窗沙化。'
  },
  {
    id: 'ai',
    title: '③ AI 对话浮窗',
    open: true,
    rows: [
      [
        { cmd: 'ai:open', label: '打开' },
        { cmd: 'ai:close', label: '沙化关闭', cls: 'warn' }
      ],
      [
        { cmd: 'ai:empty', label: '空态' },
        { cmd: 'ai:ask', label: '提问 + 流式' }
      ],
      [
        { cmd: 'ai:done', label: '完成态' },
        { cmd: 'ai:error', label: '错误态' }
      ],
      [{ cmd: 'ai:back', label: '← 重点（AI 碎散，露出面板）', cls: 'wide' }]
    ]
  },
  {
    id: 'skin',
    title: '形象 · 六套皮肤',
    rows: [
      [
        { cmd: 'skin:solo:0', label: '默认蛙' },
        { cmd: 'skin:solo:1', label: '紫框蛙' }
      ],
      [
        { cmd: 'skin:solo:2', label: '雨衣蛙' },
        { cmd: 'skin:solo:3', label: '橙帽蛙' }
      ],
      [
        { cmd: 'skin:solo:4', label: '垂耳兔' },
        { cmd: 'skin:solo:5', label: '圆镜兔' }
      ],
      [
        { cmd: 'skin:strip', label: '一字陈列 6 套', cls: 'wide' },
        { cmd: 'skin:off', label: '收回到墨墨', cls: 'wide' }
      ]
    ],
    hint: '这六套是产品里的经典形象皮肤（伪 3D 立绘），不属于墨墨的三维模型。'
  },
  {
    id: 'scene',
    title: '一键场景',
    rows: [
      [
        { cmd: 'scene:s1', label: 'S1 苏醒' },
        { cmd: 'scene:s2', label: 'S2 性格' }
      ],
      [
        { cmd: 'scene:s3', label: 'S3 重点面板' },
        { cmd: 'scene:s4', label: 'S4 笔记本' }
      ],
      [
        { cmd: 'scene:s5', label: 'S5 AI 对话' },
        { cmd: 'scene:s6', label: 'S6 三窗联动' }
      ],
      [{ cmd: 'scene:s7', label: 'S7 落版' }]
    ],
    hint: '每个场景是一串带节奏的指令，按下即播，随时可被手动指令打断。'
  },
  {
    id: 'rec',
    title: '录制',
    open: true,
    rows: [
      [
        { cmd: 'ui:fullscreen', label: '全屏' },
        { cmd: 'ui:hide', label: '隐藏面板 H' }
      ],
      [
        { cmd: 'ui:reset', label: '复位到开场', cls: 'warn' },
        { cmd: 'ui:shows', label: '循环 6 套皮肤' }
      ]
    ],
    hint: '录制建议：先按 H 收面板，再 F11 全屏，用 1-7 / Q-U / B/N/M 这些热键驱动，画面里不会出现任何 UI。'
  }
];

const KMAP: Record<string, string> = {
  '1': 'expr:idle',
  '2': 'expr:listening',
  '3': 'expr:thinking',
  '4': 'expr:happy',
  '5': 'expr:surprised',
  '6': 'expr:confused',
  '7': 'expr:error',
  q: 'act:hello',
  w: 'act:hop',
  e: 'act:think',
  r: 'act:nap',
  t: 'act:cheer',
  y: 'act:shy',
  u: 'act:pat',
  b: 'bubble:0',
  n: 'bubble:1',
  m: 'bubble:2',
  p: 'panel:open',
  o: 'panel:close',
  k: 'note:open',
  l: 'note:close',
  i: 'ai:open',
  j: 'ai:ask',
  // 录制时全程不露 UI，把这几个也必须用鼠标的步骤补上热键
  f: 'note:type',
  g: 'note:save',
  v: 'note:del',
  c: 'note:undo',
  x: 'ai:done',
  '0': 'skin:strip',
  '9': 'skin:off',
  '8': 'avatar:planet',
  a: 'avatar:momo'
};

export const KEY_HINT =
  '<span class="kbd">1-7</span> 表情　<span class="kbd">Q-U</span> 动作　' +
  '<span class="kbd">B/N/M</span> 气泡　<span class="kbd">P/O</span> 重点　' +
  '<span class="kbd">K/L</span> 笔记本　<span class="kbd">I</span> AI　<span class="kbd">H</span> 收面板';

export function mountControls(host: HTMLElement, deps: ControlsDeps) {
  const btn = (b: Btn) =>
    `<button class="c-btn ${b.cls ?? ''}" data-cmd="${b.cmd}">${b.label}</button>`;

  const groups = GROUPS.map(
    (g) => `<details class="c-group" ${g.open ? 'open' : ''}>
      <summary>${g.title}</summary>
      <div class="c-body col">
        ${g.rows
          .map((row) =>
            Array.isArray(row)
              ? `<div class="c-row" style="flex-wrap:wrap">${row.map(btn).join('')}</div>`
              : row.html
          )
          .join('')}
        ${g.hint ? `<div class="c-hint">${g.hint}</div>` : ''}
      </div>
    </details>`
  ).join('');

  host.innerHTML = `
    <div class="c-head">
      <h1>同砚 · 演示台</h1>
      <small>1920×1080 / 60fps</small>
    </div>
    ${groups}
    <div class="c-status"><b id="c-state">就绪</b><span>${KEY_HINT}</span></div>`;

  host.addEventListener('click', (ev) => {
    const t = (ev.target as HTMLElement).closest('[data-cmd]') as HTMLElement | null;
    if (!t) return;
    const cmd = t.dataset.cmd as Cmd;
    host.querySelectorAll('.c-btn.on').forEach((b) => b.classList.remove('on'));
    t.classList.add('on');
    deps.dispatch(cmd, t);
  });

  return {
    setStatus(text: string) {
      const el = host.querySelector('#c-state');
      if (el) el.textContent = text;
    },
    keyboard(cmd: string) {
      const node = host.querySelector(`[data-cmd="${cmd}"]`) as HTMLElement | null;
      if (node) node.click();
      else deps.dispatch(cmd, host);
    },
    keymap: KMAP
  };
}