/**
 * 学习周报：本地自然周（周一 00:00 起）的事实聚合、模板文案与可选润色。
 *
 * 口径纪律：
 * - v1 时长用 session 墙钟（单次 clamp 到 4 小时），明确标注“含暂停/挂机”，不冒充有效观看；
 * - 所有 epoch 秒先转本地日期，再按本地日切分跨天会话；
 * - 复习明细会被第 4 轮清理与按月打卡清理删除，删除前写入 weekly_archive（append-only），
 *   周报聚合会把归档与现存明细按 id 去重合并，跨周仍可复算；
 * - 默认本地模板，零模型调用；DeepSeek 只做可选措辞，数字必须与模板白名单一致，失败回退模板。
 */
import crypto from 'node:crypto';

const DAY_SEC = 86400;
const SESSION_CLAMP_SEC = 4 * 3600;
const MIN_SESSION_SEC = 60;
const STUDY_DAY_SEC = 600;
const WEEK_DAYS = 7;
const BUBBLE_CACHE_MS = 10 * 60 * 1000;

const WEEKLY_POLISH_SYSTEM = `你是学习周报的措辞编辑，只能改写给定的周报模板，不能改变任何事实。
规则：
1. 输出严格 JSON：{"text":"..."}，text 不超过 180 个汉字，一段话，不要换行。
2. 不得新增、删除、调换任何数字；模板里的每个数字都必须原样保留，且必须和它原本的单位（天/小时/分/个/门/份/次）搭配一致。
3. 不得新增模板之外的课程名、知识点、日期、比例或结论，不得评价学习效果，不得预测下周。
4. 可以调整语序、连接词和语气，让句子更像人写的周记；保留“含暂停/挂机”的口径说明。
5. 模板为空数据周时，按原意改写“还没有记录”，不要编造数字。`;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round(value, digits = 0) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function ymd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 本地日期键（YYYY-MM-DD）；非法时间返回 null */
export function localDateKey(epochSec) {
  const sec = Number(epochSec);
  if (!Number.isFinite(sec)) return null;
  return ymd(new Date(sec * 1000));
}

function parseDayKey(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export function addDaysKey(key, delta) {
  const date = parseDayKey(key);
  if (!date) return null;
  return ymd(new Date(date.getFullYear(), date.getMonth(), date.getDate() + Number(delta || 0)));
}

/** 本地自然周：周一为一周起点 */
export function weekStartOf(key) {
  const date = parseDayKey(key);
  if (!date) return null;
  const offset = (date.getDay() + 6) % 7;
  return ymd(new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset));
}

export function weekEndOf(weekStart) {
  return addDaysKey(weekStart, WEEK_DAYS);
}

function midnightSec(key) {
  const date = parseDayKey(key);
  return date ? Math.floor(date.getTime() / 1000) : null;
}

function resolveWeekStart(input, nowSec) {
  const raw = String(input || '').trim();
  const key = parseDayKey(raw) ? raw : localDateKey(nowSec);
  return weekStartOf(key);
}

function mmdd(key) {
  return String(key || '').slice(5);
}

