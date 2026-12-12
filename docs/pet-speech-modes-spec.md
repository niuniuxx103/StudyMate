# 桌宠气泡三档模式 · 实现规格（已确认口径）

> 状态：口径已确认，待批准后实现。
> 本轮约束：只出开发构建与截图，不重新打包、不覆盖安装；不移动或扩展桌宠窗口。
> 基线：气泡由 `overlay.tsx` 本地语料驱动；`pet-settings.json` 只有 `muted`；全屏被 `suppressReason()` 抑制；无模型生成、无缓存、无反馈调节。

## 1. 三档模式

| 模式 | 说话来源 | 密度 | 开课前 | 全屏 | 结果气泡 |
|---|---|---|---|---|---|
| `silent` 静音 | 完全不说 | 0 | 不说 | 不说 | 也不说 |
| `quiet` 文静 | 现有本地模板 `pet-chatter.ts` | 现有逻辑 | 现有低频 idle | 允许，TTL 4s | 允许 |
| `talkative` 话痨 | DeepSeek 生成 + 本地模板回落 | 事件驱动 + 25–60s 节奏兜底，目标 ≥45 条/课（长课自动上调） | 允许元话 | 允许，TTL 4s | 允许 |

- 静音是唯一完全静默状态；`silent` 连用户主动生成的结果气泡也静默（面板内文字仍显示）。
- 不做气泡历史记录，不新增气泡表；只写 `main.log` 遥测。

## 2. 持久化与入口

### 2.1 字段（`apps/desktop/src/main/pet-store.ts`）

```ts
type SpeechMode = 'silent' | 'quiet' | 'talkative';
interface PetSettings {
  muted: boolean;                 // 保留一版用于回滚，运行时不再作为依据
  speechMode: SpeechMode;         // 默认 quiet
  speechConsentAt: number | null; // 首次确认话痨隐私告知的时间
  bubbleTarget: number;           // 每课目标条数，默认 45，范围 45–90（长课按每分钟 1 条自动上调）
  downgradeReason: string | null; // 自动降档原因，用户手动改模式后清空
  imageStyle: PetImageStyle;
  skin: PetSkin;
  positions: Record<string, { x: number; y: number }>;
}
```

- 读取时若无 `speechMode`：`muted === true ? 'silent' : 'quiet'`，并回写文件。
- `setPetMuted(true)` 映射为 `speechMode='silent'`；`false` 映射为 `'quiet'`（托盘/旧 IPC 兼容）。
- `bubbleTarget` 夹取到 6–30 的整数。
- 新增：`setPetSpeechMode(mode, {reason?})`、`setPetBubbleTarget(n)`；切到 `talkative` 时写 `speechConsentAt`，手动改模式清 `downgradeReason`。

### 2.2 IPC 与快照

- 新增 `cc:pet.speech-mode`（invoke，`{mode}`）：
  - `talkative` 且 `speechConsentAt == null` 时，主进程 `dialog.showMessageBox` 告知「会把当前课程知识点标题、摘要和前后 60 秒字幕片段发送给模型」；取消则保持原模式并返回 `{ok:false,canceled:true}`。
- 新增 `cc:pet.bubble-target`（invoke，`{value}`）。
- 新增 `cc:bubble.generate`（invoke，代理 core `bubble.generate`，超时 15s）。
- `snapshot().pet` 增加：`speechMode`、`speechConsentAt`、`bubbleTarget`、`downgradeReason`。
- 托盘与桌宠面板：
  - 托盘「禁言」复选项改为三档 radio（静音/文静/话痨）。
  - 面板底部按钮改为当前模式胶囊，点击循环 `静音 → 文静 → 话痨 → 静音`；切话痨同样走隐私确认。
  - 状态角标：静音显示「静」。

### 2.3 抑制条件（`overlay.tsx` `suppressReason()`）

保留：面板展开、气泡未消失、核心离线、采集通道离线、任务运行中、授权窗/候选待授权、工作台聚焦、面板关闭 60s 内。
「采集通道在线」判定为 `clients.extension > 0 || clients.desktop > 0`：桌面客户端采集没有浏览器扩展，只看扩展会把整段听课都判成离线。
删除：`fullscreen`（静音由 `silent` 拦截，文静/话痨允许全屏）。
新增：`silent`、`no-consent`（话痨未确认）。

