# 方案 C：B 站桌面客户端无字幕视频 ASR 补全 — 实现规格

> 日期：2026-11-27
> 依据：用户批准的「方案 C」；调用方补充约束——**模型分发方式等用户拍板，当前不把模型打进安装包**。
> 本文把文件、函数、协议、阈值、验证口径定死；实现阶段不再改设计。

## 1. 目标与验收

无字幕视频当前链路为：`transcript=0 → p2 不调度 → kp=0 → 气泡 NO_WINDOW、对话无课程上下文`。
本方案在 B 站桌面客户端采集链路内增加本机 ASR：

1. 隐藏渲染窗口用系统回环采集正在播放的音频（Windows `getUserMedia` + `chromeMediaSource: 'desktop'`），16 kHz 单声道 Int16。
2. 按 10 s 分片，静音片跳过；每片写临时 WAV，调用 `sherpa-onnx-offline`（SenseVoice int8）转写。
3. 转写文本按句切分、按字长分配片内时间，以 `source='asr'` 上报 `desktop.subtitle.report`，复用既有 `p1.subtitleReport → p2.ingestSubtitles → kp` 管线。
4. 模型来源可配置：
   - `bundled`：`resources/asr/`（随包，当前**不放入**模型）；
   - `download`：首次开启时下载到 `userData/asr/`（当前默认路径）；
   - `CC_ASR_BIN / CC_ASR_MODEL / CC_ASR_TOKENS` 环境变量覆盖（开发与自测）。
5. 开关默认关闭；首次开启弹隐私确认（会录制电脑播放的声音，仅本机转写，不上传）。
6. 课程页可看到 ASR 状态：未开启 / 模型缺失或下载进度 / 已开启待播放 / 转写中（最近文本、延迟）/ 已转写段数。

**验收**

- 无字幕课程播放 ≥ 60 s 后：`transcript_segment` 出现 `source='asr'` 的新段，段数持续增长。
- 约 1 个调度周期（4000 ms 防抖 + 模型耗时）后 `knowledge_point` 出现新增。
- 课程页「语音转写（无字幕）」行状态与 DB 一致；最近一次文本非空。
- `npm run build`、`node --test`（新增纯函数测试）、`npm run package:win` 全部通过。
- 安装包内**不含** `resources/asr` 大文件；版本号 `0.4.2`；安装包体积与 0.4.1 同量级。

**非目标（本轮不做）**

- 不把 228 MB 模型打进安装包；随包/下载的最终取舍等用户拍板后再执行。
- 不改学习成果页课程库、课程名截断/悬停浮层。
- 不实现浏览器扩展侧 ASR；不改锁屏状态结论（仍标注「待用户单独验证」）。
- 不做说话人分离、热词、实时流式识别；不做音频上传云端。

## 2. 数据流

```
driver.tick（1 s）
  ├─ 现有：窗口探测/抓帧/布局/OCR/时间锚点
  └─ asrService.updateContext({active, playing, anchorMs, courseId, sessionId, title})
        ├─ active && playing && enabled && modelReady → ensureCapture()
        └─ 否则 → stopCapture()（暂停/最小化/锁屏/结束会话统一收敛）

asr.html（隐藏 BrowserWindow，backgroundThrottling=false）
  └─ getUserMedia(desktop audio) → AudioContext(16 kHz) → ScriptProcessor
       └─ 每 160000 帧（10 s）→ Int16Array → IPC cc:asr.pcm

asrService（main）
  ├─ 静音判定（RMS）→ 跳过或入队
  ├─ chunkStartMs 对齐：end = start + frames/16；漂移 > 2500 ms 时按当前 anchor 重锚
  ├─ 写 WAV（16 kHz mono 16-bit）→ spawn sherpa-onnx-offline
  ├─ 解析文本 → 按句切分 → 按字长分配 [start,end]
  └─ requestCore('desktop.subtitle.report', {segments, source:'asr', note:'desktop-asr'})

core
  p1.desktopSubtitle：source==='asr' 原样透传（其余仍按 official_sub）
    └─ p2.ingestSubtitles → normalizeSegments（已允许 asr）→ addTranscriptSegments → schedule(kp)
```

## 3. 新增文件与职责

### 3.1 `apps/desktop/src/main/desktop-client/asr-store.ts`

持久化开关与隐私确认（`userData/asr.json`），默认 `{enabled:false, consentAt:null, modelSource:'auto'}`。

```ts
export type AsrModelSource = 'auto' | 'bundled' | 'download';
export function getAsrSettings(): { enabled: boolean; consentAt: number | null; modelSource: AsrModelSource };
export function setAsrEnabled(enabled: boolean): boolean;
export function setAsrConsent(at?: number): number;
```

