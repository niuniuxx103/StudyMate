# StudyMate 0.6.43 时间戳链接与桌面端降级 测试报告

- 被测提交：`bbdc852ba70d9c3d2f18abdeaf55a39ffa4ed25e`（main，0.6.43）
- 测试日期：2026-12-15
- 测试范围：时间戳链接；桌面端检测与优雅降级；Chrome/Edge、桌面/移动宽度；控制台错误
- 测试环境：
  - Linux 沙箱，Node 22.23.4，Google Chrome 157.0.8103.38（headless）
  - Web 开发端 `http://127.0.0.1:5188/`
  - Web 构建产物 `/app/` `http://127.0.0.1:5190/app/`
  - 桌面渲染层构建产物 `apps/desktop/out/renderer`，用注入的 `window.cc` mock 承载真实渲染代码（**不是**真实 Electron 进程；Windows 真机项见文末）
  - Edge：本机未安装，未实机覆盖；源码中未发现 UA 分支，Chrome 结论可作同内核参考
- 验证入口：`npm run test:core`、`npm run dev -w @cc/web`、`npm run build -w @cc/web`、`npm run build -w @cc/desktop`

## 总结

`npm run test:core` 46/46 通过；本轮所有应用页面场景控制台 **0 错误、0 警告**（B 站第三方播放器自身的 412/CORS 除外）。

但两个改动的核心路径存在阻塞问题：

1. **对话里的时间戳链接参数格式不对**：聊天生成 `?t=1567s`，实测 B 站播放器不认这个纯秒带 `s` 的格式，落到错误页/开头；资料页生成的 `?t=1567` 才正常定位到 26:07。
2. **网页端 `/app/` 的时间戳功能整体不可用**：`snapshot.page` 恒为 `null`，对话来源芯片点击无反应；资料页“最近知识点”因 `kpList` 返回结构不匹配，永远是“暂无 / 正在确认”。
3. **网页端没有真正降级桌面客户端课程**：示例/桥接层丢失 `platform`/`timeReliable`，桌面客户端课程仍显示时间码、复制回答仍带 `[27:24–28:12]`。
4. **降级后没有“可复制文本 / 提示打开客户端”**：桌面客户端课程只显示“这段”，来源芯片和“跳视频”都是 `<button>`，没有链接可复制，也没有任何提示。

建议：**P1-01～P1-04 修复后再对外宣称时间戳可跳转**；Windows 真机项需补跑。

## 问题清单

### P1-01 对话时间戳链接使用 `?t=1567s`，B 站播放器不定位

- 区域：桌面端/Web 对话页来源芯片
- 复现：
  1. 打开对话，点击带来源的会话（如「只根据这张图片里的文字回答…」）。
  2. 点击来源芯片「KP 双向广搜与零食问题 26:07」。
  3. 记录打开地址。
- 期望：打开 `https://www.bilibili.com/video/BV11w411y79P?t=1567`
- 实际：打开 `https://www.bilibili.com/video/BV11w411y79P?t=1567s`
- 外部验证（同一 B 站外链播放器、同一视频）：
  - `player.html?...&t=1567` → `currentTime=1567`，`duration=4339`，画面 26:07（[player-iframe-plain.png](./player-iframe-plain.png)）
  - `player.html?...&t=1567s` → 落到 00:09/00:17 的「视频链接失效」错误页，`currentTime≈8.41`，`duration≈16.74`（[player-iframe-s.png](./player-iframe-s.png)、[bilibili-iframe.json](./bilibili-iframe.json)）
  - 外链播放器页面自身把 `t` 声明为 `number` 并用 `+value` 转换（`1567s` → `NaN`），与实测一致。
