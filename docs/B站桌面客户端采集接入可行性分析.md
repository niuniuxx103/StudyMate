# B 站 Windows 桌面客户端采集接入：可行性与实现路径分析

- 状态：设计分析（本文不含实现代码；仅含验证用临时脚本）
- 日期：2026-11-24
- 实测环境：Windows 11 26200 / 175% 缩放 / i7-14650HX（16C24T）/ 15.6 GB RAM / RTX 5070 Laptop 8 GB
- 被测客户端：哔哩哔哩 1.17.2.4482（Electron 内核，`C:\Program Files\bilibili`）
- 被测桌面端：Electron 32.3.3（本仓库 `apps/desktop`）

## 0. 结论先行

| 维度 | 判断 | 依据摘要 |
| --- | --- | --- |
| 窗口画面捕获 | **可行（已实测）** | `desktopCapturer.getSources({types:['window']})` 取到客户端窗口，画面真实非黑（1289 种颜色，中心区均值亮度 233） |
| 播放进度 | **有条件可行** | 无 DOM/无 UI 控件树；靠「屏幕字幕 OCR → 与文字稿对齐 → 播放时钟积分」，精度 ±2~5 s |
| 暂停/播放 | **弱可行** | 帧差 + 字幕文本静止推断，延迟 2~5 s；不阻塞截帧（靠 dHash 去重兜底） |
| 是否全屏 | **可判定但不需要** | Win32 窗口样式可判定窗口级全屏；裁剪改为自适应后不再依赖该信号 |
| 视频区域裁剪 | **可行** | 可校准（本机标题栏占窗口高 6.2%）+ 16:9 约束校验；容差可自检 |
| 字幕 | **可行但依赖开关** | 客户端默认在画面内渲染硬字幕，截图后 OCR 实测 20 ms/帧、文本正确 |
| 课程标识 | **有条件可行** | 窗口标题只给课程名，不给 aid/cid；需「首次一次性绑定链接」，之后按标题自动匹配 |
| 本地 ASR | **技术可行、成本最高** | 模型可离线跑；真正瓶颈是**拿不到客户端音频**（需 WASAPI 进程回环原生模块） |

**推荐路线（MVP）**：新增「桌面客户端驱动」= 窗口捕获 + 校准裁剪 + 复用现有 dHash/质控/落盘管线；进度用「字幕带 OCR 锚点 + 播放时钟积分」；课程用「窗口标题 + 一次性绑定」；ASR 放到 P3，先不做。

**三个最大风险**（按影响排序）：

1. **窗口被遮挡/最小化时的出帧行为未验证**。底层是 Windows Graphics Capture（日志出现 `wgc_capture_session.cc`），通常能截被遮挡窗口，但 Chromium 在完全遮挡时可能降帧/停渲染；且客户端最小化后必然拿不到有效帧。这直接决定「用户能否边看边用我们的桌面端」。
2. **字幕依赖用户开启**。客户端关掉字幕则 OCR 路线全废，只能退到 ASR；而 ASR 又卡在音频采集。二者叠加是「功能整体不可用」的唯一路径。
3. **布局漂移**。标题栏高度、播放器 16:9 全宽布局都是客户端实现细节，版本升级/DPI 变化会漂移；必须做运行时自检，否则会系统性截错区域。

---

## 1. 现状基线（复用前提）

