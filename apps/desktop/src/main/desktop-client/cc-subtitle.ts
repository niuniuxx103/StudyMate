/**
 * B 站官方 / 智能字幕兜底适配器。
 *
 * 主链路是屏幕字幕轨（cc-tracker 读播放器上已渲染的 CC）；只有屏幕没有字幕时，
 * 才尝试这里按 BV 号拉一次接口。桌面端没有登录 Cookie 时 player/v2 常返回
 * need_login_subtitle=true / 空列表，此时静默返回 null，主链路继续走现有 ASR。
 *
 * 依赖的只有全局 fetch；失败、超时、限流都不抛出，不阻断采集。
 */

export type CcSource = 'official_sub' | 'ai_sub';

export interface OfficialSegment {
  startMs: number;
  endMs: number;
  text: string;
  source: CcSource;
  lang: string | null;
}

export interface OfficialTrack {
  bvid: string;
  cid: number;
  source: CcSource;
  lang: string | null;
  segments: OfficialSegment[];
  durationMs: number | null;
  origin: 'api';
  cached: boolean;
}

export interface FetchTrackOptions {
  title: string;
  bv?: string | null;
  /** 已知分集 cid；缺省时用 view 接口返回的默认 cid */
  cid?: number | null;
  timeoutMs?: number;
}

const API = 'https://api.bilibili.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const trackCache = new Map<string, OfficialTrack | null>();
const searchCache = new Map<string, string | null>();

function headers() {
  return { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' };
}

async function getJson(url: string, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(url, { headers: headers(), signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeTitle(text: string) {
  return String(text || '')
    .replace(/^【[^】]*】/, '')
    .replace(/<[^>]+>/g, '')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .replace(/[-—|].*$/, '')
    .replace(/[\s\u3000，。！？、,.!?;；:："'“”‘’（）()\-—…·]+/g, '')
    .trim()
    .toLowerCase();
}

function bvidOf(title: string, bv?: string | null) {
  const fromHint = String(bv || '').match(/BV[0-9A-Za-z]{10}/);
  if (fromHint) return fromHint[0];
  const fromTitle = String(title || '').match(/BV[0-9A-Za-z]{10}/);
  return fromTitle ? fromTitle[0] : null;
}

/** 标题搜 BV：只做一次、命中要求标题高度一致，避免把别的课字幕挂进来 */
async function searchBvid(title: string, timeoutMs: number): Promise<string | null> {
  const query = normalizeTitle(title);
  if (!query) return null;
  if (searchCache.has(query)) return searchCache.get(query) ?? null;
  const keyword = encodeURIComponent(
    String(title || '')
      .replace(/_哔哩哔哩_bilibili$/i, '')
      .replace(/[-—|][^-—|]{0,30}$/, '')
      .trim()
  );
  const json = await getJson(
    `${API}/x/web-interface/search/type?search_type=video&keyword=${keyword}`,
    timeoutMs
  );
  const list = Array.isArray(json?.data?.result) ? json.data.result : [];
  const hit = list.find((row: any) => {
    const got = normalizeTitle(String(row?.title || ''));
    if (!got) return false;
    return got === query || got.startsWith(query) || query.startsWith(got);
  });
  const bvid = hit && /BV[0-9A-Za-z]{10}/.test(String(hit.bvid || '')) ? String(hit.bvid) : null;
  searchCache.set(query, bvid);
  return bvid;
}

function pickSubtitle(subs: any[]) {
  const usable = (subs || [])
    .filter((s) => s && s.subtitle_url)
    .map((s) => ({
      lan: String(s.lan || ''),
      url: String(s.subtitle_url).startsWith('//') ? `https:${s.subtitle_url}` : String(s.subtitle_url)
    }))
    .sort((a, b) => {
      const rank = (x: { lan: string }) => (/^ai-/i.test(x.lan) ? 0 : /^zh/i.test(x.lan) ? 1 : 2);
      return rank(a) - rank(b);
    });
  return usable[0] || null;
}

function sourceOf(lan: string): CcSource {
  return /^ai[-_]/i.test(lan) ? 'ai_sub' : 'official_sub';
}

/** 拉取失败一律返回 null，由调用方静默降级 */
export async function fetchOfficialTrack(options: FetchTrackOptions): Promise<OfficialTrack | null> {
  const timeoutMs = Math.max(1500, Number(options.timeoutMs) || 5000);
  const bvid = bvidOf(options.title, options.bv) || (await searchBvid(options.title, timeoutMs));
  if (!bvid) return null;
  const view = await getJson(`${API}/x/web-interface/view?bvid=${bvid}`, timeoutMs);
  if (!view || view.code !== 0 || !view.data) return null;
  const aid = Number(view.data.aid) || 0;
  const pages = Array.isArray(view.data.pages) ? view.data.pages : [];
  const wanted = Number(options.cid) || 0;
  const current = wanted > 0 ? pages.find((p: any) => Number(p.cid) === wanted) : null;
  const cid = Number(current?.cid) || Number(view.data.cid) || 0;
  if (!aid || !cid) return null;

  const key = `${bvid}:${cid}`;
  if (trackCache.has(key)) {
    const cached = trackCache.get(key) || null;
    return cached ? { ...cached, cached: true } : null;
  }

  const player = await getJson(`${API}/x/player/v2?aid=${aid}&cid=${cid}`, timeoutMs);
  const subs = player?.data?.subtitle?.subtitles;
  const picked = pickSubtitle(Array.isArray(subs) ? subs : []);
  if (!picked) {
    trackCache.set(key, null);
    return null;
  }
  const body = await getJson(picked.url, timeoutMs);
  const rows = Array.isArray(body?.body) ? body.body : [];
  const segments: OfficialSegment[] = rows
    .map((row: any) => {
      const from = Number(row?.from);
      const to = Number(row?.to);
      const text = String(row?.content || '').replace(/\s+/g, ' ').trim();
      if (!text || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
      return {
        startMs: Math.max(0, Math.round(from * 1000)),
        endMs: Math.max(0, Math.round(to * 1000)),
        text,
        source: sourceOf(picked.lan),
        lang: picked.lan || null
      };
    })
    .filter(Boolean) as OfficialSegment[];
  if (!segments.length) {
    trackCache.set(key, null);
    return null;
  }
  const track: OfficialTrack = {
    bvid,
    cid,
    source: sourceOf(picked.lan),
    lang: picked.lan || null,
    segments,
    durationMs: Number(view.data.duration) > 0 ? Math.round(Number(view.data.duration) * 1000) : null,
    origin: 'api',
    cached: false
  };
  trackCache.set(key, track);
  return track;
}

/** 自测用 */
export function resetCcSubtitleCache() {
  trackCache.clear();
  searchCache.clear();
}
