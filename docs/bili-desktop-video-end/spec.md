# 桌面端采集：换视频数据留存 + 倍速时间基准 修复规格（v0.4.3）

## 1. 背景与现象

用户实测两个问题，均发生在 B 站 Windows 客户端 + 桌面端采集链路：

1. 视频播完自动跳下一个视频后，生成 PPT / Word 笔记的入口只认「当前课程」；跳走后上一个视频在 UI 里没有生成入口，用户认为数据丢了。
2. 开启倍速后时间轴整体漂移：字幕时间、课件截图时间、ASR 分段时间全部对不上。

本次不改课程名截断/悬停浮层；锁屏场景仍不在本次验证范围；ASR 模型仍不打进安装包。

## 2. 根因结论

### 2.1 数据其实没丢，丢的是入口

- `p1.desktopStart` 按「窗口标题（+ aid）」生成 fingerprint 并 `upsertCourse`，每个视频天然是独立课程行；`transcript_segment / slide / knowledge_point / artifact` 都按 `course_id` 持久化。
- `p3.buildSlides` / `p4.packBuild` 本身已接受任意 `courseId`，主进程 `cc:products.deck` / `cc:products.pack` 也按传入的 `courseId` 生成。
- 真正的断点：
  - 切标题时驱动 `stopSession('desktop_switch')` → `p1.desktopStop` → `endSession`，没有「刚结束的视频」摘要或快捷入口；
  - 工作台「学习产出」卡与桌宠菜单的「生成学习产出」都走 `currentCourseId()`（当前 p1/p2 课程）；
  - 「课程库」行只有「打开笔记 / 打开课件 / 切到该课程」，没有「生成」；页面文案也明确写着“生成仍在「当前课程」视图”。
- 另有一处真实的数据尾巴丢失：切课时 `stopSession` 先把 `this.courseId = null`，随后 ASR 收尾分片到达 core；`p1.subtitleReport` 依赖 `state.course/state.session`，旧课已结束时返回 `no-course`，最后一个 10s 分片被丢弃。

结论：**保留能力已有，缺的是查询入口、补生成入口，以及切课时 ASR 尾段的显式归属。**

### 2.2 倍速漂移：时间锚点把「墙钟」当成了「视频时间」

`time-anchor.ts` 的核心推进是：

```ts
msAt(now) = baseMs + (now - playStartedAt)
```

隐含播放速率恒为 1.0x。2x 时视频 1s 走 2s 内容，锚点每秒少记 1s，误差随时间线性累积：

- 有字幕：每次 OCR 命中 cue 会用 `cue.startMs` 重锚，漂移被片段化，但两条字幕之间、以及 OCR 未命中的区间仍然偏慢；
- 无字幕（ASR 场景）：没有任何重锚，漂移从开播起单调累积；
- ASR：`handlePcm` 用 `endMs = chunkStartMs + 音频时长`，音频时长是**墙钟**；2x 下一个 10s 音频分片对应 20s 视频，分段整体被压缩到更早的时间。`ANCHOR_DRIFT_MS=2500` 的重锚只有在偏差超过 2.5s 才触发，且重锚后仍按 1x 继续漂。

同一个 `TimeAnchor` 被三处共用：字幕 OCR 对齐、截帧/课件时间、ASR 分片起止。因此倍速错误会同时污染知识点时间范围、课件页时间、对话引用时间。

## 3. 方案 A：结束前提醒 + 最近 10 个视频可补生成

### 3.1 结束前剩余时长信号（选择与依据）

按优先级三层，全部来自屏幕可见信息，不依赖播放器内部状态：

1. **播放器控制栏时间读数 OCR（主信号）**
   - 在视频区底部控制栏右侧裁一条窄带，OCR 形如 `00:12 / 10:30` 或 `1:02:03 / 1:30:00` 的文本。
   - 一次读数同时给出**已播放**和**总时长**，可直接算 `remaining = total - elapsed`，并顺带作为倍速标定的观测点。
   - 依据：时间文本是播放器自己的权威值，不受倍速/seek 影响；不需要 aid/BV，也不依赖字幕是否存在。
   - 精度：显示到秒，单次量化误差 ±1s；控制栏自动隐藏时保留最近一次读数并按估算速率外推。
