/**
 * 数据访问层：课程、会话、课件页、知识点、任务与覆盖区间。
 * 所有写操作都经这里，cc-core 单写者；Electron 只能通过 RPC 读取。
 */
import crypto from 'node:crypto';
import { mergeIntervals } from './coverage.mjs';

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 分 P 列表是采集端原样透传的展示数据；坏 JSON 不能阻断课程读取。 */
function parsePages(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 单个 JSON 字段（内容包围盒等）；坏数据按 null 处理 */
function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function createStore({ db, log = () => {} }) {
  const q = {
    courseByFp: db.prepare('SELECT * FROM course WHERE fingerprint = ?'),
    courseById: db.prepare('SELECT * FROM course WHERE id = ?'),
    /** 系列身份：同 canonical key 可能对应多条课程（历史合并 / 冲突另建） */
    coursesByCanonical: db.prepare(
      'SELECT * FROM course WHERE canonical_key = ? ORDER BY last_seen_at DESC, id DESC LIMIT 20'
    ),
    setCourseIdentity: db.prepare(`
      UPDATE course SET canonical_key = ?, course_identity = ?, series_key = ?, episode_no = ?,
             media_kind = ?, identity_confidence = ?, identity_source = ?, identity_conflict = ?
      WHERE id = ?
    `),
    insCourseIdentity: db.prepare(`
      INSERT INTO course_identity (canonical_key, course_id, layer, confidence, episode_no, bvid, aid, cid,
                                   season_id, duration_bucket, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_key, course_id) DO UPDATE SET
        layer = excluded.layer,
        confidence = excluded.confidence,
        episode_no = excluded.episode_no,
        last_seen_at = excluded.last_seen_at
    `),
    insCourse: db.prepare(`
      INSERT INTO course (fingerprint, platform, title, up_name, zone, url, total_duration_ms,
                          auto_policy, suppress_until, scene_confidence, scene_reason, source,
                          season_id, season_title, pages_json,
                          created_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ask', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updCourse: db.prepare(`
      UPDATE course SET title = ?, up_name = ?, zone = ?, url = ?, total_duration_ms = ?,
             scene_confidence = ?, scene_reason = ?,
             season_id = COALESCE(?, season_id),
             season_title = COALESCE(?, season_title),
             pages_json = COALESCE(?, pages_json),
             source = CASE WHEN ? = 'manual' THEN 'manual' ELSE source END,
             last_seen_at = ?
      WHERE id = ?
    `),
    updPolicy: db.prepare('UPDATE course SET auto_policy = ?, suppress_until = ?, last_seen_at = ? WHERE id = ?'),
    reviveCourse: db.prepare(
      'UPDATE course SET deleted_at = NULL, deleted_reason = NULL, purge_after = NULL, deleted_batch = NULL WHERE id = ?'
    ),
    updCourseDuration: db.prepare('UPDATE course SET total_duration_ms = ? WHERE id = ?'),
    recentDesktop: db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM session s WHERE s.course_id = c.id) AS sessions,
        (SELECT COUNT(*) FROM transcript_segment t WHERE t.course_id = c.id) AS segments,
        (SELECT COALESCE(SUM(LENGTH(t.text)), 0) FROM transcript_segment t WHERE t.course_id = c.id) AS chars,
        (SELECT COUNT(*) FROM knowledge_point k WHERE k.course_id = c.id AND k.state = 'active') AS kps,
        (SELECT COUNT(*) FROM slide sl WHERE sl.course_id = c.id) AS slides
      FROM course c
      WHERE c.platform = 'bilibili_desktop' AND c.deleted_at IS NULL
      ORDER BY c.last_seen_at DESC, c.id DESC
      LIMIT ?
    `),
    recentDesktopTotal: db.prepare(
      "SELECT COUNT(*) AS n FROM course WHERE platform = 'bilibili_desktop' AND deleted_at IS NULL"
    ),

    insSession: db.prepare(`
      INSERT INTO session (course_id, tab_id, started_at, mode, slide_enabled, source)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    closeSessions: db.prepare(`
      UPDATE session SET ended_at = ?, end_reason = ? WHERE course_id = ? AND ended_at IS NULL
    `),
    endSession: db.prepare('UPDATE session SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL'),
    sessionById: db.prepare('SELECT * FROM session WHERE id = ?'),
    openSession: db.prepare('SELECT * FROM session WHERE course_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1'),

    slides: db.prepare('SELECT * FROM slide WHERE course_id = ? ORDER BY page_no'),
    slidesOfSession: db.prepare('SELECT * FROM slide WHERE course_id = ? AND session_id IS ? ORDER BY page_no'),
    slidePages: db.prepare("SELECT * FROM slide WHERE course_id = ? AND page_type = 'slide' ORDER BY page_no"),
    maxPage: db.prepare('SELECT COALESCE(MAX(page_no), 0) AS page FROM slide WHERE course_id = ?'),
    slideByKey: db.prepare('SELECT * FROM slide WHERE course_id = ? AND page_key = ? LIMIT 1'),
    slideByNo: db.prepare('SELECT * FROM slide WHERE course_id = ? AND page_no = ? LIMIT 1'),
    slideById: db.prepare('SELECT * FROM slide WHERE id = ?'),
    /** 知识点配图：优先取覆盖该时间点的课件页，其次取最近一页（供 p2 传 slideId） */
    slideCovering: db.prepare(`
      SELECT * FROM slide
      WHERE course_id = ? AND page_type = 'slide' AND first_ms <= ? AND last_ms >= ?
      ORDER BY first_ms DESC LIMIT 1
    `),
    slideNearest: db.prepare(`
      SELECT * FROM slide
      WHERE course_id = ? AND page_type = 'slide'
      ORDER BY ABS(first_ms - ?) ASC LIMIT 1
    `),
    insSlide: db.prepare(`
      INSERT INTO slide (course_id, session_id, page_no, first_ms, last_ms, seen_count, phash, image_path,
                         width, height, quality_note, page_type, page_key, title_text, ink_score,
                         laplacian, unique_colors, dominant_ratio, content_bbox_json, edge_count, quality_reason,
                         created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updSlideImage: db.prepare(`
      UPDATE slide SET image_path = ?, width = ?, height = ?, phash = ?, ink_score = ?,
             last_ms = ?, seen_count = seen_count + 1,
             laplacian = COALESCE(?, laplacian),
             unique_colors = COALESCE(?, unique_colors),
             dominant_ratio = COALESCE(?, dominant_ratio),
             content_bbox_json = COALESCE(?, content_bbox_json),
             edge_count = COALESCE(?, edge_count),
             quality_reason = COALESCE(?, quality_reason)
      WHERE id = ?
    `),
    touchSlide: db.prepare('UPDATE slide SET last_ms = ?, seen_count = seen_count + 1 WHERE id = ?'),

    boardsOf: db.prepare('SELECT * FROM board_frame WHERE course_id = ? ORDER BY segment_no'),
    boardBySeg: db.prepare('SELECT * FROM board_frame WHERE course_id = ? AND segment_no = ? LIMIT 1'),
    insBoard: db.prepare(`
      INSERT INTO board_frame (course_id, segment_no, first_ms, last_ms, image_path, width, height,
                               ink_score, ocr_text, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(course_id, segment_no) DO UPDATE SET
        last_ms = excluded.last_ms, image_path = excluded.image_path, width = excluded.width,
        height = excluded.height, ink_score = excluded.ink_score, ocr_text = COALESCE(excluded.ocr_text, board_frame.ocr_text),
        updated_at = excluded.updated_at
    `),

    insBlock: db.prepare(`
      INSERT INTO ingest_block (course_id, session_id, kind, block_key, content_hash, state, detail, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(course_id, kind, block_key) DO UPDATE SET
        state = excluded.state, detail = excluded.detail, content_hash = excluded.content_hash,
        updated_at = excluded.updated_at
    `),
    insDedupe: db.prepare(`
      INSERT INTO dedupe_entry (course_id, kind, hash, ref_id, first_seen_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(course_id, kind, hash) DO UPDATE SET ref_id = excluded.ref_id
    `),
    findDedupe: db.prepare('SELECT ref_id FROM dedupe_entry WHERE course_id = ? AND kind = ? AND hash = ?'),

    insTranscript: db.prepare(`
      INSERT OR IGNORE INTO transcript_segment
        (course_id, session_id, start_ms, end_ms, text, source, lang, confidence,
         block_key, content_hash, discontinuity, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `),
    // 整段重拉字幕时先清掉同一时间范围内旧的官方字幕，避免清洗规则变化后留下两份文本
    delTranscriptRange: db.prepare(`
      DELETE FROM transcript_segment
      WHERE course_id = ? AND source IN ('official_sub','ai_sub')
        AND start_ms >= ? AND start_ms <= ?
    `),
    delTranscriptBeyond: db.prepare(`
      DELETE FROM transcript_segment
      WHERE course_id = ? AND source IN ('official_sub','ai_sub') AND start_ms > ?
    `),
    // 字幕重拉后，覆盖范围内的旧“自动”知识点标记为过期；用户速记（manual）永不作废
    supersedeKps: db.prepare(`
      UPDATE knowledge_point SET state = 'superseded', updated_at = ?
      WHERE course_id = ? AND state = 'active' AND origin = 'auto'
        AND start_ms <= ? AND end_ms >= ?
    `),
    transcriptRangeSignature: db.prepare(`
      SELECT start_ms, text FROM transcript_segment
      WHERE course_id = ? AND source IN ('official_sub','ai_sub')
        AND start_ms >= ? AND start_ms <= ?
      ORDER BY start_ms, text
    `),
    kpByHash: db.prepare('SELECT * FROM knowledge_point WHERE course_id = ? AND content_hash = ? ORDER BY id DESC LIMIT 1'),
    transcriptStats: db.prepare(`
      SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(text)), 0) AS chars,
             COALESCE(MIN(start_ms), 0) AS min_start, COALESCE(MAX(end_ms), 0) AS max_end,
             COALESCE(SUM(end_ms - start_ms), 0) AS dur
      FROM transcript_segment WHERE course_id = ?
    `),
    transcriptLangs: db.prepare(`
      SELECT lang, COUNT(*) AS n FROM transcript_segment WHERE course_id = ? GROUP BY lang
    `),
    transcriptRange: db.prepare(`
      SELECT id, start_ms, end_ms, text, source, lang FROM transcript_segment
      WHERE course_id = ? AND start_ms >= ? AND start_ms <= ?
      ORDER BY start_ms LIMIT ?
    `),
    transcriptAll: db.prepare(`
      SELECT id, start_ms, end_ms, text, source, lang FROM transcript_segment
      WHERE course_id = ? ORDER BY start_ms
    `),

    insCitation: db.prepare('INSERT OR IGNORE INTO kp_citation (kp_id, segment_id) VALUES (?, ?)'),

    /* ---- 知识点深度讲解（kp_note / kp_relation，v18） ---- */
    kpNoteByKp: db.prepare('SELECT * FROM kp_note WHERE kp_id = ? AND template = ?'),
    kpNotesOf: db.prepare('SELECT * FROM kp_note WHERE course_id = ? AND template = ? ORDER BY kp_id'),
    insKpNote: db.prepare(`
      INSERT INTO kp_note (course_id, kp_id, template, prompt_version, explanation, example_text, example_kind,
                           pitfalls_json, links_json, evidence_json, source_hash, state, model,
                           prompt_tokens, completion_tokens, cost_cny, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kp_id, template) DO UPDATE SET
        course_id = excluded.course_id,
        prompt_version = excluded.prompt_version,
        explanation = excluded.explanation,
        example_text = excluded.example_text,
        example_kind = excluded.example_kind,
        pitfalls_json = excluded.pitfalls_json,
        links_json = excluded.links_json,
        evidence_json = excluded.evidence_json,
        source_hash = excluded.source_hash,
        state = excluded.state,
        model = excluded.model,
        prompt_tokens = excluded.prompt_tokens,
        completion_tokens = excluded.completion_tokens,
        cost_cny = excluded.cost_cny,
        updated_at = excluded.updated_at
    `),
    kpNoteStats: db.prepare(`
      SELECT template, state, COUNT(*) AS n, COALESCE(SUM(cost_cny), 0) AS cost
      FROM kp_note WHERE course_id = ? GROUP BY template, state
    `),
    delKpNotes: db.prepare('DELETE FROM kp_note WHERE course_id = ?'),
    kpRelationsOf: db.prepare(`
      SELECT * FROM kp_relation WHERE course_id = ? ORDER BY from_kp_id, id
    `),
    delKpRelationsFrom: db.prepare('DELETE FROM kp_relation WHERE from_kp_id = ?'),
    insKpRelation: db.prepare(`
      INSERT OR IGNORE INTO kp_relation (course_id, from_kp_id, to_kp_id, kind, reason, confidence, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),

    kpRecent: db.prepare(`
      SELECT * FROM knowledge_point WHERE course_id = ? AND state = 'active'
      ORDER BY start_ms DESC LIMIT ?
    `),

    insUsage: db.prepare(`
      INSERT OR IGNORE INTO usage_event
        (ts, course_id, session_id, kind, model, prompt_tokens, cached_tokens, completion_tokens,
         cost_cny, price_version, estimated, request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    usageByDayModel: db.prepare(`
      SELECT date(ts, 'unixepoch', 'localtime') AS day, model,
             SUM(prompt_tokens) AS prompt, SUM(cached_tokens) AS cached,
             SUM(completion_tokens) AS completion, SUM(cost_cny) AS cost,
             SUM(estimated) AS estimated, COUNT(*) AS n
      FROM usage_event WHERE ts >= ? AND ts < ?
      GROUP BY day, model ORDER BY day DESC, cost DESC
    `),
    usageByCourse: db.prepare(`
      SELECT u.course_id AS course_id, c.title AS title,
             SUM(u.prompt_tokens + u.completion_tokens) AS tokens,
             SUM(u.cost_cny) AS cost, COUNT(*) AS n
      FROM usage_event u LEFT JOIN course c ON c.id = u.course_id AND c.deleted_at IS NULL
      WHERE u.ts >= ? AND u.ts < ? AND (u.course_id IS NULL OR c.id IS NOT NULL)
      GROUP BY u.course_id ORDER BY cost DESC
    `),
    usageTotal: db.prepare(`
      SELECT COUNT(*) AS n, COALESCE(SUM(prompt_tokens), 0) AS prompt,
             COALESCE(SUM(cached_tokens), 0) AS cached, COALESCE(SUM(completion_tokens), 0) AS completion,
             COALESCE(SUM(cost_cny), 0) AS cost, COALESCE(SUM(estimated), 0) AS estimated
      FROM usage_event WHERE ts >= ? AND ts < ?
    `),

    threadOfCourse: db.prepare(`
      SELECT t.*, (SELECT title FROM course c WHERE c.id = t.course_id) AS course_title
      FROM chat_thread t WHERE t.course_id = ? AND COALESCE(t.kind, 'normal') = 'normal'
      ORDER BY t.id DESC LIMIT 1
    `),
    threadById: db.prepare(`
      SELECT t.*, (SELECT title FROM course c WHERE c.id = t.course_id) AS course_title
      FROM chat_thread t WHERE t.id = ?
    `),
    threadsAll: db.prepare(`
      SELECT t.*,
             (SELECT title FROM course c WHERE c.id = t.course_id) AS course_title,
             (SELECT m.content FROM chat_message m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview,
             (SELECT m.content FROM chat_message m WHERE m.thread_id = t.id AND m.role = 'user' ORDER BY m.id ASC LIMIT 1) AS first_user,
             (SELECT COUNT(*) FROM chat_message m WHERE m.thread_id = t.id) AS message_count
      FROM chat_thread t
      WHERE COALESCE(t.kind, 'normal') = 'normal'
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT ?
    `),
    threadsSearch: db.prepare(`
      SELECT t.*,
             (SELECT title FROM course c WHERE c.id = t.course_id) AS course_title,
             (SELECT m.content FROM chat_message m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS preview,
             (SELECT m.content FROM chat_message m WHERE m.thread_id = t.id AND m.role = 'user' ORDER BY m.id ASC LIMIT 1) AS first_user,
             (SELECT COUNT(*) FROM chat_message m WHERE m.thread_id = t.id) AS message_count
      FROM chat_thread t
      WHERE COALESCE(t.kind, 'normal') = 'normal'
        AND (t.title LIKE ? OR EXISTS (
          SELECT 1 FROM chat_message m WHERE m.thread_id = t.id AND m.content LIKE ?
        ))
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT ?
    `),
    insThread: db.prepare('INSERT INTO chat_thread (course_id, title, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'),
    touchThread: db.prepare('UPDATE chat_thread SET updated_at = ? WHERE id = ?'),
    renameThread: db.prepare('UPDATE chat_thread SET title = ?, updated_at = ? WHERE id = ?'),
    deleteThread: db.prepare('DELETE FROM chat_thread WHERE id = ?'),
    setThreadContextOff: db.prepare('UPDATE chat_thread SET context_off = ?, updated_at = ? WHERE id = ?'),
    insMessage: db.prepare(`
      INSERT INTO chat_message (thread_id, role, content, anchor_ms, refs_json, model,
                                tokens_in, tokens_out, request_id, images_json, latency_ms, prompt_version,
                                time_reliable, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    messagesOf: db.prepare(`
      SELECT * FROM chat_message WHERE thread_id = ? ORDER BY id DESC LIMIT ?
    `),
    messageById: db.prepare('SELECT * FROM chat_message WHERE id = ?'),
    lastUserMessage: db.prepare(`
      SELECT * FROM chat_message WHERE thread_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1
    `),
    deleteAssistantAfter: db.prepare(`
      DELETE FROM chat_message WHERE thread_id = ? AND id > ? AND role = 'assistant'
    `),
    insChatImage: db.prepare(`
      INSERT INTO chat_image (path, name, mime, bytes, ocr_text, ocr_chars, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    chatImageById: db.prepare('SELECT * FROM chat_image WHERE id = ?'),

    insKp: db.prepare(`
      INSERT INTO knowledge_point (course_id, seq, title, summary, points_json, start_ms, end_ms,
        slide_id, related_kp_id, code_text, tags_json, origin, state, content_hash,
        note_kind, pinned, source_kind, source_ref, source_label, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insSpan: db.prepare(`
      INSERT INTO kp_span (kp_id, start_ms, end_ms, ord, source, created_at) VALUES (?, ?, ?, ?, ?, ?)
    `),
    spansOf: db.prepare('SELECT * FROM kp_span WHERE kp_id = ? ORDER BY ord'),
    kpsOf: db.prepare('SELECT * FROM knowledge_point WHERE course_id = ? ORDER BY seq'),
    notesOf: db.prepare(`
      SELECT * FROM knowledge_point
      WHERE course_id = ? AND origin = 'manual' AND state != 'deleted'
      ORDER BY pinned DESC, start_ms DESC, id DESC
    `),
    noteById: db.prepare('SELECT * FROM knowledge_point WHERE id = ?'),
    updateNoteRow: db.prepare(`
      UPDATE knowledge_point SET title = ?, summary = ?, points_json = ?, note_kind = ?,
        pinned = ?, content_hash = ?, updated_at = ?
      WHERE id = ? AND origin = 'manual'
    `),
    setNoteState: db.prepare('UPDATE knowledge_point SET state = ?, updated_at = ? WHERE id = ? AND origin = \'manual\''),
    clearNotes: db.prepare(`
      UPDATE knowledge_point SET state = 'deleted', updated_at = ?
      WHERE course_id = ? AND origin = 'manual' AND state = 'active'
    `),

    activeJob: db.prepare(`
      SELECT * FROM job WHERE course_id = ? AND type = ?
        AND state IN ('queued','running','paused','merging','generating')
      ORDER BY id DESC LIMIT 1
    `),
    insJob: db.prepare(`
      INSERT INTO job (course_id, type, state, progress, checkpoint_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    updateJob: db.prepare('UPDATE job SET state = ?, progress = ?, checkpoint_json = ?, last_error = ?, updated_at = ? WHERE id = ?'),
    jobById: db.prepare('SELECT * FROM job WHERE id = ?'),
    jobsOf: db.prepare('SELECT * FROM job WHERE course_id = ? ORDER BY id DESC'),
    recoverJobs: db.prepare(`
      UPDATE job SET state = 'paused', last_error = 'process_restart', updated_at = ?
      WHERE state IN ('running','merging','generating')
    `),
    recoverItems: db.prepare(`
      UPDATE job_item SET state = 'new', attempts = attempts + 1, updated_at = ? WHERE state = 'doing'
    `),
    upsertItem: db.prepare(`
      INSERT INTO job_item (job_id, item_key, state, attempts, error, updated_at)
      VALUES (?, ?, ?, 0, ?, ?)
      ON CONFLICT(job_id, item_key) DO UPDATE SET
        state = excluded.state, error = excluded.error,
        attempts = CASE WHEN excluded.state = 'doing' THEN job_item.attempts + 1 ELSE job_item.attempts END,
        updated_at = excluded.updated_at
    `),
    itemsOf: db.prepare('SELECT * FROM job_item WHERE job_id = ? ORDER BY id'),
    pendingItems: db.prepare(`
      SELECT * FROM job_item WHERE job_id = ? AND state IN ('new','failed') ORDER BY id LIMIT ?
    `),
    itemCounts: db.prepare('SELECT state, COUNT(*) AS n FROM job_item WHERE job_id = ? GROUP BY state'),

    insSceneCache: db.prepare(`
      INSERT INTO scene_cache (fingerprint, is_course, confidence, reason, model, decided_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(fingerprint) DO UPDATE SET
        is_course = excluded.is_course, confidence = excluded.confidence, reason = excluded.reason,
        model = excluded.model, decided_at = excluded.decided_at
    `),
    sceneCache: db.prepare('SELECT * FROM scene_cache WHERE fingerprint = ?')
  };

  function rowToCourse(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      fingerprint: row.fingerprint,
      platform: row.platform,
      title: row.title,
      upName: row.up_name,
      zone: row.zone,
      url: row.url,
      totalDurationMs: row.total_duration_ms == null ? null : Number(row.total_duration_ms),
      seriesId: row.series_id == null ? null : Number(row.series_id),
      seriesOrder: row.series_order == null ? null : Number(row.series_order),
      seasonId: row.season_id || null,
      seasonTitle: row.season_title || null,
      pages: parsePages(row.pages_json),
      autoPolicy: row.auto_policy,
      suppressUntil: row.suppress_until == null ? null : Number(row.suppress_until) * 1000,
      sceneConfidence: row.scene_confidence == null ? null : Number(row.scene_confidence),
      sceneReason: row.scene_reason,
      source: row.source || 'auto',
      deletedAt: row.deleted_at == null ? null : Number(row.deleted_at) * 1000,
      canonicalKey: row.canonical_key || null,
      courseIdentity: row.course_identity || 'unknown',
      seriesKey: row.series_key || null,
      episodeNo: row.episode_no == null ? null : Number(row.episode_no),
      mediaKind: row.media_kind || null,
      identityConfidence: row.identity_confidence == null ? null : Number(row.identity_confidence),
      identitySource: row.identity_source || null,
      identityConflict: Boolean(row.identity_conflict),
      mixedSuspected: Boolean(row.mixed_suspected),
      rev: Number(row.rev || 0),
      createdAt: Number(row.created_at) * 1000,
      lastSeenAt: Number(row.last_seen_at) * 1000
    };
  }

  function rowToSlide(row) {
    return {
      id: Number(row.id),
      courseId: Number(row.course_id),
      sessionId: row.session_id == null ? null : Number(row.session_id),
      pageNo: Number(row.page_no),
      firstMs: Number(row.first_ms),
      lastMs: Number(row.last_ms),
      seenCount: Number(row.seen_count),
      phash: row.phash,
      imagePath: row.image_path,
      width: row.width == null ? null : Number(row.width),
      height: row.height == null ? null : Number(row.height),
      qualityNote: row.quality_note,
      qualityReason: row.quality_reason || null,
      pageType: row.page_type || 'slide',
      pageKey: row.page_key || null,
      titleText: row.title_text || null,
      inkScore: row.ink_score == null ? null : Number(row.ink_score),
      quality: {
        laplacian: row.laplacian == null ? null : Number(row.laplacian),
        uniqueColors: row.unique_colors == null ? null : Number(row.unique_colors),
        dominantRatio: row.dominant_ratio == null ? null : Number(row.dominant_ratio),
        edgeCount: row.edge_count == null ? null : Number(row.edge_count),
        contentBbox: parseJson(row.content_bbox_json)
      },
      createdAt: row.created_at == null ? null : Number(row.created_at)
    };
  }

  function rowToBoard(row) {
    return {
      id: Number(row.id),
      courseId: Number(row.course_id),
      segmentNo: Number(row.segment_no),
      firstMs: Number(row.first_ms),
      lastMs: Number(row.last_ms),
      imagePath: row.image_path,
      width: row.width == null ? null : Number(row.width),
      height: row.height == null ? null : Number(row.height),
      inkScore: row.ink_score == null ? null : Number(row.ink_score),
      ocrText: row.ocr_text || null,
      createdAt: row.created_at == null ? null : Number(row.created_at)
    };
  }

  function upsertCourse(input) {
    const ts = nowSec();
    const existing = q.courseByFp.get(input.fingerprint);
    if (existing) {
      // 重新采集同一门课时，如果它之前被软删除，视为恢复，而不是留下不可见的幽灵行
      if (existing.deleted_at != null) q.reviveCourse.run(existing.id);
      // B 站广告/预加载 video 元素可能上报更短的时长，课程时长只增不减，避免误判成完整视频
      const prevMs = Number(existing.total_duration_ms || 0);
      const nextMs = input.totalDurationMs == null ? prevMs : Math.max(prevMs, Number(input.totalDurationMs) || 0);
      q.updCourse.run(
        input.title || existing.title,
        input.upName ?? existing.up_name,
        input.zone ?? existing.zone,
        input.url || existing.url,
        nextMs,
        input.sceneConfidence ?? existing.scene_confidence,
        input.sceneReason ?? existing.scene_reason,
        input.seasonId ?? null,
        input.seasonTitle ?? null,
        input.pages?.length ? JSON.stringify(input.pages) : null,
        input.source || 'auto',
        ts,
        existing.id
      );
      return rowToCourse(q.courseById.get(existing.id));
    }
    const res = q.insCourse.run(
      input.fingerprint,
      input.platform || 'bilibili',
      input.title || '未命名课程',
      input.upName || null,
      input.zone || null,
      input.url || '',
      input.totalDurationMs ?? null,
      input.sceneConfidence ?? null,
      input.sceneReason ?? null,
      input.source || 'auto',
      input.seasonId || null,
      input.seasonTitle || null,
      input.pages?.length ? JSON.stringify(input.pages) : null,
      ts,
      ts
    );
    return rowToCourse(q.courseById.get(Number(res.lastInsertRowid)));
  }

  function getCourse(fingerprint) {
    return rowToCourse(q.courseByFp.get(fingerprint));
  }

  function getCourseById(id) {
    return rowToCourse(q.courseById.get(id));
  }

  /* ---------------- 系列身份（v15） ---------------- */

  /** 同 canonical key 的课程，最近的在前；用于判断复用还是另建 */
  function coursesByCanonical(canonicalKey) {
    if (!canonicalKey) return [];
    return q.coursesByCanonical.all(canonicalKey).map(rowToCourse);
  }

  /**
   * 写课程身份解释字段。identity 来自 services/core/src/identity.mjs 的 resolveIdentity。
   * 历史课程（backfill）也走这里，避免两套写入口。
   */
  function setCourseIdentity(courseId, identity = {}, { conflict = false, source = 'capture' } = {}) {
    if (!identity.canonicalKey) return getCourseById(courseId);
    const ts = nowSec();
    q.setCourseIdentity.run(
      identity.canonicalKey,
      identity.layer || 'unknown',
      identity.titleKey || null,
      identity.episodeNo == null ? null : identity.episodeNo,
      identity.mediaKind || null,
      identity.confidence == null ? null : identity.confidence,
      source,
      conflict ? 1 : 0,
      courseId
    );
    q.insCourseIdentity.run(
      identity.canonicalKey,
      courseId,
      identity.layer || 'title',
      identity.confidence == null ? 0 : identity.confidence,
      identity.episodeNo == null ? null : identity.episodeNo,
      identity.bvid || null,
      identity.aid == null ? null : identity.aid,
      identity.cid == null ? null : identity.cid,
      identity.seasonId || null,
      identity.durationBucket == null ? null : identity.durationBucket,
      ts,
      ts
    );
    return getCourseById(courseId);
  }

  /** 最近采集过的桌面视频：只查最近 N 条，不删除任何历史数据 */
  function recentDesktopCourses(limit = 5) {
    const cap = Math.max(1, Math.min(50, Number(limit) || 5));
    return q.recentDesktop.all(cap).map((row) => ({
      ...rowToCourse(row),
      sessions: Number(row.sessions || 0),
      segments: Number(row.segments || 0),
      chars: Number(row.chars || 0),
      kps: Number(row.kps || 0),
      slides: Number(row.slides || 0)
    }));
  }

  function recentDesktopTotal() {
    return Number(q.recentDesktopTotal.get()?.n || 0);
  }

  /** 播放器读数回写总时长：只增不减，避免广告/预告片把课程时长改小 */
  function setCourseDuration(courseId, totalMs) {
    const id = Number(courseId);
    const course = getCourseById(id);
    const next = Math.max(0, Math.round(Number(totalMs) || 0));
    if (!course || !next) return course;
    if (next <= Number(course.totalDurationMs || 0)) return course;
    q.updCourseDuration.run(next, id);
    return getCourseById(id);
  }

  function setCoursePolicy(courseId, { autoPolicy, suppressUntil = null }) {
    q.updPolicy.run(autoPolicy, suppressUntil == null ? null : Math.floor(suppressUntil / 1000), nowSec(), courseId);
    return rowToCourse(q.courseById.get(courseId));
  }

  function beginSession({ courseId, tabId = null, mode = 'text_only', slideEnabled = 1, source = 'auto' }) {
    const ts = nowSec();
    q.closeSessions.run(ts, 'replaced', courseId);
    const res = q.insSession.run(courseId, tabId, ts, mode, slideEnabled ? 1 : 0, source);
    return Number(res.lastInsertRowid);
  }

  function endSession(sessionId, reason = 'user') {
    if (!sessionId) return false;
    const res = q.endSession.run(nowSec(), reason, sessionId);
    return Number(res.changes) > 0;
  }

  function getSession(sessionId) {
    const row = q.sessionById.get(sessionId);
    if (!row) return null;
    return {
      id: Number(row.id),
      courseId: Number(row.course_id),
      tabId: row.tab_id == null ? null : Number(row.tab_id),
      startedAt: Number(row.started_at) * 1000,
      endedAt: row.ended_at == null ? null : Number(row.ended_at) * 1000,
      mode: row.mode,
      slideEnabled: Boolean(row.slide_enabled),
      source: row.source || 'auto',
      endReason: row.end_reason
    };
  }

  function openSessionOf(courseId) {
    const row = q.openSession.get(courseId);
    return row ? getSession(Number(row.id)) : null;
  }

  function listSlides(courseId) {
    return q.slides.all(courseId).map(rowToSlide);
  }

  /** 组卷只取课件页；板书帧走 listBoardFrames。
   *  0.4.9 起新采集的页带 page_key：一旦出现新页，旧版（page_key 为空）的膨胀页自动让位，
   *  避免重采后新旧两套页重复组卷；尚未重采的课程仍沿用旧页，不丢已有产物。 */
  function listSlidePages(courseId) {
    const fresh = q.slidePages.all(courseId).filter((row) => row.page_key);
    if (fresh.length) return fresh.map(rowToSlide);
    return q.slidePages.all(courseId).map(rowToSlide);
  }

  function findSlideByPageKey(courseId, pageKey) {
    if (!pageKey) return null;
    const row = q.slideByKey.get(courseId, pageKey);
    return row ? rowToSlide(row) : null;
  }

  /**
   * 同课程内找相似页。传 sessionId 时只在本会话内比较：
   * 跨会话（新一集）的相似页必须算新页，不能被上一集吞掉。
   */
  function findSimilarSlideRaw(courseId, phash, maxDistance, hamming, sessionId = null) {
    const rows = q.slidesOfSession.all(courseId, sessionId == null ? null : Number(sessionId));
    for (const row of rows) {
      if (hamming(row.phash, phash) <= maxDistance) return rowToSlide(row);
    }
    return null;
  }

  function addSlide({
    courseId,
    sessionId = null,
    firstMs,
    lastMs,
    phash,
    imagePath,
    width,
    height,
    qualityNote = 'ok',
    pageType = 'slide',
    pageKey = null,
    titleText = null,
    inkScore = null,
    quality = null
  }) {
    const page = Number(q.maxPage.get(courseId).page) + 1;
    const metrics = quality || {};
    const res = q.insSlide.run(
      courseId,
      sessionId,
      page,
      Math.round(firstMs),
      Math.round(lastMs),
      phash,
      imagePath,
      width,
      height,
      qualityNote,
      pageType,
      pageKey,
      titleText,
      inkScore,
      metrics.laplacian == null ? null : Number(metrics.laplacian),
      metrics.uniqueColors == null ? null : Number(metrics.uniqueColors),
      metrics.dominantRatio == null ? null : Number(metrics.dominantRatio),
      metrics.contentBbox == null ? null : JSON.stringify(metrics.contentBbox),
      metrics.edgeCount == null ? null : Number(metrics.edgeCount),
      metrics.reason || null,
      nowSec()
    );
    return { ...rowToSlide({ ...q.slides.all(courseId).find((s) => Number(s.id) === Number(res.lastInsertRowid)) }) };
  }

  /** 同页出现更完整的一帧：覆盖图片路径，保留页号；画质指标随新图一起更新 */
  function updateSlideImage(id, { imagePath, width, height, phash = null, inkScore = null, lastMs = null, quality = null }) {
    const metrics = quality || {};
    q.updSlideImage.run(
      imagePath,
      width,
      height,
      phash,
      inkScore,
      lastMs == null ? null : Math.round(lastMs),
      metrics.laplacian == null ? null : Number(metrics.laplacian),
      metrics.uniqueColors == null ? null : Number(metrics.uniqueColors),
      metrics.dominantRatio == null ? null : Number(metrics.dominantRatio),
      metrics.contentBbox == null ? null : JSON.stringify(metrics.contentBbox),
      metrics.edgeCount == null ? null : Number(metrics.edgeCount),
      metrics.reason || null,
      id
    );
    const row = q.slideById.get(id);
    return row ? rowToSlide(row) : null;
  }

  /**
   * 知识点配帧：返回覆盖该视频时间点的课件页；没有正好覆盖的就取最近一页（2 分钟内）。
   * 只用于把 knowledge_point.slide_id 真正连上，不改组卷口径。
   */
  function slideAt(courseId, ms, { toleranceMs = 120000 } = {}) {
    const at = Math.max(0, Math.round(Number(ms) || 0));
    const covering = q.slideCovering.get(courseId, at, at);
    if (covering) return rowToSlide(covering);
    const nearest = q.slideNearest.get(courseId, at);
    if (!nearest) return null;
    if (Math.abs(Number(nearest.first_ms) - at) > toleranceMs) return null;
    return rowToSlide(nearest);
  }

  function getSlideByNo(courseId, pageNo) {
    const row = q.slideByNo.get(courseId, pageNo);
    return row ? rowToSlide(row) : null;
  }

  function listBoardFrames(courseId) {
    return q.boardsOf.all(courseId).map(rowToBoard);
  }

  function upsertBoardFrame({ courseId, segmentNo, firstMs, lastMs, imagePath, width, height, inkScore = null, ocrText = null }) {
    q.insBoard.run(
      courseId,
      segmentNo,
      Math.round(firstMs),
      Math.round(lastMs),
      imagePath,
      width,
      height,
      inkScore,
      ocrText,
      nowSec(),
      nowSec()
    );
    const row = q.boardBySeg.get(courseId, segmentNo);
    return row ? rowToBoard(row) : null;
  }

  function touchSlide(id, lastMs) {
    q.touchSlide.run(Math.round(lastMs), id);
  }

  function recordBlock({ courseId, sessionId = null, kind, blockKey, contentHash = null, state, detail = null }) {
    q.insBlock.run(courseId, sessionId, kind, blockKey, contentHash, state, detail, nowSec());
  }

  function recordDedupe({ courseId, kind, hash, refId = null }) {
    q.insDedupe.run(courseId, kind, hash, refId, nowSec());
  }

  /** 知识点：一主区间 + 额外 spans；related_kp_id 用于手记关联自动知识点 */
  function addKnowledgePoint({
    courseId,
    seq,
    title,
    summary = null,
    points = [],
    spans,
    slideId = null,
    relatedKpId = null,
    codeText = null,
    tags = [],
    origin = 'auto',
    contentHash,
    state = 'active',
    noteKind = 'key',
    pinned = 0,
    sourceKind = 'manual',
    sourceRef = null,
    sourceLabel = null
  }) {
    const list = mergeIntervals(spans || []);
    if (!list.length) throw new Error('addKnowledgePoint: 至少需要一段跨度');
    const ts = nowSec();
    const res = q.insKp.run(
      courseId,
      seq,
      title,
      summary,
      JSON.stringify(points),
      list[0][0],
      list[list.length - 1][1],
      slideId,
      relatedKpId,
      codeText,
      JSON.stringify(tags),
      origin,
      contentHash,
      noteKind,
      pinned ? 1 : 0,
      sourceKind,
      sourceRef,
      sourceLabel,
      ts,
      ts
    );
    const kpId = Number(res.lastInsertRowid);
    list.forEach(([start, end], ord) => {
      q.insSpan.run(kpId, start, end, ord, ord === 0 ? 'cut' : 'revisit', ts);
    });
    return getKnowledgePoint(kpId);
  }

  const kpById = db.prepare('SELECT * FROM knowledge_point WHERE id = ?');

  function getKnowledgePoint(kpId) {
    const kp = kpById.get(kpId);
    if (!kp) return null;
    return {
      id: Number(kp.id),
      courseId: Number(kp.course_id),
      seq: Number(kp.seq),
      title: kp.title,
      summary: kp.summary,
      points: JSON.parse(kp.points_json || '[]'),
      startMs: Number(kp.start_ms),
      endMs: Number(kp.end_ms),
      slideId: kp.slide_id == null ? null : Number(kp.slide_id),
      relatedKpId: kp.related_kp_id == null ? null : Number(kp.related_kp_id),
      origin: kp.origin,
      state: kp.state,
      contentHash: kp.content_hash,
      noteKind: kp.note_kind || 'key',
      pinned: Boolean(kp.pinned),
      sourceKind: kp.source_kind || 'manual',
      sourceRef: kp.source_ref == null ? null : Number(kp.source_ref),
      sourceLabel: kp.source_label || null,
      createdAt: Number(kp.created_at) * 1000,
      updatedAt: Number(kp.updated_at) * 1000,
      spans: q.spansOf.all(kpId).map((s) => ({
        ord: Number(s.ord),
        startMs: Number(s.start_ms),
        endMs: Number(s.end_ms),
        source: s.source
      }))
    };
  }

  function listKnowledgePoints(courseId) {
    return q.kpsOf.all(courseId).map(kpDetails);
  }

  /* ---------------- 悬浮笔记（manual 知识点） ---------------- */

  function noteTitle(text) {
    const clean = String(text || '').trim();
    return (clean.split(/[。！？!?\n]/)[0] || clean).trim().slice(0, 40) || '速记';
  }

  function listNotes({ courseId, filter = 'all', search = '' } = {}) {
    const cid = Number(courseId);
    if (!cid) return [];
    const key = String(search || '').trim();
    return q.notesOf
      .all(cid)
      .map(kpDetails)
      .filter((note) => (filter === 'all' || note.noteKind === filter))
      .filter((note) => !key || `${note.title} ${note.summary || ''}`.includes(key));
  }

  function addNote({
    courseId,
    text,
    kind = 'key',
    atMs = 0,
    slideId = null,
    relatedKpId = null,
    sourceKind = 'manual',
    sourceRef = null,
    sourceLabel = null
  } = {}) {
    const cid = Number(courseId);
    const clean = String(text || '').trim().slice(0, 500);
    if (!cid || !clean) return null;
    const at = Math.max(0, Math.round(Number(atMs) || 0));
    const contentHash = crypto.createHash('sha256').update(`${cid}|manual|${at}|${clean}`).digest('hex').slice(0, 32);
    const existing = findKnowledgePointByHash(cid, contentHash);
    if (existing) return { ...existing, replayed: true };
    const seq = listKnowledgePoints(cid).reduce((max, kp) => Math.max(max, Number(kp.seq) || 0), 0) + 1;
    return addKnowledgePoint({
      courseId: cid,
      seq,
      title: noteTitle(clean),
      summary: clean,
      points: [clean],
      spans: [[at, at + 1000]],
      slideId,
      relatedKpId,
      origin: 'manual',
      tags: ['速记'],
      contentHash,
      noteKind: ['key', 'question', 'review'].includes(kind) ? kind : 'key',
      sourceKind,
      sourceRef,
      sourceLabel
    });
  }

  function updateNote({ id, text, kind, pinned } = {}) {
    const noteId = Number(id);
    const row = q.noteById.get(noteId);
    if (!row || row.origin !== 'manual' || row.state === 'deleted') return null;
    const clean = text == null ? String(row.summary || '') : String(text).trim().slice(0, 500);
    if (!clean) return null;
    const nextKind = kind && ['key', 'question', 'review'].includes(kind) ? kind : row.note_kind || 'key';
    const nextPinned = pinned == null ? Number(row.pinned) || 0 : pinned ? 1 : 0;
    const hash = crypto
      .createHash('sha256')
      .update(`${row.course_id}|manual|${row.start_ms}|${clean}|${noteId}`)
      .digest('hex')
      .slice(0, 32);
    q.updateNoteRow.run(noteTitle(clean), clean, JSON.stringify([clean]), nextKind, nextPinned, hash, nowSec(), noteId);
    return getKnowledgePoint(noteId);
  }

  function deleteNotes(ids = []) {
    const list = (Array.isArray(ids) ? ids : [ids]).map(Number).filter(Boolean);
    let changed = 0;
    for (const id of list) {
      const res = q.setNoteState.run('deleted', nowSec(), id);
      changed += Number(res.changes || 0);
    }
    return changed;
  }

  function restoreNotes(ids = []) {
    const list = (Array.isArray(ids) ? ids : [ids]).map(Number).filter(Boolean);
    let changed = 0;
    for (const id of list) {
      const res = q.setNoteState.run('active', nowSec(), id);
      changed += Number(res.changes || 0);
    }
    return changed;
  }

  function clearNotes(courseId) {
    const res = q.clearNotes.run(nowSec(), Number(courseId));
    return Number(res.changes || 0);
  }

  function ensureJob(courseId, type) {
    const active = q.activeJob.get(courseId, type);
    if (active) return mapJob(active);
    const ts = nowSec();
    const res = q.insJob.run(courseId, type, 'running', 0, JSON.stringify({}), ts, ts);
    return mapJob(q.jobById.get(Number(res.lastInsertRowid)));
  }

  function mapJob(row) {
    if (!row) return null;
    let checkpoint = {};
    try {
      checkpoint = JSON.parse(row.checkpoint_json || '{}');
    } catch {
      checkpoint = {};
    }
    return {
      id: Number(row.id),
      courseId: Number(row.course_id),
      type: row.type,
      state: row.state,
      progress: Number(row.progress),
      checkpoint,
      attempts: Number(row.attempts),
      lastError: row.last_error,
      createdAt: Number(row.created_at) * 1000,
      updatedAt: Number(row.updated_at) * 1000
    };
  }

  function setJobState(jobId, state, { progress, checkpoint, error = null } = {}) {
    const row = q.jobById.get(jobId);
    if (!row) return null;
    const nextProgress = progress == null ? Number(row.progress) : Math.max(0, Math.min(1, progress));
    const nextCheckpoint = checkpoint == null ? row.checkpoint_json : JSON.stringify(checkpoint);
    q.updateJob.run(state, nextProgress, nextCheckpoint, error, nowSec(), jobId);
    return mapJob(q.jobById.get(jobId));
  }

  function updateCheckpoint(jobId, patch) {
    const row = q.jobById.get(jobId);
    if (!row) return null;
    let checkpoint = {};
    try {
      checkpoint = JSON.parse(row.checkpoint_json || '{}');
    } catch {
      checkpoint = {};
    }
    const next = { ...checkpoint, ...patch, updatedAt: Date.now() };
    q.updateJob.run(row.state, Number(row.progress), JSON.stringify(next), row.last_error, nowSec(), jobId);
    return mapJob(q.jobById.get(jobId));
  }

  function getIngestJob(courseId) {
    return mapJob(q.activeJob.get(courseId, 'ingest'));
  }

  function upsertJobItem(jobId, itemKey, state, error = null) {
    q.upsertItem.run(jobId, itemKey, state, error, nowSec());
  }

  function jobItems(jobId) {
    return q.itemsOf.all(jobId).map((item) => ({
      id: Number(item.id),
      itemKey: item.item_key,
      state: item.state,
      attempts: Number(item.attempts),
      error: item.error
    }));
  }

  function pendingJobItems(jobId, limit = 20) {
    return q.pendingItems.all(jobId, limit).map((item) => ({
      id: Number(item.id),
      itemKey: item.item_key,
      state: item.state,
      attempts: Number(item.attempts),
      error: item.error
    }));
  }

  function itemCounts(jobId) {
    const out = {};
    for (const row of q.itemCounts.all(jobId)) out[row.state] = Number(row.n);
    return out;
  }

  /** 启动时调用：把崩溃残留的 running 任务回退到 paused，doing 的任务项回到 new */
  function recoverInterrupted() {
    const ts = nowSec();
    const jobs = Number(q.recoverJobs.run(ts).changes || 0);
    const items = Number(q.recoverItems.run(ts).changes || 0);
    if (jobs || items) log('db', '崩溃恢复：任务回退', { jobs, items });
    return { jobs, items };
  }

  function putSceneCache(cache) {
    q.insSceneCache.run(
      cache.fingerprint,
      cache.isCourse ? 1 : 0,
      cache.confidence,
      cache.reason || null,
      cache.model || null,
      nowSec()
    );
  }

  function getSceneCache(fingerprint) {
    const row = q.sceneCache.get(fingerprint);
    if (!row) return null;
    return {
      fingerprint: row.fingerprint,
      isCourse: Boolean(row.is_course),
      confidence: Number(row.confidence),
      reason: row.reason,
      model: row.model,
      decidedAt: Number(row.decided_at) * 1000
    };
  }

  function transcriptStats(courseId) {
    const row = q.transcriptStats.get(courseId);
    return {
      segments: Number(row?.n || 0),
      chars: Number(row?.chars || 0),
      minStartMs: Number(row?.min_start || 0),
      maxEndMs: Number(row?.max_end || 0),
      durMs: Number(row?.dur || 0),
      langs: q.transcriptLangs.all(courseId).map((l) => ({ lang: l.lang, segments: Number(l.n) }))
    };
  }

  function mapCue(row) {
    return {
      id: Number(row.id),
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      text: row.text,
      source: row.source,
      lang: row.lang
    };
  }

  function listTranscript(courseId, { fromMs = 0, toMs = Number.MAX_SAFE_INTEGER, limit = 5000 } = {}) {
    return q.transcriptRange.all(courseId, Math.round(fromMs), Math.round(toMs), Math.round(limit)).map(mapCue);
  }

  function allTranscript(courseId) {
    return q.transcriptAll.all(courseId).map(mapCue);
  }

  function addCitation(kpId, segmentId) {
    if (!kpId || !segmentId) return;
    q.insCitation.run(kpId, segmentId);
  }

  /* ---------------- 知识点深度讲解（kp_note / kp_relation，v18） ---------------- */

  function parseJsonArray(value) {
    try {
      const parsed = JSON.parse(value || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function mapKpNote(row) {
    if (!row) return null;
    return {
      kpId: Number(row.kp_id),
      courseId: Number(row.course_id),
      template: row.template,
      promptVersion: row.prompt_version,
      explanation: row.explanation || '',
      exampleText: row.example_text || '',
      exampleKind: row.example_kind || 'none',
      pitfalls: parseJsonArray(row.pitfalls_json),
      links: parseJsonArray(row.links_json),
      evidence: parseJsonArray(row.evidence_json),
      sourceHash: row.source_hash,
      state: row.state,
      model: row.model || null,
      promptTokens: Number(row.prompt_tokens || 0),
      completionTokens: Number(row.completion_tokens || 0),
      costCny: Number(row.cost_cny || 0),
      createdAt: Number(row.created_at || 0) * 1000,
      updatedAt: Number(row.updated_at || 0) * 1000
    };
  }

  /** 写入/覆盖一个知识点的讲解；唯一键 (kp_id, template)，重算直接覆盖旧版本 */
  function upsertKpNote({
    courseId,
    kpId,
    template = 'detailed',
    promptVersion,
    explanation = null,
    exampleText = null,
    exampleKind = 'none',
    pitfalls = [],
    links = [],
    evidence = [],
    sourceHash,
    state = 'ready',
    model = null,
    promptTokens = 0,
    completionTokens = 0,
    costCny = 0
  }) {
    if (!courseId || !kpId || !sourceHash) throw new Error('upsertKpNote: 缺少 courseId / kpId / sourceHash');
    const ts = nowSec();
    q.insKpNote.run(
      Number(courseId),
      Number(kpId),
      template,
      promptVersion || 'unknown',
      explanation == null ? null : String(explanation),
      exampleText == null ? null : String(exampleText),
      exampleKind || 'none',
      JSON.stringify(Array.isArray(pitfalls) ? pitfalls : []),
      JSON.stringify(Array.isArray(links) ? links : []),
      JSON.stringify(Array.isArray(evidence) ? evidence : []),
      String(sourceHash),
      state,
      model,
      Math.round(promptTokens || 0),
      Math.round(completionTokens || 0),
      Number(costCny || 0),
      ts,
      ts
    );
    return getKpNote(kpId, template);
  }

  function getKpNote(kpId, template = 'detailed') {
    return mapKpNote(q.kpNoteByKp.get(Number(kpId), template));
  }

  function listKpNotes(courseId, template = 'detailed') {
    return q.kpNotesOf.all(Number(courseId), template).map(mapKpNote);
  }

  /** 导出/状态卡用：按模板与状态汇总条数与已花成本 */
  function kpNoteStats(courseId) {
    const out = {};
    for (const row of q.kpNoteStats.all(Number(courseId))) {
      const bucket = (out[row.template] = out[row.template] || {
        template: row.template,
        total: 0,
        ready: 0,
        partial: 0,
        failed: 0,
        costCny: 0
      });
      const n = Number(row.n || 0);
      bucket.total += n;
      if (bucket[row.state] !== undefined) bucket[row.state] += n;
      bucket.costCny += Number(row.cost || 0);
    }
    return out;
  }

  /** 关联按「起点」整体替换：重算一个知识点时不会残留上一次的旧边 */
  function replaceKpRelations({ courseId, fromKpId, links = [], source = 'llm' }) {
    q.delKpRelationsFrom.run(Number(fromKpId));
    const ts = nowSec();
    let saved = 0;
    for (const link of links) {
      const to = Number(link?.toKpId || 0);
      if (!to || to === Number(fromKpId)) continue;
      q.insKpRelation.run(
        Number(courseId),
        Number(fromKpId),
        to,
        link.kind,
        link.reason == null ? null : String(link.reason).slice(0, 80),
        link.confidence == null ? null : Number(link.confidence),
        source,
        ts
      );
      saved += 1;
    }
    return saved;
  }

  function listKpRelations(courseId) {
    return q.kpRelationsOf.all(Number(courseId)).map((row) => ({
      id: Number(row.id),
      courseId: Number(row.course_id),
      fromKpId: Number(row.from_kp_id),
      toKpId: Number(row.to_kp_id),
      kind: row.kind,
      reason: row.reason || '',
      confidence: row.confidence == null ? null : Number(row.confidence),
      source: row.source,
      createdAt: Number(row.created_at || 0) * 1000
    }));
  }

  /** 清空一门课的全部讲解（关联由 kp_relation 级联清理，重建时按起点覆盖） */
  function deleteKpNotes(courseId) {
    return Number(q.delKpNotes.run(Number(courseId)).changes || 0);
  }

  function kpDetails(row) {
    if (!row) return null;
    let points = [];
    let tags = [];
    try {
      points = JSON.parse(row.points_json || '[]');
    } catch {
      points = [];
    }
    try {
      tags = JSON.parse(row.tags_json || '[]');
    } catch {
      tags = [];
    }
    return {
      id: Number(row.id),
      courseId: Number(row.course_id),
      seq: Number(row.seq),
      title: row.title,
      summary: row.summary,
      points,
      tags,
      codeText: row.code_text,
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      slideId: row.slide_id == null ? null : Number(row.slide_id),
      relatedKpId: row.related_kp_id == null ? null : Number(row.related_kp_id),
      state: row.state,
      noteKind: row.note_kind || 'key',
      pinned: Boolean(row.pinned),
      sourceKind: row.source_kind || 'manual',
      sourceRef: row.source_ref == null ? null : Number(row.source_ref),
      sourceLabel: row.source_label || null,
      createdAt: Number(row.created_at) * 1000,
      updatedAt: Number(row.updated_at) * 1000
    };
  }

  function recentKnowledgePoints(courseId, limit = 5) {
    return q.kpRecent.all(courseId, limit).map(kpDetails);
  }

  function insertUsage(event) {
    const res = q.insUsage.run(
      Math.round(event.ts || nowSec()),
      event.courseId ?? null,
      event.sessionId ?? null,
      event.kind,
      event.model,
      Math.round(event.promptTokens || 0),
      Math.round(event.cachedTokens || 0),
      Math.round(event.completionTokens || 0),
      Number(event.costCny || 0),
      event.priceVersion || null,
      event.estimated ? 1 : 0,
      event.requestId || null
    );
    return Number(res.changes || 0);
  }

  function usageSummary({ fromMs, toMs, courseId = null } = {}) {
    const fromSec = Math.floor((fromMs ?? 0) / 1000);
    const toSec = Math.ceil((toMs ?? Date.now() + 86400000) / 1000);
    const total = q.usageTotal.get(fromSec, toSec);
    const rows = q.usageByDayModel.all(fromSec, toSec).map((r) => ({
      day: r.day,
      model: r.model,
      promptTokens: Number(r.prompt || 0),
      cachedTokens: Number(r.cached || 0),
      completionTokens: Number(r.completion || 0),
      costCny: Number(r.cost || 0),
      estimated: Number(r.estimated || 0),
      requests: Number(r.n || 0)
    }));
    const courses = q.usageByCourse
      .all(fromSec, toSec)
      .map((r) => ({
        courseId: r.course_id == null ? null : Number(r.course_id),
        title: r.title || '未关联课程',
        tokens: Number(r.tokens || 0),
        costCny: Number(r.cost || 0),
        requests: Number(r.n || 0)
      }))
      .filter((r) => !courseId || r.courseId === courseId);
    return {
      fromMs: fromSec * 1000,
      toMs: toSec * 1000,
      totals: {
        requests: Number(total?.n || 0),
        promptTokens: Number(total?.prompt || 0),
        cachedTokens: Number(total?.cached || 0),
        completionTokens: Number(total?.completion || 0),
        costCny: Number(total?.cost || 0),
        estimated: Number(total?.estimated || 0)
      },
      rows,
      courses
    };
  }

  function mapThread(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      courseId: row.course_id == null ? null : Number(row.course_id),
      courseTitle: row.course_title || null,
      title: row.title || '新对话',
      contextOff: Boolean(row.context_off),
      source: row.source || 'workbench',
      kind: row.kind || 'normal',
      preview: row.preview ? String(row.preview).slice(0, 80) : '',
      firstUser: row.first_user ? String(row.first_user).replace(/\s+/g, ' ').trim().slice(0, 200) : null,
      messageCount: Number(row.message_count || 0),
      createdAt: Number(row.created_at) * 1000,
      updatedAt: Number(row.updated_at) * 1000
    };
  }

  function mapMessage(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      threadId: Number(row.thread_id),
      role: row.role,
      content: row.content,
      anchorMs: row.anchor_ms == null ? null : Number(row.anchor_ms),
      refs: row.refs_json ? JSON.parse(row.refs_json) : null,
      model: row.model,
      tokensIn: row.tokens_in == null ? null : Number(row.tokens_in),
      tokensOut: row.tokens_out == null ? null : Number(row.tokens_out),
      latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
      promptVersion: row.prompt_version || null,
      timeReliable: row.time_reliable == null ? true : Number(row.time_reliable) !== 0,
      images: row.images_json ? JSON.parse(row.images_json) : [],
      createdAt: Number(row.created_at) * 1000
    };
  }

  function ensureThread(courseId, title = null) {
    const row = q.threadOfCourse.get(courseId);
    if (row) return mapThread(row);
    const ts = nowSec();
    const res = q.insThread.run(courseId, title, 'workbench', ts, ts);
    return mapThread(q.threadById.get(Number(res.lastInsertRowid)));
  }

  function getThread(threadId) {
    return mapThread(q.threadById.get(threadId));
  }

  /** 强制新建会话（A/B 验证与“新对话”用，避免复用旧历史污染回答） */
  function createThread(courseId = null, title = null, source = 'workbench') {
    const ts = nowSec();
    const res = q.insThread.run(courseId, title, source === 'float' ? 'float' : 'workbench', ts, ts);
    return mapThread(q.threadById.get(Number(res.lastInsertRowid)));
  }

  function listThreads(search = '', limit = 200) {
    const cap = Math.max(1, Math.min(500, limit));
    const key = String(search || '').trim();
    if (!key) return q.threadsAll.all(cap).map(mapThread);
    const like = `%${key.replace(/[%_]/g, (m) => `\\${m}`)}%`;
    return q.threadsSearch.all(like, like, cap).map(mapThread);
  }

  function renameThread(threadId, title) {
    const clean = String(title || '').trim().slice(0, 60);
    if (!clean) return null;
    q.renameThread.run(clean, nowSec(), threadId);
    return getThread(threadId);
  }

  function deleteThread(threadId) {
    const res = q.deleteThread.run(threadId);
    return Number(res.changes || 0) > 0;
  }

  function setThreadContextOff(threadId, off) {
    q.setThreadContextOff.run(off ? 1 : 0, nowSec(), threadId);
    return getThread(threadId);
  }

  function addChatMessage({
    threadId,
    role,
    content,
    anchorMs = null,
    refs = null,
    model = null,
    tokensIn = null,
    tokensOut = null,
    requestId = null,
    images = [],
    latencyMs = null,
    promptVersion = null,
    timeReliable = true
  }) {
    const ts = nowSec();
    const imageRefs = (images || []).map((img) => ({
      id: img.id,
      name: img.name || '',
      path: img.path || '',
      ocrChars: Number(img.ocrChars || 0)
    }));
    const res = q.insMessage.run(
      threadId,
      role,
      String(content || ''),
      anchorMs == null ? null : Math.round(anchorMs),
      refs ? JSON.stringify(refs) : null,
      model,
      tokensIn,
      tokensOut,
      requestId,
      imageRefs.length ? JSON.stringify(imageRefs) : null,
      latencyMs == null ? null : Math.round(latencyMs),
      promptVersion,
      timeReliable ? 1 : 0,
      ts
    );
    q.touchThread.run(ts, threadId);
    return mapMessage(q.messageById.get(Number(res.lastInsertRowid)));
  }

  function listChatMessages(threadId, limit = 50) {
    return q.messagesOf
      .all(threadId, Math.max(1, Math.min(200, limit)))
      .map(mapMessage)
      .reverse();
  }

  function getChatMessage(threadId, messageId) {
    const row = q.messageById.get(messageId);
    if (!row || Number(row.thread_id) !== Number(threadId)) return null;
    return mapMessage(row);
  }

  function lastUserMessage(threadId) {
    return mapMessage(q.lastUserMessage.get(threadId));
  }

  function clearAssistantAfter(threadId, messageId) {
    const res = q.deleteAssistantAfter.run(threadId, messageId);
    return Number(res.changes || 0);
  }

  function addChatImage({ path, name = '', mime = '', bytes = 0, ocrText = '' }) {
    const text = String(ocrText || '');
    const res = q.insChatImage.run(path, name, mime, Math.round(bytes), text, text.length, nowSec());
    return {
      id: Number(res.lastInsertRowid),
      path,
      name,
      mime,
      bytes,
      ocrText: text,
      ocrChars: text.length
    };
  }

  function getChatImage(id) {
    const row = q.chatImageById.get(Number(id));
    if (!row) return null;
    return {
      id: Number(row.id),
      path: row.path,
      name: row.name || '',
      mime: row.mime || '',
      bytes: Number(row.bytes || 0),
      ocrText: row.ocr_text || '',
      ocrChars: Number(row.ocr_chars || 0)
    };
  }

  /**
   * 字幕入库：按 20s 块 + 文本哈希去重；同块内容变化时保留新段（P2 再做块替换）。
   * 返回本次实际新增数量，便于验证幂等重放。
   */
  function addTranscriptSegments(courseId, sessionId, segments) {
    const allowed = new Set(['official_sub', 'ai_sub', 'asr', 'manual_note']);
    let inserted = 0;
    const createdAt = nowSec();
    for (const raw of segments || []) {
      const text = String(raw?.text || '')
        .replace(/[\u200b-\u200f\ufeff]/g, '')
        .trim();
      if (!text) continue;
      const startMs = Math.max(0, Math.round(num(raw.startMs)));
      const endMs = Math.max(startMs, Math.round(num(raw.endMs, startMs)));
      const source = allowed.has(raw.source) ? raw.source : 'official_sub';
      const blockKey = `subtitle:${Math.floor(startMs / 20000)}`;
      const hash = crypto.createHash('sha256').update(text).digest('hex');
      const result = q.insTranscript.run(
        courseId,
        sessionId ?? null,
        startMs,
        endMs,
        text,
        source,
        raw.lang ? String(raw.lang) : null,
        Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : null,
        blockKey,
        hash,
        createdAt
      );
      if (Number(result.changes) > 0) inserted += 1;
    }
    return { inserted, ...transcriptStats(courseId) };
  }

  /** 整段重拉：先删掉该时间范围内旧官方字幕，再走正常入库，保证只保留一套文本 */
  function replaceTranscriptRange(courseId, fromMs, toMs) {
    const res = q.delTranscriptRange.run(courseId, Math.round(fromMs), Math.round(toMs));
    return Number(res.changes || 0);
  }

  /**
   * 字幕内容签名：同一时间范围内已有官方字幕的 (start,text) 指纹。
   * 重拉后签名一致说明内容没有实质变化，可以跳过删除/替换，避免无谓地作废知识点与重跑模型。
   */
  function transcriptSignature(courseId, fromMs, toMs) {
    const rows = q.transcriptRangeSignature.all(courseId, Math.round(fromMs), Math.round(toMs));
    if (!rows.length) return '';
    return crypto
      .createHash('sha256')
      .update(rows.map((row) => `${Number(row.start_ms)}:${row.text}`).join('\n'))
      .digest('hex')
      .slice(0, 32);
  }

  function findDedupe(courseId, kind, hash) {
    const row = q.findDedupe.get(courseId, kind, hash);
    return row ? { refId: row.ref_id == null ? null : Number(row.ref_id) } : null;
  }

  function findKnowledgePointByHash(courseId, hash) {
    if (!hash) return null;
    const row = q.kpByHash.get(courseId, hash);
    return row ? getKnowledgePoint(Number(row.id)) : null;
  }

  /** 清掉超出课程时长的字幕（串课/时间轴错乱的典型残留） */
  function trimTranscriptBeyond(courseId, maxMs) {
    const res = q.delTranscriptBeyond.run(courseId, Math.round(maxMs));
    return Number(res.changes || 0);
  }

  /** 字幕被替换的区间内，旧知识点置为 superseded（保留历史，不出现在界面与问答里） */
  function supersedeKnowledgePoints(courseId, fromMs, toMs) {
    const res = q.supersedeKps.run(nowSec(), courseId, Math.round(toMs), Math.round(fromMs));
    return Number(res.changes || 0);
  }

  function counts() {
    const one = (sql) => Number(db.prepare(sql).get().n || 0);
    return {
      courses: one('SELECT COUNT(*) AS n FROM course'),
      sessions: one('SELECT COUNT(*) AS n FROM session'),
      slides: one('SELECT COUNT(*) AS n FROM slide'),
      transcripts: one('SELECT COUNT(*) AS n FROM transcript_segment'),
      knowledgePoints: one('SELECT COUNT(*) AS n FROM knowledge_point'),
      spans: one('SELECT COUNT(*) AS n FROM kp_span'),
      jobs: one('SELECT COUNT(*) AS n FROM job'),
      jobItems: one('SELECT COUNT(*) AS n FROM job_item')
    };
  }

  function courseSummary(courseId) {
    const course = getCourseById(courseId);
    if (!course) return null;
    const ingest = getIngestJob(courseId);
    const coverage = mergeIntervals(ingest?.checkpoint?.coverage || []);
    return {
      course,
      session: openSessionOf(courseId),
      coverage,
      coverageMs: coverage.reduce((sum, [s, e]) => sum + (e - s), 0),
      slides: listSlides(courseId).length,
      transcript: transcriptStats(courseId),
      knowledgePoints: listKnowledgePoints(courseId).length,
      jobs: q.jobsOf.all(courseId).map(mapJob)
    };
  }

  /** 产物记录：一个课程同一 kind 取最新一条，供组卷幂等判断 */
  function getArtifact(courseId, kind) {
    return (
      db
        .prepare('SELECT * FROM artifact WHERE course_id = ? AND kind = ? ORDER BY generated_at DESC LIMIT 1')
        .get(courseId, kind) || null
    );
  }

  /** 写入产物记录：同一 (course, kind, rev) 只保留一行，重建时原地更新 */
  function saveArtifact({ courseId, kind, path: filePath, baseRev, bytes, sha256 }) {
    const existing = db
      .prepare('SELECT id FROM artifact WHERE course_id = ? AND kind = ? AND base_rev = ?')
      .get(courseId, kind, baseRev);
    if (existing) {
      db.prepare(
        "UPDATE artifact SET path = ?, bytes = ?, sha256 = ?, generated_at = ?, state = 'ready' WHERE id = ?"
      ).run(filePath, bytes, sha256, nowSec(), existing.id);
      return Number(existing.id);
    }
    const info = db
      .prepare(
        `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ready')`
      )
      .run(courseId, kind, filePath, baseRev, bytes, sha256, nowSec());
    return Number(info.lastInsertRowid);
  }

  return {
    db,
    upsertCourse,
    getCourse,
    getCourseById,
    coursesByCanonical,
    setCourseIdentity,
    recentDesktopCourses,
    recentDesktopTotal,
    setCourseDuration,
    setCoursePolicy,
    beginSession,
    endSession,
    getSession,
    openSessionOf,
    listSlides,
    listSlidePages,
    findSlideByPageKey,
    findSimilarSlideRaw,
    slideAt,
    addSlide,
    updateSlideImage,
    getSlideByNo,
    listBoardFrames,
    upsertBoardFrame,
    touchSlide,
    recordBlock,
    recordDedupe,
    addTranscriptSegments,
    replaceTranscriptRange,
    transcriptSignature,
    findDedupe,
    findKnowledgePointByHash,
    trimTranscriptBeyond,
    supersedeKnowledgePoints,
    transcriptStats,
    listTranscript,
    allTranscript,
    addCitation,
    upsertKpNote,
    getKpNote,
    listKpNotes,
    kpNoteStats,
    deleteKpNotes,
    replaceKpRelations,
    listKpRelations,
    recentKnowledgePoints,
    insertUsage,
    usageSummary,
    ensureThread,
    createThread,
    getThread,
    listThreads,
    renameThread,
    deleteThread,
    setThreadContextOff,
    addChatMessage,
    listChatMessages,
    getChatMessage,
    lastUserMessage,
    clearAssistantAfter,
    addChatImage,
    getChatImage,
    addKnowledgePoint,
    getKnowledgePoint,
    listKnowledgePoints,
    listNotes,
    addNote,
    updateNote,
    deleteNotes,
    restoreNotes,
    clearNotes,
    ensureJob,
    setJobState,
    updateCheckpoint,
    getIngestJob,
    upsertJobItem,
    jobItems,
    pendingJobItems,
    itemCounts,
    recoverInterrupted,
    putSceneCache,
    getSceneCache,
    counts,
    courseSummary,
    getArtifact,
    saveArtifact
  };
}
