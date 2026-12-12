# 方案 C：无字幕视频 ASR — 任务清单

> 规格见 [spec.md](spec.md)。按顺序执行，每项以「完成标准」自检。
> 硬约束：不把模型打进安装包；不改课程库/课程名截断；锁屏结论保持「待用户单独验证」。

## [x] T1 Core 透传 ASR 来源

**文件**

- `services/core/src/p1.mjs`

**改动**

1. `desktopSubtitle(payload)`：`payload.source === 'asr'` 时原样用 `asr`，否则仍映射 `official_sub`。
2. `note` 默认：`asr → desktop-asr`，其余 `desktop-ocr`。
3. 不新增 DB 迁移；确认 `normalizeSegments` 与 `addTranscriptSegments` 已有 `asr`。

**完成标准**

- Node 直连 core，以 desktop 角色 `desktop.session.start` 后上报 `{segments:[{text:'测试',source:'asr',startMs:0,endMs:2000}],source:'asr'}`。
- `transcript.query` 能查到 `source='asr'`；`p2.status().subtitle.segments` 增加；`p2.pipeline` 在 4 s 后进入 running/done。

## [x] T2 ASR 设置与纯音频函数

**文件**

- 新增 `apps/desktop/src/main/desktop-client/asr-store.ts`
- 新增 `apps/desktop/src/main/desktop-client/asr-audio.ts`
- 新增 `tools/asr/asr-audio.test.cjs`

**改动**

1. `asr-store`：读写 `userData/asr.json`，默认关闭、`consentAt=null`、`modelSource='auto'`。
2. `asr-audio`：`toInt16 / rmsOf / buildWav / planSegments / parseSherpaOutput`，签名与行为按 spec §3.2。
3. 测试脚本用 esbuild 打包后运行，覆盖 WAV 头、时间分配、RMS、输出解析。

**完成标准**

- `npx esbuild ... --outfile=work/tmp/asr-audio.cjs` 成功；`node tools/asr/asr-audio.test.cjs` 全绿。
- 默认启动不改写已有 `asr.json`。

## [x] T3 模型解析与首次下载

**文件**

- 新增 `apps/desktop/src/main/desktop-client/asr-models.ts`

**改动**

1. `resolveAsrModel()`：env → 随包 `resources/asr` → `userData/asr` → missing。
2. `ensureAsrModel()`：GitHub CLI tar.bz2 + hf-mirror 模型/tokens，`tar.exe -xjf` 解压，递归找 exe，进度回调。
3. 失败保留半成品但状态为 `error`，可重试；下载路径固定，拒绝外部路径。

**完成标准**

- 清空 `userData/asr` 后调用 `ensureAsrModel`，进度从 0 到 100%，最终 `state='ready'` 且 `bin/model/tokens` 均 exists。
- `CC_ASR_BIN/MODEL/TOKENS` 指向本地目录时 `source='env'` 且不发起下载。
- 断网时返回 `error`，不抛未捕获异常。

## [x] T4 隐藏采集窗口与 IPC

**文件**

- 新增 `apps/desktop/src/renderer/asr.html`
- 新增 `apps/desktop/src/renderer/src/asr.ts`
- `apps/desktop/electron.vite.config.ts`
- `apps/desktop/src/preload/index.ts`

**改动**

1. vite renderer input 增加 `asr`。
2. asr 页面：`getUserMedia({audio:{mandatory:{chromeMediaSource:'desktop'}}})` → AudioContext 16 kHz → ScriptProcessor 4096 → Gain(0) → destination。
3. 每 160000 帧转 Int16 发送 `cc:asr.pcm`；`flush` 发不足 10 s 的缓冲；失败回 `cc:asr.ready { ok:false, message }`。
4. preload 增加 `asrStatus / setAsr / onAsrCtrl / asrReady / asrStopped / asrPcm`。

**完成标准**

- `npm run build` 产物含 `out/renderer/asr.html`。
- 开发态手动创建窗口后，`asrReady` 回 `ok:true`；播放视频时主进程 10 s 收到一包 PCM（`frames≈160000`），静音时 RMS≈0。
- 关闭视频后 `stop` 能释放 track，窗口销毁无报错。

## [x] T5 转写服务

**文件**

- 新增 `apps/desktop/src/main/desktop-client/asr-service.ts`

**改动**

