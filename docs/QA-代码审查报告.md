# 学蛙（伴学）代码审查报告

> 审查对象：`d:\伴学`（Electron 桌面端 + `cc-core` Node 旁挂服务 + MV3 扩展 + 共享包）
> 审查方式：**只读**代码走查 + 既有运行日志取证。未修改任何代码/数据，未启动或重启应用，未连接 17890 端口，未触发任何模型调用。
> 行号以 2026-11-22 工作区快照为准。
> 结论性质标注：**【确认】**＝代码或日志可直接证实；**【待验证】**＝有明确线索但需要复现/实测才能定性。

---

## 一、结论总览

| ID | 级别 | 主题 | 主要位置 | 性质 |
|---|---|---|---|---|
| A1 | 阻断 | core 无异常兜底，单个 RPC 抛错即进程退出 | `core/src/index.mjs:640-680` | 确认 |
| S1 | 严重 | 每次进课全量重拉字幕，并 supersede 全部知识点（含手写速记） | `p1.mjs:594-640`、`p2.mjs:165-181`、`store.mjs:76-89` | 确认（有日志） |
| S2 | 严重 | 同一课程库混入不同视频（分P/串课） | `p1.mjs:613-621`、`scene.mjs:52-63` | 现象确认 / 根因待验证 |
| S3 | 严重 | 固定配对码 + RPC 无角色授权 | `packages/shared/src/index.js:17`、`index.mjs:271-289` | 确认 |
| S4 | 严重 | 流式对话逐 token 全量广播 + 全量 Markdown 重解析 | `p2.mjs:700-701`、`core-client.ts:487-492`、`main/index.ts:71-110`、`markdown.tsx:122-127` | 确认 |
| S5 | 严重 | 批处理与对话共用一条 LLM 串行链 | `llm.mjs:62-75,221-229` | 确认 |
| S6 | 严重 | 组卷在主线程同步解码全部 PNG | `deck.mjs:314-378,82-111` | 确认 |
| S7 | 严重 | 多语句写入无事务，崩溃留半成品 | `store.mjs:410-470,907-930`、`p2.mjs:165-181` | 确认 |
| M1 | 一般 | 同一会话并发/重新生成无互斥 | `p2.mjs:596-720,627-630,824-838` | 确认 |
| M2 | 一般 | 截帧链路内存峰值与主线程开销 | `capture-runner.ts:64-101`、`hash.js`、`integrity.js`、`png.js` | 确认 |
| M3 | 一般 | 副屏匹配失败时回退 `sources[0]`，可能截错屏 | `capture-runner.ts:88-101` | 确认 |
| M4 | 一般 | 每 2s 全量重写 capture manifest | `pipeline.js:49`、`store.js:50-58,110,120` | 确认 |
| M5 | 一般 | WS 断开不结算 pending 请求 | `core-client.ts:505-548` | 确认 |
| M6 | 一般 | `/health` 无鉴权泄露播放内容与本机路径 | `index.mjs:695-719` | 确认 |
| M7 | 一般 | 知识点上限与 seq 口径不一致 | `p2.mjs:351-353,369-382,400` | 确认 |
| M8 | 一般 | RAG 索引全量重建 & 检索路径内同步执行 | `retrieval.mjs:149-215` | 确认 |
| M9 | 一般 | 扩展重连无退避、每 2s 无差别上报 | `extension/background/index.js`、`extension/content/index.js` | 确认 |
| M10 | 建议 | 版本与 schema 版本三处不一致，健康检查误导 | `db.mjs:10`、`index.mjs:728`、`core-client.ts:300-380` | 确认 |
| M11 | 建议 | 时间/哈希/路径工具函数多处重复实现 | `deck.mjs:34-60`、`pack.mjs:30-60`、`retrieval.mjs:50-63` | 确认 |

统计：**阻断 1 条 / 严重 7 条 / 一般 9 条 / 建议 3 条，共 20 条**（另附 3 条「需验证的怀疑」，不计入结论数）。

---

## 二、阻断

### A1. core 未捕获 handler 异常，单个 RPC 抛错即导致整个服务进程退出【确认】

