# StudyMate main 产品 + 技术复盘（2026-12-16）

> 只读复盘：未修改任何被跟踪文件。为核对构建产物体积与类型检查，本地临时安装了依赖并跑了一次 `build:web`（`node_modules/`、`apps/web/dist/` 均被 `.gitignore` 覆盖，核对后已清理）。
> 文中 Windows 抓帧 / OCR / ASR / 打包相关结论统一标注「需真机验证」。

---

## 0. 核对口径与基线

| 项 | 值 |
|---|---|
| 仓库 | github.com/niuniuxx103/StudyMate（main） |
| 核对时 HEAD | `700d706`（ci: 补装 Linux 的 rollup 原生包，2026-12-16 01:02 +0800） |
| 最新 Release | `v0.6.43`，tag 指向 `bbdc852`（2026-12-15 19:02 +0800） |
| tag 与 HEAD 距离 | HEAD 比 tag 多 6 个提交（清理真实数据、官网改版、CI 修正） |
| 版本号一致性 | `package.json` / `@cc/desktop` / `@cc/web` = 0.6.43；扩展 manifest = 0.2.18 ✅ |

### 0.1 本轮实测动作与结果

| 动作 | 命令 | 结果 |
|---|---|---|
| 拉最新 main | `git fetch --unshallow origin` | 16 个提交、2 个 tag（v0.6.42 / v0.6.43） |
| core 测试 | `npm run test:core` | **46 / 46 通过**（node v22.23.4） |
| 桌面端类型检查 | `npm run typecheck`（`tsc -p tsconfig.json`） | **0 错误** |
| Web + 官网构建 | `npm run build:web` | 成功，`dist` **95 个文件**（官网 9 + 工作台 86），共 7.1 MB |
| 三个 Release 资产 | 逐个下载后 `sha256sum` | **三份全部一致**（见下表） |
| CI 现状 | Actions 页面 | 最近两次 `completed success`（API 被限流，改用页面核对） |

### 0.2 Release v0.6.43 三资产核对（2026-12-16 实测）

| 文件 | 大小（Release 声明 / 实测） | Release 正文 SHA256 | 本地实测 | 结论 |
|---|---|---|---|---|
| `StudyMate-0.6.43-setup.exe` | 287,486,919 B / 287,486,919 B | BF233C8D…E15F36 | `bf233c8d590901013b1bf4cbc5845626283882d938b87d9128057366f4e15f36` | ✅ 一致 |
| `StudyMate-0.6.43-portable-win-x64.zip` | 336,581,965 B / 336,581,965 B | 3954B132…D04B47 | `3954b132d9089b8b081dbcedadea97777c859549b8e45d5592329b8499d04b47` | ✅ 一致 |
| `StudyMate-extension-0.2.18.zip` | 71,918 B / 71,918 B | 114D864C…6DCCCD8 | `114d864c1ce5099131bca50c5ac8347b40e9b6aba4f43908c3363c6d9d6cccd8` | ✅ 一致 |

- 三件资产齐全、命名与 README / 官网描述一致；`releases/latest` 302 → `v0.6.43`，指向正确。
- 缺口不在「有没有」，而在「指向方式」与「可追溯性」：见 P2-3、P1-2。

---

## 1. 仍然存在的问题

### P0

#### P0-1 真实课程数据仍在公开仓库的**历史**与 **v0.6.43 tag 源码包**里（README 承诺不成立）

- **状态：部分修复（HEAD 已清，历史与 tag 未清）**
- 证据：
  - `git ls-files | grep sample.json` → 无输出（HEAD 干净）✅
  - `git rev-list --objects --all | grep sample.json` → `a6df51c… apps/web/src/data/sample.json`（504 KB）
  - `git ls-tree v0.6.43 apps/web/src/data/` → 仍含该文件（tag 源码包会一起下发）
  - 该 blob 内容实测：31 门真实课程（如「算法讲解069【必备】从递归入手三维动态规划」「springboot(2026)从入门到精通」）、913 条用量记录、知识点、字幕、**真实对话正文**（含用户提问与回答预览）、复习计划与资料目录名（含日期与差的字节数）。
  - `README.md:151` 明确写「仓库本身不含任何真实课程数据、数据库快照与密钥」——该句当前不成立。