## 3. 气泡窗口（不移动/扩展桌宠窗口）

### 3.1 新窗口

- 新增 `apps/desktop/src/renderer/bubble.html`、`src/renderer/src/bubble.tsx`、`styles/bubble.css`；`electron.vite.config.ts` 增加 `bubble` 输入。
- `windows.ts` 新增 `createBubbleWindow()/showBubble(payload)/hideBubble(reason)/getBubbleWindow()`。
- 窗口属性：`frame:false, transparent:true, hasShadow:false, resizable:false, focusable:false, skipTaskbar:true, alwaysOnTop:true, showInactive()`，`setAlwaysOnTop(true,'screen-saver')`、`setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})`、`setContentProtection(true)`。
- 窗口尺寸即气泡尺寸：宽 240，常规高 96；紧凑高 60；极限压线高 44。窗口内全部是气泡，点击不会穿透到视频。
- 桌宠窗口尺寸与屏幕位置完全不变。

### 3.2 自适应摆放（主进程计算，渲染层只渲染）

锚点取桌宠折叠画布内的实心区域：`petRect = { left: bounds.x+44, top: bounds.y+136, width: 130, height: 132 }`（展开时气泡不显示）。
`area = display.workArea`，`safeBottom = area.y + area.height * 0.75`，`gap = 10`。

1. **向上**：`x = petCenterX - w/2`，`y = petRect.top - gap - h`；若 `y >= area.y+4 && y+h <= safeBottom` → `placement='up'`。
2. **侧边**：优先有空间的一侧，`x = petRect.right+gap` 或 `petRect.left-gap-w`，`y = petRect.top+(petRect.height-h)/2` 夹取到 `[area.y+4, safeBottom-h]`；若水平方向完整落在 workArea 内 → `placement='side'`。
3. **缩小压线**：`h = clamp(safeBottom-(area.y+4), 44, 72)`；`y = max(area.y+4, safeBottom-h)`；`x` 居中并夹取；`placement='clamped'`，气泡加 `is-compact`（两行省略）。
4. 若 `safeBottom-(area.y+4) < 44`，按 44 显示并记录 `placement='clamped-min'`（不可避免越线，日志如实记录）。

每次显示写入 `main.log`：`bubble.place {placement,x,y,w,h,safeBottom,petBottom}`。
全屏时 TTL 4000ms 且无入场动画（`instant`），普通态 6000–6500ms。

### 3.3 显示/关闭/点击

- `say()` 改为调用 `window.cc.bubbleShow({text,kpId,kind,ttl,branch,fullscreen})`；主进程记录 `bubble.show`。
- 气泡渲染层到 TTL 后发 `cc:bubble.hide {reason:'ttl'}`；点击发 `cc:bubble.click`。
- 主进程隐藏窗口并向 overlay 转发 `cc:bubble.closed {id,reason,branch,kind,kpId}`；`reason` 为 `ttl|click|replaced|hidden`。
- 点击处理沿用现有逻辑：校验 kp active → 定位并展开面板；点击不穿透（独立窗口天然满足）。
- overlay 用 `bubbleRef` 记录当前气泡用于抑制；不再渲染 `.pet-bubble`。

### 3.4 跟随桌宠（0.4.3）

- 气泡是独立 BrowserWindow，拖动桌宠时主进程在 `movePetDrag` / `endPetDrag` / `setPetExpanded` 后调用 `repositionBubble(anchor)` 同步气泡位置。
- 拖动期间直接把主进程维护的整数桌宠矩形作为锚点传入，不读回 `getBounds()`，规避 175% 缩放下的 ±1 抖动与小数坐标。
- 沿用同一套自适应摆放：向上 → 侧边 → 缩小压 75% 线；跨屏时用 `screen.getDisplayMatching(anchor)` 重新取 workArea，并夹取到该屏边界内。
- 气泡高度沿用显示时的高度（压线态不会被拉回 96）；写入 `setBounds` 前统一 `Math.round`，矩形未变化时跳过。
- 桌面空间不足时允许摆放结果变化（如向上变侧边），但不得移动或扩展桌宠窗口本身。

