# 墨墨 · StudyMate（同砚）

**在你旁边一起看网课。** 打开 B 站的视频课，它抓画面、读字幕，把一节课沉淀成带时间锚点的知识点、整页保真的课件、笔记与四轮复习——坐在屏幕角落的那只墨墨，随时能叫出来问一句。

Windows 桌面端 · 单机运行 · 数据不出本机

![工作台](docs/assets/workbench.png)

---

## 它解决什么问题

网课的通病不是"看不到"，而是**看完就忘、想查没处查、复习没抓手**。视频是一维流，笔记是二维纸，两者之间没有桥。

墨墨做的事是给这条流打上坐标：

- 课件页、字幕段、知识点都带**视频时间点**，回答里也带 `[kp:id]` 与时间戳，点一下回到原片核对
- 课件不重排版、不猜公式，**整页原图**进 PPT，手写推导和代码块不会被 OCR 猜错
- 复习不是导出静态文档，而是 D+1 / 3 / 7 / 15 **四轮有打卡、有补卡、有薄弱点**的状态机

---

## 核心能力

| 模块 | 能力 | 状态 |
|---|---|---|
| 课程采集 | B 站桌面客户端窗口抓帧，满屏判定 + 清晰度门 + 256 位 dHash 去重 | 可用 |
| 网页采集 | MV3 扩展上报播放进度、字幕、页面信号（回环 WS + 配对码鉴权） | 可用 |
| 字幕 | 官方字幕优先，无字幕时明确降级并提示原因 | 可用 |
| 离线语音识别 | SenseVoice int8 + sherpa-onnx，随安装包分发，无字幕课程也能转写 | 可用 |
| 知识点 | 按时间窗切块，模型产出标题 / 要点 / 时间 / 引用，增量去重，旧版标记 superseded | 可用 |
| 课件组卷 | 去重页按首次出现时间排序，生成 16:10 图片版 PPTX | 可用 |
| 资料包 | 笔记 / 计划 / 讲义成组导出 | 可用 |
| 对话检索 | 只答有依据的问题，回答带引用与时间点，无材料时明确拒答 | 可用 |
| 四轮复习 | 计划、线索推理、思维导图、费曼、专项练习、打卡与补卡 | 可用 |
| 课程库 | 课程系列、合集、软删除与 30 天冷静期 | 可用 |
| 桌宠与悬浮窗 | 墨墨 3D/2D 形象、皮肤、粒子特效、课程重点面板、命中区穿透 | 可用 |

![采集与授权](docs/assets/capture.png)

---

## 三个真正不一样的地方

**1. 回答必须可回溯。** 不是"帮我总结这节课"，而是"这个结论出自第 27 分 12 秒的那一页课件"。检索按知识点与字幕块拼装，字符预算内整块进上下文，回答里强制带引用；材料不足时拒答，而不是编。

**2. 图片保真优先于结构化。** 很多工具把课件 OCR 成文字再排版，公式和手写推导一猜就错。墨墨把整页原图按时间顺序组卷，代价是 PPT 不可编辑，换来的是"考生看到的和他记的一样"。

**3. 复习是有状态的过程，不是一份文件。** 有轮次、有当天任务、有打卡、有补卡、有薄弱点回流；第 4 轮完成后清理复习中间数据，但笔记、导图和完成记录留下。

![复习计划](docs/assets/review-plan.png)

![复习思维导图](docs/assets/review-mindmap.png)

---

## 架构

```
B 站网页 / B 站桌面客户端
   │  DOM 信号 · 字幕 · 播放状态            │  窗口画面帧
   ▼                                        ▼
MV3 扩展（background + content）      Electron 主进程（窗口 / 托盘 / 截帧 / IPC）
   │  ws://127.0.0.1:17890/ws                 │  window.cc.*  IPC
   └───────────────┬─────────────────────────┘
                   ▼
        core（本机 Node 服务，SQLite 唯一写入者）
        采集编排 · 字幕 · ASR · 知识点 · 组卷 · 检索 · 对话 · 复习
```

分工纪律：渲染层不碰文件系统、数据库和网络，一律走 `window.cc.*`；主进程不解析业务语义、不直接写库；扩展不做界面、不调模型、不落库。方法名、事件名、端口、配对码只从 `packages/shared` 取。

- 端口固定 `17890`，回环 WS，首帧 token 鉴权，10 秒心跳
- 扩展侧走严格 `Origin`（`chrome-extension://[a-p]{32}`）+ 配对码，首次使用后与扩展 ID 绑定，可撤销
- SQLite `PRAGMA user_version` 迁移到 13，全部迁移幂等

![桌宠墨墨](docs/assets/pet-momo.png)

---

## 快速开始

### 用安装包（推荐）

