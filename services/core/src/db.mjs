/**
 * SQLite 打开与迁移。
 * 表结构以《技术设计文档》12.4 为准；这里只做本机单写者（cc-core）。
 * 迁移以 PRAGMA user_version 记录，重复执行安全。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 24;

const BASE_SCHEMA = `
-- 元信息
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 课程（指纹为续传与去重的总键）
CREATE TABLE IF NOT EXISTS course (
  id              INTEGER PRIMARY KEY,
  fingerprint     TEXT NOT NULL UNIQUE,
  platform        TEXT NOT NULL CHECK (platform IN ('bilibili','bilibili_desktop')),
  title           TEXT NOT NULL,
  up_name         TEXT,
  zone            TEXT,
  url             TEXT NOT NULL,
  cover_path      TEXT,
  total_duration_ms INTEGER,
  auto_policy     TEXT NOT NULL DEFAULT 'ask'
                  CHECK (auto_policy IN ('ask','never','always')),
  suppress_until  INTEGER,
  scene_confidence REAL,
  scene_reason    TEXT,
  rev             INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_course_last_seen ON course(last_seen_at DESC);

-- 采集会话
CREATE TABLE IF NOT EXISTS session (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  tab_id       INTEGER,
  started_at   INTEGER NOT NULL,
  ended_at     INTEGER,
  mode         TEXT NOT NULL CHECK (mode IN ('subtitle','asr','mixed','text_only')),
  slide_enabled INTEGER NOT NULL DEFAULT 0,
  end_reason   TEXT,
  stats_json   TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_course ON session(course_id, started_at DESC);

-- 带时间戳文字稿（视频时间轴）
CREATE TABLE IF NOT EXISTS transcript_segment (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  session_id  INTEGER REFERENCES session(id) ON DELETE SET NULL,
  start_ms    INTEGER NOT NULL,
  end_ms      INTEGER NOT NULL,
  text        TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('official_sub','ai_sub','asr','manual_note')),
  lang        TEXT,
  confidence  REAL,
  block_key   TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  discontinuity INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  UNIQUE (course_id, block_key, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_tr_course_time ON transcript_segment(course_id, start_ms);
CREATE INDEX IF NOT EXISTS idx_tr_course_block ON transcript_segment(course_id, block_key);

-- 课件页（一页 = 一个稳定画面）
CREATE TABLE IF NOT EXISTS slide (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  page_no      INTEGER NOT NULL,
  first_ms     INTEGER NOT NULL,
  last_ms      INTEGER NOT NULL,
  seen_count   INTEGER NOT NULL DEFAULT 1,
  phash        TEXT NOT NULL,
  image_path   TEXT NOT NULL,
  width        INTEGER,
  height       INTEGER,
  ocr_text     TEXT,
  ocr_conf     REAL,
  is_code      INTEGER NOT NULL DEFAULT 0,
  quality_note TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (course_id, page_no)
);
CREATE INDEX IF NOT EXISTS idx_slide_course_time ON slide(course_id, first_ms);

-- 知识点
CREATE TABLE IF NOT EXISTS knowledge_point (
  id            INTEGER PRIMARY KEY,
  course_id     INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  title         TEXT NOT NULL,
  summary       TEXT,
  points_json   TEXT NOT NULL,
  start_ms      INTEGER NOT NULL,
  end_ms        INTEGER NOT NULL,
  slide_id      INTEGER REFERENCES slide(id) ON DELETE SET NULL,
  related_kp_id INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  code_text     TEXT,
  tags_json     TEXT,
  origin        TEXT NOT NULL DEFAULT 'auto' CHECK (origin IN ('auto','manual')),
  state         TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','superseded','deleted')),
  content_hash  TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_kp_hash ON knowledge_point(course_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_kp_course_seq ON knowledge_point(course_id, seq);
CREATE INDEX IF NOT EXISTS idx_kp_course_time ON knowledge_point(course_id, start_ms);

-- 知识点时间跨度（一条知识点可对应多段）
CREATE TABLE IF NOT EXISTS kp_span (
  id         INTEGER PRIMARY KEY,
  kp_id      INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  ord        INTEGER NOT NULL,
  source     TEXT NOT NULL DEFAULT 'cut' CHECK (source IN ('cut','revisit','merge')),
  created_at INTEGER NOT NULL,
  UNIQUE (kp_id, ord)
);
CREATE INDEX IF NOT EXISTS idx_span_kp ON kp_span(kp_id, ord);
CREATE INDEX IF NOT EXISTS idx_span_time ON kp_span(start_ms, end_ms);

-- 知识点引用的原始句
CREATE TABLE IF NOT EXISTS kp_citation (
  kp_id       INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  segment_id  INTEGER NOT NULL REFERENCES transcript_segment(id) ON DELETE CASCADE,
  PRIMARY KEY (kp_id, segment_id)
);

-- 采集块登记（音频块 / 字幕块 / 帧）
CREATE TABLE IF NOT EXISTS ingest_block (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  session_id   INTEGER REFERENCES session(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('audio','subtitle','frame')),
  block_key    TEXT NOT NULL,
  content_hash TEXT,
  state        TEXT NOT NULL DEFAULT 'pending'
               CHECK (state IN ('pending','fetched','transcribed','hashed','kept','dropped','failed')),
  detail       TEXT,
  updated_at   INTEGER NOT NULL,
  UNIQUE (course_id, kind, block_key)
);
CREATE INDEX IF NOT EXISTS idx_block_state ON ingest_block(course_id, state);

-- 去重登记（知识点 / 课件图 / 代码片段）
CREATE TABLE IF NOT EXISTS dedupe_entry (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('kp','slide','code','subtitle')),
  hash        TEXT NOT NULL,
  ref_id      INTEGER,
  first_seen_at INTEGER NOT NULL,
  UNIQUE (course_id, kind, hash)
);

-- 任务与任务项（断点续传核心）
CREATE TABLE IF NOT EXISTS job (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('ingest','transcribe','slides','segment','artifacts')),
  state        TEXT NOT NULL DEFAULT 'queued'
               CHECK (state IN ('queued','running','paused','merging','generating','done','failed','canceled')),
  progress     REAL NOT NULL DEFAULT 0,
  checkpoint_json TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_course_state ON job(course_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_active ON job(course_id, type)
  WHERE state IN ('queued','running','paused','merging','generating');

CREATE TABLE IF NOT EXISTS job_item (
  id        INTEGER PRIMARY KEY,
  job_id    INTEGER NOT NULL REFERENCES job(id) ON DELETE CASCADE,
  item_key  TEXT NOT NULL,
  state     TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new','doing','done','skipped','failed')),
  attempts  INTEGER NOT NULL DEFAULT 0,
  error     TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (job_id, item_key)
);

-- 产物
CREATE TABLE IF NOT EXISTS artifact (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','code','summary')),
  path        TEXT NOT NULL,
  base_rev    INTEGER NOT NULL,
  bytes       INTEGER,
  sha256      TEXT,
  generated_at INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
  UNIQUE (course_id, kind, base_rev)
);

-- 对话
CREATE TABLE IF NOT EXISTS chat_thread (
  id         INTEGER PRIMARY KEY,
  course_id  INTEGER REFERENCES course(id) ON DELETE SET NULL,
  title      TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_message (
  id           INTEGER PRIMARY KEY,
  thread_id    INTEGER NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('system','user','assistant')),
  content      TEXT NOT NULL,
  anchor_ms    INTEGER,
  refs_json    TEXT,
  model        TEXT,
  tokens_in    INTEGER,
  tokens_out   INTEGER,
  request_id   TEXT UNIQUE,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_thread ON chat_message(thread_id, id);

-- 用量（只追加，不修改）
CREATE TABLE IF NOT EXISTS usage_event (
  id                INTEGER PRIMARY KEY,
  ts                INTEGER NOT NULL,
  course_id         INTEGER REFERENCES course(id) ON DELETE SET NULL,
  session_id        INTEGER,
  kind              TEXT NOT NULL CHECK (kind IN ('chat','kp_gen','pack_gen','scene_judge','embedding')),
  model             TEXT NOT NULL,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  cached_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_cny          REAL,
  price_version     TEXT,
  estimated         INTEGER NOT NULL DEFAULT 0,
  request_id        TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_event(ts);
CREATE INDEX IF NOT EXISTS idx_usage_course_ts ON usage_event(course_id, ts);

-- 场景判定缓存
CREATE TABLE IF NOT EXISTS scene_cache (
  fingerprint  TEXT PRIMARY KEY,
  is_course    INTEGER NOT NULL,
  confidence   REAL NOT NULL,
  reason       TEXT,
  model        TEXT,
  decided_at   INTEGER NOT NULL
);

-- 设置
CREATE TABLE IF NOT EXISTS setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

// P3 组卷产物是 PPTX，不是 PDF；SQLite 不支持改 CHECK，只能重建表
const ARTIFACT_V2 = `
CREATE TABLE artifact_v2 (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary')),
  path        TEXT NOT NULL,
  base_rev    INTEGER NOT NULL,
  bytes       INTEGER,
  sha256      TEXT,
  generated_at INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
  UNIQUE (course_id, kind, base_rev)
);
INSERT INTO artifact_v2 SELECT * FROM artifact;
DROP TABLE artifact;
ALTER TABLE artifact_v2 RENAME TO artifact;
`;

/*
 * 导出扩展：anki_apkg / markdown 两种新产物类型。
 * SQLite 不支持修改 CHECK，只能重建表；base_rev 沿用原来的 INTEGER 声明，
 * 让 SQLite 动态类型原样保留既有的 "<kps>:<updatedAt>:<FORMAT_REV>" 文本值，
 * 不做任何数值转换。
 */
