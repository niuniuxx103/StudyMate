# 第三方组件与模型

本仓库代码以 MIT 许可发布。**发布包**（安装版 / 便携版）中额外分发了以下第三方运行时与模型，它们遵循各自的许可，与本项目许可相互独立。

## 随安装包分发

| 组件 | 用途 | 许可 |
|---|---|---|
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | 离线语音识别运行时（`resources/asr/bin`） | Apache-2.0 |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | 模型推理后端 | MIT |
| SenseVoice 模型（int8） | 中文语音识别声学模型（`resources/asr/model`） | 以模型发布页（FunAudioLLM / SenseVoice 仓库）声明为准 |

发布包内的 `resources/asr/NOTICE.txt` 是上述组件的许可原文与出处，随包保留，请勿删除。

## 构建期依赖（不入库，由 npm 安装）

Electron、React、react-router、TypeScript、Vite、three.js、sharp（图像处理）、docx 与 pptxgenjs（笔记与课件文档生成）、ws（WebSocket）、electron-builder、puppeteer-core 等，均为 MIT / Apache-2.0 / BSD 系许可。数据库直接用 Node 内置的 `node:sqlite`，不引入第三方 SQLite 绑定。具体版本与许可见 `package-lock.json` 与各包 `LICENSE`。

## 形象与美术资源

`apps/desktop/resources/brand` 下的墨墨（MoMo）形象、皮肤分层、GLB 模型与 `docs/assets` 下的截图，版权归本项目作者所有，随 MIT 许可一并提供，可自由使用；如需在其它项目中使用墨墨形象，注明出处即可。

## 与哔哩哔哩的关系

本项目是第三方工具，与哔哩哔哩无隶属或合作关系。它只读取你自己账号在客户端/网页上可见的内容，用于个人学习记录，不做视频下载与二次分发。使用时请遵守所在平台的服务条款。
