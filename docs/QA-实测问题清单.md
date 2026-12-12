# 学蛙 0.3.4 真机实测问题清单（第二版）

- 测试对象：`D:\学蛙\course-companion`（安装版 0.3.4，Electron 32 / React 18）
- 测试环境：Windows，真实 Edge（扩展 0.2.15）+ 真实 B 站课程；单显示器 1463×915 DIP，缩放 1.75
- 测试方式：真机操作 + 主进程 Inspector(9229)/渲染进程 CDP(9350) 取证；未做静态代码审查
- 数据位置：`%LOCALAPPDATA%\CourseCompanion\data\cc.db`（含 WAL）、`%LOCALAPPDATA%\CourseCompanion\logs`
- 证据目录：`work/verify/qa-e2e/`
- 说明：本清单为**第二版**，在首版基础上补充了授权抑制、学习成果并发/切页、对话 OCR/上下文开关/并发/超长、Key 失效、网络不可达、core 重启、全屏置顶、同课程跳转不误结束等场景。只记录不修，未发现 P0。

## 结论摘要

| 严重度 | 数量 | 说明 |
| --- | --- | --- |
| P0 阻断 | 0 | 未发现应用起不来或数据丢失 |
| P1 影响使用 | 2 | 退出崩溃残留进程；授权询问第二次卡死 |
| P2 体验 | 8 | 崩溃后会话悬挂、停止生成丢内容、来源标注矛盾、滚动恢复偏差、生成中切页丢进度、错误提示暴露原始 JSON、无字幕对话入口未禁用、非法图片 ID 静默忽略 |

---

## P1 影响使用

### QA-01 退出应用触发主进程未捕获异常，残留 3 个进程

- 严重度：P1
- 复现步骤：
  1. 正常打开工作台，保持 core 与扩展已连接。
  2. 触发应用退出（关闭主窗口 / `app.quit()`）。
  3. 观察桌面弹窗，再打开任务管理器查看 `学蛙.exe`。
- 期望：应用干净退出，主进程、GPU、网络进程全部结束，无错误弹窗。
- 实际：
  - 弹出 Electron 原生错误框：`A JavaScript error occurred in the main process`。
  - 调用栈：`TypeError: Object has been destroyed` → `snapshot()` → `broadcast()` → `process.on('exit')` → `ChildProcess` exit 回调。
  - 退出后残留 3 个 `学蛙.exe`（主进程 / GPU / network），CDP 9350 与 core 17890 已关闭，窗口不可见；只能 `Stop-Process -Force` 清理。
- 证据：
  - `work/verify/qa-e2e/40-quit-residual.png`（错误弹窗 + 任务管理器残留）
  - `work/verify/qa-e2e/41-restart-after-quit.json`（退出后重新启动的现场）
  - `work/verify/qa-e2e/logs/main.log`（末尾 `[core] 终止本地服务` / `本地服务退出`，之后无正常退出日志）
- 是否稳定复现：是（1/1）

### QA-02 同一运行期内第二次弹出“伴学询问”时，全部按钮禁用且显示“开启中…”

- 严重度：P1
- 复现步骤：
  1. 冷启动应用（尚未弹过授权窗）。
  2. 在 Edge 打开课程 A `https://www.bilibili.com/video/BV11w411y79P`，授权窗正常弹出。
  3. 点击“开启伴学”，会话建立、字幕与截帧开始。
  4. 不重启应用，在同一 Edge 标签打开课程 B `https://www.bilibili.com/video/BV1Gk3G6pESk`。
  5. 观察第二次授权窗。
- 期望：第二次询问同样可交互，可“开启伴学 / 暂不 / 本次不再询问 / 关闭”。
- 实际：
  - 授权窗标题与置信度正常（88%），但主按钮文字变为“开启中…”，`disabled=true`。
  - “暂不”“本次不再询问”“×”也全部 `disabled=true`，等待 30 秒以上无恢复。
  - 状态始终 `consent.state=unknown`、`session=null`，即实际没有开启，但界面卡在“开启中”。
  - 只能重启应用恢复；重启后首次弹窗按钮正常。
  - 触发条件不限于“开启伴学”：先点“暂不”后，下一个课程的询问同样会卡在禁用态。
