/**
 * 端到端自检：Edge 加载未打包扩展 → 打开 B 站视频 → 播放/暂停 → 校验桌面端状态与弹幕指令。
 * 前置：本地服务已启动（npm run dev:core）。
 * 用法：node tools/verify-extension.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import puppeteer from 'puppeteer-core';
import WebSocket from 'ws';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'apps', 'extension');
const OUT = path.join(ROOT, 'work', 'verify', 'p0');
const PROFILE = path.join(OUT, 'edge-profile');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const VIDEO_URL = 'https://www.bilibili.com/video/BV1GJ411x7h7';

fs.mkdirSync(OUT, { recursive: true });
const report = { at: new Date().toISOString(), steps: [], ok: false };

function step(name, data) {
  const entry = { name, at: new Date().toISOString(), data };
  report.steps.push(entry);
  console.log(`[verify] ${name}`, data === undefined ? '' : JSON.stringify(data));
}

function getJson(urlPath) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 17890, path: urlPath, timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendDanmakuCommand(on) {
  const endpoint = JSON.parse(
    fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'CourseCompanion', 'runtime', 'endpoint.json'), 'utf8')
  );
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:17890/ws', { origin: 'http://127.0.0.1:17890' });
    const timer = setTimeout(() => resolve({ error: 'timeout' }), 6000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: endpoint.token, role: 'desktop' })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'auth.ok') {
        ws.send(
          JSON.stringify({
            v: 1,
            id: 'verify-cmd',
            type: 'req',
            method: 'ui.overlay.command',
            params: { command: 'danmaku.set', args: { on } },
            ts: Date.now()
          })
        );
      }
      if (msg.id === 'verify-cmd') {
        clearTimeout(timer);
        ws.close();
        resolve(msg);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
  });
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: false,
    defaultViewport: { width: 1280, height: 800 },
    userDataDir: PROFILE,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=msEdgeFirstRunExperience',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1280,800',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`
    ]
  });

  await wait(2500);
  const targets = browser.targets().map((t) => ({ type: t.type(), url: t.url() }));
  const hasWorker = targets.some((t) => t.type === 'service_worker' && t.url.includes('chrome-extension://'));
  step('browser-launched', { targets, extensionWorker: hasWorker });

  const page = await browser.newPage();
  await page.goto(VIDEO_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await wait(6000);

  const initial = await page.evaluate(() => {
    const v = document.querySelector('video');
    return v
      ? { paused: v.paused, duration: v.duration, readyState: v.readyState, currentTime: v.currentTime }
      : { missing: true };
  });
  step('video-initial', initial);
  await page.screenshot({ path: path.join(OUT, 'bilibili-page.png') });

  if (!initial.missing) {
    await page.evaluate(() => {
      const v = document.querySelector('video');
      if (v) {
        v.muted = true;
        v.play().catch(() => undefined);
      }
    });
  }
  await wait(3000);

  const playing = await page.evaluate(() => {
    const v = document.querySelector('video');
    return v ? { paused: v.paused, currentTime: v.currentTime } : { missing: true };
  });
  step('video-playing', playing);
  await page.screenshot({ path: path.join(OUT, 'bilibili-playing.png') });
  await wait(8000);

  const healthAfterPlay = await getJson('/health');
  step('core-health-playing', {
    clients: healthAfterPlay?.clients,
    latestPage: healthAfterPlay?.latestPage
  });

  const cmd = await sendDanmakuCommand(false);
  await wait(1200);
  const danmakuHidden = await page.evaluate(() => {
    const style = document.getElementById('cc-danmaku-off');
    const wrap = document.querySelector('.bpx-player-dm-wrap, .danmaku-container, #danmaku');
    return {
      styleInjected: Boolean(style),
      wrapExists: Boolean(wrap),
      wrapDisplay: wrap ? getComputedStyle(wrap).display : null
    };
  });
  step('danmaku-command', { cmd: cmd?.result || cmd?.error || cmd, danmakuHidden });

  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.pause();
  });
  await wait(3500);
  const healthAfterPause = await getJson('/health');
  step('core-health-paused', {
    clients: healthAfterPause?.clients,
    latestPage: healthAfterPause?.latestPage
  });

  report.ok =
    hasWorker &&
    Boolean(playing && !playing.paused) &&
    Boolean(healthAfterPlay?.latestPage?.playing) &&
    Boolean(healthAfterPause?.latestPage && healthAfterPause.latestPage.playing === false);

  fs.writeFileSync(path.join(OUT, 'extension-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
  console.log(`[verify] ok=${report.ok}，报告：${path.join(OUT, 'extension-report.json')}`);
  process.exit(report.ok ? 0 : 1);
}

main().catch(async (err) => {
  step('fatal', { message: err.message, stack: err.stack });
  fs.writeFileSync(path.join(OUT, 'extension-report.json'), JSON.stringify(report, null, 2));
  console.error(err);
  process.exit(2);
});
