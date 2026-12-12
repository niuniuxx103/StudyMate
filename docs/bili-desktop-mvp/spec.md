# B 站桌面客户端采集 MVP — 实现规格

> 依据：[B站桌面客户端采集-风险排查与实现方案.md](../B站桌面客户端采集-风险排查与实现方案.md) §1.3/§2.4/§3.4/§4。
> 本文是实现前的决策记录：文件、函数、阈值、协议、验证口径全部定死，实现时不再改设计。
> 日期：2026-11-25

## 1. 目标与范围

在桌面端新增一条与浏览器扩展并列的采集来源：**B 站 Windows 客户端（哔哩哔哩 1.17.2.4482）**，写入同一套 `course → session → ingest_job → slide → deck/pack` 管线。

本轮必须落地：

1. 窗口源捕获（`window:<HWND>:0`），不截整屏。
2. 选窗：目标进程内**面积最大的可见顶层窗口**，并排除首页主窗。
3. 实时裁剪校准：每帧按实际捕获尺寸重算标题栏/视频区，**不缓存布局**。
4. 统一 `missing` 状态机：最小化 / 托盘隐藏 / 切虚拟桌面 / 窗口销毁同一条信号；另有 `black / empty / frozen / live`。
5. 字幕带 OCR：进度估计 + 与课程字幕对齐；无字幕时降级为墙钟锚点（low confidence）。
6. 课程名取窗口标题；aid/cid **一次性绑定**（绑定后不随每帧重算）。
7. `platform='bilibili_desktop'` 写入 course，复用现有 session、断点续传（ingest_job/checkpoint/coverage）、截帧（pipeline/store）、组卷（deck/pack）。

**非目标（本轮不做）**：

- ASR / WASAPI 回环 / 音频能量锚点（`audio-tap.ts` 不实现）。
- 锁屏的真实性验证（只实现 `powerMonitor` 监听与状态位；**结论标注"待用户单独执行"**）。
- 100%/125%/150% 缩放、4:3/竖屏画质的批量回归（保留手动步骤）。
- 课程名截断 + 悬停浮层的既有改动（**禁止修改**）。

## 2. 已确认事实（实现必须遵守）

| 事实 | 数值/结论 | 用途 |
| --- | --- | --- |
| 播放窗独立 | 主窗标题 `哔哩哔哩 (゜-゜)つロ…`，播放窗标题=课程名，最大化 1477×880 | 选窗必须排除首页主窗 |
| 同尺寸并列 | 实测两个窗口同为 1477×880 | 面积相同时用"前台/播放窗类名/标题非首页"决胜 |
| 标题栏 | 175% 最大化：61 px = 6.39% = 55.8 CSS px（常量 54，容差 3） | layout 像素检测 + 常量互校 |
| 16:9 | 误差 0.78%，左右各 4 px 黑边（0.25%） | 不触发 pillarbox |
| 布局不可缓存 | 外部 SetWindowPos/SetWindowPlacement 均被客户端钳制 | 每帧重算 |
| 部分遮挡 | 0% 黑帧，meanLuma 167.8 | 不要求前台 |
| 完全遮挡 | 91.7% 黑帧，meanLuma 3.6 | 必须有黑帧判据 |
| 最小化/托盘/切桌面 | 100% `source-missing`，恢复 0.8~1.3 s | 统一 missing 状态机 |
| 窗口源枚举 | `window:13699682:0` 与 Win32 HWND 完全一致 | HWND 可直接拼 source id |
| desktopCapturer 不含自身窗口 | 自测必须针对真实客户端进程 | 验证方式约束 |
| 字幕带位置 | 约 y=85%~97%，水平居中，黄字黑底 | OCR 裁剪参数 |

## 3. 架构与数据流

