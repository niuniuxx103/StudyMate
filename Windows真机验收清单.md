# StudyMate Windows 真机验收清单

> 适用快照：`9484af3`（Merge `fix/desktop-time-honest-degrade`），应用版本 `0.6.43`
> 适用环境：Windows 10 1809+ / Windows 11 x64 真机
> 用法：按章节顺序执行；每一步都按「操作 → 预期结果 → 失败时记录什么」记录。
> 标记：**必过（P0）** 不通过不能发版；**参考（P1）** 记录现象即可，不单独阻塞发版。

---

## 0. 先核对口径（会影响预期值，务必先看）

这份清单只写仓库里真实存在的入口、命令与界面文案。当前快照有三处容易写错的地方，先说明：

| 说法 | 仓库里的实际情况 | 本清单怎么处理 |
|---|---|---|
| v15 数据迁移 | 当前 `services/core/src/db.mjs` 的 `SCHEMA_VERSION = 14`，`MIGRATIONS` 最后一项是 `version: 14, name: 'chat-time-reliable'`；仓库内没有 v15 迁移、也没有 `v15` 字样 | 第 6 章按“从 v13 升到当前迁移头”写。若你合并后的分支已到 v15，只需把 D1 的预期值 `14` 改成 `15`、把 D3 的迁移名换成日志里的实际名字，其余步骤不变 |
| docx 导出 | 已存在：`services/core/src/pack.mjs`，产物为 `结构化笔记.docx` / `学习计划.docx` / `复习计划.docx`，格式版本 `docx-kp-v4` | 第 10 章按真实文件名与路径验收 |
| 复习线索推理 M1 | 代码里没有 `M1` 字样；实现是 `review.mjs` 的线索推理 + 多轮线索（对应迁移 v12/v13） | 第 11 章按真实线索界面、接口与轮次规则验收 |
| 墨墨 v2 的 GPU 基准 | 代码里的名字是 `moling` / “墨墨 3D”，入口参数是 `--moling-demo`，输出 `demo.json` 里的 `fpsSample` / `fpsWorkbench` | 第 12 章按这个真实入口验收 |

以下为关键依据：