| 链路要素 | 现状 | 代码位置 |
| --- | --- | --- |
| 回环 WS、端口、角色 | 固定 17890，`desktop`/`extension` 双角色，配对码鉴权 | `packages/shared/src/index.js:8-22`；`apps/extension/src/background/index.js:94-114` |
| 页面状态上报 | 扩展上报 viewport/playerMode/screen/videoRect/字幕轨 | `apps/extension/src/content/index.js:125-181` |
| 截帧 | 主进程按扩展给的 `page.screen` 选显示器，`desktopCapturer` 取**屏幕**源 | `apps/desktop/src/main/capture-runner.ts:82-100` |
| 满屏判定 | `viewport/display.bounds` 比值 ≤1% 判满屏，直接整屏裁剪 | `capture-runner.ts:125-136` |
| 裁剪越界 | 裁剪框被屏幕边缘截断 → `crop-clipped` | `capture-runner.ts:144-148` |
| 宽高比校验 | 裁剪框与 videoRect 宽高比漂移 >2% → `crop-aspect` | `capture-runner.ts:149-151` |
| 质控 | blank（唯一色<12 或主色>98.5%）、blur（拉普拉斯方差<25） | `packages/capture/src/hash.js:132-162` |
| 裁剪完整性 | shear（整帧斜切）、tear（横向撕裂）、band（贴边亮色 UI 带） | `packages/capture/src/integrity.js:1-12`、`:77+` |
| 去重/换页 | dHash 17×16，same≤10、change≥20、连续 2~3 帧确认、6 s 待定窗 | `packages/capture/src/pipeline.js:7-17`、`:39-92` |
| seek 采样 | 扩展驱动，5 s 间隔、700 ms 落定、2.6 s 保持 | `apps/extension/src/content/index.js:13-14`、`:220-313` |
| 字幕三级降级 | 签名接口 → player/v2 → DOM；ASR 未实现 | `services/core/src/p1.mjs:125-139`；`docs/模型优化-上下文与检索增强.md:267-284` |
| 字幕入库 | `transcript_segment`，`source` 枚举已含 `asr` | `services/core/src/db.mjs:56-71`；`store.mjs:916-946` |
| 采集/音频脚手架 | `ingest_block` 已含 `kind='audio'`、`state='transcribed'`；job 已含 `type='transcribe'` | `services/core/src/db.mjs:142-154`、`:172` |
| 课程表 | `platform` CHECK **已预留 `bilibili_desktop`** | `services/core/src/db.mjs:23` |
| 页面状态入口 | 桌面端只从 WS 事件 `PAGE_STATE` 接收，自己不上报 | `apps/desktop/src/main/core-client.ts:425-445` |
| 方法权限 | `PAGE_TICK` 属 `EXTENSION_ONLY`，desktop 角色被拒 | `services/core/src/index.mjs:426-441`、`:496-498` |

结论：**截帧之后的「判重 → 质控 → 落盘 → 组卷 → 检索」整条链路与来源无关**，可以整体复用；需要替换的只有「来源适配 + 时间基 + 字幕来源」。

---

## 2. 五类信号的来源与精度

### 2.1 实测（本机正在播放一个课程视频时采集）

| 探针 | 结果 |
| --- | --- |
| Win32 窗口 | HWND 262814，窗口 1477×880（虚拟化坐标），客户区 1462×866，非客户区 15×14，`WS_THICKFRAME/WS_CAPTION` 存在、`WS_POPUP` 不存在、`IsZoomed=1`，DPI 168（175%） |
| `desktopCapturer` 窗口源 | `window:262814:0`，**id 中的数字与 HWND 完全一致**；同名窗口另有首页 `window:67804:0` |
| 窗口截图 | 1600×954，非黑，中心区亮度 233、底部暗条亮度 60；画面内容为该课程的 PPT 幻灯片 + 客户端自绘标题栏 |
| UIA | 只暴露窗口级节点：标题名 = 视频标题；渲染容器 `Chrome Legacy Window`（`Chrome_RenderWidgetHostHWND`）**无子节点** |
| MSAA/IAccessible | 取到根 `Chrome Legacy Window`，`accChildCount=0`，**无控件树** |
| 客户端本地存储 | `Local Storage/IndexedDB/shared_proto_db` 中**搜不到**明文 BV 号或 `progress/currentTime` 键（leveldb + snappy 压缩） |
| 客户端本地 HTTP 端口 | 主进程监听 `127.0.0.1:22331`（Express），任意路径均返回同一张推广页，**无可用控制/查询接口**；另有 `bilipc.bilibili.com → 127.0.0.1:62794` 的 host 映射（播放代理，非控制口） |
| 字幕带 OCR | 截图底部 12% 区域裁切后，`Windows.Media.Ocr` 识别出「这样 呢 把 它 们 合 起 来 就 是」，**耗时 20 ms** |

### 2.2 逐项分析

**2.2.1 播放进度**

