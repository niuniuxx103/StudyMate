# 本地配音环境（Kokoro-82M-v1.1-zh）

2026-12-14 搭建。完全离线，不联网、不要密钥、不依赖平台授权。

## 位置

| 项 | 路径 |
|---|---|
| Python 环境 | `D:\伴学\tools\tts\venv`（Python 3.12，torch 2.15 CPU 版） |
| 模型权重 | `D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh`（363 MB，含 103 个音色） |
| 调用脚本 | `D:\伴学\tools\tts\tts.py` |
| 输出 | `D:\伴学\tools\tts\out` |

## 许可

Kokoro-82M 权重 Apache-2.0，可商用。v1.1-zh 是官方中文分支，用 100 小时专业中文录音训练。

## 为什么选 v1.1-zh 而不是 v1.0

v1.0 的中文音色（zf_xiaobei 等 8 个）每个只训练了几分钟到几十分钟，官方自评等级 D，带川普味。v1.1-zh 有 103 个音色（45 男 55 女 + 3 英文），中文朗读质量高一个档。

## 用法

```python
import sys; sys.path.insert(0, r'D:\伴学\tools\tts')
import tts
tts.load()                                    # 加载模型（约 1.1 s）
tts.speak('这一页为什么用双向广搜？', 'zm_010', 1.0, r'D:\out\01.wav')
```

`speak()` 返回 `(path, 时长秒)`，尾部自动补 0.22 s 静音，防止剪辑时切掉字尾。

## 实测性能

CPU（无 CUDA 依赖）上，6 秒中文音频约 1.5–2 秒生成，实时率约 0.25。46 条配音预计 3–5 分钟出完。

## 已处理的三个坑

1. **英文词会被整段吞掉。** misaki 的 `en_callable` 为 None 时，英文片段直接丢弃，`StudyMate`、`PPT` 会消失。装 espeak 回退也不行：espeak 是 C 库，处理不了 `D:\伴学` 这种中文路径（报 `Illegal byte sequence`），且 `espeakng-loader` 的 pip 包缺 `phontab`/`phondata`，语言列表为空。解决办法是**在文本层把英文转成中文读音**（`normalize()`），常用词走词表，未登录词按字母逐个拼读。
2. **`torch` 装不上不是网络问题。** 当时会话权限被收窄成受限沙箱，`D:\伴学` 写不进去，pip 每次解包阶段静默卡死（缓存停在 131 MB 不动）。恢复完全访问后一次装成。
3. **CUDA 版 torch 从官方源拉不动。** 卡在 96 MB 十分钟无增长。Kokoro 只有 82M 参数，CPU 完全够，用清华源的 CPU 版即可，不必为它上显卡。

## 发音词表

`tts.py` 里的 `WORDS` 与 `LETTER` 决定英文怎么读。片子里会出现的词：StudyMate→斯达迪美特、BFS→必艾弗艾斯、docx→道克斯、pptx→批批提艾克斯、DeepSeek→迪普西克、Windows→温豆斯。要改读音就改这张表。

## CosyVoice2 的情况

模型（`iic/CosyVoice2-0.5B`，Apache-2.0）本身没问题，但**在 Windows 上装不起来**：它依赖 `pynini` 与 `WeTextProcessing`，这两个只有 Linux 的 conda/pip 预编译包，Windows 要自己编。官方只支持 Linux。

要跑它只有两条路：WSL/云主机（Linux），或 conda-forge 装 pynini 再赌其余依赖。8 GB 显存跑 0.5B 是够的，但要配 CUDA 版 torch，而这块 RTX 5070 属于 sm_120，必须 cu128 以上。

结论：Kokoro 已经能干活，CosyVoice2 留作后续如果 Kokoro 质量不够时的升级项。

## 已避开的许可陷阱

- F5-TTS：权重 CC-BY-NC，**不能商用**，未采用。
- 各类"某主播音色克隆"：音色本身无授权，未采用。