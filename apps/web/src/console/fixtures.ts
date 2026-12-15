/** 脱敏演示夹具：课程名、重点、笔记、AI 文案。
 *  一律不出现真实姓名、学号、真实课程链接。 */

export const COURSE = '数据结构与算法 · 第3讲 栈与队列';

export interface KeyPoint {
  time: string;
  title: string;
  dots: string[];
}

export const KEY_POINTS: KeyPoint[] = [
  {
    time: '00:12',
    title: '栈的定义与操作',
    dots: ['只在栈顶插入删除，后进先出', 'push / pop / top 都是 O(1)']
  },
  {
    time: '02:41',
    title: '顺序栈与链栈',
    dots: ['顺序栈扩容按 2 倍增长', '链栈不需要预分配空间']
  },
  {
    time: '05:03',
    title: '队列与循环队列',
    dots: ['队尾入、队头出，先进先出', '循环队列用取模避免假溢出']
  },
  {
    time: '07:18',
    title: '栈的典型应用',
    dots: ['括号匹配、表达式求值、递归展开', '递归本身就是系统栈']
  },
  {
    time: '09:36',
    title: '双向广度与复杂度',
    dots: ['从两端同时展开，交集即最短路', '每扩一层，交点即最短路']
  }
];

export type NoteKind = 'key' | 'ask' | 'review';

export const NOTE_LABEL: Record<NoteKind, string> = {
  key: '重点',
  ask: '疑问',
  review: '待复习'
};

export interface Note {
  kind: NoteKind;
  time: string;
  text: string;
}

export const NOTES: Note[] = [
  { kind: 'key', time: '00:12', text: '栈是 LIFO，push/pop 都在栈顶，O(1)。' },
  { kind: 'key', time: '05:03', text: '循环队列：front = (front + 1) % n，注意判空判满。' },
  { kind: 'ask', time: '07:18', text: '递归转迭代时，为什么一定要自己维护一个栈？' },
  { kind: 'review', time: '09:36', text: '双向广度的复杂度推导，下次课上再推一遍。' }
];

export const AI_ASK = '这页讲的双向广度，复杂度和单向比差别在哪？';

export const AI_ANSWER =
  '区别在搜索树的**展开层数**。单向广度要把深度 d 的整层铺开；双向从两端同时扩，' +
  '只需各扩 d/2 层。每层分支因子固定时，总节点数从 O(b^d) 降到 O(b^(d/2))，' +
  '代价是两端要能反向展开、且要判交集。';

export const AI_CITE = '引用 第 3 章 P42 · 可继续追问';

export const BUBBLES = [
  '这段我记下了，回头在面板里能翻到。',
  '刚才那页课件我截到了。',
  '进度我盯着，你专心听。'
];

export const TIME_LABELS = ['00:00', '00:12', '02:41', '05:03', '07:18', '09:36'];