| 候选来源 | 可行性 | 精度 | 结论 |
| --- | --- | --- | --- |
| 窗口标题 | 不可行 | — | 标题只有课程名，无时间 |
| UI Automation | **不可行（实测）** | — | 渲染控件树未开启（Chromium 无障碍需应用侧启用），无 slider/RangeValue |
| 客户端本地状态文件 | 低 | — | leveldb 无明文键，需自实现 leveldb+snappy+Chromium Value 反序列化，跨版本必坏 |
| 本地 HTTP 端口 | 不可行 | — | 实测 catch-all 推广页 |
| 进度条像素 | 不可行 | — | 控制条自动隐藏，需移动鼠标悬停才能出现（干扰用户） |
| **字幕带 OCR → 文字稿对齐** | **可行** | **±2~5 s** | 字幕随播放变化，1~2 Hz 采样即可持续锚定 |
| 播放时钟积分 | 可行（辅助） | 漂移 0.2~0.5%/min | 两次锚点间用墙钟积分，必须周期性重锚 |
| 系统音频回环 + ASR | 可行（重） | ±0.5~1 s | 见第 3 节，P3 才做 |

推荐实现：`timeAnchor = {timeMs, method:'subtitle_ocr'|'clock', confidence}`。1~2 Hz 取字幕带 → 归一化（去空格/标点）→ 在 `transcript_segment` 做「当前窗口 ±120 s」内的子串/编辑距离匹配 → 命中则重锚并对齐时钟；未命中（静音段、字幕关闭、PPT 页停留）则按 `elapsed × speed` 积分。对课件页排序、20 s block 的知识点归属都足够。

**2.2.2 暂停/播放**

- 唯一可靠信号是「画面是否需要新帧」，而不是「是否在播」。现有 `capture.check` 返回 `playing` 才截帧（`p1.mjs`），桌面模式建议改为「窗口存在 + 未最小化 + 帧有变化」即截帧，暂停时 dHash 自然去重，成本可忽略。
- 弱信号：帧差几乎为 0 且字幕文本 N 秒不变 → 判定暂停；音频会话状态（IAudioSessionControl2，需 COM）可把暂停检测做到 ±0.5 s，但只影响 UI 提示，不影响正确性。
- 影响面：暂停误判只会导致多截几帧重复页，不会产生错误数据。

**2.2.3 是否全屏**

Win32 样式可精确判定「窗口级」全屏（`WS_POPUP` + 窗口矩形 == 显示器矩形，实测当前为最大化而非全屏，可区分）；但「网页全屏」（视频铺满窗口但仍是普通窗口）无法从窗口层区分。裁剪改为自适应后**不需要该信号**，最多用于 UI 提示「建议全屏以获得更高分辨率」。

**2.2.4 视频画面在窗口中的位置**

无 DOM，但可稳定推导，见第 4 节。实测：窗口截图 1600×954 中，顶部应用标题栏 59 px（6.2%），其下 894 px 为 16:9 视频区（1600×9/16=900，误差 0.7%，来自左右各约 5 px 黑边）。即**视频区 = 客户区减去自绘标题栏，宽度铺满，16:9**。

**2.2.5 课程名**

窗口标题（Win32 `GetWindowTextW` / UIA `Name`）稳定返回完整视频标题（UIA 实测：`Transformer 注意力究竟在做什么`），不受标题栏视觉省略号影响。这是桌面模式下最可靠的元数据。

### 2.3 组合方案与误差预算

```
窗口发现(进程+标题+前台) → 窗口截图(desktopCapturer window)
   → 裁剪(标题栏比例 + 16:9 校验) → qualityGate → dHash → SlideStore
   → 字幕带 OCR(1~2Hz) → 归一化 → 对齐 transcript → timeAnchor
   → page.tickLocal / slide.report(带 timeMs)
```

误差预算：时间锚点中位数 ≤3 s、95 分位 ≤8 s；课件页归属误差 = 锚点误差 + 5 s 采样间隔 → 单页误差 <13 s（页面本身不依赖精确时间，只影响首帧时间戳与知识点区间）。

---

## 3. 字幕与文字稿

### 3.1 实测：屏幕字幕可直接 OCR

客户端把字幕**渲染在画面内**（本机截图中为黄色硬字幕，位于视频区底部）。对截图底部条带做 `Windows.Media.Ocr`（zh-Hans），1600×114 区域 **20 ms** 出结果，文本正确（OCR 会在汉字间插空格，需归一化）。这条路不依赖登录、不依赖 API、不依赖 aid/cid，是桌面模式下**成本最低、覆盖最好**的字幕来源。