- 影响：与「数据只保存在本机」的产品边界直接冲突；任何 clone 或下载 v0.6.43 源码包的人都拿得到。属对外承诺级别的问题，不是普通 bug。
- 修复只有一条路，且不可逆、需 owner 决策：`git filter-repo`（或 BFG）清除 `apps/web/src/data/sample.json` 全部历史 → force push → **重打 tag 并重新发布源码包**；同步把 README 那句改成「当前分支不含，历史已重写于 <日期>」。
- 未做的代价：仓库体积（`.git` 56 MB）与「清过一次」的叙事都会继续被打脸。

### P1

#### P1-1 发布不可追溯：tag 指向的源码 ≠ 可能被打包的那份代码

- **状态：仍存在 / 部分无法验证**
- 证据：`git rev-list -n1 v0.6.43` = `bbdc852`；HEAD = `700d706`，中间 6 个提交（含「清理仓库中的真实数据」`cc17e15`、官网改版 `892b74b`、CI 修正 3 个）。资产上传时间为 `2026-12-16T02:16Z / 02:22Z`，晚于 tag 与 HEAD。
- 后果：无法回答「这个 setup.exe 到底由哪份源码构建」。Release 正文没有 commit、没有构建环境说明。
- 深一层：`tools/package.mjs` 的 ASR 暂存依赖本机 `%APPDATA%/StudyMate/asr`，CI 不产出安装包 → **安装包本身不可复现**。需真机验证（Windows 打包链路）。

#### P1-2 主路径（B 站桌面客户端）「回看」能力实际不可用，但对外文案按可用写

- **状态：仍存在（设计如此，但承诺过强）**
- 证据链：
  - `services/core/src/p1.mjs:109`：`timeReliable: platform !== 'bilibili_desktop'` → 桌面端课程**恒为 false**
  - `apps/desktop/src/renderer/src/course/helpers.ts:29-32`：`courseTimeReliable()` 对 `bilibili_desktop` 返回 false
  - `apps/desktop/src/renderer/src/achievements.tsx:2099-2111`：`reliable` 为假时「最近知识点」的 `jump()` 直接 return；时间显示也被换成「这段」
  - 桌面端没有控制 B 站客户端播放位置的能力（`apps/desktop/src/main/desktop-client/` 只有 OCR 读进度与锚点，无 seek 控制）
- 但 `README.md:17`、`README.md:43` 写的是「点一下回到原片核对」。实际只有 Web/扩展通路成立。
- 影响：这是产品最核心的差异点（「一维流打上坐标」），却在主通路上被静默关掉。不是 bug，是**承诺与能力错位**，也是下面第 2 节第一条优化方向的由来。

#### P1-3 悬浮窗「跳转到这个时间」在扩展未连接时静默无效

- **状态：仍存在（代码路径确认，需真机 + 扩展实测）**
- 证据：`float-note.tsx:247-250` 调 `window.cc.command('page.seek.to', …)` → 主进程 `ipcMain.handle('cc:overlay.command')`（`apps/desktop/src/main/index.ts:986-993`）→ core `METHODS.OVERLAY_COMMAND`（`services/core/src/index.mjs:580-591`）**只广播给 `state.extension`**。扩展未连（纯桌面客户端场景）时 `forwarded: 0`，渲染层不读返回值、不提示。
- 影响：按钮点了没反应，且没有任何解释。属于「看起来有、实际没有」的交互债，成本极低（读 `forwarded` 给一句 toast）。

### P2

