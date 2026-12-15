# StudyMate 演示片 · 本地录制与剪辑工具链

这套东西把「一集产品演示片」拆成两段：**拍**（OBS 整屏 2560×1600 原始录制，脚本摆位、脚本开停）和 **剪**（ffmpeg + PIL 的镜头清单驱动剪辑，不用剪映也不用手拖时间轴）。两条成片——流程演示片 v7（5:02）、宣传片 v4（1:20）——都是它跑的。

## 0. 环境前提

| 项 | 要求 | 备注 |
|---|---|---|
| 系统 | Windows 10/11 | 脚本用 PowerShell 7 + Win32 P/Invoke 摆窗口 |
| 显示器 | 2560×1600、缩放 175% **保持不变** | 改缩放会让所有 crop 坐标失效 |
| ffmpeg | 在 PATH 里，带 libx264 / gblur / loudnorm | `ffmpeg -version` 能跑即可 |
| Python | 3.10+，装 `numpy` `Pillow` | 只用来算音高、拼帧、生成静帧 |
| OBS | 30.x + obs-websocket 5.x（端口 4455） | 录制输出 2560×1600 / 60fps / mkv 或 mp4 |
| 字体 | `msyh.ttc` `msyhbd.ttc` `NotoSerifSC-VF.ttf` `NotoSansSC-VF.ttf` `bahnschrift.ttf` `consola.ttf` | 静帧与标签用，路径写死在脚本里 |

录之前先设一次密码（**脚本里不再硬编码**）：

```powershell
$env:OBS_WSS_PWD = '你在 OBS→工具→WebSocket 服务器设置 里看到的密码'
```

## 1. 目录

```
video-pipeline/
├─ film.ps1                 # 流程片一键：build 分段 → 拼装 → 叠音效 → 成片
├─ promo.ps1                # 宣传片一键：逐帧渲染 → 母版 → 压缩交付版
├─ 01-record/               # 拍
│  ├─ 录制准备.ps1           # 一次跑完：关内容保护、开 OBS、清临时目录
│  ├─ 录制模式-StudyMate.ps1  # CC_DISABLE_CONTENT_PROTECTION=1 启动应用（否则录出来是黑屏）
│  ├─ obs-remote.ps1         # start / stop / status（走 WebSocket）
│  ├─ obs-query.ps1          # 任意 OBS 请求，调试用
│  ├─ 开拍.ps1               # 摆 16:9 取景框 → 最小化 OBS → 开录（可 -Seconds 30 定时停）
│  ├─ 重录-摆位.ps1          # 另一套更严的摆位（带裁切表），配合 build_films.py
│  ├─ capture-app.ps1        # 等目标窗口出现再录 N 秒，适合「点开某个浮窗」这种瞬时镜头
│  └─ takes/                 # Win32 注入工具集 + 按镜头写的点击脚本（G01 = 首启与设置）
├─ 02-film/                  # 剪：流程片
│  ├─ build_v7.py            # 核心：镜头清单 → 分段 mp4/wav → 拼装 → 成片
│  ├─ mix_v7.py              # 音效层：3 处纸页声，amix 进成片
│  ├─ mk_poster2.py          # 开场静帧（墨底 + 海报卡 + 规格栏）
│  ├─ theme_shot.py          # 三主题对照镜头（三张真截图逐个落位）
│  ├─ shots7.json            # 27 个镜头的清单（成片的唯一真源）
│  ├─ marks7.json            # 每个镜头的落点秒数，供音效对齐用
│  ├─ audio/fixwav.py        # 修 RIFF 头（AI 配音的 float32 wav 常被 ffmpeg 判为 Invalid data）
│  └─ qc/qc_grid.py          # 等间隔抽帧拼网格，带时间码，一眼扫全片
├─ 03-promo/                 # 剪：宣传片
│  ├─ build_promo4.py        # 七幕排版片：wav 时长驱动时间轴 + PIL 逐帧渲染
│  ├─ mix_audio.py           # 早期版本的分轨混音
│  └─ pan_site.py            # 长网页截图的平滑竖移（给「展示站」镜头用）
├─ 04-legacy/                # 前几版脚本（v3–v6 / build_films.py），留作对照
└─ 05-docs/                  # 分镜与口播稿、拍摄清单、重录清单、两份成片说明
```

