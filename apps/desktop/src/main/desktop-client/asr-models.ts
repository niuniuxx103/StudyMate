/**
 * ASR 模型解析与首次下载。
 *
 * 来源优先级：环境变量 → 随包 resources/asr → userData/asr。
 * 当前默认不把模型打进安装包，首次开启时下载到 userData/asr。
 */
import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { log } from '../logger';

const CLI_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-win-x64-shared-MD-Release-no-tts.tar.bz2';
const MODEL_URL =
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx';
const TOKENS_URL =
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt';
const EXE = 'sherpa-onnx-offline.exe';
const MODEL = 'model.int8.onnx';
const TOKENS = 'tokens.txt';
const DOWNLOAD_TIMEOUT_MS = 60000;

export type AsrModelState = 'missing' | 'downloading' | 'ready' | 'error';

export interface AsrModelInfo {
  source: 'env' | 'bundled' | 'userData' | 'none';
  dir: string | null;
  bin: string | null;
  model: string | null;
  tokens: string | null;
  state: AsrModelState;
  progress: { file: string; downloaded: number; total: number } | null;
  error: string | null;
}

function existsFile(p: string | null | undefined): p is string {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function rootDir() {
  return path.join(app.getPath('userData'), 'asr');
}

function findFile(dir: string, name: string, depth = 5): string | null {
  if (depth < 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const hit = findFile(path.join(dir, entry.name), name, depth - 1);
    if (hit) return hit;
  }
  return null;
}

function infoOf(
  source: AsrModelInfo['source'],
  dir: string | null,
  bin: string | null,
  model: string | null,
  tokens: string | null
): AsrModelInfo {
  const ready = Boolean(bin && model && tokens && existsFile(bin) && existsFile(model) && existsFile(tokens));
  return {
    source: ready ? source : 'none',
    dir: ready && bin ? path.dirname(bin) : dir,
    bin: ready ? bin : null,
    model: ready ? model : null,
    tokens: ready ? tokens : null,
    state: ready ? 'ready' : 'missing',
    progress: null,
    error: null
  };
}

function resolveFromDir(source: 'bundled' | 'userData', dir: string): AsrModelInfo | null {
  if (!fs.existsSync(dir)) return null;
  const bin = findFile(dir, EXE);
  const model = findFile(path.join(dir, 'model'), MODEL) || findFile(dir, MODEL);
  const tokens = findFile(path.join(dir, 'model'), TOKENS) || findFile(dir, TOKENS);
  if (!bin || !model || !tokens) return null;
  return infoOf(source, dir, bin, model, tokens);
}

export function resolveAsrModel(): AsrModelInfo {
  // 1) 环境变量覆盖（开发 / 自测 / 高级用户）
  const envBin = process.env.CC_ASR_BIN;
  if (existsFile(envBin)) {
    const dir = path.dirname(envBin);
    const model = process.env.CC_ASR_MODEL || findFile(dir, MODEL);
    const tokens = process.env.CC_ASR_TOKENS || findFile(dir, TOKENS);
    const info = infoOf('env', dir, envBin, model, tokens);
    if (info.state === 'ready') return info;
  }

  // 2) 随包目录（当前安装包不放入模型，保留能力）
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'asr')
    : path.join(app.getAppPath(), 'resources', 'asr');
  const fromBundled = resolveFromDir('bundled', bundled);
  if (fromBundled) return fromBundled;

  // 3) 首次下载目录
  const fromUser = resolveFromDir('userData', rootDir());
  if (fromUser) return fromUser;

  return {
    source: 'none',
    dir: rootDir(),
    bin: null,
    model: null,
    tokens: null,
    state: 'missing',
    progress: null,
    error: null
  };
}

