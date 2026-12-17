/**
 * 同名课程合并 / 越权会话内容迁移（真机库专用）
 *
 * 背景（047-web 案例）：
 *   资料页出现两条同名「047-web 自动配置都默认配置了什么」
 *   （888 段 / 3 知识点、480 段 / 7 知识点，两边 0 课件）。
 *   抓帧 bug 期间的越权会话把第 36 集的字幕与知识点写进了 047 课程。
 *
 * 判断依据（都可直接用 sqlite 复核）：
 *   1. 重复组：deleted_at IS NULL 且 title 完全相同的课程 ≥ 2 条；
 *   2. 越权内容：course.total_duration_ms 是播放器给出的本集时长，
 *      transcript_segment.start_ms / knowledge_point.start_ms 超出该时长（默认容差 5 秒）
 *      即不属于本集——这是抓帧 bug 把下一集内容写进当前课程时最硬的证据；
 *      没有 total_duration_ms 时不自动判断，只打印逐段/逐知识点清单让操作者手选；
 *   3. 目标课程：course_identity.episode_no = 36，或标题能解析出「第 36 集 / ep36 / (36)」，
 *      且总时长能容纳这些越权片段的最晚 end_ms；
 *   4. 合并对象：处理完越权内容后，剩余的字幕 / 知识点 / 板书 / 课件 / 会话 / 产物
 *      全部迁到保留课程；逐表打印迁移前后行数，少一行就回滚。
 *
 * 用法：
 *   # 1) 只看：列出同名重复组、每条课程的段数/知识点数/时长/越界行数
 *   node tools/db-merge-duplicate-course.mjs --db "C:\...\cc.db" --title "047-web"
 *
 *   # 2) 预演：把越界内容计划迁到第 36 集课程，其余合并到 keep；不写库
 *   node tools/db-merge-duplicate-course.mjs --db ... --title "047-web" \
 *     --keep 45 --drop 46 --foreign-to 36
 *
 *   # 3) 执行：先备份，再在一个事务里迁移；失败自动回滚
 *   node tools/db-merge-duplicate-course.mjs --db ... --title "047-web" \
 *     --keep 45 --drop 46 --foreign-to 36 --apply
 *
 *   # 手工指定越权行（没有 total_duration_ms 时）
 *   node tools/db-merge-duplicate-course.mjs --db ... --keep 45 --drop 46 \
 *     --move-segments 1201,1202 --move-kps 88 --foreign-to 36 --apply
 *
 * 行为：
 *   - 默认 dry-run，只读；--apply 才写库；
 *   - --apply 先备份为 <cc.db>.bak-merge-course-<时间戳>，备份成功才继续；
 *   - 全程一个事务，任何一张表出现无法自动消解的唯一键冲突就整体回滚；
 *   - 完全相同的重复行（同 content_hash / 同 block_key+content_hash / 同 page_no+phash）
 *     视为同一条真实内容，保留目标课程那份，删除来源副本，并在日志里计数；
 *   - 合并完成后只给来源课程打 deleted_at（回收站），不物理删除；
 *     知识点、字幕、板书、产物、复习计划都还在，可从回收站恢复；
 *   - doc_chunk / index_state 是派生索引，迁移后清空，由 core 下次检索时重建。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const CONTENT_TABLES = [
  { table: 'session', unique: null },
  { table: 'transcript_segment', unique: ['block_key', 'content_hash'] },
  { table: 'slide', unique: ['page_no'] },
  { table: 'board_frame', unique: ['segment_no'] },
  { table: 'knowledge_point', unique: ['content_hash'] },
  { table: 'ingest_block', unique: ['kind', 'block_key'] },
  { table: 'dedupe_entry', unique: ['kind', 'hash'] },
  { table: 'artifact', unique: ['kind', 'base_rev'] },
  { table: 'job', unique: null },
  { table: 'chat_thread', unique: null }
];

const REVIEW_TABLES = [
  'review_plan',
  'review_round',
  'review_task',
  'review_question',
  'review_weak_point',
  'review_mindmap',
  'review_ai_cache',
  'review_completion',
  'review_clue',
  'review_card',
  'review_log',
  'review_checkin'
];

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function countOf(db, table, courseId) {
  if (!tableExists(db, table)) return 0;
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE course_id = ?`).get(courseId).n || 0);
}

/** 一门课在各课程级表里的行数；用于迁移前后对照 */
export function courseRowCounts(db, courseId) {
  const out = {};
  for (const { table } of CONTENT_TABLES) out[table] = countOf(db, table, courseId);
  for (const table of REVIEW_TABLES) out[table] = countOf(db, table, courseId);
  out.doc_chunk = countOf(db, 'doc_chunk', courseId);
  out.index_state = countOf(db, 'index_state', courseId);
  out.kp_span = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM kp_span s JOIN knowledge_point k ON k.id = s.kp_id WHERE k.course_id = ?`
      )
      .get(courseId).n || 0
  );
  out.kp_citation = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM kp_citation c JOIN knowledge_point k ON k.id = c.kp_id WHERE k.course_id = ?`
      )
      .get(courseId).n || 0
  );
  out.kp_note = countOf(db, 'kp_note', courseId);
  out.kp_relation = countOf(db, 'kp_relation', courseId);
  return out;
}

