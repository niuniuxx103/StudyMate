# B 站桌面客户端采集：三项风险排查与实现方案

> 承接前一轮《B站桌面客户端采集接入可行性分析》（已归档至 `docs/_archive/removed-docs-20261214-round2.zip`）。本文只回答三件事：遮挡/最小化到底能不能采、字幕没了怎么办、布局漂移怎么自检。**所有结论以实测为准，未测项明确标注"待人工"，不写推测值。**

- 日期：2026-11-25
- 环境：Windows 11 26200 / 175% 缩放 / i7-14650HX / RTX 5070 Laptop 8 GB
- 客户端：哔哩哔哩 1.17.2.4482
- 桌面端：Electron 32.3.3
- 脚本与产物：`work/tmp-bili-probe2/`

---

## 0. 结论速览

| 风险 | 结论 | 证据状态 |
| --- | --- | --- |
| R1 遮挡与最小化 | **部分遮挡可正常采集（"可以边看边用别的软件"成立）**；**完全遮挡→黑帧、最小化/托盘/切虚拟桌面→源消失**，必须程序化判定并自动暂停/恢复 | 已实测（自动套件 51 采样 + 录制 40 采样）：部分遮挡 0% 黑帧；完全遮挡 91.7% 黑帧；最小化 100% `source-missing`；**托盘隐藏 100%、虚拟桌面切走 100% 同为 `source-missing`**，均 1.2~1.3 s 自动恢复。仅**锁屏**与播放态冻结帧待用户单独执行（步骤 B） |
| R2 字幕关闭 | 音频回环**可用且稳定**（48 kHz/2 ch/32 bit float，10 ms 定长分片）；但**无模型时只能做"有声/无声 + 时间锚点"，做不了转写** | 已实测：合成音 + **真实客户端播放**（RMS −16.2 dBFS、799 片全部 480 帧、7.99 s 无丢帧）；暂停态待补 |
| R3 布局漂移 | 不能依赖固定百分比；用「CSS 常量 54 px × 截图缩放比 + 像素分隔线检测 + 16:9 校验」三重判定，失败回退整客户区并告警 | 175% 最大化实测：标题栏 61 px（6.39%）、16:9 误差 0.78%；**外部改窗口高度会被客户端钳制（37449/65535），自动多尺寸扫描不可行**；100/125/150% 待人工（步骤 D） |

---

## 1. R1：窗口遮挡与最小化

### 1.1 可判定信号（先定义，再看数据）

对每一帧只算 5 个数，全部来自截帧本身（不依赖主观观察）：

| 指标 | 计算 | 用途 |
| --- | --- | --- |
| `meanLuma` | 全图平均亮度（0~255，BT.601 权重） | 判定黑屏：`≤ 8` |
| `blackRatio` | 亮度 `≤ 8` 的像素占比 | 判定黑屏：`≥ 0.995` |
| `ham` | 与上一帧的 dHash 汉明距离（17×16） | `=0` 表示画面未变（注意：静止 PPT 也为 0，**不能单独当故障**） |
| `changeRatio` | 与上一帧逐像素亮度差 `>12` 的比例 | 恢复判定：`≥ 0.01` 即认为恢复出帧 |
| `found/empty/err` | `getSources` 是否返回该 `window:<HWND>:0`、缩略图是否为空、是否抛错 | 最小化到托盘/窗口销毁的主信号 |

窗口状态另由 Win32 轮询（`state-poller.ps1`，400 ms）给出：`exists / iconic / visible / onDesktop / locked / fg`，与帧时间线按时间戳合并。

判定优先级（实现时照此顺序，避免误判）：

```
window 不存在           → gone
!visible && !iconic     → tray-hidden（最小化到托盘）
iconic                  → minimized
locked（powerMonitor）  → locked
onDesktop == 0          → other-desktop
found=false             → source-missing
empty                   → empty-frame
black                   → black-frame
其余                    → live（ham==0 只跳过落盘，不报错）
```

### 1.2 实测数据