限制：① 用户必须开启字幕；② 采样 2 Hz 会漏掉 <0.5 s 的短句；③ 数学公式/英文术语易错；④ 弹幕若压到字幕带会污染（可对字幕带做多帧中值或限定行高）。

### 3.2 四条路线对比

| 路线 | 可行性 | 覆盖率 | 成本 | 关键风险 |
| --- | --- | --- | --- | --- |
| **A. 屏幕字幕 OCR（推荐 L1）** | 已实测 | 依赖字幕开关，通常 90%+ | 低（复用 OCR 能力 + 常驻宿主） | 关闭字幕即失效；弹幕遮挡 |
| B. 官方字幕接口（复用现有 L1/L2） | 有条件 | 有字幕轨即 100% | 中 | 需要 aid/cid + 登录 Cookie；桌面模式拿不到，只能靠「一次性绑定」后由主进程带 Cookie 请求 |
| C. 客户端字幕缓存 | 低 | 不确定 | 中高 | 缓存为 Chromium 磁盘缓存（哈希文件名/可能压缩），格式随版本变，不可维护 |
| D. 本地 ASR（兜底） | 可行 | 100%（有音频即可） | 高 | 音频采集链路缺失；CPU/GPU 占用；中文标点与术语 |

外部字幕文件（用户自备 `.srt/.ass`）作为**手动兜底**保留：实现成本低（解析 + 入库），适合「字幕关闭 + 不想跑 ASR」的用户。

### 3.3 若必须 ASR：Windows 可选方案

| 方案 | 模型/体积 | 中文准确率（量级，公开基准） | 延迟/占用（量级） | 集成方式 |
| --- | --- | --- | --- | --- |
| **sherpa-onnx + SenseVoice-Small（推荐）** | int8 ≈ 230 MB | CER ≈ 7%（AISHELL 类） | CPU RTF ≈ 0.1~0.2（1 h 音频约 6~12 min）；CUDA RTF ≈ 0.02~0.05 | 官方 C API，可做 N-API 插件；无需 Python |
| whisper.cpp（ggml） | base 142 MB / small 466 MB / large-v3 3.1 GB | small CER ≈ 12~18%；large-v3 ≈ 5~8% | CPU：base RTF ≈ 0.3~0.6，large 不可用；CUDA 构建 large-v3 RTF ≈ 0.1 | 独立 exe sidecar，进程间传 WAV/JSON，落地最快 |
| faster-whisper（CTranslate2） | int8 small ≈ 250 MB / large-v3 ≈ 1.6 GB | 同 Whisper 系 | GPU RTF ≈ 0.05~0.1 | 需 Python 运行时，与 Electron 分发冲突 |
| Vosk 中文 | ≈ 42 MB | CER ≈ 15~25% | 流式、CPU 友好 | 体积小但准确率偏低 |
| 云端 ASR | — | 高 | 低 | 与「本地优先」定位冲突，且要传用户音频 |

**真正的瓶颈是音频，不是模型。** 桌面模式没有扩展，拿音频只有三条路：

1. **WASAPI 进程回环**（Win10 2004+，按进程抓）——最干净，但需要 N-API/C++ 原生模块（当前 `apps/desktop/package.json` 无 ffmpeg/原生音频依赖）。
2. **系统回环**（抓整个输出设备）——实现简单些，但会混入其它应用声音，且用户静音/切换设备即失效。
3. **读取客户端媒体缓存**——实测客户端没有可读的视频/音频缓存目录（`%APPDATA%\bilibili` 下仅 `player/core.js` 等），不可行。

因此 ASR 阶段的实际工作量主要在「音频采集 + 分发」而非「模型调用」。

### 3.4 与 `transcript_segment` 的对接

现有表结构（`db.mjs:56-71`）：`(course_id, session_id, start_ms, end_ms, text, source, lang, confidence, block_key, content_hash, discontinuity)`，唯一键 `(course_id, block_key, content_hash)`；入库函数 `addTranscriptSegments`（`store.mjs:916-946`）会把 `block_key` 固定为 `subtitle:${startMs/20000}`。

对接建议：