| 编号 | 问题 | 状态 | 证据 |
|---|---|---|---|
| P2-1 | `D:\伴学` 未清零 | **仍存在** | `apps/web/src/console/console.css:736`（`url('/@fs/D:/伴学/…/avatar-q-256.png')`）；`docs/复习功能-需求分析与设计.md:827-834` 共 8 处 `file:///D:/伴学/…` |
| P2-2 | `C:\Users\hp` 已清零 | **已修复** | `git ls-files -z \| xargs -0 grep -nE 'C:[\\/]Users\|/Users/[a-z]+'` → 仅剩 `asr-service.ts:38` 的示例注释 `C:\Users\xxx`、`brand.ts:3` 的 `D:\StudyMate` 安装目录说明，均为通用占位 |
| P2-3 | 下载入口是「聚合页」不是「资产直链」，且版本是占位符 | **仍存在** | `README.md:83-87`、`apps/web/site/index.html:659/680/696` 三处 href 均为 `releases/latest`；文件名写 `StudyMate-<版本>-…`；而 `apps/web/site/README.md:29` 自称「三件产物直链」——文档与实现不一致，用户点「下载扩展」还要在 Release 页里再找一次 |
| P2-4 | Release 正文与现状脱节 | **仍存在** | v0.6.43 正文写「原始内容归档到 `docs/_archive/`」，该目录已在 `cc17e15` 删除；同时宣传的「46 镜录制清单 / 重录执行手册 / 视频优化方案」也已移出仓库。用户按正文找不到东西 |
| P2-5 | 官网在线预览的「最近知识点」跳转会报错 | **仍存在（代码路径确认，未在浏览器实点）** | `sample.demo.json` 的 `url` 是 `demo://course/101`；`seekUrl()` 拼出 `demo://…?t=…`；`apps/web/src/bridge/index.ts:934-938` 只放行 `http(s)` → 提示「只支持 http(s) 链接」。这是官网首屏体验里的一个显性失败提示 |
| P2-6 | 官网文件数刚好卡在上限 | **已满足但脆弱** | `npm run build:web` → `dist 就绪：95 个文件`（官网 9 + 工作台 86），距 99 只剩 4 个；`apps/web/tools/bundle-site.mjs:43-48` 只打印计数、不设阈值，CI 也不拦 |
| P2-7 | 类型检查与 CI 覆盖不全 | **仍存在** | 根 `package.json` 的 `typecheck` 只跑 `-w @cc/desktop`；`@cc/web` 无 typecheck 脚本；CI 仅 test/build/typecheck 三步，不跑 `tools/verify-extension.mjs`、不产出安装包 |
| P2-8 | 演示台 `console.html` 没有入口也不进构建 | **仍存在** | `892b74b`（提交名「演示台与官网改版」）为 `apps/web/console.html` 加了 28 行，但：Vite 无多页 `rollupOptions.input`，构建产物里只有 `dist/index.html` 与 `dist/app/index.html`；`apps/web/site/index.html` 无任何链接指向它。等于提交了一个用户点不到、还带着本机路径的死页面 |
| P2-9 | `.gitignore` 仍在描述已删除的目录 | **仍存在（低危）** | 仍保留 `docs/_archive/`、`apps/web/src/data/sample.json`、`tools/tts/models/`、`tools/video-pipeline/**/out/` 等条目，容易让人误以为这些目录还在 |
| P2-10 | 历史体积与已删素材 | **仍存在（低危）** | `.git` 56 MB，最大 blob 是已从工作区删除的 `墨墨IP优化/assets/*.png`、`design/*/shots/*.png`（单张 1.2–1.5 MB） |
| P2-11 | 官网 OG 图写死部署域名 | **仍存在（低危）** | `apps/web/site/index.html:12,16` 的 `og:image` 固定为 `https://37p4x7p5hzat8dbju7x.traesite.cn/assets/og-cover.png`；换域名即失效，也把托管标识写进了仓库 |

### 1.4 上一轮清单逐项状态（只列结论，不重复旧论证）

