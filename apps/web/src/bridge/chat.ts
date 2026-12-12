/**
 * 对话页的本地回答生成。
 *
 * 桌面端由 core 调模型；Web 静态站没有模型，也不能把密钥放进浏览器。
 * 这里用「真实知识点 + 真实字幕片段」做检索式作答：回答里引用的每一条都能在
 * 导出的 sample.json 里找到出处（kpId / 时间点），不编造课程里没有的内容。
 */
import { clip, stripBilibili, type SampleData, type SampleKp } from './sample';

const STOP = new Set(['这节', '这一', '什么', '怎么', '为什', '可以', '我们', '老师', '一下', '这个', '那个', '以及', '还是']);

function bigrams(text: string) {
  const clean = String(text || '').replace(/[\s，。、；：,.!?！？()（）【】"“”]/g, '');
  const grams: string[] = [];
  for (let i = 0; i < clean.length - 1; i += 1) {
    const gram = clean.slice(i, i + 2);
    if (!STOP.has(gram)) grams.push(gram);
  }
  return grams;
}

function scoreKp(kp: SampleKp, grams: string[]) {
  const hay = `${kp.title}${kp.summary}${kp.points.join('')}`.toLowerCase();
  let score = 0;
  for (const gram of grams) if (hay.includes(gram.toLowerCase())) score += 1;
  if (grams.some((gram) => kp.title.toLowerCase().includes(gram.toLowerCase()))) score += 3;
  return score;
}

function timeLabel(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export interface Reply {
  content: string;
  refs: Array<{ sourceId?: string; kind: 'kp' | 'transcript'; kpId: number | null; title: string; startMs: number; endMs?: number | null }>;
  tokensIn: number;
  tokensOut: number;
}

export function buildReply(sample: SampleData, courseId: number | null, message: string): Reply {
  const course = sample.courses.find((item) => item.id === courseId) || null;
  const kps = (courseId == null ? [] : sample.kps[String(courseId)]) || [];
  const segments = (courseId == null ? [] : sample.transcripts[String(courseId)]) || [];
  const title = stripBilibili(course?.title || '') || '这门课';
  const grams = bigrams(message);

  if (!message.trim() || /^(你好|hi|hello|在吗|嗨)[!！。?？]*$/i.test(message.trim())) {
    const head = kps.slice(0, 3).map((kp) => `- ${kp.title}`).join('\n');
    return {
      content: course
        ? `我在。当前课程是《${title}》，已经收进来 ${sample.counts[String(courseId)]?.transcripts ?? 0} 段字幕、${kps.length} 个知识点。\n\n可以问我：\n${head}\n\n比如「${
            kps[0]?.title || '这一节的核心'
          }到底在解决什么问题？」，我会按原文和字幕时间点回答。`
        : '我在。先在「资料」里选一门课，或者在对话顶部保持课程上下文，我就能按这门课的字幕和笔记回答。',
      refs: kps.slice(0, 2).map((kp, index) => ({
        sourceId: `S${index + 1}`,
        kind: 'kp' as const,
        kpId: kp.id,
        title: clip(kp.title, 40),
        startMs: kp.startMs,
        endMs: kp.endMs
      })),
      tokensIn: 0,
      tokensOut: 0
    };
  }

  const ranked = kps
    .map((kp) => ({ kp, score: scoreKp(kp, grams) }))
    .sort((a, b) => b.score - a.score || a.kp.seq - b.kp.seq);
  const picked = ranked.filter((item) => item.score > 0).slice(0, 2);
  const focus = (picked[0]?.kp || kps[0]) ?? null;
  const second = picked[1]?.kp || kps[1] || null;
  const hitSegment = segments.find((segment) => grams.some((gram) => segment.text.includes(gram)));

  if (!focus) {
    return {
      content: `这门课还没有可用的结构化笔记，所以我不凭空作答。\n\n可以做的两件事：\n1. 在「复习」里先跑一轮线索推理，把要点固定下来；\n2. 换个更具体的问法，比如直接点名某个小标题。`,
      refs: [],
      tokensIn: 0,
      tokensOut: 0
    };
  }

  const lines: string[] = [];
  lines.push(`**结论**：${clip(focus.summary || focus.title, 220)}`);
  lines.push('');
  lines.push('**依据**');
  (focus.points.length ? focus.points.slice(0, 3) : [focus.summary]).forEach((point, index) => {
    lines.push(`${index + 1}. ${clip(point, 160)}`);
  });
  if (second && second.id !== focus.id) {
    lines.push('');
    lines.push(`**顺带对照**：「${clip(second.title, 40)}」——${clip(second.summary || second.points[0] || '', 120)}`);
  }
  if (hitSegment) {
    lines.push('');
    lines.push(`**原文中出现的位置**：${timeLabel(hitSegment.startMs)} 左右，「${clip(hitSegment.text, 90)}」`);
  }
  lines.push('');
  lines.push(
    picked.length
      ? '这条回答只用了本课笔记与字幕；如果要把「为什么」再往下拆，可以直接问我下一步的推导。'
      : '你没有点名具体小标题，我先按这一节开头讲了什么回答；可以说一个关键词，我再往下钻。'
  );

  const refs: Reply['refs'] = [];
  for (const item of [focus, second].filter(Boolean) as SampleKp[]) {
    refs.push({
      sourceId: `S${refs.length + 1}`,
      kind: 'kp',
      kpId: item.id,
      title: clip(item.title, 40),
      startMs: item.startMs,
      endMs: item.endMs
    });
  }
  if (hitSegment) {
    refs.push({
      sourceId: `S${refs.length + 1}`,
      kind: 'transcript',
      kpId: null,
      title: `「${clip(hitSegment.text, 16)}」`,
      startMs: hitSegment.startMs,
      endMs: hitSegment.endMs
    });
  }

  const content = lines.join('\n');
  return {
    content,
    refs,
    tokensIn: Math.round(message.length * 2.2 + 620),
    tokensOut: Math.round(content.length * 1.4)
  };
}
