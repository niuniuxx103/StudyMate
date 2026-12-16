import { TIME_JUMP_ACTIONS, formatTimecode, isHttpUrl, resolveTimeJump } from '@cc/shared/time';
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react';
import { humanizeError, type UiError } from './chat-errors';
import { COURSE_NAME_MAX, CourseName } from './course-name';
import { MoonBackground } from './moon-background';
import { PondBackground } from './pond-background';
import type { ChatImageResult, ChatMessage, ChatRef, ChatThreadRow, Snapshot, WorkbenchSettings } from './env';
import {
  DESKTOP_TIME_HINT,
  courseTimeReliable,
  displayAnswer,
  formatMsClamped,
  pageDurationMs,
  refTimeReliable,
  videoDurationMs
} from './course/helpers';
import { Markdown, MarkdownStream } from './markdown';
import { themeSpec } from './theme';
import './styles/chat.css';

/**
 * 独立聊天客户端。
 *
 * 重要约束：DeepSeek 对话接口是纯文本模型，图片不会传给模型。
 * 这里上传图片后只在本地做 OCR，把识别出的文字作为上下文注入；
 * 气泡上显示“已识别 N 字”，识别不到时明确提示，不假装模型看过图片。
 */

type Attachment = {
  id: number;
  name: string;
  thumb: string | null;
  ocrChars: number;
};

type Pending = { requestId: string; threadId: number | null };

/** 页面切换不丢草稿：按会话 id（新对话用 new）缓存输入框内容 */
const DRAFTS = new Map<string, string>();
/** 页面切换后恢复上次打开的会话（模块级，切页不丢） */
let LAST_THREAD_ID: number | null = null;
/** 已提示过的课程切换时间：切页再回来不重复补显 */
let DISMISSED_SWITCH_AT: number | null = null;

const EXAMPLES = [
  '用一句话解释什么是闭包，并给一个 JavaScript 例子',
  '帮我制定一个 7 天的期末复习计划',
  '把这段代码改成 Python：for i in range(10): print(i)',
  '用表格对比二分查找和线性查找的时间复杂度'
];

/** 会话条目状态：生成中 / 已结束 / 空会话。界面只显示圆点，文字仅用于悬停提示 */
const THREAD_STATE_LABEL = {
  generating: '生成中',
  done: '已结束',
  empty: '空会话'
} as const;

/** 旧数据里可能把状态词当过标题，展示时统一剔除 */
const STATUS_TITLE_WORDS = new Set(['进行中', '已完成', '已结束', '生成中', '空会话']);

function clipThreadTitle(thread: ChatThreadRow) {
  if (!thread.messageCount) return '新对话';
  const stored = (thread.title || '').trim();
  const usable =
    stored && stored !== '新对话' && !STATUS_TITLE_WORDS.has(stored) ? stored : thread.firstUser || thread.preview || '';
  const text = usable.replace(/\s+/g, ' ').trim() || '新对话';
  const chars = Array.from(text);
  return chars.length > 18 ? `${chars.slice(0, 18).join('')}…` : text;
}

function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const
  };
  const paths: Record<string, ReactNode> = {
    plus: <path d="M12 5v14M5 12h14" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    left: <path d="m14 6-6 6 6 6" />,
    right: <path d="m10 6 6 6-6 6" />,
    trash: <path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12M10 11v5M14 11v5" />,
    pencil: <path d="M4 20h4l10-10-4-4L4 16v4ZM14 6l4 4" />,
    image: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <circle cx="9" cy="10" r="1.6" />
        <path d="m4 18 5-5 4 4 3-3 4 4" />
      </>
    ),
    send: <path d="M4 12 20 4l-5 16-3.2-6L4 12Z" />,
    stop: <rect x="7" y="7" width="10" height="10" rx="2" />,
    copy: (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M15 5H6a2 2 0 0 0-2 2v9" />
      </>
    ),
    refresh: <path d="M20 11a8 8 0 1 0-2 5.5M20 5v6h-6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    spark: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />,
    check: <path d="m5 12 4 4L19 6" />
  };
  return <svg {...common}>{paths[name] || null}</svg>;
}

function nowLabel(ms: number) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 时间码统一走共享规则：非法值显示「—」，超过 1 小时补小时位 */
function clockLabel(ms: number) {
  return formatTimecode(ms);
}

function dayStart(offsetDays = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() - offsetDays * 86400000;
}