### 3.5 视觉与动效（0.4.3）

- 与桌宠同一套品牌语言：薄荷绿/品牌绿渐变卡片、左侧强调条、圆角 15px、内高光与柔和投影。
- 类型配色：内容型/闲聊=品牌绿，元话=暖橙，任务结果=蓝；配色只通过 CSS 变量声明。
- 动效：120–260ms 弹性入场、文字延迟上浮、5.6s 斜向流光、3 个薄荷绿浮点、状态点呼吸；退场先播 160ms 再隐藏窗口。
- 压线紧凑态隐藏浮点、缩短行数与字号；`prefers-reduced-motion` 下关闭全部动效。

## 4. 话痨触发与配速

### 4.1 事件表

| 事件 | 来源 | p0 |
|---|---|---|
| `kp_created` | `p2.lastKp.id` 变化 | 0.55 |
| `slide_turn` | `p1.capture.slides` 增加 | 0.20 |
| `section_start` | B 站分 P / 指纹切换（`p1.scene.fingerprint` 变化，或 `page.url` 的 `p` 参数变化），课程变化不算 | 0.25 |
| `chapter_boundary` | 知识点分组边界：新 KP 的 `seq % 5 === 0`（数据库无章节字段，这是确定性代理规则，日志标记 `proxy`） | 0.25 |
| `note_added` | 速记成功 | 0.30 |
| `idle_10m` | 10 分钟无点击/拖动/速记/气泡点击 | 0.08 |
| `pace` | 会话内节奏兜底：距上条已超过「剩余时长 / 剩余条数」，直接按 0.85 触发 | 0.85 |
| `idle_chatter` | 未开课（无 session）时的学习提醒/闲聊 | 0.85（direct） |
| `session_end` | 会话结束 | 1.00 |

明确删除：字幕 ≥8 分钟空档不作为新小节依据。

### 4.2 延迟与硬下限

- 命中后 `delay = random(3000,8000)ms`。
- 到点前重查：模式、抑制、`now-lastSpokenAt >= 25000`、预算、去重；任一不满足丢弃并记 `bubble.skip`。
- 听课场景两条主动气泡硬下限 25s；用户主动生成的任务结果气泡不受 25s 限制，但重置 `lastSpokenAt` 并计数。

### 4.3 配速

- `t = 有效目标条数`，`s = 本会话已说主动气泡数`，`D = page.duration`，`C = page.currentTime`，`R = max(0,D-C)`，`p0 = 事件概率`，`f = 反馈系数`。
- `有效目标 t = max(45, bubbleTarget, ceil(D/60))`：用户设置、45 条下限、长课每分钟 1 条三者取大。硬上限 `cap = max(60, t + 15)`，给知识点/翻页事件留余量，避免中途耗尽后静音。

```text
expectedRemaining = D > 0 ? t * (R / D) : max(1, t - s)
pace = clamp((t - s) / max(expectedRemaining, 0.75), 0.25, 1.5)
p = clamp(p0 * pace * f, 0, 0.95)
if (s >= t) p *= 0.5
if (s >= cap) p = 0
```

- 时长未知时 `pace = 1`。
- 会话内新增 `pace` 兜底：每 10s 检查一次，若 `距上条 >= clamp(剩余时长 / 有效目标剩余条数, 25s, 60s)`，按 0.85 直接触发一条元话。目的：听课场景稳定在 25–60s 量级，不再只依赖稀疏的知识点/翻页事件。
- 45 分钟课的参数结果：有效目标 45 条（平均 60s），硬上限 60 条（平均 45s）；叠加事件气泡后实际落在 25–60s，课程后段不会因配额耗尽而静音。107 分钟长课有效目标自动升到 107 条、上限 122 条（满额平均约 53s）。
- 开课前（无 session）保持原样：只允许元话；启动后 30–60 秒内允许第一条，之后每 3–6 分钟随机一条，每小时最多 10 条，本次运行最多 30 条；`intent='idle'`，允许学习提醒、休息提醒与轻松闲聊，但不得提进度/知识点/复习到期。

