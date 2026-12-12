import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 一次性的 userData 迁移：学蛙 -> StudyMate。
 *
 * 只迁移 Electron 的 userData（设置、桌面端缓存、聊天图等）；
 * 课程库/课件/视频缓存由 core 固定存放在 %LOCALAPPDATA%\\CourseCompanion，
 * 与产品显示名无关，因此不需要搬动。
 *
 * 必须在 logger 等任何读取 app.getPath('userData') 的模块之前执行。
 */

function stats(dir: string) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  const walk = (p: string) => {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

function migrate() {
  // 开发模式不迁移，避免把真实用户目录搬进 dev 的 userData
  if (!app.isPackaged) return;

  const appData = app.getPath('appData');
  const oldDir = path.join(appData, '学蛙');
  const newDir = app.getPath('userData');
  if (!fs.existsSync(oldDir)) return;

  const marker = path.join(newDir, 'migration-from-xuewa.json');
  if (fs.existsSync(marker)) return;

  fs.mkdirSync(newDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(appData, 'StudyMate-backup', `学蛙-${stamp}`);
  const before = stats(oldDir);
  let backupOk = false;
  let copyOk = false;
  let error: string | null = null;

  try {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.cpSync(oldDir, backup, { recursive: true, force: false, errorOnExist: false });
    backupOk = true;
    // 不覆盖 StudyMate 已经写入的新文件，只补齐旧目录里缺失的内容
    fs.cpSync(oldDir, newDir, { recursive: true, force: false, errorOnExist: false });
    copyOk = true;
  } catch (err) {
    error = String((err as Error)?.message || err);
    console.error('[migrate-userdata] 迁移失败', err);
  }

  const after = stats(newDir);
  const report = {
    from: oldDir,
    to: newDir,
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
  try {
    fs.writeFileSync(marker, JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('[migrate-userdata] 写迁移报告失败', err);
  }
  console.log('[migrate-userdata]', report);
}

try {
  migrate();
} catch (err) {
  // 迁移失败不能阻止应用启动；旧目录保持原样，用户数据没有被删除
  console.error('[migrate-userdata] 未捕获错误', err);
}