function groupThreads(threads: ChatThreadRow[]) {
  const today = dayStart(0);
  const yesterday = dayStart(1);
  const week = dayStart(6);
  const buckets: Array<{ label: string; items: ChatThreadRow[] }> = [
    { label: '今天', items: [] },
    { label: '昨天', items: [] },
    { label: '近 7 天', items: [] },
    { label: '更早', items: [] }
  ];
  for (const thread of threads) {
    if (thread.updatedAt >= today) buckets[0].items.push(thread);
    else if (thread.updatedAt >= yesterday) buckets[1].items.push(thread);
    else if (thread.updatedAt >= week) buckets[2].items.push(thread);
    else buckets[3].items.push(thread);
  }
  return buckets.filter((bucket) => bucket.items.length);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || '');
      resolve(value.includes(',') ? value.slice(value.indexOf(',') + 1) : value);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export function ChatPage({ snapshot }: { snapshot: Snapshot | null }) {
  const [settings, setSettings] = useState<WorkbenchSettings>({
    chatSidebarWidth: 264,
    chatSidebarMode: 'expanded',
    navCollapsed: false,
    showMessageMeta: true,
    pondMode: 'full',
    backgroundTheme: 'basic',
    splashEnabled: true,
    splashBacking: false,
    allowScreenCapture: false
  });
  const [threads, setThreads] = useState<ChatThreadRow[]>([]);
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'float'>('all');
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const [threadOff, setThreadOff] = useState(false);
  const [newThreadOff, setNewThreadOff] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  /** 页面切换回来时恢复上次未发送的草稿 */
  const [text, setText] = useState(() => DRAFTS.get('new') || '');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [renameId, setRenameId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [loadingThread, setLoadingThread] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  /** 完全收起时，鼠标移到窗口左缘临时滑出的会话栏（覆盖层，不改变对话区布局） */
  const [sidePeek, setSidePeek] = useState(false);
  /** 课程库切换提示：按切换时间关闭，不随重新渲染反复出现 */
  const [dismissedSwitchAt, setDismissedSwitchAt] = useState<number | null>(DISMISSED_SWITCH_AT);
  /** 来源芯片降级后的说明（复制时间码 / 打开课程页 / 需要桌面客户端） */
  const [sourceNotice, setSourceNotice] = useState('');
  const sourceNoticeTimer = useRef<number | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeThreadRef = useRef<number | null>(null);
  const widthRef = useRef(settings.chatSidebarWidth);
  const dragDepth = useRef(0);
  const peekTimer = useRef<number | null>(null);

  /** 一行说明，6 秒后自动消失；手动关闭也走这里 */
  function showSourceNotice(text: string) {
    if (!text) return;
    setSourceNotice(text);
    if (sourceNoticeTimer.current) window.clearTimeout(sourceNoticeTimer.current);
    sourceNoticeTimer.current = window.setTimeout(() => setSourceNotice(''), 6000);
  }

  const activeThreadRow = activeThreadId == null ? null : threads.find((thread) => thread.id === activeThreadId) || null;
  const selectedCourseId = snapshot?.p2?.selectedCourseId ?? null;
  const courseId =
    selectedCourseId ?? snapshot?.p1?.course?.id ?? snapshot?.p2?.courseId ?? activeThreadRow?.courseId ?? null;
  const courseTitle = (
    (selectedCourseId ? snapshot?.p2?.courseTitle : null) ||
    snapshot?.p1?.course?.title ||
    snapshot?.p2?.courseTitle ||
    activeThreadRow?.courseTitle ||
    '当前课程'
  ).replace(/_哔哩哔哩_bilibili$/i, '');
  /** 来源芯片的课程页兜底地址：只在该会话确实属于当前课程时使用，避免打开另一门课 */
  const refCourseUrl =
    activeThreadRow?.courseId == null || activeThreadRow.courseId === courseId
      ? snapshot?.p1?.course?.url || null
      : null;
  /** 时间点钳制用的时长：同样只在该会话属于当前课程时沿用课程时长 */
  const refDurationMs =
    activeThreadRow?.courseId == null || activeThreadRow.courseId === courseId
      ? videoDurationMs(snapshot?.page ?? null, snapshot?.p2)
      : pageDurationMs(snapshot?.page ?? null);
  /** 顶部课程条只在浏览器实时停在课程页时出现：课程库手选、残留 session 都不算 */
  const hasCourseLink = Boolean(
    snapshot?.p1?.scene?.candidate && (snapshot.p1.course?.url || snapshot.p1.scene?.normalizedUrl)
  );
  const streaming = snapshot?.chat.streaming;
  const keyBlocked = Boolean(snapshot?.p2 && !snapshot.p2.key?.ready);
  const contextOff = activeThreadId == null ? newThreadOff : threadOff;
  const key = activeThreadId == null ? 'new' : String(activeThreadId);
  const busy = requesting || Boolean(pending);

  /** 课程对话可用性：未开课 / 已确认无字幕时禁用输入并说明原因 */
  const subtitle = snapshot?.p2?.subtitle || null;
  const hasSession = Boolean(snapshot?.p1?.session);
  const subtitleConfirmedNone = Boolean(snapshot?.p1?.subtitle?.pulled) && (subtitle?.segments || 0) === 0;
  const courseDialogOn = Boolean(courseId) && !contextOff;
  /** 课程库已显式切换：不再要求必须先开启伴学会话 */
  const viaLibrary = Boolean(selectedCourseId) && selectedCourseId === courseId;
  const courseBlocked = courseDialogOn && ((!hasSession && !viaLibrary) || subtitleConfirmedNone);
  const courseBlockReason = !courseBlocked
    ? ''
    : !hasSession && !viaLibrary
      ? '还没有开始伴学，课程对话暂不可用。可以先在桌宠面板点「开始伴学」，或关闭课程上下文改为通用问答。'
      : '这门课没有可用字幕，课程对话暂不可用。可以关闭课程上下文，改为通用问答。';
  /** 有字幕但覆盖不足：给区间提示（中性色），不当作错误常驻红字 */
  const lowCoverage = Boolean(subtitle && subtitle.segments > 0 && (subtitle.coverageRatio ?? 1) < 0.6);
  const coverageRanges = (() => {
    if (!lowCoverage || !subtitle) return '';
    const reliable = courseTimeReliable(snapshot?.p1?.course);
    const raw = snapshot?.p1?.capture?.coverage || [];
    const parts = reliable
      ? raw.slice(0, 3).map(([start, end]) => `${clockLabel(start)}–${clockLabel(end)}`)
      : [];
    if (!parts.length && reliable) {
      parts.push(`${clockLabel(subtitle.firstMs)}–${clockLabel(subtitle.lastMs)}`);
    }
    const pct = Math.round((subtitle.coverageRatio ?? 0) * 100);
    const more = reliable && raw.length > 3 ? ` 等 ${raw.length} 段` : '';
    const where = parts.length ? `${parts.join('、')}${more}` : '';
    return `字幕仅覆盖 ${where}（${pct}%），区间外可能缺字幕依据`;
  })();

  /** 三档会话栏：完全收起 / 64px 图标条 / 展开 */
  const sideMode = settings.chatSidebarMode;
  const sideRail = sideMode === 'rail';
  const sidePeekOn = sideMode === 'hidden' && sidePeek;
  const sideExpanded = sideMode === 'expanded' || sidePeekOn;
  const sideWidth = sideExpanded ? settings.chatSidebarWidth : sideRail ? 64 : 0;

  const streamingThreadId =
    snapshot?.chat.streaming && !snapshot.chat.streaming.done ? snapshot.chat.streaming.threadId : null;

  function threadStateOf(thread: ChatThreadRow): keyof typeof THREAD_STATE_LABEL {
    if (streamingThreadId != null && thread.id === streamingThreadId) return 'generating';
    if (!thread.messageCount) return 'empty';
    return 'done';
  }

  const liveStream =
    pending && streaming && streaming.requestId === pending.requestId && pending.threadId === activeThreadId
      ? streaming
      : null;

  useEffect(() => {
    activeThreadRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    widthRef.current = settings.chatSidebarWidth;
  }, [settings.chatSidebarWidth]);

  /** 离开完全收起档时清掉临时滑出的覆盖层 */
  useEffect(() => {
    if (sideMode !== 'hidden') setSidePeek(false);
  }, [sideMode]);

  useEffect(
    () => () => {
      if (peekTimer.current) window.clearTimeout(peekTimer.current);
      if (sourceNoticeTimer.current) window.clearTimeout(sourceNoticeTimer.current);
    },
    []
  );

  /** 主导航折叠由 App 触发，这里在宽度变化期间保持消息滚动位置 */
  useEffect(() => {
    const handler = () => preserveScroll(() => {});
    window.addEventListener('cc:layout-toggle', handler);
    return () => window.removeEventListener('cc:layout-toggle', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshThreads(keyword = search) {
    const res = await window.cc.chatThreads({ search: keyword.trim() });
    setThreads(res?.threads || []);
  }

  /** 打开失败时退回复制时间码，保证点击总有可见结果 */
  async function copyFallback(reason: string, timecode: string) {
    try {
      await navigator.clipboard?.writeText(timecode);
      showSourceNotice(`${reason}；已复制时间码 ${timecode}`);
    } catch {
      showSourceNotice(`${reason}；复制时间码失败，请检查剪贴板权限`);
    }
  }

  /**
   * 来源芯片：能定位就定位视频，其次打开课程页，最后复制时间码；
   * 每次降级都留一句说明，不再出现「点了没反应」的芯片。
   */
  async function openSource(ref: ChatRef, message: ChatMessage) {
    const target = resolveTimeJump({
      pageUrl: snapshot?.page?.url || null,
      courseUrl: refCourseUrl,
      startMs: ref.startMs,
      durationMs: refDurationMs,
      timeReliable: refIsReliable(ref, message)
    });
    if (target.action === TIME_JUMP_ACTIONS.SEEK && target.url) {
      const res = await window.cc.openExternal(target.url);
      if (!res?.ok) await copyFallback(`打开视频失败：${res?.message || '未知原因'}`, target.timecode);
      return;
    }
    if (target.action === TIME_JUMP_ACTIONS.OPEN_COURSE && target.url) {
      const res = await window.cc.openExternal(target.url);
      if (res?.ok) showSourceNotice(target.hint);
      else await copyFallback(`打开课程页失败：${res?.message || '未知原因'}`, target.timecode);
      return;
    }
    if (target.action === TIME_JUMP_ACTIONS.COPY && target.canAct) {
      try {
        await navigator.clipboard?.writeText(target.timecode);
        showSourceNotice(target.hint);
      } catch {
        showSourceNotice('复制失败，请检查剪贴板权限');
      }
      return;
    }
    showSourceNotice(target.hint);
  }

  /** 时间是否可精确跳转：消息标记优先，其次看这条会话所属课程的平台 */
  function refIsReliable(ref: ChatRef, message: ChatMessage) {
    if (!refTimeReliable(ref, message)) return false;
    const course = snapshot?.p1?.course;
    const threadCourseId = activeThreadRow?.courseId;
    const sameCourse = threadCourseId == null || (course?.id != null && threadCourseId === course.id);
    return sameCourse ? courseTimeReliable(course) : true;
  }

  /** 桌面端时间是 OCR 估算：只复制时间码，不做跳转承诺 */
  async function copyDesktopTimecode(timecode: string) {
    if (timecode === '—') {
      showSourceNotice(DESKTOP_TIME_HINT);
      return;
    }
    try {
      await navigator.clipboard?.writeText(timecode);
      showSourceNotice(`已复制时间码 ${timecode}。${DESKTOP_TIME_HINT}`);
    } catch {
      showSourceNotice('复制失败，请检查剪贴板权限');
    }
  }

  async function openDesktopCourse(url: string) {
    const res = await window.cc.openExternal(url);
    if (res?.ok) showSourceNotice(`已打开课程页。${DESKTOP_TIME_HINT}`);
    else showSourceNotice(res?.message || '打开课程页失败，可复制时间码后核对');
  }

  useEffect(() => {
    void (async () => {
      try {
        const value = await window.cc.uiSettings();
        if (value) {
          setSettings(value);
          widthRef.current = value.chatSidebarWidth;
        }
      } catch {
        /* 使用默认值 */
      }
    })();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshThreads(search), 180);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  /** 从学习成果页切回时恢复上次会话与草稿 */
  useEffect(() => {
    const id = LAST_THREAD_ID;
    if (!id) return;
    let alive = true;
    setActiveThreadId(id);
    setText(DRAFTS.get(String(id)) || '');
    setLoadingThread(true);
    void (async () => {
      try {
        const res = await window.cc.chatMessages({ threadId: id });
        if (!alive) return;
        if (res?.ok) {
          setMessages(res.messages || []);
          if (res.thread) setThreadOff(Boolean(res.thread.contextOff));
        }
      } finally {
        if (alive) {
          setLoadingThread(false);
          scrollToBottom();
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 切换提示：切换后 8 秒自动消失；晚于 15 秒才打开对话页则不再补显 */
  const switchAt = snapshot?.courseSwitch?.at ?? null;
  useEffect(() => {
    if (!switchAt) return;
    if (Date.now() - switchAt > 15000) {
      DISMISSED_SWITCH_AT = switchAt;
      setDismissedSwitchAt(switchAt);
      return;
    }
    const timer = window.setTimeout(() => {
      DISMISSED_SWITCH_AT = switchAt;
      setDismissedSwitchAt(switchAt);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [switchAt]);

  /** 流式结束：重新拉取该会话消息，拿到带 token/耗时的正式记录 */
  useEffect(() => {
    if (!pending) return;
    if (!streaming || streaming.requestId !== pending.requestId || !streaming.done) return;
    const threadId = pending.threadId;
    const streamError = streaming.error;
    setPending(null);
    setRequesting(false);
    if (streamError && streamError !== '已取消') {
      setError(humanizeError(streamError, streaming.errorCode, '生成中断，请稍后重试'));
    }
    void (async () => {
      if (threadId) {
        const res = await window.cc.chatMessages({ threadId });
        if (res?.ok && activeThreadRef.current === threadId) setMessages(res.messages || []);
      }
      await refreshThreads();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, pending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(200, Math.max(52, el.scrollHeight))}px`;
  }, [text]);

  const streamText = liveStream?.text || '';
  useEffect(() => {
    if (!autoScrollRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    // 空态不滚动：scrollIntoView 会连带滚动整个文档，导致顶栏/侧栏被推出视口
    if (!messages.length && !streamText) {
      el.scrollTop = 0;
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages, streamText]);

  function updateText(value: string) {
    setText(value);
    DRAFTS.set(key, value);
  }

  function scrollToBottom() {
    autoScrollRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    autoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  /**
   * 侧栏/主导航折叠会改变对话区宽度并触发重排。
   * 这里记录切换前“首条可见消息”的视口位置，等 200ms 过渡结束后还原滚动位置。
   */
  function preserveScroll(run: () => void) {
    const el = scrollRef.current;
    const top = el?.scrollTop || 0;
    const atBottom = el ? el.scrollHeight - top - el.clientHeight < 24 : false;
    const max = el ? el.scrollHeight - el.clientHeight : 0;
    const ratio = max > 0 ? top / max : 0;
    const anchor = el
      ? Array.from(el.querySelectorAll<HTMLElement>('.msg')).find((node) => node.offsetTop + node.offsetHeight > top)
      : null;
    const anchorGap = anchor ? anchor.offsetTop - top : 0;
    run();
    window.setTimeout(() => {
      const box = scrollRef.current;
      if (!box) return;
      const max2 = box.scrollHeight - box.clientHeight;
      if (atBottom) {
        box.scrollTop = box.scrollHeight;
      } else if (anchor?.isConnected) {
        box.scrollTop = Math.max(0, Math.min(max2, anchor.offsetTop - anchorGap));
      } else {
        box.scrollTop = Math.max(0, Math.min(max2, Math.round(ratio * max2)));
      }
    }, 240);
  }

  function startNewChat() {
    LAST_THREAD_ID = null;
    setActiveThreadId(null);
    setThreadOff(false);
    setNewThreadOff(false);
    setMessages([]);
    setAttachments([]);
    setError(null);
    setPending(null);
    setRequesting(false);
    setText(DRAFTS.get('new') || '');
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  }

  async function openThread(thread: ChatThreadRow) {
    if (activeThreadId === thread.id) return;
    LAST_THREAD_ID = thread.id;
    setActiveThreadId(thread.id);
    setThreadOff(thread.contextOff);
    setNewThreadOff(false);
    setMessages([]);
    setAttachments([]);
    setError(null);
    setText(DRAFTS.get(String(thread.id)) || '');
    setLoadingThread(true);
    try {
      const res = await window.cc.chatMessages({ threadId: thread.id });
      if (res?.ok) setMessages(res.messages || []);
      else setError({ text: '读取会话失败，请重试', detail: null });
    } finally {
      setLoadingThread(false);
      scrollToBottom();
    }
  }

  async function send() {
    const content = text.trim();
    if (!content || busy || uploading) return;
    if (keyBlocked) {
      setError(humanizeError('NO_KEY'));
      return;
    }
    if (courseBlocked) {
      setError({ text: courseBlockReason, detail: null });
      return;
    }
    setError(null);
    setRequesting(true);
    try {
      const res = await window.cc.chatSend({
        courseId,
        message: content,
        anchorMs: Math.round(Number(snapshot?.page?.currentTime || 0) * 1000),
        threadId: activeThreadId,
        useCourseContext: !contextOff,
        freshThread: activeThreadId == null,
        images: attachments.map((item) => item.id)
      });
      if (!res?.ok) {
        const raw = [res?.error?.message, res?.error?.detail].filter(Boolean).join(' · ');
        setError(humanizeError(raw, res?.error?.code, '发送失败，请稍后重试'));
        setRequesting(false);
        return;
      }
      updateText('');
      setAttachments([]);
      if (res.thread?.id) {
        LAST_THREAD_ID = res.thread.id;
        setActiveThreadId(res.thread.id);
        setThreadOff(Boolean(res.thread.contextOff));
        setNewThreadOff(false);
      }
      if (res.userMessage) {
        const userMessage = res.userMessage;
        setMessages((prev) => [...prev.filter((m) => m.id !== userMessage.id), userMessage]);
      }
      if (res.requestId) setPending({ requestId: res.requestId, threadId: res.thread?.id ?? null });
      else setRequesting(false);
      scrollToBottom();
      void refreshThreads();
    } catch (err) {
      setError(humanizeError(err, null, '发送失败，请稍后重试'));
      setRequesting(false);
    }
  }

  async function stop() {
    if (!pending) return;
    try {
      await window.cc.chatCancel(pending.requestId);
    } catch {
      /* 已结束 */
    }
  }

  async function regenerate() {
    if (!activeThreadId || busy) return;
    if (courseBlocked) {
      setError({ text: courseBlockReason, detail: null });
      return;
    }
    setError(null);
    setRequesting(true);
    setMessages((prev) => {
      const idx = [...prev].reverse().findIndex((m) => m.role === 'assistant');
      return idx < 0 ? prev : prev.slice(0, prev.length - 1 - idx);
    });
    try {
      const res = await window.cc.chatRegenerate({
        threadId: activeThreadId,
        courseId,
        useCourseContext: !contextOff
      });
      if (!res?.ok) {
        const raw = [res?.error?.message, res?.error?.detail].filter(Boolean).join(' · ');
        setError(humanizeError(raw, res?.error?.code, '重新生成失败，请稍后重试'));
        setRequesting(false);
        const fresh = await window.cc.chatMessages({ threadId: activeThreadId });
        if (fresh?.ok) setMessages(fresh.messages || []);
        return;
      }
      if (res.requestId) setPending({ requestId: res.requestId, threadId: activeThreadId });
      else setRequesting(false);
    } catch (err) {
      setError(humanizeError(err, null, '重新生成失败，请稍后重试'));
      setRequesting(false);
    }
  }

  function toggleContext(off: boolean) {
    if (activeThreadId) {
      setThreadOff(off);
      void window.cc.chatThreadContext({ threadId: activeThreadId, off });
    } else {
      setNewThreadOff(off);
    }
  }

  async function addFiles(files: File[]) {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (images.length < files.length) {
      setError({ text: '仅支持图片文件（png / jpg / webp / bmp / gif）。', detail: null });
    } else {
      setError(null);
    }
    const picked = images.slice(0, Math.max(0, 4 - attachments.length));
    if (!picked.length) return;
    setUploading(true);
    for (const file of picked) {
      try {
        const dataBase64 = await fileToBase64(file);
        const res: ChatImageResult = await window.cc.chatImageSave({
          name: file.name || '粘贴的图片.png',
          mime: file.type || 'image/png',
          dataBase64
        });
        if (res?.ok && res.image) {
          setAttachments((prev) => [
            ...prev,
            {
              id: res.image!.id,
              name: res.image!.name,
              thumb: res.thumb ?? null,
              ocrChars: res.ocrChars || 0
            }
          ]);
        } else {
          setError(humanizeError(res?.message, null, '图片处理失败，请换一张再试'));
        }
      } catch (err) {
        setError(humanizeError(err, null, '图片处理失败，请换一张再试'));
      }
    }
    setUploading(false);
  }

  async function pickImages() {
    if (busy || uploading || attachments.length >= 4) return;
    setUploading(true);
    try {
      const res = await window.cc.chatImagePick();
      const list = res?.images || [];
      const okList = list.filter((item) => item.ok && item.image);
      if (okList.length) {
        setAttachments((prev) => [
          ...prev,
          ...okList.slice(0, Math.max(0, 4 - prev.length)).map((item) => ({
            id: item.image!.id,
            name: item.image!.name,
            thumb: item.thumb ?? null,
            ocrChars: item.ocrChars || 0
          }))
        ]);
      }
      const failed = list.find((item) => !item.ok);
      if (failed?.message) setError(humanizeError(failed.message, null, '图片处理失败，请换一张再试'));
    } finally {
      setUploading(false);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!files.length) return;
    event.preventDefault();
    void addFiles(files);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) void addFiles(files);
  }

  async function commitRename(thread: ChatThreadRow) {
    const title = renameText.trim();
    setRenameId(null);
    if (!title || title === thread.title) return;
    const res = await window.cc.chatThreadRename({ threadId: thread.id, title });
    if (res?.ok) void refreshThreads();
  }

  async function removeThread(thread: ChatThreadRow) {
    if (!window.confirm(`删除会话「${thread.title}」？删除后不可恢复。`)) return;
    const res = await window.cc.chatThreadDelete({ threadId: thread.id });
    if (res?.ok) {
      if (activeThreadId === thread.id) startNewChat();
      void refreshThreads();
    }
  }

  function startResize(event: ReactPointerEvent) {
    if (settings.chatSidebarMode !== 'expanded') return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = settings.chatSidebarWidth;
    const move = (ev: PointerEvent) => {
      const width = Math.max(200, Math.min(420, startWidth + ev.clientX - startX));
      widthRef.current = width;
      setSettings((prev) => ({ ...prev, chatSidebarWidth: width }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      void window.cc.uiSettingsSet({ chatSidebarWidth: widthRef.current });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function setSideMode(mode: WorkbenchSettings['chatSidebarMode']) {
    preserveScroll(() => {
      setSidePeek(false);
      setSettings((prev) => ({ ...prev, chatSidebarMode: mode }));
    });
    void window.cc.uiSettingsSet({ chatSidebarMode: mode });
  }

  /** 展开 → 图标条 → 完全收起 → 展开 */
  function toggleCollapse() {
    setSideMode(sideMode === 'expanded' ? 'rail' : sideMode === 'rail' ? 'hidden' : 'expanded');
  }

  function showPeek() {
    if (settings.chatSidebarMode !== 'hidden') return;
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = null;
    setSidePeek(true);
  }

  function hidePeek(delay = 180) {
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setSidePeek(false), delay);
  }

  function pinSidebar() {
    setSidePeek(false);
    if (settings.chatSidebarMode === 'expanded') return;
    setSideMode('expanded');
  }

  function toggleMeta() {
    const next = !settings.showMessageMeta;
    setSettings((prev) => ({ ...prev, showMessageMeta: next }));
    void window.cc.uiSettingsSet({ showMessageMeta: next });
  }

  function applyExample(question: string) {
    updateText(question);
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  }

  const groups = groupThreads(
    sourceFilter === 'float' ? threads.filter((item) => item.source === 'float') : threads
  );
  const activeThread = threads.find((item) => item.id === activeThreadId) || null;
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id ?? null;
  const canRegenerate = Boolean(lastAssistantId) && !busy && Boolean(activeThreadId);
  const totalMessages = messages.length + (liveStream ? 1 : 0);
  const theme = themeSpec(settings.backgroundTheme);

  return (
    <div
      className={`chat-shell ${sideMode === 'hidden' ? 'side-hidden' : ''} ${
        sideRail ? 'side-rail' : ''
      } ${sidePeekOn ? 'side-peek' : ''} ${theme.chatClass} ${
        totalMessages ? 'has-thread' : ''
      }`}
    >
      {theme.backdrop === 'pond' ? (
        <PondBackground mode={settings.pondMode} hasMessages={totalMessages > 0} />
      ) : null}
      {sideMode === 'hidden' ? (
        <>
          {!sidePeekOn ? <div className="side-hotzone" onMouseEnter={showPeek} /> : null}
          <button
            className="side-handle"
            type="button"
            title="展开会话栏"
            aria-label="展开会话栏"
            onMouseEnter={showPeek}
            onClick={pinSidebar}
          >
            <Icon name="right" size={14} />
          </button>
        </>
      ) : null}

      <aside
        className={`chat-side ${sideRail ? 'is-rail' : ''} ${sidePeekOn ? 'is-peek' : ''}`}
        style={{ width: sideWidth }}
        onMouseLeave={() => {
          if (sidePeekOn) hidePeek();
        }}
      >
        {sideExpanded || sideRail ? (
          <>
            <div className="chat-side-head">
              {sideExpanded ? (
                <button className="side-new" onClick={startNewChat} type="button">
                  <Icon name="plus" />
                  <span>新建对话</span>
                </button>
              ) : (
                <button className="side-icon side-new-icon" onClick={startNewChat} title="新建对话" type="button">
                  <Icon name="plus" />
                </button>
              )}
              <button
                className="side-collapse"
                onClick={toggleCollapse}
                title={
                  sideMode === 'hidden'
                    ? '固定展开会话栏'
                    : sideMode === 'rail'
                      ? '完全收起会话栏'
                      : '收起为图标栏'
                }
                type="button"
              >
                <Icon name={sideMode === 'hidden' ? 'right' : 'left'} />
              </button>
            </div>

            {sideExpanded ? (
              <div className="side-search">
                <Icon name="search" size={14} />
                <input
                  value={search}
                  placeholder="搜索对话"
                  onChange={(event) => setSearch(event.target.value)}
                  spellCheck={false}
                />
                {search ? (
                  <button type="button" className="side-search-clear" onClick={() => setSearch('')} title="清空搜索">
                    <Icon name="close" size={12} />
                  </button>
                ) : null}
              </div>
            ) : null}

            {sideExpanded ? (
              <div className="side-scope" role="group" aria-label="会话来源">
                <button
                  type="button"
                  className={sourceFilter === 'all' ? 'is-on' : ''}
                  onClick={() => setSourceFilter('all')}
                >
                  全部
                </button>
                <button
                  type="button"
                  className={sourceFilter === 'float' ? 'is-on' : ''}
                  onClick={() => setSourceFilter('float')}
                >
                  悬浮窗
                </button>
              </div>
            ) : null}

            <div className="side-list">
              {!sideExpanded ? (
                <div className="side-collapsed-list">
                  {threads.slice(0, 12).map((thread) => {
                    const state = threadStateOf(thread);
                    return (
                      <button
                        key={thread.id}
                        type="button"
                        className={`rail-thread ${thread.id === activeThreadId ? 'is-active' : ''}`}
                        aria-label={`${THREAD_STATE_LABEL[state]}：${thread.title}`}
                        onClick={() => void openThread(thread)}
                      >
                        <span className={`thread-state is-${state}`}>
                          <span className="thread-state-tip">{THREAD_STATE_LABEL[state]}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : groups.length ? (
                groups.map((group) => (
                  <div key={group.label} className="side-group">
                    <div className="side-group-label">{group.label}</div>
                    {group.items.map((thread) => {
                      const state = threadStateOf(thread);
                      return (
                        <div
                          key={thread.id}
                          className={`thread-item state-${state} ${
                            thread.id === activeThreadId ? 'is-active' : ''
                          }`}
                        >
                          <span className={`thread-state is-${state}`} aria-label={THREAD_STATE_LABEL[state]}>
                            <span className="thread-state-tip">{THREAD_STATE_LABEL[state]}</span>
                          </span>
                          {renameId === thread.id ? (
                            <input
                              className="thread-rename"
                              value={renameText}
                              autoFocus
                              onChange={(event) => setRenameText(event.target.value)}
                              onBlur={() => void commitRename(thread)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') void commitRename(thread);
                                if (event.key === 'Escape') setRenameId(null);
                              }}
                            />
                          ) : (
                            <>
                              <button
                                type="button"
                                className="thread-main"
                                title={thread.title}
                                onClick={() => void openThread(thread)}
                              >
                                <span className="thread-title">{clipThreadTitle(thread)}</span>
                                {thread.source === 'float' ? <span className="thread-badge">悬浮窗</span> : null}
                              </button>
                              <div className="thread-actions">
                                <button
                                  type="button"
                                  title="重命名"
                                  onClick={() => {
                                    setRenameId(thread.id);
                                    setRenameText(thread.title);
                                  }}
                                >
                                  <Icon name="pencil" size={13} />
                                </button>
                                <button type="button" title="删除" onClick={() => void removeThread(thread)}>
                                  <Icon name="trash" size={13} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              ) : (
                <p className="side-empty">{search ? '没有匹配的对话' : '还没有历史对话'}</p>
              )}
            </div>

            <div className="side-foot">
              <span className={`side-dot-status ${snapshot?.coreConnected ? 'is-on' : ''}`} />
              {sideExpanded ? (
                <span>{snapshot?.coreConnected ? '本地服务已连接' : '本地服务未连接'}</span>
              ) : null}
            </div>
          </>
        ) : null}
      </aside>

      {sideMode === 'expanded' ? <div className="chat-resizer" onPointerDown={startResize} /> : null}

      <main
        className={`chat-main ${dragOver ? 'is-drag' : ''}`}
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          dragDepth.current += 1;
          setDragOver(true);
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragOver(false);
        }}
        onDrop={onDrop}
      >
        {theme.backdrop === 'moon' ? (
          <MoonBackground mode={settings.pondMode} hasMessages={totalMessages > 0} />
        ) : null}
        {hasCourseLink ? (
          <header className="chat-top">
            <div className="chat-top-main">
              <div className="chat-title">{activeThread?.title || '新对话'}</div>
              <div className="chat-sub">
                <span className="chat-sub-course">
                  <Icon name="spark" size={12} />
                  {contextOff ? (
                    '通用问答（本会话未注入课程）'
                  ) : (
                    <>
                      课程上下文：
                      <CourseName name={courseTitle} max={COURSE_NAME_MAX.chatContext} />
                    </>
                  )}
                </span>
              </div>
            </div>
          </header>
        ) : null}

        {snapshot?.courseSwitch && snapshot.courseSwitch.at !== dismissedSwitchAt ? (
          <div className="chat-switch-notice">
            <Icon name="spark" size={14} />
            <span>
              当前课程已切换到「
              <CourseName
                name={snapshot.courseSwitch.title || `#${snapshot.courseSwitch.id}`}
                max={COURSE_NAME_MAX.chatBanner}
              />
              」，后续回答会参考这门课；已有对话保留。
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                DISMISSED_SWITCH_AT = snapshot.courseSwitch!.at;
                setDismissedSwitchAt(snapshot.courseSwitch!.at);
              }}
            >
              知道了
            </button>
          </div>
        ) : null}

        <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
          <div className="chat-thread">
            {!totalMessages && !loadingThread ? (
              <div className="chat-empty">
                <div className="empty-mark">
                  <svg className="empty-glyph" viewBox="0 0 48 48" aria-hidden="true">
                    <g className="glyph-orbit">
                      <circle
                        cx="24"
                        cy="24"
                        r="15.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.15"
                        strokeLinecap="round"
                        strokeDasharray="74 23"
                        opacity="0.55"
                      />
                      <circle cx="35.9" cy="14" r="1.9" fill="currentColor" opacity="0.9" />
                    </g>
                    <circle
                      cx="24"
                      cy="24"
                      r="10.2"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="0.9"
                      strokeLinecap="round"
                      strokeDasharray="1.5 4.6"
                      opacity="0.6"
                    />
                    <path
                      d="M24 15.4Q24.9 23.1 32.6 24Q24.9 24.9 24 32.6Q23.1 24.9 15.4 24Q23.1 23.1 24 15.4Z"
                      fill="currentColor"
                    />
                  </svg>
                </div>
                <h2>今天想学点什么？</h2>
                {courseId && !contextOff ? null : (
                  <p>可以直接问任何学习问题。打开课程并授权后，会自动带上当前课程的知识点。</p>
                )}
                {theme.backdrop === 'moon' ? null : (
                  <div className="empty-examples">
                    {EXAMPLES.map((question) => (
                      <button key={question} type="button" onClick={() => applyExample(question)}>
                        {question}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {loadingThread ? <div className="chat-loading">正在读取会话…</div> : null}

            {messages.map((message) => (
              <article key={message.id} className={`msg msg-${message.role}`}>
                {message.role === 'assistant' ? <div className="msg-avatar">AI</div> : null}
                <div className="msg-body">
                  {message.images?.length ? (
                    <div className="msg-images">
                      {message.images.map((image) => (
                        <figure key={image.id} className="msg-image">
                          {image.thumb ? (
                            <img src={image.thumb} alt={image.name || '上传的图片'} />
                          ) : (
                            <div className="msg-image-missing">
                              <Icon name="image" size={18} />
                              图片不可用
                            </div>
                          )}
                          <figcaption>
                            {image.ocrChars > 0 ? `已识别 ${image.ocrChars} 字` : '未识别到文字（模型看不到图片）'}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  ) : null}
                  {message.role === 'user' ? (
                    <div className="msg-user-text">{message.content}</div>
                  ) : (
                    <div className="msg-md">
                      <Markdown source={displayAnswer(message.content, message.timeReliable)} />
                    </div>
                  )}
                  {message.role === 'assistant' && message.refs?.length ? (
                    <div className="msg-sources">
                      <span className="msg-sources-label">来源</span>
                      {message.refs.slice(0, 4).map((ref, index) => {
                        const reliable = refIsReliable(ref, message);
                        const durationMs = refDurationMs;
                        const timecode = formatMsClamped(ref.startMs, durationMs);
                        const coursePageUrl = isHttpUrl(refCourseUrl) ? refCourseUrl : null;
                        /** 桌面端/不可靠时间：不渲染成跳转按钮，只留复制与课程页 */
                        if (!reliable) {
                          return (
                            <span
                              key={`${ref.sourceId || 'S'}-${index}`}
                              className={`source-chip is-estimated ${ref.kind === 'transcript' ? 'is-transcript' : 'is-kp'}`}
                              title={DESKTOP_TIME_HINT}
                            >
                              <span className="source-kind">{ref.kind === 'transcript' ? '字幕' : 'KP'}</span>
                              <span className="source-title">{ref.title}</span>
                              <span className="source-time">{timecode}</span>
                              <span className="source-estimate">估算</span>
                              <button
                                type="button"
                                className="source-action"
                                title="复制时间码"
                                onClick={() => void copyDesktopTimecode(timecode)}
                              >
                                复制时间码
                              </button>
                              {coursePageUrl ? (
                                <button
                                  type="button"
                                  className="source-action"
                                  title="打开课程页"
                                  onClick={() => void openDesktopCourse(coursePageUrl)}
                                >
                                  打开课程页
                                </button>
                              ) : null}
                            </span>
                          );
                        }
                        const target = resolveTimeJump({
                          pageUrl: snapshot?.page?.url || null,
                          courseUrl: refCourseUrl,
                          startMs: ref.startMs,
                          durationMs,
                          timeReliable: reliable
                        });
                        return (
                          <button
                            key={`${ref.sourceId || 'S'}-${index}`}
                            type="button"
                            className={`source-chip ${ref.kind === 'transcript' ? 'is-transcript' : 'is-kp'} ${
                              target.canAct ? '' : 'is-disabled'
                            }`}
                            title={`${ref.title} · ${target.title}`}
                            aria-disabled={!target.canAct}
                            onClick={() => void openSource(ref, message)}
                          >
                            <span className="source-kind">{ref.kind === 'transcript' ? '字幕' : 'KP'}</span>
                            <span className="source-title">{ref.title}</span>
                            <span className="source-time">{timecode}</span>
                          </button>
                        );
                      })}
                      {message.refs.length > 4 ? (
                        <span className="source-more">+{message.refs.length - 4}</span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="msg-foot">
                    <span className="msg-time">{nowLabel(message.createdAt)}</span>
                    {settings.showMessageMeta &&
                    message.role === 'assistant' &&
                    (message.refs?.length || message.latencyMs) ? (
                      <span className="msg-meta">
                        {message.refs?.length ? `已引用 ${message.refs.length} 条知识点` : ''}
                        {message.latencyMs
                          ? `${message.refs?.length ? ' · ' : ''}用时 ${Math.max(1, Math.round(message.latencyMs / 1000))} 秒`
                          : ''}
                      </span>
                    ) : null}
                    {message.role === 'assistant' ? (
                      <div className="msg-actions">
                        <button
                          type="button"
                          title="复制回答"
                          onClick={() =>
                            void navigator.clipboard?.writeText(
                              displayAnswer(message.content, message.timeReliable)
                            )
                          }
                        >
                          <Icon name="copy" size={13} />
                          复制
                        </button>
                        {message.id === lastAssistantId && canRegenerate ? (
                          <button type="button" title="重新生成" onClick={() => void regenerate()}>
                            <Icon name="refresh" size={13} />
                            重新生成
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}

            {liveStream ? (
              <article className="msg msg-assistant msg-live">
                <div className="msg-avatar">AI</div>
                <div className="msg-body">
                  <div className="msg-md">
                    {liveStream.text ? (
                      <MarkdownStream
                        source={displayAnswer(liveStream.text, liveStream.timeReliable)}
                      />
                    ) : (
                      <span className="typing">正在思考</span>
                    )}
                    <span className="stream-cursor" />
                  </div>
                  {liveStream.error ? (
                    <div className="msg-error">
                      <p>{humanizeError(liveStream.error, liveStream.errorCode).text}</p>
                      <details>
                        <summary>详情</summary>
                        <pre>{liveStream.error}</pre>
                      </details>
                    </div>
                  ) : null}
                </div>
              </article>
            ) : null}

            {!liveStream && busy && !messages.length ? (
              <div className="chat-loading">正在生成回答…</div>
            ) : null}

            {error ? (
              <div className="chat-error">
                <p>{error.text}</p>
                {error.detail ? (
                  <details>
                    <summary>详情</summary>
                    <pre>{error.detail}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}
            <div ref={bottomRef} />
          </div>
        </div>

        <div className="composer-wrap">
          {sourceNotice ? (
            <div className="chat-source-notice" role="status">
              <span>{sourceNotice}</span>
              <button
                type="button"
                title="关闭说明"
                aria-label="关闭说明"
                onClick={() => {
                  if (sourceNoticeTimer.current) window.clearTimeout(sourceNoticeTimer.current);
                  setSourceNotice('');
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ) : null}
          {courseId && !contextOff ? (
            <div className="ctx-capsule">
              <span className="ctx-dot" />
              已关联：
              <CourseName name={courseTitle} max={COURSE_NAME_MAX.chatCapsule} />
              <button type="button" title="关闭本会话的课程上下文" onClick={() => toggleContext(true)}>
                <Icon name="close" size={12} />
              </button>
            </div>
          ) : contextOff ? (
            <div className="ctx-capsule is-off">
              本次会话不注入课程上下文
              <button type="button" onClick={() => toggleContext(false)}>
                恢复
              </button>
            </div>
          ) : (
            <div className="ctx-capsule is-none">未关联课程 · 通用问答</div>
          )}

          {courseBlocked ? (
            <div className="dialog-block">
              <span>{courseBlockReason}</span>
              <button type="button" onClick={() => toggleContext(true)}>
                关闭课程上下文
              </button>
            </div>
          ) : coverageRanges ? (
            <div className="coverage-note" title={coverageRanges}>
              {coverageRanges}
            </div>
          ) : null}

          <div className="composer">
            {attachments.length ? (
              <div className="attach-list">
                {attachments.map((item) => (
                  <div key={item.id} className="attach-chip">
                    {item.thumb ? <img src={item.thumb} alt="" /> : <div className="attach-ph" />}
                    <div className="attach-info">
                      <span className="attach-name">{item.name}</span>
                      <span className={item.ocrChars > 0 ? 'attach-ocr' : 'attach-ocr is-off'}>
                        {item.ocrChars > 0 ? `已识别 ${item.ocrChars} 字` : '未识别到文字'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="attach-remove"
                      title="移除"
                      onClick={() => setAttachments((prev) => prev.filter((one) => one.id !== item.id))}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="composer-field">
              <textarea
                ref={textareaRef}
                rows={1}
                value={text}
                disabled={courseBlocked}
                placeholder={
                  courseBlocked
                    ? '课程对话暂不可用，原因见上方说明'
                    : courseId
                      ? '问课程里的内容，或任何学习问题…'
                      : '输入问题，Enter 发送，Shift+Enter 换行'
                }
                onChange={(event) => updateText(event.target.value)}
                onPaste={onPaste}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <button
                type="button"
                className={`composer-meta-toggle ${settings.showMessageMeta ? 'is-on' : ''}`}
                onClick={toggleMeta}
                title={settings.showMessageMeta ? '隐藏引用数与用时' : '显示引用数与用时'}
                aria-label="显示引用数与用时"
                aria-pressed={settings.showMessageMeta}
              >
                <Icon name="spark" size={14} />
              </button>
            </div>

            <div className="composer-bar">
              <div className="composer-left">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    event.target.value = '';
                    void addFiles(files);
                  }}
                />
                <button
                  type="button"
                  className="tool-btn"
                  disabled={busy || uploading || attachments.length >= 4}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传图片（也可拖入或直接粘贴）"
                >
                  <Icon name="image" />
                </button>
                <button
                  type="button"
                  className="tool-btn"
                  disabled={busy || uploading || attachments.length >= 4}
                  onClick={() => void pickImages()}
                  title="从文件夹选择图片"
                >
                  上传图片
                </button>
                <span className="composer-hint">
                  {uploading ? '正在本地识别文字…' : 'Enter 发送 · Shift+Enter 换行'}
                </span>
              </div>
              <div className="composer-right">
                {pending ? (
                  <button type="button" className="btn-stop" onClick={() => void stop()}>
                    <Icon name="stop" size={14} />
                    停止生成
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-send"
                    disabled={!text.trim() || busy || uploading || keyBlocked || courseBlocked}
                    onClick={() => void send()}
                    title={keyBlocked ? '未配置 DEEPSEEK_API_KEY' : courseBlocked ? '课程对话暂不可用' : '发送'}
                  >
                    <Icon name="send" size={15} />
                    发送
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="composer-foot">
            <span>图片仅用于本地识别，不会直接发给模型。</span>
          </div>
        </div>

        {dragOver ? (
          <div className="drop-mask">
            <div className="drop-inner">
              <Icon name="image" size={26} />
              <span>松开即可添加图片</span>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