素材与产物不放这里，仍住在 `D:\伴学\release\video`：
`raw\` 原始录制 · `out\take*.mp4` 精修过的动态素材 · `out\seg7\` 分段 · `audio\vo5\` 27 段旁白 · 成片在根目录。

## 2. 一分钟上手

```powershell
# ① 拍
cd D:\伴学\tools\video-pipeline\01-record
.\录制准备.ps1                     # 关内容保护 + 起 OBS
.\开拍.ps1 -Frame app              # 应用特写镜头，录完自己按 stop
.\obs-remote.ps1 stop

# ② 剪
cd ..
.\film.ps1                        # 出 01-流程片-成片-v7.mp4

# ③ 验
python .\02-film\qc\qc_grid.py 'D:\伴学\release\video\01-流程片-成片-v7.mp4' .\qc.jpg 16 380
```

## 3. 拍：为什么必须走脚本

**内容保护**：Electron 的 `setContentProtection` 会让 OBS 和截图拿到纯黑。`录制模式-StudyMate.ps1` 用环境变量 `CC_DISABLE_CONTENT_PROTECTION=1` 起进程，只对当次生效，不动安装包。要拍「资源管理器双击 exe」那种启动路径（拿不到临时变量），就用 `S2-便携版准备.ps1 -Enable` 写用户级变量，拍完 `-Disable` 删掉。

**取景框**：`开拍.ps1 -Frame app` 把主窗 `SetWindowPos` 到 `(20,91)` 尺寸 `2520×1417`，后期统一 `crop 2440:1373:30:96` 得 1920×1080 —— 相当于「16:9 取景框」，把窗口标题栏和任务栏都推到画外。这是全片不出现桌面杂物的根本原因：**取景在录制端就定死，后期只裁不缩放**。

**桌面镜头**：`-Frame desk` 把主窗 `SW_MINIMIZE`，只留桌面和桌宠，这样桌宠是真的浮在桌面上，不是贴图。

**不用手点的事项**：`capture-app.ps1 -MinArea 800000` 只认百万像素级的主窗（浮窗约 20 万像素），用来等浮窗弹出后精确录 N 秒。

## 4. 剪：清单驱动

`shots7.json` 里每个镜头一条：

```json
{ "id": "01d-note", "kind": "clip", "src": "desk", "in": 552.0,
  "crop": "1646:1010:560:400", "vo": "01d-note.wav", "pad": 0.5,
  "label": "笔记本浮窗", "text": "点开笔记本，这一节的笔记就摊在课件上…" }