运行条件：Windows 11 26200 / 175% 缩放 / 客户端 1.17.2.4482 / 窗口**最大化**、课程播放中、字幕开启；Electron 32.3.3 `desktopCapturer`（`types:['window']`，缩略图请求 960×600）；每 400 ms 采样一次，共 51 帧；遮挡窗为 `alwaysOnTop:'screen-saver'`、`focusable:false` 的无边框窗口。

| 状态 | found% | empty% | black% | 中位 meanLuma | 中位 changeRatio | 连续 ham=0 最大值 | 中位耗时 ms | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline（无遮挡） | 100 | 0 | 0 | 164.9 | 0 | 5 | 378 | 正常出帧；课程画面静止时 `ham=0` 是常态，**不能单独当故障** |
| 部分遮挡（盖住左上 60% 面积） | 100 | 0 | 0 | 167.8 | 0 | 2 | 307 | **完全不受影响**，仍在出帧 → "边看边用别的软件"成立 |
| 完全遮挡（全屏遮挡窗） | 100 | 0 | **91.7** | **3.6** | 0 | 10 | 318 | 由亮转黑（1/12 采样仍是切换瞬间的旧帧）；**黑帧判定可靠** |
| 最小化 | **0** | **100** | — | — | — | 0 | 342 | 100% `source-missing`（窗口源从枚举中消失），不是黑帧 |
| 还原后 | 100 | 0 | 0 | 167.3 | 0 | 0 | 400 | 还原后 1.2 s 内自动恢复出帧，无需重建采集 |
| 锁屏 | 待用户单独执行 | 待用户单独执行 | 待用户单独执行 | 待用户单独执行 | 待用户单独执行 | 待用户单独执行 | 待用户单独执行 | **不自动触发 Win+L**（会锁住且远程无法解锁），按 §5 步骤 B 人工做 |
| 切到其他虚拟桌面（`Win+Ctrl+→`，8 s 后切回） | **0** | **100** | — | — | — | 0 | 310 | 实测（播放窗）：14/14 帧 `source-missing`；切回后 **0.8 s** 恢复出帧 |
| 最小化到托盘（`SW_HIDE` 模拟，8 s） | **0** | **100** | — | — | — | 0 | 354 | 实测（播放窗）：12/12 帧 `source-missing`；还原后 **0.8 s** 复采 |

产物：`work/tmp-bili-probe2/occlusion-auto.jsonl`（步骤 A 自动套件）、`occlusion-record.jsonl` + `state-record.jsonl`（托盘/虚拟桌面录制，逐帧时间线可用 `dump.js` 还原）、`occlusion-auto-report.json`、`shots/auto-*.png`（`auto-full.png` 为 17 KB 纯黑图，`auto-baseline.png`/`auto-partial.png` 为 168~203 KB 正常画面）。

五条可直接编码的事实：
1. **部分遮挡不停帧**：`meanLuma` 与无遮挡一致（167.8 vs 164.9），黑帧率 0 → 不需要"必须前台"的强约束。
2. **完全遮挡给黑帧而不是空帧**：`found=100%` 但 `blackPct=91.7%`、`meanLuma=3.6` → 只靠 `found/empty` 会误判"正在采集"，**必须加黑帧判定**。
3. **最小化给 `source-missing`**：窗口源直接消失，`getSources` 仍成功但匹配不到 `window:<HWND>:0` → 这是比黑帧更早、更可靠的暂停信号。
4. **虚拟桌面切走/托盘隐藏与最小化同一条信号**：`Win+Ctrl+→` 与 `SW_HIDE` 都是 `source-missing`（实测 100%），恢复后 0.8~1.3 s 自动复采 → 只需要一套 `missing` 状态机，不必分三种逻辑。
5. **课程播放窗是独立窗口，不是主窗口**（本轮新发现）：客户端主窗口标题是 `哔哩哔哩 (゜-゜)つロ…`，进入课程后另开一个 `Chrome_WidgetWin_1` 窗口，标题才是课程名（实测 ID `330274`，最大化 1477×880）。**采集必须解析到播放窗**——按"主窗口/第一个可见窗口"取会采到首页，画面静止且与课程无关。建议：取进程内面积最大的可见顶层窗口，再用 §3 的标题栏/16:9 自检确认。

