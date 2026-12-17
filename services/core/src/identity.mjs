/**
 * 课程身份（v15 数据地基）。
 *
 * 现状：桌面端的课程唯一标识是窗口标题（p1.desktopFingerprint），
 * 同名系列的不同集会命中同一条 course，把两集内容合并；标题一变又会拆成两门课。
 *
 * 这里把身份拆成可解释的分层 canonical key，优先级：
 *   bvid > aid+cid > season+集数 > 标题+集数 > 标题+时长桶 > 标题
 * 强媒体 id（bvid / aid+cid / season+集数）视为稳定身份，重复观看一律续用同一课程；
 * 标题类身份在「时长差 > 5%」或「会话间隔 > 6 小时」时不再自动合并，另建课程并标记冲突。
 *
 * 历史数据只标注、不拆分：canonical_key 为空时由 backfillIdentity 幂等回填，
 * 命中多重证据的课程标 mixed_suspected。
 */

/** 时长差容忍：超过 5% 视为不是同一集 */
export const IDENTITY_DURATION_TOLERANCE = 0.05;
/** 会话间隔：超过 6 小时的不同次采集不再自动合并 */
export const IDENTITY_GAP_MS = 6 * 60 * 60 * 1000;
/** 标题+时长桶的桶宽：10 分钟 */
export const DURATION_BUCKET_MS = 10 * 60 * 1000;

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };

/** 中文数字转整数：支持「十二」「二十三」「一百零五」这类常见集数写法 */
export function chineseToNumber(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const ch of s) {
    if (CN_DIGIT[ch] != null) {
      digit = CN_DIGIT[ch];
    } else if (CN_UNIT[ch] != null) {
      const unit = CN_UNIT[ch];
      section += (digit || 1) * unit;
      digit = 0;
    } else {
      return null;
    }
  }
  total = section + digit;
  return total > 0 ? total : null;
}

function stripNoise(text) {
  return String(text || '')
    // 全角转半角数字
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // 站点后缀、清晰度与常见营销词
    .replace(/[-_|·—]?\s*哔哩哔哩.*$/i, '')
    .replace(/\b(?:1080p|720p|4k|8k|高清|超清|蓝光|完整版|合集)\b/gi, '')
    .trim();
}

/**
 * 去掉分集序号前缀："036-配合@Builder注解" → "配合@Builder注解"。
 * 只认 1~3 位数字 + 分隔符开头（避免把 2026 这类年份当集数），
 * 《合集》《全集》这类没有数字前缀的标题原样保留。
 */
export function stripEpisodePrefix(rawTitle) {
  const s = String(rawTitle || '').trim();
  const m = s.match(/^0*([0-9]{1,3})\s*[-_.、．]\s*(?=\S)/);
  return m ? s.slice(m[0].length) : s;
}

/** 从 B 站 URL 读取分 P 序号（?p=47 → 47），读不到返回 null */
export function pageFromUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ''));
    const p = Number(url.searchParams.get('p') || 0);
    return Number.isFinite(p) && p > 1 ? Math.floor(p) : null;
  } catch {
    return null;
  }
}

/**
 * 标题归一化：去掉集数标记、标点与空白，只留作品名。
 * 归一化结果直接参与 canonical key，必须稳定，不能依赖 OCR 之外的随机因素。
 */
