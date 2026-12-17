/**
 * P1 编排：场景判定 → 授权 → 会话 → 覆盖区间 → 课件页登记。
 * 只做决策与落库，不做截图（截图在桌面主进程，几何判定也在那里）。
 */
import crypto from 'node:crypto';
import { EVENTS, CONSENT_ACTIONS, CONSENT_STATES, DEDUPE_DEFAULTS, hammingHex } from '@cc/shared';
import { judgeScene, decideConsent, SCENE_DEFAULTS, RULES_VERSION } from './scene.mjs';
import { advanceCoverage, mergeIntervals } from './coverage.mjs';
import { coverageOf } from './subtitle.mjs';
import { BRAND } from './brand.mjs';
import { resolveIdentity, identityConflicts } from './identity.mjs';

const DISMISS_TTL_MS = 10 * 60 * 1000;

/** 手动开启的适用范围：B 站视频页 / 番剧播放页 */
function isBiliVideoPage(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (!/(^|\.)bilibili\.com$/i.test(u.hostname)) return false;
    return /^\/video\/BV[0-9A-Za-z]+/.test(u.pathname) || /^\/bangumi\/play\//.test(u.pathname);
  } catch {
    return false;
  }
}

/** 页面标题取不到时的占位：域名 + 时间 */
function fallbackCourseTitle(raw) {
  let host = '当前页面';
  try {
    host = new URL(String(raw || '')).hostname.replace(/^www\./i, '');
  } catch {
    // 保留默认占位
  }
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${host} 手动伴学 ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function createP1({ store, dataDir, log = () => {}, emit = () => {}, requestExtension = null, onSubtitles = null }) {
  const state = {
    page: null,
    scene: null,
    consent: { state: CONSENT_STATES.UNKNOWN, source: 'policy_ask', suppressUntil: null },
    course: null,
    session: null,
    /** 进入课程页时的一次性询问；只由入口触发，供桌面端弹授权窗 */
    ask: null,
    askSeq: 0,
    /** 本轮页面已做过决定（结束/拒绝）：{ fingerprint, at } */
    settled: null,
    ingestJob: null,
    jobState: null,
    dismissed: new Map(),
    /** 仅本进程有效的“本次不再询问”：用于还没同意、因此尚未落库的候选课程 */
    localSuppress: new Map(),
    manualStopped: null,
    capture: { active: false, slides: 0, dropped: {}, last: null, lastAt: null },
    subtitle: { pulled: false, at: null, source: null, lang: null, error: null },
    lastEmitAt: 0
  };

  function courseSummary(courseId) {
    return store.courseSummary(courseId);
  }

  function currentCoverage() {
    if (!state.course || !state.course.id) return [];
    const job = store.getIngestJob(state.course.id);
    return mergeIntervals((job && job.checkpoint && job.checkpoint.coverage) || []);
  }

  /** 当前为什么抓不了帧：直接给悬浮窗/工作台显示，别让用户从「课件 0 页」猜 */
  function capturePaused() {
    if (!state.course) {
      if (state.scene && state.scene.reason) return { reason: 'no-course', message: `已暂停：未识别到课程（${state.scene.reason}）` };
      return { reason: 'no-course', message: '已暂停：未识别到课程' };
    }
    if (state.course && state.course.pending) return { reason: 'no-session', message: '已暂停：等待确认是否开启伴学' };
    if (!state.session) return { reason: 'no-session', message: '已暂停：还没有开启伴学' };
    if (state.consent.state !== CONSENT_STATES.ALLOWED) return { reason: 'not-allowed', message: '已暂停：尚未授权' };
    if (!state.page || !state.page.playing) return { reason: 'paused', message: '已暂停：视频未在播放' };
    return null;
  }

  function captureSnapshot() {
    const paused = capturePaused();
    if (!state.course || !state.course.id) {
      return {
        active: false,
        slides: 0,
        dropped: {},
        last: null,
        lastAt: null,
        transcripts: 0,
        chars: 0,
        paused,
        lastSkip: state.capture.lastSkip || (paused ? { reason: paused.reason, at: Date.now() } : null)
      };
    }
    const summary = store.courseSummary(state.course.id);
    const coverage = summary ? summary.coverage : [];
    return {
      ...state.capture,
      active: paused ? false : state.capture.active,
      paused,
      slides: summary ? summary.slides : 0,
      transcripts: summary?.transcript?.segments || 0,
      chars: summary?.transcript?.chars || 0,
      coverage,
      coverageMs: coverage.reduce((sum, [s, e]) => sum + (e - s), 0)
    };
  }

  function subtitlesSummary() {
    if (!state.course || !state.course.id) return null;
    const stats = store.transcriptStats(state.course.id);
    const duration = Number(state.course.totalDurationMs || 0);
    // 用区间并集算覆盖：直接拿 maxEndMs 会被串入的其它视频字幕撑到 >100%
    const cov = coverageOf(store.allTranscript(state.course.id), duration);
    return {
      segments: stats.segments,
      chars: stats.chars,
      firstMs: stats.minStartMs,
      lastMs: stats.maxEndMs,
      durationMs: duration,
      coverage: cov.ratio,
      langs: stats.langs
    };
  }

  /** 桌面客户端没有播放器时间轴；浏览器来源才允许把时间码展示给用户和模型 */
  function presentCourse(course) {
    if (!course) return course;
    const platform = course.platform || 'bilibili';
    return {
      ...course,
      platform,
      timeReliable: platform !== 'bilibili_desktop'
    };
  }

  function status() {
    const visibleCourse = state.course && !state.course.pending ? state.course : null;
    return {
      scene: state.scene,
      ask: state.ask,
      consent: state.consent,
      course: presentCourse(visibleCourse),
      session: state.session,
      capture: captureSnapshot(),
      subtitle: { ...state.subtitle, stats: subtitlesSummary() },
      rulesVersion: RULES_VERSION,
      thresholds: {
        ask: SCENE_DEFAULTS.askThreshold,
        keyword: SCENE_DEFAULTS.keywordThreshold,
        suppressHours: SCENE_DEFAULTS.suppressMs / 3600000
      },
      dataDir
    };
  }

  function emitScene(force = false) {
    const now = Date.now();
    if (!force && now - state.lastEmitAt < 500) return;
    state.lastEmitAt = now;
    emit(EVENTS.SCENE_STATE, status());
  }

  function emitCapture() {
    emit(EVENTS.CAPTURE_STATE, captureSnapshot());
  }

  /**
   * 请求扩展在页面侧拉字幕（L1 官方接口，失败再由页面 DOM 兜底）。
   * 只在授权后的会话里触发一次；页面切换后重置。
   */
  function pullSubtitles() {
    if (!requestExtension) return;
    if (state.subtitle.pulled) return;
    if (!state.course || !state.session || state.consent.state !== CONSENT_STATES.ALLOWED) return;
    state.subtitle = { pulled: true, at: Date.now(), source: null, lang: null, error: null };
    const sent = requestExtension('page.subtitle.pull', {
      tabId: state.page?.tabId ?? null,
      url: state.page?.url ?? null,
      maxChars: 200000
    });
    log('subtitle', '请求扩展拉取字幕', { sent, courseId: state.course.id });
  }

  /** 浏览器页面身份：统一走 identity.mjs（bvid > aid+cid > season+集数 > 标题+集数 > 标题+时长桶） */
  function browserIdentity(page) {
    const p = page || {};
    return resolveIdentity({
      title: p.title || '',
      url: p.url || '',
      seasonId: p.seasonId || null,
      page: Number(p.page) > 0 ? Number(p.page) : null,
      cid: Number(p.cid) > 0 ? Number(p.cid) : null,
      durationMs: Math.round(Number(p.duration || 0) * 1000)
    });
  }

  /**
   * 浏览器路径建课/找课：和桌面端一样走 identity.mjs 的 canonical key，而不是只靠 scene.fingerprint。
   * - 同一集（同 canonical key）重用已有课程；
   * - 同一 BV 的不同分 P canonical 带 #pN，各自一门课，series_key 用于归组展示；
   * - 新课程指纹由 canonical key 派生，重启后仍能命中。
   */
  /** 只查不建：候选页在用户点“允许开启伴学”之前不能写 course 表，避免误开课程留下空壳 */
  function locateCourseForScene(scene) {
    const page = state.page || {};
    const identity = browserIdentity(page);
    let target = null;
    if (identity.canonicalKey) {
      const picked = pickCanonicalCourse(identity, { durationMs: Math.round(Number(page.duration || 0) * 1000) });
      if (picked.course) target = picked.course;
    }
    if (!target) {
      const legacy = store.getCourse(scene.fingerprint);
      // 旧指纹只在身份不冲突时沿用（例如历史的主页面课程）
      if (legacy && (!identity.canonicalKey || !legacy.canonicalKey || legacy.canonicalKey === identity.canonicalKey)) target = legacy;
    }
    return { identity, target };
  }

  /** 未授权候选课的临时对象：只活在内存里，id 为空，不会被任何落盘逻辑当成真课程 */
  function pendingCourse(scene) {
    const page = state.page || {};
    return {
      id: null,
      pending: true,
      fingerprint: scene.fingerprint,
      platform: page.platform === 'bilibili_desktop' ? 'bilibili_desktop' : 'bilibili',
      title: scene.title || '',
      url: scene.normalizedUrl || page.url || '',
      autoPolicy: 'ask',
      suppressUntil: null,
      totalDurationMs: Math.round(Number(page.duration || 0) * 1000),
      sceneConfidence: scene.confidence
    };
  }

  /**
   * 浏览器路径建课/找课：和桌面端一样走 identity.mjs 的 canonical key，而不是只靠 scene.fingerprint。
   * - 同一集（同 canonical key）重用已有课程；
   * - 同一 BV 的不同分 P canonical 带 #pN，各自一门课，series_key 用于归组展示；
   * - 新课程指纹与原始页面场景指纹一致，已有历史指纹仍然兼容。
   */
  function ensureCourseFromScene(scene, options = {}) {
    if (!scene || (!scene.candidate && !options.manual)) return null;
    const page = state.page || {};
    const { identity, target } = locateCourseForScene(scene);
    const fp = target ? target.fingerprint : scene.fingerprint;
    const title = options.title || scene.title;
    const upserted = store.upsertCourse({
      fingerprint: fp,
      platform: page.platform === 'bilibili_desktop' ? 'bilibili_desktop' : 'bilibili',
      title,
      upName: page.upName || null,
      zone: page.zone || null,
      url: scene.normalizedUrl,
      totalDurationMs: Math.round(Number(page.duration || 0) * 1000),
      seasonId: page.seasonId || null,
      seasonTitle: page.seasonTitle || null,
      pages: Array.isArray(page.pages) ? page.pages : [],
      sceneConfidence: scene.confidence,
      sceneReason: options.reason || scene.reason,
      ...(options.manual ? { source: 'manual' } : {})
    });
    if (upserted && identity.canonicalKey && typeof store.setCourseIdentity === 'function') {
      return store.setCourseIdentity(upserted.id, identity, { source: options.manual ? 'manual' : 'capture' }) || upserted;
    }
    return upserted;
  }

  function computeConsent(course, session) {
    const dismissedAt = course ? state.dismissed.get(course.fingerprint) : null;
    const fresh = dismissedAt && Date.now() - dismissedAt > DISMISS_TTL_MS;
    if (fresh) state.dismissed.delete(course.fingerprint);
    let suppressUntil = course ? course.suppressUntil : null;
    if (course) {
      const localUntil = state.localSuppress.get(course.fingerprint);
      if (localUntil && localUntil <= Date.now()) state.localSuppress.delete(course.fingerprint);
      else if (localUntil > Number(suppressUntil || 0)) suppressUntil = localUntil;
    }
    return decideConsent(
      {
        autoPolicy: course ? course.autoPolicy : 'ask',
        suppressUntil,
        sessionActive: Boolean(session),
        dismissedAt: fresh ? null : dismissedAt
      },
      Date.now()
    );
  }

  function settledNow(fingerprint) {
    // 同一页面只认一次进入：结束伴学/关掉视频后不再补问，
    // 换页、换课、换标签页（newEntry）时才清掉。不做定时过期，避免看着课又被弹一次。
    return Boolean(fingerprint && state.settled && state.settled.fingerprint === fingerprint);
  }

  /** 撤回询问：授权、拒绝、会话开始/结束、离开课程时都要清掉，避免授权窗停留或补弹 */
  function clearAsk(reason) {
    if (!state.ask) return false;
    const { id, fingerprint } = state.ask;
    state.ask = null;
    log('scene', '撤回伴学询问', { reason, id, fingerprint });
    return true;
  }

  /**
   * 只在"进入一门候选课程"时发起一次询问。
   * 会话中、会话结束后、已授权/拒绝/抑制的页面都不再发起，
   * 从根上避免"结束视频课时反而弹窗"。
   */
  function maybeAsk(scene) {
    if (!scene || !scene.candidate || !state.course) return false;
    if (state.session) return false;
    if (state.consent.state !== CONSENT_STATES.UNKNOWN) return false;
    if (settledNow(scene.fingerprint)) return false;
    if (state.ask && state.ask.fingerprint === scene.fingerprint) return false;
    state.askSeq += 1;
    state.ask = {
      id: `ask-${Date.now().toString(36)}-${state.askSeq}`,
      fingerprint: scene.fingerprint,
      title: state.course.title || scene.title,
      confidence: Number(scene.confidence) || 0,
      at: Date.now()
    };
    log('scene', '发起伴学询问', {
      id: state.ask.id,
      title: state.ask.title,
      confidence: state.ask.confidence,
      reason: scene.reason
    });
    return true;
  }

  function syncJobForPlayback() {
    if (!state.ingestJob) return;
    const playing = Boolean(state.page && state.page.playing);
    const desired = playing ? 'running' : 'paused';
    if (state.jobState === desired) return;
    state.ingestJob = store.setJobState(state.ingestJob.id, desired);
    state.jobState = desired;
    if (!playing) {
      store.updateCheckpoint(state.ingestJob.id, { lastTimeMs: Math.round(Number(state.page?.currentTime || 0) * 1000) });
    }
  }

  function trackCoverage() {
    if (!state.course || !state.session || state.consent.state !== CONSENT_STATES.ALLOWED) return;
    if (!state.page || !state.page.playing) return;
    const job = state.ingestJob || store.ensureJob(state.course.id, 'ingest');
    state.ingestJob = job;
    const checkpoint = job.checkpoint || {};
    const prev = Number.isFinite(checkpoint.lastTimeMs) ? Number(checkpoint.lastTimeMs) : null;
    const next = Math.round(Number(state.page.currentTime || 0) * 1000);
    if (prev == null) {
      store.updateCheckpoint(job.id, { lastTimeMs: next, coverage: mergeIntervals(checkpoint.coverage || []) });
      return;
    }
    const result = advanceCoverage(checkpoint.coverage || [], prev, next, 2500);
    const patch = { lastTimeMs: next };
    if (result.added) patch.coverage = result.intervals;
    if (result.seek) patch.lastSeekMs = next;
    store.updateCheckpoint(job.id, patch);
  }

  function onPageState(page) {
    if (page && page.platform === 'bilibili_desktop') {
      onDesktopPageState(page);
      return;
    }
    // 桌面采集进行中，浏览器扩展的页面状态不能改写当前课程/会话
    if (state.session && state.session.source === 'desktop') return;
    const prevPage = state.page;
    const askBefore = state.ask ? state.ask.id : null;
    state.page = page;
    const pageIdentity = browserIdentity(page);
    // 同一 BV 已经确认过课程：后续分集即使标题不含课程关键词也继承候选资格
    const knownBvid = Boolean(
      pageIdentity.bvid && store.coursesByCanonical(`bvid:${pageIdentity.bvid}`).length > 0
    );
    const scene = judgeScene(page, { knownBvid });
    const prevScene = state.scene;
    const prevFp = prevScene ? prevScene.fingerprint : null;
    const newEntry =
      !prevPage ||
      prevFp !== scene.fingerprint ||
      (prevPage.tabId != null && page.tabId != null && Number(prevPage.tabId) !== Number(page.tabId));
    state.scene = scene;
    // 进入新页面/新标签页 = 一次新的进入：允许重新询问；
    // 同一页面内（含结束会话后）保持静默，不做补问。
    if (newEntry) state.settled = null;
    if (!prevScene || prevScene.fingerprint !== scene.fingerprint) {
      log('scene', '场景判定', {
        title: scene.title,
        candidate: scene.candidate,
        confidence: Number(scene.confidence || 0).toFixed(2),
        reason: scene.reason,
        viewport: page?.viewport ?? null,
        playerMode: page?.playerMode ?? null,
        zone: page?.zone ?? null
      });
    }
    if (prevFp !== scene.fingerprint) {
      state.subtitle = { pulled: false, at: null, source: null, lang: null, error: null };
    }

    // 手动会话：只认页面离开，不参与场景判定收尾
    const manualSession = Boolean(state.session && state.session.source === 'manual');
    if (manualSession) {
      const sessionTab = state.session.tabId;
      const sameTab = sessionTab == null || page.tabId == null || Number(sessionTab) === Number(page.tabId);
      const sameUrl = scene.normalizedUrl === (state.course?.url || '');
      if (sameTab && sameUrl) {
        state.consent = { state: CONSENT_STATES.ALLOWED, source: 'manual', suppressUntil: null };
        state.ingestJob = store.ensureJob(state.course.id, 'ingest');
        trackCoverage();
        syncJobForPlayback();
        pullSubtitles();
        emitScene(false);
        return;
      }
      endSession('left_page');
      state.course = null;
      state.manualStopped = null;
    }

    // 用户手动结束后，同一页面保持静默，避免场景判定又把授权窗弹回来
    if (state.manualStopped) {
      if (scene.normalizedUrl === state.manualStopped.url) {
        state.consent = { state: CONSENT_STATES.DENIED, source: 'user_manual_stop', suppressUntil: null };
        emitScene(false);
        return;
      }
      state.manualStopped = null;
    }

    // 课程切换：结束旧会话
    // - 同一个 BV 换分 P：结束旧集会话，沿用授权，自动为新一集开会话（不重复弹窗）
    // - 换了 BV（另一门课）：结束旧会话且必须重新授权，不能越权抓别的视频
    const prevCourseBvid = state.course ? resolveIdentity({ url: state.course.url, title: state.course.title }).bvid || null : null;
    const sameBvid = Boolean(state.course && pageIdentity.bvid && prevCourseBvid && pageIdentity.bvid === prevCourseBvid);
    const inheritConsent = Boolean(sameBvid && state.session && state.consent.state === CONSENT_STATES.ALLOWED);
    let episodeSwitch = false;
    if (state.session && prevFp && prevFp !== scene.fingerprint) {
      if (sameBvid) {
        episodeSwitch = true;
        endSession('episode_changed');
        log('scene', '同视频换集', { from: state.course?.title || null, to: scene.title, bvid: pageIdentity.bvid, inheritConsent });
      } else {
        endSession('course_changed');
      }
    }

    if (scene.candidate) {
      // 延迟建课：只有已有课程或用户已授权（同 BV 换集沿用授权）时才写 course 表；
      // 新候选页在用户点“允许开启伴学”前只保留内存中的 pending 草稿。
      const located = locateCourseForScene(scene);
      const willInherit = episodeSwitch && inheritConsent;
      state.course = located.target || willInherit ? ensureCourseFromScene(scene) : pendingCourse(scene);
      store.putSceneCache({
        fingerprint: scene.fingerprint,
        isCourse: true,
        confidence: scene.confidence,
        reason: scene.reason,
        model: RULES_VERSION
      });
      // 同一 BV 换集：沿用上一集授权，直接为新一集开启会话
      if (episodeSwitch && inheritConsent && state.course && !state.session) {
        const sessionId = store.beginSession({
          courseId: state.course.id,
          tabId: page.tabId ?? null,
          mode: 'text_only',
          slideEnabled: 1,
          source: 'episode'
        });
        state.session = store.getSession(sessionId);
        state.ingestJob = store.ensureJob(state.course.id, 'ingest');
        if (state.ingestJob.state !== 'running') {
          state.ingestJob = store.setJobState(state.ingestJob.id, 'running');
        }
        store.ensureJob(state.course.id, 'slides');
        state.jobState = 'running';
        state.consent = { state: CONSENT_STATES.ALLOWED, source: 'same_bvid_episode', suppressUntil: state.course.suppressUntil || null };
        log('scene', '开启伴学', { courseId: state.course.id, sessionId, title: state.course.title, inherit: 'same_bvid_episode' });
      }
    } else if (prevFp && prevFp !== scene.fingerprint) {
      state.course = null;
      if (state.session) endSession('left_course');
    }

    if (state.course && state.course.id) {
      const existing = store.openSessionOf(state.course.id);
      if (existing && !state.session) {
        state.session = existing;
        state.ingestJob = store.ensureJob(state.course.id, 'ingest');
        state.jobState = state.ingestJob.state;
      }
    }

    state.consent = computeConsent(state.course, state.session);
    if (state.consent.state === CONSENT_STATES.ALLOWED && state.session) {
      state.ingestJob = store.ensureJob(state.course.id, 'ingest');
      trackCoverage();
      syncJobForPlayback();
      pullSubtitles();
    }
    // 只有"待授权 + 没有会话 + 刚进入课程"才询问；其余情况一律撤回
    if (!scene.candidate || !state.course || state.consent.state !== CONSENT_STATES.UNKNOWN || state.session) {
      clearAsk('not_pending');
    } else {
      maybeAsk(scene);
    }

    const askId = state.ask ? state.ask.id : null;
    emitScene(
      !prevScene ||
        prevScene.fingerprint !== scene.fingerprint ||
        prevScene.candidate !== scene.candidate ||
        state.session !== null ||
        askId !== askBefore
    );
  }

  function consent(action, extra = {}) {
    if (!state.course || !state.scene) {
      return { ok: false, error: { code: 'NO_CANDIDATE', message: '当前页面没有可开启的课程' } };
    }
    let course = state.course;
    if (action === CONSENT_ACTIONS.ALLOW) {
      // 用户点了允许才真正建课；此前只是内存里的 pending 草稿
      if (course.pending) {
        const materialized = ensureCourseFromScene(state.scene);
        if (!materialized) {
          return { ok: false, error: { code: 'COURSE_FAILED', message: '课程创建失败，请稍后重试' } };
        }
        state.course = materialized;
        course = materialized;
      }
      state.localSuppress.delete(course.fingerprint);
      if (!state.session) {
        const sessionId = store.beginSession({
          courseId: course.id,
          tabId: state.page?.tabId ?? null,
          mode: 'text_only',
          slideEnabled: 1
        });
        state.session = store.getSession(sessionId);
        state.ingestJob = store.ensureJob(course.id, 'ingest');
        // 续传：崩溃恢复后任务可能是 paused，用户再次授权时显式恢复
        if (state.ingestJob.state !== 'running') {
          state.ingestJob = store.setJobState(state.ingestJob.id, 'running');
        }
        store.ensureJob(course.id, 'slides');
        state.jobState = 'running';
        log('scene', '开启伴学', { courseId: course.id, sessionId, title: course.title });
      }
      state.dismissed.delete(course.fingerprint);
      state.settled = null;
      state.consent = { state: CONSENT_STATES.ALLOWED, source: 'user', suppressUntil: course.suppressUntil };
      // 以授权瞬间的播放位置作为覆盖基线，避免第一段覆盖丢失
      trackCoverage();
      syncJobForPlayback();
      pullSubtitles();
    } else if (action === CONSENT_ACTIONS.DENY) {
      state.dismissed.set(course.fingerprint, Date.now());
      state.consent = { state: CONSENT_STATES.DENIED, source: 'user_dismiss', suppressUntil: course.suppressUntil };
      if (state.session) endSession('user_declined');
      log('scene', '用户暂不', { courseId: course.id });
    } else if (action === CONSENT_ACTIONS.MUTE) {
      const until = Date.now() + SCENE_DEFAULTS.suppressMs;
      state.localSuppress.set(course.fingerprint, until);
      if (!course.pending) state.course = store.setCoursePolicy(course.id, { autoPolicy: 'ask', suppressUntil: until });
      state.consent = { state: CONSENT_STATES.SUPPRESSED, source: 'suppress_until', suppressUntil: until };
      if (state.session) endSession('user_muted');
      log('scene', '本次不再询问', { courseId: course.id || null, until });
    } else {
      return { ok: false, error: { code: 'BAD_ACTION', message: `未知授权动作：${action}` } };
    }
    // 用户已经做过选择：撤回询问窗，避免窗口停留
    clearAsk(`consent:${action}`);
    emitScene(true);
    emitCapture();
    return {
      ok: true,
      consent: state.consent,
      course: state.course && !state.course.pending ? presentCourse(state.course) : null,
      session: state.session,
      note: extra.note || null
    };
  }

  /**
   * 手动开启伴学：绕过场景判定，但仍然要求这是可采集的 B 站视频页。
   * 课程与会话都写 source=manual，后续采集/字幕/截帧链路与自动会话一致。
   */
  function manualStart(options = {}) {
    if (state.session) {
      return { ok: true, already: true, course: state.course, session: state.session, consent: state.consent };
    }
    if (options.extensionConnected === false) {
      return {
        ok: false,
        error: {
          code: 'EXTENSION_OFFLINE',
          message: `浏览器扩展未连接：请在 Edge/Chrome 中启用${BRAND}扩展，并打开要学习的 B 站视频页`
        }
      };
    }
    const page = state.page;
    if (!page || !page.url) {
      return {
        ok: false,
        error: { code: 'NO_PAGE', message: '还没有收到页面信息：请打开 B 站视频页，等页面加载完成后重试' }
      };
    }
    if (!isBiliVideoPage(page.url)) {
      return {
        ok: false,
        error: {
          code: 'NOT_VIDEO_PAGE',
          message: '当前页不是 B 站视频页：请打开 bilibili.com 的视频或番剧播放页后再开始伴学'
        }
      };
    }
    const duration = Number(page.duration || 0);
    if (page.hasVideo === false || duration < 10) {
      return {
        ok: false,
        error: {
          code: 'NO_PLAYER',
          message: '没有找到可用的视频播放器：请等视频画面加载出来（或先播放几秒）再试'
        }
      };
    }

    const title = String(page.title || '').trim() || fallbackCourseTitle(page.url);
    const pageIdentity = browserIdentity(page);
    const knownBvid = Boolean(pageIdentity.bvid && store.coursesByCanonical(`bvid:${pageIdentity.bvid}`).length > 0);
    const scene = judgeScene(page, { knownBvid });
    // 手动开启同样走 identity.mjs（同一集续用原课程，同一 BV 的不同分 P 各建一门课）
    const course = ensureCourseFromScene(scene, { manual: true, title, reason: `手动开启（${scene.reason}）` });
    if (!course) {
      return { ok: false, error: { code: 'COURSE_FAILED', message: '课程创建失败，请稍后重试' } };
    }

    state.scene = scene;
    state.course = course;
    state.manualStopped = null;
    state.ask = null;
    state.settled = null;
    state.dismissed.delete(scene.fingerprint);
    const sessionId = store.beginSession({
      courseId: course.id,
      tabId: page.tabId ?? null,
      mode: 'text_only',
      slideEnabled: 1,
      source: 'manual'
    });
    state.session = store.getSession(sessionId);
    state.consent = { state: CONSENT_STATES.ALLOWED, source: 'manual', suppressUntil: null };
    state.ingestJob = store.ensureJob(course.id, 'ingest');
    if (state.ingestJob.state !== 'running') {
      state.ingestJob = store.setJobState(state.ingestJob.id, 'running');
    }
    state.jobState = 'running';
    store.ensureJob(course.id, 'slides');
    store.putSceneCache({
      fingerprint: scene.fingerprint,
      isCourse: true,
      confidence: scene.confidence,
      reason: 'manual',
      model: RULES_VERSION
    });
    trackCoverage();
    syncJobForPlayback();
    pullSubtitles();
    log('scene', '手动开启伴学', {
      courseId: course.id,
      sessionId,
      title: course.title,
      source: 'manual',
      candidate: scene.candidate
    });
    emitScene(true);
    emitCapture();
    return { ok: true, course: presentCourse(course), session: state.session, consent: state.consent, source: 'manual' };
  }

  /** 手动结束：结束会话但不让场景判定在同一页面立刻重新弹授权 */
  function manualStop(reason = 'user_manual') {
    const wasManual = state.session?.source === 'manual';
    const course = state.course;
    const result = endSession(reason);
    if (wasManual && course) {
      state.course = course;
      state.manualStopped = { url: course.url || state.scene?.normalizedUrl || '', at: Date.now() };
      state.consent = { state: CONSENT_STATES.DENIED, source: 'user_manual_stop', suppressUntil: null };
      emitScene(true);
    }
    return {
      ok: true,
      stopped: Boolean(result.sessionId),
      course: presentCourse(state.course),
      session: null,
      consent: state.consent
    };
  }

  // ---------------------------------------------------------------------------
  // B 站桌面客户端（窗口采集）会话：显式开启，不走场景打分与授权窗。
  // 托盘勾选即视为授权；课程名取窗口标题，aid/cid 只在首次绑定时生效。
  // ---------------------------------------------------------------------------

  function desktopFingerprint(title, aid) {
    const name = String(title || '').trim();
    const key = `bilibili_desktop|${aid ? `av${aid}` : name}|${name}`;
    return crypto.createHash('sha256').update(key).digest('hex');
  }

  /**
   * 冲突另建时的指纹：canonical key + 第几次拆分。
   * 同一 canonical key 下已有课程但被判为「不是同一集」时使用，保证 fingerprint 唯一且可重放。
   */
  function desktopSplitFingerprint(canonicalKey, attempt = 0) {
    return crypto.createHash('sha256').update(`bilibili_desktop|split|${canonicalKey}|${attempt}`).digest('hex');
  }

  /** 同 canonical key 下选一条可续用的课程；标题类身份按 5% 时长差 / 6 小时间隔判冲突 */
  function pickCanonicalCourse(identity, { durationMs, nowMs = Date.now() } = {}) {
    const candidates = identity.canonicalKey ? store.coursesByCanonical(identity.canonicalKey) : [];
    for (const course of candidates) {
      const prevStable = ['bvid', 'aid_cid', 'season_episode'].includes(course.courseIdentity);
      const conflict = identityConflicts(
        { stable: prevStable, totalDurationMs: course.totalDurationMs, lastSeenAt: course.lastSeenAt, layer: course.courseIdentity },
        { stable: identity.stable, durationMs, nowMs, layer: identity.layer }
      );
      if (!conflict) return { course, conflict: false };
    }
    return { course: null, conflict: candidates.length > 0 };
  }

  function desktopUrl(title, aid, cid) {
    if (aid) return `https://www.bilibili.com/video/av${aid}${cid ? `?cid=${cid}` : ''}`;
    return `bilibili-desktop://window/${encodeURIComponent(String(title || '').trim())}`;
  }

  function desktopScene(course) {
    return {
      candidate: true,
      verdict: 'course',
      confidence: 1,
      reason: '桌面客户端窗口采集',
      signals: ['desktop-window'],
      fingerprint: course.fingerprint,
      courseKey: course.fingerprint,
      title: course.title,
      normalizedUrl: course.url,
      rulesVersion: RULES_VERSION
    };
  }

  function attachDesktopJob(course) {
    state.ingestJob = store.ensureJob(course.id, 'ingest');
    if (state.ingestJob.state !== 'running') {
      state.ingestJob = store.setJobState(state.ingestJob.id, 'running');
    }
    state.jobState = 'running';
    store.ensureJob(course.id, 'slides');
  }

  /** 重启后只收到 tickLocal 时，按标题/ aid / canonical key 找回已有课程与未结束会话 */
  function adoptDesktopCourse(page) {
    const fp = desktopFingerprint(page.title, page.aid);
    let course = store.getCourse(fp);
    if (!course) {
      // 冲突另建过的课程指纹不再等于标题指纹，按身份兜底找回最近一次采集
      const identity = resolveIdentity({ title: page.title, aid: page.aid, cid: page.cid, url: page.url });
      course = identity.canonicalKey ? store.coursesByCanonical(identity.canonicalKey)[0] || null : null;
    }
    if (!course) return null;
    state.course = course;
    const existing = store.openSessionOf(course.id);
    if (existing) {
      state.scene = desktopScene(course);
      state.session = existing;
      attachDesktopJob(course);
      state.consent = { state: CONSENT_STATES.ALLOWED, source: 'desktop_toggle', suppressUntil: null };
    } else {
      // 只有课程、没有会话：不制造候选，避免结束采集后又被当成"待授权课程"
      state.scene = null;
      state.session = null;
    }
    return course;
  }

  function desktopStart(payload = {}) {
    const title = String(payload.title || '').trim();
    if (!title) {
      return { ok: false, error: { code: 'NO_TITLE', message: '缺少窗口标题，无法绑定课程' } };
    }
    const aid = Number(payload.aid) || null;
    const cid = Number(payload.cid) || null;
    const durationMs = payload.durationMs == null ? null : Number(payload.durationMs);
    const seasonId = payload.seasonId == null || payload.seasonId === '' ? null : String(payload.seasonId);
    const url = desktopUrl(title, aid, cid);
    const identity = resolveIdentity({ title, aid, cid, url, seasonId, durationMs });
    const nowMs = Date.now();

    // 1) 旧指纹：同标题 / av 号续采（软删由 upsertCourse 恢复），但同名不同集要按身份拆开
    const fingerprint = desktopFingerprint(title, aid);
    const legacy = store.getCourse(fingerprint);
    const legacyStable = Boolean(legacy) && ['bvid', 'aid_cid', 'season_episode'].includes(legacy.courseIdentity);
    const legacyUsable =
      Boolean(legacy) &&
      !legacy.deletedAt &&
      !identityConflicts(
        {
          stable: legacyStable,
          totalDurationMs: legacy.totalDurationMs,
          lastSeenAt: legacy.lastSeenAt,
          layer: legacy.courseIdentity
        },
        { stable: identity.stable, durationMs, nowMs, layer: identity.layer }
      );

    // 2) canonical key：同一集（时长接近、强媒体 id 相同）直接续用；否则视为冲突，另建课程
    let target = legacyUsable ? legacy : null;
    let conflict = false;
    if (!target) {
      const picked = pickCanonicalCourse(identity, { durationMs, nowMs });
      target = picked.course;
      conflict = picked.conflict || Boolean(legacy);
    }

    // 同一时刻只保留一个桌面采集会话；换课时先收尾旧会话
    if (state.session && state.session.courseId !== (target && target.id)) {
      endSession('desktop_switch');
    }

    let course = target;
    if (course) {
      course = store.upsertCourse({
        fingerprint: course.fingerprint,
        platform: 'bilibili_desktop',
        title,
        upName: null,
        zone: null,
        url,
        totalDurationMs: durationMs,
        sceneConfidence: 1,
        sceneReason: 'desktop_client',
        source: 'manual'
      });
    } else {
      // 首次采集沿用旧指纹（与历史数据、重启恢复保持连续）；
      // 只有判为「同名不同集」时才派生拆分母指纹，保证两集不再落到同一条记录。
      let fp = fingerprint;
      if (conflict) {
        fp = desktopSplitFingerprint(identity.canonicalKey || title, 0);
        for (let attempt = 1; store.getCourse(fp) && attempt <= 50; attempt += 1) {
          fp = desktopSplitFingerprint(identity.canonicalKey || title, attempt);
        }
      }
      course = store.upsertCourse({
        fingerprint: fp,
        platform: 'bilibili_desktop',
        title,
        upName: null,
        zone: null,
        url,
        totalDurationMs: durationMs,
        sceneConfidence: 1,
        sceneReason: 'desktop_client',
        source: 'manual'
      });
    }
    if (!course) {
      return { ok: false, error: { code: 'COURSE_FAILED', message: '课程创建失败' } };
    }
    course = store.setCourseIdentity(course.id, identity, { source: 'capture', conflict }) || course;
    const reused = Boolean(target);

    state.course = course;
    state.scene = desktopScene(course);
    state.manualStopped = null;
    state.ask = null;
    state.settled = null;
    state.dismissed.delete(course.fingerprint);
    state.consent = { state: CONSENT_STATES.ALLOWED, source: 'desktop_toggle', suppressUntil: null };

    if (!state.session) {
      const sessionId = store.beginSession({
        courseId: course.id,
        tabId: null,
        mode: 'text_only',
        slideEnabled: 1,
        source: 'desktop'
      });
      state.session = store.getSession(sessionId);
      log('scene', '桌面客户端开启采集', { courseId: course.id, sessionId, title, aid, cid });
    }
    attachDesktopJob(course);
    emitScene(true);
    emitCapture();
    // 字幕覆盖：桌面端据此决定优先字幕轨还是补 ASR，并记录本节课走的路径
    const transcript = store.allTranscript(course.id);
    const courseDurationMs = Number(course.totalDurationMs) || 0;
    // 覆盖率只统计字幕轨（UP 主上传/智能字幕），ASR 不算“已有字幕”，
    // 否则上一轮 ASR 全覆盖会让新会话误判为字幕优先而不再转写。
    const subtitleRows = transcript.filter(
      (s) => s.source === 'official_sub' || s.source === 'ai_sub'
    );
    const cov = coverageOf(subtitleRows, courseDurationMs);
    const count = (src) => transcript.filter((s) => s.source === src).length;
    return {
      ok: true,
      courseId: course.id,
      sessionId: state.session?.id || null,
      course: {
        id: course.id,
        title: course.title,
        platform: course.platform || 'bilibili_desktop',
        url: course.url,
        timeReliable: false,
        canonicalKey: course.canonicalKey || null,
        identityLayer: course.courseIdentity || null,
        episodeNo: course.episodeNo,
        identityConflict: Boolean(course.identityConflict),
        mixedSuspected: Boolean(course.mixedSuspected)
      },
      reused,
      subtitle: {
        segments: transcript.length,
        coveredMs: cov.coveredMs,
        coverage: cov.ratio,
        durationMs: courseDurationMs || null,
        official: count('official_sub'),
        ai: count('ai_sub'),
        asr: count('asr')
      }
    };
  }

  function desktopStop(reason = 'desktop_stop') {
    if (!state.session || state.session.source === 'desktop') {
      const result = endSession(reason);
      // 窗口采集结束（关窗口 / 关采集）不是"进入新课程"：
      // 清掉候选场景，避免主进程按候选状态补弹授权窗。
      if (!state.session) state.scene = null;
      return { ok: true, sessionId: result.sessionId };
    }
    return { ok: true, sessionId: null };
  }

  /** 最近 N 个采集过的视频（桌面端 + 浏览器）：只读，不做清理；换课后仍可据此补生成 */
  function recentDesktopCourses(limit = 5) {
    return {
      ok: true,
      courses: store.recentDesktopCourses(limit),
      total: store.recentDesktopTotal()
    };
  }

  /** 播放器读数回写总时长（OCR 时间读数的副产物） */
  function desktopProgress(payload = {}) {
    const courseId = Number(payload.courseId) || state.course?.id || null;
    if (!courseId) return { ok: false, error: { code: 'NO_COURSE', message: '缺少 courseId' } };
    const course = store.getCourseById(courseId);
    if (!course) return { ok: false, error: { code: 'NO_COURSE', message: '课程不存在' } };
    const next = Number(payload.totalMs) || 0;
    const updated = next > 0 ? store.setCourseDuration(courseId, next) : course;
    // 时长变长后重新解析身份：标题+时长桶这一层要跟着新时长走，
    // 否则同一集下次开播会因桶位变化被判成另一门课。
    if (updated && next > 0) {
      const identity = resolveIdentity({
        title: updated.title,
        url: updated.url,
        seasonId: updated.seasonId,
        durationMs: updated.totalDurationMs
      });
      if (identity.canonicalKey && identity.canonicalKey !== updated.canonicalKey) {
        store.setCourseIdentity(courseId, identity, { source: 'progress' });
      }
    }
    return { ok: true, courseId, totalDurationMs: updated?.totalDurationMs ?? null };
  }

  function onDesktopPageState(page) {
    // 旧会话可能已结束（如应用重启），按标题找回课程再续采
    if (!state.course || !state.session) {
      adoptDesktopCourse(page);
    } else if (String(page.title || '').trim() !== state.course.title) {
      // 标题变了说明用户在切课：等驱动显式 start 新课程，避免把两门课写进同一会话
      return;
    }
    if (!state.course || !state.session) {
      state.page = page;
      emitScene(false);
      return;
    }
    state.page = page;
    state.consent = { state: CONSENT_STATES.ALLOWED, source: 'desktop_toggle', suppressUntil: null };
    state.ingestJob = store.ensureJob(state.course.id, 'ingest');
    trackCoverage();
    syncJobForPlayback();
    emitScene(false);
  }

  function desktopSubtitle(payload = {}) {
    // OCR/屏幕字幕按官方字幕形态入库（DB 的 source 枚举不含 ocr），note 标记来源；
    // ASR 由语音转写产生，DB/归一化都支持 asr，必须原样保留，便于区分与统计；
    // AI 智能字幕单独记为 ai_sub，和 UP 主上传的 official_sub 区分开。
    const source =
      payload.source === 'asr' ? 'asr' : payload.source === 'ai_sub' ? 'ai_sub' : 'official_sub';
    return subtitleReport({
      ...payload,
      source,
      note: payload.note || (source === 'asr' ? 'desktop-asr' : 'desktop-ocr'),
      lang: payload.lang || 'zh'
    });
  }

  function endSession(reason = 'user') {
    const sessionId = state.session?.id;
    const source = state.session?.source || null;
    const fingerprint = state.course?.fingerprint || state.scene?.fingerprint || null;
    if (sessionId) {
      store.endSession(sessionId, reason);
      log('scene', '结束会话', { sessionId, reason, source });
    }
    state.session = null;
    state.subtitle = { ...state.subtitle, pulled: false };
    if (state.ingestJob) {
      state.ingestJob = store.setJobState(state.ingestJob.id, 'paused', {
        error: reason === 'user' || reason === 'user_manual' || reason === 'left_page' ? null : reason
      });
      state.jobState = 'paused';
    }
    // 会话结束不是"进入课程"：撤回询问并给同一页面加静默，避免反手再弹授权窗。
    clearAsk(`session_end:${reason}`);
    if (fingerprint) state.settled = { fingerprint, at: Date.now() };
    if (source === 'desktop' && !state.session) state.scene = null;
    state.consent = { state: state.consent.state === CONSENT_STATES.DENIED ? CONSENT_STATES.DENIED : CONSENT_STATES.UNKNOWN, source: 'session_end', suppressUntil: state.course?.suppressUntil || null };
    state.capture = { ...state.capture, active: false };
    emitScene(true);
    emitCapture();
    return { ok: Boolean(sessionId), sessionId };
  }

  /** 桌面端每次想截图前调用：只回答"此刻是否在授权会话里、是否在播" */
  function captureCheck(options = {}) {
    const skip = (reason) => {
      const changed = !state.capture.lastSkip || state.capture.lastSkip.reason !== reason;
      state.capture.lastSkip = { reason, at: Date.now() };
      state.capture.active = false;
      if (changed) emitCapture();
      return { active: false, reason, paused: capturePaused() };
    };
    if (!state.course) return skip('no-course');
    if (!state.session) return skip('no-session');
    if (state.consent.state !== CONSENT_STATES.ALLOWED) return skip('not-allowed');
    // seek 采样时视频是"跳转中/暂停"的，只有 core 在落定窗口内放行才允许截帧
    if (!options.allowPaused && (!state.page || !state.page.playing)) return skip('paused');
    state.capture.active = true;
    state.capture.lastSkip = null;
    return {
      active: true,
      courseId: state.course.id,
      sessionId: state.session.id,
      title: state.course.title,
      intervalMs: 2000,
      hideDanmaku: Boolean(state.page.hasDanmaku)
    };
  }

  /**
   * 桌面端上报一帧结果。
   * payload: {action:'new'|'same'|'dropped', pageNo?, pageKey?, phash?, imagePath?, width?, height?,
   *           timeMs?, reason?, quality?, metrics?}
   * metrics: {laplacian, uniqueColors, dominantRatio, contentBbox, edgeCount}，来自采集侧质量门。
   */
  function slideReport(payload = {}) {
    if (!state.course || !state.course.id) return { ok: false, error: { code: 'NO_COURSE', message: '当前没有课程' } };
    const courseId = state.course.id;
    const sessionId = state.session?.id || null;
    const timeMs = Math.round(Number(payload.timeMs || (state.page?.currentTime || 0) * 1000));
    const action = payload.action;
    const quality = payload.metrics
      ? { ...payload.metrics, reason: payload.quality && payload.quality !== 'ok' ? payload.quality : null }
      : payload.quality && payload.quality !== 'ok'
        ? { reason: payload.quality }
        : null;
    let stored = null;

    if (action === 'new') {
      const byKey = payload.pageKey ? store.findSlideByPageKey(courseId, payload.pageKey) : null;
      // 模糊判重只在当前采集会话内做；跨会话的相似页是新一集的首页，不能被上一集吞掉。
      const dup =
        byKey ||
        (payload.phash
          ? store.findSimilarSlideRaw(courseId, payload.phash, DEDUPE_DEFAULTS.sameThreshold, hammingHex, sessionId)
          : null);
      if (dup) {
        store.touchSlide(dup.id, timeMs);
        stored = dup;
      } else {
        stored = store.addSlide({
          courseId,
          sessionId,
          firstMs: timeMs,
          lastMs: timeMs,
          phash: payload.phash,
          imagePath: payload.imagePath || '',
          width: payload.width || null,
          height: payload.height || null,
          qualityNote: payload.quality || 'ok',
          pageType: payload.pageType || 'slide',
          pageKey: payload.pageKey || null,
          titleText: payload.titleText || null,
          inkScore: payload.inkScore == null ? null : Number(payload.inkScore),
          quality
        });
        store.recordDedupe({ courseId, kind: 'slide', hash: payload.phash, refId: stored.id });
        store.recordBlock({
          courseId,
          sessionId: state.session?.id || null,
          kind: 'frame',
          blockKey: `slide:${stored.pageNo}`,
          contentHash: payload.phash,
          state: 'kept',
          detail: payload.imagePath || null
        });
      }
      state.capture = { ...state.capture, last: stored, lastAt: Date.now(), active: true };
    } else if (action === 'update') {
      const slide = payload.pageNo ? store.getSlideByNo(courseId, Number(payload.pageNo)) : null;
      if (slide) {
        stored = store.updateSlideImage(slide.id, {
          imagePath: payload.imagePath || slide.imagePath,
          width: payload.width || slide.width,
          height: payload.height || slide.height,
          phash: payload.phash || slide.phash,
          inkScore: payload.inkScore == null ? null : Number(payload.inkScore),
          lastMs: timeMs,
          quality
        });
      }
      state.capture = { ...state.capture, last: stored || state.capture.last, lastAt: Date.now(), active: true };
    } else if (action === 'board') {
      // 板书/代码片段单独归档：不进 PPT，只作为笔记配图与证据
      if (payload.segmentNo != null && payload.imagePath) {
        stored = store.upsertBoardFrame({
          courseId,
          segmentNo: Number(payload.segmentNo),
          firstMs: timeMs,
          lastMs: timeMs,
          imagePath: payload.imagePath,
          width: payload.width || null,
          height: payload.height || null,
          inkScore: payload.inkScore == null ? null : Number(payload.inkScore),
          ocrText: payload.ocrText || null
        });
        store.recordBlock({
          courseId,
          sessionId: state.session?.id || null,
          kind: 'frame',
          blockKey: `board:${payload.segmentNo}`,
          contentHash: null,
          state: 'kept',
          detail: payload.imagePath
        });
      }
      state.capture = { ...state.capture, active: true };
    } else if (action === 'dropped') {
      state.capture.dropped = {
        ...state.capture.dropped,
        [payload.reason || 'unknown']: (state.capture.dropped[payload.reason || 'unknown'] || 0) + 1
      };
      store.recordBlock({
        courseId,
        sessionId: state.session?.id || null,
        kind: 'frame',
        blockKey: `drop:${timeMs}`,
        state: 'dropped',
        detail: payload.reason || 'unknown'
      });
      state.capture = { ...state.capture, active: true };
    } else if (action === 'same') {
      if (payload.pageNo) {
        const slide = store.listSlides(courseId).find((s) => s.pageNo === payload.pageNo);
        if (slide) store.touchSlide(slide.id, timeMs);
      }
      state.capture = { ...state.capture, active: true };
    }

    emitCapture();
    return { ok: true, slide: stored, capture: captureSnapshot() };
  }

  /**
   * 扩展上报字幕：payload {segments:[{startMs,endMs,text,source,lang,confidence}], source?, lang?, error?}
   * 仅在授权会话内接受，按 20s 块 + 文本哈希幂等入库。
   */
  function subtitleReport(payload = {}) {
    const segments = Array.isArray(payload.segments) ? payload.segments : [];
    // ASR 尾段可能晚于切课/停会到达：只要带 courseId 且课程存在，就按旧课程入库，
    // 不恢复 consent、不改当前课程状态；浏览器扩展不带 courseId，仍走原有严格校验。
    const lateCourse =
      payload.source === 'asr' && Number(payload.courseId) ? store.getCourseById(Number(payload.courseId)) : null;
    const active = Boolean(state.session) && state.consent.state === CONSENT_STATES.ALLOWED;
    if (!state.course && !lateCourse) return { ok: false, reason: 'no-course' };
    if (!active && !lateCourse) return { ok: false, reason: 'not-allowed' };
    const sameAsCurrent = Boolean(state.course && lateCourse && state.course.id === lateCourse.id);
    const targetCourseId = lateCourse && (!active || !sameAsCurrent) ? lateCourse.id : state.course.id;
    const targetSessionId = active && (!lateCourse || sameAsCurrent) ? state.session?.id || null : null;
    const isLate = !targetSessionId;
    if (payload.error) {
      state.subtitle = {
        ...state.subtitle,
        pulled: true,
        at: Date.now(),
        error: String(payload.error),
        note: null
      };
      log('subtitle', '扩展拉取失败', { error: payload.error });
      emit(EVENTS.P1_STATE, status());
      return { ok: true, inserted: 0, error: String(payload.error), capture: captureSnapshot() };
    }
    log('subtitle', '字幕上报', {
      bvid: payload.bvid || null,
      lang: payload.lang || null,
      segments: segments.length,
      note: payload.note || null,
      courseId: targetCourseId,
      late: isLate,
      diag: payload.diag || null
    });
    // 多个 B 站标签页并存时可能拉到别的视频的字幕，用 bvid 对账，宁可不入库也不能串课
    const courseBv = (state.course?.url || '').match(/\/video\/(BV[0-9A-Za-z]+)/);
    if (payload.bvid && courseBv && payload.bvid !== courseBv[1]) {
      const error = `subtitle-source-mismatch:${payload.bvid}≠${courseBv[1]}`;
      state.subtitle = { pulled: true, at: Date.now(), source: null, lang: null, error, note: null };
      log('subtitle', '字幕来源与课程不一致，已丢弃', { bvid: payload.bvid, course: courseBv[1] });
      emit(EVENTS.P1_STATE, status());
      return { ok: true, inserted: 0, error, capture: captureSnapshot() };
    }
    let result;
    if (onSubtitles) {
      result = onSubtitles({
        courseId: targetCourseId,
        sessionId: targetSessionId,
        segments,
        lang: payload.lang || null,
        source: payload.source || segments[0]?.source || null,
        note: payload.note || (segments.length ? null : 'no-subtitle'),
        late: isLate
      });
      result = { inserted: result.added ?? 0, segments: result.normalized ?? segments.length };
    } else {
      result = store.addTranscriptSegments(targetCourseId, targetSessionId, segments);
    }
    if (!isLate) {
      state.subtitle = {
        pulled: true,
        at: Date.now(),
        source: payload.source || segments[0]?.source || null,
        lang: payload.lang || segments[0]?.lang || null,
        error: null,
        note: payload.note || (segments.length ? null : 'no-subtitle')
      };
      emit(EVENTS.P1_STATE, status());
    }
    log('subtitle', '字幕入库', { inserted: result.inserted, total: result.segments, source: payload.source || null, late: isLate, courseId: targetCourseId });
    return { ok: true, ...result, late: isLate, note: payload.note || null, capture: captureSnapshot() };
  }

  /** 启动时恢复：把崩溃残留的任务回退，并复用仍在进行的会话 */
  function recover() {
    const result = store.recoverInterrupted();
    if (state.course) {
      const existing = store.openSessionOf(state.course.id);
      if (existing) state.session = existing;
    }
    return result;
  }

  function resetForTest() {
    state.dismissed.clear();
    state.scene = null;
    state.ask = null;
    state.settled = null;
    state.course = null;
    state.session = null;
    state.consent = { state: CONSENT_STATES.UNKNOWN, source: 'policy_ask', suppressUntil: null };
    state.capture = { active: false, slides: 0, dropped: {}, last: null, lastAt: null };
    state.subtitle = { pulled: false, at: null, source: null, lang: null, error: null };
  }

  return {
    onPageState,
    onDesktopPageState,
    consent,
    manualStart,
    manualStop,
    desktopStart,
    desktopStop,
    desktopSubtitle,
    recentDesktopCourses,
    desktopProgress,
    endSession,
    captureCheck,
    slideReport,
    subtitleReport,
    status,
    recover,
    resetForTest,
    get state() {
      return state;
    }
  };
}
