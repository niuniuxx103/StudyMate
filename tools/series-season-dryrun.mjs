/**
 * 课程系列 / season_id 干跑匹配。
 *
 * 只读：从 live cc.db 通过 VACUUM INTO 建一个临时快照，再在快照上查询；
 * 不修改 live cc.db，也不写入任何 course/season 字段。
 *
 * 用法：
 *   node tools/series-season-dryrun.mjs
 *   node tools/series-season-dryrun.mjs --json
 *   node tools/series-season-dryrun.mjs --db=D:\path\to\cc.db
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const arg = (name) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const dbFile =
  arg('db') ||
  process.env.CC_DB ||
  path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'CourseCompanion',
    'data',
    'cc.db'
  );

const jsonOnly = process.argv.includes('--json');

function bvidOf(url) {
  const match = String(url || '').match(/(BV[0-9A-Za-z]+)/);
  return match ? match[1] : null;
}

function pagesOf(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function reasonOf(row) {
  if (row.platform === 'bilibili_desktop') return 'desktop_capture_has_no_season_id';
  if (!bvidOf(row.url)) return 'no_bvid_and_no_season_id';
  return 'historical_row_without_season_id';
}

function printReport(report) {
  console.log(`数据库：${report.database}`);
  console.log(`schema user_version：${report.userVersion}`);
  console.log(`课程总数：${report.total}`);
  console.log(`命中 season_id 的课程行：${report.matchedRows}`);
  console.log(`涉及系列数（distinct season_id）：${report.seasonCount}`);
  console.log(`未命中课程行：${report.unmatchedRows}`);
  console.log('');
  console.log('按原因：');
  for (const [reason, count] of Object.entries(report.unmatchedByReason)) {
    console.log(`  - ${reason}: ${count}`);
  }
  console.log('');

  if (report.seasons.length) {
    console.log('命中系列：');
    for (const season of report.seasons) {
      console.log(
        `  - ${season.seasonId} | ${season.seasonTitle || '(无合集标题)'} | ${season.courseCount} 门 | ` +
          `ids=${season.courseIds.join(',')} | pages=${season.pageCount}`
      );
      for (const course of season.courses) {
        console.log(`      #${course.id} ${course.title}`);
      }
    }
  } else {
    console.log('命中系列：无');
  }

  console.log('');
  console.log('未命中明细：');
  for (const row of report.unmatched) {
    console.log(
      `  - #${row.id} [${row.platform}] ${row.title} | season_id=${row.seasonId ?? 'NULL'} | reason=${row.reason}`
    );
  }
  console.log('');
  console.log(report.note);
}

let tempDir = null;
let snapshot = null;
let db = null;
try {
  if (!fs.existsSync(dbFile)) {
    throw new Error(`数据库不存在：${dbFile}`);
  }

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-season-dryrun-'));
  snapshot = path.join(tempDir, 'cc.db');

  // 从 live 库做一致快照；VACUUM INTO 只读源库，所有写入都落在临时文件。
  // 某些沙箱/文件权限下 SQLite 无法在 live 目录建 WAL，此时退化为只读复制 db+wal+shm。
  let vacuumed = false;
  try {
    const live = new DatabaseSync(dbFile);
    try {
      live.exec('PRAGMA busy_timeout = 10000');
      live.prepare('VACUUM INTO ?').run(snapshot);
      vacuumed = true;
    } finally {
      live.close();
    }
  } catch {
    /* 下面走文件复制快照 */
  }
  if (!vacuumed) {
    try {
      fs.rmSync(snapshot, { force: true });
    } catch {
      /* 忽略 */
    }
    fs.copyFileSync(dbFile, snapshot);
    for (const suffix of ['-wal', '-shm']) {
      const from = `${dbFile}${suffix}`;
      if (fs.existsSync(from)) fs.copyFileSync(from, `${snapshot}${suffix}`);
    }
  }

  db = new DatabaseSync(snapshot);
  const userVersion = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  const columns = new Set(db.prepare('PRAGMA table_info(course)').all().map((row) => row.name));
  if (!columns.has('season_id')) {
    throw new Error('course.season_id 不存在：请先完成 v9 迁移');
  }

  const rows = db
    .prepare(
      `SELECT id, platform, title, up_name, url, season_id, season_title, pages_json
       FROM course ORDER BY id`
    )
    .all();

  const seasons = new Map();
  const matched = [];
  const unmatched = [];

  for (const row of rows) {
    const seasonId = row.season_id == null ? null : String(row.season_id).trim();
    if (!seasonId) {
      unmatched.push({
        id: Number(row.id),
        platform: row.platform,
        title: row.title,
        url: row.url,
        seasonId: null,
        reason: reasonOf(row)
      });
      continue;
    }
    const key = seasonId;
    if (!seasons.has(key)) {
      seasons.set(key, {
        seasonId: key,
        seasonTitle: row.season_title || null,
        courseIds: [],
        courses: [],
        pageCount: 0
      });
    }
    const season = seasons.get(key);
    season.courseIds.push(Number(row.id));
    season.courses.push({ id: Number(row.id), title: row.title });
    season.pageCount = Math.max(season.pageCount, pagesOf(row.pages_json).length);
    matched.push(Number(row.id));
  }

  const unmatchedByReason = {};
  for (const row of unmatched) {
    unmatchedByReason[row.reason] = (unmatchedByReason[row.reason] || 0) + 1;
  }

  const report = {
    database: dbFile,
    userVersion,
    total: rows.length,
    matchedRows: matched.length,
    seasonCount: seasons.size,
    unmatchedRows: unmatched.length,
    unmatchedByReason,
    seasons: [...seasons.values()].map((season) => ({
      ...season,
      courseCount: season.courseIds.length
    })),
    unmatched,
    note:
      '干跑只按 course.season_id 精确匹配；没有 season_id 的行不会用标题/UP 猜测。' +
      '存量行全部为空时，命中数为 0 是预期结果，等新采集写入 season_id 后再跑本脚本。'
  };

  if (jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
} catch (err) {
  console.error(`干跑失败：${String(err?.message || err)}`);
  process.exitCode = 1;
} finally {
  try {
    db?.close();
  } catch {
    /* 忽略 */
  }
  if (tempDir) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结果 */
    }
  }
}
