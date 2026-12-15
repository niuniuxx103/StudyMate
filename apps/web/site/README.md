# 同砚 · StudyMate 主站（静态页）

纯静态页面：`index.html` + `styles/`（4 个 CSS）+ `assets/`（`site.js`、`mark.svg`、`workbench.jpg`、`og-cover.png`），没有后端，也不请求任何第三方资源。
除工作台截图与分享图外，画面、图表、海报都由 CSS/SVG/Canvas 绘制。

## 部署

整站随 `npm run build -w @cc/web` 一起产出：Vite 先出 `dist/app/`（工作台），再由 `tools/bundle-site.mjs` 把本目录复制到 `dist/` 根。
不要单独把这个目录丢到托管上——首页的「在线预览」指向 `./app/`，需要工作台产物同域。

```bash
npm run build -w @cc/web
cd apps/web/dist && python3 -m http.server 8080
```

## 内容结构

| 区块 | 锚点 | 说明 |
| --- | --- | --- |
| 首屏 | `#top` | WebGL 墨流 + CSS 3D 课件/知识点/纸页 |
| 问题 | `#problem` | 滚动叙事：一维的流 → 打上坐标 |
| 工作台 | `#workbench` | 真实工作台截图（月夜主题）+ 四个切面说明 |
| 三处不同 | `#difference` | 可回溯、图片保真、有状态的复习 |
| 五步流程 | `#pipeline` | 抓帧 → 字幕 → 知识点 → 组卷 → 复习 |
| 成果物 | `#artifacts` | 米纸区：知识点、课件、笔记、四轮计划 |
| 四轮复习 | `#review` | D+1 / 3 / 7 / 15 |
| 边界 | `#limits` | 只做什么、明确不做什么、已知限制 |
| 数据与隐私 | `#privacy` | 留在本机 / 会离开本机的 / 可以拒绝 |
| 下载 | `#download` | 三件产物直链 + SHA256 + 校验命令 + 运行要求 |
| 开始 | `#start` | 在线预览与下载入口 |

## 需要联网的地方

1. 页面自身不请求任何外部资源，字体按系统栈回落到思源宋体 / 宋体 / 雅黑。
2. 「下载」与「GitHub」按钮指向 `github.com/niuniuxx103/StudyMate`，点击时才发请求。

## 关于数据

页面里的课程名、时间码、知识点都是示意内容，不含课程库、密钥、日志或个人路径。
`assets/workbench.jpg` 截自 Web 工作台（样本数据），不含本机路径与个人信息；`assets/og-cover.png` 是 1200×630 分享图。