**位置**
- `services/core/src/index.mjs:640-680`，关键在于第 678-679 行：

```js
const res = await dispatch(ws, msg);
if (res) send(ws, res);
```

  `ws.on('message', async (raw) => { ... })` 内部没有 `try/catch`，全文件也没有 `process.on('unhandledRejection')` / `process.on('uncaughtException')`。
- 可稳定触发的抛错点：`services/core/src/store.mjs:410-470`（`addKnowledgePoint` 先 `INSERT knowledge_point`，再循环插 span；spans 为空直接 throw；重复提交命中 `UNIQUE(course_id, content_hash)` 抛错），对应入口 `services/core/src/index.mjs:424-452`（`KP_ADD_MANUAL` 速记）。

**触发条件**
- 用户对同一段文字再次点击「速记」（`contentHash = sha256(courseId|manual|atMs|text)` 相同）；
- 或任意 handler 内出现 SQLite 约束错误、磁盘写入失败、JSON 解析之外的类型错误。

**影响**
- Node 20+ 对未处理的 Promise rejection 默认终止进程。core 退出后：桌面端所有 RPC 失败、扩展断线、正在进行的截帧/字幕/组卷全部中断。
- 桌面端会自动重启 core，用户侧表现为「随机断连、状态丢失、同一操作偶发无效」，且日志中只有一条未捕获异常，极难定位。

**建议改法**
1. `ws.on('message')` 内用 `try/catch` 包住 `dispatch`，catch 中 `send(ws, makeError(msg.id, 'INTERNAL', err.message))` 并 `log('rpc', ...)`，不要让异常冒泡到事件循环。
2. 在 `index.mjs` 启动处注册 `process.on('unhandledRejection')` 与 `process.on('uncaughtException')`：至少记录日志并保持进程存活；若判定不可恢复，则走优雅关闭（关闭 `wss`、`removeEndpoint()`、`db.close()`）后以非 0 退出，交给桌面端重启。
3. `KP_ADD_MANUAL` 对 `UNIQUE` 冲突改为幂等成功（先 `SELECT ... WHERE content_hash=?`，命中直接返回既有 kpId），把「用户重复点」从异常路径变成正常路径。

---

## 三、严重

### S1. 每次进课全量重拉字幕，并把手写知识点一起置为过期【确认（有日志）】

**位置**
- `services/core/src/p1.mjs:36-50`：`state.subtitle = { pulled: false }` 只存在内存，进程重启/会话重进即丢。
- `services/core/src/p1.mjs:594-640`：`onSubtitles` 收到字幕即进入重拉流程，无「内容是否变化」判断。
- `services/core/src/p2.mjs:165-181`：`ingestSubtitles` 依次执行 `replaceTranscriptRange` → `supersedeKnowledgePoints` → `addTranscriptSegments`。
- `services/core/src/store.mjs:76-80`（`delTranscriptRange` 无条件删 `official_sub`/`ai_sub`）、`store.mjs:86-89`：

```sql
UPDATE knowledge_point SET state = 'superseded', updated_at = ?
WHERE course_id = ? AND state = 'active' AND start_ms <= ? AND end_ms >= ?
```

  没有 `origin` 过滤，`manual` 速记同样被置过期。

**触发条件**
- 重新打开/刷新同一 B 站课程页面（扩展重拉字幕并上报）；或 core 重启后重新进课。

**影响**
- 旧字幕被删、覆盖区间内所有 active 知识点被 superseded，随后 `p2.run()` 重新调用 LLM 生成新知识点（按 `MAX_KP_PER_COURSE` 与分段规模，单课约 30 次请求）。
- 直接后果：API 额度浪费、知识点 id 频繁变化导致聊天引用/收藏/资料包签名失效、`seq` 持续膨胀。
- 日志证据（`%LOCALAPPDATA%\CourseCompanion\logs\core.log`）：

```
2026-11-22T07:47:38.183Z [subtitle] 字幕重拉，旧知识点置为过期 {"courseId":19,"replaced":1619,"superseded":27}
```

  同日 `courseId=1` 发生 10 次重拉、`courseId=19` 发生 4 次，07:47:43 起连续生成 kpId 375+。