export function normalizeTitle(rawTitle) {
  const cleaned = stripEpisodePrefix(stripNoise(rawTitle))
    .replace(/[\s\u3000]+/g, '')
    .replace(/[【】\[\]（）()「」『』<>《》"'“”‘’]/g, '')
    .replace(/[,.，。:：;；!！?？~～、\/\\+*_—\-|]/g, '')
    .toLowerCase();
  // 去掉集数标记本身，保留作品名（"线性代数第3讲" → "线性代数"）
  const withoutEpisode = cleaned
    .replace(/第[0-9一二三四五六七八九十百零〇两]{1,6}[集讲课节期回话篇]/g, '')
    .replace(/(?:^|[^a-z])(?:ep|e|p|part)[0-9]{1,4}/g, '')
    .replace(/[\(（][0-9]{1,3}[\)）]/g, '');
  return (withoutEpisode || cleaned).slice(0, 120);
}

/**
 * 解析集数。返回 { episode, marker }，解析不到返回 { episode: null, marker: null }。
 * 只认明确写法，避免把「第2章 第3节」这类章节数字当成集数（取最后一个“集/讲/课/期/回/话”）。
 */
export function parseEpisode(rawTitle) {
  const text = stripNoise(rawTitle);
  const patterns = [
    { re: /^0*([0-9]{1,3})\s*[-_.、．]\s*(?=\S)/g, kind: 'prefix' },
    { re: /第\s*([0-9]{1,4}|[一二三四五六七八九十百零〇两]{1,6})\s*[集讲课期回话]/g, kind: 'cn-episode' },
    { re: /(?:^|[^a-z])(?:ep|part|e)\s*[\.\-_]?\s*([0-9]{1,4})(?![0-9])/gi, kind: 'ep' },
    { re: /(?:^|[^a-z])p\s*[\.\-_]?\s*([0-9]{1,4})(?![0-9])/gi, kind: 'p' },
    { re: /[\(（]\s*([0-9]{1,3})\s*[\)）]\s*$/g, kind: 'paren' },
    { re: /(?:^|[\s\-—_|])([0-9]{1,3})\s*$/g, kind: 'tail' }
  ];
  for (const { re, kind } of patterns) {
    let last = null;
    for (const m of text.matchAll(re)) last = m;
    if (!last) continue;
    const value = chineseToNumber(last[1]);
    if (value && value > 0 && value <= 999) {
      return { episode: value, marker: `${kind}:${last[1]}` };
    }
  }
  return { episode: null, marker: null };
}

/** 从标题/URL 里取 BV 号 */
export function extractBvid(text) {
  const m = String(text || '').match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

/** 从标题/URL 里取 av 号 */
export function extractAvid(text) {
  const m = String(text || '').match(/(?:^|[^0-9a-z])av(\d{1,12})(?![0-9])/i);
  return m ? Number(m[1]) : null;
}

/** 时长桶：10 分钟一档；没有时长返回 null */
export function durationBucket(durationMs) {
  const ms = Number(durationMs) || 0;
  if (ms <= 0) return null;
  return Math.floor(ms / DURATION_BUCKET_MS);
}

/**
 * 解析课程身份。
 * @param {{title?:string, url?:string, aid?:number|null, cid?:number|null, bvid?:string|null,
 *          seasonId?:string|null, episode?:number|null, durationMs?:number|null}} input
 */
export function resolveIdentity(input = {}) {
  const title = String(input.title || '').trim();
  const url = String(input.url || '');
  const bvid = input.bvid || extractBvid(url) || extractBvid(title);
  const aid = Number(input.aid) || extractAvid(url) || null;
  const cid = Number(input.cid) || null;
  const seasonId = input.seasonId == null || input.seasonId === '' ? null : String(input.seasonId);
  // 分 P 序号：优先用调用方给的（扩展上报的当前页），其次从 URL 的 ?p= 读取
  const page = Number(input.page) > 0 ? Math.floor(Number(input.page)) : pageFromUrl(url);
  const parsed = input.episode != null ? { episode: Number(input.episode), marker: 'payload' } : parseEpisode(title);
  const episode = parsed.episode;
  const titleKey = normalizeTitle(title);
  const bucket = durationBucket(input.durationMs);

  const base = {
    titleKey,
    episodeNo: episode != null ? episode : page && page > 1 ? page : null,
    marker: parsed.marker,
    durationBucket: bucket,
    bvid: bvid || null,
    aid,
    cid,
    seasonId,
    page: page || null
  };

  if (bvid) {
    // 同一个 BV 的不同分 P 是不同集：p>1 时 canonical key 带上分 P；
    // p=1 或读不到 p 沿用旧的 bvid:<bvid>，兼容历史课程数据。
    const canonicalKey = page && page > 1 ? `bvid:${bvid}#p${page}` : `bvid:${bvid}`;
    return { ...base, canonicalKey, layer: 'bvid', confidence: 1, stable: true, mediaKind: 'video' };
  }
  if (aid) {
    return {
      ...base,
      canonicalKey: cid ? `av:${aid}:${cid}` : `av:${aid}`,
      layer: 'aid_cid',
      confidence: cid ? 0.98 : 0.95,
      stable: true,
      mediaKind: 'video'
    };
  }
  if (seasonId && episode != null) {
    return {
      ...base,
      canonicalKey: `season:${seasonId}:ep${episode}`,
      layer: 'season_episode',
      confidence: 0.9,
      stable: true,
      mediaKind: 'season'
    };
  }
  if (titleKey && episode != null) {
    return {
      ...base,
      canonicalKey: `title:${titleKey}:ep${episode}`,
      layer: 'title_episode',
      confidence: 0.75,
      stable: false,
      mediaKind: 'title'
    };
  }
  if (titleKey && bucket != null) {
    return {
      ...base,
      canonicalKey: `title:${titleKey}:dur${bucket}`,
      layer: 'title_duration',
      confidence: 0.55,
      stable: false,
      mediaKind: 'title'
    };
  }
  if (titleKey) {
    return {
      ...base,
      canonicalKey: `title:${titleKey}`,
      layer: 'title',
      confidence: 0.35,
      stable: false,
      mediaKind: 'title'
    };
  }
  return { ...base, canonicalKey: null, layer: null, confidence: 0, stable: false, mediaKind: 'unknown' };
}

/**
 * 同名（同 canonical key）候选课程是否要另建一条。
 * - 稳定媒体身份（bvid / aid+cid / season+集数）不拆，重复观看一律续用；
 * - 时长差 > 5% 一律视为不是同一集（所有标题类身份）；
 * - 会话间隔 > 6 小时只对「标题」「标题+时长桶」生效：这两层才是真正的同名不可分辨，
 *   已经解析出集数的「标题+集数」按集数区分，同集重看不该被拆成两门课。
 * @param {{stable:boolean, totalDurationMs?:number|null, lastSeenAt?:number|null, layer?:string}} prev
 * @param {{stable:boolean, durationMs?:number|null, nowMs?:number, layer?:string}} next
 */
export function identityConflicts(prev, next) {
  if (!prev) return false;
  if (prev.stable || next.stable) return false;
  const prevMs = Number(prev.totalDurationMs) || 0;
  const nextMs = Number(next.durationMs) || 0;
  if (prevMs > 0 && nextMs > 0) {
    const diff = Math.abs(prevMs - nextMs) / Math.max(prevMs, nextMs);
    if (diff > IDENTITY_DURATION_TOLERANCE) return true;
  }
  const layer = next.layer || prev.layer || '';
  const gapSensitive = layer === 'title' || layer === 'title_duration';
  if (!gapSensitive) return false;
  const lastSeen = Number(prev.lastSeenAt) || 0;
  const nowMs = Number(next.nowMs) || Date.now();
  if (lastSeen > 0 && nowMs - lastSeen > IDENTITY_GAP_MS) return true;
  return false;
}

/**
 * 历史课程是否疑似把多集合并成了一门课（只标注，不拆分）。
 * 证据：① 跨两次以上会话且间隔 ≥ 6 小时；② 同一 page_key 对应了不同 phash；
 * ③ 后出现的页把视频时间轴拉回到前面（新一集从 0 开始）。
 */
export function detectMixed({ sessions = [], slides = [] } = {}) {
  const reasons = [];
  const starts = sessions
    .map((s) => Number(s.started_at ?? s.startedAt ?? 0))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (starts.length >= 2) {
    const gapMs = (starts[starts.length - 1] - starts[0]) * (starts[0] > 1e12 ? 1 : 1000);
    if (gapMs >= IDENTITY_GAP_MS) reasons.push('session-gap');
  }
  const byKey = new Map();
  let restart = false;
  let maxFirst = 0;
  for (const slide of slides) {
    const key = slide.page_key ?? slide.pageKey ?? null;
    const hash = slide.phash ?? null;
    if (key) {
      const seen = byKey.get(key);
      if (seen && hash && seen !== hash) {
        if (!reasons.includes('page-key-collision')) reasons.push('page-key-collision');
      } else if (!seen) {
        byKey.set(key, hash);
      }
    }
    const first = Number(slide.first_ms ?? slide.firstMs ?? 0);
    if (first > 0) {
      if (maxFirst > 0 && first < maxFirst - 5 * 60 * 1000) restart = true;
      if (first > maxFirst) maxFirst = first;
    }
  }
  if (restart) reasons.push('timeline-restart');
  return { mixed: reasons.length > 0, reasons };
}

/**
 * 幂等回填历史课程身份（只标注，不拆分、不改 fingerprint）。
 * 返回扫描/回填/疑似合并数量，便于在启动日志里核对。
 */
export function backfillIdentity({ db, log = () => {}, nowSec = Math.floor(Date.now() / 1000) }) {
  const rows = db
    .prepare('SELECT * FROM course WHERE canonical_key IS NULL ORDER BY id')
    .all();
  if (!rows.length) return { scanned: 0, filled: 0, mixed: 0, mixedRatio: 0 };

  const updCourse = db.prepare(`
    UPDATE course SET canonical_key = ?, course_identity = ?, series_key = ?, episode_no = ?,
           media_kind = ?, identity_confidence = ?, identity_source = ?
    WHERE id = ?
  `);
  const updMixed = db.prepare('UPDATE course SET mixed_suspected = ? WHERE id = ?');
  const insIdentity = db.prepare(`
    INSERT INTO course_identity (canonical_key, course_id, layer, confidence, episode_no, bvid, aid, cid,
                                 season_id, duration_bucket, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(canonical_key, course_id) DO UPDATE SET
      layer = excluded.layer, confidence = excluded.confidence, last_seen_at = excluded.last_seen_at
  `);
  const sessionsOf = db.prepare('SELECT started_at FROM session WHERE course_id = ? ORDER BY started_at');
  const slidesOf = db.prepare('SELECT page_key, phash, first_ms FROM slide WHERE course_id = ? ORDER BY id');

  let filled = 0;
  let mixed = 0;
  for (const row of rows) {
    const identity = resolveIdentity({
      title: row.title,
      url: row.url,
      seasonId: row.season_id,
      durationMs: row.total_duration_ms
    });
    if (!identity.canonicalKey) continue;
    updCourse.run(
      identity.canonicalKey,
      identity.layer,
      identity.titleKey || null,
      identity.episodeNo,
      identity.mediaKind,
      identity.confidence,
      'backfill',
      row.id
    );
    insIdentity.run(
      identity.canonicalKey,
      row.id,
      identity.layer,
      identity.confidence,
      identity.episodeNo,
      identity.bvid,
      identity.aid,
      identity.cid,
      identity.seasonId,
      identity.durationBucket,
      Number(row.created_at) || nowSec,
      Number(row.last_seen_at) || nowSec
    );
    const mixedResult = detectMixed({ sessions: sessionsOf.all(row.id), slides: slidesOf.all(row.id) });
    if (mixedResult.mixed) {
      mixed += 1;
      updMixed.run(1, row.id);
      log('db', '历史课程疑似合并多集，已标注', { courseId: row.id, reasons: mixedResult.reasons });
    }
    filled += 1;
  }
  const ratio = filled ? Math.round((mixed / filled) * 1000) / 1000 : 0;
  log('db', '课程身份回填完成', { scanned: rows.length, filled, mixed, mixedRatio: ratio });
  return { scanned: rows.length, filled, mixed, mixedRatio: ratio };
}
