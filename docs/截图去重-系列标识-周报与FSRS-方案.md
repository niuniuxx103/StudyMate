# StudyMate 本机服务侧方案评审稿：截图治理 / 系列标识 / 学习周报 / FSRS

> 状态：只做现状核对与设计，**未修改任何产品代码，未改动数据库**。
> 核对范围：`services/core`、`packages/capture`、`apps/desktop` 的采集与复习链路。
> 数据基线：当前克隆**不含** `cc.db`（被 `.gitignore` 忽略），无法复核真机数据；文中数量引用 `docs/复习功能-需求分析与设计.md` 的 2026-12-05 只读副本基线。
> 版本口径：代码里 `SCHEMA_VERSION = 14`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L10)）；团队说明里的 13 是旧口径，真机若为 13，v14 会先补 `chat_message.time_reliable`。
>
> 标记约定：
> - **【事实】**：从代码直接读到。
> - **【建议】**：需要评审确认后才进入开发。
> - **【待决策】**：产品口径，需要拍板。

---

## 0. 一页结论

| 事项 | 结论 | 预估工作量 |
|---|---|---:|
| 截图去重 / 废片清理 | 采集时已有质量门和“同页保留最完整一帧”，但存在三套互不一致的判重、`phash` 实为 dHash、`pageKey` 跨会话重名、图片与知识点无外键、无软删与清理入口。建议先补指标落库，再做“采集时只处理致命废片 + 课后批处理重复/简版 + 软删回收站”。 | 8–10 人天 |
| 同名系列覆盖 | 课程身份实际是**窗口标题**，不是视频身份；桌面端 `aid/cid` 通常为空，同名标题会命中同一条 `course` 并把两集内容合并；反过来标题变化又会拆成两门课。建议新增 `canonical_key` 与 `course_identity`，按 BV/season+集数/时长指纹分层解析，并在“同名但时长/会话间隔不符”时强制新课程或人工确认。 | 7–9 人天 |
| 学习周报 | 现有 `session`、`knowledge_point`、`review_*`、`artifact`、`usage_event` 足够做一版**本地模板周报**；缺“每日有效观看时长”，需补 `study_day` 或接受“会话墙钟时长”的粗口径。建议默认本地模板，DeepSeek 只做措辞可选增强，卡片放资料页、详情放复习页/资料页，桌宠只播一句。 | 5–6 人天 |
| FSRS | 现有四轮是**课程级、固定 D+1/3/7/15、每课程一份计划**；没有知识点级记忆状态，也没有评分入口。建议先做**影子模式**：保留四轮 UI 与排班，FSRS 只算卡片到期与建议内容；稳定后再切换为卡片驱动。新增 `review_card`/`review_log`，评分 1–4，四轮完成清理时**不删卡片**。 | 10–12 人天 |

**总预估：30–37 人天。** 不建议一次性做完；按 §5 的 v15–v18 分批迁移，每批都能单独验收和回滚。

---

## 1. 截图去重与废片清理

### 1.1 现状：图存在哪、怎么入 SQLite、和知识点什么关系

**【事实】文件路径**

| 位置 | 内容 | 代码 |
|---|---|---|
| `%LOCALAPPDATA%\CourseCompanion\captures\courses\<courseId>\slides\NNN_SSSSSS.png` | 课件页；文件名 = 页号 + 首次出现秒 | [store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L29-L35)、[store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L107-L132) |
| 同目录 `slides.index.json` | 文件侧清单：`slides`、`boards`、`dropped` | [store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L11-L20)、[store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L53-L62) |
| 同目录 `boards\seg_NNN_SSSSSS.png` | 板书/代码段，不进入 PPT | [store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L154-L175) |
| `<userData>\raw-frames\course-<id>\run-*\frames\*.png` | 原始 2 秒帧，默认关闭（`CC_RAW_FRAMES=1`） | [raw-frames.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/raw-frames.ts#L1-L17)、[raw-frames.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/raw-frames.ts#L34-L48) |
| `%USERPROFILE%\Documents\CourseCompanion\courses\<日期_课程名_指纹12>\derived\slides\*.png` | 组卷时复制的筛后页 | [deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L42-L65)、[deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L352-L362) |

**【事实】入 SQLite**

- `slide` 表字段：`course_id`、`page_no`、`first_ms`、`last_ms`、`seen_count`、`phash`、`image_path`、`width/height`、`ocr_text`、`ocr_conf`、`is_code`、`quality_note`、`page_type`、`page_key`、`title_text`、`ink_score`、`created_at`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L75-L94)）。
- 桌面端每帧结果由 `slide.report` 写入：`new` 插入、`update` 覆盖图片、`same` 只延长 `last_ms`、`dropped` 只记 `ingest_block`（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L830-L943)）。
- `image_path` 在桌面端存的是**绝对路径**（driver 把 `path.join(store.rootDir, ...)` 传给 core，[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L1466-L1480)）；`slides.index.json` 里是相对路径。移动目录后 DB 路径会失效。
- `slide.ocr_text`、`slide.ocr_conf`、`slide.is_code` 目前**没有写入方**：`addSlide` 不传 OCR，`ocr_text` 只在 `board_frame` 写入（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L99-L109)、[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L552-L585)）。`review-context.mjs` 读 `slide.ocr_text` 时基本拿到 NULL（[review-context.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review-context.mjs#L140-L150)）。
- `dedupe_entry(kind='slide')` 只在 `slide.report` 的 `new` 分支登记，`hash` 用 `payload.phash`（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L869)）。

**【事实】与知识点的关联**

- 表上有 `knowledge_point.slide_id`，外键 `ON DELETE SET NULL`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L97-L118)）。
- 自动知识点插入时**没有传 `slideId`**：`p2.mjs` 调用 `store.addKnowledgePoint` 只传 `courseId/seq/title/summary/points/spans/codeText/tags/contentHash`（[p2.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p2.mjs#L577-L587)），`addKnowledgePoint` 的 `slideId` 默认 `null`（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L633-L662)）。
- 因此当前“知识点 ↔ 截图”只有**时间重叠**关系（`kp.start_ms/end_ms` 与 `slide.first_ms/last_ms`），没有行级引用；`slide_id` 实际长期为 NULL。
- 手动笔记可以带 `source_kind/source_ref`，但 `slide.report` 不产生引用；悬浮笔记是否引用某张图取决于 UI 是否传 `sourceRef`（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L742-L775)）。

**【事实】数量级**

- 截帧节奏：`TICK_MS=1000`、`CAPTURE_INTERVAL_MS=2000`，即**每 2 秒最多一帧**（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L59-L66)、[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L1204)），单帧宽度上限 1280（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L553-L555)）。
- 因此 45 分钟课程原始候选约 1350 帧；60 分钟约 1800 帧。质量门 + 换页判定后，通常保留**几十页**；`docs` 基线是 674 张 slide / 40 门课 ≈ 17 张/门，但该数字包含大量未开采集的课，活跃桌面课程应显著高于均值。
- 单次课程的真实“保留页数”取决于版面变化；建议上线后按 `course_id` 统计 `COUNT(slide)` 的 P50/P90，而不是继续用总量平均。

### 1.2 现状：判重到底有几层