### 3.2 `apps/desktop/src/main/desktop-client/asr-audio.ts`（纯函数，可单测）

- `toInt16(input: Float32Array): Int16Array`
- `rmsOf(pcm: Int16Array): number`（归一化 0–1）
- `buildWav(pcm: Int16Array, sampleRate = 16000): Buffer`（44 字节头 + PCM）
- `planSegments(text, startMs, endMs): Array<{startMs,endMs,text,source:'asr',confidence:null}>`
  - 按 `。！？!?；;\n` 切句；单句 > 60 字时按 `，,、` 再切，仍超长则每 40 字硬切。
  - 时间按各句字数占比分配；单句最少 600 ms；末句收口到 `endMs`。
- `parseSherpaOutput(stdout, stderr): string`
  - 去 ANSI；优先读 `--output-filename` 产物；回退时丢弃含 `sherpa-onnx` 配置字样的行，剥离 `文件名:` 与 `0.0 -- 3.2 :` 前缀，保留含中文/字母的行。

### 3.3 `apps/desktop/src/main/desktop-client/asr-models.ts`

```ts
export type AsrModelState = 'missing' | 'downloading' | 'ready' | 'error';
export interface AsrModelInfo {
  source: 'env' | 'bundled' | 'userData' | 'none';
  dir: string | null;          // 含 sherpa-onnx-offline.exe 的目录
  bin: string | null;
  model: string | null;
  tokens: string | null;
  state: AsrModelState;
  progress: { file: string; downloaded: number; total: number } | null;
  error: string | null;
}
export function resolveAsrModel(): AsrModelInfo;
export function ensureAsrModel(onChange: (info: AsrModelInfo) => void): Promise<AsrModelInfo>;
```

解析顺序：

1. `CC_ASR_BIN`（可选 `CC_ASR_MODEL`、`CC_ASR_TOKENS`），三者齐全即 `ready`；
2. 随包目录：`app.isPackaged ? process.resourcesPath/asr : apps/desktop/resources/asr`；
3. `userData/asr/`（下载目录）；
4. 都没有 → `missing`。

下载（仅 `ensureAsrModel` 调用）：

- CLI：`https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-win-x64-shared-MD-Release-no-tts.tar.bz2`
- 模型：`https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx`
- tokens：同仓库 `resolve/main/tokens.txt`
- 目录：`userData/asr/download/` → `userData/asr/bin/`（`tar.exe -xjf` 解压，递归查找 `sherpa-onnx-offline.exe`，DLL 同目录）→ `userData/asr/model/`。
- 进度按文件累计字节回调；失败保留已下载文件但写 `error`，下一次开启重试（HTTP Range 断点续传，服务端不支持则重下）。
- 不信任网络内容：只解压到固定目录，下载文件名固定，不接受用户输入路径。

### 3.4 `apps/desktop/src/main/desktop-client/asr-service.ts`

单例 `asrService`，持有模型状态、采集窗口、转写队列与统计。

```ts
export interface AsrStatus {
  enabled: boolean;
  consentAt: number | null;
  model: AsrModelInfo;
  capture: { state: 'off'|'starting'|'recording'|'stopping'|'error'; message: string; since: number };
  stats: {
    chunks: number; voicedChunks: number; silentChunks: number; failedChunks: number;
    transcripts: number; lastAt: number | null; lastText: string | null; latencyMs: number | null;
  };
  active: boolean;
  courseId: number | null;
  lastError: string | null;
}

export class AsrService {
  start(): void;                    // 读开关；如开启则预热模型状态
  stop(): void;                     // 停采集、杀子进程、清理监听
  setEnabled(enabled: boolean): Promise<AsrStatus>;  // 开启且模型缺失时触发下载
  status(): AsrStatus;
  updateContext(ctx: { active: boolean; playing: boolean; anchorMs: number; courseId: number|null; sessionId: number|null; title: string|null; reason?: string }): void;
  setChangeListener(cb: () => void): void;
}
```

行为：