```
[window-probe.ps1 每 1.5s]
   └─ {hwnd,title,className,pid,rect,clientRect,dpi,visible,iconic,onDesktop,foreground}
        ↓
[driver.ts] 选窗 + 状态机
   ├─ desktopCapturer.getSources({types:['window'], thumbnailSize:1600×1000})
   │     └─ window:<hwnd>:0 → NativeImage → Bitmap(BGRA→RGBA)
   ├─ frame-guard.makeSig/verdict          → health(live/black/frozen/empty/missing/error)
   ├─ layout.measureLayout(bitmap, meta)   → crop / LayoutResult
   ├─ subtitle-ocr（每 1s）→ 文本 → time-anchor（对齐 cue / 墙钟）
   ├─ capture pipeline（@cc/capture）→ slide.report → core
   └─ page.tickLocal → core（title/aid/cid/currentTime/playing/platform）
```

桌面驱动与屏幕驱动互斥：桌面驱动 `enabled && session active` 时，`CaptureRunner.tick()` 直接跳过，避免两套截帧抢同一课程。

## 4. 协议与数据模型

### 4.1 shared（`packages/shared/src/index.js`）

新增方法常量：

```js
PAGE_TICK_LOCAL: 'page.tickLocal',          // 桌面客户端上报页面/进度
DESKTOP_SESSION_START: 'desktop.session.start',
DESKTOP_SESSION_STOP: 'desktop.session.stop',
DESKTOP_SUBTITLE_REPORT: 'desktop.subtitle.report'
```

`DESKTOP_ONLY` 集合加入以上 4 个；`PAGE_TICK` 保持 `EXTENSION_ONLY` 不变。

### 4.2 `page.tickLocal` 参数（桌面 → core）

```ts
{
  platform: 'bilibili_desktop',
  hwnd: number,
  title: string,            // 窗口标题 = 课程名
  aid?: number | null,
  cid?: number | null,
  playing: boolean,
  currentTime: number,      // 秒；来自 time-anchor，可能为 0 且 confidence=low
  duration?: number,
  timeAnchor: { ms: number; source: 'ocr-subtitle'|'wallclock'; confidence: 'high'|'low' },
  viewport: { width: number; height: number },   // 客户端 DIP 客户区
  screen: { x: number; y: number; dpr: number },
  hasVideo: true
}
```

core `handlePageState` 透传 `platform/aid/cid/timeAnchor/source`，`state.latestPage` 一并保存。

### 4.3 `desktop.session.start`（桌面 → core）

```ts
// 入参
{ title: string, aid?: number|null, cid?: number|null, durationMs?: number|null, hwnd: number }
// 出参
{ ok: true, courseId, sessionId, course: {id,title,platform,url}, reused: boolean }
```

行为：

1. `fingerprint = sha256('bilibili_desktop|' + (aid ? 'av'+aid : normalize(title)) + '|' + title.trim())`。
2. `store.getCourse(fingerprint)` 命中则复用（实现沿用既有只读查询，未新增 `findCourseByFingerprint`）；否则 `store.upsertCourse({platform:'bilibili_desktop', ...})`。
3. `url`：有 aid → `https://www.bilibili.com/video/av<aid>`（有 cid 追加 `?cid=<cid>`）；无 aid → `bilibili-desktop://window/<encodeURIComponent(title)>`。
4. 若无 open session → `store.beginSession({mode:'text_only', slideEnabled:1, source:'desktop'})`；`ensureJob('ingest')` 且状态置 `running`。
5. 不经过场景打分与授权窗：用户在托盘显式开启"B 站客户端采集"即为授权（`consent.source='desktop_toggle'`，`state='allowed'`）。
6. 同一 `hwnd + title` 重复调用幂等，返回 `reused:true`。

### 4.4 `desktop.session.stop`

```ts
{ reason?: string } → { ok: true, sessionId? }
```

调用 `p1.endSession(reason || 'desktop_stop')`；job 置 `paused`，**保留 checkpoint/coverage**（断点续传）。

### 4.5 `desktop.subtitle.report`

```ts
{ segments: [{ startMs, endMs, text, source:'ocr', confidence }], lang?: 'zh', note?: string }
→ { ok: true, inserted: number }
```

内部复用 `p1.subtitleReport`（校验 course/session/consent）。`transcript_segment.source` 的 CHECK 实际不含 `ocr`，为避免重建表，落库时把 `ocr` 映射为 `official_sub` 并在 `note` 标注 `desktop-ocr`（不改表结构）。

### 4.6 PageSnapshot 扩展