| 层 | 位置 | 判据 | 阈值/行为 |
|---|---|---|---|
| 采集时质量门 | [hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L132-L163) | 唯一色数、主色占比、拉普拉斯方差、裁剪完整性 | `minUniqueColors=12`、`maxDominantRatio=0.985`、`minLaplacian=25`（320px 灰度）；不通过直接丢，不写文件 |
| 采集时换页/同页 | [page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L14-L44)、[page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L768-L906) | 标题/题号文本 + 96×54 灰度/边缘签名 | `sigSameMae=4`、`sigSameRecall=0.7`、`sigSameCells=0.45`、`sigSameIou=0.12`；同页只有 `inkScore` 提升超过 `0.008` 才 `update` 覆盖图片 |
| 旧路径整帧 dHash | [pipeline.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/pipeline.js#L13-L23)、[pipeline.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/pipeline.js#L190-L237) | 17×16=256 位 dHash | `sameThreshold=10`、`changeThreshold=20`，连续 2 帧确认新页 |
| 文件侧 `SlideStore.match` | [store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L79-L87) | 256 位 dHash 汉明 | 默认 `threshold=10`，但**注释写 ≤6**；只被旧路径/自测使用 |
| core 侧 `slide.report` 兜底 | [p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L841-L879) | 先 `page_key`，再“完全相同哈希” | `a === b ? 0 : 64`，即**只做精确相等**，模糊判重完全依赖桌面端 |
| 组卷批处理 | [deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L16-L21)、[deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L278-L348) | 256 位 dHash + 拉普拉斯 + 内容包围盒 | `DUP_THRESHOLD=10`、`BLUR_THRESHOLD=100`（半分辨率）、`PARTIAL_EDGE=0.7`、`FILTER_VERSION=6` |

### 1.3 根因

1. **“phash”名不副实。** 仓库没有 DCT pHash，`slide.phash` 实际存的是 `layoutHash`，即 17×16 dHash（[page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L464-L466)、[pipeline.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/pipeline.js#L64-L68)）。dHash 对整体版式敏感、对局部文字替换不敏感，不能当“内容是否相同”的唯一依据。
2. **三套阈值不一致。** 同是 256 位 dHash：`SlideStore.match` 默认 10、注释 ≤6；`pipeline` 10/20；`deck` 10；`p1` 精确相等。注释与实现不一致，后续维护者无法判断哪个是产品口径。
3. **`pageKey` 跨会话重名，会误把新一集并进上一集。** `createPageTracker` 用 `p${state.pages.length+1}` 生成页键（[page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L723-L740)），会话结束 `tracker.reset()`（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L828-L831)）；但 `SlideStore.findByKey` 和 `p1.slideReport` 在**同一 courseId 下永久按 pageKey 查找**（[store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L89-L93)、[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L842-L853)）。新会话的 `p1` 会命中旧会话的 `p1`，导致新一集首页被丢弃/覆盖，`replaceImage` 还可能把旧图换成新图。
4. **质量指标没有落库。** 只有 `width/height/ink_score/quality_note`；`laplacian`、`uniqueColors`、`dominantRatio`、内容包围盒、边缘数都没有存（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L75-L94)）。事后无法复算“为什么这张图被判废”，也无法做阈值回归。
5. **`slide` 没有 `session_id`。** 只有 `course_id`。同一课程多会话/多集时，无法知道某张图属于哪一次采集；这直接导致“同名覆盖”后历史无法拆分（见 §2）。
6. **没有图片级软删/回收站。** 现有软删只针对 `course`（`deleted_at`，[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L451-L459)）和手动笔记（`knowledge_point.state='deleted'`，[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L755-L775)）；`slide` 没有删除状态，也没有清理入口。
7. **课程库不统计采集目录。** `library.index` 只扫描 `Documents/CourseCompanion/courses`（[library.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/library.mjs#L9-L12)、[library.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/library.mjs#L58-L85)），不统计 `LOCALAPPDATA\...\captures`；用户在资料页看到的“目录大小”不是截图占用。

### 1.4 相似度方案：dHash / pHash 怎么用，阈值凭什么

#### 1.4.1 算法分工

**【建议】** 不要用一个哈希解决所有问题，分三层：

| 角色 | 算法 | 用途 | 说明 |
|---|---|---|---|
| 分桶/候选 | 现有 `layoutHash`（256 位 dHash，17×16） | 先缩小比较范围 | 复用已有字段，不新增计算；同课程内暴力比较也可接受（单课程通常 < 几百页） |
| 主判据 | 现有 `compareSignals`（96×54 灰度 + 边缘） | 判定“是否同一页/同一版式” | 已包含 MAE、分块变化率、边缘召回、IoU，直接复用 [page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L373-L401) |
| 辅助判据 | 64 位 DCT pHash（新增） | 照片/教师镜头/板书帧等“非文字页” | 对颜色和整体结构更稳；**不要**用于文字课件页做主判据，pHash 会把不同文字但同模板的页判成相似 |
| 辅助判据 | 颜色直方图（4bit 量化） | 过滤纯色/遮挡/同一版式不同配色 | 现有 `contentStats` 已有唯一色数/主色占比（[hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L113-L130)），扩成 16×16×16 直方图余弦即可 |

**【建议】判定规则（文字课件页）**，按顺序：

```text
1) 若 page_key 相同（且 page_key 已带 session/epoch） → 同页
2) 若 titleText 经 samePageText/pageTextRelation 判为 same → 同页
3) 若 samePageSignals(a,b) → 同页
4) 若 hamming(layoutHash) <= 10 且 textSimilarity(title) >= 0.42 → 同页
5) 若 hamming <= 16 且 compareSignals 满足 mae<=6 且 recall>=0.6 且 cells<=0.4 → 候选同页，进入人工/二次确认
6) 否则不同页
```

其中 1)–3) 是现有逻辑，4)–5) 是新增的“哈希分桶 + 签名复核”。**不要**仅凭 `hamming<=10` 自动删图；第 4 条必须带标题相似度，否则同模板不同页会误合并。

#### 1.4.2 阈值与依据

位差异百分比 = 汉明距离 / 位宽。256 位 dHash：

| 汉明 | 位差 | 建议动作 | 依据 |
|---:|---:|---|---|
| 0–8 | 0–3.1% | 可直接判重 | 现有 `filter_version=6` 下 `DUP_THRESHOLD=10` 已长期使用；8 更保守 |
| 9–10 | 3.5–3.9% | 同页候选，需标题/签名复核 | 与 `pipeline.sameThreshold=10`、`deck.DUP_THRESHOLD=10` 对齐 |
| 11–16 | 4.3–6.25% | 只进“疑似重复”列表，不自动删 | 超过现有生产阈值，误合并风险明显上升 |
| ≥17 | ≥6.6% | 视为不同页 | 现有 `changeThreshold=20` 用于换页，17 以下仍可能同页 |

64 位 dHash（如果后续单独使用）：

| 汉明 | 位差 | 建议 |
|---:|---:|---|
| 0–4 | 0–6.25% | 可自动判重 |
| 5–6 | 7.8–9.4% | 候选，需复核 |
| ≥7 | ≥10.9% | 不同 |

64 位 DCT pHash（仅照片/板书）：

| 汉明 | 位差 | 建议 |
|---:|---:|---|
| 0–8 | 0–12.5% | 可自动判重（仍建议加颜色直方图） |
| 9–12 | 14–18.8% | 候选 |
| ≥13 | ≥20.3% | 不同 |

**这些数字只是起点，真正依据必须来自本机语料校准。** 【建议】上线前做一次离线校准：

1. 从 `raw-frames`（或真实课程 captures）抽 3 门课、每门 100 对，共 300 对；同一 `pageKey` 或同一标题且时间相邻 2 分钟标 `same`，其余标 `diff`。
2. 对每对计算 `hamming`、`mae`、`recall`、`cells`、`iou`、`textSimilarity`。
3. 画 FAR/FRR 曲线，选 `t_auto = max t` 满足 `FAR ≤ 0.5%` 且 `FRR ≤ 5%`；若做不到，就把该区间全部降级为“人工确认”，不做自动删除。
4. 把 `t_auto`、样本量、日期写进 `setting`（如 `slide.dedupe.calibrated_at/at_auto`），并在 `deck` 的 `filter_version` 里递增。以后改阈值必须重新校准，不能凭感觉调。

**为什么自动删除要偏保守（FAR≤0.5%）**：删图是用户可见的损失，且同一页的“简版”可能包含教师后来补写的关键笔迹；宁可多留一张，也不要误删。

#### 1.4.3 同组保留哪一张

**【建议】** 先剔除废片（§1.5），再在组内排序：

```text
detailScore = 0.50 * normalizedInkScore
            + 0.30 * normalizedEdgeCount
            + 0.20 * normalizedContentArea
```

- `normalized*` 用该组内 min-max 归一化；`contentArea = bboxW * bboxH`（来自 `analyzePage` 的 `bbox`，[page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L500-L527)）。
- 取 `detailScore` 最高者；若最高与第二高差值 **≤0.03**，取 `first_ms` 更早的那张（满足“时间最早的完整版”）。
- 若组内存在“详细版支配简版”（见 §1.5.6），**始终保留详细版**，即使它更晚。
- 分辨率、清晰度作为废片门先过滤，不进入 `detailScore` 重复加权；避免“糊但墨多”的图胜出。

**引用重指向**：删除/标记 `superseded_by` 前，把 `knowledge_point.slide_id` 从被删图改到保留图；把 `slide_cleanup_event` 记录原 `image_path`，便于恢复。当前自动知识点不写 `slide_id`，但手动笔记/后续 FSRS 卡可能会用，必须统一处理。

**分组实现**：用并查集（union-find）做传递闭包，但限制“同组最多 N=20 张”；超过则按时间切片，避免 A≈B、B≈C 把 A/C 也并在一起造成“链式误合并”。每组的代表图 = `detailScore` 最高者。

### 1.5 废片判定