- `updateContext` 仅在 `active && playing && enabled && model.state==='ready'` 时 `ensureCapture()`，否则 `stopCapture()`；上一次上下文缓存，避免每秒重复启停。
- 采集窗口创建：`new BrowserWindow({ show:false, skipTaskbar:true, webPreferences:{ preload, backgroundThrottling:false, sandbox:false, contextIsolation:true } })`，加载 `asr.html`；`setContentProtection(true)`；不显示、不抢焦点。
- 采集启动：主进程注册 `session.defaultSession.setDisplayMediaRequestHandler`，返回屏幕源 + `audio:'loopback'`；渲染页用 `getDisplayMedia({video:true,audio:true})`（Electron 32 旧的 `getUserMedia({mandatory:{chromeMediaSource:'desktop'}})` 会崩渲染进程）。`webContents.send('cc:asr.ctrl', { action:'start' })`；停止前先 `{ action:'flush' }`，等待 400 ms 收尾分片再 `{ action:'stop' }`，然后销毁窗口（下次重新创建，避免设备状态残留）。
- 中文路径：`sherpa-onnx-offline` 按 ANSI 解析参数，模型/tokens/WAV 若在中文路径下会报不存在；因此这三类文件统一暂存到 `C:\Users\Public\XuewaASR\runtime`（硬链接优先，跨盘回退复制），exe 本身仍从原目录启动。
- 分片：默认 10 s；`frames > 192000`（12 s）强制截断；`rmsOf < 0.004` 且峰值 < 0.02 判静音。
- 时间对齐：维护 `chunkStartMs`；收到分片时 `end = chunkStartMs + frames/16`，若 `|latestAnchorMs - end| > 2500` 则 `start = latestAnchorMs - duration`，`end = latestAnchorMs`；随后 `chunkStartMs = end`。
- 串行队列：同一时刻只跑一个 `sherpa-onnx-offline`；队列上限 6，超出丢弃最旧并计 `failedChunks`。
- 子进程：`spawn(bin, args, { windowsHide:true })`，参数：
  `--tokens=<tokens> --sense-voice-model=<model> --num-threads=2 --output-filename=<tmp.txt> <tmp.wav>`
  ；超时 30 s 杀掉；退出后读 `tmp.txt`，失败回退解析 stdout/stderr。
- 上报：`requestCore('desktop.subtitle.report', { segments: planSegments(...), lang:'zh', source:'asr', note:'desktop-asr' }, 5000)`。
- 临时文件：`userData/asr/tmp/<ts>.wav|.txt`，处理完即删；启动时清空 `tmp/`。
- 日志标签：`asr`；每次分片记录 `{frames, rms, startMs, endMs, ms, textLen}`；不记录音频内容以外的用户数据。

### 3.5 `apps/desktop/src/main/desktop-client/asr-control.ts`

把「首次开启确认 + 开关持久化 + 下载触发」从托盘/桌宠菜单解耦，避免 `tray.ts ↔ index.ts` 循环依赖。

```ts
export function initAsrControl(onChange: () => void): void;
export function isAsrEnabled(): boolean;
export async function toggleAsr(enabled: boolean): Promise<{ ok: boolean; canceled?: boolean; status?: AsrStatus; error?: string }>;
```

`toggleAsr(true)` 首次调用（`consentAt == null`）时弹 `dialog.showMessageBox`：

- 标题「开启无字幕语音转写？」
- 正文：「会录制电脑正在播放的声音（包括视频声音），只在本机转成文字，不上传到任何服务器。首次开启需下载约 250 MB 语音模型。」
- 按钮：`取消` / `开启并下载模型`（默认 0，取消）。

确认后写 `consentAt`，`asrService.setEnabled(true)`；模型缺失则后台下载，状态通过 `onChange` 广播。

### 3.6 渲染窗口 `apps/desktop/src/renderer/asr.html` + `src/asr.ts`

- 无 React，纯 TS；页面只做采集与上报。
- `window.cc.onAsrCtrl(cb)` 监听 `start|stop|flush`。
- `start`：
  1. `navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })`，主进程处理器提供 `audio:'loopback'`；video 轨道保留（停掉会终止整条采集），只取音频轨道。
  2. `new AudioContext({ sampleRate: 16000 })`；`createMediaStreamSource` → `createScriptProcessor(4096, 1, 1)` → `GainNode(0)` → destination（防回声，保持图运行）。
  3. 累积 Float32；每满 160000 帧转 Int16 并 `window.cc.asrPcm(buffer, frames)`（transfer）。
  4. `window.cc.asrReady({ ok:true })`。
- `flush`：立即发送当前不足 10 s 的缓冲（≥ 4000 帧才发）。
- `stop`：断开节点、停 track、`window.cc.asrStopped()`。
- 失败：`window.cc.asrReady({ ok:false, message })`，原始错误字符串一并回传。
- 采集启动时 `document.hidden` 不影响：窗口 `show:false` + `backgroundThrottling:false`；主进程另加 `app.commandLine.appendSwitch('disable-renderer-backgrounding')`。