`apps/desktop/src/main/core-client.ts` 的 `PageSnapshot` 增加：

```ts
platform?: string | null;
aid?: number | null;
cid?: number | null;
timeAnchor?: { ms: number; source: string; confidence: string } | null;
source?: 'extension' | 'desktop';
```

### 4.7 健康状态快照

`apps/desktop/src/main/index.ts` 的 `snapshot()` 增加：

```ts
capture: {
  ...captureRunner.status(),
  desktop: {
    enabled: boolean,
    state: 'idle'|'live'|'paused'|'error',
    reason: string,          // no-window/minimized/tray-hidden/other-desktop/locked/black/empty/frozen/layout-failed/...
    since: number,
    title: string|null,
    hwnd: number|null,
    anchor: { ms, source, confidence } | null,
    ocr: { atMs, text, cueId, matched } | null,
    lastFrame: { atMs, meanLuma, blackRatio, ham, changeRatio } | null
  }
}
```

渲染层只读该字段展示，不新增事件通道（`subscribe → broadcast` 已覆盖）。

## 5. 新增文件与职责

目录：`apps/desktop/src/main/desktop-client/`

### 5.1 `window-state.ts`

导出：

```ts
export interface ClientWindow {
  hwnd: number; title: string; className: string; pid: number;
  rect: {x,y,width,height}; client: {x,y,width,height};
  dpi: number; scaleFactor: number;
  visible: boolean; iconic: boolean; onDesktop: boolean; foreground: boolean;
}
export interface WindowProbe { at: number; windows: ClientWindow[]; locked: boolean }
export async function probeWindows(): Promise<WindowProbe>;
export function pickWindow(windows: ClientWindow[], prevHwnd?: number|null): ClientWindow | null;
export function startLockWatch(): void; export function isLocked(): boolean;
```

`pickWindow` 规则（顺序判定）：

1. 过滤 `visible && !iconic && onDesktop`，面积 ≥ 640×360 屏幕像素等效。
2. 排除标题匹配 `/^哔哩哔哩\s*\(/` 的首页主窗。
3. 若 `prevHwnd` 仍存活且面积 ≥ 当前最大值 × 0.8，保持不切（防抖）。
4. 排序：`className === 'Chrome_WidgetWin_1'` 优先 → `foreground` → 面积降序 → 标题长度降序。
5. 同面积并列时，选标题不等于空且非首页者的第一个。

`probeWindows` 调 `resources/desktop-client/window-probe.ps1`（ASCII only，UTF-8 输出 JSON），超时 3000 ms；失败返回上一份缓存。锁屏由 `powerMonitor.on('lock-screen'/'unlock-screen')` 维护，`probe` 的 `locked` 取该值。

### 5.2 `window-probe.ps1`

- 输入：无（固定过滤进程名 `哔哩哔哩`，可回退 exe 路径含 `bilibili`）。
- 输出：`{"ok":true,"windows":[{hwnd,title,className,pid,rect,client,dpi,scale,visible,iconic,onDesktop,foreground}]}`。
- `onDesktop` 用 `IVirtualDesktopManager` COM（复用 `state-poller.ps1` 的 C# 定义）；COM 失败则字段 `null`，TS 侧按 `true` 处理并记一次降级日志（实测本机 COM 创建失败，均为 `null`）。
- 探测脚本先调用 `SetThreadDpiAwarenessContext(-4)`（回退 `SetProcessDPIAware`）：PowerShell 宿主默认 DPI 不感知，`GetWindowRect/GetClientRect` 会被虚拟化成 DIP，导致 TS 侧再除一次 `scaleFactor`（175% 下把 1463 算成 835）；切到 per-monitor V2 后返回物理像素，`clientWidthDip = client.width / scaleFactor` 才成立。
- 不写中文注释/字面量（PowerShell 5 ANSI 解析约束）。

### 5.3 `layout.ts`