### 4.4 反馈与会话重置

- TTL 过期未点击：`ignoreStreak += 1`，下一条 `f = max(0.2, 0.7^ignoreStreak)`。
- 点击：`ignoreStreak = 0`，下一条 `f = 1.2`（一次性，上限 1.5）。
- 最近 5 条主动气泡中 ≥4 条被忽略：主进程 `setPetSpeechMode('quiet',{reason})` 自动降档，`downgradeReason='最近 5 条气泡有 4 条未被查看，已自动切到文静'`，本会话不再自动升档。
- `ignoreStreak/recentOutcomes/spoken/已讲 kpId` 全部按会话重置；跨会话不继承。

### 4.5 0.4.4 诊断依据

- 取 2026-11-27 09:20–09:50 的真实听课会话：7 条气泡，间隔 137/201/105/100/87/142 秒，平均约 128 秒。
- 同一窗口：`hard-cap` 跳过 0 次（spoken 仅 1–7），`llm-fail`/`validation-drop` 全程 0 次，`duplicate-text` 0 次；生成耗时 493–5723ms（多数 <1s）。
- 主导原因不是生成、去重或 30 条上限，而是旧配速：`target=12` 且 `pace` 间隔被夹在 60–240s，`kp_created` 等事件又稀疏（窗口内仅 3 次）。
- 因此本次只动听课配速与目标/上限；无 session 的闲聊节奏（3–6 分钟、每小时 ≤10）保持不变。

### 4.6 0.4.8 诊断依据（桌面客户端）

- 取 2026-11-29 11:10–11:16 的桌面客户端听课日志：会话 77 正常进行，`kp_created`、`slide_turn`、`chapter_boundary` 都在触发，预取也成功（492–1291ms）。
- 但每条气泡 skip 的原因都是 `extension-offline`：旧门控只检查 `clients.extension > 0`，而桌面采集走主进程 `role=desktop` 通道，没有浏览器扩展。
- 同一时段 `pace` 没有任何日志，是因为 `maybePaceBubble` 在门控失败时静默 return，无法判断计时器是否启动。
- 结论：会话状态已正确传给气泡层（sessionId=77），卡点在“采集通道在线”判定；同时补 pace 门控的节流留证日志。

### 4.7 去重

- 同一 `kpId` 每会话最多一条内容型气泡。
- 最近 5 条文案去标点空白后做字符 bigram Jaccard；≥0.8 视为重复：内容型直接丢弃，元话允许换一次生成，仍重复则不说。

## 5. 生成管线（core `bubble.generate`）

### 5.1 内容型

准入：`kp = store.listKnowledgePoints(courseId).find(k => k.id===kpId && k.state==='active')`；缺失直接丢弃。
字幕窗口：`store.listTranscript(courseId,{fromMs:kp.startMs-60000,toMs:kp.endMs+60000,limit:80})`；为空直接丢弃，禁止降级自由发挥。

Prompt（system）要点：只根据材料说一句 ≤28 汉字；不得补充材料外结论/数字/例子/学习记录；必须输出 `{"kind":"content","kpId":<id>,"startMs":<ms>,"endMs":<ms>,"text":"..."}`；材料不足输出 `{"skip":true}`。

校验（任一失败 → **丢弃**，返回 `VALIDATION_DROPPED`，计入日志与统计，绝不降级成自由发挥）：
- JSON 可解析；`kpId` 等于给定 id。
- `startMs/endMs` 落在 `[kp.startMs-60000, kp.endMs+60000]`，`endMs > startMs`，且与窗口内至少一条字幕 cue 相交。
- 文案非空且 ≤60 字符；文案中的数字必须能在 kp 或字幕原文中找到。

### 5.2 元话型

事实字段全部由系统从数据库/快照查出，模型只措辞：

```json
{
  "course": { "id": 19, "title": "..." },
  "session": { "elapsedMin": 18 },
  "progress": { "currentSec": 640, "durationSec": 1800, "percent": 35 },
  "kps": { "total": 28, "lastTitle": "...", "lastAt": 1795398850000 },
  "artifacts": {
    "notes": { "exists": true, "updatedAt": 1795390000000 },
    "plan": { "exists": true, "updatedAt": 1795390000000 },
    "review": { "status": "due", "dueN": 1, "dueDate": "2026-11-24", "anchorAt": 1795390000000, "anchorSource": "artifact.generated_at" },
    "deck": { "exists": true, "updatedAt": 1795390000000 }
  },
  "clock": { "hour": 20, "weekday": 6 }
}
```

