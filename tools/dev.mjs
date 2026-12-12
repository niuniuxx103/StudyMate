/**
 * 开发启动器：先起本地服务，等 endpoint.json 就绪，再起 Electron。
 * 用法：npm run dev
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const ENDPOINT = path.join(LOCAL, 'CourseCompanion', 'runtime', 'endpoint.json');

// --raw：开启原始帧落盘（默认关闭），落盘目录固定到仓库 work 下，避免写进课程资料目录
const rawIndex = process.argv.indexOf('--raw');
if (rawIndex >= 0) {
  process.env.CC_RAW_FRAMES = '1';
  const next = process.argv[rawIndex + 1];
  const dirArg = next && !next.startsWith('--') ? next : null;
  process.env.CC_RAW_FRAMES_DIR = dirArg ? path.resolve(dirArg) : path.join(ROOT, 'work', 'raw-frames');
  console.log(`[dev] 原始帧落盘已开启：${process.env.CC_RAW_FRAMES_DIR}`);
}

const children = [];

function run(command, args, cwd, name) {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  child.on('exit', (code) => {
    console.log(`[dev] ${name} exited with ${code}`);
    shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

function shutdown(code) {
  for (const c of children) {
    if (!c.killed) {
      try {
        c.kill();
      } catch {
        /* 忽略 */
      }
    }
  }
  process.exit(code);
}

async function waitEndpoint(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(ENDPOINT)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('本地服务未在 15s 内写出 endpoint.json');
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('node', [path.join(ROOT, 'services', 'core', 'src', 'index.mjs')], ROOT, 'core');

try {
  await waitEndpoint();
} catch (err) {
  console.error('[dev]', err.message);
  shutdown(1);
}

console.log('[dev] 本地服务就绪，启动 Electron…');
run('npx', ['electron-vite', 'dev'], path.join(ROOT, 'apps', 'desktop'), 'desktop');