**建议改法**
1. 持久化字幕版本：在 `course` 表或 `index_state` 增加 `subtitle_rev`（字幕首尾时间+条数+内容 hash），`onSubtitles` 先比对，一致直接 `return`，不发任何写操作。
2. `supersedeKps` 增加 `AND origin <> 'manual'`，手写速记永不被自动过期。
3. `ingestSubtitles` 三步包进一个事务（见 S7），避免「删了旧字幕但新字幕写失败」。

---

### S2. 同一课程库混入不同视频（分P / 串课）【现象确认，根因待验证】

**位置**
- `services/core/src/p1.mjs:613-621`：字幕上报只做 `payload.bvid` 与 `state.course.url` 中 BV 的对账；**bvid 缺失即放行**，且不校验 `cid`/`p`。
- `services/core/src/scene.mjs:52-63`：`normalizeUrl` 提取 BV/av 后拼 `${origin}/video/${bv}`，**丢弃 `?p=`**；`fingerprintOf = sha256(platform|normalized_url|title)`。
- 结果：同一 BV 的不同分P（或同 BV 下换标题）落到同一个 `course_id`。

**触发条件**
- 同一 BV 的多个分P 连续观看；
- 页面结构变化导致上报 payload 缺 `bvid`（番剧/课程页/iframe 播放器）；
- 标题发生变化导致 fingerprint 复用或新建异常。

**影响**
- 不同视频的字幕、知识点、课件页写入同一 `course_id`，检索与问答互相串内容。
- 日志证据：`courseId=23` 在 13:24 生成「氢弹/戴森球」相关 KP，13:43 又生成「小米 SU7 电池泄压阀倒置设计」KP。

**建议改法**
1. `normalizeUrl` 保留 `p`（`${origin}/video/${bv}?p=${p}`），并把 `cid`/`p` 纳入 `fingerprintOf`。
2. `onSubtitles` 在缺 `bvid` 时**拒绝并记 warn**，不要放行（宁可丢一次上报，也不要污染已有课程）。
3. 上报协议强制携带 `bvid`/`p`/`cid`；store 侧在 `course` 上记录 `current_part`，检测到切P时新建 course 或标注字幕区间边界。

---

### S3. 固定配对码 + RPC 分发无角色授权【确认】

**位置**
- `packages/shared/src/index.js:17`：`export const PAIRING_CODE = 'cc-dev-2026';`（构建期常量，所有安装相同）。
- `services/core/src/index.mjs:271-289`：桌面端校验 `safeEqual(token, runtimeToken)`；扩展分支只校验 `^chrome-extension:\/\/[a-p]{32}$` + 可选 id 白名单 + 固定配对码。
- `services/core/src/index.mjs` 全文：`dispatch` 不读取 `ws.ccRole`，任何已连接端可调用全部 `METHODS`。

**触发条件**
- 本机任意网页（配合 M6 的无 Origin 校验）、其他扩展、或本地脚本知道固定配对码后连接 `127.0.0.1:17890`。

**影响**
- 本机横向越权：读取全部课程/字幕/对话、触发 LLM（消耗 API 额度）、写入/删除数据、触发组卷与资料包导出。

**建议改法**
1. 扩展首次连接走一次性配对：桌面端弹窗确认后下发 per-install token 并持久化（替换固定码）。
2. `dispatch` 前按 role 做方法白名单：extension 仅允许 `P1_*` 上报类；`P2_CHAT_*`、`DECK_*`、`PACK_*`、`KP_ADD_MANUAL` 仅 desktop。
3. 拔掉 `PAIRING_CODE` 常量，改为启动时随机生成并写入 `endpoint.json`（仅桌面端读）。

---

### S4. 流式对话逐 token 全量广播 + 全量 Markdown 重解析【确认】