| 上一轮项 | 状态 | 一句话证据 |
|---|---|---|
| `sample.json` 从 HEAD 移除 | ✅ 已修复 | `git ls-files` 无该文件 |
| `sample.json` 从历史移除 | ❌ 仍存在 | blob `a6df51c` 可检出，tag 源码包仍含 |
| `D:\伴学` 清零 | ⚠️ 部分 | `console.css:736` + 复习设计文档 8 处 |
| `C:\Users\hp` 清零 | ✅ 已修复 | 全仓仅剩通用占位示例 |
| `docs/_archive` 移除 | ✅ 主分支已修 / ❌ tag 仍含 | `cc17e15` 删除；`git ls-tree v0.6.43 docs/` 仍有该树 |
| `tools/video-pipeline`、`tools/tts` 移除 | ✅ 主分支已修 / ❌ tag 仍含 | 主分支无该目录；tag `tools/` 下两个 tree 都在 |
| CI 是否存在 | ✅ 已修复 | `.github/workflows/ci.yml`，main 上连续成功 |
| typecheck 是否存在 | ✅ 已修复 | 脚本存在且本地 0 错误 |
| 官网文件数 ≤ 99 | ✅ 已满足（95） | 本地构建实测，余量 4 |
| 时间戳链接 | ⚠️ 部分 | Web/扩展通路可用；桌面端被 `timeReliable=false` 关掉；扩展断开时无提示 |
| 桌面端优雅降级 | ✅ 已合入（需真机复验） | 无密钥降级（`settings/panels.tsx:294`）、桌宠不可用兜底系统通知（`main/index.ts:712-754`）、低配判定（`main/index.ts:4118`）、顶置看门狗 + 全屏让位（`main/topmost.ts`，文档附实测日志） |

---

## 2. 产品优化方向（按 impact / effort 排序）

### 2.1 把「回看」在主通路补齐 —— impact 高 / effort 中（最该先做）

为什么现在做：`p1.mjs:109` 一行常量决定了桌面端课程永远不显示可点击时间，而桌面端是主要使用场景；官网上「打上坐标」的叙事目前只在 Web 通路兑现。这不是加功能，是把已经讲出去的价值补实。

做法（不碰边界）：课程详情里允许用户手动绑定一次网页视频地址（BV 号或链接），绑定后知识点时间戳生成 `https://www.bilibili.com/video/BVxxx?t=秒` 的外链，点击用 `openExternal` 打开浏览器定位。桌面端仍然不控制 B 站客户端播放，只做「打开网页原片」。

### 2.2 让「知识点」成为可浏览的一等对象 —— impact 高 / effort 中

为什么现在做：现在知识点只在三处露面——悬浮窗当前重点、成就页「最近知识点」（12 条量级）、诊断页的时间列表。「按课程翻全部知识点、搜关键词、和课件页对照」这条最典型的回看动作没有落点，而这正是「网课 → 可回看资料」的中间环节。

做法：课程详情加一个「知识点」页签，按时间轴列出全部知识点，右侧联动课件页图与字幕段；先做只读浏览 + 搜索，不做编辑。

### 2.3 首次使用路径从「五件事」压到「一件事」 —— impact 高 / effort 低-中

为什么现在做：当前跑通一次需要同时满足：装包 → 配 DeepSeek 密钥 → 打开 B 站客户端 → 打开 CC 字幕 → 点「开始伴学」。任何一环缺失，用户看到的是「没有反应」。`course/PipelineStrip.tsx` 已经能显示链路状态，但那是给已跑通的人看的。

做法：首次启动做一张自检清单（密钥 / 客户端窗口 / 字幕 / 抓帧权限），每项给「为什么需要 + 一键去修」；缺项时明确写「现在能用什么、不能用什么」，与 README 第 95 行的降级承诺对齐。

### 2.4 官网与 Release 的转化收口 —— impact 中 / effort 低

为什么现在做：三件资产本身没问题（SHA256 全部实测一致），但入口是聚合页 + `<版本>` 占位 + 「直链」自称不一致；P2-5 的报错还出现在首屏演示里。属于「东西都对、体验露怯」，改动都在前端文案与链接，成本极低。

做法：下载区改成三资产真实直链并显示当前版本号；把「已签名 / 未签名」「需 Windows 10 1809+」「扩展需手动加载」前置；修掉演示数据里 `demo://` 的跳转语义（改为「演示数据不支持跳转」而不是报错）。

### 2.5 安装包体积与首次启动成本 —— impact 中 / effort 中（先评估）