Prompt 要求：只使用事实字段；文案数字必须来自 facts；输出 `{"kind":"meta","text":"...","factsUsed":[...]}`；不要讲课程内容。
校验：数字白名单（文案数字 ⊆ facts 序列化后的数字集合）；失败时元话回落本地模板。

### 5.3 复习到期推算（可单测）

- 锚点来源：`artifact` 表 `review_plan` 的 `generated_at`（秒，读取时 ×1000）。不使用文件 mtime。
- 纯函数：`computeReviewDue({ now, generatedAt, exists, stale })`，返回：
  - `exists=false` → `{status:'missing', anchorSource:'artifact-missing'}`
  - `generatedAt<=0 || generatedAt>now+86400000 || generatedAt<now-5年` → `{status:'invalid', anchorSource:'artifact-invalid'}`
  - `stale=true`（计划重新生成导致 base_rev 不一致）→ `{status:'stale', anchorSource:'artifact-stale'}`
  - 否则按本地日历日计算 `days = todayStart - anchorStart`，偏移 `[1,3,7]`：
    - `days === offset` → `{status:'due', dueN:index+1, dueDate, anchorAt, anchorSource:'artifact.generated_at'}`
    - `days < 7` 且未命中 → `{status:'scheduled', nextDueN, nextDueOffset, nextDueDate, anchorAt, anchorSource:'artifact.generated_at'}`
    - 已过期未命中 → 返回最近一次 `dueN` 与 `overdueDays`，供文案说「按计划该复习第 N 遍」。
- 文案口径：锚点明确且到期/已过期时说「按计划今天该复习第 N 遍」等**可回溯**表述；只有 `missing/invalid/stale` 才退回「复习计划已生成/最近更新」弱表述。
- 单测文件：`services/core/test/review-due.test.mjs`（`node:test`），覆盖 D+0 / D+1 / D+3 / D+7 / 过期 / 缺失 / 非法时间 / stale。
- 根 `package.json` 增加 `"test:core": "node --test services/core/test/*.test.mjs"`。

### 5.4 失败与熔断

- 超时 6000ms；401/402/429/5xx/网络错误/JSON 非法均计一次失败。
- 内容型：网络/超时失败 → 内容中性的本地模板或跳过；**校验失败 → 丢弃并统计**。
- 元话型：失败 → 本地元话模板。
- 本会话连续 3 次失败：停止云端请求，全部用本地模板；气泡内不报错；`main.log` 记 `bubble.gen.fail`。
- 未配置 Key：直接本地模板，不发请求。

## 6. 预生成缓存

- overlay 内存 `Map`，LRU 8 条，不落盘。
- key：`content:<courseId>:<kpId>`（TTL 15 分钟）/ `meta:<courseId>:<factsHash>`（TTL 60 秒）。
- 触发：KP 变化时立即异步预生成 content；事件命中后在 3–8s 延迟内生成 meta。
- 消费：优先取未过期条目，命中即删并记 `cacheHit=true`；未命中实时生成并记 `genMs`。
- 同一 kpId 只讲一次；缓存复用只用于预生成重试，不重复讲。

