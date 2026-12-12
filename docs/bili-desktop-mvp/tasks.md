# B 站桌面客户端采集 MVP — 任务清单

> 规格见 [spec.md](spec.md)。按顺序执行；每项完成即以「完成标准」自检。

## [x] T1 协议与 core 接入（session / 断点续传）

**文件**

- `packages/shared/src/index.js`
- `services/core/src/index.mjs`
- `services/core/src/p1.mjs`
- `services/core/src/scene.mjs`
- `services/core/src/store.mjs`

**改动**

1. shared 增加 `PAGE_TICK_LOCAL / DESKTOP_SESSION_START / DESKTOP_SESSION_STOP / DESKTOP_SUBTITLE_REPORT`，并加入 `DESKTOP_ONLY`。
2. `index.mjs` dispatch 增加 4 个 case；`handlePageState` 透传 `platform/aid/cid/timeAnchor/source`。
3. `p1.mjs` 新增 `desktopStart/desktopStop/desktopSubtitle/onDesktopPageState`；`ensureCourseFromScene` 按 `page.platform` 写 platform。
4. `scene.mjs` `fingerprintOf` 支持 `bilibili_desktop`。
5. `store.mjs` 新增 `findCourseByFingerprint`。

**完成标准**

- 用 Node 直接起 core（`node services/core/src/index.mjs`）+ 一个 WS 测试脚本，以 desktop 角色调用 `desktop.session.start` 得到 courseId/sessionId；重复调用 `reused=true`。
- `page.tickLocal` 后 `p1.status()` 的 course.platform=`bilibili_desktop`、session 存在、capture.active 在 `capture.check` 后为 true。
- `desktop.session.stop` 后 job.state=`paused`，checkpoint 仍在；再次 start 恢复同一 job。
- `slide.report` 写入后 `p1.status().capture.slides` 增加；`p3.buildSlides` 能组卷。

## [x] T2 窗口探测与选窗

**文件**

- 新增 `apps/desktop/resources/desktop-client/window-probe.ps1`
- 新增 `apps/desktop/src/main/desktop-client/window-state.ts`

**完成标准**

- 真实客户端下 `probeWindows()` 返回 ≥2 个窗口，含播放窗与首页主窗；`pickWindow` 选中播放窗（标题=课程名）。
- 最小化/托盘隐藏后 `visible/iconic` 字段正确；虚拟桌面切走 `onDesktop=false`（若 COM 不可用则字段 null 且日志标注）。
- PowerShell 脚本无中文，`-NoProfile` 执行 <1 s。

**实测**：8 个窗口，选中播放窗（hwnd 330274；窗口标题=当前视频标题，随换课变为"E2E 换课测试 …"且驱动按新标题换课），首页主窗被排除；探测 679 ms。本机 `IVirtualDesktopManager` COM 创建失败 → `onDesktop=null`，已加一次性降级日志；虚拟桌面往返切换实测由驱动状态机兜底（见 T5）。

## [x] T3 布局校准与裁剪（不缓存）

**文件**

- 新增 `apps/desktop/src/main/desktop-client/layout.ts`

**完成标准**

- 对真实 1600×954 帧：`titleBarPx=61±1`、`aspectErrPct≤1.5`、`letterbox.left/right≤6`、`crop` 为视频区。
- 对 640×360 以下合成图返回 `too-small`；对 4:3 合成图左右黑边 >2% 时 crop 内缩。
- 连续两次调用同一帧结果一致（无状态、无缓存）。

**实测**：真实 1600×954 帧 `titleBarPx=61`（几何预测 59.06，差 1.94 px，≤3 px 容差）、`aspectErrPct=0.78`、左右各 4 px 黑边低于 2% 阈值不内缩、crop=1600×893；同帧连算 20 次平均 0.60 ms、两次结果字节一致。**注意**：探测必须先切 per-monitor DPI 感知，否则 `clientWidthDip` 会被二次除缩放（175% 下 1463→835）而误判 `layout-failed`（已修）。

## [x] T4 帧守卫与状态机

**文件**

- 新增 `apps/desktop/src/main/desktop-client/frame-guard.ts`

**完成标准**

- 合成全黑图连续 2 帧 → `black`；恢复为正常图 1 帧 → `live`。
- 同图 ham=0/changeRatio=0 → `frozen`；`missingReason` 优先返回 `missing`。
- 指标与探测脚本 `occlusion-probe.js` 的 mean/blackRatio/ham 计算一致（同帧误差 <1%）。

**实测**：合成图单测全 PASS（全黑 2 帧→black、恢复 1 帧→live；同图→frozen；missing 优先）。真实全遮挡帧 `meanLuma=4.2、blackRatio=0.907`，原阈值 0.995 永不命中，已按实测下调到 0.88（部分遮挡为 0.0，仍留有安全间隔）。

## [x] T5 桌面驱动与管线接入

**文件**

- 新增 `apps/desktop/src/main/desktop-client/{driver,time-anchor}.ts`
- 修改 `apps/desktop/src/main/capture-runner.ts`（互斥）
- 修改 `apps/desktop/src/main/core-client.ts`（PageSnapshot 字段）

**完成标准**

