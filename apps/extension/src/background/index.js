/**
 * 扩展后台：维持到 StudyMate 本地服务的 WebSocket 通道，转发页面状态与指令。
 * P0 采用回环 WS + 构建期配对码（见《四天冲刺计划》），生产版改 Native Messaging。
 */
const WS_URL = 'ws://127.0.0.1:17890/ws';
// 内置引导码只在首次配对时有效；配对成功后服务端返回本机生成的一次性码，存 chrome.storage
const PAIRING_CODE = 'cc-dev-2026';
const PAIRING_KEY = 'ccPairingCode';
const VERSION = chrome.runtime.getManifest().version;
const RECONNECT_MS = 2000;

let socket = null;
let connected = false;
let reconnectTimer = null;
let lastPage = null;
let lastTabId = null;
let activeTabId = null;
let seq = 0;
let pairingCode = PAIRING_CODE;
/** connect() 读取配对码是异步的，期间可能有并发调用；用它占住入口 */
let connecting = false;

async function loadPairingCode() {
  try {
    const got = await chrome.storage.local.get(PAIRING_KEY);
    const stored = got && got[PAIRING_KEY];
    if (typeof stored === 'string' && stored) pairingCode = stored;
  } catch {
    /* storage 不可用时用引导码 */
  }
}

async function savePairingCode(code) {
  pairingCode = code;
  try {
    await chrome.storage.local.set({ [PAIRING_KEY]: code });
  } catch {
    /* 忽略 */
  }
}

async function clearPairingCode() {
  pairingCode = PAIRING_CODE;
  try {
    await chrome.storage.local.remove(PAIRING_KEY);
  } catch {
    /* 忽略 */
  }
}

function send(method, params) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  seq += 1;
  try {
    socket.send(
      JSON.stringify({
        v: 1,
        id: `ext-${Date.now().toString(36)}-${seq}`,
        type: 'req',
        method,
        params,
        ts: Date.now()
      })
    );
  } catch {
    // 连接在判断与发送之间被关闭：不动 socket，交给 onclose 重连
    return false;
  }
  return true;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_MS);
}

async function connect() {
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  // 读配对码要 await，多个入口（页面消息 / alarm / onInstalled）可能同时进来；
  // 不占位就会建出两个 WebSocket，后建的那个覆盖全局 socket，
  // 先建的那个 onopen 再对着 CONNECTING 的 socket 发 auth 就会抛 InvalidStateError。
  if (connecting) return;
  connecting = true;
  try {
    await loadPairingCode();
  } finally {
    connecting = false;
  }
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;

  let ws;
  try {
    ws = new WebSocket(WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    try {
      ws.send(
        JSON.stringify({
          type: 'auth',
          token: pairingCode,
          role: 'extension',
          origin: self.origin,
          version: VERSION
        })
      );
    } catch {
      // open 与 send 之间连接被关闭：交给 onclose 重连
      try {
        ws.close();
      } catch {
        /* 忽略 */
      }
    }
  };

  ws.onmessage = (event) => {
    // 旧连接的迟到消息不处理，避免覆盖当前连接的配对状态
    if (socket !== ws) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'auth.ok') {
      connected = true;
      // 首次配对会返回本机生成的一次性码，后续连接使用它
      if (msg.pairingCode) void savePairingCode(String(msg.pairingCode));
      send('app.hello', {
        extVersion: VERSION,
        browser: navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome',
        pageKind: 'bilibili'
      });
      if (lastPage) forwardPage(lastPage);
      rehydrateContent();
      return;
    }

    if (msg.type === 'req' && msg.id) {
      handleCommand(msg);
    }
  };

  ws.onclose = (event) => {
    // 已被新连接取代的旧 socket 关闭时不碰状态，否则会把新连接误清空
    if (socket !== ws) return;
    connected = false;
    socket = null;
    // 鉴权失败（码被轮换/撤销/伪造）时清掉本地码，下次回退引导码重新配对
    if (event && event.code === 4003) void clearPairingCode();
    scheduleReconnect();
  };

  ws.onerror = () => {
    /* onclose 会接手重连 */
  };
}