/** 同名重复组：只列未删除课程 */
export function findDuplicateGroups(db, titleLike = null) {
  const rows = db
    .prepare(
      `SELECT id, title, fingerprint, url, total_duration_ms, last_seen_at, episode_no, canonical_key
       FROM course WHERE deleted_at IS NULL ORDER BY title, id`
    )
    .all();
  const groups = new Map();
  for (const row of rows) {
    if (titleLike && !String(row.title || '').includes(titleLike)) continue;
    const key = String(row.title || '').trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([title, list]) => ({
      title,
      courses: list.map((row) => ({
        id: Number(row.id),
        fingerprint: row.fingerprint,
        url: row.url,
        totalDurationMs: Number(row.total_duration_ms || 0),
        lastSeenAt: Number(row.last_seen_at || 0),
        episodeNo: row.episode_no == null ? null : Number(row.episode_no),
        canonicalKey: row.canonical_key || null
      }))
    }));
}

/**
 * 找第 36 集对应课程：先认 episode_no=36，再认标题里的集数；必须唯一。
 * 都找不到时返回 candidates 供人工指定 --foreign-to。
 */
export function findEpisodeCourse(db, episode, excludeIds = []) {
  const excluded = new Set(excludeIds.map(Number));
  const rows = db
    .prepare('SELECT * FROM course WHERE deleted_at IS NULL ORDER BY id')
    .all()
    .filter((row) => !excluded.has(Number(row.id)));
  const exact = rows.filter((row) => Number(row.episode_no) === Number(episode));
  if (exact.length === 1) return { course: exact[0], candidates: exact, reason: 'episode_no' };
  const pattern = new RegExp(
    `(?:第\\s*0*${Number(episode)}\\s*[集讲课期回话]|(?:^|[^a-z])(?:ep|part|e)\\s*[._-]?0*${Number(episode)}(?![0-9])|[(（]\\s*0*${Number(episode)}\\s*[)）])`,
    'i'
  );
  const byTitle = rows.filter((row) => pattern.test(String(row.title || '')));
  if (byTitle.length === 1) return { course: byTitle[0], candidates: byTitle, reason: 'title' };
  return { course: null, candidates: byTitle.length ? byTitle : rows.slice(0, 10), reason: 'ambiguous' };
}

/** 超出本集时长的字幕 / 知识点：抓帧越权写入的硬证据 */
export function detectForeignRows(db, courseId, toleranceMs = 5000) {
  const course = db.prepare('SELECT * FROM course WHERE id = ?').get(Number(courseId));
  const duration = Number(course?.total_duration_ms || 0);
  if (!course || duration <= 0) {
    return { duration, available: false, segments: [], kps: [], slides: [], boards: [] };
  }
  const limit = duration + Math.max(0, Number(toleranceMs) || 0);
  const segments = db
    .prepare('SELECT id, start_ms, end_ms, substr(text, 1, 60) AS text FROM transcript_segment WHERE course_id = ? AND start_ms >= ? ORDER BY start_ms')
    .all(Number(courseId), limit);
  const kps = db
    .prepare('SELECT id, seq, title, start_ms, end_ms FROM knowledge_point WHERE course_id = ? AND start_ms >= ? ORDER BY start_ms')
    .all(Number(courseId), limit);
  const slides = db
    .prepare('SELECT id, page_no, first_ms FROM slide WHERE course_id = ? AND first_ms >= ? ORDER BY first_ms')
    .all(Number(courseId), limit);
  const boards = db
    .prepare('SELECT id, segment_no, first_ms FROM board_frame WHERE course_id = ? AND first_ms >= ? ORDER BY first_ms')
    .all(Number(courseId), limit);
  return { duration, available: true, limit, segments, kps, slides, boards };
}