```

- `kind`：`clip` 录屏裁切 / `full` 全幅截图 / `still` 静帧（poster、brand）/ `brand` 尾卡
- `crop`：源画面里取哪一块（**取景端已经定好 16:9 的话就不用再裁**，比如桌宠镜头直接 2260×1294）
- `text` 是旁白稿：`build_v7.py` 用它算「这段该多长」——`tempo = clamp(字数/4.45 ÷ 音频原长, 0.90, 1.00)`，再加上 `pad` 的呼吸时间。**先定画面内容，再写台词，长度由台词反过来定**，所以不会出现「画面已经在下一页、声音还在讲上一页」。
- `label`：左下角胶囊标签，PIL 生成 1920 全幅透明 PNG，`overlay` 在 0.4s 到结尾前 0.5s 之间开。

三种画幅处理（`video_filter()`）：

| kind | 处理 |
|---|---|
| `clip` | 原图 `scale=1728:1080` 居中，背后填一张 `gblur sigma=44` 压暗降饱和的同源放大图当底衬 —— 非 16:9 的窗口截图不会被拉变形，也不会露黑边 |
| `full` | 直接 `scale` 满幅再 `crop 1920:1080` |
| `still` | `-loop 1 -framerate 60` 静帧 + 淡入淡出 |

**三层复用**（`build_shot()`）：`seg7/<id>.mp4` 已存在且时长匹配 → 直接 copy；否则看 `seg6/` 同名旧分段能不能用 → copy；都不行才真渲。想强制重渲某个镜头：把 id 加进 `FORCE` 集合，再删掉 `seg7/<id>.mp4`。

**声音**（`audio_chain()`）：每段旁白先用自相关算基频中位数，`asetrate` 把音高拉到 116Hz（±1.9 个半音内），再用 `atempo` 把时长补回来，然后 `loudnorm I=-17 LRA=9 TP=-2`，最后 `atrim` 到镜头时长。**这一层是为了让 26 段不同来源的配音听起来像同一个人在同一间屋子录的。**

`mix_v7.py` 只加 3 处 0.3s 纸页擦过（`02-lib` / `07-map` / `18a-site` 落点前 0.14s，音量 0.055，`normalize=0` 直叠 + `alimiter`）。**别加底噪床**：v5 那层 −45dB 低通噪声被用户直接听成「杂音」。

## 5. 宣传片

`build_promo4.py` 是另一套语言：不打字幕、不录屏，只把界面静帧当「证据」摆进排版。时间轴由旁白长度反推（`build_timing()`），七幕各讲一个机制，PIL 逐帧画 4805 帧（1920×1080 / 60fps / crf16 / preset slow），再由 `promo.ps1` 压成交付版。

设计语言固定四项：墨/纸两色底、铜色强调、Noto Serif SC Black 特粗标题、Bahnschrift 宽字距英文小标 + Consolas 等宽数字；动效只有四种（从下 12px 升起、水平擦入、数字滚动、2px 线展开）；全片叠 2% 颗粒 + 12% 暗角。

## 6. 踩过的坑（都是实测，别再踩）

1. **`python x.py | Select-Object -First 20` 会杀掉 python**（SIGPIPE）。管道提前关闭 → 中间产物停在旧版本 → 后面拼装把旧画面封进成片，表现为「改了却看不到」。一律 `> log.txt 2>&1` 再看日志。
2. **`build_shot` 的复用优先级高于你的修改**。删了 `seg7/x.mp4` 它还会从 `seg6/` 拷回旧画面 —— 必须同时进 `FORCE`。
3. **`zoompan` 对长图 = 整图压缩**，不是取窗。要「平滑移过一张长网页」得用 PIL 逐帧 crop（`pan_site.py`）。
4. **本机 `ffprobe` 对部分 wav 报 `Invalid data found`**。改用 `ffmpeg -i` 抓 `Duration`，或 Python `wave` 直接读。
5. **AI 配音（分轨 WAV / float32）要先规范**：`ffmpeg -ac 1 -ar 44100 -c:a pcm_s16le`，或用 `audio/fixwav.py` 补 RIFF 头。
6. **`audio_to_audio_plus` 传两个参考 URL 必失败**，一个才稳；换音色等于换人，宁可同参考多跑几段。
7. **PowerShell 没有 `<<'PY'` heredoc**。多行 Python 写文件跑，不要 `python -c` 拼长串。
8. **无头浏览器截图要 `--virtual-time-budget`** + 注入关动画，否则抓到过渡残帧。
9. **别在录制里做手持式推拉/裁切**。窗口截图本身没有运动，任何后期推拉都会被看成「画面在晃」——用户原话。
10. **音效宁少勿多**。一集里同款音效 ≤ 3 处，且音量压到几乎听不出层次，否则「音效太杂」比没有音效更糟。

## 7. 自检流程（每轮改完都跑）

1. `qc/qc_grid.py <成片> out.jpg 16 380` —— 扫全片有没有黑场、重复帧、桌面/任务栏/FPS 条混入。
2. 单帧细看：`ffmpeg -ss <t> -i <成片> -frames:v 1 out\chk.png`，重点看裁切边缘（左右有没有切到按钮或宠物）。
3. 音高/响度：`python qc/f0_audit.py`（基线 116Hz）、`qc/vo_audit.py`（静音占比、语音 RMS 中位、峰值）。
4. 时长：`ffmpeg -i` 抓 `Duration`，对照 `marks7.json` 的落点。