- 证据：
  - `work/verify/qa-e2e/53-second-consent-click.json`（第二次弹窗全部按钮 `disabled: true`）
  - `work/verify/qa-e2e/53-second-consent.png`（“开启中…”禁用态）
  - `work/verify/qa-e2e/logs/main.log`：`2026-11-22T15:01:42.184Z [consent] 弹出独立授权窗`，之后无任何 consent 交互日志
  - 对照：`work/verify/qa-e2e/50-consent-window.png`、`51-consent-dom.json`（重启后首次弹窗按钮均可用）
- 是否稳定复现：是（冷启动首次正常，第二次必现；两次独立复现）

---

## P2 体验

### QA-03 强杀/崩溃后，未结束会话永久悬挂，重启不提示也不收尾

- 严重度：P2
- 复现步骤：
  1. 手动开启伴学会话（课程 23，session 21，`source=manual`）。
  2. 在 `transcript_segment` 已写入 96 段 / 1021 字符时，用任务管理器强杀全部 `学蛙.exe`。
  3. 重新启动应用，读取 `bootstrap()` 与数据库。
- 期望：重启后将上次未收尾会话标记为异常结束（如 `end_reason=crashed`），或在界面提示“上次会话未正常结束，可恢复/结束”。
- 实际：
  - 重启后 `p1.session=null`，界面无任何恢复提示。
  - 数据库中 session 21 仍为 `ended_at=null`、`end_reason=null`，永久保持“进行中”。
  - 已采集数据未丢失：课程 23 字幕仍为 96 段 / 1021 字符，`PRAGMA integrity_check=ok`。
- 证据：
  - `work/verify/qa-e2e/42-crash-before-kill.json`（杀进程前 session 21 与采集量）
  - `work/verify/qa-e2e/43-crash-after-restart.json`（重启后 session 21 仍未结束）
  - `work/verify/qa-e2e/44-session-collect.json`（会话列表、字幕完整性与数据库完整性）
- 是否稳定复现：是（1/1）

### QA-04 停止生成后已产出内容直接丢弃，且没有“已停止”提示

- 严重度：P2
- 复现步骤：
  1. 在对话页发送一个会产生较长回答的问题。
  2. 流式输出过程中点击“停止生成”。
  3. 查看该会话消息列表与界面提示。
- 期望：保留已经生成的回答并标注“已停止”，或至少明确提示“本次回答已丢弃”。
- 实际：assistant 消息完全不落库、界面无“已停止/已中断”占位，用户只能重新生成。
- 证据：
  - `work/verify/qa-e2e/21-chat-controls.json`
  - `work/verify/qa-e2e/26-chat-before-stop.png`
  - `work/verify/qa-e2e/27-chat-stopped.png`
- 是否稳定复现：是（1/1）

### QA-05 回答正文声明“不引用任何来源”，但消息下方仍展示来源 chips

- 严重度：P2
- 复现步骤：
  1. 打开历史会话 thread 34（课程 23，小米 SU7 相关提问）。
  2. 查看第 100 条 assistant 回答正文与其下方来源区域。
- 期望：正文结论与来源展示一致；若未引用来源，不展示来源 chips。
- 实际：正文明确写“不引用任何来源”，但界面仍展示“来源 KP：小米SU7电池泄压阀倒置设计…”等 chips；数据库 `refs_json` 也确实包含该 KP。
- 证据：
  - `work/verify/qa-e2e/20-chat-basic.json`（消息 100 的正文、`refs_json` 与 UI 渲染数据）
  - `work/verify/qa-e2e/21-chat-short-done.png`（来源 chips 截图）
- 是否稳定复现：是（历史数据可重复打开复现）

### QA-06 会话切换往返后，滚动位置恢复偏差约 162px

- 严重度：P2
- 复现步骤：
  1. 打开一个消息较多的会话，滚动到中部。
  2. 切换到另一个会话，再切回原会话。
  3. 对比离开前与恢复后的 `scrollTop`。
