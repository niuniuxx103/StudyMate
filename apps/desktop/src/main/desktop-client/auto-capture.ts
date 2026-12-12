/** 课程识别分与指纹（阈值来自 E4 实验：提示 ≥2、自动 ≥4 且时长 ≥8min）。 */
import crypto from 'node:crypto';

export const AUTO_SCORE = 4;
export const PROMPT_SCORE = 2;
export const MIN_AUTO_MS = 8 * 60_000;

const COURSE_RE =
  /教程|课程|公开课|网课|考研|高考|专升本|期末|复习|习题|例题|讲解|精讲|入门|基础|进阶|实战|算法|数据结构|线性代数|高等数学|概率论|离散数学|操作系统|计算机网络|编译原理|数据库|动态规划|机器学习|深度学习|强化学习|Transformer|Python|Java|C\+\+|前端|后端|微积分|物理|化学|经济学|管理学|英语|四级|六级|雅思|托福|Lecture|Course|Tutorial|Lesson|第\s*\d+\s*[讲章节课]|合集|专题|考前|真题|期中/i;
const LESSON_RE = /(第\s*\d+\s*[讲章节课])|(Lesson\s*\d+)/i;
const ENT_RE =
  /游戏|实况|攻略|解说|吐槽|搞笑|鬼畜|翻唱|音乐|MV|舞蹈|宅舞|番剧|动画|动漫|电影|影视|剪辑|混剪|vlog|开箱|测评|直播|录播|吃播|美食|旅行|日常|整活|挑战|手游|王者|原神|英雄联盟|LOL|CSGO|我的世界|Minecraft|演唱会|电台|ASMR|助眠|集锦|名场面|沙雕|壁纸|回放|试玩|卡组|手办|扫街|篮球|足球|赛事|对决|混音|乐器|鼓/i;

export interface CourseScore {
  score: number;
  hits: string[];
}

export function scoreCourse(title: string, durationMs: number | null, history: boolean): CourseScore {
  let score = 0;
  const hits: string[] = [];
  if (history) {
    score += 3;
    hits.push('+3 历史课程');
  }
  if (COURSE_RE.test(title)) {
    score += 2;
    hits.push('+2 课程词');
  }
  if (LESSON_RE.test(title)) {
    score += 1;
    hits.push('+1 讲次');
  }
  if (durationMs != null && durationMs > 0) {
    const mins = durationMs / 60_000;
    if (mins >= 8) {
      score += 2;
      hits.push('+2 时长≥8min');
    } else if (mins < 3) {
      score -= 1;
      hits.push('-1 时长<3min');
    }
  } else if (durationMs == null) {
    // 时长未知（读不到控制栏）时不计分，也不惩罚；自动开始仍需 >=4
  }
  if (ENT_RE.test(title)) {
    score -= 3;
    hits.push('-3 娱乐词');
  }
  return { score, hits };
}

/** 与 core 的 desktopFingerprint 保持同一算法，跳过名单才能跨端一致 */
export function desktopFingerprint(title: string, aid?: number | null): string {
  const name = String(title || '').trim();
  const key = `bilibili_desktop|${aid ? `av${aid}` : name}|${name}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}