## 4. 现有文件改动

### 4.1 `apps/desktop/electron.vite.config.ts`

renderer `input` 增加：`asr: resolve(__dirname, 'src/renderer/asr.html')`。

### 4.2 `apps/desktop/src/preload/index.ts`

新增：

```ts
asrStatus: () => ipcRenderer.invoke('cc:asr.status'),
setAsr: (enabled: boolean) => ipcRenderer.invoke('cc:asr.set', { enabled }),
onAsrCtrl: (cb) => { ... 'cc:asr.ctrl' ... },
asrReady: (payload) => ipcRenderer.send('cc:asr.ready', payload),
asrStopped: () => ipcRenderer.send('cc:asr.stopped'),
asrPcm: (pcm: ArrayBuffer, frames: number) => ipcRenderer.send('cc:asr.pcm', { pcm, frames })
```

### 4.3 `apps/desktop/src/main/index.ts`

- `snapshot().capture` 增 `asr: asrService.status()`。
- 启动：`initAsrControl(() => { refreshTrayMenu(broadcast); broadcast(); })`；`asrService.setChangeListener(...)`；`asrService.start()`；`app.commandLine.appendSwitch('disable-renderer-backgrounding')`（`ready` 前）。
- 退出：`asrService.stop()`。
- IPC：
  - `ipcMain.handle('cc:asr.status', () => asrService.status())`
  - `ipcMain.handle('cc:asr.set', (_e, p) => toggleAsr(Boolean(p?.enabled)))`
  - `ipcMain.on('cc:asr.ready', ...)` / `'cc:asr.stopped'` / `'cc:asr.pcm'` 转发给 `asrService`。
- 桌宠右键菜单在「B 站客户端采集」下新增同款复选框「无字幕时语音转写（ASR）」，调用 `toggleAsr`。

### 4.4 `apps/desktop/src/main/tray.ts`

在「B 站客户端采集」后新增常驻复选框「无字幕时语音转写（ASR）」：

- `checked: isAsrEnabled()`；点击 `void toggleAsr(item.checked).then(() => { refreshTrayMenu(onStateChange); onStateChange(); })`。
- 工具提示追加：`ASR：未开启 / 转写中 / 已转写 N 段 / 模型下载 x% / 模型缺失`。
- 读取开关或状态异常只降级显示，不影响整张菜单。

### 4.5 `apps/desktop/src/main/desktop-client/driver.ts`

- 引入 `asrService`。
- tick 内维护 `asrCtx`：在 `setHealth('live', ...)` 分支后记录 `{active:true, playing, anchorMs: anchor.ms, courseId, sessionId, title}`。
- `try/finally`：每 tick 末尾 `asrService.updateContext(asrCtx ?? { active:false, playing:false, anchorMs:0, ... })`；早退分支（disabled/locked/no-window/black/empty/frozen/layout/session-pending）自然落到 `active:false`。
- `stop()`、`setEnabled(false)`、`stopSession()` 调用 `asrService.updateContext({active:false, ...})`。
- 不改变现有 OCR/截帧/上报顺序与阈值。

### 4.6 `services/core/src/p1.mjs`

`desktopSubtitle` 改为：

```js
const source = payload.source === 'asr' ? 'asr' : 'official_sub';
return subtitleReport({
  ...payload,
  source,
  note: payload.note || (source === 'asr' ? 'desktop-asr' : 'desktop-ocr'),
  lang: payload.lang || 'zh'
});
```

其余不变；`normalizeSegments`、`addTranscriptSegments`、DB CHECK 已支持 `asr`，无需迁移。

### 4.7 `apps/desktop/src/renderer/src/app.tsx` + `env.d.ts`

- `CaptureRunnerStatus` 增 `asr?: AsrStatus`（`env.d.ts` 定义 `AsrStatus`）。
- 课程页「B 站客户端」行后新增「语音转写（无字幕）」行：
  - 未开启：「未开启（托盘/桌宠右键开启）」
  - 模型下载中：`模型下载中 37%（model.int8.onnx）`
  - 模型缺失：`模型未就绪（开启后自动下载）`
  - 模型错误：`模型异常：<message>`
  - 已开启待播放：`已开启 · 等待无字幕视频播放`
  - 录制中：`转写中 · 最近 hh:mm:ss「文本前 40 字」 · 延迟 1.8 s`
  - 已转写：`已转写 N 段 · 最近 hh:mm:ss「…」`
- 行尾按钮「开启 / 关闭」调用 `window.cc.setAsr(!enabled)`，便于手测。

### 4.8 版本号