为什么现在做：setup 274 MB / portable 321 MB，主要来自随包的 SenseVoice + sherpa-onnx。对下载转化是实打实的门槛。仓库里已有「从 `%APPDATA%/StudyMate/asr` 取模型」的机制（`tools/package.mjs` 的 `stageAsr`，约 158-170 行），说明按需下载的骨架已存在。

做法：评估「轻装包 + 首次启用语音时下载模型」的双包策略；保留完整包作为离线选项。需真机验证下载失败与断点续传的兜底。

---

## 3. 新功能建议（围绕「网课 → 可回看资料 → 复习」主线）

### 3.1 原片锚点绑定（桌面课程 → 网页视频时间点）

- **用户价值**：把「桌面端抓出来的知识点」和「能点开看的原片」接上，解决 P1-2。
- **实现路径**：课程表加 `webUrl`/`bvId` 字段（幂等迁移 + `user_version`）；课程详情加「绑定原片」入口（手动粘贴优先，标题相似度匹配作为建议项，默认不自动写入）；`packages/shared` 新增一个只读方法返回带 `?t=` 的链接；渲染层只调 `window.cc.openExternal`，不碰网络。
- **依赖**：课程绑定表、`packages/shared` 契约、已有 `achievements.tsx` 的 `seekUrl` 逻辑。
- **风险**：标题匹配可能错配（必须人工确认）；打开的是浏览器不是客户端，需在文案里说清；无网络时链接不可用。
- **边界**：不下载、不代理播放、不控制客户端。

### 3.2 课程时间轴视图（一页回看）

- **用户价值**：把「知识点 / 课件页 / 字幕段」放在同一条时间轴上，左边点条目、右边出页图。桌面端不依赖跳转能力也能用，是 3.1 的兜底方案。
- **实现路径**：纯渲染层新页签，读已有的 kp、deck、subtitle 数据；页图走现有资料目录读取通道；不做新表。
- **依赖**：现有 `library`/`pack` 只读接口。
- **风险**：长课程（3 小时）条目多，需要虚拟滚动；页图懒加载要控内存。
- **边界**：只读浏览，不做编辑与再排版。

### 3.3 跨课薄弱点 / 错题回流

- **用户价值**：现在薄弱点只在单门课的第 4 轮内回流，跨课程就断了。把「费曼没讲清的点」「练错的题」沉淀成跨课清单，D+15 之后仍有去处。
- **实现路径**：复用 `review` 的判定结果，新增一张只读聚合视图；不改变四轮状态机语义，先做「看」不做「排期」。
- **依赖**：`review` 现有 `task/round/weak` 数据、`packages/shared` 新只读方法。
- **风险**：与现有四轮「第 4 轮后清理中间数据」的策略冲突，需确认清理范围；否则会出现空清单。
- **边界**：不做自动出题给答案，只做回看与自测记录。

### 3.4 资料包一键备份 / 迁移

- **用户价值**：单机产品的最大隐性风险是换机与重装。现在设置页只有「数据目录」和一键清空复习计划，没有导出/恢复。
- **实现路径**：core 侧打包 `cc.db` + 资料目录为 zip（含 manifest 与校验和），前端选择目标目录；恢复走同一 manifest 校验。`tools/migrate-userdata.mjs` 已有迁移脚本可参考。
- **依赖**：`library`/`pack`、`SECURITY.md` 的路径约定。
- **风险**：GB 级资料目录导出耗时与磁盘占用；必须避开密钥文件 `llm.json`。

### 3.5 知识点质量离线评测集

- **用户价值**：README 自认「部分模块只有人工抽查，没有标注评测集」。这直接决定「可回看资料」的可信度，也是唯一能证明迭代没变差的手段。
- **实现路径**：挑 30–50 节脱敏课程，人工标注「应得知识点」；写离线脚本跑「召回 / 时间锚点偏差 / 重复率 / 拒答正确率」四项指标，接进 CI 做趋势记录（不阻塞合并）。
- **依赖**：脱敏语料（不能入库真实数据，只存标注与哈希）、core 的批处理入口。
- **风险**：标注成本高；语料脱敏本身要过一遍 P0 的教训。
- **边界**：评测不引入云端标注服务。

