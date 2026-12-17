/**
 * 课程库只读索引：把库里课程、会话与磁盘目录对齐，供学习成果页聚合展示。
 * 只读：index() 不改任何 course 行；register() 只登记磁盘上尚未入库的课程目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const ROOT_DIR =
  process.env.CC_LIBRARY_DIR || path.join(os.homedir(), 'Documents', 'CourseCompanion');
const COURSES_DIR = path.join(ROOT_DIR, 'courses');

function dirSize(dir) {
  let total = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
          files += 1;
        } catch {
          /* 文件在扫描期间被移走时忽略 */
        }
      }
    }
  }
  return { sizeBytes: total, files };
}

/** 采集合集字段只做透传；坏 JSON 不能阻断课程库。 */
function parsePages(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function listDirs() {
  let entries = [];
  try {
    entries = fs.readdirSync(COURSES_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const full = path.join(COURSES_DIR, entry.name);
      let mtimeMs = 0;
      let artifacts = [];
      try {
        mtimeMs = fs.statSync(full).mtimeMs;
        artifacts = fs.readdirSync(path.join(full, 'artifacts')).filter((name) => {
          try {
            return fs.statSync(path.join(full, 'artifacts', name)).isFile();
          } catch {
            return false;
          }
        });
      } catch {
        /* 目录刚被删除时降级为空 */
      }
      const { sizeBytes, files } = dirSize(full);
      return { name: entry.name, mtimeMs, artifacts, sizeBytes, files };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function createLibrary({ store, deck, pack, log = () => {}, dataDir = null }) {
  function listSeries() {
    return store.db
      .prepare(
        `SELECT id, title, kind, origin, sort_order, created_at, updated_at
         FROM series ORDER BY sort_order ASC, id ASC`
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        title: row.title,
        kind: row.kind,
        origin: row.origin,
        sortOrder: Number(row.sort_order || 0),
        createdAt: Number(row.created_at || 0),
        updatedAt: Number(row.updated_at || 0)
      }));
  }

  function index() {
    const series = listSeries();
    const courses = store.db
      .prepare(
        `SELECT id, fingerprint, platform, title, up_name, zone, url, total_duration_ms,
                created_at, last_seen_at, source, series_id, series_order,
                season_id, season_title, pages_json
         FROM course WHERE deleted_at IS NULL ORDER BY last_seen_at DESC, id DESC`
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        fingerprint: row.fingerprint,
        platform: row.platform,
        title: row.title,
        upName: row.up_name,
        zone: row.zone,
        url: row.url,
        totalDurationMs: Number(row.total_duration_ms || 0),
        createdAt: Number(row.created_at || 0),
        lastSeenAt: Number(row.last_seen_at || 0),
        source: row.source || 'auto',
        seriesId: row.series_id == null ? null : Number(row.series_id),
        seriesOrder: row.series_order == null ? null : Number(row.series_order),
        seasonId: row.season_id || null,
        seasonTitle: row.season_title || null,
        pages: parsePages(row.pages_json)
      }));

    const sessions = new Map(
      store.db
        .prepare(
          `SELECT course_id,
                  COUNT(*) AS sessions,
                  MIN(started_at) AS first_started_at,
                  MAX(COALESCE(ended_at, started_at)) AS last_ended_at,
                  SUM(MAX(0, COALESCE(ended_at, CAST(strftime('%s','now') AS INTEGER)) - started_at)) AS duration_sec
           FROM session s
           JOIN course c ON c.id = s.course_id AND c.deleted_at IS NULL
           GROUP BY s.course_id`
        )
        .all()
        .map((row) => [
          Number(row.course_id),
          {
            sessions: Number(row.sessions || 0),
            firstStartedAt: Number(row.first_started_at || 0),
            lastEndedAt: Number(row.last_ended_at || 0),
            durationMs: Number(row.duration_sec || 0) * 1000
          }
        ])
    );

    const sessionRows = store.db
      .prepare(
        `SELECT s.id, s.course_id, s.started_at, s.ended_at
         FROM session s JOIN course c ON c.id = s.course_id AND c.deleted_at IS NULL
         ORDER BY s.started_at DESC, s.id DESC`
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        courseId: Number(row.course_id),
        startedAt: Number(row.started_at || 0),
        endedAt: row.ended_at == null ? null : Number(row.ended_at),
        durationMs: Math.max(0, Number(row.ended_at || 0) - Number(row.started_at || 0)) * 1000
      }));

    const counts = new Map(
      store.db
        .prepare(
          `SELECT c.id AS course_id,
                  (SELECT COUNT(*) FROM knowledge_point k WHERE k.course_id = c.id AND k.state = 'active') AS kps,
                  (SELECT COUNT(*) FROM transcript_segment t WHERE t.course_id = c.id) AS transcripts,
                  (SELECT COUNT(*) FROM slide s WHERE s.course_id = c.id) AS slides
           FROM course c WHERE c.deleted_at IS NULL`
        )
        .all()
        .map((row) => [
          Number(row.course_id),
          { kps: Number(row.kps || 0), transcripts: Number(row.transcripts || 0), slides: Number(row.slides || 0) }
        ])
    );

    const artifacts = {};
    for (const course of courses) {
      const deckStatus = deck?.status(course.id) || null;
      const packStatus = pack?.status(course.id) || null;
      const items = packStatus?.items || {};
      artifacts[course.id] = {
        artifactsDir: packStatus?.artifactsDir || deckStatus?.artifactsDir || null,
        deck: {
          exists: Boolean(deckStatus?.exists),
          stale: Boolean(deckStatus?.stale),
          path: deckStatus?.path || null,
          pages: deckStatus?.pages ?? null
        },
        notes: {
          exists: Boolean(items.notes?.exists),
          stale: Boolean(items.notes?.stale ?? true),
          path: items.notes?.path || null
        },
        plan: {
          exists: Boolean(items.plan?.exists),
          stale: Boolean(items.plan?.stale ?? true),
          path: items.plan?.path || null
        },
        review: {
          exists: Boolean(items.review?.exists),
          stale: Boolean(items.review?.stale ?? true),
          path: items.review?.path || null
        }
      };
    }

    const deletedSuffixes = store.db
      .prepare('SELECT fingerprint FROM course WHERE deleted_at IS NOT NULL')
      .all()
      .map((row) => String(row.fingerprint || '').slice(0, 12).toLowerCase())
      .filter(Boolean);
    const dirs = listDirs().filter(
      (dir) => !deletedSuffixes.some((suffix) => dir.name.toLowerCase().endsWith(`_${suffix}`))
    );
    const trashCount = Number(
      store.db
        .prepare('SELECT COUNT(DISTINCT deleted_batch) AS n FROM course WHERE deleted_at IS NOT NULL')
        .get()?.n || 0
    );

    return {
      ok: true,
      rootDir: ROOT_DIR,
      coursesDir: COURSES_DIR,
      series,
      courses,
      sessions: Object.fromEntries(sessions),
      sessionRows,
      counts: Object.fromEntries(counts),
      artifacts,
      dirs,
      trashCount
    };
  }

  function register(dirName) {
    const name = String(dirName || '').trim();
    if (!name || name.includes('..') || /[\\/]/.test(name)) {
      return { ok: false, message: '目录名不合法' };
    }
    const dir = path.join(COURSES_DIR, name);
    if (path.dirname(path.resolve(dir)) !== path.resolve(COURSES_DIR)) {
      return { ok: false, message: '目录不在课程库内' };
    }
    let meta = null;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    } catch (err) {
      return { ok: false, message: `读取 meta.json 失败：${String(err).slice(0, 120)}` };
    }
    const fingerprint = String(meta?.fingerprint || '').trim();
    const title = String(meta?.title || '').trim();
    const url = String(meta?.url || '').trim();
    if (!fingerprint || !title || !url) {
      return { ok: false, message: 'meta.json 缺少 fingerprint / title / url' };
    }
    const course = store.upsertCourse({
      fingerprint,
      platform: meta.platform || 'bilibili',
      title,
      upName: meta.upName || null,
      zone: meta.zone || null,
      url,
      totalDurationMs: meta.totalDurationMs == null ? null : Number(meta.totalDurationMs),
      seasonId: meta.seasonId || null,
      seasonTitle: meta.seasonTitle || null,
      pages: Array.isArray(meta.pages) ? meta.pages : [],
      source: 'manual'
    });
    log('library', '登记未入库课程', { courseId: course.id, dirName: name, title });
    return { ok: true, course, dirName: name };
  }

  function seriesById(id) {
    const row = store.db
      .prepare('SELECT id, title, kind, origin, sort_order, created_at, updated_at FROM series WHERE id = ?')
      .get(Number(id));
    if (!row) return null;
    return {
      id: Number(row.id),
      title: row.title,
      kind: row.kind,
      origin: row.origin,
      sortOrder: Number(row.sort_order || 0),
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0)
    };
  }

  function tx(fn) {
    store.db.exec('BEGIN');
    try {
      const result = fn();
      store.db.exec('COMMIT');
      return result;
    } catch (err) {
      store.db.exec('ROLLBACK');
      throw err;
    }
  }

  function createSeries(input = {}) {
    const title = String(input.title || '').trim();
    const kind = input.kind === 'up' ? 'up' : 'topic';
    if (!title) return { ok: false, message: '系列名不能为空' };
    if (title.length > 60) return { ok: false, message: '系列名不能超过 60 个字符' };
    const duplicate = store.db.prepare('SELECT id FROM series WHERE title = ?').get(title);
    if (duplicate) return { ok: false, message: `已存在同名系列「${title}」` };
    const ts = nowSec();
    const max = Number(store.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM series').get().n || 0);
    const res = store.db
      .prepare(
        `INSERT INTO series (title, kind, origin, sort_order, created_at, updated_at)
         VALUES (?, ?, 'manual', ?, ?, ?)`
      )
      .run(title, kind, max + 10, ts, ts);
    const series = seriesById(Number(res.lastInsertRowid));
    log('library', '创建系列', { seriesId: series?.id, title, kind });
    return { ok: true, series, seriesList: listSeries() };
  }

  function updateSeries(input = {}) {
    const id = Number(input.id);
    if (!id) return { ok: false, message: '缺少系列 id' };
    const current = seriesById(id);
    if (!current) return { ok: false, message: '系列不存在' };
    const title = input.title == null ? current.title : String(input.title).trim();
    const kind = input.kind == null ? current.kind : input.kind === 'up' ? 'up' : 'topic';
    if (!title) return { ok: false, message: '系列名不能为空' };
    if (title.length > 60) return { ok: false, message: '系列名不能超过 60 个字符' };
    const duplicate = store.db.prepare('SELECT id FROM series WHERE title = ? AND id <> ?').get(title, id);
    if (duplicate) return { ok: false, message: `已存在同名系列「${title}」` };
    store.db
      .prepare('UPDATE series SET title = ?, kind = ?, updated_at = ? WHERE id = ?')
      .run(title, kind, nowSec(), id);
    log('library', '更新系列', { seriesId: id, title, kind });
    return { ok: true, series: seriesById(id), seriesList: listSeries() };
  }

  /** 把课程行归入系列；seriesId=null 表示移出系列。分组展示由渲染层按 canonical key 处理。 */
  function assignCourses(input = {}) {
    const seriesId = input.seriesId == null ? null : Number(input.seriesId);
    const ids = Array.from(
      new Set((Array.isArray(input.courseIds) ? input.courseIds : []).map((id) => Number(id)).filter((id) => id > 0))
    );
    if (!ids.length) return { ok: false, message: '没有要归组的课程' };
    let target = null;
    if (seriesId != null) {
      target = seriesById(seriesId);
      if (!target) return { ok: false, message: '系列不存在' };
    }
    const result = tx(() => {
      let order = target
        ? Number(
            store.db
              .prepare('SELECT COALESCE(MAX(series_order), 0) AS n FROM course WHERE series_id = ?')
              .get(target.id).n || 0
          )
        : 0;
      const update = store.db.prepare('UPDATE course SET series_id = ?, series_order = ? WHERE id = ?');
      let changed = 0;
      for (const id of ids) {
        order += target ? 10 : 0;
        changed += Number(update.run(target ? target.id : null, target ? order : null, id).changes || 0);
      }
      if (target) {
        store.db.prepare('UPDATE series SET updated_at = ? WHERE id = ?').run(nowSec(), target.id);
      }
      return changed;
    });
    log('library', '课程归组', { seriesId: target?.id ?? null, courses: ids.length, changed: result });
    return { ok: true, changed: result, seriesList: listSeries() };
  }

  function reorderSeries(input = {}) {
    const ids = Array.from(
      new Set((Array.isArray(input.orderedIds) ? input.orderedIds : []).map((id) => Number(id)).filter((id) => id > 0))
    );
    if (!ids.length) return { ok: false, message: '没有要排序的系列' };
    const update = store.db.prepare('UPDATE series SET sort_order = ?, updated_at = ? WHERE id = ?');
    const ts = nowSec();
    const changed = tx(() => {
      let n = 0;
      ids.forEach((id, index) => {
        n += Number(update.run((index + 1) * 10, ts, id).changes || 0);
      });
      return n;
    });
    return { ok: true, changed, seriesList: listSeries() };
  }

  function reorderCourses(input = {}) {
    const seriesId = Number(input.seriesId);
    const ids = Array.from(
      new Set(
        (Array.isArray(input.orderedCourseIds) ? input.orderedCourseIds : [])
          .map((id) => Number(id))
          .filter((id) => id > 0)
      )
    );
    if (!seriesId || !seriesById(seriesId)) return { ok: false, message: '系列不存在' };
    if (!ids.length) return { ok: false, message: '没有要排序的课程' };
    const update = store.db.prepare(
      'UPDATE course SET series_order = ? WHERE id = ? AND series_id = ?'
    );
    const changed = tx(() => {
      let n = 0;
      ids.forEach((id, index) => {
        n += Number(update.run((index + 1) * 10, id, seriesId).changes || 0);
      });
      store.db.prepare('UPDATE series SET updated_at = ? WHERE id = ?').run(nowSec(), seriesId);
      return n;
    });
    return { ok: true, changed };
  }

  const TRASH_RETENTION_SEC = 30 * 24 * 60 * 60;

  function deletedRows(batch) {
    return store.db
      .prepare(
        `SELECT c.*, s.title AS series_title
         FROM course c LEFT JOIN series s ON s.id = c.series_id
         WHERE c.deleted_batch = ? AND c.deleted_at IS NOT NULL
         ORDER BY c.id ASC`
      )
      .all(String(batch));
  }

  /** 只拦真正在跑的任务：paused/queued 是桌面采集空闲时的常态，不能挡住删除 */
  function activeJobsForCourses(ids) {
    if (!ids.length) return 0;
    const marks = ids.map(() => '?').join(',');
    return Number(
      store.db
        .prepare(
          `SELECT COUNT(*) AS n FROM job
           WHERE course_id IN (${marks})
             AND state IN ('running','merging','generating')`
        )
        .get(...ids)?.n || 0
    );
  }

  function courseDirsForRows(rows) {
    const suffixes = new Set(
      rows.map((row) => String(row.fingerprint || '').slice(0, 12).toLowerCase()).filter(Boolean)
    );
    if (!suffixes.size) return [];
    let entries = [];
    try {
      entries = fs.readdirSync(COURSES_DIR, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        name: entry.name,
        full: path.join(COURSES_DIR, entry.name),
        lower: entry.name.toLowerCase()
      }))
      .filter((entry) => [...suffixes].some((suffix) => entry.lower.endsWith(`_${suffix}`)))
      .map((entry) => entry.full);
  }

  function listTrash() {
    const rows = store.db
      .prepare(
        `SELECT c.*, s.title AS series_title
         FROM course c LEFT JOIN series s ON s.id = c.series_id
         WHERE c.deleted_at IS NOT NULL
         ORDER BY c.deleted_at DESC, c.id DESC`
      )
      .all();
    const groups = new Map();
    for (const row of rows) {
      const batch = String(row.deleted_batch || `legacy-${row.id}`);
      if (!groups.has(batch)) groups.set(batch, []);
      groups.get(batch).push(row);
    }
    const now = nowSec();
    return Array.from(groups.entries()).map(([batch, items]) => {
      const ids = items.map((item) => Number(item.id));
      const marks = ids.map(() => '?').join(',');
      const stats = store.db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM transcript_segment WHERE course_id IN (${marks})) AS transcripts,
             (SELECT COUNT(*) FROM knowledge_point WHERE course_id IN (${marks}) AND state = 'active') AS kps,
             (SELECT COUNT(*) FROM slide WHERE course_id IN (${marks})) AS slides,
             (SELECT COUNT(*) FROM artifact WHERE course_id IN (${marks})) AS artifacts`
        )
        .get(...ids, ...ids, ...ids, ...ids);
      const first = items[0];
      const purgeAfter = Math.max(...items.map((item) => Number(item.purge_after || 0)), 0);
      return {
        batch,
        title: first.title,
        upName: first.up_name || null,
        platform: first.platform || null,
        seriesTitle: first.series_title || null,
        deletedAt: Math.min(...items.map((item) => Number(item.deleted_at || 0))),
        deletedReason: first.deleted_reason || 'user',
        purgeAfter,
        remainingDays: Math.max(0, Math.ceil((purgeAfter - now) / 86400)),
        courseCount: items.length,
        courseIds: ids,
        counts: {
          transcripts: Number(stats?.transcripts || 0),
          kps: Number(stats?.kps || 0),
          slides: Number(stats?.slides || 0),
          artifacts: Number(stats?.artifacts || 0)
        }
      };
    });
  }

  function softDeleteCourses(input = {}) {
    const ids = Array.from(
      new Set((Array.isArray(input.courseIds) ? input.courseIds : []).map((id) => Number(id)).filter((id) => id > 0))
    );
    if (!ids.length) return { ok: false, message: '没有要删除的课程' };
    const marks = ids.map(() => '?').join(',');
    const active = store.db
      .prepare(`SELECT id, title FROM course WHERE id IN (${marks}) AND deleted_at IS NULL`)
      .all(...ids);
    if (!active.length) return { ok: false, message: '课程不存在或已删除' };
    const activeIds = active.map((row) => Number(row.id));
    if (activeJobsForCourses(activeIds) > 0) {
      return { ok: false, message: '课程正在生成或采集中，结束后再删除' };
    }
    const batch = crypto.randomUUID();
    const ts = nowSec();
    const purgeAfter = ts + TRASH_RETENTION_SEC;
    const update = store.db.prepare(
      `UPDATE course SET deleted_at = ?, deleted_reason = 'user', purge_after = ?, deleted_batch = ?
       WHERE id = ? AND deleted_at IS NULL`
    );
    const changed = tx(() => {
      let n = 0;
      for (const id of activeIds) n += Number(update.run(ts, purgeAfter, batch, id).changes || 0);
      const close = store.db.prepare(
        `UPDATE session SET ended_at = ?, end_reason = 'course_deleted'
         WHERE course_id IN (${marks}) AND ended_at IS NULL`
      );
      close.run(ts, ...activeIds);
      return n;
    });
    log('library', '课程移入回收站', { batch, courses: changed });
    return { ok: true, batch, deleted: changed };
  }

  function restoreTrash(input = {}) {
    const batch = String(input.batch || '');
    const rows = deletedRows(batch);
    if (!rows.length) return { ok: false, message: '回收站记录不存在' };
    const restored = tx(() => {
      // 恢复即视为重新访问：刷新 last_seen_at，避免刚恢复就被自动回收再次判定为长期未访问
      const ts = nowSec();
      store.db
        .prepare(
          `UPDATE course SET series_id = NULL, series_order = NULL
           WHERE deleted_batch = ? AND series_id IS NOT NULL
             AND series_id NOT IN (SELECT id FROM series)`
        )
        .run(batch);
      return Number(
        store.db
          .prepare(
            `UPDATE course SET deleted_at = NULL, deleted_reason = NULL, purge_after = NULL, deleted_batch = NULL,
                    last_seen_at = ?
             WHERE deleted_batch = ? AND deleted_at IS NOT NULL`
          )
          .run(ts, batch).changes || 0
      );
    });
    log('library', '从回收站恢复课程', { batch, restored });
    return { ok: true, restored };
  }

  function preparePurge(input = {}) {
    const batch = String(input.batch || '');
    const rows = deletedRows(batch);
    if (!rows.length) return { ok: false, message: '回收站记录不存在' };
    const ids = rows.map((row) => Number(row.id));
    if (activeJobsForCourses(ids) > 0) {
      return { ok: false, message: '课程正在生成或采集中，暂不能彻底删除' };
    }
    const paths = Array.from(new Set(courseDirsForRows(rows))).filter((dir) => {
      try {
        return fs.statSync(dir).isDirectory();
      } catch {
        return false;
      }
    });
    return {
      ok: true,
      batch,
      title: rows[0]?.title || '课程',
      courseIds: ids,
      paths
    };
  }

  function finishPurge(input = {}) {
    const batch = String(input.batch || '');
    const rows = deletedRows(batch);
    if (!rows.length) return { ok: false, message: '回收站记录不存在' };
    const deleted = tx(
      () =>
        Number(
          store.db
            .prepare('DELETE FROM course WHERE deleted_batch = ? AND deleted_at IS NOT NULL')
            .run(batch).changes || 0
        )
    );
    log('library', '彻底删除课程', { batch, deleted });
    return { ok: true, deleted };
  }

  // ---- 自动回收空课程 ----
  // 规则：超过 idleDays 没再访问 + 无课件/知识点/笔记/对话/复习/导出等用户内容 + 累计观看不足 maxWatchSec。
  // 字幕不单独作为保护条件（误开几秒也可能写入整集字幕）；只软删除进回收站（auto_empty），保留 retentionDays 天可恢复；过期后自动彻底删除。
  const AUTO_EMPTY_DEFAULTS = {
    idleDays: 7,
    maxWatchSec: 120,
    retentionDays: 14
  };
  const AUTO_EMPTY_BLOCK_TABLES = [
    'slide',
    'knowledge_point',
    'kp_note',
    'kp_relation',
    'board_frame',
    'chat_thread',
    'artifact',
    'doc_chunk',
    'review_plan',
    'review_task',
    'review_card',
    'review_completion',
    'review_clue',
    'review_checkin',
    'review_weak_point',
    'review_mindmap',
    'weekly_archive'
  ];

  function countRows(table, courseId) {
    try {
      return Number(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE course_id = ?`).get(courseId)?.n || 0);
    } catch {
      return 0;
    }
  }

  function courseHasProtectedContent(courseId) {
    for (const table of AUTO_EMPTY_BLOCK_TABLES) {
      if (countRows(table, courseId) > 0) return true;
    }
    return false;
  }

  function sweepAutoEmpty(input = {}) {
    const now = Number(input.now) > 0 ? Number(input.now) : nowSec();
    const idleDays = Number.isFinite(Number(input.idleDays)) ? Math.max(0, Number(input.idleDays)) : AUTO_EMPTY_DEFAULTS.idleDays;
    const maxWatchSec = Number.isFinite(Number(input.maxWatchSec))
      ? Math.max(0, Number(input.maxWatchSec))
      : AUTO_EMPTY_DEFAULTS.maxWatchSec;
    const retentionDays = Number.isFinite(Number(input.retentionDays))
      ? Math.max(1, Number(input.retentionDays))
      : AUTO_EMPTY_DEFAULTS.retentionDays;
    const dryRun = Boolean(input.dryRun);
    const cutoff = now - Math.round(idleDays * 86400);
    const rows = store.db
      .prepare(
        `SELECT c.id, c.title, c.created_at, c.last_seen_at, c.source,
                (SELECT COUNT(*) FROM transcript_segment t WHERE t.course_id = c.id) AS transcripts,
                (SELECT COALESCE(SUM(
                    CASE WHEN ss.ended_at IS NOT NULL THEN MAX(0, ss.ended_at - ss.started_at)
                         ELSE MAX(0, ? - ss.started_at) END), 0)
                 FROM session ss WHERE ss.course_id = c.id) AS watch_sec
         FROM course c
         WHERE c.deleted_at IS NULL
           AND COALESCE(c.last_seen_at, c.created_at) <= ?
         ORDER BY c.id ASC`
      )
      .all(now, cutoff);
    const candidates = [];
    for (const row of rows) {
      const id = Number(row.id);
      const transcripts = Number(row.transcripts || 0);
      const watchSec = Number(row.watch_sec || 0);
      // 字幕存在也算保护：看过 >= 阈值就保留；只有“没看够”的空课程才会被回收
      if (watchSec >= maxWatchSec) continue;
      if (activeJobsForCourses([id]) > 0) continue;
      if (courseHasProtectedContent(id)) continue;
      candidates.push({
        id,
        title: row.title,
        source: row.source || 'auto',
        transcripts,
        watchSec,
        lastSeenAt: Number(row.last_seen_at || row.created_at || 0)
      });
    }
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        thresholds: { idleDays, maxWatchSec, retentionDays },
        candidates,
        ids: candidates.map((c) => c.id)
      };
    }
    if (!candidates.length) {
      return { ok: true, deleted: 0, courses: [], thresholds: { idleDays, maxWatchSec, retentionDays } };
    }
    const purgeAfter = now + Math.round(retentionDays * 86400);
    const stamp = now.toString(36);
    const update = store.db.prepare(
      `UPDATE course SET deleted_at = ?, deleted_reason = 'auto_empty', purge_after = ?, deleted_batch = ?
       WHERE id = ? AND deleted_at IS NULL`
    );
    const close = store.db.prepare(
      `UPDATE session SET ended_at = ?, end_reason = 'auto_empty_cleanup'
       WHERE course_id = ? AND ended_at IS NULL`
    );
    const deletedIds = [];
    const result = tx(() => {
      for (const candidate of candidates) {
        const batch = `auto-empty-${stamp}-${candidate.id}`;
        const changed = Number(update.run(now, purgeAfter, batch, candidate.id).changes || 0);
        if (changed > 0) {
          close.run(now, candidate.id);
          deletedIds.push(candidate.id);
        }
      }
      return deletedIds.length;
    });
    if (result > 0) {
      log('library', '自动回收空课程', {
        deleted: result,
        courseIds: deletedIds,
        thresholds: { idleDays, maxWatchSec, retentionDays }
      });
    }
    return {
      ok: true,
      deleted: result,
      courses: candidates.filter((c) => deletedIds.includes(c.id)),
      thresholds: { idleDays, maxWatchSec, retentionDays }
    };
  }

  function purgeExpiredAutoEmpty(input = {}) {
    const now = Number(input.now) > 0 ? Number(input.now) : nowSec();
    const batches = store.db
      .prepare(
        `SELECT DISTINCT deleted_batch AS batch FROM course
         WHERE deleted_at IS NOT NULL AND deleted_reason = 'auto_empty'
           AND purge_after > 0 AND purge_after <= ?`
      )
      .all(now)
      .map((r) => String(r.batch || ''))
      .filter(Boolean);
    if (!batches.length) return { ok: true, purged: 0, batches: [] };
    let purged = 0;
    const doneBatches = [];
    const errors = [];
    for (const batch of batches) {
      const prep = preparePurge({ batch });
      if (!prep.ok) {
        errors.push({ batch, message: prep.message });
        continue;
      }
      let fileError = null;
      for (const dir of prep.paths) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (err) {
          fileError = err.message || String(err);
          break;
        }
      }
      if (!fileError && dataDir) {
        const captureRoot = path.resolve(dataDir, 'captures', 'courses');
        for (const id of prep.courseIds) {
          const dir = path.resolve(captureRoot, String(id));
          if (!dir.startsWith(captureRoot + path.sep)) continue;
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch (err) {
            fileError = err.message || String(err);
            break;
          }
        }
      }
      if (fileError) {
        errors.push({ batch, message: `清理课程文件失败：${fileError}` });
        continue;
      }
      const finished = finishPurge({ batch });
      if (finished.ok) {
        purged += Number(finished.deleted || 0);
        doneBatches.push(batch);
      }
    }
    if (purged > 0) log('library', '自动彻底删除过期空课程', { purged, batches: doneBatches });
    return { ok: true, purged, batches: doneBatches, ...(errors.length ? { errors } : {}) };
  }

  function autoCleanup(input = {}) {
    const sweep = sweepAutoEmpty(input);
    if (input.dryRun) return { ok: true, dryRun: true, sweep };
    const purge = purgeExpiredAutoEmpty(input);
    return { ok: true, sweep, purge };
  }

  return {
    index,
    register,
    createSeries,
    updateSeries,
    assignCourses,
    reorderSeries,
    reorderCourses,
    listTrash,
    softDeleteCourses,
    restoreTrash,
    preparePurge,
    finishPurge,
    sweepAutoEmpty,
    purgeExpiredAutoEmpty,
    autoCleanup,
    AUTO_EMPTY_DEFAULTS,
    ROOT_DIR
  };
}