**【事实】** 采集时已经会丢：空白/纯色、模糊、裁剪斜切/撕裂/播放器边框（[hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L132-L163)、[integrity.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/integrity.js#L119-L165)）。所以“废片清理”主要不是补采集门，而是**补可解释指标、补历史遗留、补跨会话重复、补简版**。

| 废片类型 | 判据 | 现有代码 | 建议阈值/动作 |
|---|---|---|---|
| 空白/纯色/加载态 | 唯一色数、主色占比 | `minUniqueColors=12`、`maxDominantRatio=0.985`（[hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L132-L139)） | 保持；采集时直接丢；历史图批量标记 `blank` |
| 模糊 | 拉普拉斯方差 | 采集 `25`（320px，[hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L89-L111)）；组卷 `100`（半分辨率，[deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L85-L110)） | **统一到 320px**，自动删 `<18`，`18–30` 进人工复核；旧 `100` 只保留一个版本作为兼容 |
| 大面积遮挡 | 彩色/亮色覆盖比例 + 边缘覆盖率 | 现有 `looksOverlay` 只跳过替换，不标废（[page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L856-L872)） | 新增 `occlusionRatio`：画布区 `colorful≥0.30` 或贴边亮色带 `sd<14 && mean>170`，且原页边缘召回 `<0.35` → 标 `occluded`，**只进复核，不自动删**（教师批注可能本来就彩色） |
| 分辨率异常 | 宽/高、宽高比 | 只存 `width/height` | `min(width,height)<480` 自动丢；`480–640` 进复核；宽高比与课程众数偏差 >12% 进复核 |
| 截坏（斜切/撕裂/边框） | 相邻行位移中位数、孤立跳变、贴边色带 | [integrity.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/integrity.js#L119-L165) | 保持；历史 `created_at < LEGACY_CROP_CUTOFF` 的图按 `legacy-crop` 处理（[deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L290-L301)） |
| 冻结/重复帧 | 帧间变化率 | driver 的 `isUnchangedFrame`/`frozen` | 采集时不入 pipeline；历史图用 dHash 组内去重 |
| 简版（有详细版） | 同组内“边缘包含 + 墨量差” | 只有同页 `inkImprove=0.008` 的替换 | 见 §1.5.6 |

#### 1.5.6 “有详细版就该删的简版”怎么判

**【建议】** 对同组（同 `pageKey` 或同标题 + `samePageSignals`）的两张图：

```text
simple 被 detailed 支配，当且仅当：
  edgeRecall(detailed -> simple) >= 0.85      // 简版的边缘几乎都能在详细版里找到
  且 inkScore(detailed) - inkScore(simple) >= 0.15
  且 contentArea(detailed) >= contentArea(simple) * 0.95
```

- 满足则把简版标 `superseded_by=detailed.id`、`deleted_reason='simple-version'`，默认软删。
- 若简版有手动笔记引用（`knowledge_point.origin='manual'` 且 `slide_id=simple.id` 或 `source_ref` 指向它），**不删**，只标记 `superseded_by` 供 UI 提示。
- 若详细版是“遮挡层/弹窗”导致 ink 更高，先用 §1.5 的遮挡检查排除，避免把遮挡图当详细版。

### 1.6 清理策略：采集时还是课后、软删还是硬删

**【建议】** 分三段，默认全部“先标记、后删文件”：

| 时机 | 处理 | 是否删文件 | 说明 |
|---|---|---|---|
| 采集时（每 2 秒） | 质量门致命废片、同页 `update` 覆盖、同页 `same` 只延长 | 不写文件/覆盖原图 | 现有行为；新增 `session_id`、`pageKey` 前缀，修跨会话误合并 |
| 会话结束后 60 秒 | 同课程跨会话重复、简版支配、孤儿图（DB 有行但文件缺失） | 只写 `deleted_at`/`superseded_by` | 批处理最合适：此时不再有并发写入，能拿到完整会话 |
| 每周/手动 | 全库扫描、空间报告、回收站到期 | 只有“彻底删除”才动文件 | 默认不自动彻底删除 |

**软删 vs 硬删**

- 默认**软删**：`slide.deleted_at`、`deleted_reason`、`superseded_by`、`keep_forever`。文件不动，列表查询统一 `deleted_at IS NULL`。
- “彻底删除”才动文件：先把文件移到系统回收站（Electron `shell.trashItem`），成功后再删 `slide` 行；顺序不能反。core 不直接调 `shell`，由桌面端 IPC 执行，core 只接受 `slideId/courseId`，不接受任意路径。
- 回收站保留期建议 30 天；用户手动“保留此页”写 `keep_forever=1`，永不自动清理。

**哪些图不能误删**

1. `knowledge_point.slide_id` 指向的图（含手动笔记）。
2. `knowledge_point.origin='manual'` 且 `source_kind='slide'`/`source_ref=slide.id` 的图。
3. `pinned=1` 的知识点所引用的图。
4. 组卷产物 `slides.index.json` / `derived/slides` / `raw/frames` 中仍被引用的原图；删除前要检查索引和产物是否还存在。
5. 当前课程正在采集、或有运行中的 `slides` job 时，整门课跳过。
6. 用户显式“保留”的图。

**表结构（v15 建议）**

```sql
ALTER TABLE slide ADD COLUMN session_id INTEGER REFERENCES session(id) ON DELETE SET NULL;
ALTER TABLE slide ADD COLUMN laplacian REAL;
ALTER TABLE slide ADD COLUMN unique_colors INTEGER;
ALTER TABLE slide ADD COLUMN dominant_ratio REAL;
ALTER TABLE slide ADD COLUMN content_bbox_json TEXT;
ALTER TABLE slide ADD COLUMN edge_count INTEGER;
ALTER TABLE slide ADD COLUMN quality_reason TEXT;
ALTER TABLE slide ADD COLUMN deleted_at INTEGER;
ALTER TABLE slide ADD COLUMN deleted_reason TEXT;
ALTER TABLE slide ADD COLUMN superseded_by INTEGER REFERENCES slide(id) ON DELETE SET NULL;
ALTER TABLE slide ADD COLUMN keep_forever INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_slide_course_alive ON slide(course_id, deleted_at);
CREATE INDEX idx_slide_session ON slide(session_id);

CREATE TABLE slide_cleanup_event (
  id          INTEGER PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  slide_id    INTEGER,
  action      TEXT NOT NULL CHECK (action IN ('mark','restore','purge','skip')),
  reason      TEXT NOT NULL,
  detail_json TEXT,
  bytes       INTEGER,
  created_at  INTEGER NOT NULL
);
```

**接口（core RPC）**

| 方法 | 作用 | 备注 |
|---|---|---|
| `slide.dedupe.scan` | 只读扫描，返回组、代表图、废片原因、预计节省 | 不写库 |
| `slide.dedupe.apply` | 按扫描结果软删/标 `superseded_by` | 事务；逐张写事件 |
| `slide.trash.list` | 回收站列表 | 含原路径、原因、剩余天数 |
| `slide.trash.restore` | 恢复 | 清 `deleted_at`，保留 `superseded_by` 历史 |
| `slide.trash.preparePurge` | 生成待删文件清单 | 只返回 id，不返回可写路径 |
| `slide.trash.finishPurge` | 文件移入系统回收站后删行 | 由桌面端执行文件移动 |

**验收**

- 默认配置下 `scan` 不改变任何行和文件；`apply` 后只多 `deleted_at`，磁盘文件数不变。
- 恢复后图片回到列表，`knowledge_point.slide_id` 指向正确。
- 彻底删除中途失败，不会出现“库已删、文件还在”或“文件已删、库还在”。
- 同一课程跨两个会话采集同一页，只保留一张；新会话首页不会再被旧 `pageKey` 吞掉。

### 1.7 仓库纪律：哪些绝对不入库，`.gitignore` 覆盖了吗

**【事实】绝对不入库**

- `cc.db`、`cc.db-wal`、`cc.db-shm`、任何 `*.sqlite*`。
- `%LOCALAPPDATA%\CourseCompanion\captures\**`（slides/boards/index.json）。
- `<userData>\raw-frames\**`、`desktop-capture-bindings.json`、日志、截图原件。
- `llm.json`、`.env*`、密钥文件。
- `Documents\CourseCompanion\courses\**` 的 `artifacts/derived/raw`（docx/pptx/png）。
- ASR 模型（约 249MB）、录音/录屏 `*.mp4/*.wav`。
- `work/`、`release/`、`apps/desktop/work/`。

**【事实】现有 `.gitignore` 已覆盖**

- `**/CourseCompanion/`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L26)）。
- `*.db`、`*.db-wal`、`*.db-shm`、`*.sqlite*`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L29-L33)）。
- `llm.json`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L34)）。
- `work/`、`apps/desktop/work/`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L20-L22)）。
- `apps/web/screenshots/`、`.screenshots/`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L54-L55)）。
- `*.mp4/*.mkv/*.mov/*.wav`（[.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore#L72-L75)）。
- `*.log`、`logs/`。

**【事实】存在缺口**

- 通用目录 `captures/`、`raw-frames/` 没有显式规则；`git check-ignore captures/courses/1/slides/001.png` 返回未忽略。现在之所以安全，是因为它们都在 `CourseCompanion`/`userData` 下；一旦有人把它们复制到仓库内就裸奔。
- `tools/asr/` 目前只有测试脚本，没有模型；但模型目录没有显式忽略规则。
- `*.png` 不能全局忽略（品牌图、docs/assets 需要入库），所以要按目录忽略，不能按扩展名。

**【建议】补规则**

```gitignore
# 采集与用户数据（按目录，不按 png 扩展名）
**/captures/
**/raw-frames/
**/slides.index.json
**/desktop-capture-bindings.json

# ASR 模型
tools/asr/models/
tools/asr/**/*.onnx
tools/asr/**/*.bin
```

并在 CI 或 `tools/check-repo.mjs` 加一条“仓库内不得出现 `captures/`、`raw-frames/`、`*.db`、`llm.json`”的检查。

### 1.8 工作量

| 子项 | 人天 |
|---|---:|
| v15 指标落库 + `session_id` + `pageKey` 命名空间修复 | 1.5 |
| 相似度复核 + 分组 + 代表图选择 + 校准脚本 | 2.5 |
| 废片规则（遮挡/分辨率/简版支配）+ 批处理 | 2.0 |
| 软删/回收站/彻底删除/API/UI | 2.5 |
| 测试与回归（`npm run test:core` + 新套件） | 1.0 |
| **合计** | **8–10** |

### 1.9 风险

- 误删“看起来重复但其实是不同页”的图；用 FAR≤0.5% + 人工复核 + 软删降低。
- `pageKey` 修复会改变现有去重行为；必须按 `filter_version` 重扫，不要一次性删除历史图。
- 绝对路径 + 系统回收站依赖桌面端；core 单独跑时只能标记，不能物理删除。
- 遮挡/彩色批注误判；默认只进复核，不自动删。
- 阈值校准样本不足；先只对“完全相同哈希 + 同标题”自动处理，其余列清单。

### 1.10 验收标准

1. `slide.dedupe.scan` 在真实库副本上输出分组、原因、代表图；不改库。
2. 同一课程重复采集同一页，最终只保留一张；新会话首页不再被旧 `pageKey` 合并。
3. 空白/纯色/模糊/截坏图在采集时不落盘；历史图可批量标记。
4. 有详细版时简版被标记 `superseded_by`，详细版保留；有手动笔记引用的图不被删。
5. 软删后文件仍在；恢复后列表和引用正确；彻底删除文件进入系统回收站。
6. `npm run test:core` 全绿；新增去重/清理测试覆盖阈值边界、引用保护、恢复。

---

## 2. 同名系列视频覆盖

### 2.1 现状：唯一标识到底是什么

**【事实】浏览器端**

- 课程指纹：`sha256(platform | normalizeUrl(url) | title)`（[scene.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/scene.mjs#L65-L70)）。
- `normalizeUrl` 把 `/video/BV...` 归一成 `origin/video/BV...`，**丢掉 `?p=`**（[scene.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/scene.mjs#L52-L63)）。
- 课程入库时 `url` 存的是 `scene.normalizedUrl`（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L160-L176)、[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L487-L503)），所以 `p` 信息从入库那一刻就没了。
- 渲染层 `groupKeyOf` 试图按 `bvid + p` 归并，但 `p` 永远取不到，实际总是 `#1`；桌面端 URL 是 `bilibili-desktop://window/<title>`，没有 bvid，退化成 `fp:fingerprint`（[achievements.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/achievements.tsx#L60-L87)）。

**【事实】桌面端**

- 课程名 = Win32 窗口标题（`GetWindowTextW`，[window-state.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/window-state.ts#L39-L80)）。
- `resolveBinding(title)` 以**标题字符串**为缓存键；BV 只在标题里出现 `BV...` 时才解析；`aid` 默认来自调用方 hint，桌面端通常不传；`bv` 多数为空（[binding.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/binding.ts#L48-L78)）。
- `desktopFingerprint(title, aid) = sha256("bilibili_desktop|" + (aid ? "av"+aid : title) + "|" + title)`（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L576-L585)）。**aid 为空时，身份就是标题本身。**
- `desktopStart` 先 `getCourse(fingerprint)`，再 `upsertCourse`；命中就更新，不新建（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L631-L658)）。
- `upsertCourse` 命中时更新 `title/up_name/zone/url/total_duration_ms/scene_*/season_*/pages_json/source/last_seen_at`，时长只增不减；如果课程被软删还会恢复（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L405-L449)）。
- 会话 `beginSession(course.id)` 绑定到同一课程；`slide`、`knowledge_point`、`transcript_segment` 都只有 `course_id`（`transcript_segment` 另带 `session_id`，`slide`/`knowledge_point` 没有）。`slide.page_no` 用 `MAX(page_no)+1` 继续，`kp.seq` 用已有数量继续（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L552-L585)、[p2.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p2.mjs#L554-L556)）。

### 2.2 “同名系列会覆盖上一条记录”的具体链路

以“两集视频窗口标题相同、桌面端拿不到 aid”为例：

1. 第一集播放：driver `ensureSession(win.title)` → `resolveBinding(title)` 得到 `aid=null`、`bv=null`（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L764-L805)）。
2. core `desktop.session.start` → `desktopFingerprint(title, null)` = `sha256("bilibili_desktop|"+title+"|"+title)`；`store.getCourse(fp)` 无 → `upsertCourse` 新建课程 A（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L631-L658)）。
3. 第一集的 slide/KP/transcript 全部挂到 A；`slide.page_key` 为 `p1..pN`。
4. 第二集播放，窗口标题恰好也相同：`desktopFingerprint` 仍等于 A 的指纹；`getCourse` 命中 A；`upsertCourse` **更新 A 的 title/url/total_duration/last_seen_at**，不新建课程（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L405-L429)）。
5. `beginSession(A.id)` 新建 session 2，但 `course_id` 仍是 A；`slide.page_no` 从 A 的最大页继续；`tracker.reset()` 后第二集又生成 `p1..pN`，`SlideStore.findByKey(courseId, 'p1')` 命中第一集的 `p1`，于是第二集首页被当成“同页”只 `touch`，甚至 `replaceImage` 覆盖第一集图片（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L828-L831)、[store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L89-L93)、[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L842-L891)）。
6. 资料页按 course 行/指纹聚合，只看到**一个条目**；`last_seen_at` 被第二集刷新，第一集的“最近学习”被覆盖；`total_duration_ms` 取两集最大值，可能不是任何一集的真实时长。
7. 旧产物 `artifact.generated_at` 与新 `slide.created_at` 比较后变 `stale`，但不会自动重建；用户看到“有更新”，却不知道内容已经混了两集。

