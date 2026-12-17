/**
 * 回归：浏览器 B 站分集课程（主标题页授权 → p36 → p47 必须能截帧）
 *
 * 覆盖本轮修复：
 *  - 0.43 / 0.5 阈值：分集标题无关键词单 P 时 0.43 不够 0.5；带 ?p= 多 P 信号 +0.12 → 0.55 可为候选
 *  - 去掉 "036-"/"047-" 前缀不误伤《合集》《全集》
 *  - 浏览器路径统一走 identity.mjs：同一 BV 不同 p 各自 canonical（bvid:BV...#pN），同一集复用
 *  - 同一 BV 换 p 沿用授权不重弹；换 BV 必须重新授权
 *  - capture.check：无课程时给出 paused 原因，不静默；p47 会话激活后可上报新课件页（出图）
 *
 * 运行：node --test services/core/test/p1-browser-episode.test.mjs
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';

import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createP1 } from '../src/p1.mjs';
import { judgeScene, SCENE_DEFAULTS, fingerprintOf, normalizeUrl } from '../src/scene.mjs';
import { resolveIdentity, normalizeTitle, parseEpisode, stripEpisodePrefix } from '../src/identity.mjs';

const BV = 'BV1ATPQz5ETB';
const MAIN = {
  url: `https://www.bilibili.com/video/${BV}`,
  title: 'springboot(2026)从入门到精通_哔哩哔哩_bilibili',
  playing: false,
  currentTime: 3,
  duration: 1957,
  parts: 1,
  zone: null,
  tabId: 1,
  hasVideo: true
};
const P36 = {
  ...MAIN,
  url: `https://www.bilibili.com/video/${BV}?p=36`,
  title: '036-配合@Builder注解的@Singular注解_哔哩哔哩_bilibili',
  playing: true,
  duration: 1284
};
const P47 = {
  ...MAIN,
  url: `https://www.bilibili.com/video/${BV}?p=47`,
  title: '047-web自动配置都默认配置了什么_哔哩哔哩_bilibili',
  playing: true,
  currentTime: 336,
  duration: 1957
};

function makeP1() {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const logs = [];
  const p1 = createP1({
    store,
    dataDir: os.tmpdir(),
    log: (...args) => logs.push(args.join(' ')),
    emit: () => {},
    requestExtension: () => true
  });
  return { p1, store, db, logs };
}

test('阈值回归：047 分集标题 0.43 < 0.5 不进候选；带 ?p=47 多 P 信号后 0.55 进候选', () => {
  assert.equal(SCENE_DEFAULTS.keywordThreshold, 0.5);
  const single = judgeScene({ ...P47, url: `https://www.bilibili.com/video/${BV}`, parts: 1 });
  assert.equal(single.confidence, 0.43, '无关键词/无 parts/无分区：0.08+0.25+0.10=0.43');
  assert.equal(single.candidate, false, '0.43 低于 0.5 关键词阈值，不候选');
  assert.equal(single.reason, '课程特征不足');
  assert.equal(single.verdict, 'not_course');

  const multi = judgeScene({ ...P47, parts: 1 });
  assert.equal(multi.confidence, 0.55, 'URL ?p=47 补 0.12 → 0.55');
  assert.equal(multi.candidate, true, '多 P 长视频分集兜底为候选');
  assert.ok(multi.signals.includes('multi-part-episode'));
});

test('区域语言前缀：/zh-Hans/video/BV…/?p=36 仍按 B 站视频页判定为候选', () => {
  for (const prefix of ['zh-Hans', 'zh-Hant', 'en']) {
    const localized = {
      ...P36,
      url: `https://www.bilibili.com/${prefix}/video/${BV}/?p=36`
    };
    const scene = judgeScene(localized, { knownBvid: true });
    assert.equal(scene.normalizedUrl, `https://www.bilibili.com/video/${BV}?p=36`, '规范化后不带语言前缀');
    assert.equal(scene.candidate, true, `${prefix} 前缀下应仍为候选`);
    assert.ok(!scene.signals.includes('path-not-video'));
  }
  const live = judgeScene({ ...P36, url: `https://www.bilibili.com/zh-Hans/live/123` });
  assert.equal(live.candidate, false, '语言前缀下的直播页不进候选');
});

test('分集前缀：#036/#047 去掉后正常匹配；《合集》《全集》不被误伤', () => {
  assert.equal(stripEpisodePrefix('036-配合@Builder注解'), '配合@Builder注解');
  assert.equal(stripEpisodePrefix('047-web自动配置都默认配置了什么'), 'web自动配置都默认配置了什么');
  assert.equal(stripEpisodePrefix('《合集》Java 基础'), '《合集》Java 基础');
  assert.equal(stripEpisodePrefix('《全集》数据结构'), '《全集》数据结构');
  assert.equal(parseEpisode('036-配合@Builder注解').episode, 36);
  assert.equal(parseEpisode('047-web自动配置都默认配置了什么').episode, 47);
  assert.equal(parseEpisode('《合集》Java 基础').episode, null, '合集不是集数');
  assert.equal(normalizeTitle('036-配合@Builder注解_哔哩哔哩_bilibili'), normalizeTitle('配合@Builder注解_哔哩哔哩_bilibili'));

  // 关键词“合集/全集”仍能命中（prefix 规则不会把它们当数字剥掉）
  const c = judgeScene({ ...MAIN, title: '《合集》Java 零基础', duration: 1200, parts: 1, zone: null });
  assert.ok(c.signals.some((s) => s.startsWith('keyword:')));
  assert.ok(c.confidence >= 0.5);
});

test('identity：同一 BV 不同 p 分属不同 canonical；同一集稳定复用；主页面兼容旧 bvid', () => {
  const i1 = resolveIdentity({ title: MAIN.title, url: MAIN.url });
  const i36 = resolveIdentity({ title: P36.title, url: P36.url });
  const i47 = resolveIdentity({ title: P47.title, url: P47.url });
  assert.equal(i1.canonicalKey, `bvid:${BV}`);
  assert.equal(i36.canonicalKey, `bvid:${BV}#p36`);
  assert.equal(i47.canonicalKey, `bvid:${BV}#p47`);
  assert.equal(i36.episodeNo, 36);
  assert.equal(i47.episodeNo, 47);
  assert.notEqual(i36.canonicalKey, i47.canonicalKey);
  assert.equal(resolveIdentity({ title: P47.title, url: P47.url }).canonicalKey, i47.canonicalKey, '同一集重看稳定');
  assert.equal(normalizeUrl(P47.url), `https://www.bilibili.com/video/${BV}?p=47`);
  assert.notEqual(fingerprintOf(P36), fingerprintOf(P47));
});

test('端到端（core 侧）：主标题页授权 → p36 → p47，换集沿用授权、会话不断、p47 能截帧并出图', () => {
  const { p1, logs } = makeP1();

  // 0) 未进入课程页：不静默，暴露 paused 原因
  p1.onPageState({ ...MAIN, url: 'https://www.bilibili.com/', title: '哔哩哔哩', hasVideo: false, duration: 0 });
  const blocked = p1.captureCheck({});
  assert.equal(blocked.active, false);
  assert.equal(blocked.reason, 'no-course');
  assert.match(blocked.paused.message, /已暂停：未识别到课程/);
  assert.equal(p1.status().capture.paused.reason, 'no-course');

  // 1) 主标题页：0.51 命中「入门」→ 询问 → 授权 → 开启会话
  p1.onPageState(MAIN);
  assert.ok(p1.status().ask?.id, '主页面应发起询问');
  assert.equal(p1.consent('allow').ok, true);
  const s1 = p1.status().session;
  assert.ok(s1);
  const mainCourseId = p1.status().course.id;
  assert.equal(p1.status().course.canonicalKey, `bvid:${BV}`);
  assert.equal(p1.captureCheck({ allowPaused: true }).active, true);

  // 2) 切到 p36：结束旧集会话改开新集课程，沿用授权（不弹窗）并自动开始会话
  p1.onPageState(P36);
  const st36 = p1.status();
  assert.equal(st36.ask, null, '同 BV 换集不重新弹窗');
  assert.ok(st36.session, 'p36 应有会话');
  assert.notEqual(st36.session.courseId, mainCourseId, 'p36 应是独立课程行');
  assert.equal(st36.course.canonicalKey, `bvid:${BV}#p36`);
  assert.equal(st36.consent.state, 'allowed');
  assert.equal(p1.captureCheck({}).active, true, 'p36 播放中允许截帧');

  // 3) 切到 p47：同样不断，能截帧，并能写入课件页（出图）
  p1.onPageState(P47);
  const st47 = p1.status();
  assert.equal(st47.ask, null, 'p47 不重新弹窗');
  assert.ok(st47.session, 'p47 应有会话');
  assert.equal(st47.course.canonicalKey, `bvid:${BV}#p47`);
  assert.notEqual(st47.course.id, st36.course.id);
  const check47 = p1.captureCheck({});
  assert.equal(check47.active, true, 'p47 播放中 capture.check 必须 active');
  assert.equal(check47.courseId, st47.course.id);
  const reported = p1.slideReport({
    action: 'new',
    pageKey: 'p1',
    phash: '0123456789abcdef',
    imagePath: 'slides/p1.png',
    width: 1600,
    height: 900,
    timeMs: 336000
  });
  assert.equal(reported.ok, true);
  assert.ok(reported.slide && reported.slide.pageNo >= 1, '应写入一页新课件');
  assert.equal(p1.status().capture.slides, 1, 'p47 课件数应为 1（不是 0）');
  assert.ok(logs.some((l) => l.includes('同视频换集')), '日志应记录同视频换集');

  // 4) 换到另一个 BV：必须结束会话并重新授权（不能越权抓别的视频）
  const otherBv = {
    ...MAIN,
    url: 'https://www.bilibili.com/video/BV1yy411c7mE',
    title: '数据结构 第3讲 栈与队列_哔哩哔哩_bilibili',
    playing: true
  };
  p1.onPageState(otherBv);
  const stOther = p1.status();
  assert.equal(stOther.session, null, '换 BV 后旧会话必须结束');
  assert.ok(stOther.ask?.id, '换 BV 必须重新发起授权询问');
  assert.equal(p1.captureCheck({}).active, false, '未授权新 BV 前不能截帧');
});