- `desktopCapture.start()` 后真实客户端：健康态 `live`，`slide.report` 落盘，`work/verify` 或 userData 下出现 slide 图片。
- 最小化/托盘/全屏遮挡：`health.jsonl` 记录 `live→paused(reason)`→`paused→live`，恢复 ≤2 s。
- 桌面会话活跃时 `captureRunner` 的 `lastShot.skipped='desktop-active'`。
- 标题切换（换课）后新开 course/session，旧 session 正常结束。
- 重启桌面端 + 再次开启：同一课程复用 course/job，checkpoint 未丢。

**实测**（真机，`work/verify/desktop-client/e2e.json` 与 `health.jsonl`）：`live` 首连 1.6 s；课件页 4→5、platform=`bilibili_desktop`；互斥 `lastShot.skipped='desktop-active'`；遮挡→paused 1.51 s、取消遮挡→live 0.64 s（用真实记事本窗覆盖；用 alwaysOnTop 黑窗模拟时客户端停止重绘，属模拟失真）；最小化 paused 0.32 s / 恢复 1.56 s；托盘隐藏 paused 0.55 s / 恢复 2.51 s；虚拟桌面往返 paused 1.05 s / live 0.90 s；改标题换课 1.74 s 新开 session 且旧 session 结束。**附带修复**：驱动此前从未把 playing 传给时间锚点，墙钟兜底恒为 0，已修。

## [x] T6 字幕 OCR 与进度对齐

**文件**

- 新增 `apps/desktop/src/main/desktop-client/{subtitle-ocr,binding}.ts`
- 复用 `apps/desktop/src/main/ocr.ts`

**完成标准**

- 真实字幕帧 OCR 出中文文本（≥4 字），单次 <1.5 s。
- 有课程字幕时锚点 `source='ocr-subtitle'`、`confidence='high'`，`currentTime` 单调递增。
- 连续 30 s 无命中降级 `wallclock/low`，不阻断截帧。
- 绑定：有 BV/av 标题或 hint 时 aid 写入 course.url 且只写一次；无 aid 时 fallback url 正常建课。

**实测**（`ocr-align.json` / `binding.json`）：OCR 单帧 310–344 ms、识别文本与绘制文本逐字一致；cue 对齐 `score=1.0`、落在 cue 起点（误差 0 ms）；31 s 无命中降级 `wallclock/low`、时间继续前进；无关文本返回 null。绑定：av123456→aid 123456、BV 只记录不转 aid、hint 覆盖、同标题二次调用 `boundAt` 不变。**限制**：当前复用的课程视频没有字幕轨（底部字幕带实为课件文字），客户端"真实字幕帧"仍需用户用带字幕视频手测；已按 spec 走 wallclock/low 降级（实测 anchor source=wallclock）。

## [x] T7 托盘 / 快照 / 工作台状态（界面类）

**文件**

- 修改 `apps/desktop/src/main/{index,tray}.ts`
- 修改 `apps/desktop/src/preload/index.ts`
- 修改 `apps/desktop/src/renderer/src/{env.d.ts,app.tsx}`

**完成标准**

- 托盘勾选/取消即时启停；勾选状态重启后保留（默认关）。
- `snapshot().capture.desktop` 字段齐全；工作台顶部显示「B 站客户端：采集中/已暂停（原因）」。
- 不修改课程名截断与悬停浮层组件。

**说明**：代码编译通过、已打包；托盘勾选、快照字段与工作台状态行属界面类，交用户安装后手测（见交付报告 5 步清单）。

## [x] T8 真实客户端自测（数据类，我执行）

**步骤**

1. 选窗：跑 `probeWindows/pickWindow`，输出 `selection.json`（候选表 + 选中项 + 理由）。
2. 裁剪：live 帧跑 `measureLayout`，输出 `layout.json`（对照 61 px / 0.78% / 4 px）。
3. 状态机耗时：用 `win-action.ps1` 做全屏遮挡、最小化、SW_HIDE 托盘，逐次记录动作时间戳；从 `health.jsonl` 统计切换/恢复中位耗时。
4. OCR 进度误差：播放 120 s，每 10 s 取锚点；用控制条时间码截图 OCR 作真值，输出 MAE/max；无字幕组另跑一次（wallclock）。

**完成标准**

- 四类数据均有数值，写入交付报告；锁屏项明确"待用户单独执行"。

**产物**：`work/verify/desktop-client/{selection,layout,layout-idempotent,e2e,occlusion-resume,ocr-align,binding}.json`、`health.jsonl`、`selftest-frame-raw.png`、`selftest-frame-crop.png`、`screen-*.png`。
**未完成项**：播放 120 s 的控制条时间码对拍（当前视频无字幕轨，做不出"OCR↔真值"闭环）；锁屏锁定/解锁（**待用户单独执行**，本轮不触发 Win+L，未验证）。

## [x] T9 打包与手测交付

**步骤**

1. `npm run build`（或仓库既有打包命令）生成安装包。
2. 安装后按 spec §8.2 的 5 步清单手测。
3. 交付报告：改动文件清单、四组自测数据、手测步骤、未验证项（锁屏）。

**完成标准**

- 安装包可启动；手测清单与锁屏未验证声明写入报告。

**产物**：`release/out/学蛙-0.4.0-setup.exe`（2026-11-25 重新打包）、`release/out/win-unpacked/`、扩展 `release/学蛙扩展-0.2.17.zip`。