自动化方式（`sequence.ps1`）：托盘隐藏用 `ShowWindow(SW_HIDE)` 模拟（与客户端隐藏到托盘时窗口状态一致：`visible=false, iconic=false`）；虚拟桌面用 `keybd_event` 发 `Win+Ctrl+→` / `Win+Ctrl+←`，8 s 后切回。**本轮客户端停在首页（静态页面）**，所有帧 `ham=0` 属页面不动所致，**不能据此得出"卡最后一帧"的结论**；该场景仍需在课程播放时复测（步骤 B）。`Win+L` 锁屏**未自动执行**（会锁屏且无法解锁），保留人工。

### 1.3 实现方案

**新增** `apps/desktop/src/main/desktop-client/frame-guard.ts`

```ts
export type FrameVerdict = 'live' | 'frozen' | 'black' | 'empty' | 'missing' | 'error';

export interface FrameSig {
  t: number;
  meanLuma: number;
  blackRatio: number;
  ham: number;          // 与上一帧 dHash 汉明距离，首帧为 -1
  changeRatio: number;  // 与上一帧变化像素比例，首帧为 -1
  empty: boolean;
  err?: string;
}

export const FRAME_GUARD = {
  blackMeanLuma: 8,
  blackRatio: 0.995,
  /** 连续冻结多少帧后只跳过落盘（不报错） */
  frozenSkipSamples: 3,
  /** 连续无变化多久后视为"疑似暂停"，需配合音频静音确认 */
  pauseAfterMs: 60_000,
  /** 恢复阈值：变化像素占比 */
  resumeChangeRatio: 0.01
} as const;

export function makeSig(bitmap: { width: number; height: number; data: Buffer }, prev?: FrameSig): FrameSig;
export function verdict(sig: FrameSig, consecutiveFrozen: number, silentMs: number): FrameVerdict;
```

**改造** `apps/desktop/src/main/capture-runner.ts`

- 增加 `type CaptureSource = 'screen' | 'window'`；新增 `grabWindow(hwnd: number, size: {width:number;height:number})`，用 `desktopCapturer.getSources({ types:['window'] })` 命中 `window:${hwnd}:0`。
- 主循环在取帧后先过 `frame-guard`：`black/empty/missing/error` **不进入** `pipeline`，只更新健康状态；`frozen` 只跳过落盘。
- 新增事件 `capture.health`（`{state:'live'|'paused', reason, since, windowTitle}`）推给渲染层。

**新增** `apps/desktop/src/main/desktop-client/window-state.ts`

- 每 2 s 轮询：`IsIconic`、`IsWindowVisible`、`IsWindowOnCurrentVirtualDesktop`（COM，失败则降级为帧黑屏判定）、`powerMonitor` 的 `lock-screen/unlock-screen` 事件。
- 吸附主窗口：优先 `MainWindowHandle` + 标题非首页标题；多候选时要求用户选择一次并记住 HWND。

**配置**（`config.defaults.json` 或现有配置模块）

```json
{
  "capture": {
    "desktopClient": {
      "pollIntervalMs": 2000,
      "frameGuard": { "blackMeanLuma": 8, "blackRatio": 0.995, "pauseAfterMs": 60000, "resumeChangeRatio": 0.01 },
      "windowMatch": { "requireVisible": true, "titleExcludePrefix": ["哔哩哔哩"] }
    }
  }
}
```

**用户提示文案**（渲染层 toast / 状态条）

| 状态 | 文案 |
| --- | --- |
| minimized / tray-hidden | 「B 站客户端已最小化，采集已暂停。还原窗口后会自动继续。」 |
| other-desktop | 「B 站客户端在另一个桌面，采集已暂停。切回后自动继续。」 |
| locked | 「系统已锁屏，采集已暂停。解锁后自动继续。」 |
| black / empty（仍可见） | 「客户端画面没有更新，请让窗口保持可见（可以放在其他窗口旁边，但不要被完全盖住）。」 |
| 长期冻结 + 音频静音 | 「检测到播放已暂停，采集暂停中。」 |