- `source` 用 `asr`（ASR）或**新增 `screen_ocr`**（屏幕字幕 OCR）。注意 `source` 是 CHECK 枚举，SQLite 改枚举需重建表（参考 `db.mjs:271` 对 P3 产物类型的处理），成本要计入。
- `session.mode` 已含 `asr`/`mixed`（`db.mjs:48`），桌面模式可直接用 `mixed`（字幕 OCR + 截帧）。
- `block_key` 建议按来源加前缀（`asr:${floor(start/20000)}`），避免与官方字幕的同一时间块互相顶掉唯一键。
- `ingest_block(kind='audio', state='transcribed')` 与 `job(type='transcribe')` 已预留（`db.mjs:142-154`、`:172`），ASR 分块重试/断点可直接挂在这两张表上。
- `confidence`：ASR 用模型置信度；OCR 用「OCR 置信度 × 对齐相似度」。
- 写库前仍走 `p2.mjs:171-242` 的归一化与「整段替换 / 签名比对」，保证与网页版行为一致。

---

## 4. 窗口捕获与裁剪

### 4.1 捕获可用性（已实测）

- `desktopCapturer.getSources({types:['window']})` 拿到客户端窗口，source id = `window:<HWND>:0`，**可直接与 Win32 窗口句柄对齐**，从而拿到窗口/客户区矩形、DPI、最小化/前台状态。
- 请求 `thumbnailSize: 1600×1000` 得到 1600×954（保持窗口比例）；画面是真实视频帧，非黑、非占位。
- 底层为 WGC（日志 `wgc_capture_session.cc`）。**未验证**：窗口被完全遮挡、最小化、跨虚拟桌面时的出帧。这三项必须进 P0 验证清单。
- 已知限制：受保护内容（DRM）会黑屏；B 站普通课程不受影响（实测正常）。

### 4.2 裁剪框如何确定

无 `videoRect` 后，用「校准 + 约束 + 自检」三步：

1. **校准**：`crop = clientRect − 顶部标题栏`。标题栏高度做成配置项，首次运行时用「贴边恒定色带检测」测出来（本机 59/954 = **6.2%**），并按客户端版本号缓存（`1.17.2.4482`）。
2. **约束**：视频区宽度 = 客户区宽度，高度 = 宽度 × 9/16；若按 1 计算的高度与 16:9 偏差 >2%，以 16:9 为准并垂直居中（B 站播放器就是全宽 16:9）。
3. **自检**：① 裁剪后宽高比 1.778±1%；② 首行/末行不应是标题栏那种「整行低方差暗带」；③ 若同一窗口连续 3 帧的 `crop-aspect` 失败，回退到「全客户区截图 + 记录 `crop-unverified`」，并提示用户。

备选（不建议作为主路径）：用时间差分求「变化像素的包围盒」，再与 16:9 求交。纯 PPT 课件页可能长时间不变，包围盒会退化到字幕带，不可靠。

### 4.3 判据改造

| 现有判据 | 位置 | 桌面模式处理 |
| --- | --- | --- |
| `fillsDisplay`（viewport/display ≤1%） | `capture-runner.ts:125-136` | **移除**（仅保留给网页/屏幕路径）。桌面模式天然是「窗口内裁剪」，与是否满屏无关 |
| `crop-clipped`（被屏幕边缘截断） | `:144-148` | **替换为 `crop-window-clipped`**：裁剪框超出窗口截图边界（说明窗口被移到屏幕外/尺寸异常） |
| `crop-aspect`（宽高比漂移>2%） | `:149-151` | **保留并加强**：改为与 16:9 比较，作为裁剪正确性的主判据 |
| `crop-chrome`（`band`：贴边亮色 UI 带） | `integrity.js:77+` | **改造**：客户端标题栏是**暗色**恒定带，现有「近白/品牌蓝」检测抓不到；需改为「任意贴边、低方差、恒定色带」，或直接按校准高度硬切后再校验 |
| `crop-shear`（整帧斜切） | `integrity.js:1-8` | **保留**（窗口捕获不会斜切，但缩放/DPI 异常时可作为兜底） |
| `crop-tear`（横向撕裂） | `integrity.js:1-8` | **保留**（低成本，防合成器异常） |
| `blank`（唯一色<12 / 主色>98.5%） | `hash.js:132-139` | **保留，但阈值需复核**：暗色版式课件 + 大面积黑底可能误判为 blank；建议桌面模式下调 `maxDominantRatio` 或改为「黑底 + 有文字区域」判定 |
| `blur`（拉普拉斯方差<25） | `hash.js:132-139` | **保留**；窗口缩略图是降采样（1600 宽），PPT 小字可能触发误判，建议按裁剪后尺寸归一化阈值 |
| dHash 去重 / 多帧确认 | `pipeline.js:7-17` | **原样复用**；桌面模式帧率低（2~5 s），`pendingWindowMs` 可保持 6 s |
| seek 采样 5 s | 扩展侧 | **不适用**：桌面模式无法 seek，改为「按真实播放进度自然采样」；如需补采，只能提示用户手动拖动 |

