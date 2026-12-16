/**
 * 共享时间格式化 / 时间跳转规则的单元测试。
 * 运行：npm run test:shared
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  TIME_JUMP_ACTIONS,
  buildSeekUrl,
  clampMs,
  formatTimecode,
  normalizeMs,
  resolveTimeJump,
  seekSeconds,
  stripSeekParam
} from '../src/time.js';

const PAGE = 'https://www.bilibili.com/video/BV16yhd6BEdf';

test('t 参数使用整数秒，不再带 s 后缀', () => {
  const url = buildSeekUrl(`${PAGE}?p=2`, 1567000);
  assert.ok(url);
  assert.match(url, /[?&]t=1567(&|$)/);
  assert.doesNotMatch(url, /t=1567s/);
  assert.match(url, /[?&]p=2(&|$)/);
});

test('毫秒向下取整到整数秒', () => {
  assert.equal(seekSeconds(1567999), 1567);
  assert.equal(seekSeconds(0), 0);
});

test('超出视频时长时按总时长钳制', () => {
  const url = buildSeekUrl(PAGE, 9_999_000, 3_600_000);
  assert.ok(url);
  assert.match(url, /[?&]t=3600(&|$)/);
  assert.equal(seekSeconds(9_999_000, 3_600_000), 3600);
  assert.equal(clampMs(9_999_000, 3_600_000), 3_600_000);
});

test('时长未知或非法时不钳制，也不产生 NaN', () => {
  assert.equal(seekSeconds(5_000, null), 5);
  assert.equal(seekSeconds(5_000, 0), 5);
  assert.equal(seekSeconds(5_000, Number.NaN), 5);
  assert.equal(seekSeconds(Number.NaN), 0);
  assert.equal(seekSeconds(undefined), 0);
  assert.equal(buildSeekUrl(PAGE, Number.NaN), null);
  assert.equal(buildSeekUrl('not-a-url', 1000), null);
  assert.equal(buildSeekUrl('bilibili-desktop://window/x', 1000), null);
});

test('非法时间显示为 —，超过 1 小时补小时位', () => {
  assert.equal(formatTimecode(null), '—');
  assert.equal(formatTimecode(Number.NaN), '—');
  assert.equal(formatTimecode('abc'), '—');
  assert.equal(formatTimecode(65_000), '01:05');
  assert.equal(formatTimecode(3_600_000), '1:00:00');
  // 999999 秒：以前的 mm:ss 格式化会显示 16666:39
  assert.equal(formatTimecode(999_999_000), '277:46:39');
});

test('normalizeMs：负数收敛到 0，空值/非法值返回 null', () => {
  assert.equal(normalizeMs(-5), 0);
  assert.equal(normalizeMs(''), null);
  assert.equal(normalizeMs(Infinity), null);
  assert.equal(normalizeMs(1234), 1234);
});

test('stripSeekParam 只去掉 t，保留其它参数', () => {
  assert.equal(stripSeekParam(`${PAGE}?p=2&t=100`), `${PAGE}?p=2`);
  assert.equal(stripSeekParam('bilibili-desktop://window/x'), null);
});

test('降级矩阵：有页面时直接定位', () => {
  const target = resolveTimeJump({ pageUrl: `${PAGE}?p=2`, courseUrl: PAGE, startMs: 1567000 });
  assert.equal(target.action, TIME_JUMP_ACTIONS.SEEK);
  assert.match(target.url || '', /[?&]t=1567(&|$)/);
  assert.equal(target.timecode, '26:07');
  assert.equal(target.canAct, true);
});

test('降级矩阵：缺页面但有课程页时打开课程页', () => {
  const target = resolveTimeJump({ pageUrl: null, courseUrl: `${PAGE}?t=99`, startMs: 1567000 });
  assert.equal(target.action, TIME_JUMP_ACTIONS.OPEN_COURSE);
  assert.equal(target.url, PAGE);
  assert.match(target.hint, /没有打开视频页面/);
});

test('降级矩阵：桌面客户端课程只复制时间码，并明确是 OCR 估算', () => {
  const target = resolveTimeJump({
    pageUrl: null,
    courseUrl: 'bilibili-desktop://window/%E7%AE%97%E6%B3%95',
    startMs: 1567000,
    timeReliable: false
  });
  assert.equal(target.action, TIME_JUMP_ACTIONS.COPY);
  assert.equal(target.timecode, '26:07');
  assert.match(target.hint, /桌面端时间为 OCR 估算/);
  assert.match(target.hint, /浏览器扩展/);
  assert.doesNotMatch(target.hint, /回到原片|点一下/);
  assert.doesNotMatch(target.title, /定位到 26:07/);
  assert.equal(target.canAct, true);
});

test('降级矩阵：桌面课程即使有页面地址也不生成精确跳转', () => {
  const target = resolveTimeJump({
    pageUrl: `${PAGE}?p=2`,
    courseUrl: PAGE,
    startMs: 1567000,
    timeReliable: false
  });
  assert.equal(target.action, TIME_JUMP_ACTIONS.COPY);
  assert.equal(target.url, null);
  assert.doesNotMatch(target.title, /定位到/);
});

test('降级矩阵：既无页面也无课程页时复制时间码', () => {
  const target = resolveTimeJump({ pageUrl: null, courseUrl: null, startMs: 12_000 });
  assert.equal(target.action, TIME_JUMP_ACTIONS.COPY);
  assert.match(target.hint, /已复制时间码 00:12/);
});

test('降级矩阵：时间非法且无课程页时禁用并说明，不产生跳转', () => {
  const target = resolveTimeJump({ pageUrl: null, courseUrl: null, startMs: Number.NaN });
  assert.equal(target.action, TIME_JUMP_ACTIONS.DISABLED);
  assert.equal(target.canAct, false);
  assert.equal(target.url, null);
  assert.match(target.hint, /没有可用的时间点/);
});

test('降级矩阵：时间非法但有课程页时打开课程页', () => {
  const target = resolveTimeJump({ pageUrl: PAGE, courseUrl: PAGE, startMs: Number.NaN });
  assert.equal(target.action, TIME_JUMP_ACTIONS.OPEN_COURSE);
  assert.equal(target.url, PAGE);
});
