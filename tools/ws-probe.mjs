/**
 * 通道自检：以桌面端身份连接本地服务，鉴权后请求 core.health。
 * 用法：node tools/ws-probe.mjs [method]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { METHODS, WS_URL, PROTOCOL_VERSION } from '@cc/shared';

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const endpointFile = path.join(LOCAL, 'CourseCompanion', 'runtime', 'endpoint.json');

if (!fs.existsSync(endpointFile)) {
  console.error('endpoint.json 不存在，本地服务未启动？', endpointFile);
  process.exit(2);
}

const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
const ws = new WebSocket(WS_URL, { origin: 'http://127.0.0.1:17890' });
const method = process.argv[2] || METHODS.CORE_HEALTH;

const timer = setTimeout(() => {
  console.error('超时：10s 内未收到响应');
  process.exit(3);
}, 10000);

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'auth', token: endpoint.token, role: 'desktop' }));
});

ws.on('message', (raw) => {
  const msg = JSON.parse(String(raw));
  if (msg.type === 'auth.ok') {
    console.log('[probe] 鉴权通过', msg);
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        id: 'probe-1',
        type: 'req',
        method,
        params: {},
        ts: Date.now()
      })
    );
    return;
  }
  console.log('[probe] 收到', JSON.stringify(msg, null, 2));
  if (msg.id === 'probe-1') {
    clearTimeout(timer);
    ws.close();
    process.exit(msg.error ? 1 : 0);
  }
});

ws.on('error', (err) => {
  console.error('[probe] 连接失败', err.message);
  process.exit(4);
});