**反向问题**：同一视频标题变化（B 站客户端标题包含“正在播放”、集数、清晰度等）会生成新指纹，即使 aid 相同也因标题参与哈希而**拆成两门课**。所以现状是“该合并的合并、该分开的分开”，两个方向都错。

**浏览器端同类问题**：同一 bvid 的不同 P 因为 `normalizeUrl` 丢 `?p`，会并成一条课程；不同标题又拆开。`season_id/season_title/pages_json` 只有浏览器扩展会传（[content/index.js](file:///workspace/StudyMate-kaaa4a8f/apps/extension/src/content/index.js#L107-L138)），桌面端不传；存量课程也没有回填（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L433-L443)）。

### 2.3 根因

1. **身份 = 可变展示标题**，不是媒体身份（bvid/aid/cid）。
2. **桌面端拿不到/没用稳定 ID**：`binding.ts` 以标题为键，BV 只在标题含 BV 时解析，`aid` 通常为 null；官方字幕接口其实返回 `bvid/cid`（[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L906-L965)），但只用于校验，没有回填身份。
3. **`fingerprint` 同时承担“续传键”和“课程身份”**，且 `UNIQUE`；标题变化就必然新行，标题相同就必然同一行，没有中间态。
4. **`slide`/`knowledge_point` 缺 `session_id`**，合并后无法拆分；`pageKey` 跨会话重名进一步污染图片。
5. **没有 canonical key 与冲突保护**：`upsertCourse` 无条件按指纹合并，没有“同名但时长差很多/会话间隔很久 → 疑似新集”的守卫。
6. **展示层自己发明分组**：`achievements.tsx` 的 `groupKeyOf` 只在渲染层做 bvid+p，数据源 `library.index` 没有 canonical/series 字段；两套分组口径必然不一致。

### 2.4 会话标识方案

#### 2.4.1 标识分层

**【建议】** 一门“课程条目”由 `canonical_key` 唯一描述；一个“采集版本/会话”仍由 `course.id` + `session.id` 描述。优先级从高到低：

| 优先级 | 标识 | 来源 | 置信度 | 适用 |
|---:|---|---|---|---|
| 1 | `bilibili:<bvid>#p<page>` | 浏览器 URL / 扩展 `pages` | 高 | 浏览器端，能区分分 P |
| 2 | `bilibili:av<aid>#cid<cid>` | 桌面官方字幕接口、页面元数据 | 高 | 桌面端，能区分同一 aid 的不同 cid |
| 3 | `season:<season_id>#ep<episode_no>` | 扩展 `season_id` + 标题/页码 | 中高 | 合集/番剧 |
| 4 | `title:<title_norm>#ep<episode_no>` | 标题解析集数 | 中 | 桌面端无 aid 时的主路径 |
| 5 | `title:<title_norm>|dur:<bucket>` | 标题 + 时长桶 | 中低 | 无集数、无 aid |
| 6 | `manual:<uuid>` | 用户确认 | 高 | 解析失败兜底 |

**关键原则：`canonical_key` 不含“采集时间”作为主键**。开始时间只能用于“区分同一标题同一时长的两次播放”，不能用于区分不同集；否则每次重看都会新建课程。

#### 2.4.2 集数解析

**【建议】** 对窗口标题/页面标题做一次 `normalizeTitle`：

```text
1) 去掉后缀：_哔哩哔哩_bilibili、- 哔哩哔哩、正在播放、[高清]、[1080P]、[4K]
2) 全角转半角、压缩空白
3) 提取集数（按优先级，只取第一个命中）：
   /第\s*([0-9一二三四五六七八九十百零两]+)\s*[集讲节期课回]/ 
   /\bEP?\s*([0-9]{1,4})\b/i
   /\bP\s*([0-9]{1,3})\b/i
   /[（(]\s*([0-9]{1,3})\s*[/／]\s*([0-9]{1,3})\s*[)）]/
   /【\s*([0-9]{1,4})\s*】/
   /^\s*([0-9]{1,3})[\s._-]+/
4) 中文数字转阿拉伯数字（一→1、十二→12、二十三→23…），上限 999
5) 同时提取“总集数”（如 12/30 的 30），仅作展示，不参与 key
```

- 解析成功：`episode_no` 入库，`canonical_key` 用优先级 3/4。
- 解析失败：不要硬造集数；用优先级 5 或 6，并标 `identity_confidence='low'`。

#### 2.4.3 时长指纹

- `duration_bucket = round(duration_ms / 5000)`（5 秒桶）；时长 <90 秒或为 0 时不参与。
- 时长只增不减（沿用 `upsertCourse` 的 max 逻辑），避免广告/预加载把时长改小（[store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L411-L413)）。
- 时长桶只用于**同一标题**下的消歧：`title_norm + duration_bucket`；不要单独作为身份，因为很多课程时长相同。

#### 2.4.4 三者怎么组合最稳

**【建议】** 组合顺序：

```text
if bvid:            canonical = bilibili:<bvid>#p<page>          // 最高
elif aid && cid:    canonical = bilibili:av<aid>#cid<cid>
elif season_id && episode_no:
                    canonical = season:<season_id>#ep<episode_no>
elif episode_no:    canonical = title:<title_norm>#ep<episode_no>
else:               canonical = title:<title_norm>|dur:<bucket>|day:<first_seen_day>
```

- 最后一行只在“标题、时长都稳定、且没有集数”时使用；如果同一天内有两次同标题同长度播放，仍可能碰撞，此时进入“人工确认”而不是自动合并。
- `session` 自身的唯一标识保持自增 `id`；新增 `session.episode_no/canonical_key` 只作冗余，便于统计，不改变现有主键。
- **冲突保护**：`upsertCourse` 命中已有 `canonical_key` 时，如果满足以下任一条件，**不要直接合并**，而是创建新课程并标 `identity_conflict=1`，让用户在资料页确认“同一视频/新一集”：
  - 已有 `total_duration_ms` 与新时长差 >5% 且两者都 >90s；
  - 上次 `last_seen_at` 与新开始时间相隔 >6 小时；
  - 已有 `session` 数 >0 且新标题的 `episode_no` 与旧的不同；
  - 标题归一化后相同但原始标题差异包含“第/集/EP/P”且集数解析结果不同。

#### 2.4.5 解析失败兜底

1. **先不覆盖**：创建新课程，`identity_kind='unresolved'`，`identity_confidence='low'`；UI 显示“未识别集数，可能是同一视频/新一集”。
2. 请求用户确认一次：`同一视频（合并）` / `新一集（保留两条）` / `以后都按新集处理`。
3. 若用户不处理：保留两条，资料页按标题前缀聚成“疑似系列”，不自动合并。
4. 桌面端官方字幕返回 `bvid/cid` 后，**回填**到课程身份（`bilibili:av<aid>#cid<cid>` 或 `bilibili:<bvid>`），并把同一 `bvid` 下已知 `p` 的课程合并展示。
5. 绝不使用 `hwnd` 作为持久身份（重启会变）；`hwnd` 只用于当前会话选窗。

### 2.5 旧数据迁移：能不能补标识、能不能区分被覆盖的历史

**【建议】迁移步骤**

1. **备份**：复制 `cc.db`、`cc.db-wal`、`cc.db-shm` 到 `backups/`；当前迁移只支持向前，没有自动回滚（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L716-L733)）。
2. **加字段/表**（非破坏）：
   ```sql
   ALTER TABLE course ADD COLUMN canonical_key TEXT;
   ALTER TABLE course ADD COLUMN series_key TEXT;
   ALTER TABLE course ADD COLUMN episode_no INTEGER;
   ALTER TABLE course ADD COLUMN media_kind TEXT;      -- bvid/av/season/title/manual
   ALTER TABLE course ADD COLUMN identity_confidence REAL;
   ALTER TABLE course ADD COLUMN identity_source TEXT;
   ALTER TABLE course ADD COLUMN identity_conflict INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE course ADD COLUMN mixed_suspected INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX idx_course_canonical ON course(canonical_key);
   CREATE INDEX idx_course_series ON course(series_key, episode_no);

   CREATE TABLE course_identity (
     id          INTEGER PRIMARY KEY,
     course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
     kind        TEXT NOT NULL CHECK (kind IN ('bvid','aid','season','title','manual')),
     key         TEXT NOT NULL,
     confidence  REAL NOT NULL,
     source      TEXT NOT NULL,
     is_primary  INTEGER NOT NULL DEFAULT 0,
     created_at  INTEGER NOT NULL,
     UNIQUE (course_id, kind, key)
   );
   ALTER TABLE slide ADD COLUMN session_id INTEGER REFERENCES session(id) ON DELETE SET NULL;
   ALTER TABLE board_frame ADD COLUMN session_id INTEGER REFERENCES session(id) ON DELETE SET NULL;
   ALTER TABLE knowledge_point ADD COLUMN session_id INTEGER REFERENCES session(id) ON DELETE SET NULL;
   ```