- 迁移头与版本：[db.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/db.mjs#L10)、[db.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/db.mjs#L699-L713)
- docx 文件名与格式版本：[pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L31-L34)
- 线索推理轮次与任务：[review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L17-L63)
- 墨墨基准入口：[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L2764-L2770)

---

## 1. 需要准备的东西（单独列，先备齐再开机）

| 类别 | 具体准备 | 要求 / 来源 | 用途 |
|---|---|---|---|
| 系统 | Windows 10 1809+ 或 Windows 11 x64 | README 明确只支持 Windows x64 | 全部桌面端检查 |
| 安装包 | `release/out/StudyMate-0.6.43-setup.exe` | `npm run package:win` 产物；版本以 `package.json` 为准 | NSIS 安装、升级、卸载 |
| 旧版安装包 | 上一个可安装版本（至少比本次低一个版本） | 用于升级保留数据；没有旧包时用“模拟旧库”代替（见 D3） | 迁移与升级 |
| B 站客户端 | 哔哩哔哩 Windows 桌面客户端，已登录 | 文档实测版本 `1.17.2.4482`；其他版本记录版本号 | 窗口抓帧、字幕、时间锚点 |
| 课程 A | 有 CC 字幕、课件会翻页、时长 ≥ 20 分钟 | 用于抓帧、字幕、OCR、知识点、docx、复习素材 | 抓帧 / OCR / 字幕优先 |
| 课程 B | 关闭 CC 且画面无烧录字幕、讲师口齿清晰、时长 ≥ 10 分钟 | 用于 ASR 自动转写；有烧录字幕会触发字幕优先，不能验 ASR | ASR |
| 课程 E | 画面底部有烧录字幕、无 CC，时长 ≥ 5 分钟 | 仅用于 F4 字幕带 OCR；没有就跳过 F4 | OCR（参考） |
| 课程 C | 已生成结构化笔记，且笔记生成时间 ≥ 1 天 | 复习计划只让“有笔记产物”的课程进入，D+1 才到期；存量笔记只有课程 ID 19/38/45 会进入（D8 名单）。若本次新生成笔记，则需把系统日期改到次日再验 | 复习今日任务 |
| 课程 D | 已生成笔记且已逾期 1–3 天 | 仅用于补卡检查；没有就跳过对应步骤 | 补卡（参考） |
| DeepSeek 密钥 | `sk-...`，有效额度 | 设置 → 服务 → 模型密钥；默认模型 `deepseek-chat` | 知识点、docx、AI 线索 |
| ASR 模型 | 安装包内置，或源码运行时 `%APPDATA%\StudyMate\asr` 已下载 | `sherpa-onnx-offline.exe` + `onnxruntime.dll` + `model.int8.onnx` + `tokens.txt` | 无字幕转写 |
| 打包机 ASR 源 | `%APPDATA%\StudyMate\asr` 或 `CC_ASR_SRC` 指向完整 asr 目录 | `tools/package.mjs` 缺源会直接报错，不能用 `npm run package:win` 跳过 | 出安装包 |
| 源码环境 | Node ≥ 22.5（`node -v`） | `node:sqlite` 需要；CI 用 Node 22 | `test:core` / 打包 |
| 浏览器 | Microsoft Edge（默认路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`） | `tools/p1/test-slides.mjs` 写死该路径 | `npm run p1:test` |
| 浏览器 | Chrome / Chromium，或设置 `CHROME_PATH` | `npm run check:web` 需要 | Web/悬浮窗回归 |
| Office | Microsoft Word 或 WPS，能打开 `.docx` | 用于 docx 内容与“文件被占用”检查 | docx |
| 录屏/截图 | 截图工具、录屏工具 | 失败取证；注意“允许录屏与截图”开关 | 全部 |
| 备份 | 备份 `%APPDATA%\StudyMate` 与 `%LOCALAPPDATA%\CourseCompanion` | 迁移、升级、清空复习前必须做 | 数据安全 |
| 时间 | 允许临时修改系统日期（D+3/D+7/D+15） | 或提前准备好多天前的笔记课程；改完记得恢复自动对时 | 四轮复习 |
| 显示器 | 至少在当前常用缩放比下测一遍（100%/125%/150%/175%） | 抓帧裁剪与 DPI 相关 | 抓帧 |

> 源码运行时没有 `resources/asr` 不会影响其它功能，只是无字幕课程不能转写（README 已说明）。
>
> 下文命令里的 `$env:LOCALAPPDATA\Programs\StudyMate` 是安装向导的默认目录；如果你在 B3 改了安装位置，请把命令里的这个路径统一换成实际目录（或先设 `$Install` 再引用）。

---

## 2. 执行顺序与“一次启动覆盖”安排

| 阶段 | 用什么启动 | 覆盖内容 | 预计打断点 |
|---|---|---|---|
| A 源码基线 | 命令行，不装包 | 单测、类型检查、Web 构建、P1 自测、桌面纯函数测试 | 无 |
| B 打包与安装 | `npm run package:win` + 安装包 | NSIS 配置、安装目录、内置资源、首启 | 安装/卸载 |
| C 首启与桌面基础 | **启动 1（安装版）** | 设置 6 个分栏、密钥、托盘、悬浮窗、穿透、全屏让位 | 配置密钥 |
| D 数据迁移 | 启动 1 后 + 一次隔离启动 | `user_version`、v14 回填、幂等、旧 userData 迁移 | 需要关闭应用复制数据库 |
| E 抓帧 | 接启动 1 | 选窗、会话、课件页、去重、遮挡/最小化/黑帧、DPI | 需要 B 站客户端播放 |
| F OCR | 接启动 1 | Windows OCR 引擎、时间码估算、字幕带 OCR | 同上 |
| G ASR | 接启动 1（切课程 B） | 模型就绪、无字幕自动转写、字幕优先让位 | 需要无字幕课程 |
| H docx 导出 | **启动 2** | 生成资料包、3 个 Word、幂等、过期、占用副本 | 需要已有知识点 |
| I 复习线索推理 | 接启动 2 | 今日任务、线索多轮、点错提示、暂停续、打卡、四轮清理 | 需要到期课程 |
| J 墨墨 GPU 基准 | **独立进程** | `--moling-demo`、fps、WebGL、截图、接缝 | 会自行退出 |
| K 卸载/升级/隐私 | 安装包 | 数据保留、快捷方式、日志不泄露密钥 | 卸载 |

建议顺序：A → B → C → E → F → G → D（短隔离）→ H → I → J → K。这样 C/E/F/G 共用同一次启动，H/I 共用第二次启动。

---

## 3. 阶段 A：源码与自动化基线（不装包）

### A1 必过（P0）· 依赖与 Node 版本

- **操作**：
  ```powershell
  node -v
  npm ci
  ```
  若 `npm ci` 因 lock 与平台差异失败，再执行 `npm install`，并记录原因。
- **预期结果**：Node 版本 ≥ `v22.5.0`；`npm ci` 退出码 0。
- **失败时记录什么**：`node -v`、`npm -v`、完整报错前 40 行、是否公司代理/镜像、`package-lock.json` 是否被改过。

> 本仓库快照在当前 Linux 沙箱未安装依赖时直接跑 `npm run test:core`，实测 37 项中 36 通过、1 项因 `Cannot find package '@cc/shared' imported from services/core/src/p1.mjs` 失败。先完成 `npm ci` 再重跑，才能判断是不是真实回归。

### A2 必过（P0）· core 单元测试

- **操作**：
  ```powershell
  npm run test:core
  ```
- **预期结果**：`# tests 37`、`# pass 37`、`# fail 0`。
- **失败时记录什么**：失败用例全名、`expected/actual`、是否与数据库迁移/复习线索/费曼预算相关；同时保留 `npm run test:core 2>&1 | Tee-Object core-test.log` 的日志。

### A3 必过（P0）· shared 单元测试

- **操作**：
  ```powershell
  npm run test:shared
  ```
- **预期结果**：`# tests 14`、`# pass 14`、`# fail 0`（当前快照已实测通过）。
- **失败时记录什么**：失败用例名、时间锚点相关断言的实际值、Node 版本。

### A4 必过（P0）· 类型检查与 Web 构建

- **操作**：
  ```powershell
  npm run typecheck
  npm run build:web
  ```
- **预期结果**：`typecheck` 无 TS 错误；`build:web` 成功，生成 `apps/web/dist`。
- **失败时记录什么**：TS 错误文件与行号；`build:web` 的 rollup 平台包报错（Windows 上通常不会出现，Linux 需补 `@rollup/rollup-linux-x64-gnu`）。

### A5 参考（P1）· P1 四组自测

- **操作**：
  ```powershell
  npm run p1:test
  ```
- **预期结果**：依次输出“场景判定与授权 / 课件截帧与满屏判定 / SQLite 与续传状态机 / WS 端到端”，最后“全部通过”；证据在 `work/verify/p1`。
- **失败时记录什么**：哪一组失败、`work/verify/p1/e2e-report.json`、是否 Edge 不在 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（`test-slides.mjs` 写死该路径）。

### A6 参考（P1）· 桌面纯函数测试

- **操作**：
  ```powershell
  New-Item -ItemType Directory -Force work\tmp | Out-Null
  npx esbuild apps/desktop/src/main/desktop-client/player-time-parse.ts --bundle --platform=node --format=cjs --outfile=work/tmp/player-time-parse.cjs
  npx esbuild apps/desktop/src/main/desktop-client/time-anchor.ts --bundle --platform=node --format=cjs --outfile=work/tmp/time-anchor.cjs
  npx esbuild apps/desktop/src/main/desktop-client/asr-audio.ts --bundle --platform=node --format=cjs --outfile=work/tmp/asr-audio.cjs
  node tools/desktop/progress-ocr.test.cjs
  node tools/desktop/time-anchor.test.cjs
  node tools/asr/asr-audio.test.cjs
  ```
- **预期结果**：三个脚本均输出 `ok - ...` 且退出码 0。
- **失败时记录什么**：esbuild 打包错误、具体断言、Node 版本。

### A7 参考（P1）· 桌面冒烟与 Web 渲染回归

- **操作**：
  ```powershell
  npm run smoke
  npm run build
  npm run check:web
  ```
- **预期结果**：
  - `smoke` 生成 `work/verify/p0/smoke.json`、`workbench.png`、`overlay.png`；`coreConnected=true`。
  - `check:web` 输出若干“通过”，无“失败”。
- **失败时记录什么**：`smoke.json` 全文、截图、`check:web` 失败项；`check:web` 需要 Chrome，必要时设 `CHROME_PATH`。

> 依据：[package.json](file:///workspace/StudyMate-toj9btnr/package.json#L20-L30)、[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L2025-L2116)、[check-web-renderer.mjs](file:///workspace/StudyMate-toj9btnr/tools/check-web-renderer.mjs#L1-L20)

---

## 4. 阶段 B：打包与 NSIS 安装

### B1 必过（P0）· 生成安装包

- **操作**：
  ```powershell
  npm ci
  $env:CC_ASR_SRC = "D:\path\to\asr"   # 可选；不设则读 %APPDATA%\StudyMate\asr
  npm run package:win
  ```
- **预期结果**：
  - 控制台出现 `[package] ASR 已内置 → release\stage\asr (xxx MB)`。
  - 出现 `[package] 完成，产物目录：...\release\out`。
  - 产物：`release\out\StudyMate-0.6.43-setup.exe`、`release\out\win-unpacked\`、`release\StudyMate-extension-0.2.18.zip`。
- **失败时记录什么**：
  - 若提示 `找不到 ASR 模型源：用 CC_ASR_SRC 指定已下载的 asr 目录...`，记录 `CC_ASR_SRC` 与实际目录内容。
  - 若提示 Node 太旧，记录 `node -v` 与 `CC_NODE_EXE`。
  - 若缺 `sharp`，记录是否执行过 `npm install`。
  - 保留 `work\tmp\pkg-steps.log`。

### B2 参考（P1）· 只出免安装目录

- **操作**：
  ```powershell
  npm run package:dir
  ```
- **预期结果**：`release\out\win-unpacked\StudyMate.exe` 可直接启动；不生成安装包。
- **失败时记录什么**：与 B1 相同；额外记录 `win-unpacked` 是否缺 `resources\core` / `resources\node` / `resources\asr`。

### B3 必过（P0）· 安装包行为

- **操作**：双击 `StudyMate-0.6.43-setup.exe`。
- **预期结果**：
  - 未签名安装包可能被 SmartScreen 拦下；按 README 的路径操作：**更多信息 → 仍要运行**。
  - 安装向导允许修改安装目录（`allowToChangeInstallationDirectory: true`）。
  - 默认按用户安装，不要求管理员（`perMachine: false`）。
  - 创建桌面快捷方式与开始菜单快捷方式，名称 `StudyMate`。
  - 安装完成后“应用和功能”里显示 `StudyMate`。
- **失败时记录什么**：SmartScreen 截图、安装向导每一步截图、实际安装目录、是否要求管理员、快捷方式是否生成、安装日志（`%TEMP%` 下 `Squirrel`/NSIS 日志如有）。

### B4 必过（P0）· 安装目录内置资源

- **操作**（安装目录按 B3 实际选择调整；默认通常是 `%LOCALAPPDATA%\Programs\StudyMate`）：
  ```powershell
  $Install = "$env:LOCALAPPDATA\Programs\StudyMate"
  Get-Item "$Install\StudyMate.exe"
  Get-Item "$Install\resources\core\index.cjs"
  Get-Item "$Install\resources\node\node.exe"
  Get-ChildItem "$Install\resources\asr\bin"
  Get-ChildItem "$Install\resources\asr\model"
  ```
- **预期结果**：
  - `resources\core\index.cjs` 存在。
  - `resources\node\node.exe` 存在，且能执行：
    ```powershell
    & "$Install\resources\node\node.exe" -e "require('node:sqlite');console.log('sqlite-ok')"
    ```
    输出 `sqlite-ok`。
  - `resources\asr\bin` 至少有 `sherpa-onnx-offline.exe`、`onnxruntime.dll`（可能还有 VC 运行库 DLL）。
  - `resources\asr\model` 至少有 `model.int8.onnx`、`tokens.txt`；整个 asr 目录约 250 MB。
- **失败时记录什么**：缺失文件清单、目录大小、`node.exe` 报错、安装包是否用了 `--no-asr` 打包。

### B5 必过（P0）· 首启与数据目录

- **操作**：从桌面快捷方式启动；打开 设置 → 关于。
- **预期结果**：
  - 顶部“本地服务已连接”；关于页版本为 `0.6.43`（以实际包为准）。
  - 生成 `%LOCALAPPDATA%\CourseCompanion\logs\main.log`、`logs\core.log`、`runtime\endpoint.json`、`data\cc.db`。
  - 首次启动若 `splash-state.json` 不存在，按代码应走 B 方案「星尘聚形」；日常冷启动 A「墨落成珠」，热启动或低配 C「一线墨书」（参考项，可用设置 → 启动 → 播放开场复核）。
- **失败时记录什么**：关于页截图、上述四个路径是否存在、`main.log` 前 100 行、`endpoint.json` 是否存在（不要贴出 token 值）。

### B6 必过（P0）· 覆盖升级保留数据

- **操作**：先装旧版并生成一条课程/笔记/设置；再直接运行新版安装包覆盖安装；启动新版。
- **预期结果**：旧课程、笔记、复习计划、设置仍在；关于页版本变为新版；若旧库版本低于当前迁移头，数据库迁移日志出现（见 D2/D3），否则确认 `user_version` 已是当前头。
- **失败时记录什么**：升级前后课程数/笔记数、数据库备份、迁移日志、`%APPDATA%\StudyMate\migration-from-xuewa.json`（若存在）。

### B7 参考（P1）· 卸载与数据保留

- **操作**：关闭应用；设置 → 应用 → StudyMate → 卸载（或运行安装目录 `Uninstall StudyMate.exe`）。
- **预期结果**：安装目录与快捷方式移除；`%APPDATA%\StudyMate` 与 `%LOCALAPPDATA%\CourseCompanion` 默认保留（配置未设 `deleteAppDataOnUninstall`）。
- **失败时记录什么**：残留目录、注册表卸载项、快捷方式残留、是否误删用户数据。

> 依据：[electron-builder.yml](file:///workspace/StudyMate-toj9btnr/tools/electron-builder.yml#L27-L43)、[package.mjs](file:///workspace/StudyMate-toj9btnr/tools/package.mjs#L150-L227)、[package.mjs](file:///workspace/StudyMate-toj9btnr/tools/package.mjs#L284-L317)、[README.md](file:///workspace/StudyMate-toj9btnr/README.md#L100-L121)

---

## 5. 阶段 C：首启、设置、托盘、悬浮窗（启动 1）

### C1 必过（P0）· 无密钥时的边界

- **操作**：全新安装（或先在 设置 → 服务 → `清除` 密钥），不配置密钥，依次打开 对话 / 资料 / 复习 / 课程 / 用量 / 设置。
- **预期结果**：
  - 界面可正常浏览，不崩溃。
  - 设置 → 服务 → 模型密钥显示“未配置”，说明为“没有密钥时，对话、知识点、笔记与复习都会停用；其余界面仍可正常浏览。”
  - 对话、知识点、笔记、复习等依赖模型的功能停用或明确提示；不会静默假装成功。
- **失败时记录什么**：哪个页面崩溃/白屏、控制台错误、`main.log` 同时间 30 行、是否弹出未处理异常。

### C2 必过（P0）· 配置并测试 DeepSeek 密钥

- **操作**：设置 → 服务 → 模型密钥，粘贴密钥 → `保存`；再点 `测试连接`。
- **预期结果**：
  - 保存后提示“已保存，下一次提问立即生效”。
  - 徽标从“未配置”变“已配置”；`读取来源` 显示“应用内设置（仅本机）”；`保存位置` 显示 `%APPDATA%\StudyMate\llm.json`；`模型` 显示 `deepseek-chat`。
  - `测试连接` 返回可用/成功提示。
- **失败时记录什么**：错误文案、HTTP 状态、是否公司网络拦截、`llm.json` 是否存在（不要贴密钥全文）、`main.log` 中 `[llm]` 行。

### C3 必过（P0）· 托盘图标与菜单

- **操作**：查看任务栏通知区域；右键托盘图标；单击托盘图标。
- **预期结果**：
  - 图标按任务栏深浅自动用白色/黑色字形，16/24/32 三个尺寸。
  - 右键菜单依次包含：`显示工作台`、`显示 / 隐藏桌宠`、`禁言/解除禁言`、`B 站客户端采集：<状态>`（子菜单：`自动（检测到课程时）`、`手动开启`、`手动关闭（自动不会开启）`、`不是课程，停止并记住（30 天）`）、`无字幕时语音转写（ASR）：<状态>`（子菜单：`自动（检测到无字幕时）`、`手动开启`、`手动关闭（自动不会开启）`）、`打开日志目录`、`打开数据目录`、`退出 StudyMate`。
  - 单击托盘图标显示/隐藏桌宠。
  - 悬停提示包含 `StudyMate · B 站客户端：... · ASR：...`。
  - `打开日志目录` 打开 `%LOCALAPPDATA%\CourseCompanion\logs`；`打开数据目录` 打开 `%LOCALAPPDATA%\CourseCompanion`。
- **失败时记录什么**：实际菜单项截图、缺失项、托盘图标是否空白、`main.log` 中 `[tray]` 行。

### C4 必过（P0）· 采集/ASR 授权对话框

- **操作**：托盘 → `B 站客户端采集` → `手动开启`；首次会弹原生对话框。
- **预期结果**：
  - 采集授权框标题 `开启自动记录课程？`，正文 `检测到 B 站客户端在放课时，自动开始记录`，勾选项 `同时采集系统音频（用于无字幕视频转写）`，按钮 `取消` / `同意并开启`。
  - 同意后菜单状态变为“手动开启”，日志出现“屏幕采集授权已记录”。
  - 首次单独开启 ASR 时弹 `开启语音转写？`，正文 `会录制电脑正在播放的声音`，按钮 `取消` / `开启`；详情包含“首次使用需要下载约 228 MB 语音模型”。
- **失败时记录什么**：对话框截图/文案差异、勾选状态、是否重复弹、`automation.json` 中 `consentAt/consentVersion`、`main.log` 中 `[automation]` 行。

> 桌面客户端采集走这个原生授权框，不走浏览器场景的“伴学询问”窗；后者只在扩展/网页场景出现（见 `p1-ask-flow` 测试“桌面客户端采集不走授权窗”）。

### C5 必过（P0）· 悬浮窗基本形态与面板

- **操作**：桌面右下角找到墨墨；单击它；再点面板里的按钮。
- **预期结果**：
  - 无边框透明窗口，默认在主屏工作区右下角，置顶。
  - 单击展开 `课程重点` 面板；面板包含 `课件 N 页`、`字幕 N 段`、当前时间/总时长、`说话：静音/文静/话痨`、`最近记下的`、`笔记本`、`AI 对话`、`开始伴学/结束伴学`、`工作台`。
  - 点 `×` 收起；再点桌宠重新展开。
- **失败时记录什么**：窗口是否透明/黑底、位置、面板截图、按钮无响应时的 `main.log` `[pet]` / `[window]` 行。

### C6 必过（P0）· 命中区穿透

- **操作**：鼠标在桌宠之外点击桌面图标/浏览器；再移回桌宠点击。
- **预期结果**：桌宠之外的点击穿透到下层应用；桌宠与面板区域可正常点击/拖动；不会整窗挡住桌面。
- **失败时记录什么**：哪个区域挡点击、是否整窗可点、`main.log` 中“桌宠已显示（穿透模式）”、录屏。

### C7 必过（P0）· 全屏让位

- **操作**：播放浏览器全屏视频（F11 或视频全屏）；退出全屏。
- **预期结果**：检测到前台全屏后桌宠隐藏，日志“检测到前台全屏，桌宠让位”；退出全屏后自动归位，日志“全屏结束，桌宠归位”，仍为置顶且点击穿透。
- **失败时记录什么**：是否遮挡全屏、让位/归位延迟秒数、日志两行、全屏应用名称与分辨率。

### C8 参考（P1）· 置顶被压后的自愈

- **操作**：打开另一个置顶窗口（WPS 放映、录屏工具、NVIDIA 覆盖层等）盖住桌宠，再关掉。
- **预期结果**：桌宠最多约 1.5 秒内回到置顶层首位；不抢焦点。
- **失败时记录什么**：覆盖应用名、是否永久被压、日志“置顶看门狗已启动”。

### C9 必过（P0）· 设置页六个分栏与即时保存

- **操作**：进入 设置；依次点 `外观`、`桌宠`、`启动`、`服务`、`数据`、`关于`。
- **预期结果**：
  - 分栏顺序与名称完全一致；默认进入 `桌宠`；标题旁显示“更改即时生效”。
  - `外观`：主题、动态效果（完整/精简/关闭）。
  - `桌宠`：主形象（StudyMate 3D / 经典形象）、StudyMate 形象（StudyMate / 星球）、皮肤、呈现方式（伪 3D 立体 / 扁平贴纸）、说话模式（静音/文静/话痨）、每课目标条数。
  - `启动`：开场动画（播放开场 / 直接进入）、壁纸衬底（关闭 / 淡衬底）。
  - `服务`：本地服务、浏览器扩展、模型密钥。
  - `数据`：数据目录、笔记与打卡、允许录屏与截图、复习计划。
  - `关于`：应用版本、本地服务、浏览器扩展。
- **失败时记录什么**：缺失/错序的分栏、设置不生效项、`%APPDATA%\StudyMate\workbench-settings.json` / `pet-settings.json` 内容。

### C10 必过（P0）· 允许录屏与截图

- **操作**：设置 → 数据 → `允许录屏与截图`，默认应为 `不出现`；切成 `允许`。
- **预期结果**：
  - 默认时用系统截图/录屏，StudyMate 窗口不出现在画面里（采集排除）。
  - 切到 `允许` 后立即可在截图/录屏里看到；日志“已允许录屏与截图”。
  - 切回 `不出现` 后恢复排除，日志“已恢复禁止截屏保护”。
- **失败时记录什么**：截图前后对比、日志、`workbench-settings.json` 中 `allowScreenCapture`。若在 Windows 10 1809/1909 上出现“仍可见”或“黑块”，同时记录 OS build 与显卡驱动；该采集排除能力随系统版本不同，按参考项先记录再判断。

### C11 参考（P1）· 桌宠形象/皮肤/说话模式切换

- **操作**：设置 → 桌宠，切换 `经典形象` ↔ `StudyMate 3D`、`StudyMate` ↔ `星球`、皮肤、`伪 3D 立体` ↔ `扁平贴纸`、三档说话模式；每次改完看悬浮窗。
- **预期结果**：悬浮窗立即切换；切换形象后不残留旧画布、不闪白；重启后记忆保留。
- **失败时记录什么**：切换前后截图、是否黑屏/重影、`pet-settings.json`、`main.log` 中 `[pet]` 行。

### C12 参考（P1）· 开场动画设置

- **操作**：设置 → 启动，切 `直接进入`，重启；再切回 `播放开场`，重启。
- **预期结果**：`直接进入` 时无开场直接进工作台；`播放开场` 时出现开场；`淡衬底` 生效。
- **失败时记录什么**：启动录屏、`splash-state.json`、`main.log` 中 `[splash]` 行。

> 依据：[tray.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/tray.ts#L58-L167)、[automation-control.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/automation-control.ts#L22-L90)、[SettingsPage.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/settings/SettingsPage.tsx#L7-L14)、[panels.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/settings/panels.tsx#L23-L190)、[windows.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/windows.ts#L894-L988)、[topmost.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/topmost.ts#L121-L139)

---

## 6. 阶段 D：数据迁移

> 当前迁移头是 **v14 `chat-time-reliable`**。若你的合并分支已到 v15，把 D1 的预期值改为 15，并在 D3 用“v15 的前一版本”构造旧库；步骤结构不变。

### D1 必过（P0）· 读取代码中的预期迁移头

- **操作**：
  ```powershell
  Select-String -Path services\core\src\db.mjs -Pattern "SCHEMA_VERSION|name: 'chat-time|version: 1[0-9]"
  ```
- **预期结果**：`SCHEMA_VERSION = 14`；`MIGRATIONS` 最后一项 `version: 14, name: 'chat-time-reliable'`（或你的分支实际值）。
- **失败时记录什么**：实际行内容、分支名、commit；如果代码与安装包不一致，记录安装包来源。

### D2 必过（P0）· 现场库版本与关键列

**操作**（先从托盘 `退出 StudyMate`，确认进程结束，避免写入冲突）：

```powershell
$node = "$env:LOCALAPPDATA\Programs\StudyMate\resources\node\node.exe"
$code = @'
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const file = path.join(process.env.LOCALAPPDATA, 'CourseCompanion', 'data', 'cc.db');
const db = new DatabaseSync(file);
console.log('user_version=', db.prepare('PRAGMA user_version').get().user_version);
console.log('review_clue columns=', db.prepare("PRAGMA table_info('review_clue')").all().map(r => r.name).join(','));
console.log('chat_message columns=', db.prepare("PRAGMA table_info('chat_message')").all().map(r => r.name).join(','));
console.log('desktop chat rows=', db.prepare("SELECT COUNT(*) n FROM chat_message WHERE time_reliable = 0").get().n);
'@
$code | & $node -
```

- **预期结果**：`user_version=14`；`review_clue` 含 `round_index`；`chat_message` 含 `time_reliable`；桌面端课程历史消息有 `time_reliable=0` 的行（没有桌面端对话时可为 0）。
- **失败时记录什么**：实际 `user_version`、缺失列、数据库路径、应用版本、是否用了旧库/新库。

### D3 必过（P0）· 模拟 v13→v14 升级

**操作**（只在副本上做，不要改真实库）：

```powershell
# 1) 备份
$src = "$env:LOCALAPPDATA\CourseCompanion\data\cc.db"
$tmp = "$env:TEMP\cc-migrate-test"
New-Item -ItemType Directory -Force $tmp | Out-Null
Copy-Item $src "$tmp\cc.db" -Force
Copy-Item "${src}-wal" "$tmp\cc.db-wal" -Force -ErrorAction SilentlyContinue
Copy-Item "${src}-shm" "$tmp\cc.db-shm" -Force -ErrorAction SilentlyContinue

# 2) 把副本降成 v13 并删掉 v14 新增列
$node = "$env:LOCALAPPDATA\Programs\StudyMate\resources\node\node.exe"
$code = @'
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const file = path.join(process.env.TEMP, 'cc-migrate-test', 'cc.db');
const db = new DatabaseSync(file);
db.exec('PRAGMA user_version = 13');
try { db.exec('ALTER TABLE chat_message DROP COLUMN time_reliable'); } catch (e) { console.log('drop:', e.message); }
console.log('now=', db.prepare('PRAGMA user_version').get().user_version);
'@
$code | & $node -

# 3) 确认没有旧的 core 占用 17890，再启动隔离实例
Get-NetTCPConnection -LocalPort 17890 -State Listen -ErrorAction SilentlyContinue
$env:CC_DATA_DIR = $tmp
& "$env:LOCALAPPDATA\Programs\StudyMate\StudyMate.exe"
```

启动后等本地服务连接，再关闭应用；重新执行 D2 的查询（把数据库路径换成 `$tmp\cc.db`）。测试完执行 `Remove-Item Env:CC_DATA_DIR`，避免后续启动继续指向副本。

- **预期结果**：
  - `main.log` / `core.log` 出现“迁移完成 chat-time-reliable”。
  - 副本 `user_version=14`；`chat_message.time_reliable` 列恢复。
  - 原桌面端课程的历史会话被回填为 `time_reliable=0`；正文不被改写。
- **失败时记录什么**：`core.log` 迁移前后 40 行、SQLite 报错、副本 `user_version`、是否误连真实库（检查 `CC_DATA_DIR` 与 17890 监听进程）、`ENDPOINT_FILE` 是否被另一个实例占用。

### D4 必过（P0）· 迁移幂等

- **操作**：对同一个已升级副本再次启动；或直接执行 `openDatabase` 两次（A2 已覆盖）。
- **预期结果**：第二次不再出现“迁移完成”日志；`PRAGMA user_version` 不变；无重复列/重复表错误。
- **失败时记录什么**：第二次日志、实际 `user_version`、报错栈。

### D5 参考（P1）· 旧 userData（学蛙→StudyMate）迁移

- **操作**：仅当 `%APPDATA%\学蛙` 存在时：先备份，再启动安装版。
- **预期结果**：生成 `%APPDATA%\StudyMate\migration-from-xuewa.json`，内含 `from/to/backup/old/new/backupOk/copyOk/error`；`%APPDATA%\StudyMate-backup\学蛙-<时间戳>` 存在；新目录不覆盖已有新文件。
- **失败时记录什么**：marker 全文、备份目录、冲突文件、`main.log` 中 `[migrate-userdata]`。

### D6 参考（P1）· 自动化覆盖证据

- **操作**：
  ```powershell
  npm run test:core 2>&1 | Select-String -Pattern "迁移|回填|time_reliable|线索"
  ```
- **预期结果**：能看到 `历史桌面端对话按课程回填 time_reliable` 等用例通过；线索接口不泄露真假、逐轮点对等用例通过。
- **失败时记录什么**：用例名与断言输出。

> 依据：[db.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/db.mjs#L688-L713)、[p1-ask-flow.test.mjs](file:///workspace/StudyMate-toj9btnr/services/core/test/p1-ask-flow.test.mjs#L340-L370)、[migrate-userdata.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/migrate-userdata.ts#L33-L91)

---

## 7. 阶段 E：B 站桌面客户端抓帧

> 这一阶段接在“启动 1”后面做。桌面客户端走窗口抓帧，不走浏览器扩展的“满屏判定”；界面里的 `满屏判定` 指标主要对应扩展/网页链路，桌面端请看 `B 站客户端` 行、`本次采集` 与日志。

### E1 必过（P0）· 准备并开始课程

- **操作**：打开 B 站桌面客户端 → 进入课程 A → 最大化播放窗 → 打开 CC 字幕 → 播放；在 StudyMate 托盘选择 `B 站客户端采集 → 手动开启`（已授权则不再弹框）。
- **预期结果**：`课程` 页顶部出现课程名；`运行状态` 中 `B 站客户端` 显示 `已开启 · 采集中`；托盘提示 `StudyMate · B 站客户端：采集中：<窗口标题> · ASR：...`。
- **失败时记录什么**：客户端版本、窗口标题、是否选中了播放窗而不是首页、`main.log` 中 `[capture] 桌面客户端会话就绪` / `窗口` 行、托盘截图。

### E2 必过（P0）· 播放窗识别（不是首页）

- **操作**：保持 B 站客户端首页也开着，只让课程播放窗播放；观察采集标题。
- **预期结果**：选中的是课程播放窗（`Chrome_WidgetWin_1` 优先、面积大、标题非“哔哩哔哩…”首页），不是客户端首页；课程名正确。
- **失败时记录什么**：客户端所有窗口标题/类名（可用任务管理器或 Win32 工具）、`health.jsonl`、`main.log` 中 `桌面客户端会话就绪` 的 `title`、是否把首页静帧当课件。

### E3 必过（P0）· 课件页持续增加

- **操作**：让课程 A 正常翻页播放 3–5 分钟；观察 `课程` 页“本次采集”的 `课件 N 页`。
- **预期结果**：课件页数随翻页增加；`%LOCALAPPDATA%\CourseCompanion\captures\courses\<courseId>\` 下出现新图；日志“桌面客户端新增课件页”。
- **失败时记录什么**：页数前后值、日志 `新增课件页` / `丢弃帧`、`captures` 目录截图、`lastFrame` 的 `meanLuma/blackRatio/ham/changeRatio`。

### E4 必过（P0）· 同页去重与“更完整帧”替换

- **操作**：停在同一页 PPT 30–60 秒不动；再让讲师在同一页继续写字。
- **预期结果**：静止期间不重复新增页；同一页书写更完整时替换旧图，日志“同页书写更完整，已替换课件图”；页数不虚增。
- **失败时记录什么**：页数变化、日志 `same/update/new`、对应 `pageKey`、截图对比。

### E5 必过（P0）· 部分遮挡仍可采集

- **操作**：用另一个窗口遮住 B 站窗口约 50%–60% 面积，保持播放 10 秒。
- **预期结果**：采集不暂停（设计结论：部分遮挡 `meanLuma` 与无遮挡接近，黑帧率 0）；课件页仍可新增/更新。
- **失败时记录什么**：是否进入 `black`/`paused`、遮挡面积截图、`lastFrame` 数值、`health.jsonl` 状态变化。

### E6 必过（P0）· 完全遮挡 → 黑帧暂停

- **操作**：用全屏不透明窗口完全盖住 B 站播放窗 5–10 秒，再移开。
- **预期结果**：
  - 连续 2 帧满足 `blackRatio ≥ 0.88` 且 `meanLuma ≤ 8` 后，状态变为 `paused`，原因为 `black`；诊断显示 `已开启 · 已暂停 · black`，托盘显示 `已暂停（black）`。
  - 移开后 2–3 秒内恢复 `live`，继续采集。
- **失败时记录什么**：进入/恢复耗时、`lastFrame` 的 `meanLuma/blackRatio`、`health.jsonl` 中 `from/to`、是否把黑帧写进课件页。

### E7 必过（P0）· 最小化/托盘/虚拟桌面 → no-window 暂停

- **操作**：分别做三次，每次 8 秒后恢复：① 最小化播放窗；② 关闭到托盘；③ `Win+Ctrl+→` 切到另一个虚拟桌面。
- **预期结果**：三种情况均暂停，原因分别为 `minimized`、`tray-hidden`、`other-desktop`（找不到相关窗口时为 `no-window` 兜底）；恢复后 1–2 秒内自动续采，不需要重建会话。
- **失败时记录什么**：实际 reason、恢复耗时、`health.jsonl`、`main.log` 中 `已暂停` 行、是否丢会话。

### E8 参考（P1）· 锁屏

- **操作**：`Win+L` 锁屏 10 秒后解锁（注意远程桌面可能无法解锁，按现场条件做）。
- **预期结果**：锁屏期间暂停，原因 `locked`；解锁后恢复。
- **失败时记录什么**：是否暂停、恢复耗时、`powerMonitor` 日志。

### E9 参考（P1）· 清晰度/纯色门

- **操作**：播放到纯色过渡页、严重模糊页或加载页，观察“丢弃”计数。
- **预期结果**：质量门按 `minLaplacian=25`、`minUniqueColors=12`、`maxDominantRatio=0.985` 丢弃，UI 出现 `丢弃 N`（原因可能是 `blank`/`blur`）。
- **失败时记录什么**：丢弃原因、`qualityGate` 指标（若日志有）、页面截图。

### E10 必过（P0）· 当前 DPI 下裁剪正确

- **操作**：在作者常用缩放比（100%/125%/150%/175% 中任选）下重复 E3；观察课件图是否完整、无斜切/撕裂/播放器边框。
- **预期结果**：`measureLayout` 成功，无 `layout-failed:*`；课件图只含视频区，不含标题栏；宽高比正确。
- **失败时记录什么**：缩放比、`layout-failed` 原因（`titlebar/aspect/crop-empty/too-small/black`）、`%APPDATA%\StudyMate\desktop-client\layout-failed-<n>.png`、截图。

### E11 参考（P1）· 其他 DPI

- **操作**：把显示缩放依次改为 100%、125%、150%、175%，每次重启应用后重复 E10。
- **预期结果**：各缩放比下裁剪框与视频区一致；不出现 7–13px 偏移导致的裁边/越界。
- **失败时记录什么**：每个缩放比的截图、`layout-failed` 原因、显示器分辨率/缩放、`scaleFactor`。

### E12 参考（P1）· 原始帧开关（仅源码/开发）

- **操作**：
  ```powershell
  npm run dev:raw
  ```
- **预期结果**：`work\raw-frames\course-<id>\run-<时间>\frames\*.png`、`manifest.jsonl`、`run.json` 生成；只写整窗帧，不写音频。
- **失败时记录什么**：目录、首帧截图、`manifest.jsonl` 首行、是否误写进课程资料目录。

### E13 必过（P0）· 取证文件存在

- **操作**：
  ```powershell
  Get-Content "$env:APPDATA\StudyMate\desktop-client\health.jsonl" -Tail 30
  Get-Content "$env:LOCALAPPDATA\CourseCompanion\logs\main.log" -Tail 100
  ```
- **预期结果**：`health.jsonl` 包含 `live/paused` 与 reason 变化；`main.log` 包含采集/丢弃/新增页日志。失败时这些就是证据。
- **失败时记录什么**：两段日志原文、时间戳、对应截图。

> 依据：[driver.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/driver.ts#L59-L68)、[frame-guard.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/frame-guard.ts#L29-L43)、[hash.js](file:///workspace/StudyMate-toj9btnr/packages/capture/src/hash.js#L132-L137)、[window-state.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/window-state.ts#L259-L283)、[B站桌面客户端采集-风险排查与实现方案.md](file:///workspace/StudyMate-toj9btnr/docs/B站桌面客户端采集-风险排查与实现方案.md#L53-L77)

---

## 8. 阶段 F：OCR 与时间锚点

### F1 必过（P0）· Windows OCR 引擎可用

- **操作**：先用系统截图工具截一张含中文的图片，存为 `D:\shot.png`，然后：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\auto-exp\ocr-one.ps1 -Path D:\shot.png
  ```
- **预期结果**：输出 `{"ok":true,...}`，`text` 含可读中文，`chars > 0`。
- **失败时记录什么**：`{"ok":false,"reason":"no_engine"}` 表示系统 OCR 语言包不可用；记录 Windows 版本、语言包状态、PowerShell 报错；`main.log` 中 `OCR 引擎不可用`。

### F2 必过（P0）· 时间码 OCR 与“估算”口径

- **操作**：课程 A 播放到 5 分钟以后；打开悬浮窗 `课程重点` 或 `笔记本`，看时间码。
- **预期结果**：
  - 桌面端时间码带 `估算` 标记（悬浮窗 KPI 行 / 笔记本知识点行）。
  - `笔记本` 中 `复制时间码` 可用；提示包含“桌面端时间为 OCR 估算，精确跳转请用浏览器扩展或打开原片核对。”
  - 不出现“精确跳转”承诺。
- **失败时记录什么**：实际时间码与播放器时间差、`估算` 是否显示、复制出的文本、日志 `播放器读数 OCR 异常`。

### F3 必过（P0）· 时间读数与倍速

- **操作**：分别在 1x、1.5x、2x 播放 1 分钟，比较悬浮窗/课程页时间与播放器读数。
- **预期结果**：时间单调前进；倍速下不出现明显跳变/倒退；暂停时时间冻结；总时长识别后显示 `当前 / 总时长`。
- **失败时记录什么**：播放器时间、应用时间、倍速、差值、`main.log` 中 `播放器读数` / `时间` 行。

### F4 参考（P1）· 字幕带 OCR（无 CC 但有硬字幕）

- **操作**：切到课程 E（无 CC、画面带烧录字幕），播放 2–3 分钟；保持语音转写关闭。
- **预期结果**：`本次采集` 的字幕段数/字数增加；字幕来自画面底部 OCR，不是官方字幕；日志出现字幕 OCR 相关记录。
- **失败时记录什么**：字幕段数、截图、`main.log` 中 `字幕 OCR` / `区域 OCR` 异常、是否被 ASR 抢占。

### F5 参考（P1）· OCR 失败降级

- **操作**：在 OCR 不可用的环境（例如临时移除中文 OCR 语言包）重复 F2/F4；完成后恢复语言包。
- **预期结果**：只影响本次 OCR 读数/字幕，不影响抓帧与已有数据；界面不崩溃；日志明确 `no_engine` / `ps_failed` / `exec_failed`。
- **失败时记录什么**：日志、界面提示、是否影响采集状态、恢复语言包后的对比。

> 依据：[ocr.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/ocr.ts#L10-L58)、[ocr.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/ocr.ts#L136-L162)、[player-progress-ocr.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/player-progress-ocr.ts#L1-L65)、[helpers.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/course/helpers.ts#L48-L50)、[float-note.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/float-note.tsx#L266-L365)

---

## 9. 阶段 G：ASR 离线语音转写

### G1 必过（P0）· 模型就绪

- **操作**：托盘 → `无字幕时语音转写（ASR）` → `手动开启`（首次会弹音频授权）；打开 `课程` → `诊断`。
- **预期结果**：
  - `语音转写` 行显示 `已开启 · 待命 · 模型就绪`（或录音中）。
  - 托盘 ASR 状态不显示“模型未就绪”。
  - 安装版从 `resources\asr` 读取；源码运行从 `%APPDATA%\StudyMate\asr` 或 `CC_ASR_BIN/CC_ASR_MODEL/CC_ASR_TOKENS` 读取。
- **失败时记录什么**：诊断行原文、`%APPDATA%\StudyMate\asr` 目录、安装目录 `resources\asr`、`main.log` 中 `[asr]` 行、模型来源（env/bundled/userData）。

### G2 必过（P0）· 无字幕自动转写

- **操作**：切到课程 B（关闭 CC），播放 2–3 分钟；保持 ASR `自动（检测到无字幕时）`。
- **预期结果**：
  - 连续 60 秒无居中字幕且有效采样 ≥30 后，自动开启转写；日志“无字幕自动转写已开启”。
  - `语音转写` 变为 `录音中`；ASR 分片入队日志出现；不因无字幕而空白。
  - 字幕段/字数逐步增加，知识点能在有密钥时生成。
- **失败时记录什么**：等待时长、`subtitleTracker.confirmed` 是否触发、`[asr] 分片入队/分片静音跳过/转写结果为空`、模型状态、音频授权是否勾选。

### G3 必过（P0）· 字幕优先让位

- **操作**：在课程 B 中途打开 CC（或切到课程 A）；观察 ASR。
- **预期结果**：检测到字幕/覆盖率达到 0.6 后，自动暂停转写，日志“字幕覆盖充足，暂停语音转写”或“检测到字幕，自动暂停语音转写”；字幕改用官方/CC 路径，不重复转写。
- **失败时记录什么**：覆盖率数值、实际日志、是否同时写两份字幕、ASR 是否继续跑。

### G4 参考（P1）· 静音跳过与长时间无语音停止

- **操作**：播放一段长时间无讲解的画面（或静音）10 分钟以上。
- **预期结果**：静音分片跳过；连续 10 分钟无有效语音自动停止并提示，日志“自动转写连续 10 分钟无有效语音，已停止”；恢复讲解后可再次开启。
- **失败时记录什么**：静音/有声统计、停止时间、日志、是否误停正常讲解。

### G5 必过（P0）· 安装包未带模型时的降级

- **操作**：用 `node tools\package.mjs --no-asr` 打包（或源码运行且 `resources/asr`、`%APPDATA%\StudyMate\asr` 都没有），打开诊断。
- **预期结果**：`语音转写` 显示 `模型未安装`/`模型未就绪`；不会静默失败；有网络时按授权下载到 `%APPDATA%\StudyMate\asr`，托盘显示“模型下载 X%”。
- **失败时记录什么**：诊断行、托盘提示、下载 URL/HTTP 状态、磁盘空间、`[asr] ASR 模型下载失败` 错误。

### G6 参考（P1）· 转写质量抽查

- **操作**：挑 3 段转写，和原视频口述对照。
- **预期结果**：专业术语基本正确；同音错字可接受但不应大面积胡编；无字幕时也能形成可读段落。
- **失败时记录什么**：时间点、原文、转写文本、模型版本、是否噪声/音乐导致。

### G7 必过（P0）· 隐私与进程证据

- **操作**：转写时观察任务管理器；结束后检查临时文件。
- **预期结果**：`sherpa-onnx-offline.exe` 子进程按分片启动/退出；临时 wav 在转写后清理；不上传音频（只在本机）。
- **失败时记录什么**：残留进程、临时 wav 路径/大小、网络连接（如有）、`main.log` 中 `ASR 字幕入库`。

> 依据：[asr-models.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/asr-models.ts#L14-L131)、[asr-service.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/asr-service.ts#L325-L412)、[asr-service.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/asr-service.ts#L699-L725)、[subtitle-lines.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/subtitle-lines.ts#L81-L135)、[helpers.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/course/helpers.ts#L151-L176)

---

## 10. 阶段 H：Word（docx）导出（启动 2）

> 这里验的是 `资料 → 学习产出 → 学习资料包`，包含 3 个 Word 文件。它与“复习页面的状态机”不是同一个东西：`复习计划.docx` 是静态文档，复习页面另有自己的数据库与轮次。

### H1 必过（P0）· 前置数据

- **操作**：课程 A 已有有效知识点（`知识点 done/total` 不为 0），打开 `资料` 页。
- **预期结果**：`学习产出` 卡片显示“学习资料包”及“尚未生成 · Word：结构化笔记 / 学习计划 / 复习计划”；按钮为 `生成学习资料包`。
- **失败时记录什么**：有效知识点数、`p2.pipeline` 状态、是否没有密钥、`pack.mjs` 报错。

### H2 必过（P0）· 生成三个 Word 文件

- **操作**：点 `生成学习资料包`；等待进度条完成。
- **预期结果**：
  - 进度条显示“正在生成…”、已用/预计秒数；完成后显示 `3 个 Word 文件 · <大小> · 已是最新`。
  - 出现 `打开结构化笔记`、`打开学习计划`、`打开复习计划` 三个按钮。
  - 文件位于 `%USERPROFILE%\Documents\CourseCompanion\courses\<日期>_<课程名>_<指纹12>\artifacts\`，文件名分别为 `结构化笔记.docx`、`学习计划.docx`、`复习计划.docx`（或 `CC_LIBRARY_DIR` 指定目录）。
- **失败时记录什么**：进度卡住的位置、`[pack]` 日志、`pack.data.json`、产物目录截图、文件大小、Word 是否报损坏。

### H3 必过（P0）· 三个文件可打开且内容对得上

- **操作**：依次点三个“打开…”按钮；用 Word/WPS 打开。
- **预期结果**：
  - 三个文件都能打开，不提示修复。
  - `结构化笔记.docx`：按知识点分标题；每个知识点标题下有位置/时间信息；结论后带 `[t:...]`（字幕）或 `[b:...]`（板书）证据编号；板书/代码原图最多内联 10 张。
  - `学习计划.docx`、`复习计划.docx`：章节与知识点对应，不是空模板。
- **失败时记录什么**：文件名/大小、Word 报错、乱码/缺图、证据编号缺失的段落、`pack` 日志中的模型错误。

### H4 必过（P0）· 幂等复用

- **操作**：不改知识点，再点一次按钮（或刷新后点“已是最新，可直接打开”）。
- **预期结果**：不重复调用模型；按钮显示 `已是最新，可直接打开`；`pack.data.json` 的 `rev` 不变；界面显示 `已是最新`。
- **失败时记录什么**：是否重新调用模型（用量页/日志）、`rev` 前后值、文件 mtime 是否变化。

### H5 必过（P0）· 知识点变化后标记过期

- **操作**：让课程新增知识点（继续播放/重建知识点），回到 `资料` 页。
- **预期结果**：`学习资料包` 显示 `有更新`；按钮变 `更新学习资料包`；点击后重新生成，恢复 `已是最新`。
- **失败时记录什么**：知识点数变化、`rev`、按钮文案、是否自动覆盖正在看的文件。

### H6 必过（P0）· 文件被 Word 占用

- **操作**：用 Word 打开 `结构化笔记.docx` 并保持打开；回到 StudyMate 点 `更新学习资料包`。
- **预期结果**：不覆盖正在看的文件；在 artifacts 目录生成带时间戳的副本，如 `结构化笔记_<unix秒>.docx`；应用不崩溃。
- **失败时记录什么**：实际错误码（`EBUSY`/`EPERM`）、是否生成副本、原文件是否被破坏、日志 `[pack]`。

### H7 必过（P0）· 打开产物文件夹

- **操作**：点 `打开产物文件夹`。
- **预期结果**：资源管理器打开该课程的 `artifacts` 目录，路径与 H2 一致。
- **失败时记录什么**：实际打开的目录、`revealArtifacts` 返回的 message、课程是否已关联。

### H8 参考（P1）· 旧 Markdown 产物不计入

- **操作**：准备一门只有旧 `.md` 笔记的课程，打开 `资料` 页。
- **预期结果**：不把 `.md` 当成 Word 产物；显示 `尚未生成`；生成后写 `.docx`。
- **失败时记录什么**：旧文件路径、界面状态、数据库 `artifact` 行。

> 依据：[pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L27-L38)、[pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L705-L718)、[pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L1043-L1109)、[achievements.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/achievements.tsx#L1908-L2017)

---

## 11. 阶段 I：复习线索推理 M1 与四轮复习

> 代码里没有 `M1` 字样；对应实现是 `review.mjs` 的线索推理（表 v12 `review_clue`、v13 `round_index`）与四轮状态机。线索轮数由知识点数量决定：≤6 个 2 轮、≤12 个 3 轮、>12 个 4 轮；每轮 4–6 条成立线索 + 2–3 条同课程干扰项。

### I1 必过（P0）· 进入复习

- **操作**：打开 `复习` 页；课程 C 应已到期（D+1）。
- **预期结果**：页面标题 `复习`，说明“间隔重复 · D+1 / D+3 / D+7 / D+15；当天全部任务完成才算打卡。”；`今日任务` 出现课程 C，按钮 `开始复习` 或 `继续复习`。
- **失败时记录什么**：课程是否有 notes 产物、笔记生成时间、`review_plan`/`review_task` 行、是否被 D8 存量名单挡住（存量课程只放行 ID 19/38/45）、日期。

### I2 必过（P0）· 第 1 轮任务顺序

- **操作**：点 `开始复习`。
- **预期结果**：执行器标题为课程名；顶部显示 `第 1 轮 · 原定 <日期> · 已完成 0/3 步`；步骤依次为 `线索推理`、`思维导图`、`费曼讲解`。
- **失败时记录什么**：实际步骤名/顺序、轮次、`ROUND_TASKS` 对应行、`review_task` 数据。

### I3 必过（P0）· 线索推理界面

- **操作**：点 `线索推理` 步骤。
- **预期结果**：标题 `线索推理`，说明“点出本轮成立的线索；每点对一条，它就会连入下方的线索链。”；右上显示 `第 X/Y 轮` 与 `本轮 <已点对>/<成立数>`；中间是散落的气泡线索；下方是 `线索链`。
- **失败时记录什么**：轮次/计数、气泡数、是否空白（`这一轮暂时没有可用线索，请稍后重建知识点。`）、截图。

### I4 必过（P0）· 点对线索

- **操作**：点一条确实成立的线索。
- **预期结果**：气泡播放消失动效并连入 `线索链`；`本轮` 计数 +1；`线索链` 计数 +1；不弹错误。
- **失败时记录什么**：被点线索文本、接口返回、链上是否新增、`review_clue_attempt` 行。

### I5 必过（P0）· 点错线索只给温和提示

- **操作**：点一条干扰线索。
- **预期结果**：气泡保留；出现温和提示（四选一，例如“这条线索还差一点，再回原文里核对一下。”）；不显示“错误/不成立”这类直接泄露真假的信息；不扣分、不结束任务。
- **失败时记录什么**：提示原文、气泡是否消失、是否出现 `is_valid`/`valid`/`reason` 字段、`review_clue_attempt` 的 `is_correct=0` 行。

### I6 必过（P0）· 本轮完成 → 下一轮

- **操作**：把本轮所有成立线索都点对。
- **预期结果**：出现 `第 X 轮完成 · 思路推进`；自动加载下一轮，`第 X+1/Y 轮` 变化；已点对的线索不再出现；未点对的干扰项不阻塞推进。
- **失败时记录什么**：本轮成立数、点对数、`roundAdvanced` 返回、`review_clue.round_index`、是否重复生成同一句。

### I7 必过（P0）· 整个线索任务完成

- **操作**：点完所有轮次的成立线索。
- **预期结果**：出现 `线索链已全部成立`；任务自动完成并回到执行器；`线索推理` 步骤打勾。
- **失败时记录什么**：`taskCompleted`、`review_task.status`、`review_clue_attempt`、是否卡在最后一轮。

### I8 必过（P0）· 暂停与续接

- **操作**：在线索中途点 `暂停并退出`；回到复习页点 `继续复习`。
- **预期结果**：回到原轮次与原步骤；已点对的线索仍为已解决；气泡布局稳定（同一任务/轮次/窗口尺寸下坐标一致）；不重新从头生成。
- **失败时记录什么**：暂停前后轮次/已点数、`review_round.current_task_id`、截图对比、是否重复调用模型。

### I9 必过（P0）· AI 线索与本地兜底

- **操作**：有密钥时完成第 1 轮线索；进入第 2 轮前，在 设置 → 服务 → `清除` 密钥，再完成第 2 轮线索（或另找一门到期课程）。
- **预期结果**：
  - 有密钥：第 1 轮日志 `AI 线索完成`，`review_clue.source_model` 为模型名（如 `deepseek-chat`）。
  - 无密钥或 AI 不合格：第 2 轮自动用本地线索，`source_model='local'`；成立线索来自知识点要点，干扰线索借用同课程其他知识点。
  - 两种情况都不泄露真假给作答接口。
- **失败时记录什么**：`review_clue` 的 `source_model/text/is_valid`、`[review] AI 线索完成` 日志、`AI 线索生成失败，使用本地线索` 日志、模型返回 JSON。

### I10 必过（P0）· 今日打卡

- **操作**：确保当天没有其他到期课程（或把其他到期课程也完成）；完成课程 C 第 1 轮的全部 3 个步骤（线索推理、思维导图、费曼讲解）。
- **预期结果**：出现 `YYYY-MM-DD 已打卡` 的印章/toast；复习页月历当天显示 `已打卡`；`今日任务` 该课程消失或标记完成。
- **失败时记录什么**：`review_checkin` 行、当天所有课程任务是否完成、`review_task.day_key`、是否只完成部分任务。

### I11 参考（P1）· 同月补卡与跨月不补

- **操作**：用课程 D（逾期 1–3 天）完成该轮；再把系统日期改到下个月，完成一门上月逾期课程（或直接用测试库构造）。
- **预期结果**：同月逾期完成 → toast `已补 <日期> 的打卡`，月历该日显示 `已补卡`；跨月完成 → 只推进复习进度，不回补原日期。
- **失败时记录什么**：原定日期、完成日期、`review_checkin.backfilled`、月历文案、系统日期。

### I12 必过（P0）· 四轮完成与数据清理

- **操作**：按 D+1/D+3/D+7/D+15 依次完成 4 轮（可改系统日期推进；每次改完重启应用并记录实际日期）。
- **预期结果**：
  - 第 2/3 轮任务为 `思维导图`、`专项练习`；第 4 轮包含 `线索推理`、`思维导图`、`费曼讲解`、`专项练习`、`总结复盘`。
  - 第 4 轮完成出现 `完成复习`；复习页 `完整计划` 中该课程显示 `已完成复习`。
  - 清理复习数据（`review_plan/round/task/clue/attempt` 等），但保留笔记产物、`复习导图-第N轮.json`、`review_completion` 与打卡记录。
- **失败时记录什么**：每轮完成日期、`review_completion` 行、复习表剩余行数、笔记/导图文件是否仍在、是否误删笔记。

### I13 参考（P1）· 线索质量抽查

- **操作**：每轮抽 3 条成立线索与 2 条干扰线索，对照原文/知识点。
- **预期结果**：成立线索能被本轮材料直接支撑；干扰线索来自同课程相邻知识点、换条件/倒因果/漏限定，不是无中生有；同一轮无明显重复。
- **失败时记录什么**：线索文本、对应 kpId、原文、模型名、是否重复、字数（AI 要求 18–60 字）。

> 依据：[review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L17-L63)、[review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L1114-L1159)、[review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L1355-L1466)、[review.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/review.tsx#L929-L1041)、[review.tsx](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/review.tsx#L1948-L1964)

---

## 12. 阶段 J：墨墨 v2（墨墨 3D）GPU 基准

> 代码入口是 `--moling-demo`。它会自己创建桌宠窗口、截一系列图、把 `fpsSample` / `fpsWorkbench` / `probe` / `seam` 写进 `demo.json`，然后退出。这个基准不设硬性 FPS 门槛，结构项必过，数值项按参考记录并和硬件一起留档。

### J1 必过（P0）· 运行基准（安装版）

- **操作**：
  ```powershell
  & "$env:LOCALAPPDATA\Programs\StudyMate\StudyMate.exe" --moling-demo
  ```
  等待进程自行退出。
- **预期结果**：
  - 生成的 `demo.json` 位于 `%TEMP%\cc-moling-demo\verify\moling\demo.json`。
  - `%LOCALAPPDATA%\CourseCompanion\logs\main.log` 出现 `[moling-demo] 墨墨预览完成`。
  - 进程退出码 0，无崩溃。
- **失败时记录什么**：完整命令、退出码、`main.log` 中 `[moling-demo]` 行、`%TEMP%\cc-moling-demo` 目录、GPU 型号/驱动。

### J2 参考（P1）· 运行基准（源码）

- **操作**：
  ```powershell
  cd apps\desktop
  npx electron-vite build
  npx electron . --moling-demo
  ```
- **预期结果**：`demo.json` 位于 `work\verify\moling\demo.json`；日志同上。
- **失败时记录什么**：构建错误、Electron 版本、`main.log`、`demo.json` 是否存在。

### J3 必过（P0）· 结构项：WebGL2 生效

- **操作**：
  ```powershell
  $d = Get-Content "$env:TEMP\cc-moling-demo\verify\moling\demo.json" -Raw | ConvertFrom-Json
  $d.probe
  ```
- **预期结果**：`canvas = true`；`width > 0`、`height > 0`；`fallback2d = false`（走 WebGL2，而不是 Canvas2D 回退）。
- **失败时记录什么**：`probe` 全文、`app.getGPUFeatureStatus()` 的 `webgl2`、是否启用了硬件加速、显卡驱动版本。

### J4 参考（P1）· FPS 对照

- **操作**：
  ```powershell
  $d = Get-Content "$env:TEMP\cc-moling-demo\verify\moling\demo.json" -Raw | ConvertFrom-Json
  "overlay fps = $($d.fpsSample)"
  "workbench fps = $($d.fpsWorkbench)"
  ```
- **预期结果**：两者均 > 0；`fpsSample` 与工作台对照处于同一量级，不出现“工作台 60、桌宠个位数”的明显异常。不设固定阈值，按实际记录。
- **失败时记录什么**：两个数值、显示器刷新率、分辨率/缩放、GPU 型号驱动、是否有 HDR/多屏、是否被其他全屏窗口遮挡。

### J5 必过（P0）· 截图产物齐全

- **操作**：
  ```powershell
  Get-ChildItem "$env:TEMP\cc-moling-demo\verify\moling" | Select-Object Name,Length
  ```
- **预期结果**：至少存在 `01-moling-idle.png`、`02-moling-white.png`、`03-moling-black.png`、`30-moling-click.png`、`40-moling-drag.png`、`41-moling-drag-release.png`、`50-moling-switch-back.png`、`60-momo-moon.png`、`61-momo-pond.png`、`70-planet-pond.png`、`71-planet-moon.png`、`80-momo-back-moon.png`、`81-momo-breath-a.png`、`82-momo-breath-b.png`（部分带 `-4x.png`）。
- **失败时记录什么**：缺失文件、0 字节文件、`demo.json` 中 `shots` 路径、对应日志。

### J6 参考（P1）· 白/黑底透明合成

- **操作**：看 `02-moling-white.png` 与 `03-moling-black.png`。
- **预期结果**：白底/黑底边缘没有明显白边、黑边、矩形底；半透明边缘自然。
- **失败时记录什么**：截图、缩放比、GPU 驱动、是否开了系统 HDR。

### J7 必过（P0）· 形象切换后 WebGL 上下文重建

- **操作**：看 `demo.json` 的 `frogProbe`、`backProbe`，以及 `50-moling-switch-back.png`。
- **预期结果**：切到经典形象时 `hasMolingStage=false`；切回墨墨后 `hasMolingStage=true`、`canvas=true`、`width>0`；没有旧画布残留/空白。
- **失败时记录什么**：两个 probe 全文、截图、`main.log` 中 `[moling]`/`[pet]` 行、是否 WebGL context lost。

### J8 参考（P1）· 接缝与呼吸

- **操作**：
  ```powershell
  $d = Get-Content "$env:TEMP\cc-moling-demo\verify\moling\demo.json" -Raw | ConvertFrom-Json
  $d.seam
  ```
  并看 `81-momo-breath-a.png`、`82-momo-breath-b.png`。
- **预期结果**：`seam.a/b/c` 非空；`seam.sweep.maxBody/maxHand/maxGapDrift` 为数值；呼吸两个相位手未脱离身体、无明显接缝。
- **失败时记录什么**：`seam` 全文、两张截图、GPU/缩放、是否开启减少动态效果。

### J9 必过（P0）· 硬件与系统信息留档

- **操作**：
  ```powershell
  Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,CurrentRefreshRate
  Get-CimInstance Win32_DesktopMonitor | Select-Object ScreenWidth,ScreenHeight
  Get-ItemProperty 'HKCU:\Control Panel\Desktop\WindowMetrics' -Name AppliedDPI
  ```
- **预期结果**：把 GPU、驱动、刷新率、分辨率、DPI 写入验收报告，和 J4/J8 数值放在一起。
- **失败时记录什么**：命令报错、远程桌面/虚拟机环境、是否使用核显/独显切换。

> 依据：[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L2764-L2770)、[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L2814-L2845)、[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L3124-L3134)、[pipeline.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/moling/pipeline.ts#L97-L107)、[fallback.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/renderer/src/moling/fallback.ts#L1-L16)

---

## 13. 阶段 K：卸载、升级与隐私边界

### K1 必过（P0）· 升级/重装不丢数据

- **操作**：在已有数据上覆盖安装新版；启动后检查课程、笔记、复习计划、设置、密钥。
- **预期结果**：数据与设置保留；数据库版本升到当前迁移头；密钥仍在但日志只显示掩码（`sk-****xxxx`）。
- **失败时记录什么**：升级前后列表、数据库备份、`llm.json` 是否存在（不要贴密钥）、迁移日志。

### K2 必过（P0）· 卸载后的数据边界

- **操作**：卸载后检查 `%APPDATA%\StudyMate`、`%LOCALAPPDATA%\CourseCompanion`。
- **预期结果**：安装目录/快捷方式删除；用户数据默认保留；重新安装后能继续用。
- **失败时记录什么**：残留目录/注册表、是否误删用户数据、卸载日志。

### K3 必过（P0）· 日志不泄露密钥与 token

- **操作**：
  ```powershell
  Select-String -Path "$env:LOCALAPPDATA\CourseCompanion\logs\*.log" -Pattern "sk-[A-Za-z0-9]{16,}","`"token`":`"","pairingCode","pairing_code","PAIRING_CODE" | Select-Object -First 30
  ```
- **预期结果**：不出现完整 DeepSeek 密钥；不出现 `endpoint.json` 的运行时 token 明文；配对码最多出现“已生成/已换绑”之类状态。命中 `promptTokens` / `tokens` 属于用量统计，不是泄露。
- **失败时记录什么**：命中的文件名/行号/脱敏后的片段；立即按 SECURITY.md 走私密渠道，不要开公开 Issue。

### K4 参考（P1）· 本机服务鉴权探针

- **操作**：应用运行且本地服务已连接时：
  ```powershell
  npm run probe
  ```
- **预期结果**：输出 `[probe] 鉴权通过`，随后返回 `core.health` 响应；没有 token 时不能通过。
- **失败时记录什么**：`endpoint.json` 是否存在、WebSocket 错误、是否被防火墙拦截、端口 17890 是否被占用。

> 依据：[core-client.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/core-client.ts#L351-L400)、[llm.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/llm.mjs#L42-L51)、[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L1241-L1280)、[SECURITY.md](file:///workspace/StudyMate-toj9btnr/SECURITY.md)

---

## 14. 必过项勾选表（发版前逐项打勾）

| ID | 必过项 | 结果 |
|---|---|---|
| A1 | `npm ci` 成功，Node ≥ 22.5 | ☐ |
| A2 | `npm run test:core` 37/37 | ☐ |
| A3 | `npm run test:shared` 14/14 | ☐ |
| A4 | `typecheck` + `build:web` 通过 | ☐ |
| B1 | `package:win` 出安装包且 ASR 已内置 | ☐ |
| B3 | 安装向导/快捷方式/SmartScreen 符合预期 | ☐ |
| B4 | 安装目录 core/node/asr 齐全，node:sqlite 可用 | ☐ |
| B5 | 首启本地服务连接、四个数据路径生成 | ☐ |
| B6 | 覆盖升级保留数据 | ☐ |
| C1 | 无密钥边界正确 | ☐ |
| C2 | 密钥保存/测试连接/保存位置正确 | ☐ |
| C3 | 托盘菜单项齐全，单击切换桌宠 | ☐ |
| C4 | 采集/ASR 原生授权框文案正确 | ☐ |
| C5 | 悬浮窗面板元素齐全 | ☐ |
| C6 | 命中区穿透正确 | ☐ |
| C7 | 全屏让位与归位 | ☐ |
| C9 | 设置六分栏与即时保存 | ☐ |
| C10 | 允许录屏与截图开关生效 | ☐ |
| D1 | 代码迁移头与安装包一致 | ☐ |
| D2 | 现场库 `user_version` 与关键列正确 | ☐ |
| D3 | 模拟 v13→v14 迁移成功且回填正确 | ☐ |
| D4 | 迁移幂等 | ☐ |
| E1 | 桌面客户端会话进入采集中 | ☐ |
| E2 | 选中的是播放窗不是首页 | ☐ |
| E3 | 课件页持续增加并落盘 | ☐ |
| E4 | 同页去重/更完整帧替换 | ☐ |
| E5 | 部分遮挡不停采 | ☐ |
| E6 | 完全遮挡黑帧暂停并自动恢复 | ☐ |
| E7 | 最小化/托盘/虚拟桌面 no-window 暂停并恢复 | ☐ |
| E10 | 当前 DPI 裁剪正确 | ☐ |
| E13 | `health.jsonl` 与 `main.log` 取证可用 | ☐ |
| F1 | Windows OCR 引擎可用 | ☐ |
| F2 | 时间码 OCR + `估算` 口径 | ☐ |
| F3 | 倍速下时间单调、暂停冻结 | ☐ |
| G1 | ASR 模型就绪 | ☐ |
| G2 | 无字幕自动转写并入库 | ☐ |
| G3 | 有字幕时 ASR 让位 | ☐ |
| G5 | 无模型时明确降级 | ☐ |
| G7 | 转写子进程/临时文件可解释 | ☐ |
| H1 | 资料包前置数据正确 | ☐ |
| H2 | 生成 3 个 Word 且路径正确 | ☐ |
| H3 | 三个 Word 可打开、内容有证据 | ☐ |
| H4 | 幂等复用 | ☐ |
| H5 | 知识点变化后标记过期并可更新 | ☐ |
| H6 | 文件被占用时生成时间戳副本 | ☐ |
| H7 | 打开产物文件夹 | ☐ |
| I1 | 复习今日任务出现 | ☐ |
| I2 | 第 1 轮步骤顺序正确 | ☐ |
| I3 | 线索界面元素齐全 | ☐ |
| I4 | 点对线索入链 | ☐ |
| I5 | 点错只给温和提示、不泄露真假 | ☐ |
| I6 | 本轮完成推进下一轮 | ☐ |
| I7 | 线索任务完成 | ☐ |
| I8 | 暂停续接不丢进度 | ☐ |
| I9 | AI/本地线索来源可区分 | ☐ |
| I10 | 当天全部任务完成才打卡 | ☐ |
| I12 | 四轮完成清理复习数据但保留笔记/导图/完成记录 | ☐ |
| J1 | `--moling-demo` 正常退出并写 `demo.json` | ☐ |
| J3 | WebGL2 生效，`fallback2d=false` | ☐ |
| J5 | 基准截图齐全 | ☐ |
| J7 | 形象切换后上下文重建 | ☐ |
| J9 | GPU/驱动/刷新率/DPI 留档 | ☐ |
| K1 | 升级不丢数据 | ☐ |
| K2 | 卸载保留用户数据 | ☐ |
| K3 | 日志无完整密钥/token | ☐ |

---

## 15. 失败记录模板与一键取证

每个失败项至少记录：

1. **步骤 ID**：如 `E6`
2. **版本/分支/commit**：`0.6.43 / 9484af3`（或你的分支）
3. **机器**：Windows 版本、CPU/GPU、驱动、内存、分辨率与缩放、是否多屏/远程桌面
4. **操作**：实际点了什么、命令是什么
5. **实际结果**：界面文案、错误码、耗时
6. **预期结果**：引用本清单对应条目
7. **证据**：截图/录屏、`main.log`、`core.log`、`health.jsonl`、`demo.json`、数据库行
8. **复现率**：x/y
9. **是否必过**：P0/P1

一键取证（在 StudyMate 关闭或运行中均可，尽量在失败后立刻执行）：

```powershell
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$out = "$env:USERPROFILE\Desktop\StudyMate-evidence-$stamp"
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item "$env:LOCALAPPDATA\CourseCompanion\logs\*.log" $out -ErrorAction SilentlyContinue
Copy-Item "$env:APPDATA\StudyMate\desktop-client\health.jsonl" $out -ErrorAction SilentlyContinue
Copy-Item "$env:APPDATA\StudyMate\llm.json" "$out\llm.redacted.json" -ErrorAction SilentlyContinue
Copy-Item "$env:APPDATA\StudyMate\pet-settings.json" $out -ErrorAction SilentlyContinue
Copy-Item "$env:APPDATA\StudyMate\workbench-settings.json" $out -ErrorAction SilentlyContinue
Copy-Item "$env:APPDATA\StudyMate\automation.json" $out -ErrorAction SilentlyContinue
Copy-Item "$env:TEMP\cc-moling-demo\verify\moling\demo.json" $out -ErrorAction SilentlyContinue
Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,CurrentRefreshRate | Out-File "$out\gpu.txt"
Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber | Out-File "$out\os.txt"
Get-ItemProperty 'HKCU:\Control Panel\Desktop\WindowMetrics' -Name AppliedDPI | Out-File "$out\dpi.txt"
Write-Host "证据目录：$out"
```

> 注意：`llm.json` 虽已重命名，仍含密钥；对外发之前先删除或把 key 替换成 `<redacted>`。日志只应出现掩码，若出现完整密钥按安全问题处理。

---

## 16. 代码依据索引（便于复核，不必逐条读）

| 主题 | 依据 |
|---|---|
| 根命令 | [package.json](file:///workspace/StudyMate-toj9btnr/package.json#L20-L30) |
| 安装/首启说明 | [README.md](file:///workspace/StudyMate-toj9btnr/README.md#L100-L121) |
| NSIS 与内置资源 | [electron-builder.yml](file:///workspace/StudyMate-toj9btnr/tools/electron-builder.yml#L15-L43) |
| 打包前置与 ASR | [package.mjs](file:///workspace/StudyMate-toj9btnr/tools/package.mjs#L72-L227) |
| 数据路径与端口 | [logger.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/logger.ts#L5-L11)、[index.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/index.mjs#L43-L51) |
| 迁移头与 SQL | [db.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/db.mjs#L699-L713) |
| 旧 userData 迁移 | [migrate-userdata.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/migrate-userdata.ts#L33-L91) |
| 托盘菜单 | [tray.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/tray.ts#L58-L167) |
| 采集/ASR 授权 | [automation-control.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/automation-control.ts#L22-L90) |
| 悬浮窗/穿透 | [windows.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/windows.ts#L894-L988) |
| 全屏让位 | [topmost.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/topmost.ts#L121-L139) |
| 抓帧驱动 | [driver.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/driver.ts#L59-L68)、[driver.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/driver.ts#L1101-L1208) |
| 黑帧/冻结阈值 | [frame-guard.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/frame-guard.ts#L29-L43) |
| 清晰度门 | [hash.js](file:///workspace/StudyMate-toj9btnr/packages/capture/src/hash.js#L132-L163) |
| 窗口选择 | [window-state.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/window-state.ts#L259-L283) |
| OCR | [ocr.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/ocr.ts#L10-L58) |
| ASR 模型与转写 | [asr-models.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/asr-models.ts#L14-L131)、[asr-service.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/desktop-client/asr-service.ts#L699-L725) |
| docx 导出 | [pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L27-L38)、[pack.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/pack.mjs#L1043-L1109) |
| 复习状态机/线索 | [review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L17-L63)、[review.mjs](file:///workspace/StudyMate-toj9btnr/services/core/src/review.mjs#L1355-L1466) |
| 墨墨基准 | [index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L2764-L2770)、[index.ts](file:///workspace/StudyMate-toj9btnr/apps/desktop/src/main/index.ts#L3124-L3134) |