const ARTIFACT_V3 = `
DROP TABLE IF EXISTS artifact_v3;
CREATE TABLE artifact_v3 (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary','anki_apkg','markdown')),
  path        TEXT NOT NULL,
  base_rev    INTEGER NOT NULL,
  bytes       INTEGER,
  sha256      TEXT,
  generated_at INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
  UNIQUE (course_id, kind, base_rev)
);
INSERT INTO artifact_v3 SELECT * FROM artifact;
DROP TABLE artifact;
ALTER TABLE artifact_v3 RENAME TO artifact;
`;

/** artifact 是否已经重建为含导出 kind 的版本：重建过就不再重建（重复升 17 时安全） */
function artifactAcceptsExportKinds(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'artifact'").get();
  return Boolean(row && row.sql && row.sql.includes('anki_apkg'));
}

function applyArtifactExportKinds(db) {
  if (artifactAcceptsExportKinds(db)) return;
  db.exec(ARTIFACT_V3);
}

const CHAT_V3 = `
-- 独立聊天客户端：通用会话、上下文开关、图片与耗时
ALTER TABLE chat_thread ADD COLUMN context_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_message ADD COLUMN images_json TEXT;
ALTER TABLE chat_message ADD COLUMN latency_ms INTEGER;

CREATE TABLE IF NOT EXISTS chat_image (
  id         INTEGER PRIMARY KEY,
  path       TEXT NOT NULL,
  name       TEXT,
  mime       TEXT,
  bytes      INTEGER,
  ocr_text   TEXT,
  ocr_chars  INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_image_created ON chat_image(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_updated ON chat_thread(updated_at DESC);
`;

const RAG_V4 = `
-- 本地 RAG：字幕/知识点分块 + bigram 倒排索引（FTS5）+ 索引状态
CREATE TABLE IF NOT EXISTS doc_chunk (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  source       TEXT NOT NULL CHECK (source IN ('transcript','kp')),
  ref_id       INTEGER,
  start_ms     INTEGER,
  end_ms       INTEGER,
  kp_id        INTEGER,
  kp_title     TEXT,
  text         TEXT NOT NULL,
  tokens       TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunk_course ON doc_chunk(course_id, source);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chunk_course_hash ON doc_chunk(course_id, content_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunk_fts USING fts5(
  tokens,
  content='doc_chunk',
  content_rowid='id',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS doc_chunk_ai AFTER INSERT ON doc_chunk BEGIN
  INSERT INTO doc_chunk_fts(rowid, tokens) VALUES (new.id, new.tokens);
END;
CREATE TRIGGER IF NOT EXISTS doc_chunk_ad AFTER DELETE ON doc_chunk BEGIN
  INSERT INTO doc_chunk_fts(doc_chunk_fts, rowid, tokens) VALUES ('delete', old.id, old.tokens);
END;
CREATE TRIGGER IF NOT EXISTS doc_chunk_au AFTER UPDATE ON doc_chunk BEGIN
  INSERT INTO doc_chunk_fts(doc_chunk_fts, rowid, tokens) VALUES ('delete', old.id, old.tokens);
  INSERT INTO doc_chunk_fts(rowid, tokens) VALUES (new.id, new.tokens);
END;

CREATE TABLE IF NOT EXISTS index_state (
  course_id  INTEGER PRIMARY KEY REFERENCES course(id) ON DELETE CASCADE,
  signature  TEXT NOT NULL,
  chunks     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

ALTER TABLE chat_message ADD COLUMN prompt_version TEXT;
`;

/** 手动开启伴学：课程与会话都要能区分 auto / manual */
const MANUAL_V5 = `
ALTER TABLE course ADD COLUMN source TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE session ADD COLUMN source TEXT NOT NULL DEFAULT 'auto';
`;

/**
 * 0.4.9 换页判定：课件页与板书帧分表。
 * - slide 增加稳定页键 / 页类型 / 标题指纹 / 墨迹分，用于回看复用与“最完整一帧”替换；
 * - board_frame 单独存板书/代码片段，笔记配图从这里取，不再混进 PPT。
 */
const PAGE_SIGNAL_V6 = `
ALTER TABLE slide ADD COLUMN page_type TEXT NOT NULL DEFAULT 'slide';
ALTER TABLE slide ADD COLUMN page_key TEXT;
ALTER TABLE slide ADD COLUMN title_text TEXT;
ALTER TABLE slide ADD COLUMN ink_score REAL;
CREATE INDEX IF NOT EXISTS idx_slide_course_key ON slide(course_id, page_key);

CREATE TABLE IF NOT EXISTS board_frame (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  segment_no  INTEGER NOT NULL,
  first_ms    INTEGER NOT NULL,
  last_ms     INTEGER NOT NULL,
  image_path  TEXT NOT NULL,
  width       INTEGER,
  height      INTEGER,
  ink_score   REAL,
  ocr_text    TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (course_id, segment_no)
);
CREATE INDEX IF NOT EXISTS idx_board_course_time ON board_frame(course_id, first_ms);
`;

/**
 * 0.5.0 悬浮笔记与浮窗对话留档：
 * - knowledge_point 补笔记类型/置顶/来源，仍复用同一张表，资料包与检索口径不变；
 * - chat_thread 记来源，工作台用角标 + 筛选区分浮窗会话。
 */
const NOTES_V7 = `
ALTER TABLE knowledge_point ADD COLUMN note_kind TEXT NOT NULL DEFAULT 'key';
ALTER TABLE knowledge_point ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE knowledge_point ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE knowledge_point ADD COLUMN source_ref INTEGER;
ALTER TABLE knowledge_point ADD COLUMN source_label TEXT;
CREATE INDEX IF NOT EXISTS idx_kp_course_manual ON knowledge_point(course_id, origin, state);

ALTER TABLE chat_thread ADD COLUMN source TEXT NOT NULL DEFAULT 'workbench';
CREATE INDEX IF NOT EXISTS idx_thread_source ON chat_thread(source, updated_at DESC);
`;

