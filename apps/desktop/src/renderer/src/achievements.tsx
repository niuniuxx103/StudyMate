import { TIME_JUMP_ACTIONS, isHttpUrl, resolveTimeJump } from '@cc/shared/time';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink } from 'react-router-dom';
import { dirOfCourse, findUnregisteredDirs } from './library-model';
import { COURSE_NAME_MAX, CourseName } from './course-name';
import { DESKTOP_TIME_HINT, formatMsClamped, videoDurationMs, courseTimeReliable } from './course/helpers';
import type {
  KnowledgePoint,
  LibraryArtifact,
  LibraryCourse,
  LibraryDir,
  LibraryIndex,
  LibrarySeries,
  PackPreview,
  ProductsStatus,
  RecentCourse,
  Snapshot,
  TrashBatch,
  WeeklyReport
} from './env';

/** 学习成果页：只做展示与触发，不承载对话；课程上下文仍由对话页自动注入。 */

const PACK_KINDS = ['notes', 'plan', 'review'] as const;
type PackKind = (typeof PACK_KINDS)[number];

const PACK_LABEL: Record<PackKind, string> = {
  notes: '结构化笔记',
  plan: '学习计划',
  review: '复习计划'
};

/** 导出格式：与 core 的 p4.packExport 取值一致 */
const EXPORT_FORMATS = [
  { id: 'word', label: 'Word 资料包', hint: '结构化笔记 / 学习计划 / 复习计划' },
  { id: 'apkg', label: 'Anki 卡包', hint: '一知识点一张卡，带时间锚点' },
  { id: 'markdown', label: 'Markdown 双链', hint: '一课程一索引 + 一知识点一文件' }
] as const;
type ExportFormat = (typeof EXPORT_FORMATS)[number]['id'];


const BUILD_REASONS: Record<string, string> = {
  'no-course': '当前没有课程上下文',
  'no-slides': '还没有课件页：请先播放课程并保持满屏',
  'empty-after-filter': '课件页未通过筛选：请确认是满屏播放，而不是小窗',
  'no-knowledge-points': '还没有有效知识点：等字幕生成后再试',
  busy: '上一次生成还没有结束',
  error: '生成过程出错，详见应用日志'
};