### 4.4 满屏判定是否保留

**桌面模式下不保留。** 理由：满屏判定原本是为了绕开「扩展上报的视口坐标在分数缩放下有 7~13 px 取整偏差」，属于屏幕捕获路径的补丁；窗口捕获直接以窗口为客户区，不存在该问题。网页/屏幕路径继续保留，二者按 `source` 分支。

---

## 5. 课程标识与课程名

### 5.1 课程名

- 来源：窗口标题（Win32/UIA），**精度 100%**；作为 `course.title`。
- 兜底：对画面顶部标题栏做 OCR（同一 OCR 宿主，成本低），用于窗口标题异常（如全屏下隐藏标题栏）时。
- 注意：自动连播下一个 P 时标题会变，必须监听标题变化并做「同课程换 P / 换课程」判定，否则会把两节课混进一个 `course`。

### 5.2 课程标识（aid/cid/bvid）

窗口标题**不含** BV 号；本地存储无明文；客户端不开放查询接口。可行路径按推荐度排序：

1. **一次性绑定（推荐）**：首次进入某课程时，让用户粘贴一次 B 站链接（或从课程库搜索选择）。解析出 `bvid/aid/cid` 后写入我方 `course`（`platform='bilibili_desktop'`，`url` 存链接），并建立「标题指纹 → course」映射。之后同标题自动命中，零交互。
2. **标题搜索匹配（增强）**：调用公开搜索接口按标题检索，取「标题完全一致 + 时长接近」的唯一候选，命中则自动绑定，否则回落 1。风险：同名课程、系列课多 P。
3. **读取客户端 Cookie 调官方接口**：技术上可能（Chromium `v10` + DPAPI），但涉及用户敏感凭据、且新版 Chromium 可能启用 app-bound 加密。**不建议**作为产品路径（隐私与稳定性双风险）。

### 5.3 与 course 表、断点续传、PPT 管线的对齐

- `course.platform` 已预留 `bilibili_desktop`（`db.mjs:23`），`upsertCourse`（`store.mjs:304-340`）已按 `fingerprint` 幂等更新，**无需改表**。
- `fingerprint` 建议：已绑定时用 `bilibili:<bvid>`（与网页版一致，天然跨端同课）；未绑定时用 `desktop:title:<标题哈希>` 兜底，绑定后合并（把临时课程的 session/slide/transcript 迁到正式 course）。
- 断点续传：沿用 `session` + `job.checkpoint` + `ingest_block`；桌面模式的「覆盖率」用 `timeAnchor` 的时间线计算，误差 ±5 s 对 20 s block 粒度无影响；中断后重进课程时按「已有 slide 的 dHash + 已入库 transcript 区间」续跑。
- PPT 管线（`p3.buildSlides`）输入是「slide 序列 + PPTX 产物」，与来源无关，**零改动**；只需保证 slide 的 `firstMs` 来自 `timeAnchor` 而非 DOM `currentTime`。

### 5.4 时间基误差容忍

- 课件页排序：只需相对顺序，容忍 ±30 s。
- 知识点归属：按 20 s block，容忍 ±10 s。
- 逐句对齐（气泡/追问「刚才那句」）：**需要 ≤2 s**，屏幕 OCR 锚点在字幕密集段可达，静音段不可达 —— 这是「桌面模式精度上限」，需在产品上明确降级文案。

---

## 6. 复用面与必须新增的模块清单

### 6.1 可直接复用（零改动）

