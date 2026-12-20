/**
 * Web 渲染层与桌面悬浮窗回归检查（无第三方测试框架）。
 *
 * 覆盖：
 * - 390px 布局、资料页知识点数据形状、Web 课程页采集入口；
 * - 桌面端时间锚点降级：悬浮窗不渲染 seek 链接，只给复制时间码 / 打开课程页；
 * - 浏览器扩展未连接时的复制提示；扩展已连接时保持原跳转行为。
 *
 * 前置：npm run build:web；悬浮窗检查还需要 npm run build（out/renderer）。
 * 运行：npm run check:web
 * 浏览器：优先 CHROME_PATH，其次常见 Chrome / Chromium 路径。
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
const DESKTOP_OUT = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
].filter(Boolean);

const failures = [];
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`  通过  ${name}${detail ? ` · ${detail}` : ''}`);
    return;
  }
  failures.push(name);
  console.log(`  失败  ${name}${detail ? ` · ${detail}` : ''}`);
}

/** 收集构建产物里的 js/css，用于断言新盘面已打包、死键已清理。 */
function bundleText(dir) {
  if (!existsSync(dir)) return '';
  let text = '';
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (!/\.(js|css)$/.test(name)) continue;
    const info = statSync(file);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) continue;
    text += readFileSync(file, 'utf8');
  }
  return text;
}

const desktopBundle = bundleText(path.join(DESKTOP_OUT, 'assets'));
const webBundle = bundleText(path.join(DIST, 'app', 'assets'));
check('桌面构建包含卡牌工坊：扇形牌列 / 双槽 / 成功金线 / 失败墨迹',
  desktopBundle.includes('cg-card-pos') &&
    desktopBundle.includes('cg-slot-layer') &&
    desktopBundle.includes('cg-gold-trace') &&
    desktopBundle.includes('cg-ink'));
check('Web 构建复用同一套卡牌工坊样式（不白屏）',
  webBundle.includes('cg-card') && webBundle.includes('cg-slot') && webBundle.includes('cg-desk'));
check('旧固定卡位合成台已下线',
  !desktopBundle.includes('infer-card-well') && !webBundle.includes('infer-card-well'));
check('构建产物不再包含死键 review.inference.mode',
  !desktopBundle.includes('review.inference.mode') && !webBundle.includes('review.inference.mode'));

if (!existsSync(path.join(DIST, 'app', 'index.html'))) {
  console.error('缺少 apps/web/dist/app/index.html，请先运行：npm run build:web');
  process.exit(1);
}
const executablePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!executablePath) {
  console.error('没有找到 Chrome/Chromium，请设置 CHROME_PATH 后重试');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml'
};

