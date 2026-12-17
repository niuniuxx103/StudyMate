# 只读诊断：费曼讲解进入页面时，会不会先抛第一个引导问题

**结论：会，而且是默认行为。** "进入页面不会先抛第一个引导问题"的说法不成立。
进入费曼讲解时，渲染层自动拉任务详情，后端在同一个请求里就把"第一条开场提问"写进会话并返回，首屏直接渲染出来。只有一种边缘情况会空白（见 §3）。

未改动任何代码，以下均为只读核对。

## 1. 调用链

1. 渲染层进入轮次时把 taskId 初始化为当前未完成任务：`apps/desktop/src/renderer/src/review.tsx:1801-1806`
2. 挂载后自动加载：`review.tsx:1868-1871` → `loadTask()`（`review.tsx:1815-1844`）→ `window.cc.reviewTaskGet({ taskId })`
3. 主进程/服务端 `taskGet` 在 `kind === 'feynman'` 时先 `await ensureFeynman(task)`，再把消息随响应返回：`services/core/src/review.mjs:2379-2400`（`messages: state.messages` 在 2399）
4. `ensureFeynman` 首次进入时创建 thread、生成开场并写入一条 assistant 消息：`review.mjs:1955-2024`
   - 没有模型或调用失败时的本地兜底：`review.mjs:1944-1949`（"老师，我从「X」开始有点没底：你能用自己的话讲讲它到底解决什么问题吗？"）
   - 有模型时同步调用一次 `jsonChat`（maxTokens 350）：`review.mjs:1980-1999`
   - 落库消息带 `refs.from = 'opening'`：`review.mjs:2008-2024`
5. 渲染层用 `data.messages` 初始化：`review.tsx:1128`；随后逐条渲染：`review.tsx:1434-1550`，通过 `refs?.from === 'opening'` 标记开场：`review.tsx:1509`、`:1514`

即：**"抛第一个问题"发生在 taskGet 内部，不是用户点按钮触发的。**

## 2. 现有测试也把它当契约

`services/core/test/feynman-budget.test.mjs:48-51` 断言 `feynmanStart` 返回 `messages.length === 1`，注释写明"开场只有一条学生提问"。说明这是设计意图，不是漏改。

## 3. 唯一不会抛的路径（真实边界）

`ensureFeynman` 在 `round.feynman_thread_id` 已指向一个存在的 thread 时直接返回已有消息，**不会再补开场**：`review.mjs:1958-1961`。
如果这个 thread 里一条消息都没有（历史数据被清空、迁移、或建 thread 成功但写入消息失败），`threadMessages()` 返回空数组，首屏就只剩空状态卡，第一个问题永远不会出现。

## 4. 为什么容易让人觉得"没抛"

- **开场没有专属样式**：`review.tsx:1514` 加了 `is-opening` 类，但 `styles/app.css` 全文没有 `.is-opening` 规则，开场问题与普通追问长得一模一样。
- **开场没有操作按钮**：`review.tsx:1529-1545` 对 `isOpening` 隐藏了"接着讲 / 看原文"，看起来更像一段静态提示而不是提问。
- **两个首屏叠在一起**：`review.tsx:1419-1432` 的 `.feyn-empty`（头像 + "用你自己的话讲一遍，我来当那个没听懂的人" + 四步提示）是普通文档流（`styles/app.css:3884-3893`），渲染在消息列表上方；紧接着 1434 才开始渲染开场气泡。于是首屏同时出现"怎么讲"和"第一个问题"。
- **首屏要等模型**：有 key 时 taskGet 会同步等一次 LLM 调用（`review.mjs:1980-1999`），慢的时候看起来"点了没反应"。
- 开场气泡还会显示 `refs.gap` 文案（`review.tsx:1528`，开场写的是"还没听到你对核心概念的定义"），进一步像状态提示。

## 5. 修法（三选一，均未实施）

**A. 真的希望"进入不自动抛"**
把开场创建从 `taskGet` 移到 `feynmanStart`。该 RPC 已经存在：`review.mjs:2639-2643`，preload 也已暴露 `apps/desktop/src/preload/index.ts:142`（类型 `env.d.ts:534`，web 桥 `apps/web/src/bridge/index.ts:1081`），但渲染层从未调用，属于死路径。
改法：`taskGet` 的 feynman 分支只返回已存在消息；`FeynmanStage` 在消息为空时显示首屏 + "开始讲"按钮，点击后调 `reviewFeynmanStart`。
影响面：`review.mjs` 的 taskGet 分支、`review.tsx` 的 FeynmanStage 首屏。

**B. 保留开场，但让它像"开场"而不是聊天**
给 `.is-opening` 单独样式（开场卡片、无气泡尾巴、四步提示并入卡内），并在存在开场消息时不再渲染 `.feyn-empty`（条件在 `review.tsx:1419`）。改动面：`app.css` + 一行渲染条件。成本最低，视觉收益最大。

**C. 顺手修边界与性能**
- `ensureFeynman` 在 thread 存在但消息为空时补一次开场（幂等），避免永久空白（`review.mjs:1958-1961`）。
- 把开场 LLM 调用移出 taskGet 关键路径：先返回空消息、异步预热，或首屏用兜底句、生成完再替换。

## 6. 只读验收清单

- 新建一轮 → 进入费曼讲解：首屏应出现 1 条 assistant 消息，且 `refs.from === 'opening'`。
- 退出再进：消息不重复（命中 `review.mjs:1958-1961` 的复用分支）。
- 无 key / 模型失败：首屏显示本地兜底句（`review.mjs:1944-1949`），仍会抛问题。
- 手动清空该 thread 的消息再进：可复现"空白首屏"，验证 §3 的例外路径。