3. **回填**：
   - 从 `course.url` 提取 `BV...` / `av...`；浏览器端能补 `bvid`，但 `?p` 已丢失，无法恢复分 P，只能统一 `p=1`。
   - 从 `course.title` 解析中文/阿拉伯集数，写 `episode_no`；解析不到为 NULL。
   - `series_key`：有 `season_id` 用 season；否则用“去掉集数后的标题前缀”（仅展示，不自动建 `series` 行）。
   - `course_identity` 写一条 primary 记录；冲突课程写多条 evidence。
   - **不自动合并任何课程行**，不删除任何 session/slide/KP。
4. **生成报告**：`tools/identity-backfill.mjs` 只读输出：多少门课补到 bvid/aid、多少门只有标题、多少门疑似同名冲突、多少门 `mixed_suspected`。用户确认后再写 `canonical_key`。
5. **`mixed_suspected` 判定**（只提示，不自动拆）：
   - 同一课程有 ≥2 个 session，且 session 间隔 >3 小时；
   - `slide.first_ms` 在 `page_no` 顺序上出现多次回零/非单调；
   - `knowledge_point.start_ms` 出现多次从 0 开始的大段落；
   - `transcript_segment.start_ms` 跨会话重复覆盖同一时间段；
   - `page_key` 重复（当前实现必然重复，见 §1.3）。

**能不能区分出被覆盖的历史？**

**不能可靠还原。** 原因：

- 旧 `course` 行本身已被 `upsertCourse` 更新，旧标题/URL/时长/`last_seen_at` 已被覆盖，没有版本表。
- `session` 有 `session_id`，`transcript_segment`/`ingest_block` 也有 `session_id`，这两类**可以按会话拆**。
- 但 `slide`、`board_frame`、`knowledge_point` **没有 `session_id`**，只能按时间和序号猜；同一课程两集内容混在一起后，无法确定某张图/某个知识点属于哪一集。`page_key` 跨会话重名还会让图片被覆盖，原始帧可能已丢。
- `artifact` 按 `base_rev` 分版本，但 `base_rev` 是课程级，不是集级。

**结论【建议】**：旧数据只做“标记疑似混入 + 按会话可拆的字幕/块尽量拆分”，**不做自动重建两集**。要真正可拆，从 v15 起给 `slide/board_frame/knowledge_point` 补 `session_id`，以后新数据可精确回溯。对已混入的课程，提供“导出本课程素材清单”与“人工另存为新课程”的辅助工具，不做自动迁移。

### 2.6 展示层：同系列怎么分组

**【建议】** 服务端成为唯一分组源：

- `library.index` 返回每门课的 `canonicalKey/seriesKey/episodeNo/mediaKind/identityConfidence/identityConflict/mixedSuspected`。
- 渲染层 `buildGroups` 不再自己算 `bvid+p`，改为按 `canonicalKey` 聚合；`seriesKey` 相同且 `episodeNo` 有效的课，放进同一个“系列组”。
- 一个系列组内：
  - 按 `episodeNo` 升序；无集数的按 `lastSeenAt` 降序排在最后；
  - 每条显示“第 N 集/讲”、标题、最近学习、产物状态；
  - 同一 `canonicalKey` 的多个采集版本折叠为一行，展开显示“N 个采集版本”；
  - `identityConflict/mixedSuspected` 显示黄色角标“内容可能混入，建议拆分/确认”；
  - 提供“合并为一个条目（仅展示）”“拆分为新课程（复制元数据，不复制文件）”两个手动动作；默认不自动执行。
- 现有手动 `series` 表保留为“用户自定义系列”；自动系列只做展示分组，不写 `series` 表，避免和用户手动分组打架。
- 资料页视图：`按系列（自动）` / `我的系列（手动）` / `全部课程` / `当前课程`。未识别集数的课程放“未归组”，不硬塞进系列。

### 2.7 工作量

| 子项 | 人天 |
|---|---:|
| v15 身份字段/表 + 标题归一化/集数解析/时长指纹 | 2.5 |
| 冲突保护 + 官方字幕 bvid/cid 回填 + 迁移报告脚本 | 2.0 |
| `library.index` canonical/series + 渲染层分组/角标/手动拆分 | 2.0 |
| 测试（解析、冲突、迁移幂等、同 bvid 不同 P） | 1.0 |
| **合计** | **7–9** |

### 2.8 风险

- 集数解析误判（标题里的“第 3 章”不一定是第 3 集）；用 `episode_no` 置信度和人工确认兜底。
- 时长桶受广告/预加载影响；只增不减 + 5 秒桶 + 仅在同标题时使用。
- 迁移误合并会破坏续传键；**只回填、不自动合并**，保留 `fingerprint` 原值。
- 桌面端官方字幕接口可能失败；失败时退回标题+集数，不影响采集。
- 展示层分组变化可能让用户“找不到课”；保留“全部课程”视图，并提供搜索。

### 2.9 验收标准

1. 同一 bvid 不同 P：浏览器端显示为同一系列下的不同条目，不再并成一条。
2. 桌面端有 aid/cid 时，同名不同集不再合并；无 aid 但标题含集数时，按集数区分。
3. 同名、同时长、同一时间窗的极端情况：不自动合并，弹一次确认；用户选择可持久化。
4. 旧库迁移后 course/session/slide/KP/transcript 行数不变；`canonical_key` 只回填，不产生新课程。
5. 资料页“按系列”能看到集数排序；`mixed_suspected` 有角标；手动 `series` 仍可用。
6. `npm run test:core` 全绿；新增解析/冲突/迁移测试。

---

## 3. 学习周报

### 3.1 现有数据能算出哪些指标