2. **片尾画面识别（兜底）**
   - 复用现有 `frame-guard`：持续黑场（`blackRun >= 2`）且最近 60s 内有画面活动时，判定“视频已结束”，立即触发一次补生成提醒（`remaining=0`）。
   - 依据：控制栏时间读数不可用（自动隐藏/字体过小）时，至少保证片尾还能弹出补生成入口。
   - 局限：片尾识别发生在内容结束之后，不能提前；片尾样式差异大，只作为“已结束”的兜底，不承担提前量。
3. **字幕 cue 末端 / 课程元数据（仅辅助）**
   - 若已有字幕 cue，`max(cue.endMs)` 可作为总时长的下界参考；片尾无字幕时会低估，因此只用于日志与人工排查。
   - 无字幕 + 控制栏完全不可见 + 无黑场（如直接切走）：**不触发结束提醒**，记录 `progress-unavailable` 降级日志，由「最近视频」补生成兜底。这是明确的能力边界，不假装能判断。

提醒提前量：`lead = clamp(round(total * 0.12), 30s, 120s)`。10 分钟视频约提前 72s，1 小时视频提前 120s；短视频最低 30s，且剩余 ≤5s 不再触发。

### 3.2 换视频识别

沿用现有窗口标题变化 + 2 tick 防抖（`driver.tick` 的 `title-switching` → `stopSession('desktop_switch')`）。本次不改识别方式，只补两件事：

- 切课前先把上一视频的 ASR 尾部收干净（见 3.4）；
- 切课后把上一视频放进「最近视频」列表，并保留结束前提醒的触发记录用于去重。

### 3.3 入口设计

- **结束前提醒**：主进程 `new Notification()` 系统通知，标题「视频快结束了」，正文包含课程名与剩余时间；点击通知直接触发“一键生成”（PPT + Word 笔记），完成后用第二条通知报告结果。通知不依赖桌宠的禁言/说话模式，静音用户也能收到。
- **最近视频（最近 10 个）**：工作台「学习成果」新增卡片，列出 `platform='bilibili_desktop'` 最近 10 门课程，每行显示标题、最近时间、时长、字幕/知识点/课件计数、产物状态，并提供「生成资料」「打开笔记」「打开 PPT」。不要求课程目录存在（桌面课程在生成产物前可能没有目录）。
- **课程库行内生成**：现有课程库每行增加「生成资料」按钮，调用与新卡片相同的 quick generate，不再要求先「切到该课程」。

「最近 10 个」只是查询上限，**不做任何删除**；数据库仍保留全部课程。

### 3.4 切课时 ASR 尾段归属

两处一起做，确保尾段不丢：

1. ASR 上报带上 `courseId`：`asr-service.transcribe` 的 `desktop.subtitle.report` payload 增加 `courseId: job.courseId`。
2. `p1.subtitleReport` 增加受控的“迟到分片”分支：仅当 `payload.source === 'asr'` 且 `payload.courseId` 存在、`store.getCourseById(courseId)` 存在时，允许在 `state.session` 已结束的情况下按该 `courseId` 入库（`sessionId` 传 null），不做 consent 放行、不影响当前课程状态。浏览器扩展上报仍走原有严格校验。
3. 驱动 `stopSession` 在清空 `this.courseId` 之前调用 `asrService.flushAndDrain({ timeoutMs: 5000 })`：通知采集页 flush、等待队列转写完成或超时；超时记录丢弃数量。该等待发生在切课 tick 内，最长 5s，期间采集暂停可接受。

## 4. 方案 B：倍速下的时间基准

### 4.1 锚点模型改造（`time-anchor.ts`）

新增内部状态：`rate`（默认 1）、`rateSource`（`default | progress`）、`totalMs`、`playing`、`lastProgress`。

新增 API：

```ts
onProgress(elapsedMs: number, totalMs: number | null, now?: number): Anchor
getRate(): number
getTotalMs(): number | null
remainingMs(now?: number): number | null
```

推进公式改为 `msAt = baseMs + (now - playStartedAt) * rate`；若 `totalMs` 已知，结果上限截到 `totalMs`。

`onProgress` 逻辑：

