/**
 * P1 · WS 端到端自测（真实 core 进程 + 真实 SQLite + 真实 PNG 解码）
 * 运行：node tools/p1/test-e2e.mjs
 *
 * 覆盖：鉴权连接 → page.tick → evt.scene.state → scene.consent → capture.check
 *      → 覆盖区间推进 → slide.report（真实 PNG 哈希）→ 精确哈希兜底去重
 *      → session.end → 24h 抑制 → 进程重启 → 任务暂停恢复 / 会话与覆盖续传
 *
 * 说明：课件帧内容取自 test-slides 的真实浏览器截图（缺省时用真实编码的 PNG 兜底），
 *      本测试不验证真实 B 站字幕/课件，那部分在验收记录中标注为“待真实课程验证”。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { PAIRING_CODE } from '@cc/shared';
import { decodePng, dhash, encodePng } from '../../packages/capture/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'services', 'core', 'src', 'index.mjs');
const EVIDENCE = path.join(ROOT, 'work', 'verify', 'p1');
const OUT = path.join(EVIDENCE, 'e2e-report.json');

/**
 * 扩展真实 Origin：core 的扩展鉴权只接受 chrome-extension://<a-p>{32}。
 * unpacked 扩展的 ID 由扩展目录绝对路径的 SHA-256 前 128 位按 Chromium 规则映射到 a-p，
 * 这里用真实扩展目录（打包进 release 的就是 apps/extension）推导，而不是编一个假串；
 * 验收机把扩展装在别处（或想绑定某个具体扩展）时，用 CC_EXTENSION_ID 注入实机 ID。
 */
const EXTENSION_DIR = process.env.CC_EXTENSION_DIR || path.join(ROOT, 'apps', 'extension');
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