| 指标 | 数据源 | 粒度 | 现状/口径问题 |
|---|---|---|---|
| 看课时长 | `session.started_at/ended_at` | 每次会话 | 墙钟时长，不等于播放时长；有 0 秒会话；跨天会话会被算到开始日或结束日，需要切分 |
| 课程数/新增课程 | `course.created_at` | 课程 | 可算“本周新采集课程”，但不等于“本周学过” |
| 知识点增量 | `knowledge_point.created_at/updated_at/state` | 知识点 | 可算新增 active / 被 superseded；旧知识点重建会刷 `created_at`，需按 `content_hash` 去重 |
| 复习完成率 | `review_round.due_date/status/completed_at`、`review_task.day_key/status/completed_at`、`review_answer.score`、`review_completion` | 轮次/任务/题 | 第 4 轮完成会删除计划/轮次/任务（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L478-L499)），只能用 `review_completion` 补；历史完成率会丢明细 |
| 打卡/连续天数 | `review_checkin.day/backfilled` | 天 | 只保留当前月；跨月删除（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L380-L419)），不能算跨月连续 |
| 薄弱章节 | `review_weak_point`、`review_answer.score<0.6` + `review_question.kp_id` | 知识点/课程 | 第 4 轮清理会删 weak_point（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L495)），需在清理前留周报快照 |
| 产物 | `artifact.generated_at/kind` | 产物 | 可算本周生成笔记/计划/课件数 |
| 用量/成本 | `usage_event.ts/kind/tokens/cost` | 事件 | 可算本周 LLM 成本，但与学习效果无关 |
| 截图/字幕量 | `slide.created_at`、`transcript_segment.created_at` | 行 | 只能算“采集量”，不是学习量 |
| 有效观看时长 | **缺** | 天 | 没有 `course_progress`/`study_day`；`desktop.progress` 只回写总时长（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L739-L748)），不回写播放位置 |

**【事实】** `review_checkin` 按月清理、第 4 轮清理会删复习明细，所以周报必须在清理前聚合，或者新增 append-only 的 `review_log`（FSRS 也会需要，见 §4）。否则“上周完成率”在跨周后可能算不出来。

### 3.2 根因：为什么现在做不出可信周报

1. **没有“每日学习”事实表。** `session` 只有开始/结束墙钟，没有 `study_day` 或 `course_progress`；`desktop.progress` 只回写总时长，不回写播放位置（[p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L739-L748)）。因此“本周看了多久”只能粗算，且会被挂机/暂停污染。
2. **复习历史会被主动删除。** 打卡按月清理（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L380-L382)），第 4 轮完成删除计划/轮次/任务/薄弱点（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L478-L499)）。如果周报不在删除前快照，跨周就查不到完成率/薄弱章节。
3. **没有周报快照与口径层。** 所有指标都要临时 `JOIN` 拼，没有统一的 `week_start`、本地日切分、对比上周，也没有“数据不足时显示 —”的规则，容易出现不同页面数字不一致。
4. **没有展示位置。** 现有导航没有工作台/周报页（[app.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/app.tsx#L16-L23)）；桌宠只有即时 facts，没有“本周总结”角度。
5. **知识点增量会被重建污染。** 重新生成知识点会插入新 `created_at` 行并把旧行标 `superseded`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L110-L118)），如果只数 `created_at` 会虚高；必须同时看 `state` 与 `content_hash`。

### 3.3 统计口径与时间窗口

**【建议】** 第一版统一用**本地自然周**：

- `week_start` = 周一 00:00:00（本机时区，通常 Asia/Shanghai）。
- `week_end` = 下周一 00:00:00（不含）。
- 所有 epoch 秒先转本地 `YYYY-MM-DD` 再比较；跨天会话按本地日切分，分别计入两天。
- 同时提供“最近 7 天滚动”作为可选视图，但周报正文用自然周，便于对比上周。

**指标定义（v1，可解释、可复算）**

| 指标 | 公式 | 备注 |
|---|---|---|
| 在场时长 | `Σ clamp(ended_at - started_at, 0, 4h)`，仅 `duration≥60s` | 明确标注“含暂停/挂机”，不是有效观看 |
| 有效观看（v2） | `Σ study_day.watched_ms`，播放中增量累计、单次增量≤5s、跳转不计 | 需先做进度持久化 |
| 学习天数 | 有 `session≥10min` 或 `review_task done` 或 `review_checkin` 的本地日 | 连续天数从 `study_day`/上述集合算 |
| 知识点增量 | `COUNT(kp.created_at in week AND state='active')` | 另报 `superseded_in_week`，避免“新增很多但都被替换” |
| 复习打卡率 | `COUNT(review_checkin.day in week) / 7` | 最稳的口径；不受轮次清理影响 |
| 任务完成率 | `done_required_tasks / due_required_tasks`，`day_key in week` | 仅 active 计划；第 4 轮清理后不完整，需标注 |
| 课程完成数 | `review_completion.completed_at in week` | 4 轮完成 |
| 薄弱章节 Top3 | `review_weak_point`（本周新增/仍 open）按 `kp_id/course_id` 计数；`review_answer.score<0.6` 按 `question.kp_id` 计数 | 两者合并去重；输出课程+知识点标题 |
| 产物数 | `artifact.generated_at in week` 按 kind 计数 | notes/plan/review/deck |
| 成本 | `SUM(usage_event.cost_cny)` | 只做参考，不进入“学习效果”结论 |

**对比上周**：同一口径算 `prev_week`，输出 `delta`；没有数据时显示“—”，不要用 0 冒充。

### 3.4 生成方式：本地模板还是 DeepSeek

**【建议】** 默认**本地模板**，DeepSeek 只做可选措辞增强：

- **事实层**：core 纯 SQL 聚合出 `facts_json`（确定性、可测试）。周报正文的每个数字只能来自 `facts_json`。
- **模板层**：固定句式，例如“本周学习 4 天，共 3 小时 20 分；新增 18 个知识点；复习打卡 5/7 天；薄弱章节：动态规划（3 次）”。离线可用、零成本、可复现。
- **增强层（可选按钮）**：复用 `llm.mjs`，提示词只允许改写，不允许新增数字；用现有 `numbersIn/sameNumberSet` 校验（[bubble.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/bubble.mjs#L224-L232)）。失败就回退模板。
- **缓存**：`weekly_report(week_start UNIQUE, facts_json, narrative, model, generated_at)`；同一周事实未变时直接复用；用户点“重新生成”才覆盖。
- **禁止**：默认每次打开都调用模型；默认把原始字幕/笔记发给模型；在 facts 不足时编造“学习趋势”。

**表结构**

```sql
CREATE TABLE weekly_report (
  id           INTEGER PRIMARY KEY,
  week_start   TEXT NOT NULL,
  week_end     TEXT NOT NULL,
  facts_json   TEXT NOT NULL,
  narrative    TEXT,
  model        TEXT,
  generated_at INTEGER NOT NULL,
  UNIQUE (week_start)
);
```

**接口**

- `report.weekly.get({ weekStart?, locale? })`：返回 facts + 模板文案 + 可选 narrative。
- `report.weekly.generate({ weekStart, useLlm })`：生成/覆盖；`useLlm=false` 默认。
- 只读接口放 core，渲染层只展示；不改 `packages/shared` 以外的契约，新增方法名要同步 `METHODS`（[index.js](file:///workspace/StudyMate-kaaa4a8f/packages/shared/src/index.js#L30-L140)）。

### 3.5 展示位置

**【事实】** 现有导航是 对话 / 资料 / 复习 / 课程 / 用量 / 设置（[app.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/app.tsx#L16-L23)），没有独立“工作台”页。

**【建议】** 第一版不新增一级导航：

1. **资料页顶部卡片**：`本周学习` 卡片（学习天数、时长、知识点增量、复习打卡率、薄弱章节 Top1），点击进详情。
2. **复习页**：在打卡月历下方加“本周复盘”折叠卡；与复习数据同页，减少跳转。
3. **桌宠播报**：周一首次 idle 时播一句，走 `bubble.generate` 的 facts/角度机制，新增 `weekly` 角度；只播一句，不刷屏。
4. **导出**：详情页提供“导出 Markdown/复制”，复用现有 docx/文本能力；v1 不做 PDF。
5. 如果后续周报成熟，再考虑独立 `/weekly` 导航；不要第一阶段就加。

### 3.6 工作量

| 子项 | 人天 |
|---|---:|
| 聚合 SQL + `study_day`（或 v1 会话口径）+ 周窗口/跨天切分 | 2.0 |
| 模板 + 可选 LLM + 校验 + 缓存/API | 1.5 |
| 资料页卡片 + 复习页详情 + 桌宠一句 | 1.5 |
| 测试（周界、时区、空数据、对比上周） | 0.5 |
| **合计** | **5–6** |

### 3.7 风险

- 用会话墙钟冒充学习时长会虚高；必须在 UI 标注“含暂停”，并尽快补 `study_day`。
- 第 4 轮清理/跨月清理导致历史不可算；周报必须在清理前快照，或新增 append-only `review_log`。
- 跨天会话切分、时区/改系统时间；统一本地日 + `max(0, ...)`。
- LLM 编造数字；用 facts 白名单校验，失败回退模板。
- 用户不看周报；默认卡片轻量，不弹窗，不强制。

### 3.8 验收标准

1. 固定一周的 facts 可复算，数字与 SQL 查询一致；空数据周显示“—”，不显示假 0。
2. 周一 00:00 边界、跨天会话、跨月打卡都不越界。
3. 默认不调用 LLM 也能生成完整周报；开启 LLM 后数字与 facts 完全一致，失败自动回退。
4. 资料页卡片、复习页详情、桌宠播报三处数据同源。
5. `npm run test:core` 全绿；新增周报聚合测试。

---

## 4. FSRS 自适应复习

### 4.1 现有“四轮复习”在哪

**【事实】数据结构**

- `review_plan`：一课程一份 active 计划，`generation` 递增，`kind=memory/skill`，`anchor_date/first_due_date`，状态 `active/cleared/completed`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L468-L490)）。
- `review_round`：每计划 4 轮，`round_no 1..4`，`offset_days` 固定，`due_date`，状态 `locked/available/in_progress/completed`，`score`、`summary_json`、`feynman_thread_id`、`current_task_id`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L491-L511)）。
- `review_task`：轮内任务 `inference/mindmap/feynman/exercise/summary`，`day_key`，状态 `pending/in_progress/done/skipped`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L513-L531)）。
- `review_question/review_answer`：题目、作答、得分（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L533-L561)）。
- `review_checkin`：按天一条，`backfilled` 标记补卡（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L563-L574)）。
- `review_weak_point`、`review_mindmap`、`review_ai_cache`、`review_completion`（[db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L576-L629)）。