1. 与上一条进度观测比较，`dw = Δ墙钟`，`dv = Δ视频时间`，要求 `dw ≥ 800ms`；
2. `rawRate = dv / dw`，仅在 `0.4 ≤ rawRate ≤ 3.5` 且 `dv ≥ 0` 时更新速率；
3. seek 判定：`|dv - rate*dw| > max(3s, 0.35*rate*dw)` 视为拖动/跳转，只重锚不更新速率；
4. 速率平滑：与当前速率接近（差 ≤0.2）时 EMA（α=0.6）并吸附标准档位；差更大时进入“候选”，同一候选连续两次采样才采纳（区分“真的变速”和“向前拖动”），最后 clamp 到 `[0.5,3]`；
5. 每次观测都执行 `baseMs = elapsedMs`、`playStartedAt = playing ? now : null`，即进度读数本身就是新锚点。

`setPlaying(false)` 冻结；`onMatch` 仍用 cue 起点重锚并保留当前 `rate`；`onNoMatch` 降级时**不得把 rate 重置为 1**，只降低 confidence。

confidence 扩展为 `high | medium | low`：

- `high`：15s 内有进度读数或字幕命中；
- `medium`：15–30s 无新观测，但速率已知，按速率外推；
- `low`：从未获得进度读数且无字幕命中，按 rate=1 外推并记录降级。

### 4.2 进度读数采集（新增 `player-progress-ocr.ts`）

- 复用 `ocr.ts` 的 Windows.Media.Ocr 与 `cropBitmap`，裁剪视频区底部窄带（右半区，覆盖控制栏时间文本），单次串行、失败不影响截帧。
- 纯函数 `parsePlayerTime(text)` 导出供单测：
  - 支持 `mm:ss / mm:ss`、`h:mm:ss / h:mm:ss`、`已播放 00:12 / 10:30`；
  - 容忍常见 OCR 混淆（`O→0`、`l/I→1`、全角冒号/斜杠）；
  - 返回 `{ elapsedMs, totalMs } | null`。
- 驱动每 3s 在 `live` 时执行一次；`frozen` 跳过；解析成功则 `anchor.onProgress`，并把 `totalMs` 变化（≥5s）通过新 RPC `desktop.progress` 回写 core 的 `course.total_duration_ms`（用于最近视频列表和兜底）。
- 控制栏不可见（OCR 无时间文本）时累计 `progressMisses`，15s 后 confidence 降级并打日志。

### 4.3 ASR 分片对齐

- `AsrContext` 增加 `rate`，驱动每 tick 传入 `anchor.getRate()`。
- `handlePcm` 改为“以到达时的锚点为准”：

```ts
const endMs = this.latestAnchorMs;
const startMs = Math.max(0, Math.round(endMs - durationMs * rate));
```

不再用 `chunkStartMs += 音频时长` 累加，从根上消除累计误差；静音分片不推进任何时间。保留一个兜底：若连续 2 个分片期间 `latestAnchorMs` 没有变化（锚点失效），退回 `chunkStartMs + durationMs*rate` 并打日志。

### 4.4 精度边界（拿不到播放器内部状态时）

| 观测条件 | 倍速估计 | 进度/剩余误差 | 说明 |
| --- | --- | --- | --- |
| 时间读数 OCR，两次观测间隔 ≥8s | 单次 ±0.125；连续两次候选一致后吸附标准档位 | 单次读数 ±1s；外推 10s 约 ±0.3s | 主路径 |
| 片尾画面识别 | 不估计倍速 | 只能给出“已结束”，remaining=0 | 读数不可用时兜底 |
| 仅字幕 cue 重锚 | 不估计倍速（沿用上次值） | 两条 cue 之间 ≈ cue 间隔 × 速率误差 | 有字幕、无进度栏 |
| 两者都没有 | 保持 rate=1 | 不可界定的线性漂移 | `low` 置信度 + 日志，明确不承诺精度 |

ASR 分段边界：改为锚点直接赋值后，残差 = 进度读数间隔 × 速率误差 + 音频分片端点误差，典型 ≤0.5s，3x + 30s 观测间隔最坏约 1.5s；相比当前随播放时长无界累积是结构性改善。

## 5. 三处共用时间基准的相互影响

| 消费方 | 旧行为（倍速下） | 修复后 |
| --- | --- | --- |
| 字幕 OCR 对齐 | 每次命中 cue 重锚，但 cue 间按 1x 外推，OCR 文本对应的时间偏早 | 按 rate 外推 + 进度读数重锚，cue 命中仍然是最高优先级 |
| 截帧/课件 | `captureFrame(timeMs=anchor.ms)` 低估，课件页时间越播越偏 | 与视频进度一致；PPT 页顺序不变，跳回原片的时间正确 |
| ASR 分片 | `chunkStartMs + 墙钟音频时长`，2x 下视频跨度少一半，分段挤压 | 用到达时锚点作为 end，`duration*rate` 作为跨度 |
| 下游 P2/KP | 知识点 `startMs/endMs`、对话引用 `[mm:ss]` 全部偏早 | 三处同源后一并校正 |