| 模块 | 作用 |
| --- | --- |
| `packages/capture/src/pipeline.js` | dHash 判重、多帧确认、换页 |
| `packages/capture/src/hash.js` | blank/blur 质控、dHash |
| `packages/capture/src/integrity.js` | shear/tear/band 校验 |
| `packages/capture/src/store.js` | 同课程全局判重、`slides/NNN_SSSSSS.png` + `index.json`、崩溃自检 |
| `services/core/src/p1.mjs` | `capture.check` / `slide.report` / session 生命周期 / 覆盖率统计 |
| `services/core/src/p2.mjs` | 字幕归一化、整段替换、签名比对、知识点作废 |
| `services/core/src/p3` / `library.mjs` / `retrieval.mjs` / `bubble.mjs` | 组卷、检索增强、生成，全部与来源无关 |

### 6.2 必须改造

| 位置 | 改造内容 |
| --- | --- |
| `apps/desktop/src/main/capture-runner.ts` | 新增窗口源分支：按 HWND 取窗口截图；裁剪用「校准 + 16:9」；`fillsDisplay` 仅保留给屏幕路径；`crop-clipped` 语义改为窗口越界 |
| `services/core/src/index.mjs:426-441` | `PAGE_TICK` 允许 `desktop` 角色，或新增 `page.tickLocal`（推荐后者，语义清晰、不放松扩展侧约束） |
| `apps/desktop/src/main/core-client.ts` | `PageSnapshot` 允许 `videoRect=null`、新增 `source:'desktop'`、新增 `timeAnchor` 字段 |
| `packages/capture/src/integrity.js` | `band` 判据支持暗色标题栏；或新增 `crop-window-chrome` |
| `services/core/src/db.mjs` | 若要区分屏幕 OCR，`transcript_segment.source` 增加 `screen_ocr`（需重建表） |
| `packages/capture/src/hash.js` | blank/blur 阈值按裁剪尺寸与暗色版式复核 |

### 6.3 必须新增

| 新模块 | 职责 | 依赖/难点 |
| --- | --- | --- |
| `apps/desktop/src/main/desktop-client/win32.ts` | 枚举窗口、取窗口/客户区矩形、DPI、前台/最小化、标题 | 当前无 ffi/native 依赖；需 N-API 插件或常驻 PowerShell 子进程（后者延迟 ~100 ms，可接受） |
| `.../desktop-client/driver.ts` | 窗口发现与匹配、校准、采样循环、标题变化处理 | 复用 `CaptureRunner` 的 pipeline/store |
| `.../desktop-client/subtitle-ocr.ts` | 字幕带定位、OCR、归一化、去重 | 每帧起 PowerShell 进程约 0.3~0.6 s，**必须常驻宿主**（stdin 驱动）或 WinRT 的 N-API 封装 |
| `.../desktop-client/clock.ts` | 锚点匹配、时钟积分、重锚、漂移告警 | 依赖 `transcript_segment` 查询 |
| `services/core/src/transcribe.mjs`（P3） | ASR 分块、重试、入库 | `ingest_block(audio)` + `job(transcribe)` 已就绪 |
| 音频采集原生模块（P3） | WASAPI 进程回环 → PCM/WAV | 分发与签名成本最高的部分 |

---

## 7. 分阶段落地

工作量以「熟悉本仓库的 1 名工程师」估算，不含联调等待。

| 阶段 | 内容 | 工作量 | 主要风险 | 验收口径 |
| --- | --- | --- | --- | --- |
| **P0 校准与可行性验证** | 验证遮挡/最小化/多窗口/全屏；标定标题栏比例与 16:9 容差；确认 WGC 稳定性 | 0.5~1 人日 | 遮挡后不出帧 → 需改产品约束（要求窗口可见） | 4 种窗口状态下各截 10 帧：有效率 100%；裁剪框与人工标注偏差 ≤2 px |
| **P1 静默截帧** | 窗口驱动 + 校准裁剪 + 复用 pipeline + `page.tickLocal` + 课程一次性绑定 + 断点续传 | 2~3 人日 | 布局漂移导致系统化错裁 | 30 min 课程：slide 数与网页版同视频相差 ≤10%；抽检 20 帧无错位；断点续传不重复落盘 |
| **P2 字幕 OCR 与时间锚点** | 字幕带定位、OCR 常驻宿主、归一化去重、对齐与积分、入库 | 3~4 人日 | 用户关闭字幕；弹幕遮挡；OCR 误差 | 字幕开启时覆盖 ≥95% 播放时长；锚点误差中位 ≤3 s、P95 ≤8 s；抽样 100 句 CER ≤8% |
| **P3 本地 ASR** | WASAPI 进程回环 + SenseVoice-Small + 分段对齐 + 质量评估 | 8~12 人日 | 音频采集稳定性/分发体积；中文标点 | 无字幕课程覆盖 ≥90%；CER ≤12%；1 h 音频 CPU ≤10 min、GPU ≤2 min；内存峰值 ≤1.5 GB |
| **P4 体验完善** | 多窗口选择、暂停提示、失败自愈、连播换 P 检测、用户引导 | 3~5 人日 | 边界状态组合多 | 连续 3 节课无人工干预完成采集；异常均有可见原因提示 |