`package.json`、`apps/desktop/package.json` 均为 `0.4.2`。

## 5. 验证步骤

### 5.1 构建与单测

1. `cd apps/desktop && npm run build` → exit 0。
2. 纯函数测试：`npx esbuild src/main/desktop-client/asr-audio.ts --bundle --platform=node --format=cjs --outfile=work/tmp/asr-audio.cjs`，`node tools/asr/asr-audio.test.cjs`：
   - `buildWav` 头：RIFF/WAVE/fmt/data、采样率 16000、单声道、16 bit、data 长度 = 2×样本数；
   - `planSegments('第一句。第二句！第三句？', 0, 9000)` 三段时间连续、总和 9000、末段 end=9000；
   - `rmsOf`：全 0 = 0，满幅方波 ≈ 1；
   - `parseSherpaOutput` 能从配置噪声中提取中文句子。

### 5.2 开发态端到端（真实客户端）

前置：开启「B 站客户端采集」，播放一门**无字幕**课程（历史课程 36/37/38 任一）。

1. 托盘右键 → 勾选「无字幕时语音转写（ASR）」→ 确认隐私弹窗；观察课程页状态从「模型下载中」到「已开启」。
2. 播放 60–90 s，检查：
   - `userData/asr/tmp` 有 WAV 写入记录（日志含 `frames/rms`，rms > 0.004）；
   - `%LOCALAPPDATA%\CourseCompanion\...` core 日志出现 `desktop.subtitle.report` 与 `source=asr` 入库；
   - 课程页「字幕段数」增长，「语音转写」行显示最近文本；
   - 约 4 s 后 `p2.pipeline` 有新增知识点；`p2.status().subtitle.segments > 0`。
3. 暂停视频 5 s：状态回到「已开启待播放」，不再产生新段；继续播放后恢复。
4. 最小化客户端：ASR 停止，不报错；恢复窗口后继续。
5. 记录：首片转写延迟、10 片平均延迟、文本样例、segment 数与 kp 数。

### 5.3 模型来源两条路

- `download`：清空 `userData/asr`，按 5.2 走首次下载；确认 `resolveAsrModel().source === 'userData'`。
- `bundled`：临时把模型目录复制到 `apps/desktop/resources/asr`（自测后删除，**不提交、不打包**），确认 `source === 'bundled'` 且不触发下载。
- `env`：`CC_ASR_BIN/CC_ASR_MODEL/CC_ASR_TOKENS` 指向本地目录，确认 `source === 'env'`。

### 5.4 打包（不出大包）

1. `npm run package:win` → `release/out/学蛙-0.4.2-setup.exe`。
2. 校验：
   - 安装包体积与 0.4.1 同量级（不含模型；若明显增大说明误打包，回滚）；
   - `release/stage/app/out/renderer/asr.html` 存在；
   - `resources/asr` 不存在；
   - asar 内 `package.json` 版本为 0.4.2。
3. 安装后手测 3–5 步（交给用户）：
   1. 托盘右键勾选「无字幕时语音转写（ASR）」，确认弹窗；
   2. 打开工作台 → 课程页，等「语音转写」显示「已开启」；
   3. 用 B 站客户端播放一门无字幕课程 1 分钟；
   4. 回到课程页，确认字幕段数增长、显示最近文本；
   5. 播放 2–3 分钟后查看知识点是否出现。

## 6. 风险与约束

| 风险 | 处理 |
| --- | --- |
| 隐藏窗口回环采集被 Chromium 拒绝/崩溃 | 已改用 `getDisplayMedia` + loopback 处理器（旧 mandatory 方式实测崩渲染进程）；失败状态回传原始错误，不做整屏录制兜底 |
| 模型下载受网络影响 | 默认 hf-mirror + GitHub；失败可重试；状态显示进度与错误 |
| 228 MB 下载体积 | 不进安装包；首次开启弹窗明示；最终分发方式等用户拍板 |
| ASR 文本误差 | 只作为字幕补充写入；不覆盖官方字幕（<50 段不触发替换）；note 标记 `desktop-asr` |
| 与其他音频软件冲突 | 仅采集系统回环，不影响播放音量；停止即释放 |
| 驱动暂停后仍采集 | `updateContext(active:false)` 每 tick 收敛；`stopSession/setEnabled(false)/app.quit` 显式停 |
| 隐私 | 首次开启强确认；仅本机；不上传音频；日志不写音频内容 |

## 7. 需要批准

- 批准本规格后再进入实现。
- 当前实现默认 `download`、安装包不含模型；**是否改为随包分发（约 +250 MB）仍等用户决定**，本轮不执行。