```ts
export interface LayoutResult {
  ok: boolean;
  reason?: 'aspect'|'titlebar'|'too-small'|'black'|'empty';
  crop: {x,y,width,height};
  titleBarPx: number;
  titleBarSource: 'pixel'|'css-constant'|'fallback';
  aspect: number; aspectErrPct: number;
  letterbox: {top,bottom,left,right};
}
export const LAYOUT = {
  titleBarCssPx: 54, titleBarGradientMin: 8, titleBarSearchRatio: 0.18,
  aspectTolerancePct: 1.5, hardFailAspectPct: 5, maxTitleBarPct: 15,
  minWindowWidth: 640, minWindowHeight: 360, letterboxEdgeRatio: 0.02,
  pixelTolerancePx: 3
} as const;
export function measureLayout(bitmap, meta: { clientWidthDip: number; scaleFactor: number }): LayoutResult;
export function cropBitmap(bitmap, crop): Bitmap;
```

算法（与 `layout-probe.js` 一致）：

1. `w<640 || h<360` → `too-small`。
2. `cssPx = 54 × (w / clientWidthDip)`；若无 `clientWidthDip` 用 `0.0639×h` 并标 `fallback`。
3. 行均值（每 4 列采样）在 `3..0.18h` 找 `|row[y]-row[y-3]|` 最大处 → `pixelPx`。
4. `|pixelPx-cssPx| ≤ 3` → 采用 `pixelPx`；否则 `round(cssPx)`，source=`css-constant`。
5. `titleBarPx/h > 15%` → `titlebar` 失败。
6. `aspect = w/(h-titleBarPx)`，`errPct = |aspect-16/9|/(16/9)×100`：
   - `≤1.5` → ok；
   - `≤5` → ok + `layout-warn`（在 ±2% 高度内微调 titleBar 使误差最小）；
   - `>5` → `aspect` 失败（不缓存、不回退整屏）。
7. 视频区内左右近黑列（列均值 <10）>2% 宽 → pillarbox，crop 左右各内缩；上下黑边保留。
8. `crop = {x:left, y:titleBarPx, width:w-left-right, height:h-titleBarPx}`。
9. 每帧调用；不写任何缓存文件。

### 5.4 `frame-guard.ts`

```ts
export type FrameVerdict = 'live'|'frozen'|'black'|'empty'|'missing'|'error';
export interface FrameSig {
  t: number; meanLuma: number; blackRatio: number;
  ham: number; changeRatio: number; empty: boolean; err?: string;
}
export const FRAME_GUARD = {
  // 实测哔哩哔哩 1.17.2：完全遮挡 meanLuma≈4.2、blackRatio≈0.907（标题栏/圆角为非黑），部分遮挡≈0
  blackMeanLuma: 8, blackRatio: 0.88, blackConfirmFrames: 2,
  frozenSkipSamples: 3, pauseAfterMs: 60_000, resumeChangeRatio: 0.01
} as const;
export function makeSig(bitmap, prev?: FrameSig): FrameSig;
export function verdict(sig: FrameSig, consecutiveFrozen: number, silentMs: number, missingReason?: string|null): FrameVerdict;
```

- `meanLuma`/`blackRatio`：BT.601，`≤8` 计黑。
- `ham`：17×16 dHash 汉明距离；首帧 -1。
- `changeRatio`：逐像素亮度差 >12 的采样比例（每 7 像素取 1）。
- 判定优先级：`missingReason` → `missing`；`empty` → `empty`；`err` → `error`；黑帧连续 ≥2 → `black`；`changeRatio < 0.01` 且 `ham==0` → `frozen`；否则 `live`。
- `frozen` 不落盘、不报错；持续 ≥60 s 时健康态转 `paused:frozen`，仍继续采样等待恢复。

### 5.5 `time-anchor.ts`

```ts
export interface Anchor { ms: number; source: 'ocr-subtitle'|'wallclock'; confidence: 'high'|'low'; cueId?: number|null; at: number }
export class TimeAnchor {
  constructor(opts?: { fallbackStartMs?: number });
  setPlaying(playing: boolean, now?: number): void;
  onOcrMatch(cue: {id:number;startMs:number;endMs:number}, text: string, now?: number): Anchor;
  onNoMatch(now?: number): void;
  current(now?: number): Anchor;
  reset(startMs?: number): void;
}
```