| 文件 | 大小 | 说明 |
|---|---|---|
| [StudyMate-0.6.42-setup.exe](https://github.com/niuniuxx103/StudyMate/releases/download/v0.6.42/StudyMate-0.6.42-setup.exe) | 275 MB | 安装版，含 249 MB 离线语音模型 |
| [StudyMate-0.6.42-portable-win-x64.zip](https://github.com/niuniuxx103/StudyMate/releases/download/v0.6.42/StudyMate-0.6.42-portable-win-x64.zip) | 321 MB | 免安装，解压后直接运行 `StudyMate.exe` |
| [StudyMate-extension-0.2.18.zip](https://github.com/niuniuxx103/StudyMate/releases/download/v0.6.42/StudyMate-extension-0.2.18.zip) | 0.1 MB | 浏览器扩展（走网页端通路时才需要） |

下载后按四步：

1. 运行 `StudyMate-0.6.42-setup.exe`；如果被 SmartScreen 拦下：更多信息 → 仍要运行（安装包未做代码签名）
2. 设置 → 服务 → 模型密钥，粘贴 DeepSeek 密钥，点「测试连接」
3. 打开 B 站桌面客户端的课程视频，**打开字幕（CC）**，点悬浮窗上的「开始伴学」
4. 想核对文件完整性：在 [Release 页](https://github.com/niuniuxx103/StudyMate/releases/tag/v0.6.42) 的正文末尾有 SHA256 校验值

没有密钥时界面可以正常浏览，但对话、知识点、笔记与复习会停用。

### 从源码跑（开发者）

```bash
npm install
npm run dev:core        # 起本机 core（17890）
npm run dev:desktop     # 起 Electron 桌面端
npm run test:core       # core 单元测试
npm run package:win     # 出 Windows 安装包（release/out）
```

要求 Node ≥ 20、Windows 10 1809+ / 11 x64。

> **仓库不含 ASR 模型**（约 249MB 的 sherpa-onnx 运行时与 SenseVoice int8 模型，只随发布包分发）。源码运行时缺 `resources/asr` 不影响其它功能，只是无字幕课程无法转写。

---

## 目录结构

| 目录 | 职责 |
|---|---|
| `apps/desktop` | Electron 主进程、preload、React 工作台与悬浮窗、3D 桌宠 |
| `apps/extension` | MV3 扩展：上报页面信号、拉字幕、执行页面动作 |
| `apps/web` | Web 工作台（只读展示版，供在线预览） |
| `services/core` | 采集编排、字幕、ASR、知识点、组卷、检索、对话、复习、落盘；SQLite 唯一写入者 |
| `packages/shared` | 端口、配对码、RPC 方法名、事件名、消息信封 |
| `packages/capture` | PNG 编解码、dHash、清晰度、满屏几何、截帧管线 |
| `packages/ui` | 设计 token |
| `tools` | 打包、探测、实验与一次性工具脚本 |
| `docs` | 设计、规格、验收、QA、专题方案（见 [docs/INDEX.md](docs/INDEX.md)） |

---

## 当前状态与边界

这是一个**真实在用的单机工具**，不是演示壳：自研代码约 6.3 万行，core 暴露 86 个 RPC 方法，有真实课程数据跑通的全链路。

同样明确的是它现在**做不到**什么：

- 只有 Windows，只有 B 站，只有 DeepSeek 文本模型（图片先本地 OCR 再送文本）
- 不做网页版 / 移动端 / macOS，不做视频下载与二次分发，不做自动答题与代刷课
- 字幕是第一优先来源；关掉 CC 会先退化到字幕接口（未登录常失败），最后才走本地 ASR
- 播放窗口最小化或完全被遮挡时可能判定为黑帧而暂停采集
- 安装包未做代码签名；扩展未上架商店，只能手动加载解压缩目录
- 部分模块只有人工抽查，没有标注评测集（知识点质量、导图质量）

![课程库](docs/assets/library.png)

---

## 数据与隐私

- 单机单用户：不登录、不上传、无云同步、无遥测
- 课程库、日志、运行时文件都在 `%LOCALAPPDATA%\CourseCompanion`，不进安装目录
- 模型密钥只写本机 `<userData>\llm.json`，不写进课程数据、不进日志
- 采集在任何时候都可以拒绝：授权弹窗支持「本次不采 / 24 小时内不再问」
- 仓库本身不含任何真实课程数据、数据库快照与密钥（见 `.gitignore`）

安全问题的报告方式见 [SECURITY.md](SECURITY.md)。

---

## 文档

`docs/` 里是这个项目最厚的资产：设计基线、规格与任务拆解、验收记录、QA 清单、专题方案（B 站采集可行性、ASR、悬浮窗体系、桌宠管线、复习设计、检索增强等）。入口：[docs/INDEX.md](docs/INDEX.md)。

## 许可

代码以 [MIT](LICENSE) 许可发布。随发布包分发的第三方运行时与模型（sherpa-onnx、ONNX Runtime、SenseVoice 等）遵循各自许可，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
