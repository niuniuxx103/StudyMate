# ThreeUI 基本主题背景：鼠标吸附光修复与验收

## 问题定位

基本主题背景沿用 ThreeUI `matrix-field.html` 的原始实现（文件 SHA-256 与登记值 `7ee84b44…` 一致）。原页面在 WebGL 渲染循环里已经包含完整的鼠标交互：

- `mousemove` 记录 `mouseX / mouseY / lastMouseMove`；
- 移动后 150ms 内 `targetActive = 1`，随后 350ms 线性衰减，`currentMouseActive` 做平滑；
- 以鼠标在三条主线上的最近投影点 `p1 / p2 / p3` 为起点，调用 `lightning()` 生成带噪声抖动与包络的电弧，并按距离、激活度和闪烁值叠加到光晕。

问题出在接入层：背景 iframe `.basic-layer-laser` 为了保证不挡界面点击，设置了 `pointer-events: none`，窗口级 `mousemove` 永远进不到 iframe。结果 `mouseX/mouseY` 一直停在 `-1000`，`currentMouseActive` 恒为 `0`，着色器里的三项 `lightning` 叠加都被 `u_mouseActive` 乘成 0，只剩下静动态的三条光束。

## 修复内容

只修改 `apps/desktop/src/renderer/src/shaders/neuform-isolated/NeuformBatchEffects.tsx`（+36 行），提交 `982c4cb`：

1. 为 `EffectDefinition` 增加 `pointerBridge` 开关，仅 `matrixField` 启用，不影响其它 ThreeUI 背景。
2. 在宿主窗口用 `capture + passive` 监听 `pointermove`，把页面坐标换算成 iframe 视口内的 CSS 像素坐标（兼容窗口缩放），通过 `postMessage({ type: "threeui-pointer" })` 转发。
3. 在 `matrixField.patch()` 里给原始页面注入一段很小的消息监听，按原页面同样的坐标系更新 `mouseX = data.x`、`mouseY = canvas.clientHeight - data.y`、`lastMouseMove = Date.now()`。

没有改动 `matrix-field.html` 原始文件、着色器、光束方向、衰减节拍和 `pointer-events`，界面仍可正常点击。

## 验收结果

| 项目 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm run test:shared` | 16 / 16 通过 |
| `npm run test:core` | 140 / 140 通过 |
| `npm run test:momo` | 11 / 11 通过 |
| 本地构建 Electron + CDP 实测 | iframe 画布 1087×684；`mouseX/mouseY` 随指针更新；单次移动 `currentMouseActive` 上升，连续移动达 0.996～0.999，静止 1.2s 衰减到 0.002；截图可见三束光上的抖动电弧 |
| 重新打包 | `release/out/StudyMate-0.6.43-setup.exe`，293,262,670 B，SHA-256 `06A5C4EA0C64DEE751304C55CBE9B5855C8764F546DE6B3741D3DA97F22DF3A9` |
| 已安装版实测 | 静默安装 `/S` 退出码 0；从 `D:/StudyMate/resources/app.asar` 启动后画布 1087×684，连续移动 `currentMouseActive` 0.97～0.999，靠近三束光截图显示电弧；随后已按正常模式重启应用（无调试端口） |
| 真实数据 | 未迁移，`:17890/health` 仍为 schema 23，课程 48 / 会话 202 / 课件 798 / 字幕 13774 / 知识点 748 |

验收证据保存在 `work/verify/threeui-matrix/`：`probe.mjs`、`capture-live.mjs`、`probe-result.json`、`live-capture-result.json` 以及空闲/激活截图。

## 使用提示

打开应用后选择「基本」主题并把动态效果设为「完整」；鼠标在三束光附近移动时，光束会向指针靠近的方向拉出抖动的电弧吸附光，停止移动约半秒后自然熄灭。