- 有 OCR 命中：`ms = cue.startMs`，`source='ocr-subtitle'`，`high`；单调不回退，除非新命中与当前差 >10 s（视为用户拖动）。
  - 说明：字幕在整条 cue 内静态，OCR 只能识别"当前是哪条 cue"，用 `textLen/cueTextLen` 插值会系统性高估（整句命中时直接落到 cue 末尾，实测偏 +6 s），故取 cue 起点。
- 连续 30 s 无命中：降级 `source='wallclock'`，`ms = 上次锚点 + 播放墙钟累计`，`low`。
- 暂停：`setPlaying(false)` 停止累计。

### 5.6 `subtitle-ocr.ts`

```ts
export interface OcrLine { text: string; confidence: number }
export async function ocrSubtitleBand(bitmap: Bitmap): Promise<{ ok: boolean; lines: OcrLine[]; ms: number; reason?: string }>;
```

- 裁剪带：`x=8%..92%`，`y=82%..97%`（相对裁剪后的视频区）。
- 用 `cropBitmap` + `encodePng` 写临时文件（`app.getPath('temp')/cc-subtitle-<pid>.png`，复用覆盖），调用现有 `recognizeImage`，完成后删除。
- 文本清洗：去空白/标点，长度 <2 丢弃；`confidence = min(1, chars/6)`（Windows OCR 不返回置信度，标为启发式）。
- 串行 busy 锁；单次超时 3 s；失败不影响截帧。

### 5.7 `binding.ts`

```ts
export interface CourseBinding { title: string; aid: number|null; cid: number|null; boundAt: number; fingerprint: string }
export function resolveBinding(title: string, hint?: {aid?:number|null;cid?:number|null}): CourseBinding;
```

- 标题匹配 `/BV([0-9A-Za-z]{10})/` 或 `/av(\d+)/i` → 取 aid/BV（BV 转 aid 本轮不做，仅记录 `bv` 到 binding 日志；aid 为空则照样绑定标题）。
- `hint` 优先（自测/后续扩展可注入）。
- 同一 `title` 只解析一次，结果写 `userData/desktop-capture-bindings.json`；标题变化才重新绑定。
- aid/cid 一旦绑定，后续 tick 不回写、不重算（满足"一次性绑定"）。

### 5.8 `store.ts`（桌面采集开关）

`userData/desktop-capture.json`：`{ "enabled": false, "updatedAt": number }`。
`getDesktopCaptureEnabled() / setDesktopCaptureEnabled(v)`；默认 **false**，由托盘显式开启。

### 5.9 `driver.ts`

导出单例：

```ts
export class DesktopCaptureDriver {
  start(): void; stop(): void;
  status(): DesktopCaptureStatus;   // 供 snapshot
  isSessionActive(): boolean;       // 供 CaptureRunner 互斥
  async selfTest(): Promise<object>;// 开发态自检
}
export const desktopCapture: DesktopCaptureDriver;
```

循环（`TICK_MS=1000`）：

1. `enabled` 为 false → `idle`，释放会话（调 `desktop.session.stop` 一次）。
2. `probeWindows()`（缓存 ≤1500 ms）；`locked` → `paused:locked`。
3. `pickWindow` 失败 → `paused:no-window`；若有旧 session → stop。
4. 抓 `window:<hwnd>:0`（`thumbnailSize 1600×1000`，`fetchWindowIcons:false`）：
   - source 缺失 → `missing:source-missing`（覆盖最小化/托盘/切桌面）；
   - thumbnail 空 → `empty`。
5. `makeSig` + `verdict`：非 `live/frozen` → 更新 health，不截帧；`frozen` 跳过落盘。
6. `measureLayout`：失败 → `paused:layout-failed`，前 3 次落盘截图到 `verify/desktop-client/layout-failed-*.png`。
7. `cropBitmap` → 桌面流水线 `pipeline.push({courseId, bitmap, timeMs: anchor.ms})`（`SlideStore` 根目录与屏幕模式一致）。
8. `slide.report`：`new/same/dropped` 与现有 `capture-runner` 完全一致。
9. OCR 每 1000 ms（busy 跳过）：`ocrSubtitleBand` → 对齐：
   - 会话开始后 `transcript.query {courseId, limit:5000}` 拉一次全部 cue；
   - 归一化文本，按最长公共子串比例 ≥0.6 选 cue；
   - 命中 → `anchor.onOcrMatch`，并 `desktop.subtitle.report`（去重：同文本且距上次 <2 s 跳过）；
   - 未命中 → `anchor.onNoMatch`。