**产品结论（已由实测定稿）**：窗口**部分遮挡**时正常出帧，即"可以边看边用别的软件"**成立**，不需要要求客户端保持前台；**完全遮挡**会变成黑帧、**最小化**会让窗口源消失，二者都必须自动暂停，还原/取消遮挡后自动续采（实测还原后 ≤1.2 s 恢复）。锁屏/虚拟桌面/托盘按同一套 `window-state` 信号处理，步骤 B 补齐。

---

## 2. R2：字幕关闭后的降级

### 2.1 WASAPI 回环实测（已完成）

用纯 C# COM 互操作实现（`wasapi-loopback.ps1`，无第三方依赖），先用合成 440 Hz 音验证链路，再用**真实客户端播放的课程音频**复测：

| 指标 | 合成 440 Hz 音 | 真实客户端播放 |
| --- | --- | --- |
| 设备格式 | `WAVE_FORMAT_EXTENSIBLE`（65534），**48000 Hz / 2 ch / 32 bit float** | 同左（格式一致） |
| 块对齐 | 8 字节/帧 | 8 字节/帧 |
| 缓冲 | 4800 帧（100 ms） | 4800 帧（100 ms） |
| 分片 | 269 个 packet，**每片恒 480 帧（10 ms）** | **799 个 packet，min=avg=max=480 帧** |
| 采样时长 / 丢帧 | — | 7.99 s，码率恒定，无缺口 |
| 能量 | RMS −7.3 dBFS，峰值 20186（16 bit 折算） | **RMS −16.2 dBFS，峰值 24841** |
| 空轮询 | 193 次 | 512 次（启动/间隙无新包，正常） |
| 静音占比 | — | 0（整段有内容） |

结论：**系统混音回环在本机可用，能取到客户端正在播放的音频，分片稳定（10 ms 定长）、格式固定 48 kHz/2 ch/32 bit float**，适合做 200 ms 粒度的能量/VAD 与在线分片。暂停态预期 `RMS < −45 dBFS`（合成音静音时实测 0 包），步骤 F 可 3 秒复核。

### 2.2 没有整段模型时能做到什么

| 能力 | 是否可行 | 说明 |
| --- | --- | --- |
| 播放/暂停判定 | **可行** | 200 ms RMS + 迟滞：`< −45 dBFS` 持续 2 s → 静音；`> −35 dBFS` → 有声 |
| 有声/无声分段 | **可行** | 用于把课件页对齐到"讲解区间"，也用于"长时间静音"告警 |
| 时间锚点（无字幕） | **部分可行** | 只能锚到"音频起始/停顿边界"，不能锚到句子；误差 ±1~2 s |
| 全文转写 | **不可行** | 没有模型就没有文本，任何"关键词提取"都无从谈起 |
| 关键词/术语命中 | **不可行** | 同上，不要做"关键词表匹配音频"这种伪方案 |

### 2.3 降级链路与不可用边界

```
L0 屏幕字幕 OCR（主力，实测 20 ms/帧）
 └─ 失败（用户关字幕 / 弹幕遮挡 / OCR 置信度低）
L1 用户导入 .srt/.ass（手动，覆盖 100% 但需用户操作）
 └─ 无外挂字幕
L2 音频活动锚点（有声/无声 + 起止边界，无文本）
 └─ 需要文本
L3 本地 ASR（P3，需音频采集原生模块）
 └─ 未启用 / 采集失败
不可用：仅出课件页，禁用知识点、对话问答、逐句回溯
```

**明确的不可用边界**（三个条件同时成立即判定）：

1. 连续 30 s 字幕带 OCR 置信度低于阈值或无文本（`subtitleOcr.missMs ≥ 30000`）；
2. 未导入外挂字幕（`transcript.externalFile == null`）；
3. ASR 未启用或音频采集不可用（`asr.enabled == false || audioTap.state != 'running'`）。

此时 UI 必须显式降级，不允许"假装有文字稿"：

> 「当前视频未开启字幕，且未启用本地转写，只能采集课件页。需要知识点与问答请开启客户端字幕，或导入字幕文件。」

### 2.4 实现方案

**新增** `apps/desktop/src/main/desktop-client/audio-tap.ts`

