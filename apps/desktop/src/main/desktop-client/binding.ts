/**
 * 课程绑定：课程名取窗口标题，aid/cid 只解析一次并落盘。
 * BV 号本轮不换取 aid（转换需要联网），只记录在日志里；标题自身仍是稳定键。
 */
import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CourseBinding {
  title: string;
  aid: number | null;
  cid: number | null;
  bv: string | null;
  boundAt: number;
  fingerprint: string;
}

type BindingFile = Record<string, CourseBinding>;

let cache: BindingFile | null = null;

function filePath() {
  return path.join(app.getPath('userData'), 'desktop-capture-bindings.json');
}

function load(): BindingFile {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(filePath(), 'utf8');
    const data = JSON.parse(raw);
    cache = data && typeof data === 'object' ? (data as BindingFile) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function save() {
  if (!cache) return;
  try {
    fs.writeFileSync(filePath(), JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    /* 绑定失败不阻断采集：内存里仍有一次绑定结果 */
  }
}

export function fingerprintOf(title: string, aid: number | null) {
  const name = String(title || '').trim();
  const key = `bilibili_desktop|${aid ? `av${aid}` : name}|${name}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function resolveBinding(
  title: string,
  hint: { aid?: number | null; cid?: number | null } = {}
): CourseBinding {
  const name = String(title || '').trim();
  const all = load();
  const cached = all[name];
  if (cached) return cached;

  const bvMatch = name.match(/BV([0-9A-Za-z]{10})/);
  const avMatch = name.match(/av(\d+)/i);
  const aid = Number(hint.aid) || (avMatch ? Number(avMatch[1]) : null);
  const cid = Number(hint.cid) || null;
  const binding: CourseBinding = {
    title: name,
    aid: aid || null,
    cid,
    bv: bvMatch ? `BV${bvMatch[1]}` : null,
    boundAt: Date.now(),
    fingerprint: fingerprintOf(name, aid || null)
  };
  all[name] = binding;
  save();
  return binding;
}

/** 自测/调试：清掉某个标题的绑定 */
export function resetBinding(title: string) {
  const all = load();
  delete all[String(title || '').trim()];
  save();
}