**【事实】调度逻辑**

- 固定偏移：`ROUND_OFFSETS = [1,3,7,15]`（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L17)）。
- 入组条件：有 notes 产物；存量白名单 19/38/45；迁移后新 notes 才自动进（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L296-L366)）。
- 轮次状态：`refreshPlan` 按“前一轮完成 + due_date 已到”放行（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L271-L289)）。
- 任务完成：`completeTask` 全必做完成后置轮次 completed；第 4 轮写 `review_completion` 并删除计划（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L501-L557)）。
- 打卡：`evaluateCheckin` 要求当天所有到期轮次的任务都 done（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L422-L464)）。
- 前端：`review.tsx` 的 `RoundBoxes` 四个框、`CalendarCard` 月历、`PlanCard` 今日/完整计划、全屏 `RoundRunner`；执行器内部按任务类型渲染线索/导图/费曼/练习/总结（[review.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/review.tsx#L1-L90)、[review.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/review.tsx#L183-L360)、[review.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/review.tsx#L2000-L2100)）。
- 评分：只有题目级 `review_answer.score`；轮次级 `roundScore` 取平均（[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L466-L476)），没有“记忆难度/稳定性”概念。

### 4.2 根因/差距

1. **课程级而非知识点级**：所有 KP 一起按 D+1/3/7/15 复习，已掌握的和薄弱的走同一节奏。
2. **固定间隔**：不根据实际回忆质量调整；用户答错也还是 D+3。
3. **没有记忆状态**：没有 stability/difficulty/retrievability，无法预测“现在复习的保留率”。
4. **没有评分入口**：只有对错/得分，没有 Again/Hard/Good/Easy；无法把“模糊记得”与“完全忘记”区分。
5. **第 4 轮清理删除明细**：复习历史不保留，无法优化参数，也无法做周报。
6. **没有到期队列**：今日计划是“轮次到期”，不是“哪些知识点该复习”。

### 4.3 FSRS 与 SM-2 的差异，以及为什么适合这个场景

| 维度 | SM-2 | FSRS |
|---|---|---|
| 记忆模型 | 单个 ease factor | 记忆状态 `(S, D)`：稳定性 + 难度 |
| 评分 | 0–5 质量 | 1–4（Again/Hard/Good/Easy），可有 0–3 |
| 间隔 | `I = I_prev * EF` | 由 `S`、目标保留率 `R` 反推 `I`；`I = S * (r^(1/DECAY) - 1) / FACTOR` |
| 遗忘处理 | 重置/降低 EF | lapse 单独更新 `S`，并进入 relearning |
| 个性化 | 弱 | 可用复习日志优化参数（FSRS 权重） |
| 保留率 | 不显式建模 | 显式预测 `R(t,S)`，可按目标保留率（如 0.9）排程 |
| 适合场景 | 简单、卡片量小、手工调参 | 卡片多、难度异质、希望少复习但保持保留率 |

**为什么适合 StudyMate：**

- 复习单位天然是**知识点**，每门课 20–40 个 active KP，正好是 FSRS 的卡片粒度。
- 用户每天只有 10–20 分钟，FSRS 能在同样保留率下减少无效重复，把时间给薄弱点。
- 现有 `review_answer.score`、费曼薄弱点可以提供评分信号，迁移成本低。
- 现有固定 D+1/3/7/15 对“已经会”的知识点太密、对“完全不会”的太疏；FSRS 正好解决。
- 纯本地计算，无网络、无外部服务，符合单机约束。

**FSRS 版本建议**：不要手写公式。用固定版本的 `ts-fsrs`/`fsrs.js`（MIT），把权重和版本号入库；默认参数用库自带，后续再用 `review_log` 优化。核心公式（FSRS-4.5/5 口径，供理解）：

```text
R(t,S) = (1 + FACTOR * t / S) ^ DECAY
         FACTOR = 19/81, DECAY = -0.5   // FSRS-4.5
I(r,S) = S * (r^(1/DECAY) - 1) / FACTOR
S0(G)  = w[G-1]                         // 首次评分
D0(G)  = w[4] - exp(w[5]*(G-1)) + 1     // clamp 1..10
```

具体 `S'`、`D'` 更新按库实现；**测试只断言“评分越高间隔越长、lapse 后稳定性下降、同一输入同一输出”**，不把权重写死进测试。

### 4.4 需要新增哪些字段/表

**【建议】v16/v17 迁移（与四轮并存，不删旧表）**

```sql
CREATE TABLE review_card (
  id             INTEGER PRIMARY KEY,
  course_id      INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id          INTEGER NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  state          TEXT NOT NULL DEFAULT 'new'
                 CHECK (state IN ('new','learning','review','relearning','suspended')),
  stability      REAL,
  difficulty     REAL,
  due_at         INTEGER,              -- epoch 秒；NULL=新卡未排
  last_review_at INTEGER,
  reps           INTEGER NOT NULL DEFAULT 0,
  lapses         INTEGER NOT NULL DEFAULT 0,
  elapsed_days   INTEGER NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  retrievability REAL,                 -- 上次计算值，仅展示
  seeded_from    TEXT,                 -- plan/completion/manual
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (course_id, kp_id)
);
CREATE INDEX idx_review_card_due ON review_card(state, due_at);
CREATE INDEX idx_review_card_course ON review_card(course_id);

CREATE TABLE review_log (
  id               INTEGER PRIMARY KEY,
  card_id          INTEGER NOT NULL REFERENCES review_card(id) ON DELETE CASCADE,
  course_id        INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  kp_id            INTEGER REFERENCES knowledge_point(id) ON DELETE SET NULL,
  rating           INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
  state_before     TEXT,
  stability_before REAL,
  difficulty_before REAL,
  stability_after  REAL,
  difficulty_after REAL,
  due_before       INTEGER,
  due_after        INTEGER,
  reviewed_at      INTEGER NOT NULL,
  duration_ms      INTEGER,
  source           TEXT NOT NULL CHECK (source IN ('task','standalone','exam','seed')),
  round_id         INTEGER REFERENCES review_round(id) ON DELETE SET NULL,
  task_id          INTEGER REFERENCES review_task(id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_review_log_card ON review_log(card_id, reviewed_at);
CREATE INDEX idx_review_log_course_time ON review_log(course_id, reviewed_at);

CREATE TABLE fsrs_param (
  id          INTEGER PRIMARY KEY,
  version     TEXT NOT NULL,
  params_json TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (version)
);
```

可选：

```sql
ALTER TABLE review_task ADD COLUMN card_ids_json TEXT;  -- 本轮覆盖的卡片
```

**清理语义调整【建议】**：`review_card`/`review_log` **不挂在 `review_plan` 下**，只挂 `course/kp`；第 4 轮 `finalizePlan` 仍删除 plan/round/task，但**保留卡片与日志**。否则 FSRS 每 4 轮就失忆，无法长期调度。`review_log.round_id/task_id` 用 `ON DELETE SET NULL`，清理后日志仍在。

### 4.5 评分入口怎么设计

**【建议】** 三层，尽量不增加用户操作：

1. **题目级自动映射**（默认）：
   - `score >= 0.9` → 4（Easy）
   - `0.75–0.9` → 3（Good）
   - `0.6–0.75` → 2（Hard）
   - `<0.6` → 1（Again）
   - 每道题如果 `review_question.kp_id` 非空，就给对应卡片记一次；一套题内同一 KP 多次作答取**最差**或平均（建议最差，保守）。
2. **任务级显式评分**（可选）：练习/费曼完成后，在“完成”按钮旁给 4 个按钮“重来/困难/良好/容易”，默认选中自动映射值；键盘 1–4。
3. **独立复习**（后续）：今日到期卡片列表，逐张显示 KP 标题/摘要，点“显示答案”后评分；这是 Anki 式入口，v1 可不做。

**接口**

| 方法 | 参数 | 作用 |
|---|---|---|
| `review.card.rate` | `{ cardId, rating, durationMs?, source?, roundId?, taskId? }` | 单卡评分，返回 `dueAt/intervalDays/stability/difficulty` |
| `review.card.rateBatch` | `{ taskId, ratings:[{kpId,rating}] }` | 任务完成时批量写 |
| `review.card.due` | `{ courseId?, limit? }` | 到期卡片 |
| `review.fsrs.preview` | `{ cardId, rating }` | 返回四种评分对应的下次间隔（UI 按钮上显示） |
| `review.fsrs.status` | `{ courseId? }` | 卡片统计：新卡/学习中/复习中/暂停 |

**事务**：评分写 `review_card` + `review_log` 必须同一事务；`review.task.complete` 内先写评分再置任务 done，避免“任务完成但卡片没更新”。

### 4.6 如何与现有四轮兼容/迁移

**【建议】** 分三阶段，默认先做 A：

**A. 影子模式（推荐第一版）**

- 四轮排班、打卡、UI 完全不变。
- 每次任务完成/题目作答时，后台更新 `review_card`；`bootstrap` 额外返回 `fsrsDue`（数量、前 5 个 KP 标题）与 `fsrsSuggestedKps`。
- 复习页显示一行“FSRS 建议：今天还有 3 个知识点更适合复习”，点开可看，但不改变四轮。
- 验收：现有 `review-flow.test.mjs` 行为不变；卡片/日志可查；到期计算可复现。

**B. 共存模式**

- 四轮仍是课程里程碑（D+1/3/7/15），但每轮出题/费曼优先从“FSRS 到期卡片”里选 KP；未到期的 KP 不强行复习。
- 今日计划仍按轮次，但轮次内容由卡片驱动；打卡口径不变。
- 适合用户已经接受四轮 UI、但想让内容更精准。

**C. 切换模式（后续）**

- 用“到期卡片数 ≥ 阈值”生成复习会话，四轮框改为“第 1/2/3/4 次复习”动态里程碑；`review_plan` 保留为课程级容器。
- 迁移复杂，建议在 A/B 跑稳 2–4 周后再做。

**历史数据迁移**

1. 为所有 `review_plan active` 和 `review_completion` 课程的 active KP 建 `review_card`：`state='new'`、`stability=NULL`、`difficulty=NULL`、`due_at=now`；`seeded_from` 标来源。
2. 从 `review_answer` 回填粗日志：只处理 `review_question.kp_id` 非空的作答；`rating` 按 score 映射；`reviewed_at=review_answer.created_at`；`source='seed'`。没有 `kp_id` 的题跳过，不猜。
3. 从 `review_weak_point` 把仍 open 的 KP 初始 `difficulty` 调高（如 `D=7`），`state='learning'`，`due_at=now`。
4. 迁移可重复执行：`INSERT OR IGNORE` + 唯一键；不覆盖已有 `review_card`。
5. 迁移前后行数对比；不删除任何旧表/旧数据。

**为什么卡片要保留**：FSRS 的价值在长期记忆状态；四轮完成只是课程级里程碑，不等于“这个知识点永远不用复习”。保留卡片/日志才能继续排程，也能给周报提供真实复习历史。

### 4.7 工作量

| 子项 | 人天 |
|---|---:|
| v16 表结构 + fsrs 库接入 + 调度/预览纯函数 | 3.0 |
| 题目/任务评分映射 + 事务 + API | 2.5 |
| 历史 seed/回填 + 兼容四轮清理语义 | 1.5 |
| 前端评分条/到期提示/预览 | 1.5 |
| 影子模式灰度 + 测试（确定性/单调性/lapse） | 2.0 |
| **合计** | **10–12** |

### 4.8 风险

- FSRS 参数/版本变化导致到期不可复现；固定权重版本入库，测试固定 `now/rating`。
- 评分映射把“蒙对”当 Easy；用最差/保守映射，并提供显式评分覆盖。
- 四轮清理误删卡片；明确 `review_card` 不随 plan 级联，加测试。
- 用户不理解“为什么今天要复习这个”；UI 显示“上次评分/下次间隔/所属轮次”，不要只给数字。
- 卡片量膨胀（每课程 30–50 张）；按 `due_at` 索引 + 每日限额（如 30 张）控制。
- 与周报/打卡口径冲突；周报用 `review_log`，打卡仍用四轮，两者分别标注。

### 4.9 验收标准

1. 同一卡片、同一评分序列，重复计算结果完全一致（固定 `now` 与权重）。
2. 评分越高，下次间隔越长；lapse 后 `stability` 下降、`lapses+1`、进入 relearning。
3. 影子模式下，现有四轮到期日、打卡、完成清理行为不变；`npm run test:core` 全绿。
4. 第 4 轮完成后 `review_plan/round/task` 清理，但 `review_card/review_log` 仍在，且可继续到期。
5. 迁移幂等：重复执行不产生重复卡片/日志；行数对比通过。
6. 前端评分 1–4 可键盘操作，按钮显示四种下次间隔；任务完成事务失败可回滚。

---

## 5. 实施顺序与迁移规划

**【建议】** 一次只上一个迁移，避免“大爆炸”：

| 批次 | 迁移 | 内容 | 是否改现有行为 |
|---|---|---|---|
| 第一批 | v15 | `slide` 指标/`session_id`/软删；`course` 身份字段 + `course_identity`；`pageKey` 命名空间修复 | 只加字段/表；`pageKey` 修复影响新采集，不影响旧图 |
| 第二批 | v16 | `slide_cleanup_event` + 清理 API/UI；`weekly_report` + `study_day`（可选） | 默认只扫描，不自动删 |
| 第三批 | v17 | `review_card`/`review_log`/`fsrs_param` + 影子模式 | 四轮排班不变 |
| 第四批 | 后续 | FSRS 共存/切换；自动清理彻底删除 | 需单独评审 |

**回归入口**：`npm run test:core`（当前 5 个套件：`bubble-variety`、`feynman-budget`、`p1-ask-flow`、`review-due`、`review-flow`）。新增测试建议：

- `slide-dedupe.test.mjs`：阈值边界、分组、简版支配、引用保护。
- `identity.test.mjs`：标题归一化/集数/时长桶/冲突保护/迁移幂等。
- `weekly-report.test.mjs`：周界、跨天、空数据、对比上周。
- `fsrs.test.mjs`：确定性、评分单调、lapse、清理后卡片保留。

**契约同步**：新增 RPC 方法必须先加到 `packages/shared/src/index.js` 的 `METHODS`，再同步 Electron `core-client`/preload/`env.d.ts` 与渲染层；不要三端各自硬编码。

---

## 6. 需要拍板的事项

| # | 决策 | 我的建议 |
|---:|---|---|
| 1 | 截图去重默认自动删还是只标记 | **只标记 + 回收站**；自动删仅限空白/纯色/截坏/分辨率 <480 |
| 2 | 相似度阈值 | 256 位 dHash 自动合并 ≤10、复核 11–16；64 位 ≤4；上线前 300 对校准，FAR≤0.5% |
| 3 | 同组保留规则 | 详细度优先；差值 ≤0.03 取最早；详细版支配简版时保留详细版 |
| 4 | 图片彻底删除时机 | 回收站 30 天 + 用户确认；文件先移系统回收站，再删行 |
| 5 | 桌面端同名不同集默认行为 | **不合并**，创建新课程并标“疑似新集”，弹一次确认 |
| 6 | 是否允许自动按标题前缀建系列 | 只做**展示分组**，不写 `series` 表；手动系列保留 |
| 7 | 周报默认是否调用 DeepSeek | **默认本地模板**；LLM 只做可选措辞，失败回退 |
| 8 | 周报时间窗口 | 本地自然周（周一 00:00 起）；另提供最近 7 天 |
| 9 | “看课时长”口径 | v1 明确标注“会话墙钟”；v2 用 `study_day.watched_ms` 替换 |
| 10 | FSRS 第一版形态 | **影子模式**，不改四轮排班；跑稳后再考虑共存/切换 |
| 11 | 四轮清理是否保留 FSRS 卡片 | **保留**；卡片/日志只挂课程和 KP，不随计划级联 |
| 12 | 评分入口 | 题目得分自动映射 + 任务完成可选四点按钮；默认自动 |
| 13 | 是否新增独立“周报”导航 | 第一版不新增；资料页卡片 + 复习页详情 + 桌宠一句 |
| 14 | 旧数据自动拆分 | **不自动拆**；只标 `mixed_suspected`，提供人工另存工具 |

---

## 7. 附：关键代码位置速查

| 主题 | 位置 |
|---|---|
| slide 表结构 | [db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L75-L94) |
| 知识点表结构 | [db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L97-L118) |
| 课程表/指纹唯一键 | [db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L20-L39) |
| 复习表结构 | [db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L468-L671) |
| 迁移列表 | [db.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/db.mjs#L699-L733) |
| 课程 upsert/合并 | [store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L405-L449) |
| slide 插入/更新 | [store.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/store.mjs#L552-L600) |
| slide.report 链路 | [p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L830-L943) |
| 桌面会话开始/指纹 | [p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L576-L682) |
| 桌面进度回写 | [p1.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/p1.mjs#L739-L748) |
| 浏览器指纹/归一化 | [scene.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/scene.mjs#L52-L70) |
| 桌面绑定 | [binding.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/binding.ts#L48-L78) |
| 桌面换课/会话 | [driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L764-L812)、[driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L1043-L1057) |
| 截帧/质量门 | [driver.ts](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/main/desktop-client/driver.ts#L1426-L1480)、[hash.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/hash.js#L132-L163) |
| 换页跟踪器 | [page-signals.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/page-signals.js#L634-L906) |
| 流水线 | [pipeline.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/pipeline.js#L13-L238) |
| 文件侧判重 | [store.js](file:///workspace/StudyMate-kaaa4a8f/packages/capture/src/store.js#L79-L152) |
| 组卷批处理 | [deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L16-L21)、[deck.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/deck.mjs#L278-L348) |
| 课程库索引 | [library.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/library.mjs#L108-L249) |
| 资料页分组 | [achievements.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/achievements.tsx#L60-L179) |
| 复习调度 | [review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L17-L23)、[review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L271-L366) |
| 复习完成/清理 | [review.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/review.mjs#L478-L557) |
| 复习前端 | [review.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/review.tsx#L183-L360) |
| 复习到期旧逻辑 | [bubble.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/bubble.mjs#L180-L222) |
| 桌宠 facts | [bubble.mjs](file:///workspace/StudyMate-kaaa4a8f/services/core/src/bubble.mjs#L704-L765) |
| 导航 | [app.tsx](file:///workspace/StudyMate-kaaa4a8f/apps/desktop/src/renderer/src/app.tsx#L16-L23) |
| RPC 方法常量 | [index.js](file:///workspace/StudyMate-kaaa4a8f/packages/shared/src/index.js#L30-L140) |
| `.gitignore` | [.gitignore](file:///workspace/StudyMate-kaaa4a8f/.gitignore) |