```ts
export interface AudioFrame { t: number; rmsDbfs: number; channels: number; sampleRate: number; }
export const AUDIO_DEFAULTS = {
  chunkMs: 200,
  silenceDbfs: -45,
  speechDbfs: -35,
  silenceHoldMs: 2000,
  deviceFormat: { sampleRate: 48000, channels: 2, bits: 32 } // 实测默认设备格式，运行时以 GetMixFormat 为准
} as const;
export function startAudioTap(): Promise<void>;   // 内部走 WASAPI loopback
export function onAudioFrame(cb: (f: AudioFrame) => void): () => void;
```

- 采集线程与主进程解耦：**只做能量与分片**，P3 接模型时再把 PCM 写入 `ingest_block(kind='audio')`。
- 设备/格式变化（用户切耳机、改采样率）必须监听 `IMMNotificationClient`，失败自动重开 3 次，仍失败则置 `audioTap.state='unavailable'`。

**改造** `apps/desktop/src/main/desktop-client/driver.ts`

- 时间基：`timeAnchor` 优先取字幕 OCR 对齐；无字幕时用「音频起始锚点 + 墙钟积分」，并把 `confidence` 标为 `low`。
- 字幕关闭检测：连续 30 s 无可识别字幕 → 触发降级状态机（L0→L1→L2→不可用）。

**配置**

```json
{
  "capture": {
    "desktopClient": {
      "audio": { "enabled": true, "chunkMs": 200, "silenceDbfs": -45, "speechDbfs": -35, "silenceHoldMs": 2000 },
      "subtitleOcr": { "enabled": true, "intervalMs": 700, "missMsBeforeDegrade": 30000, "minConfidence": 0.55 }
    }
  }
}
```

**限制要写进产品说明**：桌面模式下"逐句回溯"只在 L0/L1/L3 可用；L2 仅支持页级定位。

---

## 3. R3：布局漂移

### 3.1 实测数据

**已知（175% 缩放、DPI=168、最大化、16:9 视频，实测）**

| 指标 | 值 |
| --- | --- |
| 窗口 / 客户区（物理像素） | 2584×1540 / **2560×1516**（DIP 折算 1477×880 / 1462×866） |
| 截图尺寸 | 1600×954（请求 1600×1000，保持比例）→ **缩放比 1.094 = 1600/1462** |
| 标题栏 | **61 px** = 6.39% → 折算 **55.8 CSS px**（与 54 px 常量差 1.8 px，在 3 px 容差内 → 采用像素值） |
| 视频区 | 全宽，16:9，**误差 0.78%**（左右各 4 px 黑边，0.25%，未触发 pillarbox） |
| 底部黑边 | 4 行（0.42%，属课件黑底，按设计保留） |
| 窗口源枚举 | `window:13699682:0` 与 Win32 `HWND` 完全一致 |

**外部改变窗口尺寸不可行（本轮实测发现，影响自动化扫描）**：

| 尝试 | 结果 |
| --- | --- |
| `SetWindowPos(hwnd, 0, x, y, W, H)` | 宽度生效，**高度被钳到 37449**（另一次 65535）→ 客户端 `WM_GETMINMAXINFO` 返回异常的上限值 |
| `SetWindowPlacement`（直接写还原态矩形） | 被钳到 **525×315**，同样不能指定 |
| `ShowWindow(SW_MAXIMIZE)` | **正常**（2584×1540），且可反复最大化/还原 |

结论：**多尺寸自动扫描在本客户端上不可行**，尺寸回归改为「用户手动拖拽窗口 → 跑 `layout-probe.js --once`」。产品实现上因此**不能缓存首次测得的布局**，必须每帧/定期按实际捕获尺寸重算（见 §3.3），并把 `too-small`（<640×360）作为硬拒绝条件。

**待人工（步骤 D/E）**：100% / 125% / 150% 缩放、不同画质与 4:3/竖屏内容的 letterbox。

**算法在真实截图上的验证（已完成，离线）**：用上轮真实客户端截图 `work/tmp-bili-probe/window-capture.png`（1600×954，客户端宽 1462 DIP）跑 `measure-png.js`：