---

## 4. 未来 4 周路线图

### 第 1 周：先把「对外承诺」对齐（必须）

| 优先级 | 事项 |
|---|---|
| 必须做 | 历史真实数据清除：`git filter-repo` 清 `sample.json` → force push → 重打 `v0.6.43`/发 `v0.6.44` 源码包；同步修正 README 第 151 行表述 |
| 必须做 | Release 正文校正：删掉 `docs/_archive/` 与已移出文档的表述；补 commit 号与「安装包未签名、ASR 随包」说明 |
| 可以做 | CI 加三道卡口：`@cc/web` 类型检查、`dist` 文件数 ≤ 99 断言、三资产直链可用性检查（HEAD 请求 + SHA256 比对） |

### 第 2 周：主通路可回看 MVP（必须）

| 优先级 | 事项 |
|---|---|
| 必须做 | 3.1 原片锚点绑定的最小闭环：手动粘贴优先 + 时间戳外链（`?t=`）+ 课程详情入口 |
| 必须做 | P1-3 修复：`forwarded === 0` 时给「扩展未连接，无法跳转」提示，不再静默 |
| 可以做 | P2-1 清零：`console.css:736` 改为相对资源；复习设计文档 8 处 `file:///D:/伴学` 改为仓库相对路径 |

### 第 3 周：回看体验与官网收口（必须 + 可以）

| 优先级 | 事项 |
|---|---|
| 必须做 | 2.2 知识点页签：按时间轴浏览 + 关键词搜索 + 与课件页联动（只读） |
| 可以做 | 2.4 官网下载区：三资产直链 + 版本号 + 校验说明；修 P2-5 演示数据跳转语义 |
| 先不做 | 演示台 `console.html` 的去留（要么接进 Vite 多页入口并上站，要么直接删除）——先决定，不动手 |

### 第 4 周：真机回归与质量基线（必须）

| 优先级 | 事项 |
|---|---|
| 必须做 | Windows 真机回归清单：抓帧满屏判定 / 黑帧暂停 / OCR 字幕 / ASR 无字幕课 / 顶置看门狗 / 全屏让位 / 安装包与 portable 启动 / SmartScreen 提示（全部需真机验证） |
| 可以做 | 3.4 备份/导出最小版（只导 `cc.db` + 笔记与导图，不含课件原图，避开体积问题） |
| 先不做 | 3.3 跨课薄弱点、3.5 评测集、2.5 双包体积优化——留到下一版本规划，避免与真机回归抢窗口 |

---

## 5. 边界复核

本轮全仓检索未发现越界能力（关键词：视频下载 / 自动答题 / 代刷课 / 多平台）：

- 命中的只有官网「不做的事」文案（`apps/web/site/index.html:591-592`）。
- 回环 token、配对码、Origin 校验的实现本轮未发现放宽迹象（`SECURITY.md`、扩展 manifest 的 `host_permissions` 仍为 `127.0.0.1:17890` + bilibili 域名）。
- 未发现 Python 旁挂服务（`tools/tts` 已从主分支移除，且遗留 `.gitignore` 条目只是文本）。

---

## 附录：需真机验证清单

| 项 | 原因 |
|---|---|
| setup.exe / portable 启动与解压 | 本次仅在 Linux 侧核对大小与 SHA256 |
| 抓帧、满屏判定、黑帧暂停 | 依赖 B 站桌面客户端窗口与 `desktopCapturer` |
| OCR 字幕、进度识别 | 依赖 Windows 字体渲染与窗口布局 |
| 离线 ASR（随包模型） | 仓库不含模型；打包从 `%APPDATA%/StudyMate/asr` 取 |
| 顶置看门狗与全屏让位 | 依赖 PowerShell 侧车与 Windows z 序 |
| 安装包构建可复现性 | `tools/package.mjs` 依赖本机模型与 Windows 环境，CI 不覆盖 |
| SmartScreen 拦截提示 | 未签名，需在干净 Windows 上试装 |
