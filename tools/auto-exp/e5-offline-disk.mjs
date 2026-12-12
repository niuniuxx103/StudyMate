/**
 * E5 离线 / 磁盘不足 / 下载失败：确认失败可感知且不阻塞采集。
 * 不下载真实模型（228MB），只做毫秒级探测与错误路径验证。
 */
import fs from 'node:fs';
import https from 'node:https';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { OUT } from './lib.mjs';

const MODEL_URL =
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx';

function probeStatfs() {
  const out = { statfsSync: null, statfsAsync: null, driveInfo: null, error: null };
  try {
    const s = fs.statfsSync(process.env.SystemDrive || 'C:\\');
    out.statfsSync = {
      bsize: Number(s.bsize),
      blocks: Number(s.blocks),
      bavail: Number(s.bavail),
      freeGB: Number(((Number(s.bavail) * Number(s.bsize)) / 1024 ** 3).toFixed(2))
    };
  } catch (err) {
    out.error = String(err.message);
  }
  // PowerShell DriveInfo 兜底
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const res = spawnSync(
    ps,
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-PSDrive C).Free'],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 }
  );
  const free = Number(String(res.stdout || '').trim());
  if (Number.isFinite(free) && free > 0) out.driveInfo = { freeGB: Number((free / 1024 ** 3).toFixed(2)) };
  return out;
}

function httpsProbe(label, url, { method = 'GET', headers = {}, timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = https.request(url, { method, headers, timeout }, (res) => {
      res.resume();
      resolve({
        label,
        ok: true,
        status: res.statusCode,
        location: res.headers.location || null,
        contentLength: res.headers['content-length'] || null,
        acceptRanges: res.headers['accept-ranges'] || null,
        contentRange: res.headers['content-range'] || null,
        ms: Date.now() - started
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ label, ok: false, error: String(err.message), code: err.code, ms: Date.now() - started }));
    req.end();
  });
}

/** 手动跟随重定向（与 asr-models.downloadFile 相同策略，最多 5 跳） */
async function followToFinal(label, url, headers, maxHops = 5) {
  const hops = [];
  let cur = url;
  for (let i = 0; i <= maxHops; i += 1) {
    const r = await httpsProbe(label, cur, { headers, timeout: 10000 });
    hops.push({ url: cur.replace(/[?].*$/, '?…'), status: r.status, contentLength: r.contentLength, acceptRanges: r.acceptRanges, contentRange: r.contentRange, ms: r.ms, error: r.error });
    if (!r.ok || !r.location) return { hops, final: r };
    cur = new URL(r.location, cur).toString();
  }
  return { hops, final: null };
}

async function main() {
  const disk = probeStatfs();
  const net = [];
  net.push(await httpsProbe('dns_fail', 'https://no-such-host-cc-test.invalid/model.int8.onnx', { timeout: 5000 }));
  net.push(await httpsProbe('range_probe', MODEL_URL, { headers: { Range: 'bytes=0-0' }, timeout: 10000 }));
  net.push(await httpsProbe('head_probe', MODEL_URL, { method: 'HEAD', timeout: 10000 }));
  const resume = await followToFinal('resume_range', MODEL_URL, { Range: 'bytes=0-0' });
  net.push({ label: 'resume_follow', ok: Boolean(resume.final?.ok), status: resume.final?.status, contentRange: resume.final?.contentRange, contentLength: resume.final?.contentLength, hops: resume.hops });

  const required = 1024 ** 3;
  const freeBytes = disk.statfsSync ? disk.statfsSync.freeGB * 1024 ** 3 : (disk.driveInfo?.freeGB || 0) * 1024 ** 3;
  const guard = {
    requiredGB: 1,
    freeGB: Number((freeBytes / 1024 ** 3).toFixed(2)),
    wouldBlock: freeBytes < required,
    source: disk.statfsSync ? 'fs.statfsSync' : disk.driveInfo ? 'powershell' : 'unknown'
  };

  const report = { at: new Date().toISOString(), disk, guard, net };
  fs.writeFileSync(path.join(OUT, 'e5-result.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

main();