**位置**
- `services/core/src/p2.mjs:700-701`：`onDelta` 每个 token 都发送**累积文本** `text: full`。
- `apps/desktop/src/main/core-client.ts:487-492`：每收到一个 delta 就更新 `state` 并 `emit`。
- `apps/desktop/src/main/index.ts:71-110`：`snapshot()` 每次都包含 `state.chat`、`state.p2`（含全部 kps）等全量，并由 `broadcast` 发给 3 个窗口。
- `apps/desktop/src/renderer/src/markdown.tsx:122-127`：`Markdown` 组件每次渲染都全量解析，无 `memo`/`useMemo`；`chat.tsx` 消息列表同样无 `memo`。

**触发条件**
- 任意一次较长的回答（数千 token）。

**影响**
- 单条回答触发数千次「全量快照 IPC + 全量 Markdown 解析 + 整个消息列表重渲染」；随历史消息增长呈 O(n²) 放大，表现为打字机卡顿、CPU 峰值、风扇噪声。

**建议改法**
1. core 侧 delta 只发增量 `{ delta }`，由渲染端拼接；或按 50-80ms 节流批量发送。
2. `snapshot()` 拆分：聊天流式状态单独走轻量事件（只带 `threadId/messageId/delta`），不要每次带 `state.p2` 的 kps 全量。
3. `Markdown` 用 `memo` + `useMemo(() => parse(text), [text])`；`chat.tsx` 列表项 `memo`，只让最后一条流式消息更新。

---

### S5. 批处理与用户对话共用一条 LLM 串行链【确认】

**位置**
- `services/core/src/llm.mjs:62-75`（`chain`/`enqueue`）、`llm.mjs:221-229`：所有调用（含流式 chat）共用同一条 Promise 链 + 最小请求间隔（`minGap`）。
- 争用方：`p2.mjs` 的 `run()`（批量生成知识点）与 `chatSend`。

**触发条件**
- 字幕重拉/课前批量生成知识点期间用户提问。

**影响**
- 用户提问排在一次约 30 个请求的批处理之后，首字延迟可达数分钟，且 UI 无「排队中」提示（见 M1）。

**建议改法**
1. 拆两条队列：`interactive`（chat）与 `batch`（KP/资料包）；`interactive` 优先，`batch` 仅在交互空闲时取下一个。
2. 或 `batch` 使用独立 limiter（并发 1-2、可配置 minGap），chat 保留自己的节流。
3. `P2_CHAT_SEND` 返回 `queued` 状态，让 UI 展示排队位置。

---

### S6. 组卷在主线程同步解码全部 PNG【确认】

**位置**
- `services/core/src/deck.mjs:314-378`：`buildSlides` 在 `for (const slide of slides)` 内同步调用 `decodePng` / `laplacianVariance` / `contentBox`，循环内无 `await`/`setImmediate`。
- `services/core/src/deck.mjs:82-111`：`decodePng` = `zlib.inflateSync` + 逐字节反滤波，纯同步。

**触发条件**
- 对一节课（数十至上百张截图）点击「组卷」。

**影响**
- core 主线程长时间阻塞：WS 心跳（10s ping）与其他 RPC 全部停顿，可能触发客户端超时/断连；内存峰值随解码帧数上升。

**建议改法**
1. 解码/质量评估放入 `worker_threads` 池（复用 `sharp`/`piscina` 亦可），主线程只做编排。
2. 最低成本改法：循环内每处理 1 张 `await new Promise(r => setImmediate(r))`，让出事件循环并保持心跳。
3. 解码前按文件大小/分辨率预筛，跳过已知废帧；并发限制在 2-4。

---

### S7. 多语句写入无事务，崩溃留下半成品【确认】

**位置**
- `services/core/src/store.mjs:410-470`：`addKnowledgePoint` 先 `INSERT knowledge_point`，再循环 `insSpan`，无事务；spans 为空时直接 throw（此时已插入的 kp 成为孤儿）。
- `services/core/src/store.mjs:907-930`：`addTranscriptSegments` 逐条 INSERT，无事务。
- `services/core/src/p2.mjs:165-181`：`ingestSubtitles` 的三步（删旧字幕 / 置过期 / 插新字幕）无事务。

**触发条件**
- 中途异常：约束冲突、磁盘满、进程被 kill、用户在写入过程中退出。

