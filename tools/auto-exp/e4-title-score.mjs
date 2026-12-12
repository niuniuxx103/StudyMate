/**
 * E4 课程识别：真实课程标题（cc.db）vs 娱乐标题样本；同时统计真实字幕间隙，校准“无字幕 N 秒”。
 * 输出 tools/auto-exp/out/e4-result.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OUT, tempDbCopy, percentile, pct } from './lib.mjs';

const ENT_TITLES = [
  '【原神】4.2版本深渊12层满星速通实录',
  '英雄联盟 上单锐雯 对线教学（其实是整活）',
  '王者荣耀 巅峰赛 2000 分 五杀集锦',
  '我的世界 生存第 38 天：造一座空中城堡',
  'CS2 天梯 上分实录 第 12 期',
  '黑神话悟空 全BOSS无伤攻略 第 3 期',
  '【4K】周杰伦 2024 演唱会 完整版',
  '翻唱《晴天》吉他弹唱 cover',
  '【纯音乐】适合学习的轻音乐 1 小时',
  '舞蹈区 宅舞 教学 恋爱循环',
  '【鬼畜】诸葛亮大战王司徒 名场面',
  '搞笑视频 合集 第 8 弹 笑到停不下来',
  '【番剧】进击的巨人 最终季 第 5 集 解说',
  '电影《流浪地球 3》深度解说',
  '10 分钟看完 2024 年所有大片',
  'Vlog 我的周末日常 做饭 逛超市',
  '沉浸式开箱 新款旗舰手机',
  'iPhone 16 Pro 一个月使用体验 测评',
  '【直播回放】周末杂谈 第 26 期',
  '吃播 一人食 火锅 深夜放毒',
  '自驾川西 7 天 旅行 vlog',
  '猫咪日常 第 100 期 今天也很可爱',
  '整活 挑战 24 小时不吃东西',
  'ASMR 助眠 雨声 3 小时',
  '电竞赛事 JDG vs BLG 决赛 全场回放',
  '【音乐】2024 年度百大 DJ 混音',
  '悬疑短片 一口气看完 第 2 季',
  '硬核测评 机械键盘 横评 20 款',
  '大学生活 宿舍日常 搞笑短剧',
  '【摄影】城市夜景 扫街 第一视角',
  '脱口秀 名场面 合集',
  '篮球 野球场 单挑 集锦',
  '足球 欧冠 决赛 精彩集锦',
  '三国杀 军八 巅峰对决',
  '炉石传说 新版本 上分卡组推荐',
  '【恐怖游戏】逃生 试玩 第 1 期',
  '手办开箱 收藏展示 第 12 期',
  '乐器 架子鼓 翻奏 爆裂鼓手',
  'AI 绘画 生成 美女 壁纸 合集',
  '【沙雕动画】如果历史是一群喵 第 3 集'
];

const COURSE_RE = /教程|课程|公开课|网课|考研|高考|专升本|期末|复习|习题|例题|讲解|精讲|入门|基础|进阶|实战|算法|数据结构|线性代数|高等数学|概率论|离散数学|操作系统|计算机网络|编译原理|数据库|动态规划|机器学习|深度学习|强化学习|Transformer|Python|Java|C\+\+|前端|后端|微积分|物理|化学|经济学|管理学|英语|四级|六级|雅思|托福|Lecture|Course|Tutorial|Lesson|第\s*\d+\s*[讲章节课]|合集|专题|考前|真题|期末|期中/i;
const ENT_RE = /游戏|实况|攻略|解说|吐槽|搞笑|鬼畜|翻唱|音乐|MV|舞蹈|宅舞|番剧|动画|动漫|电影|影视|剪辑|混剪|vlog|开箱|测评|直播|录播|吃播|美食|旅行|日常|整活|挑战|手游|王者|原神|英雄联盟|LOL|CSGO|我的世界|Minecraft|演唱会|电台|ASMR|助眠|集锦|名场面|沙雕|壁纸|回放|试玩|卡组|手办|扫街|篮球|足球|赛事|对决|混音|乐器|鼓/i;

function scoreTitle(title, durationMin) {
  let score = 0;
  const hits = [];
  if (COURSE_RE.test(title)) {
    score += 2;
    hits.push('+2 课程词');
  }
  if (/(第\s*\d+\s*[讲章节课])|(Lesson\s*\d+)/i.test(title)) {
    score += 1;
    hits.push('+1 讲次');
  }
  if (durationMin != null) {
    if (durationMin >= 8) {
      score += 2;
      hits.push('+2 时长≥8min');
    } else if (durationMin < 3) {
      score -= 1;
      hits.push('-1 时长<3min');
    }
  }
  if (ENT_RE.test(title)) {
    score -= 3;
    hits.push('-3 娱乐词');
  }
  return { score, hits };
}

function main() {
  const { dir, db } = tempDbCopy();
  const conn = new DatabaseSync(db, { readOnly: true });
  const courses = conn
    .prepare('SELECT id, title, total_duration_ms FROM course ORDER BY id')
    .all()
    .map((r) => ({
      id: Number(r.id),
      title: String(r.title || ''),
      durationMin: r.total_duration_ms ? Math.round(Number(r.total_duration_ms) / 60000) : null
    }));

  // 真实字幕间隙：校准“连续无字幕”阈值
  const segs = new Map();
  for (const row of conn
    .prepare('SELECT course_id, start_ms, end_ms FROM transcript_segment ORDER BY course_id, start_ms')
    .all()) {
    const id = Number(row.course_id);
    if (!segs.has(id)) segs.set(id, []);
    segs.get(id).push([Number(row.start_ms), Number(row.end_ms)]);
  }
  const gaps = [];
  const perCourse = [];
  for (const [id, list] of segs) {
    const own = [];
    for (let i = 1; i < list.length; i += 1) {
      const g = list[i][0] - list[i - 1][1];
      if (g > 0) {
        gaps.push(g);
        own.push(g);
      }
    }
    perCourse.push({
      courseId: id,
      segments: list.length,
      maxGapS: own.length ? Math.round(Math.max(...own) / 1000) : 0
    });
  }
  conn.close();
  fs.rmSync(dir, { recursive: true, force: true });

  const gapStats = {
    samples: gaps.length,
    p50: Math.round(percentile(gaps, 50) / 1000),
    p90: Math.round(percentile(gaps, 90) / 1000),
    p95: Math.round(percentile(gaps, 95) / 1000),
    p99: Math.round(percentile(gaps, 99) / 1000),
    max: Math.round(Math.max(0, ...gaps) / 1000),
    over30s: gaps.filter((g) => g >= 30000).length,
    over60s: gaps.filter((g) => g >= 60000).length,
    over90s: gaps.filter((g) => g >= 90000).length,
    over120s: gaps.filter((g) => g >= 120000).length,
    perCourse
  };

  const evaluated = [
    ...courses.map((c) => ({ label: 1, set: 'real_course', title: c.title, durationMin: c.durationMin })),
    ...ENT_TITLES.map((t) => ({ label: 0, set: 'entertainment', title: t, durationMin: 15 }))
  ].map((x) => ({ ...x, ...scoreTitle(x.title, x.durationMin) }));

  const sweep = [];
  for (let th = 2; th <= 8; th += 1) {
    let tp = 0;
    let fn = 0;
    let fp = 0;
    let tn = 0;
    const fpTitles = [];
    for (const e of evaluated) {
      const pred = e.score >= th ? 1 : 0;
      if (e.label === 1 && pred === 1) tp += 1;
      if (e.label === 1 && pred === 0) fn += 1;
      if (e.label === 0 && pred === 1) {
        fp += 1;
        if (fpTitles.length < 6) fpTitles.push(e.title);
      }
      if (e.label === 0 && pred === 0) tn += 1;
    }
    sweep.push({
      threshold: th,
      recallCourses: pct(tp, tp + fn),
      falsePositiveRate: pct(fp, fp + tn),
      precision: pct(tp, tp + fp),
      fpTitles
    });
  }

  const report = {
    at: new Date().toISOString(),
    counts: { realCourses: courses.length, entertainment: ENT_TITLES.length },
    courses: evaluated.filter((e) => e.label === 1),
    entertainment: evaluated.filter((e) => e.label === 0),
    sweep,
    gapStats
  };
  fs.writeFileSync(path.join(OUT, 'e4-result.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(
    JSON.stringify(
      {
        counts: report.counts,
        gapStats: { ...gapStats, perCourse: undefined },
        sweep,
        courses: report.courses.map((c) => `${c.score} | ${c.title} | ${c.durationMin}min`)
      },
      null,
      1
    )
  );
}

main();