function forwardPage(payload) {
  const params = Object.assign({ tabId: lastTabId }, payload || {});
  send('page.tick', params);
}

/** 扩展重载会让已注入的内容脚本失效，重连后补注入，避免必须刷新页面 */
async function rehydrateContent() {
  try {
    const tabs = await chrome.tabs.query({ url: '*://*.bilibili.com/*' });
    await Promise.all(
      tabs.map((tab) =>
        chrome.scripting
          .executeScript({ target: { tabId: tab.id }, files: ['src/site/bilibili.js', 'src/content/index.js'] })
          .catch(() => {})
      )
    );
  } catch {
    /* 没有可用标签页时忽略 */
  }
}

/**
 * 字幕抽取：后台用 chrome.scripting 注入页面主世界执行。
 * 页面主世界与播放器同源同 Cookie，不受 CORS 与内容脚本生命周期影响。
 * 传入函数必须自包含（被执行时序列化到页面）。
 */
function subtitleTask(wantedPage) {
  window.__ccSub = null;
  (async () => {
    const getJson = async (url) => {
      try {
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) return { error: `http-${res.status}` };
        return { json: await res.json() };
      } catch (err) {
        return { error: `net-${String((err && err.message) || err)}` };
      }
    };

    const bv = (location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/) || [])[1];
    if (!bv) return { ok: false, error: 'no-bvid' };

    const view = await getJson(`https://api.bilibili.com/x/web-interface/view?bvid=${bv}`);
    if (view.error) return { ok: false, error: `view-${view.error}` };
    if (!view.json || view.json.code !== 0 || !view.json.data) return { ok: false, error: `view-api-${view.json && view.json.code}` };
    const data = view.json.data;
    const pages = Array.isArray(data.pages) ? data.pages : [];
    const current =
      wantedPage > 0 ? pages.find((x) => Number(x.page) === wantedPage) : pages.find((x) => x.cid === data.cid) || pages[0];
    const aid = data.aid;
    const cid = (current && current.cid) || data.cid;
    if (!aid || !cid) return { ok: false, error: 'no-aid-cid' };

    const resources = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter(
        (url) =>
          /aisubtitle|ai_subtitle/i.test(url) ||
          (/subtitle/i.test(url) && /\.json/i.test(url)) ||
          /\/x\/player\/(wbi\/)?v2\?/i.test(url)
      );
    // 播放器自己请求过的签名 player 接口带的是“当前实际播放的 cid”，比 view 接口更可信；
    // 只接受属于本视频 pages 的 cid，避免把广告/预加载视频的字幕当成本课程。
    const playerResUrl =
      resources.filter((url) => /\/x\/player\/(wbi\/)?v2\?/i.test(url)).pop() || null;
    let playingCid = cid;
    if (playerResUrl) {
      try {
        const resCid = Number(new URL(playerResUrl).searchParams.get('cid'));
        const inPages = !pages.length || pages.some((p) => Number(p.cid) === resCid);
        if (resCid > 0 && inPages) playingCid = resCid;
      } catch {
        /* URL 解析失败就继续用 view 返回的 cid */
      }
    }

    const info = await getJson(`https://api.bilibili.com/x/player/v2?aid=${aid}&cid=${playingCid}`);
    if (info.error) return { ok: false, error: `player-${info.error}` };
    if (!info.json || info.json.code !== 0) return { ok: false, error: `api-${info.json && info.json.code}` };
    const meta = info.json.data || {};
    const subs = (meta.subtitle && meta.subtitle.subtitles) || [];
    const diag = {
      login: meta.login_mid ? 'yes' : 'no',
      needLoginSubtitle: meta.need_login_subtitle,
      count: subs.length,
      langs: subs.map((s) => s.lan),
      asrLanguage: meta.asr_language,
      subKeys: meta.subtitle ? Object.keys(meta.subtitle) : null,
      playerApi: window.player ? Object.keys(window.player).filter((k) => /sub/i.test(k)) : null,
      playingCid,
      resources: resources.slice(-4)
    };

    // 优先让后台下载播放器签名接口自己返回的字幕列表，和播放器实际在用的轨道一致
    if (playerResUrl && playingCid === Number(new URL(playerResUrl).searchParams.get('cid'))) {
      return {
        ok: true,
        candidates: [{ lan: null, url: playerResUrl }],
        diag,
        note: 'player-resource',
        // 播放器签名接口只给地址，不带语言；这里把同批轨道里的 ai-zh 透传下去，
        // 否则入库的 lang 会是 null（上一轮遗留）
        lang: (subs[0] && subs[0].lan) || (diag.asrLanguage ? 'ai-zh' : null),
        bvid: bv,
        cid: playingCid
      };
    }

    // 轨道优先 AI 字幕：B 站允许用户投稿字幕，偶尔会挂上与本视频无关的 zh-Hans 轨
    const usable = subs
      .filter((s) => s && s.subtitle_url)
      .map((s) => ({
        lan: s.lan || null,
        url: String(s.subtitle_url).startsWith('//') ? `https:${s.subtitle_url}` : s.subtitle_url
      }))
      .sort((a, b) => {
        const rank = (x) => (/^ai-/i.test(x.lan || '') ? 0 : /^zh/i.test(x.lan || '') ? 1 : 2);
        return rank(a) - rank(b);
      });
    if (usable.length) return { ok: true, candidates: usable, diag, note: null, bvid: bv, cid: playingCid };

    if (resources.length) return { ok: true, candidates: resources.map((url) => ({ lan: null, url })), diag, note: 'resource-scan', bvid: bv, cid: playingCid };

    // 最后兜底：播放器内存里的 <track> 字幕
    const video = document.querySelector('video');
    if (video && video.textTracks) {
      for (const track of Array.from(video.textTracks)) {
        try {
          if (track.mode === 'disabled') track.mode = 'hidden';
          await new Promise((resolve) => setTimeout(resolve, 250));
          const cues = Array.from(track.cues || []);
          if (!cues.length) continue;
          const segments = cues
            .map((cue) => ({
              startMs: Math.round(Number(cue.startTime || 0) * 1000),
              endMs: Math.round(Number(cue.endTime || 0) * 1000),
              text: String(cue.text || '').replace(/<[^>]+>/g, '').trim(),
              source: 'official_sub',
              lang: track.language || null,
              confidence: null
            }))
            .filter((s) => s.text);
          if (segments.length) {
            return { ok: true, segments, lang: track.language || null, diag, note: 'dom-fallback', bvid: bv, cid };
          }
        } catch {
          /* 单条轨道失败不影响其它轨道 */
        }
      }
    }

    const note = `no-subtitle:login=${diag.login}:needLogin=${diag.needLoginSubtitle}:asr=${diag.asrLanguage}:sub=${(diag.subKeys || []).join('|')}:api=${(diag.playerApi || []).join('|')}`;
    return { ok: true, segments: [], lang: null, diag, note: note.slice(0, 600), bvid: bv, cid };
  })()
    .then((value) => {
      window.__ccSub = value || { ok: false, error: 'empty-result' };
    })
    .catch((err) => {
      window.__ccSub = { ok: false, error: `task-${String((err && err.message) || err)}` };
    });
  return true;
}

