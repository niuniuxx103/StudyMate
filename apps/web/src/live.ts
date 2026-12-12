/**
 * Web 版自用的快照订阅。
 *
 * 渲染层组件各自从 window.cc 拿快照；浏览器版新增的几个模块（墨墨形象、输入区字幕覆盖状态条）
 * 也需要读同一份 Snapshot。这里统一做一次 bootstrap + onState 订阅，再分发给本地订阅者，
 * 避免每个模块各拉一份、各拉一次。
 */

export interface LiveSnapshot {
  pet?: {
    molingAvatar?: 'momo' | 'planet';
    appearance?: 'frog' | 'moling';
    /** 经典形象使用的皮肤 id（frog / lilac-glasses / rain-frog …） */
    skin?: string;
    imageStyle?: 'flat' | 'pseudo3d';
  };
  p2?: {
    courseId?: number | null;
    courseTitle?: string | null;
    subtitle?: {
      segments?: number;
      firstMs?: number;
      lastMs?: number;
      coverageRatio?: number | null;
    } | null;
  };
}

type Listener = (snapshot: LiveSnapshot) => void;

let latest: LiveSnapshot | null = null;
let started = false;
const listeners = new Set<Listener>();

function emit() {
  if (!latest) return;
  for (const listener of [...listeners]) {
    try {
      listener(latest);
    } catch {
      /* 单个订阅者异常不影响其他人 */
    }
  }
}

function start() {
  if (started) return;
  started = true;
  window.cc.onState((snapshot) => {
    latest = snapshot as unknown as LiveSnapshot;
    emit();
  });
  void window.cc
    .bootstrap()
    .then((snapshot) => {
      latest = snapshot as unknown as LiveSnapshot;
      emit();
    })
    .catch(() => {
      /* 首帧拿不到就等下一次 onState */
    });
}

export function watchSnapshot(listener: Listener): () => void {
  start();
  listeners.add(listener);
  if (latest) listener(latest);
  return () => {
    listeners.delete(listener);
  };
}