/**
 * 0.6.14 课程系列：
 * - series 只做手动归组，不自动把任何存量课程写进系列；
 * - course.series_id 为空表示未归组；
 * - series_order / sort_order 用整数步长排序，拖拽时只更新受影响行。
 */
const SERIES_V8 = `
CREATE TABLE series (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'topic' CHECK (kind IN ('up','topic')),
  origin      TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','up_suggested','title_suggested')),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_series_order ON series(sort_order, id);

ALTER TABLE course ADD COLUMN series_id INTEGER REFERENCES series(id) ON DELETE SET NULL;
ALTER TABLE course ADD COLUMN series_order INTEGER;
CREATE INDEX idx_course_series ON course(series_id, series_order);
`;

/**
 * 0.6.15 采集合集字段：
 * - season_id / season_title / pages_json 只由采集端明确提供时写入；
 * - 存量课程不回填，抓不到就保持 NULL，不用标题猜测。
 */
const SEASON_V9 = `
ALTER TABLE course ADD COLUMN season_id TEXT;
ALTER TABLE course ADD COLUMN season_title TEXT;
ALTER TABLE course ADD COLUMN pages_json TEXT;
CREATE INDEX idx_course_season ON course(season_id);
`;

/**
 * 0.6.16 课程软删除：
 * - 回收站只加元数据，不动文件和派生数据；
 * - series_id / series_order 保留，恢复后回到原系列和顺序；
 * - deleted_batch 用来把同一显示的多个采集版本作为一批恢复/彻底删除。
 */
const COURSE_TRASH_V10 = `
ALTER TABLE course ADD COLUMN deleted_at INTEGER;
ALTER TABLE course ADD COLUMN deleted_reason TEXT;
ALTER TABLE course ADD COLUMN purge_after INTEGER;
ALTER TABLE course ADD COLUMN deleted_batch TEXT;
CREATE INDEX idx_course_deleted ON course(deleted_at);
CREATE INDEX idx_course_deleted_batch ON course(deleted_batch);
CREATE INDEX idx_course_series_active ON course(series_id, series_order) WHERE deleted_at IS NULL;
`;

/**
 * 0.6.18 复习：
 * - 只新增表/字段，不动存量课程与产物；
 * - review_plan 一课程一份 active 计划，4 轮串行；
 * - review_checkin 按天一条，backfilled=1 表示同月补卡；
 * - review_completion 在 4 轮清理后保留“已复习”标记，笔记不受影响。
 */
const REVIEW_V11 = `
ALTER TABLE course ADD COLUMN review_kind TEXT;
ALTER TABLE chat_thread ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal';

CREATE TABLE review_plan (
  id             INTEGER PRIMARY KEY,
  course_id      INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  generation     INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cleared','completed')),
  kind           TEXT NOT NULL DEFAULT 'memory' CHECK (kind IN ('memory','skill')),
  anchor_date    TEXT NOT NULL,
  first_due_date TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'notes',
  enrolled_at    INTEGER NOT NULL,
  cleared_at     INTEGER,
  completed_at   INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (course_id, generation)
);
CREATE UNIQUE INDEX uq_review_plan_active ON review_plan(course_id) WHERE status = 'active';
CREATE INDEX idx_review_plan_status ON review_plan(status, updated_at DESC);

CREATE TABLE review_round (
  id                INTEGER PRIMARY KEY,
  plan_id           INTEGER NOT NULL REFERENCES review_plan(id) ON DELETE CASCADE,
  course_id         INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  round_no          INTEGER NOT NULL CHECK (round_no BETWEEN 1 AND 4),
  offset_days       INTEGER NOT NULL,
  due_date          TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'locked'
                    CHECK (status IN ('locked','available','in_progress','completed')),
  started_at        INTEGER,
  completed_at      INTEGER,
  score             REAL,
  summary_json      TEXT,
  feynman_thread_id INTEGER REFERENCES chat_thread(id) ON DELETE SET NULL,
  mindmap_id        INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE (plan_id, round_no)
);
CREATE INDEX idx_review_round_due ON review_round(due_date, status);
CREATE INDEX idx_review_round_course ON review_round(course_id);

CREATE TABLE review_task (
  id            INTEGER PRIMARY KEY,
  round_id      INTEGER NOT NULL REFERENCES review_round(id) ON DELETE CASCADE,
  course_id     INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('inference','mindmap','feynman','exercise','summary')),
  day_key       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done','skipped')),
  required      INTEGER NOT NULL DEFAULT 1,
  progress_json TEXT,
  started_at    INTEGER,
  completed_at  INTEGER,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (round_id, kind)
);
CREATE INDEX idx_review_task_day ON review_task(day_key, status);
CREATE INDEX idx_review_task_course ON review_task(course_id, status);

CREATE TABLE review_question (
  id           INTEGER PRIMARY KEY,
  task_id      INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id        INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  seq          INTEGER NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('single','multi','fill','short','code')),
  stem         TEXT NOT NULL,
  options_json TEXT,
  answer_json  TEXT NOT NULL,
  explanation  TEXT,
  difficulty   TEXT,
  source_model TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (task_id, seq)
);
CREATE INDEX idx_review_q_task ON review_question(task_id, seq);

CREATE TABLE review_answer (
  id          INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES review_question(id) ON DELETE CASCADE,
  attempt     INTEGER NOT NULL DEFAULT 1,
  answer_json TEXT NOT NULL,
  is_correct  INTEGER,
  score       REAL,
  feedback    TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (question_id, attempt)
);

CREATE TABLE review_checkin (
  id         INTEGER PRIMARY KEY,
  day        TEXT NOT NULL,
  course_id  INTEGER REFERENCES course(id) ON DELETE SET NULL,
  task_id    INTEGER REFERENCES review_task(id) ON DELETE SET NULL,
  source     TEXT NOT NULL DEFAULT 'auto',
  backfilled INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (day)
);
CREATE INDEX idx_review_checkin_day ON review_checkin(day);

CREATE TABLE review_weak_point (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  plan_id     INTEGER REFERENCES review_plan(id) ON DELETE SET NULL,
  round_id    INTEGER REFERENCES review_round(id) ON DELETE SET NULL,
  kp_id       INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  source      TEXT NOT NULL,
  text        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX idx_review_weak_course ON review_weak_point(course_id, status);

CREATE TABLE review_mindmap (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  round_id     INTEGER NOT NULL REFERENCES review_round(id) ON DELETE CASCADE,
  path         TEXT NOT NULL,
  format       TEXT NOT NULL DEFAULT 'json',
  sha256       TEXT,
  model        TEXT,
  generated_at INTEGER NOT NULL,
  UNIQUE (round_id)
);

CREATE TABLE review_ai_cache (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  plan_id      INTEGER NOT NULL REFERENCES review_plan(id) ON DELETE CASCADE,
  round_no     INTEGER NOT NULL,
  task_kind    TEXT NOT NULL,
  signature    TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  model        TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (plan_id, round_no, task_kind, signature)
);

CREATE TABLE review_completion (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  completed_at INTEGER NOT NULL,
  rounds       INTEGER NOT NULL DEFAULT 4,
  last_score   REAL,
  mindmap_path TEXT,
  note_path    TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (course_id)
);

INSERT OR IGNORE INTO setting (key, value, updated_at)
VALUES ('review.enroll_after', CAST(strftime('%s','now') AS TEXT), CAST(strftime('%s','now') AS INTEGER));
`;

/**
 * 0.6.19 复习暂停与线索推理：
 * - review_round.current_task_id 记住退出时停在哪一步，重新进入直接续上；
 * - review_clue 把思路链拆成一条条线索，chain_index 表示成立线索的先后，供导图承接；
 * - review_clue_attempt 记录判断尝试，只用于恢复与复盘，不暴露给作答接口。
 */
