import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

export const BASE_DIR = path.join(LOCAL, 'CourseCompanion');
export const LOG_DIR = path.join(BASE_DIR, 'logs');
export const RUNTIME_DIR = path.join(BASE_DIR, 'runtime');
export const ENDPOINT_FILE = path.join(RUNTIME_DIR, 'endpoint.json');
export const MAIN_LOG = path.join(LOG_DIR, 'main.log');

let ready = false;

function ensure() {
  if (ready) return;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  ready = true;
}

export function log(tag: string, message: unknown, extra?: unknown) {
  ensure();
  const body = typeof message === 'string' ? message : safeJson(message);
  const line = `${new Date().toISOString()} [${tag}] ${body}${
    extra === undefined ? '' : ' ' + safeJson(extra)
  }`;
  // eslint-disable-next-line no-console
  console.log(line);
  try {
    fs.appendFileSync(MAIN_LOG, line + '\n');
  } catch {
    /* 日志写入失败不影响运行 */
  }
}

function safeJson(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