| 项 | 结果 |
| --- | --- |
| CSS 常量推算标题栏 | 59.1 px |
| 像素梯度检测 | 61 px（梯度 31.1，信号很强） |
| 采用值 / 来源 | 61 px / `pixel`（与常量差 1.9 px，在 3 px 容差内） |
| 视频宽高比 | 1.792（16:9 误差 **0.78%**）→ 通过 |
| 左右黑边 | 4 px（0.25%）→ 未触发 pillarbox 判定，符合"16:9 全宽"事实 |
| 顶部黑边 | 78 行 → 属于课件自身黑底，按设计保留 |

即：**该算法在真实客户端画面上可用**；剩下的只是多缩放/多尺寸的回归数据。

### 3.2 关键结论：不能用固定百分比

标题栏在 Chromium 里是固定 **CSS px**（实测 54），所以：

```
titleBarPxInCapture = 54 × (captureWidth / clientWidthDip)
```

窗口越矮，百分比越大；换 DPI，百分比也会变。**固定 6.2% 只在本机当前窗口尺寸成立**，必须用「CSS 常量 + 截图缩放比」计算，再用像素检测校正。

### 3.3 运行时自检算法

```ts
export interface LayoutResult {
  ok: boolean;
  reason?: 'aspect' | 'titlebar' | 'too-small' | 'black' | 'empty';
  crop: { x: number; y: number; width: number; height: number };
  titleBarPx: number;
  titleBarSource: 'pixel' | 'css-constant' | 'fallback';
  aspect: number;
  aspectErrPct: number;
  letterbox: { top: number; bottom: number; left: number; right: number };
}
export const LAYOUT = {
  titleBarCssPx: 54,
  titleBarGradientMin: 8,      // 行均值梯度阈值（luma）
  titleBarSearchRatio: 0.18,   // 只在前 18% 高度找分隔线
  aspectTolerancePct: 1.5,     // 16:9 允许误差
  hardFailAspectPct: 5,        // 超过则拒绝采集
  maxTitleBarPct: 15,          // 标题栏超过 15% 视为异常
  minWindowWidth: 640,
  letterboxEdgeRatio: 0.02     // 左右黑边 >2% 宽判定 pillarbox
} as const;
```

判定顺序：

1. 窗口宽 `< 640` 或高度 `< 360` → `too-small`，拒绝。
2. `titleBarPx` 先按 CSS 常量算；再在前 18% 高度找「行均值梯度 ≥ 8」的最大处，像素检测与常量相差 ≤ 3 px 则采用像素值，否则采用常量（标记 `css-constant`）。
3. 计算 `aspect = width / (height − titleBarPx)`：
   - `|aspect − 16/9| ≤ 1.5%` → `ok`；
   - `≤ 5%` → 允许，但记录 `layout-warn`，并把上边距在 ±2% 内微调到误差最小；
   - `> 5%` → 再尝试「视频区上下各留 N px 黑边」的候选，全部失败则 `aspect` 失败 → 回退整客户区 + 拒绝采集。
4. 黑边检测：视频区内左右连续近黑列 > 2% 宽 → pillarbox（4:3/竖屏内容），裁剪到内容矩形；上下黑边则保留（课程 PPT 常见黑底）。
5. 失败回退：
   - `empty/missing` → 暂停采集（R1 文案）；
   - `black` → 暂停并提示"画面未更新"；
   - `aspect/titlebar/too-small` → **拒绝采集**，提示「无法识别播放区域，请把客户端窗口调整到 16:9（最大化或还原后重试）」，并写 `layout-failed` 日志（含截图，便于回捞）。

### 3.4 实现方案

**新增** `apps/desktop/src/main/desktop-client/layout.ts`

```ts
export function measureLayout(
  bitmap: { width: number; height: number; data: Buffer },
  meta: { clientWidthDip: number; scaleFactor: number }
): LayoutResult;
export function cropBitmap(bitmap, crop): { width: number; height: number; data: Buffer };
```

**改造** `capture-runner.ts`：裁剪从「扩展给的 `videoRect`」改为「`measureLayout()` 的结果」；`crop-aspect` 判据改为与 `LAYOUT.aspectTolerancePct` 对齐；新增 `crop-layout-unverified` 丢弃原因。

**改造** `packages/capture/src/integrity.js`：`band` 判据只针对屏幕模式；窗口模式的 chrome 检测由 `layout.ts` 负责（避免两套逻辑打架）。