- 期望：恢复到离开时的阅读位置（或按“距底部距离”稳定恢复）。
- 实际：恢复位置与离开时相差约 162px，阅读位置发生可见跳动。
- 证据：
  - `work/verify/qa-e2e/10-sidebar-modes.json`（滚动位置记录）
  - `work/verify/qa-e2e/14-sidebar-scroll.png`
- 是否稳定复现：是（1/1，差值 162px）

### QA-07 学习成果生成中切页，返回后“生成中”进度丢失，按钮却恢复可点

- 严重度：P2
- 复现步骤：
  1. 打开课程 19 的“学习成果”页，点击学习资料包的“重新生成”。
  2. 在生成进行中（约 1 秒后）切到“AI 对话”页。
  3. 停留约 4 秒后切回“学习成果”页。
- 期望：返回后仍能看到“生成中”状态与进度，生成完成自动刷新为“已是最新”。
- 实际：
  - 返回后页面不再显示任何“生成中”提示，按钮直接恢复为可点的“重新生成 / 打开”，看起来像没在生成。
  - 此时再次点击会被后端以“结构化笔记上一次生成还没有结束”拦截；该提示只说明“上一次”，与当前操作语义不一致。
  - 后台生成本身未中断，最终 `generatedAt` 正常更新、文件完整（说明只是前端进行中状态丢失，不是生成失败）。
- 证据：
  - `work/verify/qa-e2e/75-products-concurrent-switch.json`（切页前后按钮/文案、最终 generatedAt 与产物大小）
  - `work/verify/qa-e2e/75-pack-generating.png`、`76-pack-after-concurrent.png`
- 是否稳定复现：是（1/1）

### QA-08 模型鉴权/网络失败时，界面直接展示原始英文 JSON 且被截断

- 严重度：P2
- 复现步骤：
  1. 将 core 的 `DEEPSEEK_API_KEY` 置为无效值（测试用 `sk-qa-invalid-000`），或把 `DEEPSEEK_BASE_URL` 指向不可达地址 `http://127.0.0.1:9`。
  2. 在对话页发送任意消息。
