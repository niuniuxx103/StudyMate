# StudyMate 桌宠与悬浮窗动态展示台

宣传片素材用的独立展示台：深空舞台 + 真实悬浮窗 + 真实桌宠渲染管线，画面完全由时间轴 `t` 决定，可实时预览、可逐帧导出。

> 本目录不参与产品构建，`apps/`、`services/`、`packages/` 只作为只读参考；这里的组件是仓库真实 HTML 结构 / class / CSS / three.js 管线的复刻与复用。

## 一、仓库里到底是哪三个悬浮窗（已核对代码）

| # | 窗口 | 入口 | 代码事实 |
|---|---|---|---|
| 1 | **课程重点面板** | `overlay.html`（桌宠窗口内展开） | `apps/desktop/src/renderer/src/overlay.tsx` 的 `.pet-panel`，336×400，左键点桌宠展开；展开窗口 550×448 |
| 2 | **笔记本** | `float-note.html` | `float-note.tsx`，独立 336×400 窗口，筛选「全部 / 重点 / 疑问 / **待复习**」 |
| 3 | **AI 对话** | `float-ai.html` | `float-ai.tsx`，独立 336×400 窗口，与重点面板互斥显示 |
| 附 | 气泡 | `bubble.html` | 240×96 独立气泡窗，不在本次展示范围 |

关于「复习」：仓库里没有独立的「复习悬浮窗」。**复习在悬浮窗体系里的落点是笔记本的「待复习」筛选**（`float-note.tsx` 的 `Filter = 'review'`，卡片 `kind: 'review'`）；完整的复习计划是工作台的 `/review` 页（`review.tsx`），属于主窗口不是悬浮窗。所以本展示台的第三个悬浮窗按真实代码做「笔记本 · 待复习」。

样式直接引用仓库的同名 CSS（`vendor/overlay.css`、`vendor/float.css`、`vendor/tokens.css`），只把数据换成脚本数据；`prefers-reduced-motion` 等产品行为未改动。

## 二、桌宠素材

- 形象：`apps/desktop/resources/brand/momo/MoMo_v2_2mat_sub_mc.glb` + 脸层/嘴型图集（已拷贝到 `src/assets/momo/`）。
- 渲染管线：`apps/desktop/src/renderer/src/moling/`（actor / momo-actor / pipeline / particles / 动作库），已拷贝到 `src/moling/`，仅做三处展示台适配：
  1. 舞台按 180px → 720px 等比放大（球体 117 → 468），保证 1080p 下不糊；
  2. 暴露 `step(dt, render?)` 与 `fastForward(ms)`，供逐帧/seek 使用；
  3. 展示台关掉了实时 bloom（软件渲染太贵），改为 2D 层柔光 + ACES 合成。
- 原版「球形星球」形象仍可切换：URL 加 `&avatar=planet`。
- **骨骼动画接口**：动作仍走 `handle.play(action, phase, {once})`（`moling/momo-actions.ts` 的关键帧轨道）。后续接入骨骼动画时，把动画片段挂在 `momo-actor.ts` 的 GLB 骨架上，展示台只需在 `timeline.ts` 的 `petAt()` 里换成对应的 action 名，时间轴与渲染脚本都不用改。

## 三、运行

```bash
cd showcase
npm install
npm run dev        # http://127.0.0.1:5273/?module=floats
```

三个模块：`floats`（三大悬浮窗 20s）、`pet`（星球桌宠 16s）、`hero`（综合 40s）。

URL 参数：

| 参数 | 取值 | 说明 |
|---|---|---|
| `module` | `floats` / `pet` / `hero` | 模块 |
| `mode` | `full` / `transparent` / `flat` | 电影感深空 / 透明通道（无背景、无字幕，便于合成） / 纯色底 |
| `avatar` | `momo`（默认）/ `planet` | 新形象 GLB / 原版球形星球 |
| `capture` | `1` | 隐藏底部控制条，给渲染脚本用 |

页面右下角有模块切换、播放/暂停和拖动时间轴；预览模式会自动把 1920×1080 画布等比缩放到窗口内。

## 四、确定性时间轴（seek）

所有画面状态都是 `t` 的纯函数（`src/timeline.ts`），桌宠按 60Hz 定步长从 0 积分，因此任意 `t` 都能复现同一帧：

```js
window.__stage.seek(ms)        // 同步：设状态 + 重绘所有画布
window.__stage.renderAt(ms)    // 同上，并等待两帧 rAF，适合截图
window.__stage.duration        // 当前模块时长（ms）
window.__stage.setModule('hero')
```

逐帧导出：

```bash
node render/render.mjs --module=hero --mode=full --fps=24
node render/render.mjs --module=pet  --mode=transparent --fps=24
```

`--fps` 可改；在有 GPU 的机器上可以直接跑 60。

## 五、成片

`out/` 下同名产物：`floats-full.mp4`、`pet-full.mp4`、`hero-full.mp4`，以及透明通道的 `.webm`（VP9 + alpha）。

透明通道版只保留桌宠、轨道光效和界面窗口（去掉了星云背景、暗角、颗粒与字幕），可以直接叠到宣传片时间线上。