const REVIEW_CLUE_V12 = `
ALTER TABLE review_round ADD COLUMN current_task_id INTEGER;

UPDATE review_round SET current_task_id = (
  SELECT t.id FROM review_task t
  WHERE t.round_id = review_round.id AND t.status <> 'done'
  ORDER BY t.id ASC LIMIT 1
) WHERE status = 'in_progress';

CREATE TABLE review_clue (
  id           INTEGER PRIMARY KEY,
  task_id      INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id        INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  seq          INTEGER NOT NULL,
  chain_index  INTEGER,
  text         TEXT NOT NULL,
  is_valid     INTEGER NOT NULL,
  reason       TEXT,
  source_model TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (task_id, seq)
);
CREATE INDEX idx_review_clue_task ON review_clue(task_id, seq);

CREATE TABLE review_clue_attempt (
  id          INTEGER PRIMARY KEY,
  clue_id     INTEGER NOT NULL REFERENCES review_clue(id) ON DELETE CASCADE,
  task_id     INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  choice      TEXT NOT NULL CHECK (choice IN ('valid','invalid')),
  is_correct  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_review_clue_attempt_task ON review_clue_attempt(task_id, clue_id);
`;

/**
 * 0.6.22 多轮线索推理：
 * - round_index 把同一任务的线索拆成若干轮，旧数据默认 0，直接当作第一轮继续；
 * - 每轮独立生成成立项与同课程干扰项，点完本轮成立项才推进到下一轮；
 * - 旧进度不动：已点对的线索仍由 review_clue_attempt 恢复。
 */
const REVIEW_CLUE_V13 = `
ALTER TABLE review_clue ADD COLUMN round_index INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_review_clue_task_round ON review_clue(task_id, round_index, seq);
`;

/**
 * 桌面端时间不可靠：回答正文仍存原文，用 time_reliable 标记展示时是否剥视频时间码。
 * 默认 1（浏览器与通用对话）；已有桌面端课程会话按 thread → course 回填为 0。
 */
const CHAT_TIME_V14 = `
ALTER TABLE chat_message ADD COLUMN time_reliable INTEGER NOT NULL DEFAULT 1;

UPDATE chat_message SET time_reliable = 0
WHERE thread_id IN (
  SELECT t.id FROM chat_thread t
  JOIN course c ON c.id = t.course_id
  WHERE c.platform = 'bilibili_desktop'
);
`;

/**
 * 0.6.44 线索推理合成玩法（M1）：
 * - 合成台是未完成推理任务的默认路径，没有全局开关；已完成任务保留经典只读回放；
 * - review_infer_node / recipe / edge / attempt / progress 构成「推理台」底座，
 *   B 证据板连线与 C 推理链排序后续复用同一组表（relation 预留 support/refute/precede）；
 * - review_task.score：线索推理也要计分，roundScore 按 60% 练习 + 40% 推理 加权。
 *
 * 回滚（user_version 14，且确认没有进行中的合成任务）：
 *   DROP TABLE IF EXISTS review_infer_attempt;
 *   DROP TABLE IF EXISTS review_infer_edge;
 *   DROP TABLE IF EXISTS review_infer_recipe;
 *   DROP TABLE IF EXISTS review_infer_node;
 *   DROP TABLE IF EXISTS review_infer_progress;
 *   ALTER TABLE review_task DROP COLUMN score;
 *   PRAGMA user_version = 14;
 * 回滚脚本见 tools/db-rollback-review-infer.mjs。
 */
const REVIEW_INFER_V15 = `
CREATE TABLE IF NOT EXISTS review_infer_node (
  id           INTEGER PRIMARY KEY,
  task_id      INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  round_index  INTEGER NOT NULL,
  node_key     TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('fact','condition','claim','derived','distractor')),
  text         TEXT NOT NULL,
  kp_id        INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  origin       TEXT NOT NULL DEFAULT 'given' CHECK (origin IN ('given','derived')),
  state        TEXT NOT NULL DEFAULT 'raw' CHECK (state IN ('raw','used','rejected','derived')),
  slot         INTEGER,
  source       TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (task_id, round_index, node_key)
);
CREATE INDEX IF NOT EXISTS idx_infer_node_task ON review_infer_node(task_id, round_index, slot);

CREATE TABLE IF NOT EXISTS review_infer_recipe (
  id           INTEGER PRIMARY KEY,
  task_id      INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  round_index  INTEGER NOT NULL,
  recipe_key   TEXT NOT NULL,
  in_a         TEXT NOT NULL,
  in_b         TEXT NOT NULL,
  out_kind     TEXT NOT NULL CHECK (out_kind IN ('claim','derived')),
  out_text     TEXT NOT NULL,
  require_key  TEXT,
  reason       TEXT NOT NULL,
  evidence     TEXT,
  optional     INTEGER NOT NULL DEFAULT 0,
  source       TEXT,
  UNIQUE (task_id, round_index, recipe_key)
);

CREATE TABLE IF NOT EXISTS review_infer_edge (
  id          INTEGER PRIMARY KEY,
  task_id     INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  round_index INTEGER NOT NULL,
  from_key    TEXT NOT NULL,
  to_key      TEXT NOT NULL,
  relation    TEXT NOT NULL CHECK (relation IN ('combine','support','refute','precede')),
  recipe_key  TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (task_id, round_index, from_key, to_key, relation)
);

CREATE TABLE IF NOT EXISTS review_infer_attempt (
  id            INTEGER PRIMARY KEY,
  task_id       INTEGER NOT NULL REFERENCES review_task(id) ON DELETE CASCADE,
  round_index   INTEGER NOT NULL,
  in_a          TEXT NOT NULL,
  in_b          TEXT NOT NULL,
  result        TEXT NOT NULL CHECK (result IN ('ok','invalid','blocked','dup','self','foreign','softfail')),
  recipe_key    TEXT,
  stamina_after INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_infer_attempt_task ON review_infer_attempt(task_id, created_at);

CREATE TABLE IF NOT EXISTS review_infer_progress (
  task_id      INTEGER PRIMARY KEY REFERENCES review_task(id) ON DELETE CASCADE,
  stamina      INTEGER NOT NULL,
  stamina_max  INTEGER NOT NULL DEFAULT 5,
  hints_used   INTEGER NOT NULL DEFAULT 0,
  wrong_count  INTEGER NOT NULL DEFAULT 0,
  last_hint_at INTEGER,
  score        INTEGER,
  updated_at   INTEGER NOT NULL
);
`;

/** SQLite 没有 ADD COLUMN IF NOT EXISTS：仅当列不存在时补 review_task.score。 */
function addReviewTaskScore(db) {
  const columns = db.prepare('PRAGMA table_info(review_task)').all();
  if (!columns.some((column) => column.name === 'score')) {
    db.exec('ALTER TABLE review_task ADD COLUMN score INTEGER');
  }
}

/**
 * v15 数据地基：截图指标 / 会话归属 / 系列身份。
 * - slide 补 session_id 与画质指纹，事后可以解释“这张图为什么被判废”，也能按会话区分页；
 * - page_key 由采集端带会话命名空间（s<sessionId>:pN），新一集从 p1 重新开始；
 * - course 补 canonical_key 与身份解释字段，历史数据只回填标注，不拆分、不改 fingerprint；
 * - course_identity 记录同一个 canonical key 对应过哪些课程，冲突时保留多行。
 */
const IDENTITY_V15 = `
CREATE INDEX IF NOT EXISTS idx_slide_course_session ON slide(course_id, session_id, page_no);

CREATE INDEX IF NOT EXISTS idx_course_canonical ON course(canonical_key);
CREATE INDEX IF NOT EXISTS idx_course_mixed ON course(mixed_suspected);

CREATE TABLE IF NOT EXISTS course_identity (
  id              INTEGER PRIMARY KEY,
  canonical_key   TEXT NOT NULL,
  course_id       INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  layer           TEXT NOT NULL
                  CHECK (layer IN ('bvid','aid_cid','season_episode','title_episode','title_duration','title')),
  confidence      REAL NOT NULL,
  episode_no      INTEGER,
  bvid            TEXT,
  aid             INTEGER,
  cid             INTEGER,
  season_id       TEXT,
  duration_bucket INTEGER,
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  UNIQUE (canonical_key, course_id)
);
CREATE INDEX IF NOT EXISTS idx_course_identity_course ON course_identity(course_id);
CREATE INDEX IF NOT EXISTS idx_course_identity_key ON course_identity(canonical_key);
`;