因此本次把「速率」放进 `TimeAnchor` 单一实现，而不是分别在字幕/截帧/ASR 各自修补。

## 6. 接口与数据结构

### 6.1 共享契约（`packages/shared/src/index.js`）

```js
DESKTOP_RECENT: 'desktop.recent',
DESKTOP_PROGRESS: 'desktop.progress'
```

两者都加入 `DESKTOP_ONLY`。

### 6.2 core

- `p1.recentDesktopCourses(limit = 10)`：返回
  ```js
  { ok: true, courses: [{ id, title, lastSeenAt, totalDurationMs, sessions, segments, chars, kps, slides, hasDir }] }
  ```
  数据取自 `course`（platform=`bilibili_desktop`，按 `last_seen_at DESC LIMIT ?`）+ 现有 `transcriptStats / listKnowledgePoints / listSlides / session` 统计。
- `p1.desktopProgress({ courseId, totalMs })`：校验课程存在后更新课程总时长（只增不减），返回 `{ ok, totalDurationMs }`。
- `p1.subtitleReport` 增加 3.4 的迟到 ASR 分支。
- `store.mjs` 新增：
  - `q.recentDesktopCourses`（prepared statement）；
  - `recentDesktopCourses(limit)`；
  - `setCourseDuration(courseId, totalMs)`（只增不减，复用 `upsertCourse` 的“时长只增”语义）。
- `index.mjs` 注册 `DESKTOP_RECENT`、`DESKTOP_PROGRESS`；`KP_REBUILD` 支持 `{ sync: true }` 时 `await p2.runNow(courseId)`（增量，不重复消耗已处理块），用于 quick generate 前把尾段知识点补齐。

### 6.3 桌面主进程

- 驱动状态扩展：
  ```ts
  progress: { atMs, elapsedMs, totalMs, fraction, rate, source: 'time-ocr' | 'bar' | null } | null
  nearEnd: { firedAt, remainingMs } | null
  ```
- 驱动回调 `onNearEnd(cb)`，主进程注册后弹通知。
- `quickGenerate(courseId)`（主进程内部）：
  1. 已有任务在跑 → 返回 `busy`；
  2. 若该课程正在采集 → `asrService.flushAndDrain(5000)`；
  3. `kp.rebuild { courseId, sync: true }`（超时 120s，失败不阻断后续）；
  4. `p3.buildSlides { courseId }`；
  5. `p4.packBuild { courseId, kinds: ['notes'], force: false }`；
  6. 统一 job 状态 `kind: 'both'`，文案分阶段更新；完成后弹出「打开工作台 / 打开资料文件夹」两个入口。
- IPC：`cc:desktop.recent`（带 5s 缓存，返回 core 数据 + 每门课 `productsStatus` 的 deck/pack 摘要）、`cc:products.quick`。
- 通知：`new Notification({ title, body })`，`click` → `quickGenerate` + `showWorkbench()`。

### 6.4 渲染层

- `env.d.ts`：补 `desktopRecent`、`quickGenerate`、`NearEndEvent`、`RecentCourse` 类型；`PetJob.kind` 扩为 `'deck' | 'pack' | 'both'`。
- `achievements.tsx`：
  - 新组件 `RecentVideosCard`（最近 10 个视频）；
  - 课程库行新增「生成资料」按钮（复用 `window.cc.quickGenerate`）；
  - 生成中状态复用 `snapshot.pet.job`，按 `courseId` 匹配行级 busy；
  - 失败原因沿用 `buildReason`。
- `styles/app.css`：新增最近视频卡片与行内按钮样式，沿用现有 `card / product-row / lib-dot` 视觉变量。

## 7. 文件级改动清单

新增：

- `apps/desktop/src/main/desktop-client/player-progress-ocr.ts`
- `apps/desktop/src/main/desktop-client/player-time-parse.ts`
- `tools/desktop/time-anchor.test.cjs`
- `tools/desktop/progress-ocr.test.cjs`
- `tools/desktop/core-recent.test.mjs`
- `docs/bili-desktop-video-end/spec.md`（本文件）
- `docs/bili-desktop-video-end/tasks.md`