10. `page.tickLocal`（每 tick）：携带 title/aid/cid/currentTime/playing/timeAnchor/platform。`playing` 判据：最近 5 s 内 `changeRatio≥0.01` 或 OCR 文本变化；否则 false。
11. 标题切换防抖：新标题连续 2 tick 相同才认为换课 → `desktop.session.stop` + `desktop.session.start`。
12. 状态切换写 `verify/desktop-client/health.jsonl`（`t,from,to,reason,durationInPrevMs`），用于自测耗时统计。

## 6. 改造文件与精确改动

| 文件 | 改动 |
| --- | --- |
| `apps/desktop/src/main/index.ts` | import `desktopCapture`；`snapshot()` 增加 `capture.desktop`；`captureRunner.start()` 后 `desktopCapture.start()`；`gracefulShutdown` 中 `desktopCapture.stop()`；托盘回调传入开关 |
| `apps/desktop/src/main/tray.ts` | 菜单新增 checkbox「B 站客户端采集」；`click` 调 `setDesktopCaptureEnabled` + `desktopCapture.start/stop`；tooltip 显示当前健康态 |
| `apps/desktop/src/main/capture-runner.ts` | `tick()` 开头：`if (desktopCapture.isSessionActive()) { this.lastShot={skipped:'desktop-active'}; return; }`（动态 import 避免循环依赖） |
| `apps/desktop/src/main/core-client.ts` | `PageSnapshot` 增加 §4.6 字段 |
| `apps/desktop/src/preload/index.ts` | 新增 `desktopCapture: () => ipcRenderer.invoke('cc:desktop.status')`、`setDesktopCapture: (enabled) => ipcRenderer.invoke('cc:desktop.set', {enabled})`（供工作台开关，可选） |
| `apps/desktop/src/main/index.ts` IPC | 新增 `cc:desktop.status` / `cc:desktop.set` |
| `apps/desktop/src/renderer/src/env.d.ts` | 补 API 类型 |
| `apps/desktop/src/renderer/src/app.tsx` | 工作台顶部状态条增加一行「B 站客户端：采集中 / 已暂停（原因）」；不触碰课程名截断组件 |
| `packages/capture/src/integrity.js` | `cropIntegrity(bitmap, { source })`：`source==='window'` 时跳过 `brightBand` 的 `crop-chrome`（窗口模式由 layout 负责 chrome） |
| `packages/shared/src/index.js` | §4.1 方法常量 |
| `services/core/src/index.mjs` | `DESKTOP_ONLY` 加新方法；dispatch 增加 4 个 case；`handlePageState` 透传 desktop 字段 |
| `services/core/src/p1.mjs` | 新增 `onDesktopPageState`、`desktopStart`、`desktopStop`、`desktopSubtitle`；`ensureCourseFromScene` 按 `page.platform` 取 platform；`captureCheck` 对 `bilibili_desktop` 允许 `playing` 由 OCR 判定 |
| `services/core/src/scene.mjs` | `fingerprintOf(page)` 的 platform 改为 `page.platform === 'bilibili_desktop' ? 'bilibili_desktop' : 'bilibili'` |
| `services/core/src/store.mjs` | 不改：复用现有 `getCourse(fingerprint)` 完成"同一指纹复用课程" |
| `packages/capture/src/index.js` | 导出 `cropIntegrity` 不变；新增导出 `cropBitmap` 不需要（layout 在桌面端） |

## 7. 状态机与阈值（验收按此判定）

