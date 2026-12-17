#!/usr/bin/env node
/**
 * 一次性/手动清理空壳课程：走 library.sweepAutoEmpty 同一套规则，把空课程软删进回收站（auto_empty，可恢复）。
 * 默认只预览，不写库；加 --apply 才执行（执行前自动备份 cc.db）。
 *
 * 用法：
 *   node tools/cleanup-empty-courses.mjs
 *   node tools/cleanup-empty-courses.mjs --apply --idle-days=7
 *   node tools/cleanup-empty-courses.mjs --apply --idle-days=0   # 清理历史遗留空课程
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { openDatabase } from '../services/core/src/db.mjs';
import { createStore } from '../services/core/src/store.mjs';
import { createLibrary } from '../services/core/src/library.mjs';

const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(`--${name}`);
const getOpt = (name) => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
};

const apply = hasFlag('apply');
const baseDir = process.env.CC_BASE_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CourseCompanion');
const dataDir = process.env.CC_DATA_DIR || path.join(baseDir, 'data');
const dbFile = path.join(dataDir, 'cc.db');

const options = {};
for (const key of ['idleDays', 'maxWatchSec', 'retentionDays']) {
  const raw = getOpt(key === 'idleDays' ? 'idle-days' : key === 'maxWatchSec' ? 'max-watch-sec' : 'retention-days');
  if (raw != null && raw !== '' && Number.isFinite(Number(raw))) options[key] = Number(raw);
}

if (!fs.existsSync(dbFile)) {
  console.error(`找不到数据库：${dbFile}`);
  process.exit(1);
}

let backupFile = null;
if (apply) {
  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  backupFile = path.join(backupDir, `cc.before-empty-cleanup-${stamp}.db`);
  fs.copyFileSync(dbFile, backupFile);
}

const { db } = openDatabase({ file: dbFile, log: () => {} });
const store = createStore({ db });
const library = createLibrary({
  store,
  deck: {},
  pack: {},
  log: (...parts) => console.log('[library]', ...parts),
  dataDir
});

const now = Math.floor(Date.now() / 1000);
const preview = library.sweepAutoEmpty({ ...options, now, dryRun: true });
console.log(
  JSON.stringify(
    {
      dbFile,
      mode: apply ? 'apply' : 'dry-run',
      backupFile,
      thresholds: preview.thresholds,
      count: preview.candidates.length,
      candidates: preview.candidates.map((c) => ({
        id: c.id,
        title: c.title,
        source: c.source,
        transcripts: c.transcripts,
        watchSec: c.watchSec,
        lastSeenAt: c.lastSeenAt,
        lastSeenDaysAgo: Math.round((now - c.lastSeenAt) / 86400)
      }))
    },
    null,
    2
  )
);

if (apply) {
  const result = library.sweepAutoEmpty({ ...options, now });
  console.log(JSON.stringify({ applied: true, deleted: result.deleted, courseIds: (result.courses || []).map((c) => c.id), retentionDays: result.thresholds.retentionDays }, null, 2));
}
db.close();