function fmtDuration(seconds) {
  const sec = num(seconds);
  if (sec == null) return '—';
  const minutes = Math.round(sec / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function numbersIn(text) {
  return [...String(text || '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

function sameNumberSet(text, material) {
  const allow = new Set(numbersIn(material));
  return numbersIn(text).every((n) => allow.has(n));
}

/** 数字多重集必须完全一致：既不能新增，也不能省略模板里的日期/指标 */
function sameNumberMultiset(text, material) {
  const got = numbersIn(text).sort();
  const want = numbersIn(material).sort();
  if (got.length !== want.length) return false;
  return got.every((value, index) => value === want[index]);
}

function unitCounts(text) {
  const out = new Map();
  const re = /(\d+(?:\.\d+)?)\s*(天|小时|分钟|分|个|门|份|次)/g;
  for (const match of String(text || '').matchAll(re)) {
    const key = `${match[1]}${match[2]}`;
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

/** 数字与单位必须成对保持：防止模型把“4 天”改成“5 天”而数字集合仍然合法 */
function sameNumberUnits(text, material) {
  const want = unitCounts(material);
  const got = unitCounts(text);
  if (want.size === 0) return true;
  if (want.size !== got.size) return false;
  for (const [key, count] of want) if (got.get(key) !== count) return false;
  return true;
}

function parseJson(raw) {
  let text = String(raw || '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) text = text.slice(start, end + 1);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function stableFacts(facts) {
  if (!facts) return '';
  const clone = JSON.parse(JSON.stringify(facts));
  delete clone.generatedAt;
  return JSON.stringify(clone);
}

function factsHash(facts) {
  return crypto.createHash('sha1').update(stableFacts(facts)).digest('hex');
}

export function createWeekly({ store, llm = null, log = () => {}, now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (!store?.db) throw new Error('createWeekly: 需要 store.db');
  const db = store.db;
  let bubbleCache = null;

  function titleMaps() {
    const courses = new Map();
    for (const row of db.prepare('SELECT id, title FROM course').all()) {
      courses.set(Number(row.id), row.title || null);
    }
    return courses;
  }

  function kpTitleOf(kpId) {
    if (kpId == null) return null;
    const row = db.prepare('SELECT title FROM knowledge_point WHERE id = ?').get(Number(kpId));
    return row?.title || null;
  }

  /** 会话墙钟：只统计 duration≥60s 的会话，单次最多 4 小时，按本地日切分 */
  function sessionStats(startSec, endSec) {
    const rows = db
      .prepare(
        `SELECT id, started_at, ended_at FROM session
         WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)`
      )
      .all(endSec, startSec);
    const nowSec = now();
    const daySec = new Map();
    let total = 0;
    let count = 0;
    for (const row of rows) {
      const started = Number(row.started_at);
      const ended = row.ended_at == null ? nowSec : Number(row.ended_at);
      if (!Number.isFinite(started) || !Number.isFinite(ended)) continue;
      if (ended - started < MIN_SESSION_SEC) continue;
      const effectiveEnd = Math.min(ended, started + SESSION_CLAMP_SEC, endSec);
      let cursor = Math.max(started, startSec);
      if (effectiveEnd <= cursor) continue;
      count += 1;
      let guard = 0;
      while (cursor < effectiveEnd && guard < 400) {
        guard += 1;
        const key = localDateKey(cursor);
        const nextMidnight = midnightSec(addDaysKey(key, 1));
        const segEnd = Math.min(effectiveEnd, nextMidnight && nextMidnight > cursor ? nextMidnight : cursor + DAY_SEC);
        const seconds = Math.max(0, segEnd - cursor);
        daySec.set(key, (daySec.get(key) || 0) + seconds);
        total += seconds;
        cursor = segEnd;
      }
    }
    return { total, count, daySec };
  }

  function mergedCheckinDays(startKey, endKey) {
    const days = new Set();
    for (const row of db
      .prepare('SELECT day FROM review_checkin WHERE day >= ? AND day < ?')
      .all(startKey, endKey)) {
      if (row.day) days.add(row.day);
    }
    for (const row of db
      .prepare("SELECT day_key FROM weekly_archive WHERE kind = 'checkin' AND day_key >= ? AND day_key < ?")
      .all(startKey, endKey)) {
      if (row.day_key) days.add(row.day_key);
    }
    return days;
  }

  /** 现存任务与清理前归档按 task id 合并，避免重复计数，也避免清理后丢失 */
  function mergedTasks(startKey, endKey) {
    const map = new Map();
    const live = db
      .prepare(
        `SELECT t.id, t.day_key, t.status, t.required
         FROM review_task t
         JOIN review_round r ON r.id = t.round_id
         JOIN review_plan p ON p.id = r.plan_id AND p.status = 'active'
         WHERE t.day_key >= ? AND t.day_key < ?`
      )
      .all(startKey, endKey);
    for (const row of live) {
      map.set(Number(row.id), {
        dayKey: row.day_key,
        status: row.status,
        required: Boolean(Number(row.required))
      });
    }
    const archived = db
      .prepare("SELECT ref_id, day_key, meta_json FROM weekly_archive WHERE kind = 'task' AND day_key >= ? AND day_key < ?")
      .all(startKey, endKey);
    for (const row of archived) {
      const id = Number(row.ref_id);
      if (!id || map.has(id)) continue;
      let meta = {};
      try {
        meta = JSON.parse(row.meta_json || '{}') || {};
      } catch {
        meta = {};
      }
      map.set(id, {
        dayKey: row.day_key,
        status: String(meta.status || 'pending'),
        required: Boolean(Number(meta.required ?? 1))
      });
    }
    return map;
  }

  function taskPartial(startKey, endKey) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM review_round r
         JOIN review_plan p ON p.id = r.plan_id AND p.status = 'active'
         WHERE r.due_date >= ? AND r.due_date < ?
           AND r.status IN ('available','in_progress')
           AND NOT EXISTS (SELECT 1 FROM review_task t WHERE t.round_id = r.id)`
      )
      .get(startKey, endKey);
    return Number(row?.n || 0) > 0;
  }

  function completionStats(startSec, endSec) {
    return db
      .prepare(
        `SELECT rc.course_id, rc.completed_at, c.title
         FROM review_completion rc
         LEFT JOIN course c ON c.id = rc.course_id
         WHERE rc.completed_at >= ? AND rc.completed_at < ?
         ORDER BY rc.completed_at`
      )
      .all(startSec, endSec);
  }

  function artifactStats(startSec, endSec) {
    const rows = db
      .prepare(
        `SELECT kind, COUNT(*) AS n
         FROM artifact
         WHERE generated_at >= ? AND generated_at < ? AND state <> 'failed'
         GROUP BY kind`
      )
      .all(startSec, endSec);
    const byKind = {};
    let total = 0;
    for (const row of rows) {
      const n = Number(row.n || 0);
      byKind[row.kind] = n;
      total += n;
    }
    return { total, byKind };
  }

  function usageStats(startSec, endSec) {
    return db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(cost_cny), 0) AS cost FROM usage_event WHERE ts >= ? AND ts < ?')
      .get(startSec, endSec);
  }

  /** 薄弱章节：现存 weak_point / 低分作答 + 清理前归档，按记录 id 去重后按知识点聚合 */
  function weakStats(startKey, endKey, startSec, endSec) {
    const courses = titleMaps();
    const records = new Map();
    const liveWeak = db
      .prepare(
        `SELECT id, course_id, kp_id, text, status
         FROM review_weak_point
         WHERE (created_at >= ? AND created_at < ?) OR status = 'open'`
      )
      .all(startSec, endSec);
    for (const row of liveWeak) {
      records.set(`weak:${row.id}`, {
        courseId: row.course_id == null ? null : Number(row.course_id),
        kpId: row.kp_id == null ? null : Number(row.kp_id),
        text: row.text || null,
        courseTitle: courses.get(Number(row.course_id)) || null
      });
    }
    for (const row of db
      .prepare("SELECT * FROM weekly_archive WHERE kind = 'weak' AND day_key >= ? AND day_key < ?")
      .all(startKey, endKey)) {
      const key = `weak:${row.ref_id}`;
      if (records.has(key)) continue;
      let meta = {};
      try {
        meta = JSON.parse(row.meta_json || '{}') || {};
      } catch {
        meta = {};
      }
      if (meta.status === 'resolved') continue;
      records.set(key, {
        courseId: row.course_id == null ? null : Number(row.course_id),
        kpId: row.kp_id == null ? null : Number(row.kp_id),
        text: meta.text || null,
        courseTitle: meta.courseTitle || courses.get(Number(row.course_id)) || null
      });
    }

    const liveAnswers = db
      .prepare(
        `SELECT a.id, q.course_id, q.kp_id
         FROM review_answer a
         JOIN review_question q ON q.id = a.question_id
         WHERE a.created_at >= ? AND a.created_at < ? AND a.score < 0.6`
      )
      .all(startSec, endSec);
    for (const row of liveAnswers) {
      records.set(`answer:${row.id}`, {
        courseId: row.course_id == null ? null : Number(row.course_id),
        kpId: row.kp_id == null ? null : Number(row.kp_id),
        text: null,
        courseTitle: courses.get(Number(row.course_id)) || null
      });
    }
    for (const row of db
      .prepare("SELECT * FROM weekly_archive WHERE kind = 'low_score' AND day_key >= ? AND day_key < ?")
      .all(startKey, endKey)) {
      const key = `answer:${row.ref_id}`;
      if (records.has(key)) continue;
      let meta = {};
      try {
        meta = JSON.parse(row.meta_json || '{}') || {};
      } catch {
        meta = {};
      }
      records.set(key, {
        courseId: row.course_id == null ? null : Number(row.course_id),
        kpId: row.kp_id == null ? null : Number(row.kp_id),
        text: meta.text || null,
        courseTitle: meta.courseTitle || courses.get(Number(row.course_id)) || null
      });
    }

    const groups = new Map();
    for (const record of records.values()) {
      const groupKey = `${record.courseId || 0}:${record.kpId || 0}:${record.text || ''}`;
      const title = record.kpId ? kpTitleOf(record.kpId) : null;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.count += 1;
      } else {
        groups.set(groupKey, {
          courseId: record.courseId,
          courseTitle: record.courseTitle,
          kpId: record.kpId,
          kpTitle: title || record.text || '未标注知识点',
          count: 1
        });
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || String(a.kpTitle).localeCompare(String(b.kpTitle))).slice(0, 3);
  }

  function reviewApplicable() {
    if (db.prepare('SELECT 1 AS x FROM review_plan LIMIT 1').get()) return true;
    if (db.prepare('SELECT 1 AS x FROM review_completion LIMIT 1').get()) return true;
    if (db.prepare('SELECT 1 AS x FROM weekly_archive LIMIT 1').get()) return true;
    return false;
  }

  function computeCore(weekStart) {
    const startKey = weekStart;
    const endKey = weekEndOf(startKey);
    const startSec = midnightSec(startKey);
    const endSec = midnightSec(endKey);

    const sessions = sessionStats(startSec, endSec);
    const sessionDays = new Set([...sessions.daySec.entries()].filter(([, sec]) => sec >= STUDY_DAY_SEC).map(([day]) => day));
    const checkinDays = mergedCheckinDays(startKey, endKey);
    const tasks = mergedTasks(startKey, endKey);
    const doneTaskDays = new Set();
    let taskDue = 0;
    let taskDone = 0;
    for (const task of tasks.values()) {
      if (!task.required) continue;
      taskDue += 1;
      if (task.status === 'done') {
        taskDone += 1;
        if (task.dayKey) doneTaskDays.add(task.dayKey);
      }
    }

    const studyDays = new Set([...sessionDays, ...checkinDays, ...doneTaskDays]);
    const kp = db
      .prepare(
        `SELECT COUNT(DISTINCT course_id || ':' || content_hash) AS n
         FROM knowledge_point WHERE state = 'active' AND created_at >= ? AND created_at < ?`
      )
      .get(startSec, endSec);
    const superseded = db
      .prepare(
        `SELECT COUNT(DISTINCT course_id || ':' || content_hash) AS n
         FROM knowledge_point WHERE state = 'superseded' AND updated_at >= ? AND updated_at < ?`
      )
      .get(startSec, endSec);
    const completions = completionStats(startSec, endSec);
    const artifacts = artifactStats(startSec, endSec);
    const usage = usageStats(startSec, endSec);
    const weak = weakStats(startKey, endKey, startSec, endSec);
    const applicable = reviewApplicable();

    const checkinCount = checkinDays.size;
    const onSite = sessions.count > 0 ? Math.round(sessions.total) : null;
    const hasData =
      sessions.count > 0 ||
      checkinCount > 0 ||
      taskDue > 0 ||
      Number(kp?.n || 0) > 0 ||
      Number(superseded?.n || 0) > 0 ||
      completions.length > 0 ||
      artifacts.total > 0 ||
      Number(usage?.n || 0) > 0 ||
      weak.length > 0;

    const facts = {
      weekStart: startKey,
      weekEnd: endKey,
      days: WEEK_DAYS,
      daysElapsed: Math.min(WEEK_DAYS, Math.max(0, Math.round((now() - startSec) / DAY_SEC)) + 1),
      generatedAt: now(),
      hasData,
      session: {
        onSiteSeconds: onSite,
        minutes: onSite == null ? null : Math.round(onSite / 60),
        sessionCount: sessions.count,
        // 口径必须显式暴露，避免 UI 把墙钟写成“有效学习”
        includesIdle: true,
        label: '会话墙钟，含暂停/挂机'
      },
      study: {
        days: hasData ? studyDays.size : null,
        dayKeys: hasData ? [...studyDays].sort() : [],
        fromSessions: [...sessionDays].sort(),
        fromCheckins: [...checkinDays].sort(),
        fromTasks: [...doneTaskDays].sort()
      },
      kp: {
        added: hasData ? Number(kp?.n || 0) : null,
        superseded: hasData ? Number(superseded?.n || 0) : null
      },
      checkin: {
        days: hasData ? checkinCount : null,
        total: WEEK_DAYS,
        rate: applicable ? round(checkinCount / WEEK_DAYS, 3) : null
      },
      task: {
        done: hasData ? taskDone : null,
        due: hasData ? taskDue : null,
        rate: taskDue > 0 ? round(taskDone / taskDue, 3) : null,
        partial: taskPartial(startKey, endKey)
      },
      completion: {
        count: applicable ? completions.length : null,
        courses: completions.map((row) => ({ courseId: Number(row.course_id), title: row.title || null }))
      },
      weak,
      artifacts: {
        total: hasData ? artifacts.total : null,
        byKind: artifacts.byKind
      },
      cost: {
        cny: Number(usage?.n || 0) > 0 ? round(Number(usage?.cost || 0), 4) : null
      }
    };
    return facts;
  }

  function compute(weekStart) {
    const facts = computeCore(weekStart);
    const prevStart = addDaysKey(weekStart, -WEEK_DAYS);
    const prev = computeCore(prevStart);
    const delta = (current, before) => {
      if (current == null || before == null) return null;
      return round(current - before, 3);
    };
    facts.compare = {
      weekStart: prevStart,
      sessionSeconds: { prev: prev.session.onSiteSeconds, delta: delta(facts.session.onSiteSeconds, prev.session.onSiteSeconds) },
      studyDays: { prev: prev.study.days, delta: delta(facts.study.days, prev.study.days) },
      kpAdded: { prev: prev.kp.added, delta: delta(facts.kp.added, prev.kp.added) },
      checkinDays: { prev: prev.checkin.days, delta: delta(facts.checkin.days, prev.checkin.days) },
      completionCount: { prev: prev.completion.count, delta: delta(facts.completion.count, prev.completion.count) },
      artifactTotal: { prev: prev.artifacts.total, delta: delta(facts.artifacts.total, prev.artifacts.total) },
      costCny: { prev: prev.cost.cny, delta: delta(facts.cost.cny, prev.cost.cny) }
    };
    return facts;
  }

  function buildNarrative(facts) {
    const range = `${mmdd(facts.weekStart)} 至 ${mmdd(addDaysKey(facts.weekEnd, -1))}`;
    if (!facts.hasData) return `本周（${range}）还没有可统计的学习记录。`;
    const parts = [];
    if (facts.study.days != null) parts.push(`学习 ${facts.study.days} 天`);
    if (facts.session.onSiteSeconds != null) {
      parts.push(`在场 ${fmtDuration(facts.session.onSiteSeconds)}（会话墙钟，含暂停/挂机）`);
    }
    if (facts.kp.added != null && facts.kp.added > 0) parts.push(`新增 ${facts.kp.added} 个知识点`);
    if (facts.kp.superseded) parts.push(`有 ${facts.kp.superseded} 个知识点被替换`);
    if (facts.checkin.rate != null) parts.push(`复习打卡 ${facts.checkin.days}/${WEEK_DAYS} 天`);
    if (facts.task.rate != null) parts.push(`复习任务完成 ${facts.task.done}/${facts.task.due}`);
    if (facts.completion.count) parts.push(`完成 ${facts.completion.count} 门课的四轮复习`);
    if (facts.artifacts.total) parts.push(`生成 ${facts.artifacts.total} 份资料`);
    if (facts.weak.length) {
      const top = facts.weak
        .slice(0, 3)
        .map((item) => `${item.kpTitle}（${item.count} 次）`)
        .join('、');
      parts.push(`薄弱章节：${top}`);
    }
    return `本周（${range}）${parts.join('；')}。`;
  }

  async function polish(template, facts) {
    if (!llm || typeof llm.jsonChat !== 'function') return { ok: false, reason: 'LLM_UNAVAILABLE' };
    try {
      if (llm.keyInfo && !llm.keyInfo()?.ready) return { ok: false, reason: 'LLM_NOT_READY' };
    } catch {
      return { ok: false, reason: 'LLM_NOT_READY' };
    }
    let result;
    try {
      result = await llm.jsonChat({
        messages: [
          { role: 'system', content: WEEKLY_POLISH_SYSTEM },
          { role: 'user', content: JSON.stringify({ template, facts }) }
        ],
        maxTokens: 420,
        temperature: 0.4,
        timeoutMs: 12000
      });
    } catch (err) {
      return { ok: false, reason: err?.code || 'LLM_FAILED' };
    }
    const json = parseJson(result?.content);
    const text = String(json?.text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return { ok: false, reason: 'EMPTY' };
    if (text.length > 240) return { ok: false, reason: 'TOO_LONG' };
    if (!sameNumberSet(text, template)) return { ok: false, reason: 'NUMBER_NOT_IN_TEMPLATE' };
    if (!sameNumberUnits(text, template)) return { ok: false, reason: 'NUMBER_UNIT_CHANGED' };
    if (!sameNumberMultiset(text, template)) return { ok: false, reason: 'NUMBER_SET_CHANGED' };
    return { ok: true, text, model: result?.model || null };
  }

  function get({ weekStart } = {}) {
    const start = resolveWeekStart(weekStart, now());
    const facts = compute(start);
    const template = buildNarrative(facts);
    let narrative = template;
    let model = null;
    let cached = false;
    const row = db.prepare('SELECT * FROM weekly_report WHERE week_start = ?').get(start);
    if (row?.narrative) {
      try {
        const stored = JSON.parse(row.facts_json);
        if (stableFacts(stored) === stableFacts(facts)) {
          narrative = row.narrative;
          model = row.model || null;
          cached = true;
        }
      } catch {
        cached = false;
      }
    }
    return {
      ok: true,
      weekStart: start,
      weekEnd: facts.weekEnd,
      facts,
      narrative,
      template,
      model,
      cached,
      hash: factsHash(facts),
      generatedAt: row?.generated_at == null ? null : Number(row.generated_at)
    };
  }

  async function generate({ weekStart, useLlm = false } = {}) {
    const start = resolveWeekStart(weekStart, now());
    const facts = compute(start);
    const template = buildNarrative(facts);
    let narrative = template;
    let model = null;
    let llmInfo = { used: false, ok: false, reason: null };
    if (useLlm) {
      const polished = await polish(template, facts);
      if (polished.ok) {
        narrative = polished.text;
        model = polished.model;
        llmInfo = { used: true, ok: true, reason: null };
      } else {
        llmInfo = { used: true, ok: false, reason: polished.reason };
        log('weekly', '润色回退模板', { weekStart: start, reason: polished.reason });
      }
    }
    const ts = now();
    db.prepare(
      `INSERT INTO weekly_report (week_start, week_end, facts_json, narrative, model, generated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(week_start) DO UPDATE SET
         week_end = excluded.week_end,
         facts_json = excluded.facts_json,
         narrative = excluded.narrative,
         model = excluded.model,
         generated_at = excluded.generated_at`
    ).run(start, facts.weekEnd, JSON.stringify(facts), narrative, model, ts);
    return {
      ok: true,
      weekStart: start,
      weekEnd: facts.weekEnd,
      facts,
      narrative,
      template,
      model,
      cached: false,
      llm: llmInfo,
      hash: factsHash(facts),
      generatedAt: ts
    };
  }

  /** 打卡按月清理前调用：把即将删除的打卡日写入归档（append-only） */
  function archiveCheckinsBefore(beforeDay) {
    const rows = db.prepare('SELECT day, course_id, backfilled FROM review_checkin WHERE day < ?').all(String(beforeDay));
    if (!rows.length) return 0;
    const insert = db.prepare(
      `INSERT OR IGNORE INTO weekly_archive
         (dedupe_key, kind, day_key, course_id, kp_id, ref_id, value, meta_json, created_at)
       VALUES (?, 'checkin', ?, ?, NULL, NULL, ?, ?, ?)`
    );
    const ts = now();
    for (const row of rows) {
      insert.run(
        `checkin:${row.day}`,
        row.day,
        row.course_id == null ? null : Number(row.course_id),
        Number(row.backfilled || 0),
        JSON.stringify({ backfilled: Boolean(Number(row.backfilled || 0)) }),
        ts
      );
    }
    return rows.length;
  }

  /** 第 4 轮完成、计划/轮次/任务/薄弱点即将级联删除前调用 */
  function archivePlan(planId) {
    const id = Number(planId);
    if (!id) return 0;
    const plan = db.prepare('SELECT * FROM review_plan WHERE id = ?').get(id);
    if (!plan) return 0;
    const courseId = Number(plan.course_id);
    const course = db.prepare('SELECT title FROM course WHERE id = ?').get(courseId);
    const insert = db.prepare(
      `INSERT OR IGNORE INTO weekly_archive
         (dedupe_key, kind, day_key, course_id, kp_id, ref_id, value, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const ts = now();
    let archived = 0;

    const tasks = db
      .prepare(
        `SELECT t.id, t.day_key, t.status, t.required, t.kind, t.score
         FROM review_task t
         JOIN review_round r ON r.id = t.round_id
         WHERE r.plan_id = ?`
      )
      .all(id);
    for (const task of tasks) {
      insert.run(
        `task:${task.id}`,
        'task',
        task.day_key,
        courseId,
        null,
        Number(task.id),
        task.score == null ? null : Number(task.score),
        JSON.stringify({
          status: task.status,
          required: Number(task.required),
          kind: task.kind,
          score: task.score == null ? null : Number(task.score)
        }),
        ts
      );
      archived += 1;
    }

    const weak = db.prepare('SELECT * FROM review_weak_point WHERE course_id = ?').all(courseId);
    for (const item of weak) {
      const kpTitle = item.kp_id == null ? null : kpTitleOf(item.kp_id);
      insert.run(
        `weak:${item.id}`,
        'weak',
        localDateKey(Number(item.created_at)),
        courseId,
        item.kp_id == null ? null : Number(item.kp_id),
        Number(item.id),
        null,
        JSON.stringify({
          text: item.text,
          status: item.status,
          kpTitle,
          courseTitle: course?.title || null
        }),
        ts
      );
      archived += 1;
    }

    const answers = db
      .prepare(
        `SELECT a.id, a.score, a.created_at, q.kp_id, q.course_id
         FROM review_answer a
         JOIN review_question q ON q.id = a.question_id
         JOIN review_task t ON t.id = q.task_id
         WHERE t.course_id = ? AND a.score < 0.6`
      )
      .all(courseId);
    for (const answer of answers) {
      insert.run(
        `answer:${answer.id}`,
        'low_score',
        localDateKey(Number(answer.created_at)),
        answer.course_id == null ? null : Number(answer.course_id),
        answer.kp_id == null ? null : Number(answer.kp_id),
        Number(answer.id),
        answer.score == null ? null : Number(answer.score),
        JSON.stringify({
          text: null,
          kpTitle: answer.kp_id == null ? null : kpTitleOf(answer.kp_id),
          courseTitle: course?.title || null
        }),
        ts
      );
      archived += 1;
    }
    return archived;
  }

  /** 桌宠一句话：只给当前周的最小事实面，10 分钟内复用，避免每次气泡都跑聚合 */
  function bubbleFacts(nowMs = Date.now()) {
    const sec = Math.floor(nowMs / 1000);
    const start = weekStartOf(localDateKey(sec));
    if (bubbleCache && bubbleCache.weekStart === start && nowMs - bubbleCache.at < BUBBLE_CACHE_MS) {
      return bubbleCache.value;
    }
    const facts = computeCore(start);
    const value = facts.hasData
      ? {
          studyDays: facts.study.days,
          minutes: facts.session.onSiteSeconds == null ? null : Math.round(facts.session.onSiteSeconds / 60),
          kpAdded: facts.kp.added,
          checkinDays: facts.checkin.days,
          checkinTotal: WEEK_DAYS,
          weakTitle: facts.weak[0]?.kpTitle || null
        }
      : null;
    bubbleCache = { weekStart: start, at: nowMs, value };
    return value;
  }

  return {
    get,
    generate,
    compute,
    buildNarrative,
    archiveCheckinsBefore,
    archivePlan,
    bubbleFacts,
    weekStartOf
  };
}