**影响**
- 出现无 span 的孤儿知识点；字幕只重拉了一半；知识点已 superseded 但新知识点未生成——该时间区间永久无可用知识点，且不会被自动修复。

**建议改法**
1. 在 store 层提供 `withTx(fn)`（`BEGIN` → try → `COMMIT` / catch → `ROLLBACK`），复用 `retrieval.mjs:169-198` 已有的写法。
2. 把上述三处包进 `withTx`；`addKnowledgePoint` 先校验 spans 非空再 INSERT kp。
3. 启动时对孤儿 kp（无 span）做一次清理或补 span。

---

## 四、一般

### M1. 同一会话并发 / 重新生成无互斥【确认】

**位置**
- `services/core/src/p2.mjs:596-720`：`chatSend` 无 per-thread 并发锁。
- `services/core/src/p2.mjs:627-630`：`clearAssistantAfter` 在请求开始前删除后续 assistant 消息。
- `services/core/src/p2.mjs:824-838`：`chatRegenerate` 不 abort 在途请求、不检查并发。

**触发条件**
- 连续点击发送；发送后立即点「重新生成」；流式中切换会话再切回。

**影响**
- 同一 thread 两个 assistant 并发写入，顺序错乱；regenerate 删掉正在流式写入的那条后，旧请求继续落库到已删除位置；token 计费翻倍。

**建议改法**
- 为每个 `threadId` 维护 `inflight` Map：存在在途请求时返回 `BUSY` 或先 abort 再发。
- `chatRegenerate` 先 `abort` 再删除消息。
- 流式落库与收尾更新加 `WHERE request_id = ?` 条件，避免旧请求覆盖新状态。

---

### M2. 截帧链路内存峰值与主线程开销【确认】

**位置**
- `apps/desktop/src/main/capture-runner.ts:64-80`：`cropToBitmap` 调 `getBitmap()` 并逐像素 BGRA→RGBA。
- `apps/desktop/src/main/capture-runner.ts:88-101`：`grabDisplay` 的 `thumbnailSize` 最大取 3840×2160。
- `packages/capture/src/pipeline.js:22`：`pending` 直接持有 bitmap。
- `packages/capture/src/hash.js`：`dhash` 与 `laplacianVariance` 各自 `toGray` 全图拷贝。
- `packages/capture/src/integrity.js`：再算一遍梯度（约 6.7M 次运算/帧）。
- `packages/capture/src/png.js`：同步 deflate。

**触发条件**
- 播放中每个 tick 截帧（`capture-runner.ts:185` 的 `setInterval`）。

**影响**
- 每帧数 MB ~ 数十 MB 临时位图；主线程 CPU 尖峰导致掉帧、发热；长时间运行 GC 压力持续累积。

**建议改法**
1. `thumbnailSize` 降到显示器逻辑分辨率，不要固定 4K。
2. `toGray` 只算一次，`dhash` 与 `laplacianVariance` 共享同一灰度缓冲；`integrity` 采样步长改 2-4。
3. PNG 编码移到 `utilityProcess`/worker；`pending` 只保留缩略图，不保留整帧 bitmap。

---

### M3. 副屏匹配失败时回退 `sources[0]`，可能截错屏【确认】

**位置**
- `apps/desktop/src/main/capture-runner.ts:96-100`：`display_id` 不匹配时回退到 `sources[0]`。

**触发条件**
- 多显示器；显示器编号变化；视频窗口在非主屏。

**影响**
- 截到错误屏幕，质量门把桌面内容误判为废帧或把无关画面入卷。

**建议改法**
- 不匹配时返回 `null` 并跳过该 tick（记一次 warn），不要回退 `sources[0]`。
- 优先用 `source.display_id` 精确匹配，其次用 bounds 交集匹配。

---

### M4. 每 2s 全量重写 capture manifest【确认】

**位置**
- `packages/capture/src/pipeline.js:49`：每个被判 `same` 的帧都调用 `store.touch`。
- `packages/capture/src/store.js:50-58`：`write` 为全量 `JSON.stringify(..., null, 2)` + tmp rename。
- `packages/capture/src/store.js:110`（`touch`）、`store.js:120`（`noteDrop`）。

