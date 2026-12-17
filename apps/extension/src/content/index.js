/**
 * 页面侧信号采集：视频状态、几何、屏幕坐标、弹幕开关。
 * 只上报，不解释、不落库。
 */
(() => {
  // 扩展重载后后台会重新注入本脚本，避免重复绑定定时器与事件
  if (window.__ccContentLoaded) return;
  window.__ccContentLoaded = true;

  const site = window.CC_BILIBILI || { video: 'video', danmaku: [] };
  const TICK_MS = 2000;
  const DANMAKU_STYLE_ID = 'cc-danmaku-off';
  /** seek 采样参数：按固定间隔跳转，落定后保持一段时间供桌面端截帧 */
  const SEEK_DEFAULTS = { intervalSec: 5, settleMs: 700, holdMs: 2600 };

  let lastPlaying = null;
  let lastUrl = '';
  let seekTask = null;

  function findVideo() {
    return document.querySelector(site.video);
  }

  function textOf(selectors) {
    for (const sel of selectors || []) {
      const el = document.querySelector(sel);
      const text = el && el.textContent ? el.textContent.trim().replace(/\s+/g, ' ') : '';
      if (text) return text;
    }
    return null;
  }

  /** B 站播放器 data-screen：web 普通 / wide 网页全屏 / full 系统全屏 / mini 小窗 */
  function readPlayerMode() {
    if (document.fullscreenElement) return 'fullscreen';
    const player = document.querySelector(site.player);
    const host = player && (player.getAttribute('data-screen') ? player : player.closest('[data-screen]'));
    const flag = host && host.getAttribute('data-screen');
    if (flag === 'full') return 'fullscreen';
    if (flag === 'wide') return 'webscreen';
    if (flag === 'web' || flag === 'mini') return 'normal';
    return null;
  }

  function readSubtitleTracks() {
    const video = findVideo();
    if (!video || !video.textTracks) return { count: 0, languages: [], active: 0 };
    const tracks = Array.from(video.textTracks);
    return {
      count: tracks.length,
      languages: tracks.map((t) => t.language).filter(Boolean),
      active: tracks.filter((t) => t.mode === 'showing').length
    };
  }

  /**
   * 内容脚本运行在隔离世界，读不到页面里的 window.__INITIAL_STATE__。
   * 但内联 <script> 的文本属于 DOM，可从中解析出同一份状态。
   */
  function parsePageState() {
    const cached = parsePageState.cache;
    if (cached && cached.href === location.href && Date.now() - cached.at < 30000) return cached.value;
    let value = null;
    for (const el of Array.from(document.scripts)) {
      if (el.src) continue;
      const text = el.textContent || '';
      const idx = text.indexOf('__INITIAL_STATE__');
      if (idx < 0) continue;
      const start = text.indexOf('{', idx);
      if (start < 0) continue;
      value = readBalancedJson(text, start);
      if (value) break;
    }
    parsePageState.cache = { href: location.href, at: Date.now(), value };
    return value;
  }

  /** 花括号配平截取一个 JSON 对象（跳过字符串内的括号与转义） */
  function readBalancedJson(text, start) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const raw = text.slice(start, i + 1);
          try {
            return JSON.parse(raw);
          } catch {
            // B 站 __INITIAL_STATE__ 里常带裸 undefined（不是合法 JSON），替换成 null 再解析
            try {
              return JSON.parse(
                raw
                  .replace(/:\s*undefined(?=\s*[,}\]])/g, ':null')
                  .replace(/\[\s*undefined(?=\s*[,\]])/g, '[null')
                  .replace(/,\s*undefined(?=\s*[,\]])/g, ',null')
              );
            } catch {
              return null;
            }
          }
        }
      }
    }
    return null;
  }

  function stateMeta(state) {
    const vd = (state && state.videoData) || {};
    const season = vd.ugc_season || null;
    const pages = Array.isArray(vd.pages) ? vd.pages : [];
    // 只读取页面明确提供的合集字段；取不到就传 null，不按标题猜测。
    const rawSeasonId =
      (season && season.id) ??
      vd.season_id ??
      vd.seasonId ??
      (state && state.season_id) ??
      (state && state.epInfo && state.epInfo.season_id) ??
      null;
    const rawSeasonTitle = (season && season.title) ?? vd.season_title ?? vd.seasonTitle ?? '';
    const pageList = pages
      .map((p) => ({
        page: Number(p && p.page) || null,
        cid: p && p.cid != null ? Number(p.cid) : null,
        part: p && p.part ? String(p.part).trim().slice(0, 300) : '',
        duration: Number(p && p.duration) || 0
      }))
      .filter((p) => p.page || p.cid);
    const vdCid = Number(vd.cid || (state && state.epInfo && state.epInfo.cid)) || null;
    const matchedPage = vdCid ? pageList.find((p) => p.cid === vdCid) : null;
    let urlPage = 0;
    try {
      urlPage = Number(new URL(location.href).searchParams.get('p') || 0) || 0;
    } catch {
      urlPage = 0;
    }
    return {
      pages,
      pageList,
      parts: pages.length,
      // 当前是第几 P：优先匹配当前 cid 的页，其次 URL ?p=
      currentPage: (matchedPage && matchedPage.page) || urlPage || null,
      cid: vdCid,
      seasonId: rawSeasonId == null ? null : String(rawSeasonId),
      seasonTitle: rawSeasonTitle ? String(rawSeasonTitle).trim().slice(0, 200) : null,
      aid: vd.aid || (state && state.epInfo && state.epInfo.aid) || null,
      cid: vd.cid || (state && state.epInfo && state.epInfo.cid) || null,
      tname: vd.tname || vd.tname_v2 || '',
      owner: (vd.owner && vd.owner.name) || ''
    };
  }

  function pageMeta() {
    const meta = stateMeta(parsePageState());
    return {
      parts: meta.parts,
      page: meta.currentPage,
      cid: meta.cid,
      tname: meta.tname,
      owner: meta.owner,
      seasonId: meta.seasonId,
      seasonTitle: meta.seasonTitle,
      pages: meta.pageList
    };
  }

  function baseSignals(dpr) {
    const meta = pageMeta();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      playerMode: readPlayerMode(),
      zone: textOf(site.zone) || meta.tname || null,
      upName: textOf(site.upName) || meta.owner || null,
      parts: meta.parts,
      page: meta.page,
      cid: meta.cid,
      seasonId: meta.seasonId,
      seasonTitle: meta.seasonTitle,
      pages: meta.pages,
      subtitleTracks: readSubtitleTracks(),
      screen: { x: window.screenX, y: window.screenY, dpr }
    };
  }

  function snapshot() {
    const video = findVideo();
    const dpr = window.devicePixelRatio || 1;
    const signals = baseSignals(dpr);
    if (!video) {
      return {
        url: location.href,
        title: document.title,
        playing: false,
        currentTime: 0,
        duration: 0,
        videoRect: null,
        ...signals,
        fullscreen: Boolean(document.fullscreenElement),
        hasDanmaku: site.danmaku.some((sel) => document.querySelector(sel)),
        hasVideo: false
      };
    }
    const rect = video.getBoundingClientRect();
    return {
      url: location.href,
      title: document.title,
      playing: !video.paused && !video.ended && video.readyState >= 2,
      currentTime: Number(video.currentTime || 0),
      duration: Number(video.duration || 0),
      videoRect: {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      },
      ...signals,
      fullscreen: Boolean(document.fullscreenElement),
      hasDanmaku: site.danmaku.some((sel) => document.querySelector(sel)),
      hasVideo: true
    };
  }

  function report(reason) {
    const payload = snapshot();
    lastUrl = payload.url;
    lastPlaying = payload.playing;
    try {
      chrome.runtime.sendMessage({ type: 'cc.page', reason, payload });
    } catch {
      /* 扩展上下文失效时忽略 */
    }
  }

  function setDanmaku(on) {
    const existing = document.getElementById(DANMAKU_STYLE_ID);
    if (on) {
      if (existing) existing.remove();
      return true;
    }
    if (existing) return true;
    const style = document.createElement('style');
    style.id = DANMAKU_STYLE_ID;
    style.textContent = `${site.danmaku.join(',')}{display:none!important}`;
    document.documentElement.appendChild(style);
    return true;
  }

  function postSeek(phase, extra) {
    try {
      chrome.runtime.sendMessage({ type: 'cc.seek', phase, ...(extra || {}) });
    } catch {
      /* 扩展上下文失效时忽略 */
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** 等两帧渲染，避开 seek 后"seeked 已触发但画面还是旧帧"的窗口 */
  function afterPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }

  /**
   * 跳转到 t 并等画面落定。
   * seeked 事件后仍可能有解码/合成延迟，所以再等 settleMs + 两帧；
   * 未在 timeoutMs 内落定则返回 false，由调用方重试，绝不把过渡帧当成页。
   */
  function seekTo(video, t, settleMs, timeoutMs = 5000) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        video.removeEventListener('seeked', onSeeked);
        resolve(ok);
      };
      const onSeeked = () => {
        // 跳转是否命中要在 seeked 当下判定；此后视频继续播放，currentTime 会自然前进
        const hit = Math.abs(video.currentTime - t) < 0.4;
        setTimeout(async () => {
          await afterPaint();
          finish(hit && !video.seeking && video.readyState >= 2);
        }, settleMs);
      };
      video.addEventListener('seeked', onSeeked);
      try {
        video.currentTime = t;
      } catch {
        finish(false);
        return;
      }
      setTimeout(() => finish(false), timeoutMs);
    });
  }

  /**
   * 一键跳转（精确版）：设置 currentTime 是绝对时间，与播放倍速无关；
   * seeked 当下比对 currentTime 是否命中，三次仍不落定则报错，绝不把旧帧当结果。
   */
  function startSeekTo(arg) {
    const raw = Number((arg && (arg.timeMs != null ? arg.timeMs : arg.fromSec != null ? arg.fromSec * 1000 : NaN)) || NaN);
    if (!Number.isFinite(raw) || raw < 0) return { ok: false, reason: 'bad-time' };
    const video = findVideo();
    if (!video) return { ok: false, reason: 'no-video' };
    const target = raw / 1000;
    const settleMs = Math.max(100, Number((arg && arg.settleMs) || SEEK_DEFAULTS.settleMs));
    (async () => {
      if (video.paused) {
        try { await video.play(); } catch { /* 允许暂停态跳转，只是截帧可能带控制层 */ }
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await seekTo(video, target, settleMs)) {
          postSeek('done', { timeMs: Math.round(target * 1000), currentSec: Number(video.currentTime.toFixed(3)) });
          return;
        }
        await sleep(400);
      }
      postSeek('error', { reason: 'seek-unsettled', timeMs: Math.round(target * 1000) });
    })();
    return { ok: true, started: true };
  }
  async function runSeekSample(cfg, task) {
    const video = findVideo();
    if (!video) {
      postSeek('error', { reason: 'no-video' });
      return;
    }
    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration < 10) {
      postSeek('error', { reason: 'duration-unknown' });
      return;
    }
    // 跳转需要视频在播放：暂停态下 B 站会弹控制层，截到的就是 UI 而不是课件
    if (video.paused) {
      try {
        await video.play();
      } catch (err) {
        postSeek('error', { reason: `play-blocked:${String((err && err.name) || err)}` });
        return;
      }
    }

    const intervalSec = Math.max(2, Number(cfg.intervalSec) || SEEK_DEFAULTS.intervalSec);
    const settleMs = Math.max(100, Number(cfg.settleMs) || SEEK_DEFAULTS.settleMs);
    const holdMs = Math.max(300, Number(cfg.holdMs) || SEEK_DEFAULTS.holdMs);
    const from = Math.max(0, Number(cfg.fromSec) || 0);
    const to = Math.min(duration - 1, cfg.toSec == null ? duration - 1 : Number(cfg.toSec));

    task.at = from;
    postSeek('start', { from, to, intervalSec, settleMs, holdMs });

    let seq = 0;
    let skippedRun = 0;
    for (let t = from; t <= to; t += intervalSec) {
      if (task.stopped) break;
      let ok = false;
      // 跳转失败/未落定时最多重试 2 次，仍失败就跳过这一档并记账
      for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
        ok = await seekTo(video, t, settleMs);
        if (!ok) await sleep(600);
      }
      if (task.stopped) break;
      seq += 1;
      if (!ok) {
        skippedRun += 1;
        postSeek('skip', { timeMs: Math.round(t * 1000), seq, reason: 'seek-unsettled' });
        // 连续多档都跳不过去说明播放器不接受跳转，立即停，不要空跑完整课程
        if (skippedRun >= 5) {
          postSeek('error', { reason: 'seek-failing' });
          break;
        }
        continue;
      }
      skippedRun = 0;
      task.at = video.currentTime;
      // 报告落定时刻，后台转给 core；core 在这段时间内放行桌面端截帧
      postSeek('settled', { timeMs: Math.round(video.currentTime * 1000), seq });
      await sleep(holdMs);
    }
    const stopped = task.stopped;
    if (seekTask === task) seekTask = null;
    postSeek('done', { seq, stopped });
  }

  function startSeekSample(cfg) {
    if (seekTask) return { ok: false, reason: 'already-running' };
    const task = { stopped: false, at: Number((cfg && cfg.fromSec) || 0) };
    seekTask = task;
    runSeekSample(cfg || {}, task).catch((err) => {
      if (seekTask === task) seekTask = null;
      postSeek('error', { reason: String((err && err.message) || err) });
    });
    return { ok: true, started: true };
  }

  function stopSeekSample() {
    if (!seekTask) return { ok: true, reason: 'not-running' };
    seekTask.stopped = true;
    return { ok: true, stopping: true };
  }


  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'cc.command') return;
    if (msg.command === 'danmaku.set') {
      const ok = setDanmaku(Boolean(msg.args && msg.args.on));
      sendResponse({ ok });
      return;
    }
    if (msg.command === 'page.seek.to') {
      sendResponse(startSeekTo(msg.args));
      return;
    }
    if (msg.command === 'page.seek.sample') {
      sendResponse(startSeekSample(msg.args));
      return;
    }
    if (msg.command === 'page.seek.stop') {
      sendResponse(stopSeekSample());
      return;
    }
    sendResponse({ ok: false, reason: 'unknown command' });
  });

  function bindPlayerEvents() {
    const video = findVideo();
    if (!video || video.dataset.ccBound === '1') return;
    video.dataset.ccBound = '1';
    ['play', 'pause', 'seeked', 'loadedmetadata'].forEach((name) => {
      video.addEventListener(name, () => report(name));
    });
  }

  setInterval(() => {
    bindPlayerEvents();
    const payload = snapshot();
    if (payload.url !== lastUrl || payload.playing !== lastPlaying) {
      report('change');
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'cc.page', reason: 'tick', payload });
    } catch {
      /* 忽略 */
    }
  }, TICK_MS);

  bindPlayerEvents();
  report('init');
})();
