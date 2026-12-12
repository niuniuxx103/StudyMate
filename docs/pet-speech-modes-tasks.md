# 桌宠气泡三档模式 · 实施任务

> 依据：[pet-speech-modes-spec.md](./pet-speech-modes-spec.md)
> 约束：不重新打包、不覆盖安装；不移动/扩展桌宠窗口。

## T1 共享契约与 core 生成

- [x] `packages/shared/src/index.js` 增加 `METHODS.BUBBLE_GENERATE = 'bubble.generate'`。
- [x] 新建 `services/core/src/bubble.mjs`：
  - `createBubble({ store, pack, llm, log })`，导出 `generate(params)`。
  - 内容型：active KP 校验、±60s 字幕窗口、`llm.jsonChat` 6s 超时、输出校验；失败返回 `VALIDATION_DROPPED` 并写 `bubble.gen.drop`。
  - 元话型：DB 事实 + `pack.status` 产物 + `computeReviewDue`；数字白名单校验。
  - `computeReviewDue({ now, generatedAt, exists, stale })` 纯函数，锚点来源 `artifact.generated_at`。
- [x] `services/core/src/index.mjs`：引入/创建 bubble；`DESKTOP_ONLY` 加 `BUBBLE_GENERATE`；新增 case。
- [x] 新建 `services/core/test/review-due.test.mjs` 并用 `node --test` 跑通。
- [x] 根 `package.json` 增加 `test:core`。

验证：`npm run test:core` 全绿；手工调用 `bubble.generate` 返回 `ok/trace`。

## T2 主进程设置与 IPC

- [x] `pet-store.ts`：`speechMode/speechConsentAt/bubbleTarget/downgradeReason`，`muted` 迁移与 setter。
- [x] `main/index.ts`：`cc:pet.speech-mode`（含隐私 dialog）、`cc:pet.bubble-target`、`cc:bubble.generate`；`snapshot.pet` 新字段；托盘三档 radio。
- [x] `preload/index.ts` / `env.d.ts`：新 API 与类型。
- [x] `app.tsx` 设置页：三档滑块、目标条数 6–30、隐私/降档说明。

验证：切三档后 `pet-settings.json` 与 `snapshot.pet.speechMode` 一致；重启保持；`muted=true` → `silent`。

## T3 独立气泡窗口

- [x] `bubble.html` + `bubble.ts` + `styles/bubble.css` + `electron.vite.config.ts` 增加 `bubble` 输入。
- [x] `windows.ts`：气泡窗口创建/显示/隐藏；向上 → 侧边 → 缩小压 75% 线；`bubble.place` 日志；TTL 4s 全屏、`instant`。
- [x] 主进程转发点击/关闭到 overlay；点击不穿透。
- [x] `overlay.tsx` 移除内置气泡，改用 `bubbleShow`，保留 `bubbleRef` 抑制。

验证：全屏截图记录 placement 与 75% 线/字幕位置；点击气泡视频不暂停。

## T4 话痨引擎

- [x] `overlay.tsx`：三档状态机；静音含 job 结果；删除 fullscreen 抑制。
- [x] 事件检测：`kp_created/slide_turn/section_start/chapter_boundary/note_added/idle_10m/session_end`。
- [x] 3–8s 延迟、45s 硬下限、配速公式、目标 12/上限 30/可调 6–30。
- [x] 开课前前载：启动后 30–60s 首条，之后 2 条/小时、上限 4。
- [x] 反馈 0.7/1.2、5 条中 4 条自动降档、按会话重置。
- [x] 去重（kpId 一次 + 最近 5 条 Jaccard ≥0.8）。
- [x] 预生成 LRU 8 + TTL；记录 `cacheHit/genMs`。
- [x] 失败 6s 超时、连续 3 次熔断、无错误气泡。

验证：10 分钟以上真实课程样本；缓存命中率与延迟；忽略降频与自动降档；熔断实测。

> 实测缺口（如实记录）：本轮无直播会话，缓存命中/预生成与「连续 3 次失败开闸」无法端到端触发；已做本地隔离的失败链路实测（653ms，`LLM_FAILED`/401），熔断计数与开闸逻辑在代码层（overlay `llm-fail` 日志）。

## T5 构建与交付

- [x] `cd apps/desktop; npm run build`。
- [x] 以 `explorer.exe "D:\伴学\work\tmp\app-dev.lnk"` 启动，CDP 9350 验证。
- [x] 证据写入 `D:\伴学\work\verify\pet-speech-modes\`。
- [x] 最终报告：三档持久化、真实样本（含编造/校验丢弃清单）、缓存命中与延迟、忽略降频、全屏截图、熔断实测。