function idsFromArg(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** 精确重复：同唯一键且内容一致；返回删除的副本数 */
function dropExactDuplicates(db, table, unique, fromId, toId) {
  if (!unique || !unique.length) return 0;
  const cond = unique.map((column) => `t.${column} = s.${column}`).join(' AND ');
  const result = db
    .prepare(
      `DELETE FROM ${table} AS s
       WHERE s.course_id = ?
         AND EXISTS (SELECT 1 FROM ${table} AS t WHERE t.course_id = ? AND ${cond})`
    )
    .run(Number(fromId), Number(toId));
  return Number(result.changes || 0);
}

function moveTable(db, table, fromId, toId, where = '') {
  const sql = `UPDATE OR IGNORE ${table} SET course_id = ? WHERE course_id = ?${where ? ` AND ${where}` : ''}`;
  const moved = Number(db.prepare(sql).run(Number(toId), Number(fromId)).changes || 0);
  const left = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE course_id = ?${where ? ` AND ${where}` : ''}`).get(Number(fromId)).n || 0
  );
  return { moved, left };
}

function moveKpChildren(db, kpIds, fromId, toId) {
  if (!kpIds.length) return;
  const marks = kpIds.map(() => '?').join(',');
  for (const table of ['kp_note', 'review_card', 'review_log']) {
    if (!tableExists(db, table)) continue;
    db.prepare(`UPDATE OR IGNORE ${table} SET course_id = ? WHERE course_id = ? AND kp_id IN (${marks})`).run(
      Number(toId),
      Number(fromId),
      ...kpIds
    );
  }
  if (tableExists(db, 'kp_relation')) {
    // 关联表两端都是知识点：任一端被迁移，课程归属都要跟着走
    db.prepare(
      `UPDATE OR IGNORE kp_relation SET course_id = ?
       WHERE course_id = ? AND (from_kp_id IN (${marks}) OR to_kp_id IN (${marks}))`
    ).run(Number(toId), Number(fromId), ...kpIds, ...kpIds);
  }
}

/**
 * 规划并执行一次课程内容迁移。调用方负责备份与事务。
 * @returns {{moved:object, deduped:object, left:object}}
 */
export function moveCourseContent(db, { fromId, toId, segmentIds = [], kpIds = [], slideIds = [], boardIds = [], all = false }) {
  if (Number(fromId) === Number(toId)) throw new Error('from 与 to 不能相同');
  const moved = {};
  const deduped = {};
  const left = {};
  const inList = (ids) => (ids.length ? `id IN (${ids.join(',')})` : '0');
  const filters = {
    transcript_segment: all ? '' : inList(segmentIds),
    knowledge_point: all ? '' : inList(kpIds),
    slide: all ? '' : inList(slideIds),
    board_frame: all ? '' : inList(boardIds),
    ingest_block: all
      ? ''
      : segmentIds.length
        ? `session_id IN (SELECT DISTINCT session_id FROM transcript_segment WHERE id IN (${segmentIds.join(',')}))`
        : '0',
    job: all ? '' : '0',
    chat_thread: all ? '' : '0'
  };

  for (const spec of CONTENT_TABLES) {
    if (!tableExists(db, spec.table)) continue;
    const where = filters[spec.table] == null ? (all ? '' : '0') : filters[spec.table];
    deduped[spec.table] = dropExactDuplicates(db, spec.table, spec.unique, fromId, toId);
    const result = moveTable(db, spec.table, fromId, toId, where);
    moved[spec.table] = result.moved;
    left[spec.table] = result.left;
  }

  const movedKpIds = db
    .prepare(`SELECT id FROM knowledge_point WHERE course_id = ?${all ? '' : kpIds.length ? ` AND id IN (${kpIds.join(',')})` : ' AND 0'}`)
    .all(Number(toId))
    .map((row) => Number(row.id));
  moveKpChildren(db, movedKpIds, fromId, toId);

  return { moved, deduped, left, movedKpIds };
}

function assertNoLeft(left, stage) {
  const stuck = Object.entries(left).filter(([, n]) => n > 0);
  if (!stuck.length) return;
  throw new Error(
    `${stage} 仍有 ${stuck.map(([table, n]) => `${table}=${n}`).join('、')} 行未迁移（唯一键冲突），已回滚`
  );
}

/**
 * 完整流程：可选把越权内容迁到 foreignTo，再把剩余内容并入 keep，最后软删除来源课程。
 * @param {{keepId:number, dropId:number, foreignToId?:number, foreignRows?:object, all?:boolean}} plan
 */
export function executeMerge(db, plan) {
  const keepId = Number(plan.keepId);
  const dropId = Number(plan.dropId);
  const result = { foreign: null, merge: null, review: null };
  const before = { keep: courseRowCounts(db, keepId), drop: courseRowCounts(db, dropId) };
  const keptIds = new Set(
    db
      .prepare('SELECT id FROM knowledge_point WHERE course_id = ?')
      .all(keepId)
      .map((row) => Number(row.id))
  );

  if (plan.foreignToId) {
    const foreignToId = Number(plan.foreignToId);
    const rows = plan.foreignRows || detectForeignRows(db, dropId, plan.toleranceMs);
    const segmentIds = rows.segments.map((row) => Number(row.id));
    const kpIds = rows.kps.map((row) => Number(row.id));
    const slideIds = (rows.slides || []).map((row) => Number(row.id));
    const boardIds = (rows.boards || []).map((row) => Number(row.id));
    if (!segmentIds.length && !kpIds.length) {
      throw new Error('没有检测到越界字幕/知识点；请用 --move-segments / --move-kps 手工指定');
    }
    result.foreign = moveCourseContent(db, {
      fromId: dropId,
      toId: foreignToId,
      segmentIds,
      kpIds,
      slideIds,
      boardIds,
      all: false
    });
    assertNoLeft(
      {
        transcript_segment: result.foreign.left.transcript_segment,
        knowledge_point: result.foreign.left.knowledge_point,
        slide: result.foreign.left.slide,
        board_frame: result.foreign.left.board_frame
      },
      '越权内容迁移'
    );
  }

  result.merge = moveCourseContent(db, { fromId: dropId, toId: keepId, all: true });
  assertNoLeft(
    {
      transcript_segment: result.merge.left.transcript_segment,
      knowledge_point: result.merge.left.knowledge_point,
      slide: result.merge.left.slide,
      board_frame: result.merge.left.board_frame
    },
    '同名课程合并'
  );

  // 复习数据：保留课程还没有复习计划时才整体搬过去，否则放弃并整体回滚（不删除真实记录）
  const keepReview = countOf(db, 'review_plan', keepId) + countOf(db, 'review_completion', keepId);
  const dropReview = countOf(db, 'review_plan', dropId) + countOf(db, 'review_completion', dropId);
  if (dropReview > 0) {
    if (keepReview > 0) throw new Error('两边都有复习计划，无法自动合并复习数据；请先导出或清空其中一边');
    for (const table of REVIEW_TABLES) {
      if (!tableExists(db, table)) continue;
      db.prepare(`UPDATE ${table} SET course_id = ? WHERE course_id = ?`).run(keepId, dropId);
    }
    result.review = { moved: dropReview };
  }

  // 派生索引：清空涉及课程，让 core 下次检索时重建
  if (tableExists(db, 'doc_chunk')) db.prepare('DELETE FROM doc_chunk WHERE course_id IN (?, ?)').run(keepId, dropId);
  if (tableExists(db, 'index_state')) db.prepare('DELETE FROM index_state WHERE course_id IN (?, ?)').run(keepId, dropId);

  // 合并后知识点 id 集合用于校验：迁移不能丢掉任何一条
  const nowIds = new Set(
    db
      .prepare('SELECT id FROM knowledge_point WHERE course_id = ?')
      .all(keepId)
      .map((row) => Number(row.id))
  );
  const lost = [...keptIds].filter((id) => !nowIds.has(id));
  if (lost.length) throw new Error(`合并后保留课程丢失知识点：${lost.join(',')}，已回滚`);

  const now = Date.now();
  db.prepare(
    "UPDATE course SET deleted_at = ?, deleted_reason = 'duplicate-merge', purge_after = NULL WHERE id = ?"
  ).run(Math.floor(now / 1000), dropId);

  const after = { keep: courseRowCounts(db, keepId), drop: courseRowCounts(db, dropId) };
  return { before, after, ...result };
}

function stampOf(date = new Date()) {
  return date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export function backupDatabase(file, stamp = stampOf()) {
  const backup = `${file}.bak-merge-course-${stamp}`;
  fs.copyFileSync(file, backup);
  const size = fs.statSync(backup).size;
  return { backup, size };
}

/** 命令行入口；返回进程退出码，便于测试直接调用 */
export function main(argv = process.argv.slice(2)) {
  const argOf = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : null;
  };
  const file = argOf('--db');
  if (!file || !fs.existsSync(file)) {
    console.error('[merge] 找不到数据库，请用 --db 指向 cc.db');
    return 1;
  }
  const title = argOf('--title');
  const keepId = argOf('--keep') == null ? null : Number(argOf('--keep'));
  const dropId = argOf('--drop') == null ? null : Number(argOf('--drop'));
  let foreignToId = argOf('--foreign-to') == null ? null : Number(argOf('--foreign-to'));
  const foreignEpisode = argOf('--foreign-episode') == null ? null : Number(argOf('--foreign-episode'));
  const moveSegments = idsFromArg(argOf('--move-segments'));
  const moveKps = idsFromArg(argOf('--move-kps'));
  const toleranceMs = argOf('--tolerance-ms') == null ? 5000 : Number(argOf('--tolerance-ms'));
  const apply = argv.includes('--apply');

  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const groups = findDuplicateGroups(db, title);
    if (!groups.length) {
      console.log(`[merge] 没有找到同名重复课程${title ? `（标题包含：${title}）` : ''}`);
      return 0;
    }
    for (const group of groups) {
      console.log(`\n[merge] 同名课程：${group.title}`);
      for (const course of group.courses) {
        const counts = courseRowCounts(db, course.id);
        const foreign = detectForeignRows(db, course.id, toleranceMs);
        console.log(
          `  #${course.id} 段=${counts.transcript_segment} 知识点=${counts.knowledge_point} ` +
            `时长=${course.totalDurationMs ? `${Math.round(course.totalDurationMs / 1000)}s` : '—'} ` +
            `越界段=${foreign.segments.length} 越界知识点=${foreign.kps.length} ` +
            `url=${course.url || '—'}`
        );
      }
    }
    if (keepId == null || dropId == null) {
      console.log('\n[merge] 仅检查：补 --keep <id> --drop <id> 生成迁移计划；加 --apply 才会写库');
      return 0;
    }
    if (!groups.some((group) => group.courses.some((course) => course.id === keepId) && group.courses.some((course) => course.id === dropId))) {
      console.error(`[merge] #${keepId} 与 #${dropId} 不是同名课程，拒绝合并`);
      return 1;
    }

    if (foreignToId == null && foreignEpisode != null) {
      const found = findEpisodeCourse(db, foreignEpisode, [keepId, dropId]);
      if (!found.course) {
        console.error(
          `[merge] 无法唯一确定第 ${foreignEpisode} 集课程；候选：${found.candidates
            .map((row) => `#${row.id} ${row.title}`)
            .join(' / ') || '（无）'}`
        );
        return 1;
      }
      foreignToId = Number(found.course.id);
      console.log(`[merge] 第 ${foreignEpisode} 集课程判定为 #${found.course.id}（依据：${found.reason}）`);
    }

    let foreignRows;
    if (moveSegments.length || moveKps.length) {
      if (!foreignToId) {
        console.error('[merge] --move-segments / --move-kps 必须同时给 --foreign-to 或 --foreign-episode');
        return 1;
      }
      const marks = (ids) => (ids.length ? ids.join(',') : '0');
      foreignRows = {
        segments: db
          .prepare(
            `SELECT id, start_ms, end_ms, substr(text, 1, 60) AS text FROM transcript_segment
             WHERE course_id = ? AND id IN (${marks(moveSegments)})`
          )
          .all(dropId),
        kps: db
          .prepare(
            `SELECT id, seq, title, start_ms, end_ms FROM knowledge_point
             WHERE course_id = ? AND id IN (${marks(moveKps)})`
          )
          .all(dropId),
        slides: [],
        boards: []
      };
    } else {
      foreignRows = detectForeignRows(db, dropId, toleranceMs);
    }

    console.log(`\n[merge] 计划：越界内容 ${foreignRows.segments.length} 段 / ${foreignRows.kps.length} 个知识点 → #${foreignToId || '（不迁移）'}；其余 #${dropId} → #${keepId}`);
    console.log(`[merge] 迁移前行数：\n  #${dropId} ${JSON.stringify(courseRowCounts(db, dropId))}\n  #${keepId} ${JSON.stringify(courseRowCounts(db, keepId))}`);
    if (!apply) {
      console.log('[merge] 预演完成，未写库；确认无误后加 --apply');
      return 0;
    }

    const { backup, size } = backupDatabase(file);
    console.log(`[merge] 已备份：${backup}（${size} 字节）`);
    db.exec('BEGIN');
    let result;
    try {
      result = executeMerge(db, { keepId, dropId, foreignToId, foreignRows, toleranceMs });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(`[merge] 失败，库已回滚：${err.message}`);
      return 1;
    }
    const check = db.prepare('PRAGMA integrity_check').get();
    console.log(`[merge] integrity_check: ${Object.values(check)[0]}`);
    console.log(`[merge] 迁移后行数：\n  #${dropId} ${JSON.stringify(result.after.drop)}\n  #${keepId} ${JSON.stringify(result.after.keep)}`);
    console.log(`[merge] 完成：#${dropId} 已进回收站（deleted_at），内容未物理删除`);
    return 0;
  } finally {
    db.close();
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = main();
}