**触发条件**
- 播放中持续截帧（绝大多数帧被判 same）。

**影响**
- 每 2 秒一次全量 JSON 序列化 + 同步写盘；manifest 随页数增长而变大，SSD 写入放大、主线程 IO 抖动。

**建议改法**
- `touch` 只改内存并标 `dirty`，按 15-30s 或页数变化节流落盘；退出/停止时强制 flush。
- `write` 去掉 pretty 缩进。

---

### M5. WS 断开不结算 pending 请求【确认】

**位置**
- `apps/desktop/src/main/core-client.ts:505-548`：`requestCore` 的 `close` 处理不 reject pending，仅等超时 resolve。

**触发条件**
- core 崩溃/重启；WS 断开。

**影响**
- 每个在途请求要等满超时才返回（数秒~数十秒），UI 长时间转圈；超时返回的空结果可能被上层当作成功处理。

**建议改法**
- `close` 时遍历 pending 并 reject（`DISCONNECTED`）；统一返回 `{ ok: false, code }`。
- 重连后对幂等读请求做一次自动重放。

---

### M6. `/health` 无鉴权泄露播放内容与本机路径【确认】

**位置**
- `services/core/src/index.mjs:695-708`：返回 `latestPage`（URL/标题/进度/videoRect）与 `dbHealth()`。
- `services/core/src/index.mjs:711-719`：兜底文本分支输出 `LOG_FILE` 绝对路径，与第 705 行「不输出路径」的注释自相矛盾。

**触发条件**
- 本机任意进程 `GET http://127.0.0.1:17890/health`。

**影响**
- 正在观看的内容、学习进度、本机用户目录结构外泄；注释与实现不一致会误导后续维护者。

**建议改法**
- `/health` 只返回 `{ ok, version, pid, uptime }`；`latestPage` 移到需要 token 的 RPC。
- 删除 711-719 的路径输出分支。

---

### M7. 知识点上限与 seq 口径不一致【确认】

**位置**
- `services/core/src/p2.mjs:351-353`：`allKps` 为全量，`existing` 只取 `active`。
- `services/core/src/p2.mjs:369-381`：先判 `job_item.state === 'done'` 跳过，再判 `coveredByKp`。
- `services/core/src/p2.mjs:382`：`existing.length + inserted >= MAX_KP_PER_COURSE`（只按 active 计）。
- `services/core/src/p2.mjs:400`：`seq = allKps.length + inserted + 1`（按全量计）。

**触发条件**
- 长期使用后 superseded 知识点累积（S1 会加速这一过程）。

**影响**
- 上限与 seq 口径不一致：seq 跳号、可能提前触顶或阈值失真；`done` 判断优先于 `coveredByKp`，使「已覆盖区间」的跳过逻辑不直观且难验证。

**建议改法**
- 统一口径：上限按 active 计，`seq` 改用 `SELECT COALESCE(MAX(seq),0)+1`。
- 把 `coveredByKp` 与 `done` 合并为单一判定函数，并为重叠/越界/负时长补单测。

---

### M8. RAG 索引全量重建，且在检索路径内同步执行【确认】

**位置**
- `services/core/src/retrieval.mjs:149-200`：`rebuildIndex` 在事务内 `DELETE FROM doc_chunk WHERE course_id = ?`（第 171 行）后全量重插。
- `services/core/src/retrieval.mjs:202-215`：`ensureIndex` 在每次 `search` 前比对签名，不一致即**同步**重建。

**触发条件**
- 每次新增/更新知识点或字幕后（签名变化）的第一次提问。

**影响**
- 长课程（数千字幕段）首次提问额外阻塞数百 ms ~ 秒级；全删全插导致 WAL 膨胀。

**建议改法**
- 改为增量：按 `(course_id, source, ref_id)` upsert，删除已消失的行。
- 重建移到后台空闲任务；签名变化后做 5s 节流再重建。

---

### M9. 扩展重连无退避、内容脚本无差别上报【确认】

