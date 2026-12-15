# 参与开发

这是一个个人项目，但欢迎 Issue 与 PR。为了让改动好审，有几条约定值得先看。

## 环境

- Node ≥ 22.5，Windows 10 1809+ / 11 x64（桌面端只支持 Windows）
- `npm install` 后：`npm run dev:core` 起本机服务，`npm run dev:desktop` 起桌面端
- `npm run test:core` 跑 core 单元测试；`npm run build:web` 打包 Web 工作台；`npm run typecheck` 做类型检查；`npm run package:win` 出安装包
- 推 PR 前请本地跑通 `test:core` + `build:web` + `typecheck`，CI 会跑同样三步

## 改代码前

先读 [docs/INDEX.md](docs/INDEX.md) 里与你改动相关的规格文档。这个项目的功能几乎都有"为什么这样做、代价是什么"的记录，绕开它改容易踩回旧坑。

## 分层纪律（最重要的三条）

1. **渲染层不碰文件系统、数据库和网络**，一律走 `window.cc.*`
2. **主进程不解析业务语义、不直接写 SQLite**；SQLite 唯一写入者是 `services/core`
3. **方法名、事件名、端口、配对码只从 `packages/shared` 取**，不要在别处写字面量

破坏这三条的 PR 会被要求重写，即使功能是对的。

## 提交

- 一个 PR 一件事，标题写清楚改了什么用户可见行为
- 涉及数据库的改动必须新增幂等迁移并升 `user_version`
- 涉及采集、鉴权、密钥、日志路径的改动，请在描述里写明对隐私边界的影响
- 不要提交 `work/`、`release/`、任何 `*.db`、`llm.json`、日志与截图原件（`.gitignore` 已覆盖，注意 `git add -f` 别手滑）

## 不要做的事

- 不要加入"下载视频 / 二次分发 / 自动答题 / 代刷课"类能力
- 不要把 Python 旁挂服务加回来（早期方案，已废弃）
- 不要为了通过界面测试而放宽鉴权（回环 token、扩展配对码、Origin 校验）

## 报告问题

- 功能缺陷用 Issue，附版本号、复现步骤、期望与实际
- 安全问题走 [SECURITY.md](SECURITY.md) 的私密渠道，不要开公开 Issue
