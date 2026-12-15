/** 一键场景：把按钮动作按节奏串起来，用于整段录制。 */

import type { Windows } from './windows';

export interface SceneDeps {
  wins: Windows;
  setAvatar: (a: 'momo' | 'planet') => Promise<void>;
  setZoom: (z: 'far' | 'mid' | 'near') => void;
  setPosition: (where: 'right' | 'center') => void;
  expr: (name: string) => void;
  act: (name: string | null) => void;
  fadePet: (v: number, ms?: number) => void;
  skin: (mode: 'off' | 'strip') => void;
  status: (t: string) => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createScenes(d: SceneDeps) {
  let token = 0;

  const run = async (id: string, steps: Array<[number, () => void | Promise<void>]>) => {
    const mine = ++token;
    d.status(`播放中 · ${id}`);
    for (const [wait, fn] of steps) {
      if (mine !== token) return;
      await sleep(wait);
      if (mine !== token) return;
      await fn();
    }
    if (mine === token) d.status(`${id} 完成`);
  };

  return {
    cancel() {
      token += 1;
    },

    s1() {
      return run('S1 苏醒', [
        [
          0,
          () => {
            d.wins.close('panel', true);
            d.wins.close('note', true);
            d.wins.close('ai', true);
            d.wins.hideBubble();
            d.skin('off');
            d.setAvatar('momo');
            d.setZoom('mid');
            d.setPosition('right');
            d.expr('idle');
            d.fadePet(0, 0);
          }
        ],
        [420, () => d.fadePet(1, 900)],
        [900, () => d.act('hello')],
        [2600, () => d.act(null)],
        [200, () => d.expr('idle')]
      ]);
    },

    s2() {
      return run('S2 性格', [
        [0, () => d.setZoom('near')],
        [500, () => d.expr('happy')],
        [1700, () => d.expr('surprised')],
        [3400, () => d.act('hop')],
        [5000, () => d.act(null)],
        [200, () => d.expr('thinking')],
        [6800, () => d.expr('confused')],
        [8300, () => d.act('pat')],
        [10200, () => d.act(null)],
        [200, () => d.expr('idle')],
        [200, () => d.setZoom('mid')]
      ]);
    },

    s3() {
      return run('S3 重点面板', [
        [0, () => d.wins.setPanelMode('empty')],
        [1500, () => d.wins.setPanelMode('capturing')],
        [2200, () => d.wins.setPanelMode('generating')],
        [2400, () => d.wins.setPanelMode('list')],
        [3200, () => d.wins.setPanelMode('focus')],
        [2600, () => d.wins.setPanelMode('manual')],
        [1800, () => d.wins.close('panel')],
        [400, () => d.expr('idle')]
      ]);
    },

    s4() {
      return run('S4 笔记本', [
        [0, () => d.wins.open('note')],
        [1100, () => d.wins.setNoteFilter('key')],
        [1400, () => d.wins.setNoteFilter('all')],
        [900, () => d.wins.typeNote('循环队列判满要留一个空位，笔记里标一下。', 62)],
        [2600, () => d.wins.saveNote()],
        [1200, () => d.wins.deleteNote(1)],
        [2200, () => d.wins.close('note')],
        [600, () => d.expr('idle')]
      ]);
    },

    s5() {
      return run('S5 AI 对话', [
        [0, () => d.wins.open('ai')],
        [1500, () => d.wins.askAi()],
        [6800, () => d.wins.stopAi()],
        [2000, () => d.wins.close('ai')],
        [500, () => d.wins.open('panel')]
      ]);
    },

    s6() {
      return run('S6 三窗联动', [
        [0, () => d.wins.open('panel')],
        [900, () => d.wins.open('note')],
        [1400, () => d.wins.showBubble('进度我盯着，你专心听。', 5200)],
        [4200, () => d.wins.close('note')],
        [900, () => d.expr('listening')]
      ]);
    },

    s7() {
      return run('S7 落版', [
        [0, () => d.wins.close('panel')],
        [600, () => d.wins.hideBubble()],
        [200, () => d.expr('idle')],
        [200, () => d.setZoom('mid')],
        [200, () => d.setPosition('right')]
      ]);
    }
  };
}