/** 后台下载字幕 JSON（扩展侧 host_permissions 绕过页面 CORS） */
async function fetchSubtitleJson(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `http-${res.status}` };
    let json;
    try {
      json = await res.json();
    } catch {
      return { error: 'not-json' };
    }
    if (Array.isArray(json.body)) {
      const segments = json.body
        .map((item) => ({
          startMs: Math.round(Number(item.from || 0) * 1000),
          endMs: Math.round(Number(item.to || 0) * 1000),
          text: String(item.content || '').trim(),
          source: 'official_sub',
          lang: null,
          confidence: null
        }))
        .filter((s) => s.text);
      return { segments };
    }
    // 播放器接口本身：data.subtitle.subtitles 里才有真正的字幕地址
    const subs = json && json.data && json.data.subtitle && json.data.subtitle.subtitles;
    if (Array.isArray(subs) && subs.length) {
      const rank = (lan) => (/^ai-/i.test(lan || '') ? 0 : /^zh/i.test(lan || '') ? 1 : 2);
      const ordered = [...subs].sort((a, b) => rank(a && a.lan) - rank(b && b.lan));
      return {
        next: ordered
          .map((s) => String((s && s.subtitle_url) || ''))
          .filter(Boolean)
          .map((u) => (u.startsWith('//') ? `https:${u}` : u))
      };
    }
    return { error: 'no-subtitle-body' };
  } catch (err) {
    return { error: `net-${String((err && err.message) || err)}` };
  }
}

