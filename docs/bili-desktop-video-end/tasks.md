# 任务清单：换视频留存 + 倍速时间基准（v0.4.3）

> 依赖顺序：T1→T2→T3→T4→T5→T6→T7→T8→T9→T10→T11。T6 可与 T3/T4 并行编码，但联调需 T3 完成。

## T1 共享契约与 core 基础查询

- 文件：`packages/shared/src/index.js`、`services/core/src/store.mjs`、`services/core/src/index.mjs`
- 内容：
  - 新增 `DESKTOP_RECENT: 'desktop.recent'`、`DESKTOP_PROGRESS: 'desktop.progress'`，加入 `DESKTOP_ONLY`。
  - `store.mjs` 新增 prepared statement `q.recentDesktopCourses`（`platform='bilibili_desktop'`，`ORDER BY last_seen_at DESC LIMIT ?`）、`recentDesktopCourses(limit)`、`setCourseDuration(courseId,totalMs)`（只增不减）。
  - `index.mjs` 注册两个方法并分发：
    - `desktop.recent` → `p1.recentDesktopCourses(params.limit)`；
    - `desktop.progress` → `p1.desktopProgress(params)`。
- 完成标准：Node 直连 core 调用 `desktop.recent` 返回 `{ ok:true, courses:[...] }`；课程不足 10 条时返回实际条数。
- 验证：`node tools/p1/test-e2e.mjs` 新增断言通过。

## T2 p1：最近课程聚合 + 进度回写 + ASR 迟到分片

- 文件：`services/core/src/p1.mjs`
- 内容：
  - `recentDesktopCourses(limit=10)`：返回 `{id,title,lastSeenAt,totalDurationMs,sessions,segments,chars,kps,slides,hasDir}`；`hasDir` 用 `library.mjs` 同款目录规则或简化为课程产物目录存在性，缺目录不剔除。
  - `desktopProgress({courseId,totalMs})`：课程不存在返回 `NO_COURSE`；调用 `store.setCourseDuration`。
  - `subtitleReport`：仅当 `payload.source==='asr' && payload.courseId` 且课程存在时，允许在 `state.session` 为空时按该 courseId 入库（`sessionId = null`），不改 `state.course/state.subtitle`；其他来源保持原有 `not-allowed` 逻辑。
- 完成标准：
  - 切课/停会后，带 `courseId` 的 ASR 分片仍写入旧 course；
  - 浏览器扩展不带 `courseId` 的上报行为不变。
- 验证：`tools/p1/test-e2e.mjs` 模拟停会后迟到上报，查 transcript 计数 +1。

## T3 TimeAnchor 速率模型

- 文件：`apps/desktop/src/main/desktop-client/time-anchor.ts`
- 内容：按 spec §4.1 实现 `rate / rateSource / totalMs / playing / lastProgress`；`onProgress / getRate / getTotalMs / remainingMs`；`msAt` 乘 rate 并截断 total；`onMatch/onNoMatch/reset/setPlaying` 适配；confidence 增加 `medium`。
- 完成标准：2x 下 10s 墙钟推进 ≈20s 视频时间；暂停不推进；seek 后重锚且速率不被污染；无观测时 rate 不回落 1。
- 验证：`tools/desktop/time-anchor.test.cjs` 全绿（esbuild 打包 TS 后运行，沿用 `tools/asr/asr-audio.test.cjs` 的打包方式）。

## T4 控制栏时间读数 OCR

- 文件：新增 `apps/desktop/src/main/desktop-client/player-progress-ocr.ts`
- 内容：
  - 裁剪底部控制栏右侧窄带，复用 `recognizeImage` + `cropBitmap`，单次串行。
  - 导出纯函数 `parsePlayerTime(text)`：支持 `mm:ss`、`h:mm:ss`、`已播放 … / …`，容忍 `O/0`、`l/1`、全角标点。
  - 返回 `{ ok, elapsedMs, totalMs, text, ms, reason? }`。
- 完成标准：真实截图样本解析成功率可量化；非法文本返回 null 不抛错。
- 验证：`tools/desktop/progress-ocr.test.cjs`；真机截图样本放 `work/verify/desktop-progress/`。

## T5 驱动接入进度与结束提醒

- 文件：`apps/desktop/src/main/desktop-client/driver.ts`
- 内容：
  - 每 3s（仅 `live`）跑 T4；成功则 `anchor.onProgress`，失败累计 miss。
  - 总时长变化 ≥5s 时调用 `desktop.progress` 回写。
  - 计算 `lead = clamp(total*0.12, 30s, 120s)`；`remaining <= lead && remaining > 5s` 且本会话未触发 → 回调 `onNearEnd({courseId,title,remainingMs,totalMs,rate,source})`，置 `nearEnd.firedAt`；换课后重置。
  - `status()` 增加 `progress`、`nearEnd` 字段。
  - `stopSession` 清空 courseId 前 `await asrService.flushAndDrain({timeoutMs:5000})`。
  - `asrCtx` 增加 `rate: anchor.getRate()`。
