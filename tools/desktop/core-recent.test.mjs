/**
 * 桌面端“最近视频 + 迟到 ASR 分片 + 进度回写”端到端自测（真实 core + SQLite）。
 * 运行：node tools/desktop/core-recent.test.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'services', 'core', 'src', 'index.mjs');
const BASE = path.join(ROOT, 'work', 'verify', 'desktop-recent');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function health(port, timeoutMs = 800) {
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
    await sleep(200);
  }
  return null;
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.waiters = [];
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      for (const waiter of [...this.waiters]) {
        if (waiter.pred(msg)) {
          clearTimeout(waiter.timer);
          this.waiters = this.waiters.filter((w) => w !== waiter);
          waiter.resolve(msg);
        }
      }
    });
  }

  wait(pred, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('等待消息超时'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async req(method, params = {}, timeoutMs = 15000) {
    this.seq += 1;
    const id = `t-${Date.now().toString(36)}-${this.seq}`;
    this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), type: 'req', method, params, id }));
    const msg = await this.wait((m) => m.type === 'res' && m.id === id, timeoutMs);
    return msg;
  }
}

function connect(port, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'http://127.0.0.1' });
    const client = new Client(ws);
    const timer = setTimeout(() => reject(new Error('连接超时')), 8000);
    ws.on('open', () => client.ws.send(JSON.stringify({ v: 1, ts: Date.now(), type: 'auth', token, role: 'desktop', origin: 'http://127.0.0.1', version: 'e2e' })));
    ws.on('message', (raw) => {
      try {
        if (JSON.parse(String(raw)).type === 'auth.ok') {
          clearTimeout(timer);
          resolve(client);
        }
      } catch {
        /* ignore */
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  fs.mkdirSync(BASE, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(BASE, 'run-'));
  const port = await freePort();
  const env = { ...process.env, CC_BASE_DIR: dataDir, CC_DATA_DIR: path.join(dataDir, 'data'), CC_PORT: String(port), CC_SKIP_ACL: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const logs = [];
  const core = spawn(process.execPath, [CORE], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  core.stdout.on('data', (d) => logs.push(String(d).trim()));
  core.stderr.on('data', (d) => logs.push(String(d).trim()));
  const healthJson = await waitHealth(port);
  assert.ok(healthJson, `core 启动失败：\n${logs.join('\n')}`);

  const client = await connect(port, JSON.parse(fs.readFileSync(path.join(dataDir, 'runtime', 'endpoint.json'), 'utf8')).token);
  const titles = [];
  try {
    // 连续 12 个视频，每个都上报一段 ASR 字幕
    for (let i = 1; i <= 12; i += 1) {
      const title = `测试视频 ${i}_哔哩哔哩_bilibili`;
      titles.push(title);
      const started = await client.req('desktop.session.start', { title, aid: null, cid: null, hwnd: 100 + i });
      assert.ok(started.result?.ok, `session.start 失败：${JSON.stringify(started)}`);
      const courseId = started.result.courseId;
      const reported = await client.req('desktop.subtitle.report', {
        source: 'asr',
        courseId,
        lang: 'zh',
        note: 'desktop-asr',
        segments: [{ startMs: 0, endMs: 4000, text: `第 ${i} 个视频的语音内容` }]
      });
      assert.ok(reported.result?.ok, `subtitle.report 失败：${JSON.stringify(reported)}`);
      await client.req('desktop.session.stop', { reason: 'test-switch' });
    }

    const recent = await client.req('desktop.recent', { limit: 10 });
    const courses = recent.result?.courses || [];
    console.log(`recent: ${courses.length} 条，首条=${courses[0]?.title}`);
    assert.equal(courses.length, 10, '最近视频应只返回 10 条');
    assert.equal(courses[0].title, titles[11], '最新视频应排第一');
    assert.equal(courses[9].title, titles[2], '第 10 条应对应第 3 个视频');
    assert.ok(courses.every((c) => c.segments >= 1), '每条都应有字幕统计');

    const firstCourseId = courses[courses.length - 1].id;

    // 迟到 ASR 尾段：停会后不带 session，只带 courseId
    const late = await client.req('desktop.subtitle.report', {
      source: 'asr',
      courseId: firstCourseId,
      lang: 'zh',
      note: 'desktop-asr-late',
      segments: [{ startMs: 590000, endMs: 598000, text: '这是切课之后才到达的尾段' }]
    });
    assert.ok(late.result?.ok, '迟到分片应被接受');
    assert.equal(late.result.late, true, '迟到分片应标记 late');

    // 进度回写总时长
    const progress = await client.req('desktop.progress', { courseId: firstCourseId, totalMs: 600000 });
    assert.equal(progress.result?.ok, true);
    assert.equal(progress.result.totalDurationMs, 600000);

    const recent2 = await client.req('desktop.recent', { limit: 10 });
    const target = recent2.result.courses.find((c) => c.id === firstCourseId);
    assert.ok(target, '旧课程应仍在最近列表中');
    assert.equal(target.segments, 2, '迟到分片应写入旧课程');
    assert.equal(target.totalDurationMs, 600000, '总时长应回写');
    console.log('ok - 最近 10 个视频、迟到 ASR 尾段、进度回写全部通过');
  } finally {
    client.ws.close();
    core.kill('SIGTERM');
    await sleep(500);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
