/**
 * Web 渲染层回归检查（无第三方测试框架）。
 *
 * 覆盖新版测试里的 390px 布局、资料页知识点数据形状、Web 课程页采集入口、
 * 以及来源芯片的降级矩阵（打开课程页 / 复制时间码 + 桌面客户端提示）。
 *
 * 前置：npm run build -w @cc/web
 * 运行：npm run check:web
 * 浏览器：优先 CHROME_PATH，其次常见 Chrome / Chromium 路径。
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'apps', 'web', 'dist');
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

if (!existsSync(path.join(DIST, 'app', 'index.html'))) {
  console.error('缺少 apps/web/dist/app/index.html，请先运行：npm run build -w @cc/web');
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

const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let file = path.join(DIST, url);
  if (url.endsWith('/')) file = path.join(file, 'index.html');
  if (!existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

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
    return {
      columns: shell.gridTemplateColumns.trim().split(/\s+/).length,
      navWidth: nav ? Math.round(nav.width) : 0,
      mainWidth: main ? Math.round(main.width) : 0,
      navTop: nav ? Math.round(nav.top) : 0,
      mainTop: main ? Math.round(main.top) : 0,
      mainHeight: main ? Math.round(main.height) : 0,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      kpRows: document.querySelectorAll('.achievement-kp').length,
      stuckConfirming: text.includes('正在确认'),
      emptyKp: text.includes('暂无知识点'),
      navLabels: [...document.querySelectorAll('.sidenav .nav-item')].map((el) => el.textContent.trim()).join('/')
    };
  });
  check('主区与导航改为单列', layout.columns === 1, `grid=${layout.mainWidth}px 主区`);
  check('主区拿到整行宽度', layout.mainWidth >= 360, `${layout.mainWidth}px`);
  check('没有横向溢出', layout.scrollWidth <= layout.innerWidth, `${layout.scrollWidth}/${layout.innerWidth}`);
  check('导航在底部', layout.navTop >= layout.mainTop + layout.mainHeight - 2, `navTop=${layout.navTop}`);
  check('六个导航项都在', layout.navLabels.split('/').length === 6, layout.navLabels);
  check('最近知识点有数据', layout.kpRows > 0, `${layout.kpRows} 条`);
  check('不再卡在「正在确认」', !layout.stuckConfirming);
  check('不再假装没有知识点', !layout.emptyKp);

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

  console.log('来源芯片降级矩阵');
  const desk = await browser.newPage();
  await desk.setViewport({ width: 1280, height: 860, deviceScaleFactor: 1 });
  await desk.evaluateOnNewDocument(() => {
    try {
      localStorage.clear();
    } catch {
      /* 隐私模式 */
    }
  });
  await desk.goto(`${origin}/app/#/chat`, { waitUntil: 'load', timeout: 60000 });
  await sleep(2000);

  async function openThread(threadId) {
    const title = await desk.evaluate(async (id) => {
      const res = await window.cc.chatThreads();
      return (res.threads || []).find((thread) => thread.id === id)?.title || null;
    }, threadId);
    if (!title) return false;
    await desk.evaluate((value) => {
      const button = [...document.querySelectorAll('.thread-main')].find((el) => el.getAttribute('title') === value);
      button?.click();
    }, title);
    try {
      await desk.waitForFunction(() => document.querySelectorAll('.source-chip').length > 0, { timeout: 6000 });
    } catch {
      /* 没有来源芯片时由调用方断言 */
    }
    return true;
  }

  /** 点击第一个来源芯片，并等说明更新 */
  async function clickFirstChip() {
    const previous = await desk.evaluate(() => document.querySelector('.chat-source-notice')?.innerText || '');
    await desk.evaluate(() => document.querySelector('.source-chip')?.click());
    try {
      await desk.waitForFunction(
        (old) => {
          const text = document.querySelector('.chat-source-notice')?.innerText || '';
          return Boolean(text) && text !== old;
        },
        { timeout: 5000 },
        previous
      );
    } catch {
      /* 由调用方断言说明 */
    }
    return desk.evaluate(() => document.querySelector('.chat-source-notice')?.innerText || '');
  }

  if (await openThread(56)) {
    const desktopChip = await desk.evaluate(() => {
      const chip = document.querySelector('.source-chip');
      return {
        count: document.querySelectorAll('.source-chip').length,
        title: chip?.getAttribute('title') || '',
        time: chip?.querySelector('.source-time')?.textContent || ''
      };
    });
    check('桌面课程芯片存在', desktopChip.count > 0, `${desktopChip.count} 个`);
    check('桌面课程不再显示时间码', !desktopChip.time);
    check('桌面课程提示复制时间码', desktopChip.title.includes('复制时间码') && desktopChip.title.includes('桌面客户端'));
    const notice = await clickFirstChip();
    check('降级后给出可见提示', notice.length > 0, notice.slice(0, 40));
  } else {
    check('找到桌面课程示例会话', false);
  }

  if (await openThread(36)) {
    const browserChip = await desk.evaluate(() => {
      const chip = document.querySelector('.source-chip');
      return {
        count: document.querySelectorAll('.source-chip').length,
        title: chip?.getAttribute('title') || ''
      };
    });
    check('浏览器课程芯片存在', browserChip.count > 0, `${browserChip.count} 个`);
    check('缺页面时降级为打开课程页', browserChip.title.includes('打开课程页'));
    const before = browser.targets().length;
    const notice = await clickFirstChip();
    await sleep(900);
    check('打开课程页后给出说明', notice.includes('已打开课程页'), notice.slice(0, 40));
    check('确实打开了课程页', browser.targets().length > before);
  } else {
    check('找到浏览器课程示例会话', false);
  }
} finally {
  await browser.close();
  server.close();
}

console.log(failures.length ? `\n${failures.length} 项失败` : '\n全部通过');
process.exitCode = failures.length ? 1 : 0;
