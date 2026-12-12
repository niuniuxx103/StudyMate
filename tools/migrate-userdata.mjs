/**
 * 独立执行 userData 迁移（用于升级前预迁移/核对）。
 *
 * 用法：
 *   node tools/migrate-userdata.mjs
 *   node tools/migrate-userdata.mjs --skip-backup --backup "D:\...\existing-backup"
 *
 * 只迁移 Electron userData（设置/缓存/聊天图）。
 * 课程库在 %LOCALAPPDATA%\CourseCompanion，不在这里搬动。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (name, fallback = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const has = (name) => args.includes(name);

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const from = path.resolve(getArg('--from', path.join(appData, '学蛙')));
const to = path.resolve(getArg('--to', path.join(appData, 'StudyMate')));
const skipBackup = has('--skip-backup');
const backupArg = getArg('--backup', '');

function stats(dir) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  const walk = (p) => {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) { files += 1; bytes += fs.statSync(full).size; }
    }
  };
  walk(dir);
  return { files, bytes };
}

if (!fs.existsSync(from)) {
  console.error(`旧目录不存在：${from}`);
  process.exit(2);
}

const marker = path.join(to, 'migration-from-xuewa.json');
if (fs.existsSync(marker)) {
  console.log(`已迁移过：${marker}`);
  console.log(fs.readFileSync(marker, 'utf8'));
  process.exit(0);
}

fs.mkdirSync(to, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = backupArg ? path.resolve(backupArg) : path.join(appData, 'StudyMate-backup', `学蛙-${stamp}`);
const before = stats(from);
let backupOk = false;
let copyOk = false;
let error = null;

try {
  if (!skipBackup) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.cpSync(from, backup, { recursive: true, force: false, errorOnExist: false });
    backupOk = true;
  } else {
    backupOk = fs.existsSync(backup);
    if (!backupOk) throw new Error(`指定了 --skip-backup，但备份目录不存在：${backup}`);
  }
  fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: false });
  copyOk = true;
} catch (err) {
  error = String(err?.message || err);
}

const after = stats(to);
const report = {
  from,
  to,
  backup,
  at: new Date().toISOString(),
  old: before,
  new: after,
  backupOk,
  copyOk,
  error,
  courseDataDir: path.join(process.env.LOCALAPPDATA || '', 'CourseCompanion'),
  note: '课程库/课件/视频缓存位于 %LOCALAPPDATA%\\CourseCompanion，不随产品显示名迁移。'
};
fs.writeFileSync(marker, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!copyOk) process.exit(1);