/** 静态目录服务器；两个入口（Web dist / 桌面 renderer 产物）各起一个 */
function serveDir(root) {
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(root, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const server = await serveDir(DIST);
const origin = `http://127.0.0.1:${server.address().port}`;
const floatServer = existsSync(path.join(DESKTOP_OUT, 'float-note.html')) ? await serveDir(DESKTOP_OUT) : null;
const floatOrigin = floatServer ? `http://127.0.0.1:${floatServer.address().port}` : null;

const browser = await puppeteer.launch({
  executablePath,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader']
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  console.log('390px 布局与资料页');
  const mobile = await browser.newPage();
  await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await mobile.evaluateOnNewDocument(() => {
    try {
      sessionStorage.clear();
      localStorage.clear();
    } catch {
      /* 隐私模式 */
    }
  });
  await mobile.goto(`${origin}/app/#/achievements`, { waitUntil: 'load', timeout: 60000 });
  await sleep(2000);
  await mobile.evaluate(() => {
    const button = [...document.querySelectorAll('.lib-seg button')].find((el) => el.textContent.includes('当前课程'));
    button?.click();
  });
  await sleep(1000);

  const layout = await mobile.evaluate(() => {
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect() || null;
    const nav = rect('.sidenav');
    const main = rect('.main');
    const shell = getComputedStyle(document.querySelector('.shell'));
    const text = document.body.innerText;
    const buttons = [...document.querySelectorAll('.achievement-kp-actions button')].map((el) => el.textContent.trim());
    return {
      columns: shell.gridTemplateColumns.trim().split(/\s+/).length,
      mainWidth: main ? Math.round(main.width) : 0,
      navTop: nav ? Math.round(nav.top) : 0,
      mainTop: main ? Math.round(main.top) : 0,
      mainHeight: main ? Math.round(main.height) : 0,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      kpRows: document.querySelectorAll('.achievement-kp').length,
      stuckConfirming: text.includes('正在确认'),
      emptyKp: text.includes('暂无知识点'),
      navLabels: [...document.querySelectorAll('.sidenav .nav-item')].map((el) => el.textContent.trim()).join('/'),
      buttons,
      estimate: document.querySelectorAll('.achievement-kp-estimate').length
    };
  });
  check('主区与导航改为单列', layout.columns === 1, `主区 ${layout.mainWidth}px`);
  check('主区拿到整行宽度', layout.mainWidth >= 360, `${layout.mainWidth}px`);
  check('没有横向溢出', layout.scrollWidth <= layout.innerWidth, `${layout.scrollWidth}/${layout.innerWidth}`);
  check('导航在底部', layout.navTop >= layout.mainTop + layout.mainHeight - 2, `navTop=${layout.navTop}`);
  check('六个导航项都在', layout.navLabels.split('/').length === 6, layout.navLabels);
  check('最近知识点有数据', layout.kpRows > 0, `${layout.kpRows} 条`);
  check('不再卡在「正在确认」', !layout.stuckConfirming);
  check('不再假装没有知识点', !layout.emptyKp);
  check('演示课程不误标估算', layout.estimate === 0);
  check('缺网页地址时给复制时间码', layout.buttons.includes('复制时间码'));
  check('缺网页地址时不出现死跳转', !layout.buttons.includes('跳视频'));

  console.log('Web 课程页');
  await mobile.goto(`${origin}/app/#/capture`, { waitUntil: 'load', timeout: 60000 });
  await sleep(1000);
  const capture = await mobile.evaluate(() => {
    const text = document.body.innerText;
    const buttons = [...document.querySelectorAll('button')].map((el) => el.textContent.trim());
    return {
      hint: text.includes('采集需要 Windows 桌面端'),
      begin: buttons.includes('开始伴学') || buttons.includes('仍然开始'),
      allow: buttons.includes('允许采集'),
      captureTest: buttons.includes('截屏自检')
    };
  });
  check('提示采集需要 Windows 桌面端', capture.hint);
  check('隐藏开始伴学', !capture.begin);
  check('隐藏允许采集', !capture.allow);
  check('隐藏截屏自检', !capture.captureTest);

  console.log('设置页与复习页（合成台接线）');
  await mobile.goto(`${origin}/app/#/settings`, { waitUntil: 'load', timeout: 60000 });
  await sleep(1500);
  await mobile.evaluate(() => {
    const tab = [...document.querySelectorAll('.settings-tab')].find((el) => el.textContent.includes('数据'));
    tab?.click();
  });
  await sleep(600);
  const settingsUi = await mobile.evaluate(() => ({
    text: document.body.innerText,
    tabCount: document.querySelectorAll('.settings-tab').length,
    segmented: document.querySelectorAll('[role="group"][aria-label*="线索推理"]').length
  }));
  check('设置页六个分类都在', settingsUi.tabCount === 6, `${settingsUi.tabCount} 个`);
  check('不再暴露「线索推理玩法」开关', !settingsUi.text.includes('线索推理玩法') && settingsUi.segmented === 0);
  check('设置页明确当前为合成台', settingsUi.text.includes('合成台'));

  await mobile.goto(`${origin}/app/#/review`, { waitUntil: 'load', timeout: 60000 });
  await sleep(2200);
  const reviewUi = await mobile.evaluate(() => ({
    page: Boolean(document.querySelector('.review-page')),
    plan: Boolean(document.querySelector('.review-plan-card')),
    calendar: Boolean(document.querySelector('.review-calendar')),
    text: document.body.innerText
  }));
  check('复习页正常渲染（不白屏）', reviewUi.page && reviewUi.plan && reviewUi.calendar);
  check('复习页没有加载失败文案', !/复习数据加载失败|任务加载失败/.test(reviewUi.text));

  console.log('悬浮窗时间锚点降级');
  if (!floatOrigin) {
    check('找到桌面 renderer 产物（先运行 npm run build）', false);
  } else {
    /** 只提供悬浮窗真正用到的字段；其余方法用 Proxy 兜底，避免碰 core 协议 */
    async function openFloat({ platform, timeReliable, extension, courseUrl }) {
      const page = await browser.newPage();
      await page.setViewport({ width: 420, height: 560, deviceScaleFactor: 1 });
      await page.evaluateOnNewDocument(
        (config) => {
          const snapshot = {
            appVersion: '0.0.0-test',
            paths: { endpoint: 'http://127.0.0.1:0', logs: '', data: '' },
            page: config.extension
              ? { url: config.courseUrl, title: '测试课程', platform: 'bilibili', source: 'extension', playing: true, currentTime: 0, duration: 3600 }
              : null,
            extension: config.extension,
            clients: { desktop: 1, extension: config.extension ? 1 : 0 },
            p1: {
              scene: null,
              ask: null,
              consent: { state: 'allowed', source: 'desktop_toggle', suppressUntil: null },
              course: {
                id: 1,
                fingerprint: 'f',
                title: '测试课程',
                upName: null,
                zone: null,
                url: config.courseUrl,
                autoPolicy: 'manual',
                suppressUntil: null,
                sceneConfidence: null,
                platform: config.platform,
                timeReliable: config.timeReliable
              },
              session: { id: 1, courseId: 1, startedAt: 1, mode: 'manual' },
              capture: { active: true, slides: 3 }
            },
            p2: null,
            chat: { threadId: null, messages: [], streaming: null },
            pet: null,
            library: null,
            review: null
          };
          const notes = [
            {
              id: 1,
              courseId: 1,
              seq: 1,
              title: '测试知识点',
              summary: '用于检查悬浮窗的降级按钮',
              points: [],
              tags: [],
              codeText: null,
              startMs: 754000,
              endMs: 790000,
              slideId: null,
              relatedKpId: null,
              state: 'active',
              noteKind: 'key',
              createdAt: 1
            }
          ];
          const base = {
            runtime: 'desktop',
            bootstrap: async () => snapshot,
            onState: () => () => {},
            noteList: async () => ({ ok: true, notes }),
            noteAdd: async () => ({ ok: true, id: 2 }),
            noteDelete: async () => ({ ok: true }),
            noteRestore: async () => ({ ok: true }),
            floatNoteClose: async () => {},
            openExternal: async (url) => {
              window.__opened = url;
              return { ok: true };
            },
            command: async (name, args) => {
              window.__commands = (window.__commands || []).concat([{ name, args }]);
              return { ok: true };
            }
          };
          window.cc = new Proxy(base, {
            get(target, prop) {
              if (prop in target) return target[prop];
              return async () => ({ ok: true });
            }
          });
        },
        { platform, timeReliable, extension, courseUrl }
      );
      await page.goto(`${floatOrigin}/float-note.html`, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => document.querySelectorAll('.float-note-card').length > 0, { timeout: 10000 });
      return page;
    }

    const courseUrl = 'https://www.bilibili.com/video/BV1test';
    const offline = await openFloat({ platform: 'bilibili', timeReliable: true, extension: null, courseUrl });
    const offlineUi = await offline.evaluate(() => {
      const time = document.querySelector('.float-time');
      return {
        tag: time?.tagName || '',
        title: time?.getAttribute('title') || '',
        actions: [...document.querySelectorAll('.float-time-action')].map((el) => el.textContent.trim()),
        hasSeek: Boolean(document.querySelector('.float-time[title="跳转到这个时间"]'))
      };
    });
    check('扩展未连接：时间码不再渲染成 seek 按钮', offlineUi.tag === 'SPAN', offlineUi.tag);
    check('扩展未连接：提供复制时间码', offlineUi.actions.includes('复制时间码'));
    check('扩展未连接：提供打开课程页', offlineUi.actions.includes('打开课程页'));
    check('扩展未连接：没有跳转按钮', !offlineUi.hasSeek);
    await offline.evaluate(() => {
      const button = [...document.querySelectorAll('.float-time-action')].find((el) => el.textContent.includes('复制时间码'));
      button?.click();
    });
    await offline.waitForFunction(() => Boolean(document.querySelector('.float-hint')?.innerText), { timeout: 5000 });
    const offlineHint = await offline.evaluate(() => document.querySelector('.float-hint')?.innerText || '');
    check('扩展未连接：复制后明确提示', /浏览器扩展未连接，已复制时间码/.test(offlineHint), offlineHint.slice(0, 42));
    await offline.evaluate(() => {
      const button = [...document.querySelectorAll('.float-time-action')].find((el) => el.textContent.includes('打开课程页'));
      button?.click();
    });
    await sleep(400);
    const offlineOpened = await offline.evaluate(() => window.__opened || '');
    check('扩展未连接：可打开课程页', offlineOpened === courseUrl, offlineOpened);
    await offline.close();

    const online = await openFloat({
      platform: 'bilibili',
      timeReliable: true,
      extension: { version: '1.0.0', browser: 'chrome' },
      courseUrl
    });
    const onlineUi = await online.evaluate(() => ({
      tag: document.querySelector('.float-time')?.tagName || '',
      title: document.querySelector('.float-time')?.getAttribute('title') || ''
    }));
    check('扩展已连接：保持跳转按钮', onlineUi.tag === 'BUTTON' && onlineUi.title === '跳转到这个时间');
    await online.evaluate(() => document.querySelector('.float-time')?.click());
    await sleep(400);
    const seekCalls = await online.evaluate(() => (window.__commands || []).filter((item) => item.name === 'page.seek.to'));
    check('扩展已连接：仍发送 page.seek.to', seekCalls.length === 1, `${seekCalls.length} 次`);
    await online.close();

    const desktop = await openFloat({
      platform: 'bilibili_desktop',
      timeReliable: false,
      extension: { version: '1.0.0', browser: 'chrome' },
      courseUrl
    });
    const desktopUi = await desktop.evaluate(() => {
      const time = document.querySelector('.float-time');
      return {
        tag: time?.tagName || '',
        text: time?.textContent?.trim() || '',
        estimate: document.querySelector('.float-estimate')?.textContent?.trim() || '',
        actions: [...document.querySelectorAll('.float-time-action')].map((el) => el.textContent.trim()),
        hasSeek: Boolean(document.querySelector('.float-time[title="跳转到这个时间"]'))
      };
    });
    check('桌面端：显示时间码而不是「这段」', desktopUi.text === '12:34', desktopUi.text);
    check('桌面端：带「估算」小标', desktopUi.estimate === '估算');
    check('桌面端：不渲染 seek 按钮', desktopUi.tag === 'SPAN' && !desktopUi.hasSeek);
    check('桌面端：提供复制时间码与打开课程页', desktopUi.actions.includes('复制时间码') && desktopUi.actions.includes('打开课程页'));
    await desktop.evaluate(() => {
      const button = [...document.querySelectorAll('.float-time-action')].find((el) => el.textContent.includes('复制时间码'));
      button?.click();
    });
    await desktop.waitForFunction(() => Boolean(document.querySelector('.float-hint')?.innerText), { timeout: 5000 });
    const desktopHint = await desktop.evaluate(() => document.querySelector('.float-hint')?.innerText || '');
    check('桌面端：复制后说明 OCR 估算', /桌面端时间为 OCR 估算/.test(desktopHint), desktopHint.slice(0, 42));
    const desktopSeeks = await desktop.evaluate(() => (window.__commands || []).filter((item) => item.name === 'page.seek.to'));
    check('桌面端：即使扩展已连接也不 seek', desktopSeeks.length === 0);
    await desktop.close();
  }
} finally {
  await browser.close();
  server.close();
  floatServer?.close();
}

console.log(failures.length ? `\n${failures.length} 项失败` : '\n全部通过');
process.exitCode = failures.length ? 1 : 0;
