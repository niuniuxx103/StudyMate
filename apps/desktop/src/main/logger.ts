import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

export const BASE_DIR = path.join(LOCAL, 'CourseCompanion');
export const LOG_DIR = path.join(BASE_DIR, 'logs');
export const RUNTIME_DIR = path.join(BASE_DIR, 'runtime');
export const ENDPOINT_FILE = path.join(RUNTIME_DIR, 'endpoint.json');
export const MAIN_LOG = path.join(LOG_DIR, 'main.log');

/** 单个日志文件上限 8MB，保留最近 2 份历史；避免长期运行无限膨胀。 */
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_BACKUPS = 2;

let ready = false;
let stdoutBroken = false;
let writeCount = 0;

// 打包后双击启动 / 父进程关闭管道时，stdout/stderr 写入会触发 EPIPE。
// 提前挂 error 监听并记住状态，避免异步 EPIPE 变成 uncaughtException 风暴。
function onStreamError() {
  stdoutBroken = true;
}
try {
  process.stdout?.on?.('error', onStreamError);
  process.stderr?.on?.('error', onStreamError);
} catch {
  /* 非标准 stdio 忽略 */
}

function ensure() {
  if (ready) return;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  ready = true;
  rotateLog();
}

function rotateLog() {
  try {
    const stat = fs.statSync(MAIN_LOG);
    if (stat.size < MAX_LOG_BYTES) return;
    // 早期异常风暴留下的超大日志直接丢弃，避免长期占磁盘
    if (stat.size > 64 * 1024 * 1024) {
      fs.unlinkSync(MAIN_LOG);
      return;
    }
  } catch {
    return;
  }
  try {
    const oldest = `${MAIN_LOG}.${MAX_BACKUPS}`;
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
    for (let i = MAX_BACKUPS - 1; i >= 1; i -= 1) {
      const from = `${MAIN_LOG}.${i}`;
      const to = `${MAIN_LOG}.${i + 1}`;
      if (!fs.existsSync(from)) continue;
      // 历史超大日志（早期 EPIPE 风暴遗留）不长期占磁盘
      try {
        if (fs.statSync(from).size > 32 * 1024 * 1024) {
          fs.unlinkSync(from);
          continue;
        }
      } catch {
        /* ignore */
      }
      fs.renameSync(from, to);
    }
    if (fs.existsSync(`${MAIN_LOG}.1`)) {
      try {
        if (fs.statSync(`${MAIN_LOG}.1`).size > 32 * 1024 * 1024) fs.unlinkSync(`${MAIN_LOG}.1`);
        else fs.renameSync(`${MAIN_LOG}.1`, `${MAIN_LOG}.2`);
      } catch {
        /* ignore */
      }
    }
    fs.renameSync(MAIN_LOG, `${MAIN_LOG}.1`);
  } catch {
    /* 轮转失败不影响运行 */
  }
}

export function log(tag: string, message: unknown, extra?: unknown) {
  try {
    ensure();
    const body = typeof message === 'string' ? message : safeJson(message);
    const line = `${new Date().toISOString()} [${tag}] ${body}${
      extra === undefined ? '' : ' ' + safeJson(extra)
    }`;
    if (!stdoutBroken) {
      try {
        // eslint-disable-next-line no-console
        console.log(line);
      } catch {
        stdoutBroken = true;
      }
    }
    try {
      fs.appendFileSync(MAIN_LOG, line + '\n');
    } catch {
      /* 日志写入失败不影响运行 */
    }
    writeCount += 1;
    if (writeCount % 250 === 0) rotateLog();
  } catch {
    /* 日志本身绝不能影响主流程 */
  }
}

function safeJson(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}