**位置**
- `apps/extension/src/background/index.js`：断线后固定 2s 无限重连，无指数退避；鉴权失败（配对码错误/不在白名单）时无任何用户可见提示。
- `apps/extension/src/content/index.js`：`TICK_MS = 2000`，每 2s 上报一次快照，即使播放状态与进度未变化。

**触发条件**
- core 未启动/重启中；页面停留在非播放状态；鉴权配置错误。

**影响**
- 重连风暴与常驻 IPC 唤醒，笔记本耗电；鉴权失败时用户只看到「连不上」，无从排查。

**建议改法**
- 重连改指数退避（2s → 4s → 8s，上限 30s），鉴权失败立即停止重试并在扩展图标上标记。
- 内容脚本仅在 `timeMs/播放状态/标题/分P` 变化超过阈值时上报，或把心跳降到 5-10s。

---

## 五、建议

### M10. 版本与 schema 版本三处不一致，健康检查误导排障【确认】

**位置**
- `services/core/src/db.mjs:10`：`export const SCHEMA_VERSION = 2;`，但迁移实际到 version 5（`db.mjs:363-369`）。
- `services/core/src/index.mjs:728`：`dbHealth()` 同时返回 `schemaVersion`（=2）与 `userVersion`（=5），自相矛盾。
- 版本号现状：core `APP_VERSION = '0.3.0-p2'`（`index.mjs:35`）、desktop `package.json` 0.3.4、extension `manifest` 0.2.15。
- `apps/desktop/src/main/core-client.ts:300-380`：`ensureCore` 的 `httpHealth` 硬编码 17890，接入任何返回 `/health` 的实例，**不校验版本/pid**。

**触发条件**
- 排障时读 `/health`；升级后旧 core 残留仍在监听。

**影响**
- 版本判断失真，可能连到旧实例造成「代码已更新但行为没变」。

**建议改法**
- `SCHEMA_VERSION` 改为 5，并在 migrate 结束时断言 `PRAGMA user_version === SCHEMA_VERSION`。
- 三端版本由构建时单点注入（共享常量或 `package.json` 生成）。
- `ensureCore` 校验 `/health` 的 `version` 与 `pid` 是否与 `endpoint.json` 一致，不一致则拒绝复用。

---

### M11. 时间/哈希/路径工具函数多处重复实现【确认】

**位置**
- `services/core/src/deck.mjs:34-60`、`services/core/src/pack.mjs:30-60`、`services/core/src/retrieval.mjs:50-63`、`services/core/src/subtitle.mjs` 各自实现 `clockOf`/`pad`/`sha256`/`dirNameOf`。

**影响**
- 时间格式与哈希截断长度存在漂移风险（例如 `slice(0,32)` 与完整 hash 混用），修改需多点同步。

**建议改法**
- 抽到 `@cc/shared` 或 `services/core/src/util.mjs`，统一导出 `clockOf(ms)`、`pad2`、`sha256Hex(text, len?)`、`dirNameOf(path)`，逐处替换。

---

## 六、需验证的怀疑（不计入上述结论）

> 以下为有线索但未闭环的问题，建议按给出的验证方式确认后再定性，**不要直接当缺陷修复**。

1. **S2 的根因路径**：`bvid` 缺失即放行（`p1.mjs:613-621`）与 `?p=` 被丢弃（`scene.mjs:52-63`）都能解释串课，但尚未复现确认哪条是主因。
   验证：开两个分P 的同一 BV，观察 `course` 表是否新增行、`transcript_segment` 是否混入另一分P 的文本。
2. **core 重启风暴**：`core-client.ts:300-380` 未见明确的退避与失败上限；若 core 启动即崩（如 A1 触发后），可能出现快速重启循环。
   验证：临时置空 `CC_DATA_DIR` 权限或注入启动失败，观察重启间隔与日志条数（勿在真实数据目录操作，建议用 `CC_BASE_DIR` 指向临时目录）。