修改：

- `apps/desktop/src/main/desktop-client/time-anchor.ts`
- `apps/desktop/src/main/desktop-client/driver.ts`
- `apps/desktop/src/main/desktop-client/asr-service.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/preload/index.ts`
- `apps/desktop/src/renderer/src/achievements.tsx`
- `apps/desktop/src/renderer/src/env.d.ts`
- `apps/desktop/src/renderer/src/styles/app.css`
- `apps/desktop/package.json`（0.4.2 → 0.4.3）
- `packages/shared/src/index.js`
- `services/core/src/index.mjs`
- `services/core/src/p1.mjs`
- `services/core/src/store.mjs`
- `tools/asr/asr-audio.test.cjs`（补 `videoSpan` 断言）
- `tools/p1/test-e2e.mjs`（补 `desktop.recent` 与切课后补生成断言）

## 8. 验证计划

### 8.1 自动化

- `time-anchor.test.cjs`：2x 积分、进度重锚、暂停冻结、seek 后不污染速率、cue 命中优先级、无观测降级不回退 rate。
- `progress-ocr.test.cjs`：时间文本解析、OCR 混淆字符、非法文本、小时级时长。
- `asr-audio.test.cjs`：`rate=1/1.5/2` 时 `videoSpan = duration*rate`。
- `tools/p1/test-e2e.mjs`：连续 `desktop.session.start` 12 个标题 → `desktop.recent` 只返回 10 条且顺序正确；切课后旧课程 transcript/slide 仍可查；模拟 ASR 迟到上报带 `courseId` 能入库。

### 8.2 真机（我执行数据/抓帧类）

- 用真实 B 站客户端播放有字幕视频，1x 与 2x 各跑 60s，记录 `desktop.status` 的 `progress.rate / total / remaining`，与播放器显示对照；
- 抓取控制栏截图，验证 `parsePlayerTime` 在真实字号/遮挡下的命中率；失败样本落到 `work/verify/desktop-progress/`；
- 无字幕视频开 ASR + 2x，播 60s，比较同一句话的视频时间与 ASR `startMs/endMs`；
- 切下一个视频，确认上一个视频的 ASR 尾段落在旧 `courseId`（查 DB）。
- 若本机未打开客户端，则先完成自测帧与合成样本验证，并在交付说明中标注“真机项待用户手测”。

### 8.3 用户手测清单（5 步）

1. 打开 B 站客户端视频，开启「B 站客户端采集」，切 2x；工作台状态应显示倍速约 2.0、总时长和剩余时间，字幕/知识点时间与画面一致。
2. 播到剩余约 1 分钟：出现「视频快结束了」系统通知；点击后自动生成 PPT + 结构化笔记，并收到完成通知。
3. 这次不点通知，等自动跳到下一个视频：打开工作台「学习成果 → 最近视频」，第一个应是上一个视频；点「生成资料」能成功生成并打开。
4. 换一个无字幕视频，开启 ASR + 2x 播 1 分钟：检查知识点的视频时间与画面对应（目标误差 ≤2s）；切走后上一个视频的 ASR 尾段仍在。
5. 暂停、拖动进度条到中间再播放：剩余时间与倍速不跳错，3 秒内重新校准；托盘「最近课程」能看到并打开该视频产物。

## 9. 打包

- 版本：`0.4.3 → 0.4.4`（0.4.3 已被桌宠气泡任务占用）。
- 命令：`npm run build` → `npm run package:win`。
- 产物：`release/out/学蛙-0.4.3-setup.exe`，记录大小与 SHA256。
- 明确：安装包内仍不含 ASR 模型（模型走 `userData` 首次下载/可配置）。

## 10. 风险与取舍

- 控制栏自动隐藏是主信号的硬约束；隐藏时退化为“无提醒、可补生成”，不做虚假精度承诺。
- 进度条像素比例依赖主题色，若 B 站改配色需要更新阈值；用时间读数 OCR 为主可降低影响。
- 切课时最多等 5s 给 ASR 收尾，会短暂暂停采集；换来尾段不丢与时间正确。
- quick generate 会依次跑 KP 增量、PPT、笔记，任一失败返回部分成功结果，不覆盖已生成产物。
- 通知点击直接生成是“一键”的代价：误触会消耗模型调用；生成本身幂等/可复用，重复点击不会重复计费（已有签名复用）。