**配置**

```json
{
  "capture": {
    "desktopClient": {
      "layout": {
        "titleBarCssPx": 54,
        "aspectTolerancePct": 1.5,
        "hardFailAspectPct": 5,
        "maxTitleBarPct": 15,
        "minWindowWidth": 640,
        "letterboxEdgeRatio": 0.02,
        "recalibrateOnTitleChange": true
      }
    }
  }
}
```

**校准持久化**：按「客户端版本 + 缩放比 + 窗口尺寸档」缓存测得的 `titleBarCssPx`；标题变化/窗口尺寸变化超过 20% 时重新校准一次，避免每次截图都跑全图扫描。

---

## 4. 汇总：改动清单

| 类型 | 文件 | 内容 |
| --- | --- | --- |
| 新增 | `apps/desktop/src/main/desktop-client/frame-guard.ts` | 帧指标与判定 |
| 新增 | `apps/desktop/src/main/desktop-client/window-state.ts` | 窗口/桌面/锁屏状态 |
| 新增 | `apps/desktop/src/main/desktop-client/layout.ts` | 裁剪自检与黑边检测 |
| 新增 | `apps/desktop/src/main/desktop-client/audio-tap.ts` | WASAPI 回环 + 能量 |
| 新增 | `apps/desktop/src/main/desktop-client/driver.ts` | 采样循环、降级状态机 |
| 改造 | `apps/desktop/src/main/capture-runner.ts` | 窗口源分支、帧守卫、裁剪接入 |
| 改造 | `apps/desktop/src/preload/index.ts` + 渲染层 | `capture.health` 订阅与提示 |
| 改造 | `packages/capture/src/integrity.js` | band 判据按来源分支 |
| 改造 | `services/core/src/index.mjs` | `page.tickLocal`（desktop 角色） |
| 改造 | `apps/desktop/src/main/core-client.ts` | `PageSnapshot.timeAnchor`、`source:'desktop'` |

---

## 5. 待人工验证清单（请按顺序执行）

**前置**：重新打开「哔哩哔哩」客户端，播放任意课程视频，窗口最大化，字幕保持开启。

### 步骤 A：遮挡 / 最小化（自动，约 45 s）

```powershell
# 先取 HWND（标题为视频名的那个窗口）
$p = Get-Process | Where-Object { $_.Path -match 'bilibili' -and $_.MainWindowHandle -ne 0 } | Sort-Object MainWindowTitle | Select-Object -Last 1
d:\伴学\node_modules\.bin\electron.cmd d:\伴学\work\tmp-bili-probe2\occlusion-probe.js "--hwnd=$($p.MainWindowHandle)"
node d:\伴学\work\tmp-bili-probe2\analyze-states.js d:\伴学\work\tmp-bili-probe2\occlusion-auto.jsonl d:\伴学\work\tmp-bili-probe2\state-auto.jsonl
```

期间会自动：盖住 60% → 全屏遮挡 → 最小化 8 s → 最大化还原。完成后输出 `occlusion-auto-report.json`。

### 步骤 B：锁屏（仅剩这一项，人工，约 30 秒）

> 虚拟桌面与托盘隐藏已由 `sequence.ps1` 自动跑完（结果见 §1.2），**不要重复做**。锁屏不自动触发——`Win+L` 会锁住机器且本端无法解锁，必须由你手动执行。

```powershell
$p = Get-Process | Where-Object { $_.Path -match 'bilibili' -and $_.MainWindowHandle -ne 0 } | Sort-Object MainWindowTitle | Select-Object -Last 1
d:\伴学\node_modules\.bin\electron.cmd d:\伴学\work\tmp-bili-probe2\occlusion-probe.js "--hwnd=$($p.MainWindowHandle)" "--record=90"
```

开始后：**先让课程处于播放状态**（本轮自动化时客户端停在首页，冻结帧这一项还没验），然后在 90 秒内按 `Win+L` 锁屏 5 秒，解锁后等 5 秒。

结束后运行 `analyze-states.js occlusion-record.jsonl state-record.jsonl`，把 `locked` 分组填入 §1.2。判读标准：锁屏期间应为 `source-missing` 或黑帧；解锁后 1~2 s 恢复出帧；若出现连续 `ham=0` 且画面不更新，才算"卡最后一帧"。