3. **seek 采样与截帧窗口竞态**：`index.mjs` 的 `seekSample.armedUntil`（holdMs 2600）与桌面端 tick、质量门叠加，可能漏掉落定帧或多截。
   验证：录制一次 seek 采样，统计每次 seek 的 `capture.check` 放行数与 `slide.report` 到达数的差值。

---

## 七、按投入产出排序的优化清单

> 排序依据：单位改动量带来的稳定性/体验收益。P0 建议本轮修，P1 下一轮，P2 可排期。

| 顺序 | 动作 | 对应条目 | 改动量 | 收益 |
|---|---|---|---|---|
| 1 | `ws.on('message')` 加 try/catch + 进程级异常兜底 | A1 | 极小（~20 行） | 消除「随机整体掉线」这一最高频故障 |
| 2 | `supersedeKps` 排除 `manual`，并为字幕加内容指纹短路 | S1 | 小 | 立即止住知识点被反复清空与额度浪费 |
| 3 | `addKnowledgePoint`/`addTranscriptSegments`/`ingestSubtitles` 包事务 | S7 | 小 | 消除孤儿 KP 与半截字幕 |
| 4 | chat delta 改增量 + Markdown `memo/useMemo` | S4 | 小-中 | 长回答卡顿显著下降 |
| 5 | `dispatch` 按 role 做方法白名单，去掉固定配对码 | S3 | 中 | 关闭本机越权面 |
| 6 | 组卷解码让出事件循环（先 `setImmediate`，后 worker 池） | S6 | 小 → 中 | 避免组卷期间 core 失联 |
| 7 | `requestCore` 在 close 时 reject pending | M5 | 极小 | 断线时 UI 不再长时间转圈 |
| 8 | `/health` 精简为运行状态，删除路径输出 | M6 | 极小 | 消除信息泄露与注释矛盾 |
| 9 | `thumbnailSize` 降级 + 灰度复用 + 采样降频 | M2 | 小-中 | 截帧 CPU/内存明显下降 |
| 10 | `touch` 节流落盘、manifest 去 pretty | M4 | 小 | 减少无谓磁盘写 |
| 11 | `normalizeUrl` 保留 `p`，fingerprint 加 `cid/p` | S2 | 小 | 修掉分P 串课（需先按第六节验证） |
| 12 | LLM 拆 interactive / batch 双队列 | S5 | 中 | 批处理期间提问不再排长队 |
| 13 | RAG 改增量 upsert + 后台重建 | M8 | 中 | 长课程首次提问延迟下降 |
| 14 | KP 上限/seq 口径统一，补边界单测 | M7 | 小 | 防止提前触顶与 seq 跳号 |
| 15 | `SCHEMA_VERSION` 对齐 + `ensureCore` 校验版本/pid | M10 | 小 | 避免连到旧实例 |
| 16 | 扩展重连退避 + 变化才上报 | M9 | 小 | 降耗电、改善鉴权失败可诊断性 |
| 17 | 抽公共 `clockOf/sha256Hex/dirNameOf` | M11 | 中（机械替换） | 降低后续漂移风险 |

---

## 附录：已审查范围

- `services/core/src/`：`index.mjs`、`db.mjs`、`store.mjs`、`p1.mjs`、`p2.mjs`、`llm.mjs`、`retrieval.mjs`、`deck.mjs`、`pack.mjs`、`scene.mjs`、`subtitle.mjs`、`coverage.mjs`
- `apps/desktop/src/main/`：`index.ts`、`core-client.ts`、`capture-runner.ts`、`windows.ts`、`pet-store.ts`、`ocr.ts`、`logger.ts`、`chat-images.ts`
- `apps/desktop/src/renderer/src/`：`use-snapshot.ts`、`chat.tsx`、`markdown.tsx`、`overlay.tsx`
- `packages/capture/src/`：`pipeline.js`、`store.js`、`hash.js`、`png.js`、`integrity.js`
- `packages/shared/src/index.js`
- `apps/extension/src/`：`background/index.js`、`content/index.js`、`manifest.json`
- 取证日志：`%LOCALAPPDATA%\CourseCompanion\logs\core.log`

未审查：UI 样式与动画细节、`docs/` 内既有文档的准确性、第三方依赖的具体实现。