- 代码：[chat.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/chat.tsx#L332-L335) 使用 `` `${...}s` ``；资料页 [achievements.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/achievements.tsx#L2037-L2041) 使用纯秒数。
- 备注：主站页面在自动化访问中多次触发 412 风控，未能稳定复验；外链播放器与站内共用播放器内核，且纯秒格式已验证，建议统一改成纯秒数后 Windows 真机复验。
- 级别：**P1（阻塞核心功能）**

### P1-02 Web 端对话时间戳芯片是死按钮，点击无任何反馈

- 区域：Web 开发端、`/app/` 构建产物
- 复现：打开 `/#/chat`，点击带来源的会话，再点任一来源芯片。
- 期望：按课程 URL 打开 B 站并定位；若没有页面，至少 toast/禁用态说明。
- 实际：`window.open` 未被调用，页面无提示；悬停才在 `title` 里看到“当前没有打开视频页面”。
- 证据：[evidence.json](./evidence.json) 中 `web.opened=[]`、`app.opened=[]`；`chips[].title` 均带“（当前没有打开视频页面）”；[web-dev-chat-thread.png](./web-dev-chat-thread.png)。
- 代码：Web bridge 的 `buildSnapshot` 固定 `page: null`（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L260-L291)）；`openSource` 在 `pageUrl` 为空时直接 `return`（[chat.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/chat.tsx#L330-L331)）。
- 级别：**P1**

### P1-03 Web `/app/` 资料页“最近知识点”永远为空并卡在“正在确认”

- 区域：Web 开发端、`/app/`
- 复现：打开 `/#/achievements`（默认课程 19，实际有 24 条知识点）。
- 期望：列出知识点，显示时间、复制、跳视频。
- 实际：卡片显示“暂无”，副文案“正在确认这门课的播放位置是否可跳转。”，无时间、无跳视频按钮，等待 2.6s 后仍不变。
- 证据：[web-achievement-card.png](./web-achievement-card.png)、[evidence.json](./evidence.json)（`web/app` 两套结果的 `ach.text` 相同）。
- 代码：组件期望 `{ kps, coursePlatform }`（[achievements.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/achievements.tsx#L2068-L2075)），Web bridge 的 `kpList` 直接返回数组（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L673-L676)），且没有 `coursePlatform`。
- 级别：**P1**

### P1-04 Web 端未降级桌面客户端课程，仍显示时间码并复制时间

- 区域：Web 开发端、`/app/`
- 复现：把当前课程切到桌面客户端课程 48（`算法讲解069…`），打开会话「为什么要分交错…」。
- 期望：与桌面端一致，时间显示“这段”，不显示时间码，不提供跳转；复制回答不带分秒。
- 实际：来源芯片显示 `32:14 / 29:56 / 27:24 / 32:06`；复制回答仍包含 `[S3] [kp:650] [27:24–28:12]`、`[S8] [kp:651] [30:17–31:20]` 等时间码。
- 证据：[web-desktop-course-chat.png](./web-desktop-course-chat.png)、[evidence.json](./evidence.json) 的 `webDesktop.chips/msg`。
- 代码：
  - Web `p1View` 没有输出 `platform/timeReliable`（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L186-L216)）；
  - 示例导出不是 `time_reliable` 字段（[export-sample.mjs](file:///workspace/StudyMate-1zwqyo56/apps/web/tools/export-sample.mjs#L223-L252)）；
  - Web 本地回答 refs 也没有 `timeReliable`（[chat.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/chat.ts#L109-L129)）；
  - 桌面端 core 原本有正确判定（[p1.mjs](file:///workspace/StudyMate-1zwqyo56/services/core/src/p1.mjs#L102-L110)）。
- 级别：**P1**

### P1-05 附带发现：桌面端默认“基本”主题 AI 回复深底深字，几乎不可读

- 区域：桌面端内嵌页（真实渲染层 + mock bridge）
- 复现：默认 `backgroundTheme: 'basic'`、`pondMode: 'full'`，打开有 AI 回复的会话。
- 期望：正文可读（Web 端同场景为浅色字）。
- 实际：计算样式 `background-color: rgb(34,37,43)`、`.msg-md color: rgb(38,35,25)`，对比度约 **1.02:1**；截图里回答几乎看不见。Web 端同场景为 `rgb(233,230,222)`，对比度约 12.3:1。
- 证据：[desktop-web-chat.png](./desktop-web-chat.png)、[desktop-desktop-chat.png](./desktop-desktop-chat.png)、[desktop-matrix.json](./desktop-matrix.json) 中 `chat.bubbleStyle`。
- 代码：`basic-skin.css` 把回复卡改成深色玻璃（[basic-skin.css](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/styles/basic-skin.css#L1062-L1071)），但 `chat.css` 更具体的纸页正文色仍压过 `.shell.basic-skin .msg-md`（[chat.css](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/styles/chat.css#L1809-L1812)）；Web 端在 [web.css](file:///workspace/StudyMate-1zwqyo56/apps/web/src/web.css#L25-L36) 单独补了浅色覆盖，桌面端没有。
- 备注：这是本轮实测发现的额外问题，不属于两项改动本身，但影响桌面端日常使用，建议一并确认。
- 级别：**P1（需 Windows 真机确认）**

### P2-06 缺失页面/会话时，对话芯片静默无反应，与资料页行为不一致

- 区域：桌面端/Web 对话页
- 复现：`snapshot.page=null` 或没有可跳转页面时点击来源芯片。
- 期望：明确提示“当前没有打开视频页面”，或禁用芯片；与资料页“跳视频”禁用 + tooltip 一致。
- 实际：对话芯片仍可点击，但 `openSource` 直接 `return`，无 toast、无禁用态；用户会认为按钮坏了。
- 证据：[desktop-matrix.json](./desktop-matrix.json) 中 `nopage.openedAfterChip=[]`，而资料页 `jumpButtons[].disabled=true`、`title=当前没有打开视频页面`。
- 级别：**P2**

### P2-07 非法/越界时间：资料页生成 `?t=NaN`，越界不钳制，显示 `16666:39`

- 区域：桌面端资料页“最近知识点”
- 复现：构造 `startMs = NaN / undefined / null / -5000 / 999999999` 的知识点，点击“跳视频”。
- 期望：非法值不生成链接或提示；越界值按视频时长钳制；显示格式带小时或明确异常。
- 实际：
  - `null/undefined/NaN` → `...?t=NaN`（死链，播放器落 0）
  - `-5000` → `...?t=0`
  - `999999999` → `...?t=999999`，界面显示 `16666:39 - 16666:40`
  - 对话侧 NaN 因 `startMs || 0` 落成 `?t=0s`，但芯片显示 `00:00`，同样误导。
- 证据：[boundary.json](./boundary.json)（含逐条芯片/跳视频点击后的 URL）。
- 代码：[achievements.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/achievements.tsx#L53-L59) 的 `formatMs` 把 falsy/负值显示成 `00:00`；[seekUrl](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/achievements.tsx#L2037-L2045) 未校验 NaN；对话侧 [chat.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/chat.tsx#L332-L335) 未钳制上限。
- 级别：**P2**

### P2-08 降级后没有可复制时间/链接，也没有“打开客户端”提示

- 区域：桌面客户端课程降级态（对话 + 资料页）
- 复现：打开桌面客户端课程 48 的会话/资料页。
- 期望：时间码降级为可复制文本（如 `32:14` 或“这段 32:14”），并提示“在 B 站客户端中打开”；或提供复制按钮。
- 实际：
  - 来源芯片只显示“课程原话”，时间被隐藏，芯片是 `<button>`，没有 href，无法复制链接地址；
  - 资料页显示“这段”，只剩“复制”知识点按钮，复制内容不带时间；
  - 点击芯片无反应，没有“打开客户端”提示；
  - 对话页 `openSource` 对不可靠来源会尝试打开课程主页，但桌面课程 URL 是 `bilibili-desktop://...`，`openExternal` 只允许 http(s)，失败被 `void` 吞掉（无提示）。
- 证据：[desktop-desktop-chat.png](./desktop-desktop-chat.png)、[desktop-matrix.json](./desktop-matrix.json) 中 `desktop.openedAfterChip=[]`、`ach.jump=[]`、`kpCopied` 无时间。
- 代码：[chat.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/chat.tsx#L316-L339)、[achievements.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/achievements.tsx#L2140-L2163)、桌面主进程 `openExternal` 只放行 http(s)（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/main/index.ts#L1572-L1577)）。
- 级别：**P2**

### P2-09 移动宽度 390px：导航占 176px、主区仅 214px，内容被裁切/横向溢出

- 区域：Web 开发端移动宽度
- 复现：390×844 打开 `/#/chat`，点击会话。
- 期望：窄屏可用（折叠导航/单列），或明确提示“请使用桌面端”。
- 实际：`.sidenav` 176px、`.main` 214px，消息/来源芯片/输入区被压成窄条并溢出；`/achievements` 同样 176+214。`web.css` 的 900px 媒体查询只隐藏 `.chat-side`，没有处理主侧栏（[web.css](file:///workspace/StudyMate-1zwqyo56/apps/web/src/web.css#L458-L481)）。
- 证据：[web-mobile-390.png](./web-mobile-390.png)、[evidence.json](./evidence.json) 的 `mobile.layout`。
- 备注：README 明确“不做移动端”，但公网 `/app/` 可被手机直接打开，当前没有能力边界提示。
- 级别：**P2**

### P2-10 Web 课程页仍展示桌面采集能力，没有“Web 版不支持采集/请装桌面端”提示

- 区域：Web 开发端 `/#/capture`
- 复现：打开课程页。
- 期望：隐藏/禁用采集相关按钮，明确“Web 版只承载工作台，采集需 Windows 桌面端 + B 站客户端”。
- 实际：页面显示“服务正常”“仍然开始”“截屏自检”“打开数据目录”等可点击按钮；隐私文案仍写“音频、画面和字幕只在本机处理”；bridge 的 `desktopStatus()` 返回 `reason:'web'`，但 UI 没有消费该字段。
- 证据：[web-course-page.png](./web-course-page.png)、[web-course.json](./web-course.json)。
- 代码：Web bridge `coreConnected: true`、`clients.desktop: 1`（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L260-L268)），`desktopStatus` 返回 `reason:'web'`（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L609-L625)），渲染层未使用 `reason`。
- 级别：**P2**

### P3-11 Web `openExternal` 在弹窗被拦截时仍返回 `ok:true`

- 区域：Web bridge
- 复现：浏览器拦截 `window.open`（返回 null），点击跳转。
- 期望：返回失败并提示，或检测 `window.open` 返回值。
- 实际：`openExternal` 直接 `window.open(...)` 后 `return { ok: true }`，调用方（对话）也不检查结果，用户无感知。
- 代码：[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L908-L913)、[chat.tsx](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/chat.tsx#L324-L337)。
- 级别：**P3**

### P3-12 复制/分享只有纯文本，不是可点击链接

- 区域：对话回答复制、知识点复制
- 复现：复制带时间码的回答/知识点，粘贴到聊天或文档。
- 实际：只有 `26:07` 这类纯文本，没有 URL；接收方无法点击跳转。来源芯片/“跳视频”是按钮而非 `<a>`，也无法右键复制链接地址。
- 期望：按产品定义确认；若要“分享后可跳转”，需要单独提供复制链接/复制 Markdown 链接。
- 级别：**P3（需求确认项）**

### P3-13 Edge 未实机覆盖

- 本机没有 Edge 可执行文件；源码中未发现针对 Edge/UA 的分支（`navigator.userAgent` 仅扩展侧用于显示浏览器名）。
- 建议在 Windows 真机 Edge 上复跑相同用例，重点看弹窗拦截、剪贴板权限、`?t=` 链接和 1024×576 窗口。
- 级别：**P3（覆盖缺口）**

## 已通过/未复现

- `npm run test:core`：46 个测试全部通过（[core-test.log](./core-test.log)）。
- 桌面渲染层（mock 环境）对 `bilibili` 课程：来源芯片生成 `?t=1567s`，资料页“跳视频”生成 `?t=1567`，复制回答保留时间码；逻辑本身可运行。
- 桌面渲染层对 `bilibili_desktop` 课程：资料页显示“这段”、无跳视频按钮、复制不带时间；对话复制会剥离分秒；降级文案与交互符合设计（除 P2-08 缺少复制/提示）。
- `/#/capture`、`/#/chat`、`/#/achievements` 在 1440×900、1920×1080 下无控制台错误；`/app/` 构建产物 200 可访问；与开发端行为一致。
- 未发现应用自身 500/404、未捕获 Promise rejection、React 报错。
- B 站纯秒参数 `?t=1567` 实测可定位到 26:07；`?t=NaN` / `?t=999999s` 落 0（[bilibili-player.json](./bilibili-player.json)）。

## 桌面端检测逻辑核对

- **没有 UA 检测**：`apps/web/src` 与桌面渲染层均未使用 `navigator.userAgent` / `navigator.platform` 判断环境；Web 端唯一的环境判断是 `installBridge()` 里“是否已有 `window.cc`”（[index.ts](file:///workspace/StudyMate-1zwqyo56/apps/web/src/bridge/index.ts#L1393-L1401)）。
- **课程来源检测**：core 用 `course.platform === 'bilibili_desktop'` 生成 `timeReliable=false`（[p1.mjs](file:///workspace/StudyMate-1zwqyo56/services/core/src/p1.mjs#L102-L110)）；渲染层用 `ref.timeReliable`、`message.timeReliable`、`coursePlatform` 三处判定（[helpers.ts](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/renderer/src/course/helpers.ts#L28-L44)）。
- **B 站客户端窗口检测（Windows 采集侧）**：PowerShell 按进程路径正则 `(?i)bilibili` 找进程，再按窗口可见/最小化/虚拟桌面/尺寸/标题/类名选窗；探测失败时 `probeDegraded=true`，沿用缓存窗口（[window-state.ts](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/desktop-client/window-state.ts#L105-L108)、[L197-L253](file:///workspace/StudyMate-1zwqyo56/apps/desktop/src/desktop-client/window-state.ts#L197-L253)）。这部分与时间戳 UI 无直接联动，需 Windows 真机验证。
- **缺口**：Web 端没有把“当前是 Web、没有桌面采集/没有页面”作为降级条件传给渲染层；反而 `coreConnected:true`、`clients.desktop:1`，导致 UI 仍展示桌面能力。

## 需 Windows 真机回归的项

1. **真实 Electron + B 站客户端**：浏览器来源课程点击对话来源芯片，确认默认浏览器打开 `?t=秒数` 并定位准确；桌面客户端课程确认时间隐藏/“这段”、不跳转、复制不带时间。
2. **链接格式**：把对话链接从 `?t=Ns` 改为纯秒后，在 Windows Chrome/Edge 中打开，确认 15 分钟内、1 小时以上、越界时间三类视频的落点。
3. **桌面端默认基本主题**：确认 AI 回复深底深字是否真实存在（对比度约 1.02:1），并回归月夜/荷塘主题。
4. **客户端窗口检测**：最小化、托盘、其他虚拟桌面、窗口被遮挡、无窗口、PowerShell 探测失败（`probeDegraded`）时的暂停/恢复与文案。
5. **系统浏览器与协议**：`shell.openExternal` 对 `bilibili-desktop://` 的拒绝、默认浏览器关联、弹窗/安全软件拦截时的反馈。
6. **Edge 专项**：Windows Edge 的弹窗拦截、剪贴板权限、`/app/` 静态站加载、1024×576 最小窗口。
7. **复制分享**：复制回答/知识点到微信、飞书、B 站评论区，确认纯文本时间码是否符合产品预期；如需可点击链接，按 P3-12 补需求。
8. **真实课程数据**：用 >1 小时课程、无字幕课程、桌面客户端课程各一条，验证 `startMs/endMs` 缺失、越界、超长时的显示与跳转。

## 复现资料

- [evidence.json](./evidence.json)：Web/`/app/`/移动端关键断言
- [web-matrix.json](./web-matrix.json)：Web 各场景完整输出
- [desktop-matrix.json](./desktop-matrix.json)：桌面渲染层 5 个场景 + 移动端
- [boundary.json](./boundary.json)：非法/越界时间 URL
- [bilibili-iframe.json](./bilibili-iframe.json)：`t=1567` vs `t=1567s` 播放器实测
- [bilibili-player.json](./bilibili-player.json)：站内播放器 `?t=1567`、`?t=NaN`、`?t=999999s`
- [core-test.log](./core-test.log)：core 46/46
- 截图：[web-achievement-card.png](./web-achievement-card.png)、[web-desktop-course-chat.png](./web-desktop-course-chat.png)、[web-mobile-390.png](./web-mobile-390.png)、[web-course-page.png](./web-course-page.png)、[player-iframe-plain.png](./player-iframe-plain.png)、[player-iframe-s.png](./player-iframe-s.png)、[desktop-web-chat.png](./desktop-web-chat.png)、[desktop-desktop-chat.png](./desktop-desktop-chat.png)