| 优先级 | 条件 | state | reason | 行为 |
| --- | --- | --- | --- | --- |
| 1 | powerMonitor locked | paused | locked | 停止截帧；解锁后自动恢复 |
| 2 | 探测不到目标进程/窗口 | paused | no-window | 停止会话 |
| 3 | `!visible && !iconic` | paused | tray-hidden | 保留会话（断点续传） |
| 4 | `iconic` | paused | minimized | 保留会话 |
| 5 | `onDesktop === false` | paused | other-desktop | 保留会话 |
| 6 | `getSources` 无 `window:<hwnd>:0` | paused | source-missing | 保留会话 |
| 7 | thumbnail 空 | paused | empty | 保留会话 |
| 8 | 黑帧连续 ≥2 | paused | black | 保留会话 |
| 9 | 冻结 ≥60 s | paused | frozen | 继续采样 |
| 10 | 布局失败 | paused | layout-failed | 落盘截图 + 日志 |
| 11 | 其余 | live | ok | 截帧/OCR/上报 |

恢复口径：连续 1 帧 `live` 即恢复（实测 0.8~1.3 s）；恢复耗时写 `health.jsonl`。

## 8. 验证与交付

### 8.1 我负责跑（真实客户端）

1. **选窗**：枚举窗口（标题/类名/面积/前台），输出被选 hwnd；预期选中播放窗、排除首页主窗；同面积并列时按类名/前台决胜。
2. **裁剪误差**：live 帧 `LayoutResult`：titleBarPx、source、aspectErrPct、letterbox、crop；对照已知 61 px / 0.78% / 左右 4 px。
3. **状态机切换耗时**：自动序列 baseline → 全屏遮挡（黑）→ 最小化 → 托盘隐藏（SW_HIDE）→ 还原；逐次记录动作时间戳与 `health.jsonl` 切换时间，输出 `动作→state` 与 `恢复→live` 的中位耗时。**锁屏不自动触发，标"待用户单独执行"**。
4. **OCR 进度误差**：播放课程 120 s，每 10 s 取一次 OCR 锚点；同时用播放器控件显示的时间码作为真值（移动鼠标显示控制条后截图 OCR），输出平均绝对误差/最大误差；并给"有字幕/无字幕"两组（无字幕时降级 wallclock，误差按墙钟累计）。

产物目录：`work/verify/desktop-client/`（`selection.json`、`layout.json`、`health.jsonl`、`ocr-progress.json`、截图）。

### 8.2 交给用户手测（界面类，3~5 步）

1. 安装新包，右键托盘 → 勾选「B 站客户端采集」。
2. 打开 B 站客户端播放课程，最大化，确认字幕开启。
3. 观察工作台顶部状态：应显示「B 站客户端：采集中」，课程名等于客户端窗口标题。
4. 把客户端最小化到托盘 5 s 再还原：状态应依次变「已暂停（已最小化/托盘）」→「采集中」。
5. 用另一个窗口完全盖住客户端 5 s 再移开：状态应变「已暂停（画面未更新）」→「采集中」；工作台课件页数量继续增长。

锁屏项：**仍为"待用户单独执行"，不作为已验证结论**。

## 9. 风险与回退

- **窗口探测依赖 PowerShell**：失败时降级为"仅用 `desktopCapturer` 源是否存在"判 missing，选窗退化为面积最大源（可能误选首页）；日志标注 `probe-degraded`。
- **OCR 置信度缺失**：Windows OCR 不返回分数，`confidence` 为启发式；对齐阈值 0.6 需实测校准，若误配率高则提高至 0.75。
- **同面积双窗**：靠类名/前台决胜；若仍误选，托盘提供"重新选择窗口"（第二轮），本轮先记录。
- **性能**：每帧 layout + 每 1 s OCR（~20 ms OCR + ~200 ms 进程启动）在 2 s 截帧节奏下可接受；OCR 超时直接跳过，不影响截帧。

## 10. 验收标准

- `npm run typecheck` / 现有测试通过。
- 真实客户端跑通：选窗正确、裁剪 `ok` 且误差在容差内、三种 missing 均自动暂停并 ≤2 s 恢复、OCR 锚点误差有数据。
- `slide.report` 落库成功，重启桌面端后同一课程继续写同一 course/session/job（断点续传）。
- 组卷：对 desktop 课程调用 `p3.buildSlides` 成功产出 PPTX。
- 手测清单交付，锁屏项标注未验证。