function unpackedExtensionId(dir) {
  const abs = path.resolve(dir);
  // Chromium 在 Windows 上哈希的是 UTF-16LE 的路径字节，POSIX 上是 UTF-8
  const bytes = process.platform === 'win32' ? Buffer.from(abs, 'utf16le') : Buffer.from(abs, 'utf8');
  const hex = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  // 0-9a-f → a-p，与 Chromium 的十六进制到 ID 字母表映射一致
  return hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function resolveExtensionId() {
  const injected = String(process.env.CC_EXTENSION_ID || '').trim();
  if (injected) {
    if (!EXTENSION_ID_PATTERN.test(injected)) {
      throw new Error(`CC_EXTENSION_ID 必须是 32 位 a-p 的扩展 ID，实际为 ${injected}`);
    }
    return injected;
  }
  if (!fs.existsSync(EXTENSION_DIR)) {
    throw new Error(`扩展目录不存在：${EXTENSION_DIR}（可用 CC_EXTENSION_DIR 指定）`);
  }
  return unpackedExtensionId(EXTENSION_DIR);
}

const EXTENSION_ID = resolveExtensionId();
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

const results = [];
function check(name, fn) {
  try {
    const value = fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
    return value;
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.error(`  ✗ ${name}\n    ${err.message}`);
    throw err;
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function health(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve({ ok: res.statusCode === 200, json: JSON.parse(body) });
        } catch {
          resolve({ ok: false });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.on('error', () => resolve({ ok: false }));
  });
}

async function waitHealth(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await health(port);
    if (res.ok) return res.json;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.messages = [];
    this.seq = 0;
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      this.messages.push(msg);
      for (const waiter of [...this.waiters]) {
        if (waiter.pred(msg)) {
          clearTimeout(waiter.timer);
          this.waiters = this.waiters.filter((w) => w !== waiter);
          waiter.resolve(msg);
        }
      }
    });
    this.waiters = [];
  }

  wait(pred, timeoutMs = 6000) {
    const hit = this.messages.find((m) => pred(m));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('等待消息超时'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  send(msg) {
    this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), ...msg }));
  }

  async req(method, params = {}, timeoutMs = 6000) {
    this.seq += 1;
    const id = `t-${Date.now().toString(36)}-${this.seq}`;
    this.send({ id, type: 'req', method, params });
    const msg = await this.wait((m) => m.type === 'res' && m.id === id, timeoutMs);
    return msg;
  }

  async event(method, timeoutMs = 6000) {
    return this.wait((m) => m.type === 'evt' && m.method === method, timeoutMs);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

function connect(port, role, token) {
  return new Promise((resolve, reject) => {
    const origin = role === 'desktop' ? 'http://127.0.0.1' : EXTENSION_ORIGIN;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
    const client = new Client(ws);
    const timer = setTimeout(() => reject(new Error(`${role} 连接超时`)), 8000);
    ws.on('open', () => {
      client.send({ type: 'auth', token, role, origin, version: 'e2e' });
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === 'auth.ok') {
        clearTimeout(timer);
        resolve(client);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let core = null;
let coreLogs = [];
async function startCore(port, baseDir) {
  const env = {
    ...process.env,
    CC_BASE_DIR: baseDir,
    CC_DATA_DIR: path.join(baseDir, 'data'),
    CC_PORT: String(port)
  };
  delete env.ELECTRON_RUN_AS_NODE;
  core = spawn(process.execPath, [CORE], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  core.stdout.on('data', (d) => coreLogs.push(String(d).trim()));
  core.stderr.on('data', (d) => coreLogs.push(String(d).trim()));
  core.on('exit', (code) => coreLogs.push(`[exit ${code}]`));
  const healthJson = await waitHealth(port);
  if (!healthJson) throw new Error(`core 启动失败：\n${coreLogs.join('\n')}`);
  return healthJson;
}

async function stopCore() {
  if (!core) return;
  const proc = core;
  core = null;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  await Promise.race([exited, sleep(5000)]);
  await sleep(300);
}

function pagePayload(overrides = {}) {
  return {
    tabId: 42,
    url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
    title: '数据结构与算法 第3讲 栈与队列 完整课程',
    playing: true,
    currentTime: 12,
    duration: 1520,
    videoRect: { x: 0, y: 0, width: 1600, height: 900 },
    viewport: { width: 1600, height: 900 },
    screen: { x: 0, y: 0, dpr: 1 },
    fullscreen: true,
    playerMode: 'fullscreen',
    zone: '知识 · 计算机技术',
    upName: 'E2E 讲师',
    hasDanmaku: true,
    subtitleTracks: { count: 1, languages: ['zh-CN'], active: 1 },
    hasVideo: true,
    ...overrides
  };
}

function loadRealBitmap() {
  const fixtures = ['s1', 's2', 's3'].map((k) => path.join(EVIDENCE, `fixture-${k}.png`));
  for (const file of fixtures) {
    if (fs.existsSync(file)) {
      return { bitmap: decodePng(fs.readFileSync(file)), source: file };
    }
  }
  // 兜底：生成一张真实编码的渐变 PNG（非 B 站页面，仅用于协议链路）
  const width = 320;
  const height = 180;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      data[i] = (x * 255) / width;
      data[i + 1] = (y * 255) / height;
      data[i + 2] = 160;
      data[i + 3] = 255;
    }
  }
  return { bitmap: { width, height, data }, source: null };
}

async function main() {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-p1-e2e-'));
  const port = await freePort();
  const startedAt = Date.now();
  let desktop = null;
  let extension = null;

  try {
    console.log(`\n[1/6] 启动 core 与双端连接  (port=${port}, dir=${baseDir}, ext=${EXTENSION_ORIGIN})`);
    const healthJson = await startCore(port, baseDir);
    check('HTTP /health 可用', () => assert.equal(healthJson.status, 'ok'));
    check('数据库已就绪（schema>=1）', () => {
      assert.equal(healthJson.db.ok, true);
      assert.ok(healthJson.db.schemaVersion >= 1);
    });

    const endpoint = JSON.parse(fs.readFileSync(path.join(baseDir, 'runtime', 'endpoint.json'), 'utf8'));
    desktop = await connect(port, 'desktop', endpoint.token);
    extension = await connect(port, 'extension', PAIRING_CODE);
    check('桌面端与扩展鉴权通过', () => assert.ok(desktop && extension));

    const appHello = await extension.req('app.hello', { extVersion: 'e2e', browser: 'E2E', pageKind: 'bilibili' });
    check('app.hello 成功', () => assert.equal(appHello.result.ok, true));

    console.log('\n[2/6] 场景判定与授权询问');
    extension.send({ type: 'req', id: 'tick-1', method: 'page.tick', params: pagePayload() });
    const sceneEvt = await desktop.event('evt.scene.state');
    check('桌面端收到 evt.scene.state', () => assert.equal(sceneEvt.params.scene.candidate, true));
    check('置信度达到询问门槛', () => {
      assert.ok(sceneEvt.params.scene.confidence >= 0.75, `confidence=${sceneEvt.params.scene.confidence}`);
      assert.equal(sceneEvt.params.scene.verdict, 'course');
    });
    check('授权状态为待询问', () => {
      assert.equal(sceneEvt.params.consent.state, 'unknown');
      assert.equal(sceneEvt.params.scene.fingerprint.length, 64);
    });
    check('未授权前不落库（只有内存 pending 草稿）', () => {
      assert.equal(sceneEvt.params.course, null);
    });
    let beforeAllow = await desktop.req('db.health');
    check('课程表仍为 0 门', () => assert.equal(beforeAllow.result.counts.courses, 0));

    console.log('\n[3/6] 授权后建课与会话');
    const consent = await desktop.req('scene.consent', { action: 'allow' });
    check('scene.consent allow 成功', () => assert.equal(consent.result.ok, true));
    check('授权后才落库（含 UP 主/分区）', () => {
      assert.ok(consent.result.course.id > 0);
      assert.equal(consent.result.course.upName, 'E2E 讲师');
      assert.match(consent.result.course.zone, /计算机技术/);
    });
    check('已建立会话', () => assert.ok(consent.result.session && consent.result.session.id > 0));
    const check1 = await desktop.req('capture.check');
    check('capture.check 允许截帧', () => {
      assert.equal(check1.result.active, true);
      assert.equal(check1.result.intervalMs, 2000);
      assert.equal(check1.result.hideDanmaku, true);
    });

    console.log('\n[4/6] 覆盖区间与课件页');
    extension.send({
      type: 'req',
      id: 'tick-2',
      method: 'page.tick',
      params: pagePayload({ currentTime: 14.5 })
    });
    await sleep(300);
    let status = (await desktop.req('p1.status')).result;
    check('覆盖区间推进到 [12s, 14.5s]', () => {
      assert.equal(status.capture.coverage.length, 1);
      assert.deepEqual(status.capture.coverage[0], [12000, 14500]);
      assert.equal(status.capture.coverageMs, 2500);
    });

    extension.send({
      type: 'req',
      id: 'tick-seek',
      method: 'page.tick',
      params: pagePayload({ currentTime: 300 })
    });
    await sleep(300);
    status = (await desktop.req('p1.status')).result;
    check('跳变 > 2.5s 视为 seek，不污染覆盖', () => {
      assert.equal(status.capture.coverage.length, 1);
      assert.deepEqual(status.capture.coverage[0], [12000, 14500]);
    });

    const { bitmap, source } = loadRealBitmap();
    const phash = dhash(bitmap, 17, 16);
    const frameDir = path.join(baseDir, 'frames');
    fs.mkdirSync(frameDir, { recursive: true });
    const frameFile = path.join(frameDir, 'frame-001.png');
    fs.writeFileSync(frameFile, encodePng(bitmap));

    const reportNew = await desktop.req('slide.report', {
      action: 'new',
      phash,
      imagePath: frameFile,
      width: bitmap.width,
      height: bitmap.height,
      quality: 'ok',
      timeMs: 14500
    });
    check('slide.report new 落库为第 1 页', () => {
      assert.equal(reportNew.result.ok, true);
      assert.equal(reportNew.result.slide.pageNo, 1);
      assert.equal(reportNew.result.capture.slides, 1);
    });

    const replay = await desktop.req('slide.report', {
      action: 'new',
      phash,
      imagePath: frameFile,
      width: bitmap.width,
      height: bitmap.height,
      timeMs: 16000
    });
    check('相同哈希幂等重放不新增页', () => {
      assert.equal(replay.result.slide.pageNo, 1);
      assert.equal(replay.result.capture.slides, 1);
    });

    await desktop.req('slide.report', { action: 'dropped', reason: 'blur', timeMs: 17000 });
    status = (await desktop.req('p1.status')).result;
    check('丢弃帧按原因计数', () => assert.equal(status.capture.dropped.blur, 1));

    const subtitleSegments = [
      { startMs: 0, endMs: 3000, text: '栈是一种后进先出的线性结构' },
      { startMs: 3000, endMs: 6000, text: '入栈称为 push，出栈称为 pop' },
      { startMs: 6000, endMs: 9000, text: '队列是先进先出' },
      { startMs: 9000, endMs: 12000, text: '循环队列可以复用空间' }
    ].map((s) => ({ ...s, source: 'official_sub', lang: 'zh-CN' }));
    const sub1 = await extension.req('subtitle.report', { segments: subtitleSegments, source: 'official_sub', lang: 'zh-CN' });
    check('字幕上报入库 4 段', () => {
      assert.equal(sub1.result.ok, true);
      assert.equal(sub1.result.inserted, 4);
      assert.equal(sub1.result.segments, 4);
      assert.equal(sub1.result.capture.transcripts, 4);
    });
    const sub2 = await extension.req('subtitle.report', { segments: subtitleSegments, source: 'official_sub', lang: 'zh-CN' });
    check('字幕重放幂等（20s 块 + 文本哈希）', () => {
      assert.equal(sub2.result.inserted, 0);
      assert.equal(sub2.result.segments, 4);
    });

    const dbHealth = await desktop.req('db.health');
    check('数据库计数与页面一致', () => {
      assert.equal(dbHealth.result.counts.slides, 1);
      assert.equal(dbHealth.result.counts.courses, 1);
      assert.equal(dbHealth.result.counts.transcripts, 4);
    });

    console.log('\n[5/6] 结束会话、24h 抑制与重启续传');
    const ended = await desktop.req('session.end', { reason: 'user' });
    check('结束后会话为空', () => assert.equal(ended.result.ok, true));
    const afterEnd = await desktop.req('capture.check');
    check('结束后禁止截帧', () => assert.equal(afterEnd.result.active, false));

    const muted = await desktop.req('scene.consent', { action: 'mute' });
    check('本次不再询问写入 24h 抑制', () => {
      assert.equal(muted.result.ok, true);
      assert.equal(muted.result.consent.state, 'suppressed');
      assert.ok(muted.result.consent.suppressUntil > Date.now());
    });

    desktop.close();
    extension.close();
    await stopCore();

    const dbFile = path.join(baseDir, 'data', 'cc.db');
    const db = new DatabaseSync(dbFile);
    check('结束会话后 ingest 任务为 paused', () => {
      const rows = db.prepare("SELECT state FROM job WHERE type = 'ingest'").all();
      assert.ok(rows.length >= 1);
      assert.equal(rows[rows.length - 1].state, 'paused');
    });
    check('抑制时间已持久化到 course 表', () => {
      const row = db.prepare('SELECT suppress_until FROM course LIMIT 1').get();
      assert.ok(Number(row.suppress_until) * 1000 > Date.now());
    });
    check('会话已正确结束', () => {
      const row = db.prepare('SELECT ended_at, end_reason FROM session ORDER BY id DESC LIMIT 1').get();
      assert.ok(row.ended_at != null);
      assert.equal(row.end_reason, 'user');
    });
    db.close();

    const restarted = await startCore(port, baseDir);
    check('重启后数据库仍可用', () => {
      assert.equal(restarted.db.ok, true);
      assert.equal(restarted.db.counts.slides, 1);
      assert.equal(restarted.db.counts.transcripts, 4);
    });

    const endpoint2 = JSON.parse(fs.readFileSync(path.join(baseDir, 'runtime', 'endpoint.json'), 'utf8'));
    desktop = await connect(port, 'desktop', endpoint2.token);
    extension = await connect(port, 'extension', PAIRING_CODE);
    await extension.req('app.hello', { extVersion: 'e2e', browser: 'E2E', pageKind: 'bilibili' });

    let recovered = (await desktop.req('p1.status')).result;
    check('重启后无会话（结束后不自动恢复）', () => assert.equal(recovered.session, null));

    extension.send({ type: 'req', id: 'tick-r1', method: 'page.tick', params: pagePayload({ currentTime: 20 }) });
    await sleep(400);
    recovered = (await desktop.req('p1.status')).result;
    check('抑制状态在重启后仍生效', () => {
      assert.equal(recovered.consent.state, 'suppressed');
      assert.equal(recovered.session, null);
    });
    const blocked = await desktop.req('capture.check');
    check('抑制期间 capture.check 拒绝', () => assert.equal(blocked.result.active, false));

    const resumed = await desktop.req('scene.consent', { action: 'allow' });
    check('再次授权可恢复会话', () => assert.ok(resumed.result.session.id > 0));
    const resumedStatus = (await desktop.req('p1.status')).result;
    check('覆盖区间在重启后续传', () => {
      assert.equal(resumedStatus.capture.coverage.length, 1);
      assert.deepEqual(resumedStatus.capture.coverage[0], [12000, 14500]);
      assert.equal(resumedStatus.capture.slides, 1);
    });
    const captureAgain = await desktop.req('capture.check');
    check('恢复后允许截帧', () => assert.equal(captureAgain.result.active, true));

    console.log('\n[6/6] 崩溃恢复：运行中任务重启后回退 paused');
    desktop.close();
    extension.close();
    await stopCore();
    const dbBefore = new DatabaseSync(dbFile);
    check('异常退出前任务仍是 running', () => {
      const row = dbBefore.prepare("SELECT state FROM job WHERE type = 'ingest' ORDER BY id DESC LIMIT 1").get();
      assert.equal(row.state, 'running');
    });
    dbBefore.close();

    await startCore(port, baseDir);
    const dbAfter = new DatabaseSync(dbFile);
    check('重启后 running → paused（崩溃恢复）', () => {
      const row = dbAfter.prepare("SELECT state, last_error FROM job WHERE type = 'ingest' ORDER BY id DESC LIMIT 1").get();
      assert.equal(row.state, 'paused');
      assert.equal(row.last_error, 'process_restart');
    });
    dbAfter.close();

    const report = {
      ok: results.every((r) => r.ok),
      at: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      baseDir,
      port,
      extension: { id: EXTENSION_ID, origin: EXTENSION_ORIGIN, fromEnv: Boolean(process.env.CC_EXTENSION_ID) },
      frame: { source: source || 'generated-gradient-png', phash, file: frameFile },
      results,
      coreLogTail: coreLogs.slice(-20)
    };
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(`\n结果：${results.filter((r) => r.ok).length}/${results.length} 通过`);
    console.log(`证据：${OUT}`);
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    const report = {
      ok: false,
      at: new Date().toISOString(),
      failedAt: results.length,
      results,
      error: err.message,
      coreLogTail: coreLogs.slice(-40)
    };
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.error(`\n中止：${err.message}`);
    console.error(`证据：${OUT}`);
    process.exitCode = 1;
  } finally {
    desktop?.close();
    extension?.close();
    await stopCore();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

main();
