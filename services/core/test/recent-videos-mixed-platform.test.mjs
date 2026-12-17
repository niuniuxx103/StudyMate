/**
 * 回归：最近视频列表同时包含浏览器 B 站与桌面端课程，按最近访问排序；
 * 不能因为浏览器课程 platform='bilibili' 就被过滤掉，否则新采集的网页视频不更新。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';

function makeStore() {
  const { db } = openDatabase({ file: ':memory:' });
  return { db, store: createStore({ db }) };
}

test('最近视频：浏览器 B 站新课程排第一，总数包含两种平台，已删除不出现', () => {
  const { db, store } = makeStore();
  const desktop = store.upsertCourse({
    fingerprint: 'desktop-old',
    platform: 'bilibili_desktop',
    title: '桌面端旧视频',
    url: 'bilibili-desktop://window/old',
    totalDurationMs: 600000
  });
  const browser = store.upsertCourse({
    fingerprint: 'browser-new',
    platform: 'bilibili',
    title: '048-关于webmvc自动配置中的静态资源配置_哔哩哔哩_bilibili',
    url: 'https://www.bilibili.com/video/BV1ATPQz5ETB?p=48',
    totalDurationMs: 1957000
  });
  const deleted = store.upsertCourse({
    fingerprint: 'browser-deleted',
    platform: 'bilibili',
    title: '已删除的课程',
    url: 'https://www.bilibili.com/video/BVdeleted',
    totalDurationMs: 1000
  });
  const now = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE course SET last_seen_at = ? WHERE id = ?').run(now - 3600, desktop.id);
  db.prepare('UPDATE course SET last_seen_at = ? WHERE id = ?').run(now, browser.id);
  db.prepare("UPDATE course SET deleted_at = ?, deleted_reason = 'user' WHERE id = ?").run(now, deleted.id);

  const sid = store.beginSession({ courseId: browser.id, mode: 'text_only', slideEnabled: 1, source: 'manual' });
  store.addTranscriptSegments(browser.id, sid, [{ startMs: 0, endMs: 1000, text: '浏览器新视频字幕' }]);

  assert.equal(store.recentDesktopTotal(), 2, '总数应为 1 桌面 + 1 浏览器，不含已删除');
  const list = store.recentDesktopCourses(5);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, browser.id, '最新浏览器视频必须排第一');
  assert.equal(list[0].platform, 'bilibili');
  assert.equal(list[0].segments, 1, '应带字幕统计');
  assert.equal(list[1].id, desktop.id);
  assert.ok(!list.some((c) => c.id === deleted.id), '回收站课程不应出现');
});