function downloadFile(
  url: string,
  dest: string,
  label: string,
  onProgress: (file: string, downloaded: number, total: number) => void,
  redirects = 0
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('下载重定向次数过多'));
      return;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const existing = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    const headers: Record<string, string> = { 'User-Agent': 'xuewa-asr/1.0' };
    if (existing > 0) headers.Range = `bytes=${existing}-`;

    const req = https.get(url, { headers, timeout: DOWNLOAD_TIMEOUT_MS }, (res) => {
      const status = Number(res.statusCode || 0);
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        downloadFile(next, dest, label, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (status === 416 && existing > 0) {
        // 已下载完整
        res.resume();
        onProgress(label, existing, existing);
        resolve();
        return;
      }
      if (status !== 200 && status !== 206) {
        res.resume();
        reject(new Error(`HTTP ${status}`));
        return;
      }
      const append = status === 206 && existing > 0;
      const base = append ? existing : 0;
      const total = Number(res.headers['content-length'] || 0) + base;
      const stream = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
      let downloaded = base;
      let lastEmit = 0;
      res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 300) {
          lastEmit = now;
          onProgress(label, downloaded, total || downloaded);
        }
        if (!stream.write(chunk)) res.pause();
        stream.once('drain', () => res.resume());
      });
      res.on('end', () => {
        stream.end(() => {
          onProgress(label, downloaded, total || downloaded);
          resolve();
        });
      });
      res.on('error', (err) => {
        stream.destroy();
        reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

function extractTarBz2(archive: string, targetDir: string) {
  fs.mkdirSync(targetDir, { recursive: true });
  const candidates = process.platform === 'win32' ? ['tar.exe', 'tar'] : ['tar'];
  let lastErr = '';
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-xjf', archive, '-C', targetDir], { windowsHide: true, encoding: 'utf8' });
    if (res.status === 0) return;
    lastErr = `${bin}: ${res.stderr || res.error?.message || `exit ${res.status}`}`;
  }
  throw new Error(`解压失败（需要系统 tar 支持 bz2）：${lastErr}`);
}

class ModelDownloader {
  private running: Promise<AsrModelInfo> | null = null;
  private info: AsrModelInfo = {
    source: 'none',
    dir: rootDir(),
    bin: null,
    model: null,
    tokens: null,
    state: 'missing',
    progress: null,
    error: null
  };

  private onChange: ((info: AsrModelInfo) => void) | null = null;

  private emit() {
    try {
      this.onChange?.({ ...this.info });
    } catch {
      /* 状态回调失败不影响下载 */
    }
  }

  private progress(file: string, downloaded: number, total: number) {
    this.info = { ...this.info, state: 'downloading', progress: { file, downloaded, total }, error: null };
    this.emit();
  }

  ensure(onChange: (info: AsrModelInfo) => void): Promise<AsrModelInfo> {
    this.onChange = onChange;
    if (this.running) return this.running;
    const ready = resolveAsrModel();
    if (ready.state === 'ready') {
      this.info = ready;
      this.emit();
      return Promise.resolve(ready);
    }
    if (process.platform !== 'win32') {
      this.info = { ...ready, state: 'error', error: 'ASR 当前只支持 Windows' };
      this.emit();
      return Promise.resolve(this.info);
    }

    const root = rootDir();
    const downloadDir = path.join(root, 'download');
    const binDir = path.join(root, 'bin');
    const modelDir = path.join(root, 'model');
    this.info = { ...ready, state: 'downloading', progress: null, error: null };
    this.emit();

    this.running = (async () => {
      try {
        fs.mkdirSync(downloadDir, { recursive: true });
        fs.mkdirSync(binDir, { recursive: true });
        fs.mkdirSync(modelDir, { recursive: true });

        let bin = findFile(binDir, EXE);
        if (!bin) {
          const archive = path.join(downloadDir, 'sherpa-onnx-cli.tar.bz2');
          log('asr', '开始下载 sherpa-onnx CLI', { archive });
          await downloadFile(CLI_URL, archive, 'sherpa-onnx-cli.tar.bz2', (f, d, t) => this.progress(f, d, t));
          extractTarBz2(archive, binDir);
          fs.rmSync(archive, { force: true });
          bin = findFile(binDir, EXE);
          if (!bin) throw new Error('CLI 解压后未找到 sherpa-onnx-offline.exe');
        }

        const model = path.join(modelDir, MODEL);
        const tokens = path.join(modelDir, TOKENS);
        if (!existsFile(model)) {
          log('asr', '开始下载 SenseVoice 模型', { model });
          await downloadFile(MODEL_URL, model, MODEL, (f, d, t) => this.progress(f, d, t));
        }
        if (!existsFile(tokens)) {
          await downloadFile(TOKENS_URL, tokens, TOKENS, (f, d, t) => this.progress(f, d, t));
        }

        const done = resolveAsrModel();
        this.info = done.state === 'ready' ? done : { ...done, state: 'error', error: '模型文件不完整' };
        if (this.info.state !== 'ready') throw new Error(this.info.error || '模型不可用');
        log('asr', 'ASR 模型就绪', { dir: this.info.dir, source: this.info.source });
        this.emit();
        return this.info;
      } catch (err) {
        this.info = {
          ...this.info,
          state: 'error',
          progress: null,
          error: String((err as Error)?.message || err)
        };
        log('asr', 'ASR 模型下载失败', { error: this.info.error });
        this.emit();
        return this.info;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }
}

const downloader = new ModelDownloader();

export function ensureAsrModel(onChange: (info: AsrModelInfo) => void): Promise<AsrModelInfo> {
  return downloader.ensure(onChange);
}