- 完成标准：2x 真机/自测中 status 能看到 rate≈2、total、remaining；提醒每会话只触发一次；切课不重复弹。
- 验证：真机 1x/2x 各 60s；日志 `capture` 中记录 rate/near-end。

## T6 ASR 分片按锚点对齐 + 收尾 API

- 文件：`apps/desktop/src/main/desktop-client/asr-service.ts`
- 内容：
  - `AsrContext` 增加 `rate`。
  - `handlePcm`：`endMs = latestAnchorMs`，`startMs = max(0, round(endMs - durationMs*rate))`；去掉 `chunkStartMs` 累加；静音分片不推进；连续 2 片锚点不变时退回累加并打日志。
  - `transcribe` 上报 payload 增加 `courseId`。
  - 新增 `flushAndDrain({timeoutMs})`：发 flush → 等待 `queue` 清空且 `processing=false`，超时返回 `{ ok, dropped }`。
- 完成标准：2x 下同一句话的 `startMs/endMs` 与视频时间误差 ≤1s（真机抽查）；切课后尾段落在旧 course。
- 验证：`tools/asr/asr-audio.test.cjs` 增加 `videoSpan` 断言；真机 DB 抽查。

## T7 主进程：一键生成、通知、最近课程 IPC

- 文件：`apps/desktop/src/main/index.ts`
- 内容：
  - `quickGenerate(courseId)`：busy 检查 → 活跃课时 `flushAndDrain` → `kp.rebuild {sync:true}`（120s 超时，失败继续）→ `p3.buildSlides` → `p4.packBuild {kinds:['notes']}`；job `kind:'both'`，阶段文案；结果通知。
  - 注册 `driver.onNearEnd`：系统通知，点击 → `quickGenerate` + `showWorkbench()`。
  - IPC `cc:desktop.recent`（5s 缓存；core 数据 + 逐课 `p3.deckStatus/p4.packStatus` 摘要）、`cc:products.quick`。
  - `snapshot()` 暴露 driver 新增的 `progress/nearEnd`（已在 `capture.desktop` 内）。
- 完成标准：通知点击能生成 PPT 与笔记；生成结果可在工作台看到；最近课程 IPC 返回 10 条含产物状态。
- 验证：真机通知点击；`curl` 式 Node 调 IPC 不可用，改用渲染层手测 + 主进程日志。

## T8 预加载

- 文件：`apps/desktop/src/preload/index.ts`
- 内容：增加 `desktopRecent()`、`quickGenerate(courseId)`。
- 完成标准：渲染层可直接调用两个新 IPC。
- 说明：按最终决定不增加托盘「最近课程」入口。

## T9 工作台 UI：最近视频卡 + 课程库生成按钮

- 文件：`apps/desktop/src/renderer/src/achievements.tsx`、`env.d.ts`、`styles/app.css`
- 内容：
  - `RecentVideosCard`：标题、最近时间、时长、字幕/知识点/课件计数、产物状态；按钮「生成资料 / 打开笔记 / 打开 PPT / 打开文件夹」；行级 busy 用 `snapshot.pet.job` + courseId。
  - 课程库行增加「生成资料」按钮（`quickGenerate(group.targetCourseId)`），不再要求先切课。
  - 失败文案复用 `buildReason`；生成中显示阶段文案。
  - `PetJob.kind` 扩为 `'deck'|'pack'|'both'`。
- 完成标准：切到新视频后，旧视频仍在最近视频卡第一位且可生成；生成中按钮禁用、完成后状态刷新。
- 验证：用户手测清单第 3 步；我用真实 core 数据核对卡片字段。

## T10 自动化测试补齐

- 文件：`tools/desktop/time-anchor.test.cjs`、`tools/desktop/progress-ocr.test.cjs`、`tools/asr/asr-audio.test.cjs`、`tools/p1/test-e2e.mjs`
- 内容：按 spec §8.1 全部用例；测试脚本用 esbuild 打包 TS（参考现有 asr 测试）。
- 完成标准：全部测试退出码 0；输出摘要写入交付说明。

## T11 真机验证

- 内容：
  - 打开真实 B 站客户端（若可用），按 spec §8.2 执行：1x/2x 速率与剩余时间、控制栏 OCR 命中率、ASR 2x 对齐、切课尾段归属、通知触发与一键生成。
  - 抓帧/截图落 `work/verify/desktop-progress/`；DB 抽查结果记录日志。
  - 若客户端不可用：完成合成样本验证并在交付说明标注“真机项待用户手测”。
- 完成标准：数据/抓帧类结论有日志或截图证据；无未解释的失败。

## T12 版本与打包

- 文件：`apps/desktop/package.json`
- 内容：版本 `0.4.4`；`npm run build`；`npm run package:win`；确认产物 `release/out/学蛙-0.4.4-setup.exe`，记录大小/SHA256；确认包内无 ASR 模型。
- 完成标准：安装包可启动；版本号显示 0.4.3。
- 验证：安装/启动冒烟（若本机已装旧版，先退出旧进程避免占用 core 17890）。

## 交付物

- 版本 0.4.4 安装包路径与大小/SHA256。
- 自动化测试结果摘要。
- 真机验证证据（截图/日志路径）。
- 5 步手测清单（spec §8.3）。