function formatBytes(bytes?: number) {
  const n = Number(bytes || 0);
  if (!n) return '0B';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function buildReason(reason?: string, error?: string) {
  const known = BUILD_REASONS[String(reason || '')];
  if (known) return known;
  if (error) return `生成失败：${error}`;
  return reason ? `生成失败：${reason}` : '生成失败';
}

/** 时长展示统一走共享时间格式化：非法值「—」，超过 1 小时补小时位 */
export function formatMs(ms?: number) {
  return formatMsClamped(ms, null);
}

/** 课程库：按 bvid+P（取不到则 fingerprint）在索引层归并，不改库存课程行 */
const LIB_KINDS = [
  { key: 'notes', label: '笔记' },
  { key: 'plan', label: '计划' },
  { key: 'review', label: '复习' },
  { key: 'deck', label: '课件' }
] as const;
type LibKind = (typeof LIB_KINDS)[number]['key'];
type ArtState = 'on' | 'stale' | 'off';

const ART_STATE_LABEL: Record<ArtState, string> = { on: '已生成', stale: '有更新', off: '未生成' };

function cleanCourseTitle(title: string) {
  return String(title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
}

function groupKeyOf(course: LibraryCourse) {
  const url = String(course.url || '');
  const bvid = url.match(/(BV[0-9A-Za-z]+)/)?.[1];
  if (!bvid) return `fp:${course.fingerprint}`;
  let p = '1';
  try {
    p = new URL(url).searchParams.get('p') || '1';
  } catch {
    /* 非法 URL 时按第 1P 归并 */
  }
  return `${bvid}#${p}`;
}

function formatWhen(seconds?: number) {
  if (!seconds) return '—';
  const date = new Date(seconds * 1000);
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(
    date.getHours()
  ).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatBytesLoose(bytes?: number) {
  const n = Number(bytes || 0);
  if (!n) return '0B';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function shiftDayKey(key: string, delta: number) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const date = new Date(y, m - 1, d + delta);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function weeklyRange(startKey?: string, endKey?: string) {
  if (!startKey || !endKey) return '';
  const last = shiftDayKey(endKey, -1);
  return `${startKey.slice(5)} 至 ${last.slice(5)}`;
}

function weeklyDuration(seconds?: number | null) {
  if (seconds == null) return '—';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

/** 资料页顶部：本周学习卡片；详情与桌宠播报都读同一份 report.weekly.get */
function WeeklyStudyCard() {
  const [data, setData] = useState<WeeklyReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    window.cc
      .weeklyReportGet()
      .then((res) => {
        if (alive) setData(res);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  const facts = data?.facts;
  return (
    <section className="card weekly-card">
      <div className="card-head">
        <h2>本周学习</h2>
        <span className="muted">{data ? weeklyRange(data.weekStart, data.weekEnd) : '加载中…'}</span>
      </div>
      {failed ? (
        <p className="muted">周报暂时读不出来，稍后刷新试试。</p>
      ) : !facts ? (
        <p className="muted">正在汇总本周学习记录…</p>
      ) : !facts.hasData ? (
        <p className="muted">本周还没有可统计的学习记录；看课或复习后这里会自动出现。</p>
      ) : (
        <>
          <div className="weekly-stats">
            <div className="weekly-stat">
              <strong>{facts.study.days ?? '—'}</strong>
              <span>学习天数</span>
            </div>
            <div className="weekly-stat">
              <strong>{weeklyDuration(facts.session.onSiteSeconds)}</strong>
              <span>在场时长</span>
            </div>
            <div className="weekly-stat">
              <strong>{facts.kp.added ?? '—'}</strong>
              <span>新增知识点</span>
            </div>
            <div className="weekly-stat">
              <strong>{facts.checkin.days == null ? '—' : `${facts.checkin.days}/${facts.checkin.total}`}</strong>
              <span>复习打卡</span>
            </div>
          </div>
          <div className="weekly-foot">
            <span className="muted">
              {facts.weak[0]
                ? `薄弱：${facts.weak[0].kpTitle}（${facts.weak[0].count} 次）`
                : '本周暂无薄弱章节'}
              {' · 时长为会话墙钟，含暂停/挂机'}
            </span>
            <NavLink className="btn btn-ghost" to="/review">
              查看详情
            </NavLink>
          </div>
        </>
      )}
    </section>
  );
}

interface LibraryGroup {
  key: string;
  title: string;
  lastAt: number;
  durationMs: number;
  seriesId: number | null;
  seriesOrder: number | null;
  courses: LibraryCourse[];
  dirs: LibraryDir[];
  missingCourses: LibraryCourse[];
  sessions: number;
  artifacts: Record<LibKind, { state: ArtState; courseId: number | null; path: string | null }>;
  artifactCount: number;
  targetCourseId: number;
  dirCourseId: number | null;
  dirBytes: number;
}

function buildGroups(index: LibraryIndex): LibraryGroup[] {
  const buckets = new Map<string, LibraryCourse[]>();
  for (const course of index.courses || []) {
    const key = groupKeyOf(course);
    const list = buckets.get(key) || [];
    list.push(course);
    buckets.set(key, list);
  }
  const groups: LibraryGroup[] = [];
  for (const [key, list] of buckets) {
    const courses = [...list].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    const dirs: LibraryDir[] = [];
    const missingCourses: LibraryCourse[] = [];
    for (const course of courses) {
      const dir = dirOfCourse(course, index.dirs || []);
      if (dir && !dirs.includes(dir)) dirs.push(dir);
      if (!dir) missingCourses.push(course);
    }
    const artifacts = {} as LibraryGroup['artifacts'];
    for (const kind of LIB_KINDS) {
      const rows: Array<{ courseId: number; item: LibraryArtifact }> = [];
      for (const course of courses) {
        const item = index.artifacts?.[course.id]?.[kind.key];
        if (item) rows.push({ courseId: course.id, item });
      }
      const fresh = rows.find((row) => row.item.exists && !row.item.stale);
      const anyExists = rows.find((row) => row.item.exists);
      const picked = fresh || anyExists || null;
      artifacts[kind.key] = {
        state: fresh ? 'on' : anyExists ? 'stale' : 'off',
        courseId: picked?.courseId ?? null,
        path: picked?.item.path ?? null
      };
    }
    const dirCourseId =
      courses.find((course) => dirOfCourse(course, index.dirs || []))?.id ?? null;
    const seriesCourse = courses.find((course) => course.seriesId != null) || null;
    const orders = courses.map((course) => course.seriesOrder).filter((value): value is number => value != null);
    groups.push({
      key,
      title: cleanCourseTitle(courses[0].title) || `#${courses[0].id}`,
      lastAt: Math.max(...courses.map((course) => course.lastSeenAt)),
      durationMs: Math.max(...courses.map((course) => course.totalDurationMs)),
      seriesId: seriesCourse?.seriesId ?? null,
      seriesOrder: orders.length ? Math.min(...orders) : null,
      courses,
      dirs,
      missingCourses,
      sessions: courses.reduce((sum, course) => sum + Number(index.sessions?.[course.id]?.sessions || 0), 0),
      artifacts,
      artifactCount: LIB_KINDS.filter((kind) => artifacts[kind.key].state !== 'off').length,
      targetCourseId: courses[0].id,
      dirCourseId,
      dirBytes: dirs.reduce((sum, dir) => sum + Number(dir.sizeBytes || 0), 0)
    });
  }
  return groups.sort((a, b) => b.lastAt - a.lastAt);
}

function RecentVideosCard({ job, sessionId }: { job: Snapshot['pet']['job']; sessionId: number | null }) {
  const [courses, setCourses] = useState<RecentCourse[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const runningCourseId = job?.state === 'running' ? job.courseId ?? null : null;

  async function refresh() {
    setLoading(true);
    try {
      const res = await window.cc.desktopRecent();
      const list = Array.isArray(res?.courses) ? res.courses : [];
      setCourses(list.slice(0, 5));
      setTotal(Number(res?.total ?? list.length));
    } catch (err) {
      setMsg({ type: 'err', text: `读取最近视频失败：${String(err)}` });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  // 生成结束/切换课程/换视频后刷新，保证列表与产物状态同步
  useEffect(() => {
    if (job?.state !== 'running') void refresh();
  }, [job?.state, job?.courseId, sessionId]);

  async function quick(courseId: number) {
    setMsg(null);
    try {
      const res = await window.cc.quickGenerate(courseId);
      if (!res?.ok && res?.reason !== 'busy') {
        setMsg({ type: 'err', text: res?.reason ? buildReason(res.reason) : '生成失败' });
      }
    } catch (err) {
      setMsg({ type: 'err', text: `生成失败：${String(err)}` });
    }
    await refresh();
  }

  async function openKind(courseId: number, kind: 'notes' | 'deck') {
    const res = await window.cc.openArtifact({ courseId, kind });
    if (!res?.ok) setMsg({ type: 'err', text: res?.message || '打开失败' });
  }

  return (
    <section className="card recent-card">
      <div className="card-head">
        <h2>最近视频</h2>
        <span className="badge badge-idle">
          {loading ? '读取中' : total > courses.length ? `${courses.length}/${total} 个` : `${courses.length} 个`}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void refresh()}>
          刷新
        </button>
      </div>
      <p className="muted">
        只显示最近 5 个采集过的视频{total > 5 ? `（共 ${total} 个）` : ''}；换到下一个视频后仍可在这里补生成 PPT
        与结构化笔记，数据不会随切换丢失。
      </p>
      {courses.length ? (
        <div className="recent-list">
          {courses.map((course) => {
            const deck = course.products?.deck || null;
            const notes = course.products?.pack?.items?.notes || null;
            const running = runningCourseId === course.id;
            return (
              <div key={course.id} className="recent-row">
                <div className="recent-main">
                  <div className="recent-title">
                    <CourseName name={cleanCourseTitle(course.title) || `#${course.id}`} max={COURSE_NAME_MAX.libraryRow} />
                  </div>
                  <div className="recent-meta">
                    <span>最近 {formatWhen(course.lastSeenAt / 1000)}</span>
                    <span>时长 {formatMs(course.totalDurationMs || 0)}</span>
                    <span>{course.segments} 段字幕</span>
                    <span>{course.kps} 条知识点</span>
                    <span>{course.slides} 张课件</span>
                  </div>
                </div>
                <div className="recent-badges">
                  <span className={`lib-dot is-${deck?.exists ? (deck.stale ? 'stale' : 'on') : 'off'}`}>
                    {deck?.exists ? (deck.stale ? '课件有更新' : '课件已生成') : '课件未生成'}
                  </span>
                  <span className={`lib-dot is-${notes?.exists ? (notes.stale ? 'stale' : 'on') : 'off'}`}>
                    {notes?.exists ? (notes.stale ? '笔记有更新' : '笔记已生成') : '笔记未生成'}
                  </span>
                </div>
                <div className="recent-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={Boolean(runningCourseId) && !running}
                    onClick={() => void quick(course.id)}
                  >
                    {running ? (job?.detail || '生成中…') : '生成资料'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={!notes?.exists}
                    onClick={() => void openKind(course.id, 'notes')}
                  >
                    打开笔记
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={!deck?.exists}
                    onClick={() => void openKind(course.id, 'deck')}
                  >
                    打开 PPT
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="muted">{loading ? '正在读取…' : '还没有采集过视频。'}</p>
      )}
      {msg ? <div className={`notice ${msg.type === 'err' ? 'notice-err' : ''}`}>{msg.text}</div> : null}
    </section>
  );
}

function CourseLibrary({
  selectedCourseId,
  onSwitched
}: {
  selectedCourseId: number | null;
  onSwitched: (title: string) => void;
}) {
  const [index, setIndex] = useState<LibraryIndex | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'has' | 'none'>('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [groupMode, setGroupMode] = useState<'series' | 'flat'>('series');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [showNewSeries, setShowNewSeries] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAssignGroupKey, setPendingAssignGroupKey] = useState<string | null>(null);
  const [pendingFocusSeriesId, setPendingFocusSeriesId] = useState<number | null>(null);
  const [flashSeriesId, setFlashSeriesId] = useState<number | null>(null);
  const [flashGroupKey, setFlashGroupKey] = useState<string | null>(null);
  const [dragGroupKey, setDragGroupKey] = useState<string | null>(null);
  const [dragSeriesId, setDragSeriesId] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dropRowKey, setDropRowKey] = useState<string | null>(null);
  const [assignMenuKey, setAssignMenuKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LibraryGroup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [openSeriesCards, setOpenSeriesCards] = useState<Set<string>>(new Set());
  const libraryRef = useRef<HTMLElement | null>(null);
  const seriesInputRef = useRef<HTMLInputElement | null>(null);
  const assignMenuRef = useRef<HTMLDivElement | null>(null);
  const assignTriggerRefs = useRef(new Map<string, HTMLButtonElement>());
  const groupRefs = useRef(new Map<string, HTMLElement>());
  const seriesRefs = useRef(new Map<number, HTMLElement>());

  async function refresh() {
    setLoading(true);
    setMsg(null);
    try {
      const fresh = await window.cc.libraryIndex();
      if (!fresh?.ok) {
        setMsg({ type: 'err', text: fresh?.message || '读取课程库失败' });
        setIndex(fresh || null);
      } else {
        setIndex(fresh);
      }
    } catch (err) {
      setMsg({ type: 'err', text: `读取课程库失败：${String(err)}` });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const groups = useMemo(() => (index ? buildGroups(index) : []), [index]);

  const unregistered = useMemo(() => (index ? findUnregisteredDirs(index) : []), [index]);

  const seriesList = useMemo(
    () => [...(index?.series || [])].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
    [index]
  );

  const visible = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return groups.filter((group) => {
      if (keyword) {
        const haystack = [group.title, ...group.courses.map((course) => course.title)]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (filter === 'has' && group.artifactCount === 0) return false;
      if (filter === 'none' && group.artifactCount > 0) return false;
      return true;
    });
  }, [groups, search, filter]);

  const seriesSections = useMemo(() => {
    const bySeries = new Map<number, LibraryGroup[]>();
    const ungrouped: LibraryGroup[] = [];
    for (const group of visible) {
      if (group.seriesId == null) {
        ungrouped.push(group);
        continue;
      }
      const list = bySeries.get(group.seriesId) || [];
      list.push(group);
      bySeries.set(group.seriesId, list);
    }
    const sortGroups = (list: LibraryGroup[]) =>
      [...list].sort((a, b) => {
        if (a.seriesOrder != null && b.seriesOrder != null && a.seriesOrder !== b.seriesOrder) {
          return a.seriesOrder - b.seriesOrder;
        }
        if (a.seriesOrder != null && b.seriesOrder == null) return -1;
        if (a.seriesOrder == null && b.seriesOrder != null) return 1;
        return b.lastAt - a.lastAt;
      });
    const sections = seriesList.map((series) => ({
      series,
      groups: sortGroups(bySeries.get(series.id) || [])
    }));
    return [...sections, { series: null as LibrarySeries | null, groups: ungrouped }];
  }, [visible, seriesList]);

  function validateSeriesTitle(title: string) {
    if (!title) return '系列名不能为空';
    if (title.length > 60) return `系列名最多 60 个字符，当前 ${title.length} 个`;
    if (seriesList.some((series) => series.title === title)) return `已存在同名系列「${title}」`;
    return null;
  }

  function openNewSeries(pendingGroupKey: string | null = null) {
    setShowNewSeries(true);
    setFormError(null);
    setPendingAssignGroupKey(pendingGroupKey);
    setNewSeriesTitle('');
    setAssignMenuKey(null);
  }

  function closeNewSeries() {
    setShowNewSeries(false);
    setFormError(null);
    setPendingAssignGroupKey(null);
    setNewSeriesTitle('');
  }

  async function createSeries() {
    const title = newSeriesTitle.trim();
    const error = validateSeriesTitle(title);
    if (error) {
      setFormError(error);
      seriesInputRef.current?.focus();
      return;
    }
    setFormError(null);
    setBusyKey('new-series');
    try {
      const res = await window.cc.seriesCreate({ title, kind: 'topic' });
      if (!res?.ok) {
        setFormError(res?.message || '创建系列失败');
        seriesInputRef.current?.focus();
        return;
      }
      const created = res.series;
      const pendingGroup = pendingAssignGroupKey
        ? groups.find((group) => group.key === pendingAssignGroupKey) || null
        : null;
      let assignError: string | null = null;
      if (created && pendingGroup) {
        const assigned = await window.cc.seriesAssign({
          seriesId: created.id,
          courseIds: pendingGroup.courses.map((course) => course.id)
        });
        if (!assigned?.ok) assignError = assigned?.message || '系列已创建，但课程归入失败';
      }
      setNewSeriesTitle('');
      setShowNewSeries(false);
      setFormError(null);
      setPendingAssignGroupKey(null);
      setGroupMode('series');
      await refresh();
      if (created?.id) {
        openSection(created.id);
        setPendingFocusSeriesId(created.id);
        setFlashSeriesId(created.id);
        window.setTimeout(() => setFlashSeriesId(null), 1000);
      }
      if (pendingGroup) setFlashGroupKey(pendingGroup.key);
      setMsg(
        assignError
          ? { type: 'err', text: assignError }
          : {
              type: 'ok',
              text: pendingGroup
                ? `已创建系列「${title}」，并归入「${pendingGroup.title}」。`
                : `已创建系列「${title}」，可以用「归入系列…」把课程放进去。`
            }
      );
    } catch (err) {
      setFormError(`创建系列失败：${String(err)}`);
    } finally {
      setBusyKey(null);
    }
  }

  async function assignGroup(group: LibraryGroup, seriesId: number | null) {
    const key = `assign:${group.key}:${seriesId ?? 'none'}`;
    setBusyKey(key);
    setAssignMenuKey(null);
    try {
      const res = await window.cc.seriesAssign({
        seriesId,
        courseIds: group.courses.map((course) => course.id)
      });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '课程归组失败' });
        return;
      }
      openSection(seriesId);
      await refresh();
      setFlashGroupKey(group.key);
      window.setTimeout(() => setFlashGroupKey(null), 1000);
      setMsg({ type: 'ok', text: seriesId == null ? `已把「${group.title}」移出系列` : `已把「${group.title}」归入系列` });
    } catch (err) {
      setMsg({ type: 'err', text: `课程归组失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function softDeleteTarget() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await window.cc.courseTrashSoftDelete({
        courseIds: deleteTarget.courses.map((course) => course.id)
      });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '删除课程失败' });
        return;
      }
      setDeleteTarget(null);
      await refresh();
      setMsg({
        type: 'ok',
        text: `已把「${deleteTarget.title}」移入回收站；文件暂未移动，可在回收站恢复。`
      });
    } catch (err) {
      setMsg({ type: 'err', text: `删除课程失败：${String(err)}` });
    } finally {
      setDeleting(false);
    }
  }

  async function reorderGroups(seriesId: number, sourceKey: string, targetKey: string) {
    const section = seriesSections.find((item) => item.series?.id === seriesId);
    if (!section) return;
    const keys = section.groups.map((group) => group.key);
    const from = keys.indexOf(sourceKey);
    const to = keys.indexOf(targetKey);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...section.groups];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    const orderedCourseIds = next.flatMap((group) => group.courses.map((course) => course.id));
    setBusyKey(`order:${seriesId}`);
    try {
      const res = await window.cc.seriesCoursesReorder({ seriesId, orderedCourseIds });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '系列内排序失败' });
        return;
      }
      await refresh();
      setFlashGroupKey(sourceKey);
      window.setTimeout(() => setFlashGroupKey(null), 1000);
    } catch (err) {
      setMsg({ type: 'err', text: `系列内排序失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function moveGroup(group: LibraryGroup, delta: -1 | 1) {
    if (group.seriesId == null) return;
    const section = seriesSections.find((item) => item.series?.id === group.seriesId);
    if (!section) return;
    const index = section.groups.findIndex((item) => item.key === group.key);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= section.groups.length) return;
    const next = [...section.groups];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    const orderedCourseIds = next.flatMap((item) => item.courses.map((course) => course.id));
    setBusyKey(`order:${group.seriesId}`);
    try {
      const res = await window.cc.seriesCoursesReorder({
        seriesId: group.seriesId,
        orderedCourseIds
      });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '系列内排序失败' });
        return;
      }
      await refresh();
      setFlashGroupKey(group.key);
      window.setTimeout(() => setFlashGroupKey(null), 1000);
    } catch (err) {
      setMsg({ type: 'err', text: `系列内排序失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function reorderSeries(sourceId: number, targetId: number) {
    if (sourceId === targetId) return;
    const ids = seriesList.map((series) => series.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setBusyKey('order:series');
    try {
      const res = await window.cc.seriesReorder({ orderedIds: next });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '系列排序失败' });
        return;
      }
      await refresh();
      setFlashSeriesId(sourceId);
      window.setTimeout(() => setFlashSeriesId(null), 1000);
    } catch (err) {
      setMsg({ type: 'err', text: `系列排序失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function moveSeries(seriesId: number, delta: -1 | 1) {
    const index = seriesList.findIndex((series) => series.id === seriesId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= seriesList.length) return;
    const next = seriesList.map((series) => series.id);
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setBusyKey('order:series');
    try {
      const res = await window.cc.seriesReorder({ orderedIds: next });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '系列排序失败' });
        return;
      }
      await refresh();
      setFlashSeriesId(seriesId);
      window.setTimeout(() => setFlashSeriesId(null), 1000);
    } catch (err) {
      setMsg({ type: 'err', text: `系列排序失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  function deletionStats(group: LibraryGroup) {
    const totals = { transcripts: 0, slides: 0, kps: 0, artifacts: 0 };
    for (const course of group.courses) {
      const count = index?.counts?.[course.id];
      if (count) {
        totals.transcripts += Number(count.transcripts || 0);
        totals.slides += Number(count.slides || 0);
        totals.kps += Number(count.kps || 0);
      }
      const pack = index?.artifacts?.[course.id];
      if (pack) {
        for (const kind of LIB_KINDS) {
          if (pack[kind.key]?.exists) totals.artifacts += 1;
        }
      }
    }
    return totals;
  }

  function openSection(seriesId: number | null) {
    const key = seriesId == null ? 'ungrouped' : String(seriesId);
    setOpenSeriesCards((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  }

  function toggleSection(seriesId: number | null) {
    const key = seriesId == null ? 'ungrouped' : String(seriesId);
    setOpenSeriesCards((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function chooseAssign(group: LibraryGroup, seriesId: number | null) {
    setAssignMenuKey(null);
    void assignGroup(group, seriesId);
  }

  function handleAssignMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      const key = assignMenuKey;
      setAssignMenuKey(null);
      if (key) assignTriggerRefs.current.get(key)?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')
    );
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = current;
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
    if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = items.length - 1;
    items[next]?.focus();
  }

  useEffect(() => {
    if (!showNewSeries) return;
    const timer = window.setTimeout(() => seriesInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [showNewSeries]);

  useEffect(() => {
    if (!assignMenuKey) return;
    const timer = window.setTimeout(() => {
      assignMenuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [assignMenuKey]);

  useEffect(() => {
    if (!assignMenuKey) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-assign-trigger]')) return;
      if (assignMenuRef.current && target && !assignMenuRef.current.contains(target)) {
        setAssignMenuKey(null);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [assignMenuKey]);

  useEffect(() => {
    if (pendingFocusSeriesId == null) return;
    const timer = window.setTimeout(() => {
      const element = seriesRefs.current.get(pendingFocusSeriesId);
      element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element?.querySelector<HTMLElement>('.lib-series-head')?.focus({ preventScroll: true });
      setPendingFocusSeriesId(null);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [pendingFocusSeriesId, index]);

  useEffect(() => {
    if (!flashGroupKey) return;
    const element = groupRefs.current.get(flashGroupKey);
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    element?.querySelector<HTMLElement>('.lib-row-title')?.focus({ preventScroll: true });
  }, [flashGroupKey, index]);

  useEffect(() => {
    if (!dragGroupKey && dragSeriesId == null) return;
    const scroller = libraryRef.current?.closest('.content') as HTMLElement | null;
    if (!scroller) return;
    const scrollBox = scroller;
    let velocity = 0;
    let raf = 0;
    const edge = 88;
    const maxSpeed = 18;
    function onDragOver(event: DragEvent) {
      const rect = scrollBox.getBoundingClientRect();
      const y = event.clientY;
      if (y < rect.top + edge) {
        velocity = -Math.min(maxSpeed, Math.max(2, Math.ceil(((rect.top + edge - y) / edge) * maxSpeed)));
      } else if (y > rect.bottom - edge) {
        velocity = Math.min(maxSpeed, Math.max(2, Math.ceil(((y - (rect.bottom - edge)) / edge) * maxSpeed)));
      } else {
        velocity = 0;
      }
    }
    function stop() {
      velocity = 0;
    }
    function tick() {
      if (velocity) scrollBox.scrollTop += velocity;
      raf = requestAnimationFrame(tick);
    }
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('dragend', stop, true);
    window.addEventListener('drop', stop, true);
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('dragend', stop, true);
      window.removeEventListener('drop', stop, true);
      cancelAnimationFrame(raf);
    };
  }, [dragGroupKey, dragSeriesId]);

  async function openKind(courseId: number, kind: LibKind) {
    const res = await window.cc.openArtifact({ courseId, kind });
    if (!res?.ok) setMsg({ type: 'err', text: res?.message || '打开失败' });
  }

  async function reveal(courseId: number) {
    const res = await window.cc.libraryReveal(courseId);
    if (!res?.ok) setMsg({ type: 'err', text: res?.message || '打开文件夹失败' });
  }

  async function switchCourse(group: LibraryGroup) {
    setBusyKey(group.key);
    try {
      const res = await window.cc.courseSelect(group.targetCourseId);
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '切换课程失败' });
        return;
      }
      // 成功反馈由页头下方的切换提示条承担（含完整课程名与悬停浮层），这里不再重复展示
      onSwitched(group.title);
      setMsg(null);
    } catch (err) {
      setMsg({ type: 'err', text: `切换课程失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function quickGenerate(group: LibraryGroup) {
    const key = `quick:${group.key}`;
    setBusyKey(key);
    setMsg(null);
    try {
      const res = await window.cc.quickGenerate(group.targetCourseId);
      if (!res?.ok && res?.reason !== 'busy') {
        setMsg({ type: 'err', text: res?.reason ? buildReason(res.reason) : '生成失败' });
      }
      await refresh();
    } catch (err) {
      setMsg({ type: 'err', text: `生成失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  async function register(dir: LibraryDir) {
    setBusyKey(dir.name);
    try {
      const res = await window.cc.libraryRegister(dir.name);
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '登记失败' });
        return;
      }
      setMsg({ type: 'ok', text: `已登记目录「${dir.name}」` });
      await refresh();
    } catch (err) {
      setMsg({ type: 'err', text: `登记失败：${String(err)}` });
    } finally {
      setBusyKey(null);
    }
  }

  function renderGroup(group: LibraryGroup, sectionSeriesId: number | null) {
    const isCurrent = group.courses.some((course) => course.id === selectedCourseId);
    const isOpen = expanded === group.key;
    const missing = group.missingCourses.length > 0;
    const rowState = !group.dirCourseId ? '文件缺失' : missing ? `部分缺失 ${group.missingCourses.length}` : '';
    const dragging = dragGroupKey === group.key;
    const sectionGroups =
      sectionSeriesId == null
        ? []
        : seriesSections.find((item) => item.series?.id === sectionSeriesId)?.groups || [];
    const orderIndex = sectionGroups.findIndex((item) => item.key === group.key);
    const canMoveUp = orderIndex > 0;
    const canMoveDown = orderIndex >= 0 && orderIndex < sectionGroups.length - 1;
    return (
      <article
        key={group.key}
        data-group-key={group.key}
        ref={(element) => {
          if (element) groupRefs.current.set(group.key, element);
          else groupRefs.current.delete(group.key);
        }}
        className={`lib-row ${isOpen ? 'is-open' : ''} ${dragging ? 'is-dragging' : ''} ${
          dropRowKey === group.key ? 'is-drop-target' : ''
        } ${flashGroupKey === group.key ? 'is-flash' : ''}`}
        draggable={groupMode === 'series'}
        onDragStart={(event) => {
          if (groupMode !== 'series') return;
          setDragGroupKey(group.key);
          setDragSeriesId(null);
          setDropTarget(null);
          setDropRowKey(null);
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', group.key);
        }}
        onDragEnd={() => {
          setDragGroupKey(null);
          setDropTarget(null);
          setDropRowKey(null);
        }}
        onDragOver={(event) => {
          if (groupMode !== 'series' || !dragGroupKey) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          setDropTarget(sectionSeriesId == null ? 'ungrouped' : `series:${sectionSeriesId}`);
          setDropRowKey(group.key);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDropRowKey(null);
          }
        }}
        onDrop={(event) => {
          if (groupMode !== 'series' || !dragGroupKey) return;
          event.preventDefault();
          event.stopPropagation();
          const source = groups.find((item) => item.key === dragGroupKey);
          setDragGroupKey(null);
          setDropTarget(null);
          setDropRowKey(null);
          if (!source) return;
          if (source.key === group.key) return;
          if (sectionSeriesId != null && source.seriesId === sectionSeriesId) {
            void reorderGroups(sectionSeriesId, source.key, group.key);
            return;
          }
          void assignGroup(source, sectionSeriesId);
        }}
      >
        <div className="lib-row-main">
          <button
            type="button"
            className="lib-row-title"
            onClick={() => setExpanded(isOpen ? null : group.key)}
            title={isOpen ? '收起会话与目录' : '展开会话与目录'}
          >
            <span className="lib-caret">{isOpen ? '▾' : '▸'}</span>
            <span className="lib-title-text">
              <CourseName name={group.title} max={COURSE_NAME_MAX.libraryRow} />
            </span>
          </button>
          <div className="lib-row-sub">
            <span>最近 {formatWhen(group.lastAt)}</span>
            <span>时长 {formatMs(group.durationMs)}</span>
            <span>{group.sessions} 次会话</span>
            <span>
              {group.dirs.length} 个目录 · {formatBytesLoose(group.dirBytes)}
            </span>
            {isCurrent ? <span className="badge badge-ok">当前</span> : null}
            {rowState ? <span className="badge lib-badge-missing">{rowState}</span> : null}
            {groupMode === 'series' ? <span className="lib-drag-hint">拖动可归组 / 排序</span> : null}
          </div>
        </div>

        <div className="lib-row-badges">
          {LIB_KINDS.map((kind) => {
            const state = group.artifacts[kind.key].state;
            return (
              <span
                key={kind.key}
                className={`lib-dot is-${state}`}
                title={`${kind.label}：${ART_STATE_LABEL[state]}`}
              >
                {kind.label}
              </span>
            );
          })}
        </div>

        <div className="lib-row-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-assign-trigger={group.key}
            ref={(element) => {
              if (element) assignTriggerRefs.current.set(group.key, element);
              else assignTriggerRefs.current.delete(group.key);
            }}
            aria-haspopup="menu"
            aria-expanded={assignMenuKey === group.key}
            title="不拖拽，直接从系列列表里选择"
            onClick={() => setAssignMenuKey(assignMenuKey === group.key ? null : group.key)}
          >
            归入系列…
          </button>
          {groupMode === 'series' && group.seriesId != null ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm lib-order-btn"
                disabled={!canMoveUp || busyKey !== null}
                aria-label="在系列内上移"
                title="在系列内上移"
                onClick={() => void moveGroup(group, -1)}
              >
                上移
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm lib-order-btn"
                disabled={!canMoveDown || busyKey !== null}
                aria-label="在系列内下移"
                title="在系列内下移"
                onClick={() => void moveGroup(group, 1)}
              >
                下移
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!group.dirCourseId}
            title={group.dirCourseId ? '在资源管理器中打开课程目录' : '课程目录不存在'}
            onClick={() => group.dirCourseId && void reveal(group.dirCourseId)}
          >
            打开文件夹
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={group.artifacts.notes.state === 'off'}
            title={group.artifacts.notes.state === 'off' ? '还没有笔记' : '打开结构化笔记'}
            onClick={() =>
              group.artifacts.notes.courseId &&
              void openKind(group.artifacts.notes.courseId, 'notes')
            }
          >
            打开笔记
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={group.artifacts.deck.state === 'off'}
            title={group.artifacts.deck.state === 'off' ? '还没有课件 PPT' : '打开课件 PPT'}
            onClick={() =>
              group.artifacts.deck.courseId && void openKind(group.artifacts.deck.courseId, 'deck')
            }
          >
            打开课件 PPT
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyKey !== null}
            title="不切换当前课程，直接生成该课程的 PPT 与结构化笔记"
            onClick={() => void quickGenerate(group)}
          >
            {busyKey === `quick:${group.key}` ? '生成中…' : '生成资料'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyKey === group.key || isCurrent}
            onClick={() => void switchCourse(group)}
          >
            {isCurrent ? '当前课程' : busyKey === group.key ? '切换中…' : '切到该课程'}
          </button>
          {groupMode === 'series' && group.seriesId != null ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busyKey !== null}
              onClick={() => void assignGroup(group, null)}
            >
              移出系列
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-sm lib-danger"
            onClick={() => setDeleteTarget(group)}
          >
            删除
          </button>
        </div>

        {assignMenuKey === group.key ? (
          <div
            className="lib-assign-menu"
            role="menu"
            aria-label="归入系列"
            ref={assignMenuRef}
            onKeyDown={handleAssignMenuKeyDown}
          >
            <div className="lib-assign-menu-title">选择系列</div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={group.seriesId == null}
              className={group.seriesId == null ? 'is-checked' : ''}
              onClick={() => chooseAssign(group, null)}
            >
              未归组
            </button>
            {seriesList.map((series) => (
              <button
                key={series.id}
                type="button"
                role="menuitemradio"
                aria-checked={group.seriesId === series.id}
                className={group.seriesId === series.id ? 'is-checked' : ''}
                onClick={() => chooseAssign(group, series.id)}
              >
                {series.title}
              </button>
            ))}
            <div className="lib-assign-menu-sep" />
            <button type="button" role="menuitem" onClick={() => openNewSeries(group.key)}>
              ＋ 新建系列…
            </button>
          </div>
        ) : null}

        {isOpen ? (
          <div className="lib-detail">
            <table className="lib-table">
              <thead>
                <tr>
                  <th>课程 / 会话</th>
                  <th>最近学习</th>
                  <th>时长</th>
                  <th>目录</th>
                  <th>知识点</th>
                </tr>
              </thead>
              <tbody>
                {group.courses.map((course) => {
                  const dir = dirOfCourse(course, index?.dirs || []);
                  const rows = (index?.sessionRows || []).filter((row) => row.courseId === course.id);
                  const stats = index?.sessions?.[course.id];
                  const counts = index?.counts?.[course.id];
                  return (
                    <tr key={course.id} className={!dir ? 'is-missing' : ''}>
                      <td>
                        <div className="lib-course-title">
                          #{course.id}{' '}
                          <CourseName
                            name={cleanCourseTitle(course.title)}
                            max={COURSE_NAME_MAX.libraryDetail}
                          />
                        </div>
                        <div className="lib-session-list">
                          {rows.length
                            ? rows.map((row) => (
                                <span key={row.id} className="lib-session">
                                  会话 {row.id} · {formatWhen(row.startedAt)}
                                  {row.endedAt ? ` → ${formatWhen(row.endedAt)}` : ' · 进行中'}
                                </span>
                              ))
                            : <span className="lib-session">暂无会话记录</span>}
                        </div>
                      </td>
                      <td>{formatWhen(course.lastSeenAt)}</td>
                      <td>{formatMs(stats?.durationMs || course.totalDurationMs)}</td>
                      <td>
                        {dir ? (
                          <span className="lib-dir" title={dir.name}>
                            {dir.name} · {formatBytesLoose(dir.sizeBytes)}
                          </span>
                        ) : (
                          <span className="lib-badge-missing">文件缺失</span>
                        )}
                      </td>
                      <td>{counts?.kps ?? 0} 条</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </article>
    );
  }

  return (
    <section className="card library-card" ref={libraryRef}>
      <div className="card-head">
        <h2>课程库</h2>
        <span className="badge badge-idle">
          {index
            ? `${index.courses?.length ?? 0} 门 · ${groups.length} 行 · ${seriesList.length} 个系列`
            : loading
              ? '读取中'
              : '暂无'}
        </span>
      </div>
      <p className="muted">
        索引只读：按同一门课聚合历次会话与目录，可打开、可切换当前课程；生成仍在「当前课程」视图。识别不到目录的课程标为「文件缺失」，盘上多出的目录标为「未登记」。
      </p>

      <div className="lib-toolbar-wrap">
      <div className="lib-toolbar">
        <input
          className="input lib-search"
          placeholder="搜索课程标题"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="lib-filter">
          {(
            [
              ['all', '全部'],
              ['has', '有产物'],
              ['none', '无产物']
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`btn btn-ghost btn-sm ${filter === key ? 'is-active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="lib-filter">
          <button
            type="button"
            className={`btn btn-ghost btn-sm ${groupMode === 'series' ? 'is-active' : ''}`}
            onClick={() => setGroupMode('series')}
          >
            按系列
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-sm ${groupMode === 'flat' ? 'is-active' : ''}`}
            onClick={() => setGroupMode('flat')}
          >
            全部课程
          </button>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={showNewSeries}
          onClick={() => {
            if (showNewSeries) closeNewSeries();
            else openNewSeries();
          }}
        >
          新建系列
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void refresh()}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {showNewSeries ? (
        <form
          className="lib-series-form"
          onSubmit={(event) => {
            event.preventDefault();
            void createSeries();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              closeNewSeries();
            }
          }}
        >
          <div className="lib-series-form-head">
            <label htmlFor="new-series-title">系列名称</label>
            <button
              type="button"
              className="lib-form-close"
              aria-label="关闭新建系列表单"
              onClick={closeNewSeries}
            >
              ×
            </button>
          </div>
          <input
            id="new-series-title"
            ref={seriesInputRef}
            className={`input ${formError ? 'is-invalid' : ''}`}
            placeholder="例如：左程云算法讲解"
            value={newSeriesTitle}
            maxLength={80}
            aria-invalid={Boolean(formError)}
            aria-describedby={formError ? 'new-series-error' : 'new-series-hint'}
            onChange={(event) => {
              setNewSeriesTitle(event.target.value);
              if (formError) setFormError(null);
            }}
          />
          <div className="lib-series-form-meta">
            <span id="new-series-hint">
              {pendingAssignGroupKey
                ? `创建后会把「${groups.find((group) => group.key === pendingAssignGroupKey)?.title || '该课程'}」归入新系列。`
                : '名称会显示在课程库的系列卡片上。'}
            </span>
            <span className={newSeriesTitle.length > 60 ? 'is-over' : ''}>
              {newSeriesTitle.length}/60
            </span>
          </div>
          {formError ? (
            <p className="lib-form-error" id="new-series-error" role="alert">
              {formError}
            </p>
          ) : null}
          <div className="lib-series-form-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busyKey === 'new-series'}
              onClick={closeNewSeries}
            >
              取消
            </button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busyKey === 'new-series'}>
              {busyKey === 'new-series' ? '创建中…' : '创建系列'}
            </button>
          </div>
        </form>
      ) : null}
      </div>

      {groupMode === 'series' ? (
        visible.length ? (
          <div className="lib-series-list">
            {seriesSections.map((section) => {
              const seriesId = section.series?.id ?? null;
              const sectionKey = seriesId == null ? 'ungrouped' : String(seriesId);
              const isSectionOpen = openSeriesCards.has(sectionKey);
              const latestSeen = Math.max(
                0,
                ...section.groups.flatMap((group) => group.courses.map((course) => course.lastSeenAt || 0))
              );
              return (
                <section
                  key={seriesId ?? 'ungrouped'}
                  data-series-id={seriesId ?? 'ungrouped'}
                  ref={(element) => {
                    if (!element) return;
                    if (seriesId == null) seriesRefs.current.delete(0);
                    else seriesRefs.current.set(seriesId, element);
                  }}
                  className={`lib-series ${seriesId == null ? 'lib-series--ungrouped' : ''} ${
                    !isSectionOpen ? 'is-collapsed' : ''
                  } ${dragGroupKey ? 'is-drop-ready' : ''} ${
                    dropTarget === (seriesId == null ? 'ungrouped' : `series:${seriesId}`)
                      ? 'is-drop-target'
                      : ''
                  } ${flashSeriesId === seriesId && seriesId != null ? 'is-flash' : ''}`}
                  onDragOver={(event) => {
                    if (!dragGroupKey) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    setDropTarget(seriesId == null ? 'ungrouped' : `series:${seriesId}`);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropTarget(null);
                      setDropRowKey(null);
                    }
                  }}
                  onDrop={(event) => {
                    if (!dragGroupKey) return;
                    event.preventDefault();
                    const source = groups.find((group) => group.key === dragGroupKey);
                    setDragGroupKey(null);
                    setDropTarget(null);
                    setDropRowKey(null);
                    openSection(seriesId);
                    if (source) void assignGroup(source, seriesId);
                  }}
                >
                  <div
                    className={`lib-series-head ${dragSeriesId === seriesId ? 'is-dragging' : ''}`}
                    draggable={seriesId != null}
                    tabIndex={-1}
                    onDragStart={(event) => {
                      if (seriesId == null) return;
                      setDragSeriesId(seriesId);
                      setDragGroupKey(null);
                      setDropTarget(null);
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', String(seriesId));
                    }}
                    onDragEnd={() => setDragSeriesId(null)}
                    onDragOver={(event) => {
                      if (dragSeriesId == null || seriesId == null) return;
                      event.preventDefault();
                      event.stopPropagation();
                      event.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={(event) => {
                      if (dragSeriesId == null || seriesId == null) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const sourceId = dragSeriesId;
                      setDragSeriesId(null);
                      void reorderSeries(sourceId, seriesId);
                    }}
                  >
                    <div className="lib-series-title">
                      <span className="lib-series-name">
                        <span className="lib-series-caret">{isSectionOpen ? '▾' : '▸'}</span>
                        {section.series?.title ?? '未归组'}
                      </span>
                      <span className="badge badge-idle">{section.groups.length} 门</span>
                      {seriesId == null ? <span className="badge lib-badge-ungrouped">未归组</span> : null}
                      <span className="muted lib-series-summary">
                        最近学习 {latestSeen ? formatWhen(latestSeen) : '暂无记录'}
                      </span>
                      {seriesId != null ? <span className="muted">拖动标题可排序</span> : null}
                    </div>
                    <div className="lib-series-actions">
                      {seriesId != null ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm lib-order-btn"
                            disabled={seriesList.findIndex((series) => series.id === seriesId) <= 0 || busyKey !== null}
                            aria-label={`上移系列「${section.series?.title}」`}
                            title="上移系列"
                            onClick={() => void moveSeries(seriesId, -1)}
                          >
                            上移
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm lib-order-btn"
                            disabled={
                              seriesList.findIndex((series) => series.id === seriesId) >= seriesList.length - 1 ||
                              busyKey !== null
                            }
                            aria-label={`下移系列「${section.series?.title}」`}
                            title="下移系列"
                            onClick={() => void moveSeries(seriesId, 1)}
                          >
                            下移
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-expanded={isSectionOpen}
                        onClick={() => toggleSection(seriesId)}
                      >
                        {isSectionOpen ? '收起' : '展开'}
                      </button>
                      <span className="muted lib-series-hint">
                        {seriesId == null
                          ? '可拖入或从课程行「归入系列…」移出'
                          : '可拖拽，也可用行内上移/下移'}
                      </span>
                    </div>
                  </div>
                  {isSectionOpen ? (
                    section.groups.length ? (
                      <div
                        className={`lib-list ${
                          seriesId == null && section.groups.length > 8 ? 'is-scrollable' : ''
                        }`}
                      >
                        {section.groups.map((group) => renderGroup(group, seriesId))}
                      </div>
                    ) : (
                      <p className="muted lib-series-empty">还没有课程；把课程拖到这里。</p>
                    )
                  ) : null}
                </section>
              );
            })}
          </div>
        ) : (
          <p className="muted">
            {loading ? '正在读取课程库…' : search || filter !== 'all' ? '没有符合条件的课程。' : '课程库还没有课程。'}
          </p>
        )
      ) : visible.length ? (
        <div className="lib-list">{visible.map((group) => renderGroup(group, null))}</div>
      ) : (
        <p className="muted">
          {loading ? '正在读取课程库…' : search || filter !== 'all' ? '没有符合条件的课程。' : '课程库还没有课程。'}
        </p>
      )}

      <div className="lib-unregistered">
        <div className="lib-section-head">
          <h3>未登记目录</h3>
          <span className={`badge ${unregistered.length ? 'lib-badge-missing' : 'badge-idle'}`}>
            {unregistered.length} 个
          </span>
        </div>
        {unregistered.length ? (
          <ul className="lib-unregistered-list">
            {unregistered.map((dir) => (
              <li key={dir.name}>
                <div>
                  <div className="lib-dir">{dir.name}</div>
                  <div className="muted">
                    {formatBytesLoose(dir.sizeBytes)} · {dir.files} 个文件 · {formatWhen(dir.mtimeMs / 1000)}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busyKey === dir.name}
                  onClick={() => void register(dir)}
                >
                  {busyKey === dir.name ? '登记中…' : '登记'}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">盘上目录都已登记。</p>
        )}
      </div>

      {msg ? <div className={`notice ${msg.type === 'err' ? 'notice-err' : ''}`}>{msg.text}</div> : null}

      {deleteTarget ? (
        <div className="modal-backdrop" role="presentation" onClick={() => !deleting && setDeleteTarget(null)}>
          <div
            className="modal lib-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-course-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="delete-course-title">删除「{deleteTarget.title}」？</h3>
            </div>
            <div className="modal-body">
              <p>课程会先移入回收站，文件暂时不动，30 天内可以恢复。</p>
              {(() => {
                const stats = deletionStats(deleteTarget);
                return (
                  <ul className="lib-delete-list">
                    <li>字幕 {stats.transcripts} 段</li>
                    <li>课件 {stats.slides} 张</li>
                    <li>自动生成的知识点 {stats.kps} 条</li>
                    <li>产物 {stats.artifacts} 个</li>
                    {deleteTarget.courses.length > 1 ? (
                      <li>同一课程的 {deleteTarget.courses.length} 个采集版本会一起删除</li>
                    ) : null}
                  </ul>
                );
              })()}
              <p className="muted">对话不随课程删除；彻底删除时也只会断开课程关联。</p>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost btn-sm" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button type="button" className="btn btn-danger btn-sm" disabled={deleting} onClick={() => void softDeleteTarget()}>
                {deleting ? '移入中…' : '移入回收站'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}


function CourseTrash({ onGoLibrary }: { onGoLibrary: () => void }) {
  const [items, setItems] = useState<TrashBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<TrashBatch | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const displayTitle = (item: TrashBatch) => cleanCourseTitle(item.title) || item.title;

  async function load() {
    setLoading(true);
    try {
      const res = await window.cc.courseTrashList();
      setItems(Array.isArray(res?.items) ? res.items : []);
      if (!res?.ok && res?.message) setMsg({ type: 'err', text: res.message });
    } catch (err) {
      setMsg({ type: 'err', text: `读取回收站失败：${String(err)}` });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function restore(item: TrashBatch) {
    setBusy(`restore:${item.batch}`);
    try {
      const res = await window.cc.courseTrashRestore({ batch: item.batch });
      if (!res?.ok) {
        setMsg({ type: 'err', text: res?.message || '恢复失败' });
        return;
      }
      await load();
      setMsg({ type: 'ok', text: `已恢复「${displayTitle(item)}」，课程回到原来的系列和顺序。` });
    } catch (err) {
      setMsg({ type: 'err', text: `恢复失败：${String(err)}` });
    } finally {
      setBusy(null);
    }
  }

  async function purge() {
    if (!purgeTarget || busy) return;
    setBusy(`purge:${purgeTarget.batch}`);
    try {
      const res = await window.cc.courseTrashPurge({ batch: purgeTarget.batch });
      if (!res?.ok) {
        setMsg({
          type: 'err',
          text: `${res?.message || '彻底删除失败'}${
            res?.moved?.length ? `；已移入系统回收站：${res.moved.length} 个目录` : ''
          }`
        });
        return;
      }
      const title = displayTitle(purgeTarget);
      setPurgeTarget(null);
      await load();
      setMsg({ type: 'ok', text: `已彻底删除「${title}」；文件已移入系统回收站。` });
    } catch (err) {
      setMsg({ type: 'err', text: `彻底删除失败：${String(err)}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card trash-card">
      <div className="card-head">
        <div>
          <h2>回收站</h2>
          <p className="muted">已删除课程先留在这里；文件暂时保留，保留期 30 天。自动清理本轮未启用。</p>
        </div>
        <div className="lib-toolbar-end">
          <span className="badge badge-idle">{loading ? '读取中' : `${items.length} 批`}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
            刷新
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onGoLibrary}>
            返回课程库
          </button>
        </div>
      </div>

      {items.length ? (
        <div className="trash-list">
          {items.map((item) => (
            <article className="trash-row" key={item.batch}>
              <div className="trash-main">
                <div className="lib-row-title">{displayTitle(item)}</div>
                <div className="muted trash-meta">
                  {item.upName ? `${item.upName} · ` : ''}
                  {item.seriesTitle ? `系列：${item.seriesTitle} · ` : '未归组 · '}
                  {item.courseCount > 1 ? `${item.courseCount} 个采集版本 · ` : ''}
                  删除于 {formatWhen(item.deletedAt)}
                </div>
                <div className="trash-counts">
                  <span>字幕 {item.counts.transcripts}</span>
                  <span>知识点 {item.counts.kps}</span>
                  <span>课件 {item.counts.slides}</span>
                  <span>产物 {item.counts.artifacts}</span>
                  <span className={item.remainingDays <= 3 ? 'lib-expire-warn' : ''}>
                    还剩 {item.remainingDays} 天
                  </span>
                </div>
              </div>
              <div className="lib-row-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy !== null}
                  onClick={() => void restore(item)}
                >
                  {busy === `restore:${item.batch}` ? '恢复中…' : '恢复'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy !== null}
                  onClick={() => setPurgeTarget(item)}
                >
                  彻底删除
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="muted">{loading ? '正在读取回收站…' : '回收站是空的。'}</p>
      )}

      {msg ? <div className={`notice ${msg.type === 'err' ? 'notice-err' : ''}`}>{msg.text}</div> : null}

      {purgeTarget ? (
        <div className="modal-backdrop" role="presentation" onClick={() => !busy && setPurgeTarget(null)}>
          <div
            className="modal lib-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="purge-course-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="purge-course-title">彻底删除「{displayTitle(purgeTarget)}」？</h3>
            </div>
            <div className="modal-body">
              <p>这一步不可恢复。课程文件会移到系统回收站，随后从本地数据库删除字幕、课件、知识点和产物。</p>
              <p className="muted">对话不会删除，只会断开与课程的关联。</p>
              {purgeTarget.counts.transcripts + purgeTarget.counts.slides + purgeTarget.counts.kps > 0 ? (
                <p className="lib-expire-warn">
                  将清理：字幕 {purgeTarget.counts.transcripts} 段、知识点 {purgeTarget.counts.kps} 条、课件{' '}
                  {purgeTarget.counts.slides} 张、产物 {purgeTarget.counts.artifacts} 个。
                </p>
              ) : null}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => setPurgeTarget(null)}>
                取消
              </button>
              <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void purge()}>
                {busy?.startsWith('purge:') ? '彻底删除中…' : '彻底删除'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

const DECK_EXPECT_SEC = 6;
/** 详细版讲解：4 个知识点一批调用模型，估算只用于告知用户，不参与计费 */
const PACK_NOTE_BATCH = 4;
const PACK_NOTE_SEC_PER_BATCH = 20;
function packNoteBatches(kpCount?: number | null) {
  return Math.ceil(Math.max(0, Number(kpCount) || 0) / PACK_NOTE_BATCH);
}
/** 45s 基础 + 每批约 20s + 计划/复习约 90s；比原来的固定 40 秒贴近真实 */
function packEstimateSec(kpCount?: number | null) {
  return 45 + packNoteBatches(kpCount) * PACK_NOTE_SEC_PER_BATCH + 90;
}
function packEstimateCost(kpCount?: number | null) {
  return packNoteBatches(kpCount) * 0.022;
}

function ProductsCard({
  courseId,
  enabled,
  job
}: {
  courseId: number | null;
  enabled: boolean;
  job: Snapshot['pet']['job'];
}) {
  const [status, setStatus] = useState<ProductsStatus | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormats, setExportFormats] = useState<ExportFormat[]>(['apkg', 'markdown']);
  const [exportTemplate, setExportTemplate] = useState<'concise' | 'detailed'>('detailed');
  const [exportLinkMode, setExportLinkMode] = useState<'wiki' | 'markdown'>('wiki');
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const lastJobKey = useRef<string | null>(null);

  /** 任务态来自主进程：切页回来仍能还原生成中/已完成，不用本地计时器猜 */
  const activeJob = job && (job.courseId == null || job.courseId === courseId) ? job : null;
  const running = activeJob?.state === 'running';

  const deck = status?.deck || null;
  const pack = status?.pack || null;
  const items = pack?.items || null;
  const deckExists = Boolean(deck?.ok && deck.exists);
  const deckFresh = Boolean(deck?.ok && deck.exists && !deck.stale);
  const packCount = PACK_KINDS.filter((kind) => items?.[kind]?.exists).length;
  const packBytes = PACK_KINDS.reduce((sum, kind) => sum + Number(items?.[kind]?.bytes || 0), 0);
  const packStale = PACK_KINDS.some((kind) => !items?.[kind]?.exists || items?.[kind]?.stale);
  const packFresh = Boolean(pack?.ok && packCount === PACK_KINDS.length && !packStale);
  const busy = running;

  useEffect(() => {
    let alive = true;
    setStatus(null);
    setMsg(null);
    if (!enabled || !courseId) return;
    void (async () => {
      try {
        const fresh = await window.cc.productsStatus(courseId);
        if (alive) setStatus(fresh);
      } catch (err) {
        if (alive) setMsg({ type: 'err', text: `读取产物状态失败：${String(err)}` });
      }
    })();
    return () => {
      alive = false;
    };
  }, [courseId, enabled]);

  useEffect(() => {
    if (!running || !activeJob) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.round((Date.now() - activeJob.startedAt) / 1000));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [running, activeJob?.startedAt]);

  /** 任务从生成中转为完成/失败时刷新状态并给出结果文案 */
  useEffect(() => {
    if (!activeJob) {
      lastJobKey.current = null;
      return;
    }
    const key = `${activeJob.kind}:${activeJob.startedAt}:${activeJob.state}`;
    if (lastJobKey.current === key) return;
    lastJobKey.current = key;
    if (activeJob.state === 'running') {
      setMsg(null);
      return;
    }
    if (activeJob.message) {
      setMsg({ type: activeJob.state === 'done' ? 'ok' : 'err', text: activeJob.message });
    }
    if (activeJob.state === 'done' && courseId) {
      void window.cc.productsStatus(courseId).then(setStatus).catch(() => undefined);
    }
  }, [activeJob?.startedAt, activeJob?.state, activeJob?.message, courseId]);

  async function refresh() {
    if (!courseId) return null;
    const fresh = await window.cc.productsStatus(courseId);
    setStatus(fresh);
    return fresh;
  }

  async function openKind(kind: 'deck' | PackKind | 'apkg' | 'markdown') {
    if (!courseId) return;
    const res = await window.cc.openArtifact({ courseId, kind });
    if (!res?.ok) setMsg({ type: 'err', text: res?.message || '打开失败' });
  }

  /** 导出对话框打开或选项变化时刷新预估；只读接口，不落盘 */
  useEffect(() => {
    if (!exportOpen || !courseId) return;
    let alive = true;
    setPreview(null);
    void window.cc
      .previewPack({ courseId, formats: exportFormats, template: exportTemplate, linkMode: exportLinkMode })
      .then((res) => {
        if (alive && res?.ok) setPreview(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [exportOpen, courseId, exportFormats, exportTemplate, exportLinkMode]);

  function toggleFormat(id: ExportFormat) {
    setExportFormats((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  async function exportFlow() {
    if (busy || !courseId || !exportFormats.length) return;
    setMsg(null);
    try {
      const res = await window.cc.exportPack({
        courseId,
        formats: exportFormats,
        template: exportTemplate,
        linkMode: exportLinkMode,
        force: true
      });
      if (!res?.ok) {
        if (res?.reason !== 'busy') setMsg({ type: 'err', text: buildReason(res?.reason, res?.error) });
        return;
      }
      setExportOpen(false);
      await refresh();
      const names = Object.keys(res.files || {});
      const stats = res.stats;
      setMsg({
        type: 'ok',
        text: `导出完成：${names.join(' / ') || '无文件'}${
          stats ? ` · ${stats.kps} 个知识点 / ${stats.images} 张配图 / ${stats.seconds}s` : ''
        }`
      });
    } catch (err) {
      setMsg({ type: 'err', text: `导出失败：${String(err)}` });
    }
  }

  async function buildDeckFlow(force = false) {
    if (busy || !enabled || !courseId) return;
    setMsg(null);
    try {
      const res = await window.cc.buildDeck(courseId, force);
      if (!res?.ok) {
        // 主进程已在生成：忽略重复触发，任务态会通过 snapshot 显示
        if (res?.reason !== 'busy') setMsg({ type: 'err', text: buildReason(res?.reason, res?.error) });
        return;
      }
      // 成功文案由主进程任务态统一给出（切页回来也能看到）
      await refresh();
    } catch (err) {
      setMsg({ type: 'err', text: `生成课件 PPT 失败：${String(err)}` });
    }
  }

  async function buildPackFlow(forceAll = false) {
    if (busy || !enabled || !courseId) return;
    const staleKinds = forceAll
      ? [...PACK_KINDS]
      : PACK_KINDS.filter((kind) => !items?.[kind]?.exists || items?.[kind]?.stale);
    if (!staleKinds.length) {
      await openKind('notes');
      return;
    }
    setMsg(null);
    try {
      const res = await window.cc.buildPack({ courseId, kinds: staleKinds, force: true });
      if (!res?.ok && res?.reason !== 'busy') {
        setMsg({ type: 'err', text: buildReason(res?.reason, res?.error) });
      }
      await refresh();
    } catch (err) {
      setMsg({ type: 'err', text: `生成学习资料失败：${String(err)}` });
    }
  }

  const badge = running
    ? '生成中'
    : activeJob?.state === 'error'
      ? '生成失败'
      : deckFresh && packFresh
        ? '全部已是最新'
        : deckExists || packCount
          ? '有更新可生成'
          : '未生成';
  const badgeClass = running ? 'badge-idle' : deckFresh && packFresh ? 'badge-ok' : 'badge';
  const expectSec = activeJob?.kind === 'pack' ? packEstimateSec(pack?.kpCount) : DECK_EXPECT_SEC;
  const pct = running ? Math.min(95, Math.round((elapsed / Math.max(1, expectSec)) * 100)) : 0;

  if (!enabled || !courseId) {
    return (
      <section className="card">
        <div className="card-head">
          <h2>学习产出</h2>
          <span className="badge">课程切换中</span>
        </div>
        <p className="muted">课程上下文一致后才能生成；请先在悬浮窗开启伴学。对话页不受影响，仍可通用问答。</p>
      </section>
    );
  }

  return (
    <section className="card products-card">
      <div className="card-head">
        <h2>学习产出</h2>
        <span className={`${badgeClass}`}>{badge}</span>
      </div>
      <p className="muted">
        生成结果为 Word 文档，保存在本机课程库。已生成且知识点未变化时直接打开，不重复调用模型。
      </p>

      <div className="product-row">
        <div className="product-main">
          <div className="product-title">课件 PPT</div>
          <div className="product-meta">
            {deckExists
              ? `${deck?.pages ?? '—'} 页 · ${formatBytes(deck?.bytes)} · ${deck?.stale ? '有更新' : '已是最新'}`
              : deck?.sourcePages
                ? `尚未生成 · 已有 ${deck.sourcePages} 张课件页可组卷`
                : '尚未生成 · 还没有课件页'}
          </div>
        </div>
        <div className="product-actions">
          {deckExists && !deckFresh ? (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void openKind('deck')}>
              打开旧版
            </button>
          ) : null}
          {deckFresh ? (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void buildDeckFlow(true)}>
              重新生成
            </button>
          ) : null}
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || (!deckExists && !deck?.sourcePages)}
            onClick={() => void (deckFresh ? openKind('deck') : buildDeckFlow())}
          >
            {running && activeJob?.kind === 'deck'
              ? '正在生成…'
              : deckFresh
                ? '已是最新，可直接打开'
                : deckExists
                  ? '更新课件 PPT'
                  : '生成课件 PPT'}
          </button>
        </div>
      </div>

      <div className="product-row">
        <div className="product-main">
          <div className="product-title">学习资料包</div>
          <div className="product-meta">
            {packCount
              ? `${packCount} 个 Word 文件 · ${formatBytes(packBytes)} · ${packStale ? '有更新' : '已是最新'}`
              : '尚未生成 · Word：结构化笔记 / 学习计划 / 复习计划'}
          </div>
          {pack?.kpCount ? (
            <div className="product-meta">
              详细版讲解：约 {Math.ceil(packEstimateSec(pack.kpCount) / 60)} 分钟 · 约 ¥
              {packEstimateCost(pack.kpCount).toFixed(2)}（{packNoteBatches(pack.kpCount)} 批）
              {pack?.note?.detailed
                ? ` · 已就绪 ${pack.note.detailed.ready}/${pack.note.detailed.total}${
                    pack.note.detailed.costCny ? ` · 已花 ¥${pack.note.detailed.costCny.toFixed(2)}` : ''
                  }`
                : ''}
            </div>
          ) : null}
        </div>
        <div className="product-actions">
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || !pack?.kpCount}
            onClick={() => setExportOpen((open) => !open)}
          >
            {exportOpen ? '收起导出' : '导出…'}
          </button>
          {packFresh ? (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void buildPackFlow(true)}>
              重新生成
            </button>
          ) : null}
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || (!packCount && !pack?.kpCount)}
            onClick={() => void (packFresh ? openKind('notes') : buildPackFlow())}
          >
            {running && activeJob?.kind === 'pack'
              ? '正在生成…'
              : packFresh
                ? '已是最新，可直接打开'
                : packCount
                  ? '更新学习资料包'
                  : '生成学习资料包'}
          </button>
        </div>
      </div>

      {exportOpen ? (
        <div className="product-row">
          <div className="product-main">
            <div className="product-title">导出格式</div>
            {EXPORT_FORMATS.map((item) => (
              <label key={item.id} className="product-meta">
                <input
                  type="checkbox"
                  checked={exportFormats.includes(item.id)}
                  onChange={() => toggleFormat(item.id)}
                />{' '}
                {item.label} · {item.hint}
              </label>
            ))}
            <div className="product-meta">
              <span>版式 </span>
              <label>
                <input
                  type="radio"
                  checked={exportTemplate === 'detailed'}
                  onChange={() => setExportTemplate('detailed')}
                />{' '}
                详细版
              </label>
              <span>　</span>
              <label>
                <input
                  type="radio"
                  checked={exportTemplate === 'concise'}
                  onChange={() => setExportTemplate('concise')}
                />{' '}
                简洁版
              </label>
            </div>
            <div className="product-meta">
              <span>双链 </span>
              <label>
                <input
                  type="radio"
                  checked={exportLinkMode === 'wiki'}
                  onChange={() => setExportLinkMode('wiki')}
                />{' '}
                Wiki（Obsidian）
              </label>
              <span>　</span>
              <label>
                <input
                  type="radio"
                  checked={exportLinkMode === 'markdown'}
                  onChange={() => setExportLinkMode('markdown')}
                />{' '}
                标准 Markdown
              </label>
            </div>
            <div className="product-meta">
              {preview
                ? `${preview.kpCount} 个知识点 · ${preview.imageCount} 张配图 · 预计 ${Math.round(
                    preview.estimatedSeconds
                  )} 秒 · ${
                    preview.needsModel
                      ? `需要整理笔记（约 ¥${preview.estimatedCostCny}）`
                      : '复用已有笔记，不调用模型'
                  }`
                : '正在预估…'}
            </div>
          </div>
          <div className="product-actions">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy || !exportFormats.length}
              onClick={() => void exportFlow()}
            >
              {running && activeJob?.kind === 'export' ? '正在导出…' : '开始导出'}
            </button>
          </div>
        </div>
      ) : null}

      {packCount || items?.apkg?.exists || items?.markdown?.exists ? (
        <div className="product-files">
          {PACK_KINDS.filter((kind) => items?.[kind]?.exists).map((kind) => (
            <button key={kind} className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void openKind(kind)}>
              打开{PACK_LABEL[kind]}
            </button>
          ))}
          {items?.apkg?.exists ? (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void openKind('apkg')}>
              打开 Anki 卡包
            </button>
          ) : null}
          {items?.markdown?.exists ? (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void openKind('markdown')}>
              打开笔记文件夹
            </button>
          ) : null}
          <span className="product-meta">
            {pack?.kpCount ? `${pack.kpCount} 条有效知识点` : ''}
            {pack?.rev ? ` · rev ${String(pack.rev).slice(0, 12)}` : ''}
          </span>
        </div>
      ) : null}

      <div className="product-row product-foot">
        <div className="product-main">
          <div className="product-title">产物文件夹</div>
          <div className="product-meta">课件、笔记、计划、复习都在同一课程目录下</div>
        </div>
        <div className="product-actions">
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || (!deckExists && !packCount)}
            onClick={async () => {
              const res = await window.cc.revealArtifacts(courseId);
              if (!res?.ok) setMsg({ type: 'err', text: res?.message || '打开产物文件夹失败' });
            }}
          >
            打开产物文件夹
          </button>
        </div>
      </div>

      {running ? (
        <div className="product-progress">
          <div className="product-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <div className="product-meta">
            {activeJob?.detail || '正在生成…'} 已用 {elapsed}s · 预计约 {Math.ceil(expectSec / 60)} 分钟
          </div>
        </div>
      ) : null}
      {msg ? <div className={`notice ${msg.type === 'err' ? 'notice-err' : ''}`}>{msg.text}</div> : null}
      {!status && !msg ? <p className="muted">正在读取产物状态…</p> : null}
    </section>
  );
}

function RecentKnowledge({
  courseId,
  pageUrl,
  courseUrl,
  durationMs,
  coursePlatform,
  fallbackTimeReliable
}: {
  courseId: number | null;
  pageUrl: string | null;
  courseUrl: string | null;
  durationMs: number | null;
  coursePlatform: string | null;
  fallbackTimeReliable: boolean;
}) {
  const [items, setItems] = useState<KnowledgePoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  /** 平台未知时沿用当前课程的可靠性，避免一直卡在「正在确认」 */
  const [reliable, setReliable] = useState<boolean>(fallbackTimeReliable);

  useEffect(() => {
    let alive = true;
    setItems([]);
    setMsg('');
    setReliable(fallbackTimeReliable);
    if (!courseId) return;
    setLoading(true);
    void (async () => {
      try {
        const payload = await window.cc.kpList(courseId);
        if (!alive) return;
        /** 兼容两种形状：{ kps, coursePlatform } 与直接返回数组 */
        const rows = Array.isArray(payload)
          ? (payload as KnowledgePoint[])
          : Array.isArray(payload?.kps)
            ? payload.kps
            : [];
        const platform = Array.isArray(payload) ? coursePlatform : payload?.coursePlatform ?? coursePlatform;
        const sorted = [...rows].sort((a, b) => b.startMs - a.startMs).slice(0, 30);
        setItems(sorted);
        setReliable(platform ? platform !== 'bilibili_desktop' : fallbackTimeReliable);
      } catch (err) {
        if (alive) setMsg(`读取知识点失败：${String(err)}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [courseId, coursePlatform, fallbackTimeReliable]);

  function targetOf(kp: KnowledgePoint) {
    return resolveTimeJump({
      pageUrl,
      courseUrl,
      startMs: kp.startMs,
      durationMs,
      timeReliable: reliable
    });
  }

  /** 行内只放一句短说明，完整解释放在悬停提示与操作后的提示里 */
  function actionNote(target: ReturnType<typeof resolveTimeJump>) {
    if (target.action === TIME_JUMP_ACTIONS.SEEK) return '';
    if (target.action === TIME_JUMP_ACTIONS.DISABLED) return '没有可用时间点';
    if (target.action === TIME_JUMP_ACTIONS.OPEN_COURSE) return '可打开课程页核对';
    return reliable ? '当前没有视频页面，可复制时间码' : '桌面端时间为 OCR 估算';
  }

  async function copy(kp: KnowledgePoint) {
    const summary = kp.summary || kp.points?.[0] || '';
    const timecode = formatMsClamped(kp.startMs, durationMs);
    /** 桌面端时间带「约」，避免把估算值当成精确坐标 */
    const prefix = timecode === '—' ? '' : reliable ? `${timecode} · ` : `约 ${timecode} · `;
    const content = `${prefix}${kp.title}\n${summary}`;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(kp.id);
      window.setTimeout(() => setCopied(null), 1400);
    } catch {
      setMsg('复制失败，请检查剪贴板权限');
    }
  }

  /** 降级动作：复制时间码；复制成功后再给出统一口径说明 */
  async function copyTimecode(kp: KnowledgePoint) {
    const target = targetOf(kp);
    try {
      await navigator.clipboard.writeText(target.timecode);
      setCopied(kp.id);
      window.setTimeout(() => setCopied(null), 1400);
      setMsg(
        target.action === TIME_JUMP_ACTIONS.OPEN_COURSE
          ? `已复制时间码 ${target.timecode}。当前没有打开视频页面，可打开课程页核对。`
          : target.hint || `已复制时间码 ${target.timecode}。${DESKTOP_TIME_HINT}`
      );
    } catch {
      setMsg('复制失败，请检查剪贴板权限');
    }
  }

  async function openCoursePage() {
    if (!isHttpUrl(courseUrl)) {
      setMsg('当前课程没有可打开的网页地址');
      return;
    }
    const res = await window.cc.openExternal(String(courseUrl));
    if (res?.ok) setMsg(`已打开课程页。${reliable ? '当前没有打开视频页面，可复制时间码核对。' : DESKTOP_TIME_HINT}`);
    else setMsg(res?.message || '打开课程页失败，可复制时间码后核对');
  }

  async function jump(kp: KnowledgePoint) {
    const target = targetOf(kp);
    if (target.action === TIME_JUMP_ACTIONS.SEEK || target.action === TIME_JUMP_ACTIONS.OPEN_COURSE) {
      if (!target.url) {
        setMsg(target.hint || '这条知识点没有可打开的视频地址');
        return;
      }
      const res = await window.cc.openExternal(target.url);
      if (!res?.ok) setMsg(res?.message || target.hint || '打开失败，可改为复制时间码');
      else if (target.hint) setMsg(target.hint);
      return;
    }
    if (target.action === TIME_JUMP_ACTIONS.COPY) {
      await copyTimecode(kp);
      return;
    }
    setMsg(target.hint);
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>最近知识点</h2>
        <span className="badge badge-idle">{items.length ? `${items.length} 条` : loading ? '读取中' : '暂无'}</span>
      </div>
      <p className="muted">
        {reliable === false
          ? `${DESKTOP_TIME_HINT}可复制时间码，或打开课程页核对。`
          : pageUrl
            ? '按视频时间倒序，展示最近生成的知识点。跳转会在浏览器里打开当前视频并定位到对应时间点。'
            : isHttpUrl(courseUrl)
              ? '按视频时间倒序，展示最近生成的知识点。当前没有打开视频页面，可打开课程页或复制时间码。'
              : '按视频时间倒序，展示最近生成的知识点。当前没有打开视频页面，可复制时间码核对。'}
      </p>
      {items.length ? (
        <ul className="achievement-kps">
          {items.map((kp) => {
            const summary = kp.summary || kp.points?.[0] || '';
            const target = targetOf(kp);
            const note = actionNote(target);
            const timecode = formatMsClamped(kp.startMs, durationMs);
            const endcode = formatMsClamped(kp.endMs, durationMs);
            return (
              <li key={kp.id} className={`achievement-kp ${reliable ? '' : 'is-estimated'}`}>
                <div className="achievement-kp-time">
                  {timecode}
                  {reliable === false ? (
                    <span className="achievement-kp-estimate" title={DESKTOP_TIME_HINT}>
                      估算
                    </span>
                  ) : null}
                </div>
                <div className="achievement-kp-main">
                  <div className="achievement-kp-title">{kp.title}</div>
                  {summary ? <div className="achievement-kp-summary">{summary}</div> : null}
                  <div className="achievement-kp-meta">
                    <span>
                      {timecode} - {endcode}
                    </span>
                    {kp.tags?.length ? <span>{kp.tags.join(' · ')}</span> : null}
                    <span>#{kp.seq}</span>
                    {note ? <span>{note}</span> : null}
                  </div>
                </div>
                <div className="achievement-kp-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(kp)}>
                    {copied === kp.id ? '已复制' : '复制'}
                  </button>
                  {target.action === TIME_JUMP_ACTIONS.SEEK ? (
                    <button type="button" className="btn btn-ghost btn-sm" title={target.title} onClick={() => void jump(kp)}>
                      跳视频
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!target.canAct}
                      title={target.title}
                      aria-label={target.title}
                      onClick={() => void copyTimecode(kp)}
                    >
                      复制时间码
                    </button>
                  )}
                  {target.action !== TIME_JUMP_ACTIONS.SEEK && isHttpUrl(courseUrl) ? (
                    <button type="button" className="btn btn-ghost btn-sm" title="打开课程页" onClick={() => void openCoursePage()}>
                      打开课程页
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">
          {loading
            ? '正在读取这门课的知识点…'
            : courseId
              ? '暂无知识点。字幕积累后会自动生成，也可以在“课程”页手动触发。'
              : '还没有课程上下文。开启伴学后，这里会列出最近生成的知识点。'}
        </p>
      )}
      {msg ? <div className="notice">{msg}</div> : null}
    </section>
  );
}

export function AchievementsPage({ snapshot }: { snapshot: Snapshot | null }) {
  const selectedCourseId = snapshot?.p2?.selectedCourseId ?? null;
  const currentCourseId =
    selectedCourseId ?? snapshot?.p1?.course?.id ?? snapshot?.p2?.courseId ?? null;
  const hasCourse = currentCourseId != null;
  const [view, setView] = useState<'library' | 'current' | 'trash' | null>(null);
  const initialViewApplied = useRef(false);
  useEffect(() => {
    if (initialViewApplied.current || !snapshot) return;
    initialViewApplied.current = true;
    if (hasCourse) setView('current');
  }, [snapshot, hasCourse]);
  /** 首次快照前先落在课程库；有当前课程时首次快照后默认「当前课程」 */
  const activeView = view ?? 'library';
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);

  const courseTitle = selectedCourseId
    ? snapshot?.p2?.courseTitle || `#${selectedCourseId}`
    : snapshot?.p1?.course?.title || snapshot?.p2?.courseTitle || (currentCourseId ? `#${currentCourseId}` : null);
  const pageUrl = snapshot?.page?.url || null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>资料</h1>
          <p className="muted">
            {activeView === 'trash'
              ? '已删除课程先进入回收站；文件暂不移动，30 天内可恢复，彻底删除才会清理文件和数据库。'
              : activeView === 'library'
                ? '全部课程按同一门课聚合；索引只读，可查找、打开与切换当前课程。'
                : courseTitle
                  ? (
                      <>
                        当前课程：
                        <CourseName name={courseTitle} max={COURSE_NAME_MAX.achievementHead} />
                        {' · 生成与最近知识点都在这里'}
                      </>
                    )
                  : '还没有当前课程；可到「全部课程」里选一门。'}
          </p>
        </div>
        <div className="page-head-actions">
          <div className="seg lib-seg">
            <button
              type="button"
              className={activeView === 'library' ? 'is-active' : ''}
              onClick={() => setView('library')}
            >
              全部课程
            </button>
            <button
              type="button"
              className={activeView === 'current' ? 'is-active' : ''}
              onClick={() => setView('current')}
            >
              当前课程
            </button>
            <button
              type="button"
              className={activeView === 'trash' ? 'is-active' : ''}
              onClick={() => setView('trash')}
            >
              回收站
            </button>
          </div>
          <NavLink className="btn btn-ghost" to="/chat">
            去对话
          </NavLink>
        </div>
      </div>

      {switchNotice ? (
        <div className="notice lib-switch-notice">
          已切换当前课程到「
          <CourseName name={switchNotice} max={COURSE_NAME_MAX.channelNotice} />
          」；对话页顶部会提示，已有对话不会清空。
        </div>
      ) : null}

      {activeView !== 'trash' ? <WeeklyStudyCard /> : null}

      {activeView !== 'trash' ? (
        <RecentVideosCard
          job={snapshot?.pet?.job ?? null}
          sessionId={snapshot?.capture?.desktop?.sessionId ?? null}
        />
      ) : null}

      {activeView === 'library' ? (
        <CourseLibrary
          selectedCourseId={selectedCourseId}
          onSwitched={(title) => setSwitchNotice(title)}
        />
      ) : activeView === 'trash' ? (
        <CourseTrash onGoLibrary={() => setView('library')} />
      ) : (
        <>
          <ProductsCard courseId={currentCourseId} enabled={Boolean(currentCourseId)} job={snapshot?.pet?.job ?? null} />
          <RecentKnowledge
            courseId={currentCourseId}
            pageUrl={pageUrl}
            courseUrl={snapshot?.p1?.course?.url || null}
            durationMs={videoDurationMs(snapshot?.page ?? null, snapshot?.p2)}
            coursePlatform={snapshot?.p1?.course?.platform ?? null}
            fallbackTimeReliable={courseTimeReliable(snapshot?.p1?.course)}
          />
        </>
      )}
    </div>
  );
}