依赖关系：P0 → P1 → P2；P3 独立可延后；P4 跟随 P1/P2。**P1 完成即可对外称「桌面客户端可采集课件」**，字幕能力作为增量。

---

## 8. 明确不做

1. **不做 UI 自动化/模拟点击**：不点击客户端按钮、不移动用户鼠标、不注入按键。
2. **不注入客户端进程**：不做 DLL 注入、API Hook、内存读取。
3. **不读取或解密客户端 Cookie**：不复用登录态（隐私 + Chromium 加密策略不稳定）。
4. **不解析客户端 leveldb/IndexedDB 拿进度**：实测无明文，且随版本必坏。
5. **不做受保护内容（DRM）捕获**。
6. **不做多窗口并发采集**：一期只支持一个播放窗口（多窗口需用户选择）。
7. **不做弹幕/评论/推荐流采集**。
8. **不做倍速下的精确时间**：倍速时积分需乘速率且会放大漂移；一期在非 1.0x 时给出精度告警，或直接按帧内容去重（不影响课件页）。
9. **不改造课程名截断与浮层相关代码**（已完成的独立改动，不在本任务范围）。

---

## 9. 附录：实测数据与验证脚本

产物目录（临时实验，不入库）：`work/tmp-bili-probe/`

| 文件 | 说明 |
| --- | --- |
| `win-enum.ps1` / `win-enum.log` | 枚举客户端窗口：HWND、窗口/客户区矩形、样式、DPI、最大化状态 |
| `uia-probe.ps1` | UIA 树遍历：仅窗口级节点，渲染容器无子节点 |
| `msaa2.ps1` | MSAA/IAccessible：`accChildCount=0`，无控件树 |
| `storage-probe.ps1` | 本地存储扫描：无明文 BV/progress 键；Cookies 库存在 |
| `electron-capture.js` / `capture-report.json` | 窗口与屏幕捕获对照：窗口源可用、颜色/亮度统计 |
| `window-capture.png` | 客户端窗口真实截图（含课程画面与字幕） |
| `bbox2.ps1` | 标题栏与视频区几何测量（59/954 = 6.2%，16:9 误差 0.7%） |
| `ocr-subtitle.ps1` / `subtitle-crop.png` | 字幕带裁切 + Windows OCR（20 ms，文本正确） |
| `list-windows.js` | 验证 `window:<HWND>:0` 与 Win32 HWND 一致（262814） |

关键数值汇总：

| 指标 | 值 |
| --- | --- |
| 客户端版本 / 内核 | 1.17.2.4482 / Chromium（Electron 系） |
| 窗口 / 客户区 | 1477×880 / 1462×866（DPI 168，175%） |
| 窗口截图 | 1600×954，中心亮度 233，唯一色 1289 |
| 标题栏占比 | 59 px = 6.2%（1600 宽截图） |
| 视频区 | 全宽 16:9，误差 0.7%（左右各约 5 px 黑边） |
| 字幕 OCR | 20 ms / 帧（1600×114） |
| UIA / MSAA 控件数 | 0（仅窗口根节点） |
| 本地端口 | 22331（Express，catch-all）、62794（bilipc 播放代理） |

> 说明：本机正在播放的视频标题、画面截图仅用于验证可行性；上述脚本均为临时验证代码，未进入 `apps/`、`packages/`、`services/`。