/** 找当前 B 站视频标签页：优先当前激活页，其次核心点名的 tabId */
async function pickVideoTab(preferredId, preferredUrl) {
  try {
    // 先信 core 点名的那一页（它来自 page.tick 的 tabId），再退到最近上报页/当前激活页，
    // 否则用户切到别的标签页时会把无关视频的字幕拉进当前课程。
    const candidateIds = [Number(preferredId) || 0, lastTabId, activeTabId].filter((id) => Number(id) > 0);
    for (const id of candidateIds) {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab && /\/video\/(BV|av)/i.test(tab.url || '')) return tab;
    }
    const tabs = await chrome.tabs.query({ url: '*://*.bilibili.com/*' });
    const videoTabs = tabs.filter((t) => /\/video\/(BV|av)/i.test(t.url || ''));
    const wanted = (preferredUrl || (lastPage && lastPage.url) || '').match(/\/video\/(BV[0-9A-Za-z]+)/);
    if (wanted) {
      const same = videoTabs.find((t) => (t.url || '').includes(wanted[1]));
      if (same) return same;
    }
    return videoTabs.find((t) => t.active) || videoTabs[0] || null;
  } catch {
    return null;
  }
}

/** 在目标标签页主世界执行字幕抽取：先启动任务，再轮询页面上的结果 */
async function pullSubtitles(tabId, pageUrl) {
  let wanted = 0;
  try {
    wanted = Number(new URL(pageUrl || '').searchParams.get('p') || 0);
  } catch {
    wanted = 0;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [wanted],
      func: subtitleTask
    });
  } catch (err) {
    return { ok: false, error: `inject-${String((err && err.message) || err)}` };
  }

  for (let i = 0; i < 30; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => window.__ccSub || null
      });
      if (result) {
        chrome.scripting
          .executeScript({ target: { tabId }, world: 'MAIN', func: () => { window.__ccSub = null; } })
          .catch(() => {});
        if (result.segments || !result.candidates) return result;
        const tried = [];
        for (const candidate of result.candidates) {
          const sub = await fetchSubtitleJson(candidate.url);
          const urls = sub.next || [];
          if (sub.segments && sub.segments.length) {
            const lang = candidate.lan || result.lang || (result.note === 'resource-scan' ? 'ai-zh' : null);
            return {
              ok: true,
              segments: sub.segments.map((s) => ({ ...s, lang })),
              lang,
              note: result.note,
              diag: result.diag,
              bvid: result.bvid,
              cid: result.cid
            };
          }
          for (const nextUrl of urls) {
            const json = await fetchSubtitleJson(nextUrl);
            if (json.segments && json.segments.length) {
              const lang = candidate.lan || result.lang || (result.note === 'resource-scan' ? 'ai-zh' : null);
              return {
                ok: true,
                segments: json.segments.map((s) => ({ ...s, lang })),
                lang,
                note: result.note,
                diag: result.diag,
                bvid: result.bvid,
                cid: result.cid
              };
            }
            tried.push(`${json.error || 'empty'}@${String(nextUrl).slice(0, 48)}`);
          }
          if (!urls.length) tried.push(`${sub.error || 'empty'}@${String(candidate.url).slice(0, 48)}`);
        }
        return { ok: false, error: `sub-fetch:${tried.join('|')}`, diag: result.diag, note: result.note };
      }
    } catch (err) {
      return { ok: false, error: `poll-${String((err && err.message) || err)}` };
    }
  }
  return { ok: false, error: 'subtitle-timeout' };
}