1. 单例 `asrService`：模型状态、采集窗口、串行队列、统计、状态。
2. 分片：10 s / 上限 12 s；`rms < 0.004 && peak < 0.02` 跳过。
3. 时间对齐：`chunkStartMs + frames/16`；漂移 > 2500 ms 用当前 anchor 重锚。
4. WAV → `sherpa-onnx-offline`（`--sense-voice-model --tokens --num-threads=2 --output-filename`），30 s 超时。
5. `planSegments` → `desktop.subtitle.report` `{source:'asr', note:'desktop-asr'}`；tmp 清理。
6. `setEnabled / start / stop / updateContext / status` 按 spec §3.4。

**完成标准**

- 传入一段静音 PCM：`silentChunks+1`，不 spawn、不写库。
- 传入带声音 PCM（可用真实视频）：写 WAV、spawn、解析出中文、上报成功；`stats.transcripts` 增加。
- 连续两片：`end` 与下一片 `start` 连续；人为跳转进度 30 s 后，下一片时间落在新位置 ±2.5 s。
- 子进程超时或崩溃：`failedChunks+1`，服务不崩。

## [x] T6 驱动接入

**文件**

- `apps/desktop/src/main/desktop-client/driver.ts`

**改动**

1. 每 tick 在 live 分支记录 ASR 上下文（active/playing/anchor/course/session/title）。
2. `finally` 统一 `updateContext`；所有早退分支自然传 `active:false`。
3. `stop / setEnabled(false) / stopSession` 显式停 ASR。

**完成标准**

- 播放中 ASR 状态 `recording`；暂停 1 tick 后变 `off`；恢复后重新 `recording`。
- 关闭「B 站客户端采集」后 ASR 立即停止，不再 spawn。
- 退出应用无残留 `sherpa-onnx-offline` 进程。

## [x] T7 开关、状态与课程页

**文件**

- 新增 `apps/desktop/src/main/desktop-client/asr-control.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/tray.ts`
- `apps/desktop/src/renderer/src/app.tsx`
- `apps/desktop/src/renderer/src/env.d.ts`

**改动**

1. `asr-control`：首次开启隐私弹窗、写 consent、触发下载、回调广播。
2. 托盘与桌宠右键菜单增加常驻复选框「无字幕时语音转写（ASR）」；托盘 tooltip 带 ASR 状态。
3. `snapshot().capture.asr`；IPC `cc:asr.status / cc:asr.set`。
4. 课程页新增「语音转写（无字幕）」行 + 开启/关闭按钮，文案按 spec §4.7。

**完成标准**

- 首次勾选弹窗；点取消不写开关、不下载；点确认后状态显示下载进度。
- 二次勾选不再弹窗。
- 课程页 5 种状态文案与 `asrService.status()` 一一对应。
- 菜单项不影响其他项渲染。

## [x] T8 真机端到端验证（引擎已验；B 站客户端手测待用户）

**前置**

- 开启「B 站客户端采集」，播放历史无字幕课程（36/37/38 任一）。

**步骤**

1. 开启 ASR 并等模型就绪。
2. 播放 60–90 s；记录首片延迟、平均延迟、文本样例。
3. 检查 `transcript` 出现 `source='asr'`、段数增长；4 s 后知识点新增。
4. 暂停/恢复、最小化/恢复、关闭采集各验一次状态收敛。
5. 两条模型来源（download / env）各跑一次；bundled 用临时目录验证后删除。

**完成标准**

- 形成实测记录：延迟、WAV 帧数/RMS、segment 数、kp 数、错误日志（如有）。
- 锁屏仍不写入「已验证」结论。

## [x] T9 版本与打包（不出大包）

**文件**

- `package.json`、`apps/desktop/package.json` → `0.4.2`

**步骤**

1. `npm run build`、`node tools/asr/asr-audio.test.cjs`、`npm run package:win`。
2. 检查安装包体积与 0.4.1 同量级；`resources/asr` 不存在；`out/renderer/asr.html` 存在；asar 内版本 0.4.2。
3. 输出 3–5 步用户手测清单。

**完成标准**

- 产物 `release/out/学蛙-0.4.2-setup.exe`；无模型大文件；手测清单交付。
- 明确声明：随包分发与否等用户拍板，本轮未执行。

## [x] T10 汇报

- 改动文件清单、两条模型来源实测结果、真机延迟与文本样例、打包体积对比、手测步骤。
- 明确未验证项（锁屏）与待用户决策项（模型分发方式）。