const IDENTITY_V15_SLIDE_COLUMNS = [
  ['session_id', 'INTEGER REFERENCES session(id) ON DELETE SET NULL'],
  ['laplacian', 'REAL'],
  ['unique_colors', 'INTEGER'],
  ['dominant_ratio', 'REAL'],
  ['content_bbox_json', 'TEXT'],
  ['edge_count', 'INTEGER'],
  ['quality_reason', 'TEXT']
];

const IDENTITY_V15_COURSE_COLUMNS = [
  ['canonical_key', 'TEXT'],
  ['course_identity', "TEXT NOT NULL DEFAULT 'unknown'"],
  ['series_key', 'TEXT'],
  ['episode_no', 'INTEGER'],
  ['media_kind', 'TEXT'],
  ['identity_confidence', 'REAL'],
  ['identity_source', 'TEXT'],
  ['identity_conflict', 'INTEGER NOT NULL DEFAULT 0'],
  ['mixed_suspected', 'INTEGER NOT NULL DEFAULT 0']
];

/** 只补缺列：同一份库被重复执行、或列已由更新版本建好时都不报错 */
function addColumnsIfMissing(db, table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  for (const [name, ddl] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

/** v15 用函数式迁移：先补缺列再建表/索引，重复执行安全 */
function applyIdentityV15(db) {
  addColumnsIfMissing(db, 'slide', IDENTITY_V15_SLIDE_COLUMNS);
  addColumnsIfMissing(db, 'course', IDENTITY_V15_COURSE_COLUMNS);
  db.exec(IDENTITY_V15);
}

/** 回滚时只删确实存在的列：停在被单条分支升到 v15 的库可能还没有这些列 */
function dropColumnsIfExists(db, table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  for (const name of columns) {
    if (existing.has(name)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`);
  }
}

/** v15 数据地基回滚：只拆新增的列/表，不触碰任何历史行（列内容随列一起丢弃） */
function applyRollbackV15(db) {
  db.exec('DROP INDEX IF EXISTS idx_slide_course_session');
  dropColumnsIfExists(db, 'slide', [
    'session_id',
    'laplacian',
    'unique_colors',
    'dominant_ratio',
    'content_bbox_json',
    'edge_count',
    'quality_reason'
  ]);
  db.exec('DROP INDEX IF EXISTS idx_course_canonical');
  db.exec('DROP INDEX IF EXISTS idx_course_mixed');
  db.exec('DROP TABLE IF EXISTS course_identity');
  dropColumnsIfExists(db, 'course', [
    'canonical_key',
    'course_identity',
    'series_key',
    'episode_no',
    'media_kind',
    'identity_confidence',
    'identity_source',
    'identity_conflict',
    'mixed_suspected'
  ]);
}

/**
 * 0.6.44 学习周报：
 * - weekly_report 缓存一周的事实与文案；week_start 唯一，重新生成时覆盖；
 * - weekly_archive 是 append-only 的复习事件归档：打卡按月清理、第 4 轮清理会删计划/轮次/
 *   任务/薄弱点，删除前把要消失的明细写进这里，跨周后周报仍能复算；
 * - 两张表都只由周报聚合读写，不改写任何课程、字幕、知识点历史。
 */
const WEEKLY_V18 = `
CREATE TABLE IF NOT EXISTS weekly_report (
  id           INTEGER PRIMARY KEY,
  week_start   TEXT NOT NULL,
  week_end     TEXT NOT NULL,
  facts_json   TEXT NOT NULL,
  narrative    TEXT,
  model        TEXT,
  generated_at INTEGER NOT NULL,
  UNIQUE (week_start)
);
CREATE INDEX IF NOT EXISTS idx_weekly_report_start ON weekly_report(week_start DESC);

CREATE TABLE IF NOT EXISTS weekly_archive (
  id         INTEGER PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('checkin','task','weak','low_score')),
  day_key    TEXT NOT NULL,
  course_id  INTEGER,
  kp_id      INTEGER,
  ref_id     INTEGER,
  value      REAL,
  meta_json  TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_weekly_archive_day ON weekly_archive(day_key);
CREATE INDEX IF NOT EXISTS idx_weekly_archive_kind ON weekly_archive(kind, day_key);
`;

/**
 * 0.6.45 FSRS 影子排程（v19）：
 * - review_card / review_log 只挂 course 与 knowledge_point，**不挂 review_plan**：
 *   第 4 轮 finalizePlan 删计划/轮次/任务时卡片与日志必须留下，否则跨轮记忆状态断档；
 * - review_log.round_id / task_id 用 ON DELETE SET NULL，清理后日志仍可复算；
 * - fsrs_param 存固定版本的权重 JSON，缺失时由 review.mjs 用 FSRS-4.5 默认值兜底；
 * - 迁移把「正在复习（active plan）」课程的现存 active 知识点补成 new 卡（幂等，不覆盖已有卡）；
 *   已完成四轮的课程不自动补卡，避免给已结课内容制造到期队列。
 *
 * 回滚（19 → 18）：rollbackV19(db) 或手工执行
 *   DROP TABLE IF EXISTS review_log; DROP TABLE IF EXISTS review_card; DROP TABLE IF EXISTS fsrs_param;
 *   PRAGMA user_version = 18;
 * 只删这三张表，四轮计划、周报与课程数据保持原样。
 */
const FSRS_V19 = `
CREATE TABLE IF NOT EXISTS review_card (
  id             INTEGER PRIMARY KEY,
  course_id      INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id          INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  state          TEXT NOT NULL DEFAULT 'new'
                 CHECK (state IN ('new','learning','review','relearning','suspended')),
  stability      REAL,
  difficulty     REAL,
  due_at         INTEGER,
  last_review_at INTEGER,
  reps           INTEGER NOT NULL DEFAULT 0,
  lapses         INTEGER NOT NULL DEFAULT 0,
  elapsed_days   INTEGER NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  retrievability REAL,
  seeded_from    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (course_id, kp_id)
);
CREATE INDEX IF NOT EXISTS idx_review_card_due ON review_card(state, due_at);
CREATE INDEX IF NOT EXISTS idx_review_card_course ON review_card(course_id);

CREATE TABLE IF NOT EXISTS review_log (
  id               INTEGER PRIMARY KEY,
  card_id          INTEGER NOT NULL REFERENCES review_card(id) ON DELETE CASCADE,
  course_id        INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id            INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  rating           INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
  state_before     TEXT,
  stability_before REAL,
  difficulty_before REAL,
  stability_after  REAL,
  difficulty_after REAL,
  due_before       INTEGER,
  due_after        INTEGER,
  reviewed_at      INTEGER NOT NULL,
  duration_ms      INTEGER,
  source           TEXT NOT NULL CHECK (source IN ('task','standalone','exam','seed')),
  round_id         INTEGER REFERENCES review_round(id) ON DELETE SET NULL,
  task_id          INTEGER REFERENCES review_task(id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_log_card ON review_log(card_id, reviewed_at);
CREATE INDEX IF NOT EXISTS idx_review_log_course_time ON review_log(course_id, reviewed_at);

CREATE TABLE IF NOT EXISTS fsrs_param (
  id          INTEGER PRIMARY KEY,
  version     TEXT NOT NULL,
  params_json TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (version)
);
`;

/** 默认权重与 services/core/src/fsrs.mjs 的 DEFAULT_PARAMS 一致；迁移里只落版本行，计算仍以代码为准 */
const FSRS_V19_DEFAULT_PARAMS =
  '[0.4872,1.4003,3.7145,13.8206,5.1618,1.2298,0.8975,0.031,1.6474,0.1367,1.0461,2.1072,0.0793,0.3246,1.587,0.2272,2.8755]';

/** v19 迁移函数：建表后补默认参数行与 active plan 课程的新卡，重复执行安全 */
function applyFsrsV19(db) {
  db.exec(FSRS_V19);
  const now = Math.floor(Date.now() / 1000);
  db.prepare('INSERT OR IGNORE INTO fsrs_param (version, params_json, created_at) VALUES (?, ?, ?)').run(
    'fsrs-4.5',
    FSRS_V19_DEFAULT_PARAMS,
    now
  );
  db.exec(`
    INSERT OR IGNORE INTO review_card
      (course_id, kp_id, state, due_at, reps, lapses, elapsed_days, scheduled_days, seeded_from, created_at, updated_at)
    SELECT kp.course_id, kp.id, 'new', ${now}, 0, 0, 0, 0, 'seed', ${now}, ${now}
    FROM knowledge_point kp
    WHERE kp.state = 'active'
      AND EXISTS (SELECT 1 FROM review_plan p WHERE p.course_id = kp.course_id AND p.status = 'active')
      AND NOT EXISTS (SELECT 1 FROM review_card rc WHERE rc.course_id = kp.course_id AND rc.kp_id = kp.id)
  `);
}

/** v19 回滚：只拆本迁移新增的三张表，四轮与周报数据不动 */
function applyRollbackV19(db) {
  db.exec('DROP INDEX IF EXISTS idx_review_log_course_time');
  db.exec('DROP INDEX IF EXISTS idx_review_log_card');
  db.exec('DROP TABLE IF EXISTS review_log');
  db.exec('DROP INDEX IF EXISTS idx_review_card_course');
  db.exec('DROP INDEX IF EXISTS idx_review_card_due');
  db.exec('DROP TABLE IF EXISTS review_card');
  db.exec('DROP TABLE IF EXISTS fsrs_param');
}

/**
 * 0.6.45 笔记深度（P1）：知识点「讲解 / 例子 / 易错 / 关联 / 证据」。
 * - 只新建两张派生表，不回填、不改写任何历史行：knowledge_point 仍是用户手记与
 *   抽取链路的主表，检索、气泡、复习等高频读路径不受影响；
 * - 旧知识点没有 kp_note 时导出照旧走三段式，重新生成后才拿到讲解；
 * - 旧产物靠 FORMAT_REV / PACK_VERSION 升版变 stale 后重生成，不需要迁移旧数据；
 * - 迁移号定为 20：17 是导出 apkg / Markdown，18 是周报，19 是 FSRS 影子排程；
 *   本分支原来写的 18 与周报撞号，合入后顺延为 20，避免覆盖对方对象。
 * 回滚（确认没有进行中的导出）：
 *   DROP TABLE IF EXISTS kp_relation;
 *   DROP TABLE IF EXISTS kp_note;
 *   PRAGMA user_version = 19;
 */
const NOTE_DEPTH_V20 = `
CREATE TABLE IF NOT EXISTS kp_note (
  id                INTEGER PRIMARY KEY,
  course_id         INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id             INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  -- seed：抽取阶段留下的讲解草稿；detailed：导出时按证据重写的深度讲解
  template          TEXT NOT NULL CHECK (template IN ('seed','concise','detailed')),
  prompt_version    TEXT NOT NULL,
  explanation       TEXT,
  example_text      TEXT,
  example_kind      TEXT CHECK (example_kind IS NULL OR example_kind IN ('code','case','formula','none')),
  pitfalls_json     TEXT NOT NULL DEFAULT '[]',
  links_json        TEXT NOT NULL DEFAULT '[]',
  evidence_json     TEXT NOT NULL DEFAULT '[]',
  -- kp.updated_at + 证据签名 + prompt_version + template：命中即 0 次模型调用
  source_hash       TEXT NOT NULL,
  state             TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','partial','failed')),
  model             TEXT,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_cny          REAL NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE (kp_id, template)
);
CREATE INDEX IF NOT EXISTS idx_kp_note_course ON kp_note(course_id, template);
CREATE INDEX IF NOT EXISTS idx_kp_note_hash ON kp_note(source_hash);

CREATE TABLE IF NOT EXISTS kp_relation (
  id         INTEGER PRIMARY KEY,
  course_id  INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  from_kp_id INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  to_kp_id   INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('prerequisite','contrast','extension','same-topic')),
  reason     TEXT,
  confidence REAL,
  source     TEXT NOT NULL DEFAULT 'llm' CHECK (source IN ('llm','rule')),
  created_at INTEGER NOT NULL,
  UNIQUE (from_kp_id, to_kp_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_kp_relation_course ON kp_relation(course_id, from_kp_id);
CREATE INDEX IF NOT EXISTS idx_kp_relation_to ON kp_relation(to_kp_id, kind);
`;

/** v20 回滚：只拆笔记深度的两张派生表，知识点、产物与四轮数据不动 */
function applyRollbackV20(db) {
  db.exec('DROP INDEX IF EXISTS idx_kp_relation_to');
  db.exec('DROP INDEX IF EXISTS idx_kp_relation_course');
  db.exec('DROP TABLE IF EXISTS kp_relation');
  db.exec('DROP INDEX IF EXISTS idx_kp_note_hash');
  db.exec('DROP INDEX IF EXISTS idx_kp_note_course');
  db.exec('DROP TABLE IF EXISTS kp_note');
}

/**
 * 实践类课程复现题型（P0，v21）：
 * - course 增加五型分型结果、置信度、证据、人工/自动来源与提示时间；
 * - review_question 用 subtype 扩展题型（step_order / code_cloze），type 仍表示旧客户端
 *   的降级作答形态，CHECK 不动，避免重建表级联删除 review_answer；
 * - review_answer 增加判分来源、粘贴标记与用时；
 * - review_log 增加题型与题目 id，复用现有 FSRS 影子卡与日志，不新建影子表。
 *
 * 迁移只加列，重复执行安全。回滚：rollbackV21(db) 或手工
 *   ALTER TABLE ... DROP COLUMN ...；PRAGMA user_version = 20;
 */
const COURSE_FORM_V21 = [
  ['course', 'form_type', 'TEXT'],
  ['course', 'form_confidence', 'REAL'],
  ['course', 'form_signals_json', 'TEXT'],
  ['course', 'form_source', "TEXT NOT NULL DEFAULT 'auto'"],
  ['course', 'form_decided_at', 'INTEGER'],
  ['course', 'form_prompted_at', 'INTEGER'],
  ['review_question', 'subtype', 'TEXT'],
  ['review_question', 'payload_json', 'TEXT'],
  ['review_question', 'rubric_json', 'TEXT'],
  ['review_question', 'variant_seed', 'INTEGER'],
  ['review_question', 'code_lang', 'TEXT'],
  ['review_answer', 'duration_ms', 'INTEGER'],
  ['review_answer', 'judge_source', 'TEXT'],
  ['review_answer', 'pasted', 'INTEGER NOT NULL DEFAULT 0'],
  ['review_log', 'subtype', 'TEXT'],
  ['review_log', 'question_id', 'INTEGER'],
  ['review_log', 'meta_json', 'TEXT']
];

function applyCourseFormV21(db) {
  for (const [table, column, decl] of COURSE_FORM_V21) addColumnsIfMissing(db, table, [[column, decl]]);
}

function applyRollbackV21(db) {
  for (const table of ['review_log', 'review_answer', 'review_question', 'course']) {
    const columns = COURSE_FORM_V21.filter((item) => item[0] === table).map((item) => item[1]);
    dropColumnsIfExists(db, table, columns);
  }
}

/**
 * v22：artifact 增加复习题产物 kind。
 * artifact 没有入向外键，按 v17 的方式重建表；不要复用笔记的 anki_apkg / markdown，
 * 否则同一 (course_id, kind, base_rev) 会与笔记产物互相覆盖。
 */
const ARTIFACT_V4 = `
DROP TABLE IF EXISTS artifact_v4;
CREATE TABLE artifact_v4 (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary','anki_apkg','markdown','review_apkg','review_markdown')),
  path        TEXT NOT NULL,
  base_rev    INTEGER NOT NULL,
  bytes       INTEGER,
  sha256      TEXT,
  generated_at INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
  UNIQUE (course_id, kind, base_rev)
);
INSERT INTO artifact_v4 SELECT * FROM artifact;
DROP TABLE artifact;
ALTER TABLE artifact_v4 RENAME TO artifact;
`;

const ARTIFACT_V3_ROLLBACK = `
DROP TABLE IF EXISTS artifact_v4;
CREATE TABLE artifact_v4 (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary','anki_apkg','markdown')),
  path        TEXT NOT NULL,
  base_rev    INTEGER NOT NULL,
  bytes       INTEGER,
  sha256      TEXT,
  generated_at INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
  UNIQUE (course_id, kind, base_rev)
);
INSERT INTO artifact_v4
  SELECT * FROM artifact WHERE kind NOT IN ('review_apkg','review_markdown');
DROP TABLE artifact;
ALTER TABLE artifact_v4 RENAME TO artifact;
`;

function artifactAcceptsReviewKinds(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'artifact'").get();
  return Boolean(row && row.sql && row.sql.includes('review_apkg'));
}

function applyArtifactReviewKinds(db) {
  if (artifactAcceptsReviewKinds(db)) return;
  db.exec(ARTIFACT_V4);
}

/**
 * v24：合成台牌堆规则定稿。
 * - 体力按轮结算：progress 补 round_index 与 ended，扣到 0 当轮立即结束，不再回血；
 * - 只加列不重建表，老库升级后历史体力值继续可用（首轮读到时按当前轮次归位）；
 * - 幂等：列已存在时不动数据，二次 migrate 返回空；
 * - 回滚见 rollbackV24：删两列并退回 v23，行数与历史任务不受影响。
 *
 * 注意：v23 已被主线批次 1 的 review_code_lang_cache 占用，触达真实用户库的
 * 迁移必须顺延为 v24；挂在 v23 上的话，已是 v23 的库不会重跑，装到真机就缺列。
 */
function applyInferDeckRulesV24(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(review_infer_progress)').all().map((row) => row.name));
  if (!columns.size) return;
  let upgraded = false;
  if (!columns.has('round_index')) {
    db.exec('ALTER TABLE review_infer_progress ADD COLUMN round_index INTEGER NOT NULL DEFAULT 0');
    upgraded = true;
  }
  if (!columns.has('ended')) {
    db.exec('ALTER TABLE review_infer_progress ADD COLUMN ended INTEGER NOT NULL DEFAULT 0');
    upgraded = true;
  }
  // 旧版体力跨轮共用且归零回血；升级时统一回到满格，避免新规则下带着残血进轮。
  if (upgraded) db.exec('UPDATE review_infer_progress SET stamina = stamina_max, ended = 0, round_index = 0');
}

function applyRollbackV22(db) {
  if (!artifactAcceptsReviewKinds(db)) {
    db.exec("DELETE FROM artifact WHERE kind IN ('review_apkg','review_markdown')");
    return;
  }
  db.exec(ARTIFACT_V3_ROLLBACK);
}

/** v24 回滚：只删两列，历史 progress 行与体力保留。 */
function applyRollbackV24(db) {
  dropColumnsIfExists(db, 'review_infer_progress', ['ended', 'round_index']);
}

/** v23：代码补全按「知识点 + 语言」缓存模型生成结果，切换语言命中后不重复调用。 */
const CODE_LANG_CACHE_V23 = `
CREATE TABLE IF NOT EXISTS review_code_lang_cache (
  id           INTEGER PRIMARY KEY,
  course_id    INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id        INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  lang         TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  answer_json  TEXT NOT NULL,
  model        TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (course_id, kp_id, lang)
);
`;

const MIGRATIONS = [
  { version: 1, name: 'p1-schema', sql: BASE_SCHEMA },
  { version: 2, name: 'artifact-slides-pptx', sql: ARTIFACT_V2 },
  { version: 3, name: 'chat-client', sql: CHAT_V3 },
  { version: 4, name: 'rag-index', sql: RAG_V4 },
  { version: 5, name: 'manual-session', sql: MANUAL_V5 },
  { version: 6, name: 'page-signals-board', sql: PAGE_SIGNAL_V6 },
  { version: 7, name: 'float-notes-chat-source', sql: NOTES_V7 },
  { version: 8, name: 'course-series', sql: SERIES_V8 },
  { version: 9, name: 'course-season-fields', sql: SEASON_V9 },
  { version: 10, name: 'course-trash', sql: COURSE_TRASH_V10 },
  { version: 11, name: 'review-system', sql: REVIEW_V11 },
  { version: 12, name: 'review-clue-pause', sql: REVIEW_CLUE_V12 },
  { version: 13, name: 'review-clue-rounds', sql: REVIEW_CLUE_V13 },
  { version: 14, name: 'chat-time-reliable', sql: CHAT_TIME_V14 },
  { version: 15, name: 'review-inference-m1', sql: REVIEW_INFER_V15, run: addReviewTaskScore },
  // 合并说明：review 与 data 两条分支都曾叫 v15。保留 review 为 15，数据地基顺延为 16，
  // 这样 v14 旧库按 15→16 顺序一次升到位；两条迁移都写成幂等，重复执行安全。
  { version: 16, name: 'capture-metrics-identity', apply: applyIdentityV15 },
  // 合并说明：导出与周报两条分支都曾叫 v17。导出保持 17，周报顺延为 18；
  // 之后 FSRS 影子排程为 19、笔记深度为 20。四条迁移都幂等，停在被单条分支
  // 升到 18 或 19 的库由 migrate() 里的自愈分支补齐缺的对象（任意先后顺序都可）。
  { version: 17, name: 'artifact-export-kinds', apply: applyArtifactExportKinds },
  { version: 18, name: 'weekly-report', sql: WEEKLY_V18 },
  { version: 19, name: 'fsrs-shadow-schedule', apply: applyFsrsV19 },
  // 笔记深度分支原本占用 18（与周报撞号），合入 merge/final-main 后顺延为 20。
  { version: 20, name: 'kp-note-depth', sql: NOTE_DEPTH_V20 },
  { version: 21, name: 'course-form-practice-questions', apply: applyCourseFormV21 },
  { version: 22, name: 'artifact-review-kinds', apply: applyArtifactReviewKinds },
  { version: 23, name: 'review-code-lang-cache', sql: CODE_LANG_CACHE_V23 },
  { version: 24, name: 'review-infer-deck-rules', apply: applyInferDeckRulesV24 }
];

/** 升级前后要核对的关键表；表不存在时记 null（很旧的库还没有这些表） */
export const KEY_TABLES = [
  'course',
  'session',
  'slide',
  'transcript_segment',
  'knowledge_point',
  'kp_span',
  'course_identity'
];

export function tableRowCounts(db, tables = KEY_TABLES) {
  const exists = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  );
  const out = {};
  for (const table of tables) {
    out[table] = exists.has(table) ? Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n || 0) : null;
  }
  return out;
}

/** 迁移前备份：WAL 落盘后整文件拷贝，失败不阻断升级（只记日志） */
function backupDatabase(db, file, version, log) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const target = `${file}.v${version}-${stamp}.bak`;
    fs.copyFileSync(file, target);
    log('db', '迁移前已备份数据库', { from: version, backup: target });
    return target;
  } catch (err) {
    log('db', '迁移前备份失败，继续升级', { message: String(err.message || err) });
    return null;
  }
}

/**
 * 回滚 v15：只拆新增列/表，历史行数不变。仅允许在最新版本上回滚。
 * 回滚后 canonical_key / session_id 等新字段内容随列丢弃，旧字段与数据保持原样。
 */
export function rollbackV15(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 15) return { from: current, to: current, rolledBack: false };
  // 合并后数据地基是 v16，复习推理是 v15；两者都允许回滚数据地基，只拆本分支的对象。
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV15: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV15(db);
    db.exec('PRAGMA user_version = 14');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚到 v14', { countsBefore, countsAfter });
  return { from: current, to: 14, rolledBack: true, countsBefore, countsAfter };
}

/**
 * 回滚 v20：只拆笔记深度的两张派生表，知识点、产物与四轮/周报数据不动。
 * 仅允许在 v20 及之后的库上执行；重复调用是空操作。
 */
export function rollbackV20(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 20) return { from: current, to: current, rolledBack: false };
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV20: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  // 高版本先逐级回退，保证版本号与实际对象一致
  if (current > 21) rollbackV22(db, log);
  if (current > 20) rollbackV21(db, log);
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV20(db);
    db.exec('PRAGMA user_version = 19');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚笔记深度到 v19', { countsBefore, countsAfter });
  return { from: current, to: 19, rolledBack: true, countsBefore, countsAfter };
}

/**
 * 回滚 v24：只删合成台体力按轮结算的两列（round_index / ended），退回 v23。
 * 任务、节点、配方与 progress 行（含当前体力）都保留；重复调用是空操作。
 */
export function rollbackV24(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 24) return { from: current, to: current, rolledBack: false };
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV24: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV24(db);
    db.exec('PRAGMA user_version = 23');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚牌堆规则到 v23', { countsBefore, countsAfter });
  return { from: current, to: 23, rolledBack: true, countsBefore, countsAfter };
}

/**
 * 回滚 v22：只删除题产物 kind，把 artifact 表恢复成 v17 的 CHECK。
 * 复习题产物行会被删除，笔记 / Word / 计划产物保持原样；重复调用是空操作。
 * 库在 v24 时先回滚 v24，避免把版本号倒回 21 却留着体力列。
 */
export function rollbackV22(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 22) return { from: current, to: current, rolledBack: false };
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV22: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  if (current > 23) rollbackV24(db, log);
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV22(db);
    db.exec('PRAGMA user_version = 21');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚复习题产物类型到 v21', { countsBefore, countsAfter });
  return { from: current, to: 21, rolledBack: true, countsBefore, countsAfter };
}

/**
 * 回滚 v21：只拆五型分型与新题型列，历史行数与既有产物不动。
 * 库在 22 时先回滚 v22；重复调用是空操作。
 */
export function rollbackV21(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 21) return { from: current, to: current, rolledBack: false };
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV21: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  if (current > 21) rollbackV22(db, log);
  const from = 21;
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV21(db);
    db.exec('PRAGMA user_version = 20');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚课程分型与实践题型到 v20', { countsBefore, countsAfter });
  return { from, to: 20, rolledBack: true, countsBefore, countsAfter };
}

/**
 * 回滚 v19：只删 FSRS 影子排程的三张表，四轮计划、周报与历史行数不变。
 * 目标版本按库的实际版本动态判断：库还在 20（含笔记深度）时先回滚 v20 再拆 FSRS，
 * 避免留下 kp_note 却把 user_version 写成 18；重复调用是空操作。
 */
export function rollbackV19(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (current < 19) return { from: current, to: current, rolledBack: false };
  if (current > SCHEMA_VERSION) throw new Error(`rollbackV19: 当前版本 ${current}，超出本程序支持的 ${SCHEMA_VERSION}`);
  // 高版本先逐级回退到 19，保证版本号与实际对象一致
  if (current > 19) rollbackV20(db, log);
  const from = 19;
  const countsBefore = tableRowCounts(db);
  db.exec('BEGIN');
  try {
    applyRollbackV19(db);
    db.exec('PRAGMA user_version = 18');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const countsAfter = tableRowCounts(db);
  log('db', '已回滚 FSRS 影子排程到 v18', { countsBefore, countsAfter });
  return { from, to: 18, rolledBack: true, countsBefore, countsAfter };
}

export function migrate(db, log = () => {}) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  const applied = [];
  // 合并兼容：review 与 data 两条分支都曾把 user_version 写成 15。若本机库停在 15，
  // 它可能只跑过数据地基（没有 review_infer_*），这里幂等补跑一遍复习推理对象。
  if (current === 15) {
    db.exec('BEGIN');
    try {
      db.exec(REVIEW_INFER_V15);
      addReviewTaskScore(db);
      db.exec('COMMIT');
      log('db', '补齐合并前单分支 v15 的复习推理对象');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  // 合并兼容：导出与周报两条分支都曾把 user_version 写成 17。停在这类中间版本的库
  // 只跑过其中一条，这里把两条对象都幂等补跑一遍（artifact 重建有存在性判断，
  // 周报两表是 CREATE ... IF NOT EXISTS）；两种先后顺序都能补齐对方的表。
  if (current === 17) {
    db.exec('BEGIN');
    try {
      applyArtifactExportKinds(db);
      db.exec(WEEKLY_V18);
      db.exec('COMMIT');
      log('db', '补齐合并前单分支 v17 的导出产物类型与周报表');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  // 合并兼容：FSRS（19）与笔记深度（20）合入后，库可能停在 18 或 19：
  // - 18：v16 基线（导出+周报），或笔记深度分支按旧号 18 跑过（kp_note 已在）；
  // - 19：只跑过 FSRS，没有 kp_note / kp_relation。
  // 这里把四条迁移涉及的对象全部幂等补跑一遍（建表均 IF NOT EXISTS、补卡不覆盖），
  // 无论先跑哪条分支，都能把缺的对象补齐再继续推进到 SCHEMA_VERSION。
  if (current === 18 || current === 19) {
    db.exec('BEGIN');
    try {
      applyArtifactExportKinds(db);
      db.exec(WEEKLY_V18);
      applyFsrsV19(db);
      db.exec(NOTE_DEPTH_V20);
      db.exec('COMMIT');
      log('db', `补齐中间版本 v${current} 的导出/周报/FSRS/笔记深度对象`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.exec('BEGIN');
    try {
      if (migration.sql) db.exec(migration.sql);
      // 少量迁移需要条件判断（例如 SQLite 不支持 ADD COLUMN IF NOT EXISTS）
      if (typeof migration.run === 'function') migration.run(db);
      if (typeof migration.apply === 'function') migration.apply(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      applied.push(migration.name);
      log('db', `迁移完成 ${migration.name}`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return { from: current, to: Number(db.prepare('PRAGMA user_version').get().user_version || 0), applied };
}

export function openDatabase({ file, log = () => {} } = {}) {
  if (!file) throw new Error('openDatabase: 需要数据库文件路径');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA page_size = 4096;
  `);
  const from = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  // 只对已有的旧库做备份与行数核对；新库没有历史数据可保护
  const countsBefore = from > 0 ? tableRowCounts(db) : null;
  const backupPath = from > 0 && from < SCHEMA_VERSION ? backupDatabase(db, file, from, log) : null;
  const startedAt = Date.now();
  const result = migrate(db, log);
  const durationMs = Date.now() - startedAt;
  const countsAfter = result.applied.length ? tableRowCounts(db) : countsBefore;
  if (result.applied.length) {
    log('db', '迁移耗时与行数核对', { from: result.from, to: result.to, durationMs, countsBefore, countsAfter });
  }
  return {
    db,
    file,
    migration: { ...result, durationMs, backupPath, countsBefore, countsAfter }
  };
}