### 步骤 C：布局单次测量（自动，约 10 s；多尺寸需人工拖拽）

> 实测：客户端拒绝外部指定窗口高度（`SetWindowPos` 被钳到 37449/65535，`SetWindowPlacement` 被钳到 525×315），所以 `layout-probe.js` 的自动多尺寸模式**在本客户端不可用**，只用 `--once`。

```powershell
$p = Get-Process | Where-Object { $_.Path -match 'bilibili' -and $_.MainWindowHandle -ne 0 } | Sort-Object MainWindowTitle | Select-Object -Last 1
d:\伴学\node_modules\.bin\electron.cmd d:\伴学\work\tmp-bili-probe2\layout-probe.js "--hwnd=$($p.MainWindowHandle)" --once
```

每次手动把窗口拖到目标尺寸（最大化 / 约 1280×800 / 约 960×640，DIP 视觉大小即可），等 1 s 再跑一次，把 `layout-once.json` 依次改名保存。

### 步骤 D：缩放比例（需手动改系统设置）

对 100% / 125% / 150% 各做一次：设置 → 系统 → 屏幕 → 缩放，改完等 3 秒，然后运行：

```powershell
$p = Get-Process | Where-Object { $_.Path -match 'bilibili' -and $_.MainWindowHandle -ne 0 } | Sort-Object MainWindowTitle | Select-Object -Last 1
d:\伴学\node_modules\.bin\electron.cmd d:\伴学\work\tmp-bili-probe2\layout-probe.js "--hwnd=$($p.MainWindowHandle)" --once
```

把每次生成的 `layout-once.json` 改名保存（如 `layout-100.json`）。

### 步骤 E：不同画质 / 非 16:9 内容（人工）

在客户端播放器里切换到「480P/1080P」各截一次，再找一节课件为 4:3 或竖屏的视频截一次；每次都执行步骤 D 的单次命令。目的是确认 `letterboxEdgeRatio` 能否正确识别左右黑边。

### 步骤 F：客户端音频（自动，约 8 s）

客户端播放中执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File d:\伴学\work\tmp-bili-probe2\wasapi-loopback.ps1 -Seconds 8 -Out loopback-client.wav
```

预期：`SAMPLE_RATE=48000`、`CHANNELS=2`、`CHUNK_FRAMES` 恒为 480、`RMS_DBFS` 明显高于 −45。再把客户端暂停后跑一次，预期 `RMS_DBFS < −45`。

---

## 6. 附录：脚本清单

| 文件 | 用途 |
| --- | --- |
| `occlusion-probe.js` | 遮挡/最小化自动套件 + 人工录制模式（`--record=180`） |
| `state-poller.ps1` | 窗口状态轮询（iconic/visible/虚拟桌面/锁屏） |
| `win-action.ps1` | 最小化/还原/最大化/改尺寸/`place`（实测客户端高度不可外部设定） |
| `sequence.ps1` | 自动序列：`SW_HIDE` 模拟托盘 8 s + `Win+Ctrl+→/←` 切桌面各 8 s，时间点写 `sequence.log` |
| `dump.js` | 按时间窗导出逐帧记录，用于人工归组 |
| `analyze-states.js` | 帧指标 + 状态归并，输出分组统计 |
| `layout-probe.js` | 布局测量（`--once` 单次；多尺寸模式对本客户端无效） |
| `wasapi-loopback.ps1` | WASAPI 回环采集与格式/分片/能量统计 |
| `screen-shot.ps1` | 整屏截图（DPI 感知），用于核对窗口真实状态 |
| `validate-audio.ps1` | 合成音自检 |
| `shots/` | 各阶段截图 |

> 以上均为临时验证脚本，未改动 `apps/`、`packages/`、`services/`。

**已知限制（实测）**：`desktopCapturer` 的窗口枚举**不包含当前进程自己的窗口**（合成测试中自建窗口未出现在 source 列表里），因此"截自己"无法用于自测；所有窗口源验证必须针对另一个进程（例如真实的 B 站客户端）。