## 7. 接口与文件改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/index.js` | `METHODS.BUBBLE_GENERATE='bubble.generate'` |
| `services/core/src/bubble.mjs`（新建） | `createBubble`、`computeReviewDue`、内容/元话 prompt、校验、丢弃统计 |
| `services/core/src/index.mjs` | 引入并创建 bubble；DESKTOP_ONLY 加 `BUBBLE_GENERATE`；case 返回 `bubble.generate(params)` |
| `services/core/test/review-due.test.mjs`（新建） | 复习到期纯函数单测 |
| `package.json` | `test:core` 脚本 |
| `apps/desktop/src/main/pet-store.ts` | 三档字段、迁移、setter、目标条数夹取 |
| `apps/desktop/src/main/index.ts` | 模式/目标 IPC、隐私 dialog、托盘三档、`cc:bubble.generate`、`snapshot.pet` 字段 |
| `apps/desktop/src/main/windows.ts` | 新建气泡窗口、`showBubble` 自适应摆放、`hideBubble`、点击/关闭转发 |
| `apps/desktop/src/preload/index.ts` | `petSpeechMode`、`petBubbleTarget`、`bubbleGenerate`、`bubbleShow`、`onBubbleClosed`、`onBubbleClicked`、气泡侧 `bubbleData/bubbleHide/bubbleClick` |
| `apps/desktop/src/renderer/src/env.d.ts` | 新字段/新 API 类型 |
| `apps/desktop/src/renderer/bubble.html`（新建） | 气泡窗口入口 |
| `apps/desktop/src/renderer/src/bubble.tsx`（新建） | 气泡渲染、TTL、点击上报、`instant` |
| `apps/desktop/src/renderer/src/styles/bubble.css`（新建） | 气泡样式与紧凑态 |
| `apps/desktop/electron.vite.config.ts` | renderer input 增加 `bubble` |
| `apps/desktop/src/renderer/src/overlay.tsx` | 三档状态机、事件触发、配速反馈去重、缓存、静音含 job、移除全屏抑制、改用气泡窗口 |
| `apps/desktop/src/renderer/src/app.tsx` | 设置页三档滑块、目标条数 45–90、隐私与降档说明 |

## 8. 验收与证据

1. **三档切换与持久化**：切三档 → 读 `pet-settings.json` → 重启 → `snapshot.pet.speechMode` 一致；`muted=true` 迁移为 `silent`。
2. **话痨真实课程 ≥10 分钟**：用课程 19 真实播放 ≥10 分钟，逐条记录 `{text,kpId,startMs,endMs,placement,cacheHit,genMs}`，回查字幕并标注「可回溯/编造」；被校验丢弃的样本单独列出（含 draft 文本与原因）。
3. **预生成命中率与延迟**：`cacheHit=true/总条数`；事件到气泡显示的实际毫秒。
4. **忽略降频**：连续 5 条 TTL 过期，记录概率系数变化；第 4 条忽略后自动降档并写 `downgradeReason`。
5. **全屏摆放**：进入视频全屏，截屏记录 `placement`、气泡矩形、屏幕 75% 线与底部字幕位置；确认字幕不被遮挡；点击气泡后视频 `paused` 不变化。
6. **失败熔断**：临时把 `DEEPSEEK_API_KEY` 置为无效值并重启，触发 4 次生成，确认前 3 次失败后停止请求、气泡为本地模板、无错误文案；完成后恢复 Key。
7. **未开课闲聊（0.4.3）**：切到话痨后不打开任何课程，观察 10 分钟内至少出现 2 条学习提醒/闲聊；气泡不出现进度、知识点、复习到期等无依据内容。
8. **拖动跟随（0.4.3）**：桌宠气泡显示期间拖动桌宠，气泡逐帧跟随且不脱节；175% 缩放下四方向拖动方向正确、气泡位置无跳变；拖到另一块屏幕后气泡落在同一屏并保持在 75% 安全线以上。

## 9. 已确认口径

1. 复习到期：产物 `generated_at` + D+1/D+3/D+7 推算，锚点来源写入代码与日志，可单测；仅缺失/非法/stale 用弱表述。
2. 新小节：只认 B 站分 P / 指纹切换；章节级触发用知识点分组边界（`seq % 5 === 0` 代理）。
3. 静音：完全不说，含结果气泡。
4. 密度：话痨听课目标 ≥45、长课按每分钟 1 条上调，硬上限为目标 +15，节奏兜底 25–60s；开课前保持 30–60 秒首条、之后 3–6 分钟一条、每小时 ≤10、单次运行 ≤30。
5. 全屏：不移动/扩展桌宠窗口，气泡独立窗口自适应（向上 → 侧边 → 缩小压 75% 线）。
6. 忽略计数按会话重置。
7. 内容型校验失败必须丢弃并计入日志/统计，不得降级自由发挥。