- 期望：给出简短可读的中文提示，例如“API Key 无效，请检查配置”，并可展开查看详情。
- 实际：
  - Key 失效：约 3 秒后显示“生成中断：LLM_HTTP_401: {\"error\":{\"message\":\"Authentication Fails, Your api key: ****-000 is invalid (request_id: ...”，原始 JSON 与 request_id 直接铺在界面上且被截断。
  - 网络不可达：显示“生成中断：fetch failed”，普通用户无法据此判断是断网还是配置错误。
  - 两种情况下应用本身稳定，未崩溃，可继续操作。
- 证据：
  - `work/verify/qa-e2e/logs/core.log` 第 4501–4502 行：`LLM_HTTP_401 ... Authentication Fails ... invalid`，随后 `[chat] 对话失败 ... "code":"LLM_FAILED"`
  - `work/verify/qa-e2e/logs/core.log` 第 4514–4517 行：`fetch failed` 连续重试 3 次（约 6 秒）后 `[chat] 对话失败`
  - `work/verify/qa-e2e/83-key-invalid-ui.json`（网络不可达期间“停止生成”状态与页面文本采集；错误行随后出现）
- 是否稳定复现：是（Key 失效与地址不可达各 1/1）

### QA-09 无字幕课程的对话入口未禁用，输入并发送后才报“暂不可用”

- 严重度：P2
- 复现步骤：
  1. 让 Edge 打开一门没有可用字幕的课程（本次为自动播放跳到的 `BV1Dw411w7P5`）。
  2. 进入“AI 对话”页，输入任意问题并点击发送。
- 期望：进入该课程时即禁用输入并说明原因，或允许不依赖课程资料的普通对话。
- 实际：
  - 输入框与“发送”按钮保持可用，发送后才出现常驻错误行：“该课程没有可用字幕，已降级为只截课件；知识点与对话暂不可用。”
  - 错误行会一直停留在对话页，切换会话后仍可见，容易被误认为当前会话出错。
  - 降级本身生效：该课程不生成知识点、不提供课程上下文对话（符合设计）。
- 证据：
  - `work/verify/qa-e2e/logs/main.log`：`[ipc] AI 对话 {"ok":false,"threadId":null,"code":"NO_SUBTITLE"}`
  - 界面原文：“该课程没有可用字幕，已降级为只截课件；知识点与对话暂不可用。”
  - 对照：无字幕课程 `BV1Dw411w7P5` 自动播放后仍能建立课程上下文（对话页显示“课程上下文：算法讲解062…”），但知识点为 0，符合“只截课件”的降级设计（`logs/core.log` `[ipc] AI 对话 ... NO_SUBTITLE`）
- 是否稳定复现：是（1/1）

### QA-10 传入不存在的图片 ID 时被静默忽略，用户看不到任何提示

- 严重度：P2
- 复现步骤：
  1. 调用对话发送接口，`images` 传入一个不存在的 ID（如 `99999999`），消息正文正常。
  2. 观察发送结果与消息气泡。
- 期望：返回明确错误（图片不存在/已失效），或提示“图片已被忽略”。
- 实际：`ok=true`，消息正常发送，但图片被静默丢弃，界面与返回值均无提示；用户会以为图片已随消息发送。
- 证据：
  - `work/verify/qa-e2e/80-chat-suite.json`（`steps.invalid.badImage = {ok:true, images:[]}`）
  - 对照：`steps.invalid.badThread` 正确返回 `NO_THREAD`；空消息/纯空白正确返回 `EMPTY`
- 是否稳定复现：是（1/1）

---

## 已通过清单

### 生命周期

- 冷启动正常：0.3.4 启动后 `coreConnected=true`，`clients.desktop=1`、`clients.extension=1`，扩展 0.2.15 / Edge（`43-crash-after-restart.json`）。
- 单实例：应用运行中再次启动，`学蛙.exe` 进程数保持 5 个，不产生新窗口（`34-lifecycle-before.json`、`41-restart-after-quit.json`）。
- 重启后设置与数据保持：会话栏宽度 406 / 模式 `expanded`、皮肤 `frog`、禁言 `false`、桌宠位置、历史会话/字幕/知识点均保持（`41-restart-after-quit.json`）。
- 重启后 core 自动重连、扩展自动重连，17890 正常监听。
- core 子进程被强杀后，主进程约 7 秒内自动重启 core 并重新鉴权，`coreConnected` 恢复，随后对话可用（`81-core-restart-recovery.json`、`logs/main.log` 中新 `[auth] role=desktop`）。
- 覆盖安装（同版本覆盖安装目录）**未执行**：系统安全策略拒绝在未获明确授权时递归覆盖生产安装目录，需用户明确同意后再做。

### 桌宠

- 四方向拖拽与四边吸附正常：右下吸附坐标 `(1244,596)`，左上吸附 `(0,0)`（`30-pet-drag.json`、`31-pet-snap-bottomright.png`、`32-pet-snap-topleft.png`）。
- 展开/收起锚点正确：右下展开后宠物屏幕坐标不变 `(1288,722)`，收起恢复 `(1244,585)`（`31-pet-anchor-settings.json`、`33-pet-expanded.png`、`34-pet-collapsed.png`、`35-pet-expanded-bottomright.png`）。
- 禁言与皮肤切换生效并持久化（`36-pet-muted-skin.png`、`41-restart-after-quit.json`）。
- 右键菜单可弹出且菜单项完整可见（`32-pet-menu-items.json`、`33-pet-menu-keyboard.json`）。
  - 受限说明：菜单为 Views 菜单，非 `#32768` HWND，UIA 无法枚举菜单项，键盘导航也无法选中；菜单项行为改用等价 IPC 验证。
- 全屏视频下置顶：Edge 按 F11 进入全屏（窗口矩形 0,0,1463,914）后，桌宠窗口仍 `isAlwaysOnTop=true`、`isVisible=true`，退出全屏后保持原位置（`84-fullscreen-topmost.json`）。
- 托盘图标点击**未覆盖**：Views 托盘菜单无法通过 UIA 枚举，自动化点击不可靠，需人工点按确认。

### 会话

- 自动识别正确：课程页 `candidate=true`，置信度 0.79 / 0.88，命中信号与理由正确（`50-consent-window.png`、`51-consent-dom.json`、`52-consent-allow.json`）。
- 授权三选项完整展示：`开启伴学 / 暂不 / 本次不再询问`，含置信度、命中信号与说明文案（`51-consent-dom.json`）。
- “开启伴学”可建立 `source=auto` 会话（session 22，课程 19），字幕与截帧立即开始（`52-consent-allow.json`）。
- “暂不”生效：`consent=denied/session_dismiss`，不建立会话、`capture.active=false`，授权窗关闭（`54-consent-deny-once.json`）。
- 离开页面自动收尾：从课程页跳到 B 站首页后，session 22 `end_reason=course_changed`，字幕 1619 段 / 19093 字符已落库（`44-session-collect.json`、`logs/main.log` `[scene] 结束会话 sessionId:22 reason:course_changed`）。
- 手动开启 / 结束：session 19、20 均为 `source=manual`，结束后 `end_reason=user_manual`（`44-session-collect.json`）。
- 崩溃后数据完整：课程 23 字幕 96 段 / 1021 字符，数据库 `integrity_check=ok`（`42-crash-before-kill.json`、`44-session-collect.json`）。
- “本次不再询问”按课程抑制 24 小时：点击后 `suppressUntil` 为当前时间 +24h（实测剩余 23.998h），离开课程再返回不再弹窗（`70-consent-suppress.json`、`71-consent-suppress-revisit.json`）。
- 同一课程内带参数跳转不误结束：会话 24 进行中把 URL 从 `BV11w411y79P/` 改为 `BV11w411y79P/?t=100`，会话保持 `ended_at=null`，未触发 `course_changed`（`dbsnap10`、`logs/core.log` `[page] ... ?t=100`）。
- 手动会话离开页面自动收尾：会话 23 在跳到 B 站首页后 `end_reason=left_page`，字幕 1619 段保持完整（`dbsnap9`、`logs/core.log` `结束会话 {"sessionId":23,"reason":"left_page"}`）。
- 断点数据连续：结束会话后重新手动开启（会话 24），课程 19 仍保留既有 1619 段字幕，未清空或重复写入（`dbsnap6`、`dbsnap10`）。

### 采集链路

- 字幕拉取成功：`official_sub` / `ai-zh`，1619 段，覆盖 0～4337.88s，覆盖率 97.9%（`52-consent-allow.json`）。
- 截帧与去重：课程 19 共 7 张课件页，`page_no` 1～7 递增，`seen_count` 分别为 25/1/2/4/4/4/6，重复帧被合并；`quality_note=ok`（`44-session-collect.json`）。
- 知识点自动生成：课程 19 在会话结束后自动生成知识点（日志 `[kp] 已生成知识点`，kpId 417～444），当前课程 19 共 109 个 KP（`44-session-collect.json`、`logs/core.log`）。
- 无字幕课程降级生效：自动播放到无字幕课程 `BV1Dw411w7P5` 后，不生成知识点、不提供课程上下文对话；发送对话返回 `NO_SUBTITLE`，并提示“已降级为只截课件”。降级行为正确，入口提示时机见 QA-09（`83-key-invalid-ui.json`、`logs/main.log`）。

### 对话

- 流式输出正常：首字节约 532ms，完整回答约 1327ms（`20-chat-basic.json`）。
- “重新生成”可用并产生新回答（`24-chat-regenerate-streaming.png`、`25-chat-regenerated.png`）。
- 生成中按钮正确切换为“停止生成”，点击可中断（`21-chat-controls.json`、`26-chat-before-stop.png`）。
- 切页草稿保持：在对话页输入未发送内容，切到学习成果再切回，草稿仍在（`12-sidebar-draft.png`、`10-sidebar-modes.json`）。
- 图片 OCR：保存并发送授权窗截图后，模型仅依据图片文字正确回答主标题“学蛙 · 开启伴学”，消息落库正常（`80-chat-suite.json`、`logs/core.log` `[llm] 调用成功`）。
- 上下文注入开关：开启时回答引用 `[S5][S7][S8]`；关闭后同一会话回答明确“没有课程资料”，`refs` 为空（`80-chat-suite.json` `steps.context`）。
- 并发发送：同一会话同时发两条消息，两条均被处理并各自落库，回答分别为“1”“2”，无丢失或串号（`80-chat-suite.json` `steps.concurrent`）。
- 超长会话：历史已有 28 条消息的会话继续提问，正常返回“继续。”，未出现上下文溢出错误（`80-chat-suite.json` `steps.longThread`）。
- 失败场景稳定：Key 失效（401）与模型地址不可达（fetch failed）均在数秒内结束流式状态并展示错误，应用不崩溃、可继续发送；文案可读性见 QA-08（`logs/core.log` 第 4501–4502、4514–4517 行）。
- 非法输入校验：空消息、纯空白返回 `EMPTY`；不存在的会话 ID 返回 `NO_THREAD`；控制字符消息可正常落库并由模型礼貌回应（`80-chat-suite.json` `steps.invalid`）。

### 侧栏

- 三档折叠正常：`expanded(346) → rail(64) → hidden(0) → expanded` 循环切换（`10-sidebar-modes.json`、`11-sidebar-expanded.png`、`12-sidebar-peek.png`）。
- 完全收起后左缘热区可临时滑出（peek），移开自动收起（`10-sidebar-modes.json`、`12-sidebar-peek.png`）。
- 拖拽调宽正常，宽度持久化为 406，重启后保持（`13-sidebar-resized.png`、`41-restart-after-quit.json`）。

### 学习成果

- PPT 复用：课程 19 已有 7 页、1.88MB 课件，`stale=false`，再次生成 `reused=true`，耗时 4ms（`60-products-status-before.json`、`61-products-build.json`）。
- 资料包生成：28 个知识点，notes/plan/review 三个 docx 均生成成功（22.8KB / 11.4KB / 18.0KB），耗时 37.7s；生成后 `stale=false`（`61-products-build.json`）。
- 资料包复用：内容未变化时再次生成 `reused=true`，耗时 5ms（`61-products-build.json`）。
- 产物路径真实存在，位于 `Documents\CourseCompanion\courses\2026-11-22_算法讲解063【必备】双向广搜_c4e70759781b\artifacts\`。
- 并发点击去重：资料包“重新生成”快速双击时，仅一个生成任务执行，另一个被拦截并提示“结构化笔记上一次生成还没有结束”；最终 3 个 docx 均更新且可读，无文件损坏（`75-products-concurrent-switch.json`）。
- 打开产物：`notes/plan/review/deck` 四个文件均可在 38～94ms 内打开，`revealArtifacts` 可定位文件夹（`78-open-artifact.json`）。

### 异常（已覆盖部分）

- 扩展断开后重启应用可自动重连（冷启动 `clients.extension=1`）。
- Key 就绪状态正常上报：`key.ready=true`、`origin=env`、`model=deepseek-chat`（`43-crash-after-restart.json`）。
- 数据库在 WAL 模式下强杀后仍可打开且 `integrity_check=ok`（`44-session-collect.json`）。
- core 重启恢复：强杀 core 后自动重启、重新鉴权，扩展与桌面端均重连，对话恢复正常（`81-core-restart-recovery.json`）。
- Key 失效与断网：均能在数秒内退出“停止生成”状态并给出错误行，应用不崩溃；提示文案问题见 QA-08（`83-key-invalid-ui.json`）。
- 磁盘只读/空间不足**未覆盖**：未做破坏性构造（只读 ACL、填满磁盘），避免影响用户系统；建议后续在沙箱机单独验证。

---

## 尚未覆盖 / 下一轮继续

- 桌宠：托盘图标点击（需人工）、多显示器与不同 DPI 的拖拽/吸附（当前为单屏 1.75 缩放）。
- 会话：授权点“暂不”后下一门课程再次询问的完整语义（本轮只验证了“暂不”生效与“本次不再询问”抑制 24h）。
- 采集：截帧“满屏判定”在真正全屏播放下复测（本轮为窗口内播放）。
- 学习成果：真实生成失败（模型报错、磁盘写入失败）时的提示未构造。
- 异常：磁盘只读/空间不足、系统级断网（本轮用不可达 `DEEPSEEK_BASE_URL` 模拟）、扩展被禁用（而非进程退出）。
- 生命周期：覆盖安装后数据与设置保持（需明确授权覆盖安装目录后执行）。
