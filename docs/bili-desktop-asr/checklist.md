# 方案 C：无字幕视频 ASR — 验证清单

> 勾选依据为本次真实执行结果；未执行的项保持未勾选，不写推测结论。

## [x] Core 接收 ASR 并调度 p2

- 隔离 core（端口 17891、临时数据目录）以 desktop 角色开启会话后上报 2 段 `source='asr'`。
- 日志：`字幕入库 {"inserted":2,"total":2,"source":"asr","note":"desktop-asr"}`；`p2.status().subtitle.segments=2`。

## [x] 模型首次下载与解压

- 清空临时 userData，`ensureAsrModel` 实际下载 CLI tar.bz2 + `model.int8.onnx` + `tokens.txt`。
- 系统 `tar.exe -xjf` 解压成功，递归找到 `sherpa-onnx-offline.exe`，最终 `state='ready'`、`source='userData'`。

## [x] 中文路径兼容

- 直接用 `D:\伴学\...` 调用 `sherpa-onnx-offline` 失败（ANSI 路径解析）。
- 模型/tokens/WAV 暂存到 `C:\Users\Public\XuewaASR\runtime`（纯 ASCII）后成功，识别正常。
- 代码已按该策略实现（`runtimeFor`：硬链接优先，跨盘回退复制）。

## [x] 隐藏窗口回环采集

- Electron 32 下 `getUserMedia({mandatory:{chromeMediaSource:'desktop'}})` 会崩渲染进程（exitCode 3）。
- 改为 `getDisplayMedia` + `setDisplayMediaRequestHandler({audio:'loopback'})` 后成功：`[ready] {"ok":true}`。
- 播放 5 s 测试音频，收到 1 包 86,016 帧（5.38 s），RMS 0.047、峰值 0.535。

## [x] 转写与文本解析

- 对采集到的 PCM 写 WAV → sherpa-onnx 识别耗时 1,073 ms。
- `parseSherpaOutput` 输出 `早上九点至下午五点`，与音频内容一致。

## [x] 构建与纯函数测试

- `npm run build` 通过；`out/renderer/asr.html` 生成。
- `node tools/asr/asr-audio.test.cjs` 8 项全通过（WAV 头、RMS、切句、JSON/噪声解析）。

## [x] 打包（不含模型）

- 产物 `release/out/学蛙-0.4.2-setup.exe`，115.4 MB（0.4.1 同为 115.4 MB）。
- `win-unpacked/resources/asr` 不存在；asar 内 `out/renderer/asr.html` 与 `asr-*.js` 存在；`package.json` 版本 0.4.2。

## [ ] B 站客户端手测

- 本机当前未打开 B 站客户端窗口，无法在本次会话内完成「客户端播放无字幕课程 → 课程页转写 → 知识点」的真实链路。
- 已交付 5 步手测清单，待用户在安装 0.4.2 后执行。

## [ ] 锁屏

- 保持此前结论：未验证，不写入「已验证」。本次未改锁屏逻辑。
