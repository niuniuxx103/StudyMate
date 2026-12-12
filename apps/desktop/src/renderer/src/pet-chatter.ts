/**
 * 桌宠主动互动的本地语料。
 * 零模型调用：只用固定模板 + 现有知识点标题做字符串填充。
 */

export const IDLE_LINES = [
  '今天想学点什么？打开 B 站课程我就开始记。',
  '收藏夹里那节课，要不要开个头？',
  '我在。开课后我会盯着课件和字幕。',
  '学一会儿就歇两眼，别硬撑。',
  '需要复盘时，右键找我要资料。',
  '重点我先记在本子上，你只管听。',
  '课程页打开着的话，我不会来打扰。',
  '慢慢来，听懂比看完重要。',
  '喝水了吗？起身走两分钟再回来。',
  '要是不知道学什么，就从上次没看完的那节接着看。',
  '桌面乱的话，先清一小块，心也会静一点。',
  '今天只要开个头，剩下的交给惯性。',
  '遇到卡住的地方，先记下来，别耗在原地。',
  '开着课发呆也算坐在书桌前，比刷短视频强。',
  '想复盘的话，我可以把重点整理成资料包。',
  '坐久了把肩膀往后转两圈。',
  '别急着追进度，先把上一节弄明白。',
  '需要我在旁边陪着，就打开课程页。'
];

export const ACTIVE_LINES = [
  '这段我记下了，回头在面板里能翻到。',
  '刚才那页课件我截到了。',
  '进度我盯着，你专心听。',
  '有不懂的，点我打开面板。',
  '字幕我在存，重点跑不掉。',
  '暂停也没事，回来我接着记。'
];

export const END_LINES = ['这节课收尾了，重点都在资料包里。'];

export function focusLine(minutes: number) {
  return `已经学了 ${minutes} 分钟，眼睛歇 30 秒。`;
}

export function kpLines(title: string) {
  const short = String(title || '').trim().slice(0, 18);
  if (!short) return [];
  return [
    `「${short}」记下了，回头复习从这里看。`,
    `刚讲到「${short}」，点我可以记一笔。`,
    `「${short}」这段已归档。`
  ];
}

export function pick<T>(list: T[], rand: () => number = Math.random): T | null {
  if (!list.length) return null;
  return list[Math.floor(rand() * list.length) % list.length];
}