function handleCommand(msg) {
  const done = (result) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ v: 1, id: msg.id, type: 'res', result, ts: Date.now() }));
  };

  // 字幕：后台注入页面主世界拉取，结果直接回报
  if (msg.method === 'page.subtitle.pull') {
    const params = msg.params || {};
    pickVideoTab(params.tabId, params.url).then((tab) => {
      if (!tab) {
        done({ ok: false, reason: 'no-tab' });
        send('subtitle.report', { segments: [], error: 'no-tab' });
        return;
      }
      return pullSubtitles(tab.id, tab.url).then((result) => {
        const ok = Boolean(result && result.ok);
        const segments = (result && result.segments) || [];
        done({ ok, reason: result && result.error, note: result && result.note, segments: segments.length });
        send('subtitle.report', {
          segments,
          source: 'official_sub',
          lang: (result && result.lang) || null,
          note: (result && result.note) || null,
          bvid: (result && result.bvid) || null,
          cid: (result && result.cid) || null,
          diag: Object.assign({}, result && result.diag, { tabId: tab.id, tabUrl: tab.url }),
          error: ok ? null : (result && result.error) || 'subtitle-pull-failed'
        });
      });
    });
    return;
  }

  const tabId = lastTabId;
  if (!tabId) {
    done({ ok: false, reason: 'no-tab' });
    return;
  }

  try {
    chrome.tabs.sendMessage(
      tabId,
      { type: 'cc.command', command: msg.method, args: msg.params || {} },
      (response) => {
        if (chrome.runtime.lastError) {
          done({ ok: false, reason: chrome.runtime.lastError.message });
          return;
        }
        const ok = Boolean(response && response.ok);
        done({ ok, reason: response && response.reason });
      }
    );
  } catch (err) {
    done({ ok: false, reason: String(err) });
  }
}

async function refreshActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && typeof tab.id === 'number') activeTabId = tab.id;
  } catch {
    /* 忽略 */
  }
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  activeTabId = tabId;
});
chrome.windows.onFocusChanged.addListener(() => {
  refreshActiveTab();
});
refreshActiveTab();

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg) return;
  // seek 采样的进度回报：落定→放行截帧，结束/异常→收尾
  if (msg.type === 'cc.seek') {
    if (!connected) return;
    if (msg.phase === 'settled') {
      send('seek.ready', { timeMs: msg.timeMs, seq: msg.seq });
    } else if (msg.phase === 'skip') {
      send('seek.skip', { timeMs: msg.timeMs, seq: msg.seq, reason: msg.reason });
    } else if (msg.phase === 'done' || msg.phase === 'error') {
      send('seek.done', { seq: msg.seq, stopped: msg.stopped, reason: msg.reason });
    }
    return;
  }
  if (msg.type !== 'cc.page') return;
  // 多个 B 站标签页会同时上报；只认当前激活的那个，避免串课
  if (sender.tab && typeof sender.tab.id === 'number') {
    if (activeTabId != null && sender.tab.id !== activeTabId) return;
    lastTabId = sender.tab.id;
  }
  lastPage = msg.payload;
  if (connected) forwardPage(msg.payload);
  else connect();
});

chrome.runtime.onInstalled.addListener(() => connect());
chrome.runtime.onStartup.addListener(() => connect());

chrome.alarms.create('cc-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'cc-keepalive') return;
  if (!connected) {
    connect();
    return;
  }
  send('app.ping', { at: Date.now() });
});

connect();
