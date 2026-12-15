# -*- coding: utf-8 -*-
"""流程片 v8《一张桌子，一条动线》。

调用：py -3 D:\\伴学\\tools\\video-pipeline\\02-film\\build_v8.py

46 镜、305 秒、1920x1080/60。画面来自已交付的实机 take，
铺在同一张纸底上；口播用 tools/tts/out/vo；配乐 Phase Shift。
"""
from __future__ import annotations

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = r"D:\伴学"
TAKE = os.path.join(ROOT, r"release\video\交付-流程片素材包\原始take")
NEW = os.path.join(ROOT, r"release\video\交付-补录6画面\原始take")
VO = os.path.join(ROOT, r"tools\tts\out\vo")
MUSIC = os.path.join(ROOT, r"release\video\music\S1_流程片_bpm-rubato_CC-BY_ScottBuckley_PhaseShift.mp3")
OUT = os.path.join(ROOT, r"release\video\out\v8")
FINAL = os.path.join(ROOT, r"release\video\01-流程片-成片-v8.mp4")
FONT = r"C:/Windows/Fonts/NotoSansSC-VF.ttf"
PET = os.path.join(ROOT, r"apps\desktop\resources\brand\momo\avatar-q-256.png")
FPS = 60

SRC = {
    "g1a": os.path.join(TAKE, "G1a-课程列表.mkv"),
    "p3": os.path.join(TAKE, "P3-拖进度条.mkv"),
    "g2": os.path.join(TAKE, "G2-唤起与重开.mkv"),
    "g3": os.path.join(TAKE, "G3-闭环.mkv"),
    "g4": os.path.join(TAKE, "G4-课程库-应用-1080p60.mp4"),
    "g4b": os.path.join(TAKE, "G4b-知识点表-1080p60.mp4"),
    "g5a": os.path.join(TAKE, "G5a-生成资料.mkv"),
    "g5a2": os.path.join(TAKE, "G5a2-生成PPT.mkv"),
    "g6": os.path.join(TAKE, "G6-记得住.mkv"),
    "g7s": os.path.join(TAKE, "G7a-设置.mkv"),
    "g7d": os.path.join(TAKE, "G7a-设置诊断.mkv"),
    "g7b": os.path.join(TAKE, "G7b-断网.mkv"),
    "g7c": os.path.join(TAKE, "G7c-系统信息.mkv"),
    "n1": os.path.join(NEW, "N1-点时间码.mp4"),
    "n2": os.path.join(NEW, "N2-播放器停在538.mp4"),
    "n3": os.path.join(NEW, "N3-课程资料未覆盖.mp4"),
    "n4": os.path.join(NEW, "N4-说不会就停.mp4"),
    "n5": os.path.join(NEW, "N5-半张废图扔掉.mp4"),
    "n6": os.path.join(NEW, "N6-桌宠在角上.mp4"),
    "n7": os.path.join(NEW, "N7-Windows版本窗口.mp4"),
    "n8": os.path.join(NEW, "N8-安装包被系统拦住.mp4"),
}

# 每镜：时长，以及若干 (素材键, 起点, 时长)。时长之和等于镜长。
SHOTS = [
    (4.5, [("g1a", 0.2, 4.5)]),
    (5.5, [("g1a", 6.0, 5.5)]),
    (6.0, [("p3", 0.2, 6.0)]),
    (8.0, [("p3", 6.5, 8.0)]),
    (3.2, [("g2", 0.2, 3.2)]),
    (7.0, [("g2", 3.6, 7.0)]),
    (7.0, [("g7c", 0.2, 7.0)]),
    (8.0, [("g7d", 0.2, 8.0)]),
    (8.8, [("g7s", 0.2, 8.8)]),
    (3.2, [("g3", 0.1, 3.2)]),
    (7.0, [("g3", 3.4, 7.0)]),
    (7.5, [("g3", 10.5, 7.5)]),
    (7.0, [("g3", 18.2, 7.0)]),
    (7.5, [("n1", 0.0, 5.0), ("n1", 13.6, 2.5)]),
    (8.0, [("n2", 0.15, 7.2), ("g3", 25.3, 0.8)]),
    (8.0, [("n3", 12.0, 8.0)]),
    (9.8, [("n3", 20.5, 9.8)]),
    (3.2, [("g4", 0.2, 3.2)]),
    (7.0, [("g4", 3.5, 7.0)]),
    (7.0, [("g4", 10.6, 7.0)]),
    (6.8, [("g4b", 0.2, 6.8)]),
    (7.0, [("g4", 17.8, 7.0)]),
    (7.0, [("g4", 25.0, 7.0)]),
    (3.2, [("g5a", 0.3, 3.2)]),
    (8.0, [("g5a", 4.0, 8.0)]),
    (7.5, [("g5a", 12.2, 7.5)]),
    (6.8, [("n5", 0.3, 6.8)]),
    (7.0, [("g5a2", 0.3, 7.0)]),
    (7.0, [("g5a2", 8.0, 7.0)]),
    (8.5, [("g5a", 20.0, 8.5)]),
    (3.2, [("g6", 0.2, 3.2)]),
    (6.8, [("g6", 3.5, 6.8)]),
    (7.0, [("g4b", 7.2, 7.0)]),
    (7.0, [("n4", 0.3, 7.0)]),
    (7.0, [("g5a2", 16.0, 7.0)]),
    (9.0, [("g5a2", 23.2, 9.0)]),
    (3.2, [("g7b", 0.2, 3.2)]),
    (12.0, [("g7b", 3.5, 12.0)]),
    (6.0, [("g7b", 15.6, 6.0)]),
    (6.5, [("g7d", 8.2, 6.1), ("g7c", 7.4, 0.4)]),
    (8.3, [("g7s", 0.4, 8.3)]),
    (2.9, [("n6", 0.8, 2.9)]),
    (3.2, [("g4", 32.2, 3.2)]),
    (8.9, [("n7", 0.15, 7.15), ("g7c", 7.9, 1.75)]),
    (5.6, [("n8", 0.3, 5.6)]),
    (6.4, []),  # 品牌卡，单独渲染
]

LINES = [
    "一节两小时的课，你会在第几分钟卡住，然后放弃？",
    "多数人答不上来：不知道该回哪一秒，也不知道该找哪一页。",
    "真正难的从来不是听懂，是听完之后，屏幕上什么都不剩。",
    "想记笔记，只能暂停、拖回去、截图、手抄；一节课下来比上课还累，下次还得重看。",
    "同砚，就蹲在你正在播的网课旁边。",
    "它不录屏，也不让你上传视频，而是直接读哔哩哔哩客户端的窗口。",
    "先认出上课的窗口，再判断满屏，再看这帧清不清楚、像不像上一页。",
    "一秒钟看一次，两秒取一帧；不清楚或者重复了，就丢掉，还告诉你为什么丢。",
    "全部在本机跑：不用登录，课不上传，密钥只留在你这台机器上，卸载就带走。",
    "第一件事：答案能点回原片。",
    "视频停在二十七分十二秒，你问一句：这一页为什么用双向广搜？",
    "它不给一段总结，它给的是带来源编号、带时间点的一页，每个结论都能点回去。",
    "知识点编号三零二，二十分十一秒，每个结论都能点回去，一秒就到。",
    "点一下，客户端就直接跳回那一秒，画面正好停在老师写这一页的位置。",
    "它不给你「这节课讲了什么」，它给你「这个结论出自第几分、第几秒」，你自己去听。",
    "回答必须带来源编号，编号不存在会被拦下；找不到依据，它就说课程资料里没有讲到。",
    "检索全在本地做：中文切词，必艾姆二十五排序，不调向量库，全免费，预算三千二百字，单块不超过五百二十字。",
    "第二件事：原片找得回去。",
    "整门课两小时十一分，字幕全在本地，不用连网，点哪一句都能跳回那一秒。",
    "忘了在哪一节，就按时间轴一格格往回翻一遍；记得关键词，就直接全课搜一遍。",
    "知识点按课程排好，点进去就是那一段原话，加上那一帧原始画面。",
    "不用记住是哪一节课，它会顺着你现在播放的位置，自己往回找。",
    "靠近播放位置的内容会加权，越近分越高，最多加三成，问的就是刚才那段。",
    "第三件事：东西落得下来。",
    "课件不做文字识别，也不重排版：每一页就是一整张原图，按第一次出现排好。",
    "公式、手写推导、代码缩进，老师写的是什么样，你看到的就是什么样，一页不差。",
    "组卷的时候去重、去模糊、扔掉只截到半张的，剩下的每一页都是原图。",
    "四秒多钟组完，打开就是一个能一页页翻的批批提，公式和手写都在。",
    "代价是这份批批提一个字都改不了，换来的是公式不会被任何模型猜错。",
    "资料包一次给出笔记、学习计划、复习计划这三份文档；课件合集是另外一份，按原图装订。",
    "第四件事，记得住，也追得回来。",
    "复习不是导出一份文件，而是四轮：第一天、第三天、第七天、第十五天。",
    "每一轮任务都不一样：先给线索判断真假，再让你画导图，最后它来追问你。",
    "追问最多三个；你说一句不会，它就立刻收尾，把这条记成你的薄弱点。",
    "当天任务全做完才算打卡，漏了能在本月补，上一轮没完不排下一轮。",
    "答错的地方会变成导图上的薄弱节点，下一轮继续问你，这才叫有状态的复习，不是导出文件。",
    "还有两件事必须说清楚。",
    "断网也能用。字幕断了，先等十五秒，再拉官方字幕轨；实在没有，就在本机跑一个随包带的语音模型，那两百多兆，就是为这一步。",
    "提问需要联网，但只发文字上下文，不发任何一帧画面。",
    "数据目录不在安装目录下，数据库迁移到第十三版，每一步都可重放。",
    "截图只在本机做欧西阿尔，只有文字进模型；上游报文里的密钥，一律先打码，再落日志和数据库。",
    "你记笔记时，它看一眼，不打断。",
    "最后，把边界一次说清楚。",
    "只有温豆斯六十四位，只认哔哩哔哩；网页端只承载工作台，不采集、不接模型。",
    "批批提是图片版，不能改字；安装包没签名，第一次会被拦一下。",
    "它不替你看课，把听懂变短。同砚，零点六点四二，艾姆艾提开源，自备密钥，片尾见。",
]

# 段切，纸带走这一下
BANDS = [24.0, 58.0, 116.0, 154.0, 202.0, 242.0, 278.0]


def sh(args, check=True):
    p = subprocess.run(args, capture_output=True)
    if check and p.returncode != 0:
        err = p.stderr.decode("utf-8", "replace")[-2500:]
        raise RuntimeError(err)
    return p


def ff_dur(path):
    p = subprocess.run(["ffmpeg", "-hide_banner", "-i", path], capture_output=True)
    text = p.stderr.decode("utf-8", "replace")
    for line in text.splitlines():
        if "Duration:" in line:
            t = line.split("Duration:")[1].split(",")[0].strip()
            h, m, s = t.split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
    raise RuntimeError("no duration " + path)


def font(size, weight):
    f = ImageFont.truetype(FONT, size)
    f.set_variation_by_axes([weight])
    return f


def han_len(s):
    return sum(1 for ch in s if ch.strip() and ch not in "，。、；：？！「」·")


def split_two(text, limit=14):
    """按字数拆成最多两行，标点不计入。"""
    lines, buf, n = [], "", 0
    for ch in text:
        buf += ch
        if ch not in "，。、；：？！「」· \n":
            n += 1
        if n >= limit:
            lines.append(buf.strip("，、；："))
            buf, n = "", 0
            if len(lines) == 2:
                break
    if buf.strip() and len(lines) < 2:
        lines.append(buf.strip())
    return lines[:2]


def ass_time(t):
    h = int(t // 3600)
    m = int(t % 3600 // 60)
    s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def write_ass(starts, vo_durs, path):
    head = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: VO,Noto Sans SC,22,&H00EDEFF2,&H000000FF,&H0014161A,&HA014161A,0,0,0,0,100,100,0,0,3,10,0,1,96,96,120,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    rows = []
    for i, (line, st, vd) in enumerate(zip(LINES, starts, vo_durs)):
        dur = SHOTS[i][0]
        end = st + max(1.2, min(vd + 0.15, dur - 0.05))
        text = "\\N".join(split_two(line))
        rows.append(f"Dialogue: 0,{ass_time(st)},{ass_time(end)},VO,,0,0,0,,{text}")
    with open(path, "w", encoding="utf-8") as f:
        f.write(head + "\n".join(rows) + "\n")


def make_band(path):
    w, h = 4200, 1080
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 斜带 -18°，宽约 70px，纸色
    d.polygon([(0, 1080), (70, 1080), (1500, 0), (1430, 0)], fill=(242, 237, 227, 245))
    d.polygon([(1430, 0), (1444, 0), (84, 1080), (70, 1080)], fill=(180, 113, 59, 220))
    img.save(path)


def make_brand(path, dur=6.4):
    """片尾品牌：铜线扫过、字落下、桌宠在署名末端轻轻动。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pet = Image.open(PET).convert("RGBA")
    pet.thumbnail((86, 86))
    f1 = font(72, 700)
    f5 = font(22, 500)
    n = int(round(dur * FPS))
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x1080", "-r", str(FPS),
        "-i", "-", "-an", "-c:v", "libx264", "-crf", "16", "-preset", "veryfast",
        "-pix_fmt", "yuv420p", "-r", str(FPS), path,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    rng = np.random.default_rng(7)
    try:
        for i in range(n):
            t = i / FPS
            img = Image.new("RGB", (1920, 1080), (242, 237, 227))
            noise = rng.normal(0, 2.2, (1080, 1920, 1))
            base = np.asarray(img).astype(np.float32) + noise
            img = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8))
            d = ImageDraw.Draw(img)
            # 铜线从左扫到署名
            line_w = int(min(1.0, t / 1.4) * 920)
            d.rectangle([500, 470, 500 + line_w, 476], fill=(180, 113, 59))
            if t > 0.35:
                a = min(1.0, (t - 0.35) / 0.6)
                title = "同砚"
                d.text((500, 500), title, font=f1, fill=(20, 22, 26))
            if t > 1.1:
                d.text((500, 610), "v0.6.42  ·  MIT  ·  本地优先", font=f5, fill=(107, 102, 89))
                px = 1180 + int(6 * np.sin(t * 2.2))
                py = 590 + int(4 * np.sin(t * 1.4))
                img.paste(pet, (px, py), pet)
            proc.stdin.write(img.tobytes())
    finally:
        proc.stdin.close()
        proc.wait()
    if proc.returncode != 0:
        raise RuntimeError("brand encode failed")


def zoom_chain(label, key):
    """放大到正文约 20px。N2 先裁掉黑边。"""
    pre = ""
    if key == "n2":
        pre = "scale=iw*1.12:ih*1.12,crop=1920:1080,"
    return (
        f"{label}{pre}scale=2650:1491:flags=lanczos,crop=1560:820,"
        f"fps={FPS},setsar=1,setpts=PTS-STARTPTS"
    )


def encode_shot(idx, dur, segs, dst):
    if os.path.exists(dst) and abs(ff_dur(dst) - dur) < 0.08:
        return f"skip {idx:02d}"
    paper_i = len(segs)
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]
    for key, ss, ln in segs:
        cmd += ["-ss", f"{ss:.3f}", "-t", f"{ln:.3f}", "-i", SRC[key]]
    cmd += ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", f"color=c=0xF2EDE3:s=1920x1080:r={FPS}"]
    parts = []
    outs = []
    for j, (key, _ss, _ln) in enumerate(segs):
        parts.append(zoom_chain(f"[{j}:v]", key) + f"[u{j}]")
        outs.append(f"[u{j}]")
    if len(segs) == 1:
        ui = "[u0]"
    else:
        parts.append("".join(outs) + f"concat=n={len(segs)}:v=1:a=0[ui]")
        ui = "[ui]"
    parts.append(
        f"[{paper_i}:v]noise=alls=3:allf=t,vignette=PI/4:mode=forward[{paper_i}p];"
        f"[{paper_i}p]{ui}overlay=180:78:format=auto,fps={FPS},format=yuv420p[v]"
    )
    cmd += [
        "-filter_complex", ";".join(parts),
        "-map", "[v]", "-an", "-t", f"{dur:.3f}",
        "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
        "-pix_fmt", "yuv420p", "-r", str(FPS), dst,
    ]
    sh(cmd)
    return f"ok {idx:02d} {dur:.1f}s"


def concat(paths, dst):
    lst = os.path.join(OUT, "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        for p in paths:
            f.write("file '" + p.replace("\\", "/") + "'\n")
    sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", dst])


def mix(starts, dst, total):
    """旁白按镜起点铺上，Phase Shift 高通后侧链，再两遍 loudnorm。"""
    vo_path = os.path.join(OUT, "vo.wav")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
           "-f", "lavfi", "-i", f"anullsrc=r=48000:cl=mono:d={total:.3f}"]
    for i in range(46):
        cmd += ["-i", os.path.join(VO, f"VO_{i+1:02d}.wav")]
    chains = []
    labels = []
    for i, st in enumerate(starts):
        ms = int(round(st * 1000))
        chains.append(f"[{i+1}:a]aresample=48000,aformat=channel_layouts=mono,adelay={ms}|{ms},apad=whole_dur={total:.3f}[a{i}]")
        labels.append(f"[a{i}]")
    chains.append("".join(labels) + "amix=inputs=46:normalize=0:duration=first[vo]")
    cmd += ["-filter_complex", ";".join(chains), "-map", "[vo]", "-c:a", "pcm_s24le", vo_path]
    sh(cmd)

    sfx = os.path.join(OUT, "paper.wav")
    sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-t", "0.32", "-i", "anoisesrc=c=pink:r=48000:a=0.35",
        "-af", "highpass=f=500,lowpass=f=3500,afade=t=in:st=0:d=0.02,afade=t=out:st=0.08:d=0.22,volume=0.4",
        "-c:a", "pcm_s24le", sfx])
    click = os.path.join(OUT, "click.wav")
    sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-t", "0.06", "-i", "sine=f=1800:r=48000",
        "-af", "afade=t=out:st=0.01:d=0.05,volume=0.25",
        "-c:a", "pcm_s24le", click])

    music_f = f"[1:a]highpass=f=140,equalizer=f=200:t=q:w=1.1:g=-6,volume=0.16,apad=whole_dur={total:.3f}[mu]"
    duck = "[2:a]asplit=2[vo][sc];[mu][sc]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400:makeup=1[dk]"
    # 纸声 7 处，点击 3 处
    delays = []
    extra = []
    idx = 3
    for b in BANDS:
        ms = max(0, int(round((b - 0.08) * 1000)))
        delays.append(f"[{idx}:a]adelay={ms}|{ms},volume=0.22[s{idx}]")
        extra.append(f"[s{idx}]")
        idx += 1
    for t in (68.0, 160.0, 220.0):
        ms = int(round(t * 1000))
        delays.append(f"[{idx}:a]adelay={ms}|{ms},volume=0.18[s{idx}]")
        extra.append(f"[s{idx}]")
        idx += 1
    n_sfx = 7 + 3
    mix_in = "[dk][vo]" + "".join(extra) + f"amix=inputs={2+n_sfx}:normalize=0:duration=first[a]"
    pre = os.path.join(OUT, "mix_pre.wav")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
           "-f", "lavfi", "-t", f"{total:.3f}", "-i", "anullsrc=r=48000:cl=stereo",
           "-ss", "1.15", "-t", f"{total:.3f}", "-i", MUSIC,
           "-i", vo_path, "-i", sfx, "-i", sfx, "-i", sfx, "-i", sfx, "-i", sfx, "-i", sfx, "-i", sfx,
           "-i", click, "-i", click, "-i", click,
           "-filter_complex", ";".join([music_f, duck] + delays + [mix_in]),
           "-map", "[a]", "-c:a", "pcm_s16le", pre]
    sh(cmd)

    measured = sh(["ffmpeg", "-hide_banner", "-i", pre,
                   "-af", "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json",
                   "-f", "null", "-"], check=False)
    text = measured.stderr.decode("utf-8", "replace")
    import json
    blob = text[text.rfind("{"):text.rfind("}") + 1]
    m = json.loads(blob)
    af = (
        "loudnorm=I=-14:TP=-1.5:LRA=7:linear=true:"
        f"measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
        f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:"
        "print_format=summary"
    )
    sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", pre,
        "-af", af, "-ar", "48000", "-c:a", "pcm_s16le", dst])
    print("loudnorm measured", m.get("input_i"), "-> -14")


def finish(picture, mix_wav, ass, band, total):
    splits = []
    times = BANDS
    chain = "[1:v]format=rgba,split=7" + "".join(f"[b{i}]" for i in range(7))
    last = "[0:v]"
    for i, t in enumerate(times):
        out = f"[v{i}]"
        start = t - 0.08
        x = f"-1800+(t-{start:.2f})*8200"
        chain += f";{last}[b{i}]overlay=x='{x}':y=0:enable='between(t,{t-0.08:.2f},{t+0.40:.2f})'{out}"
        last = out
    ass_esc = ass.replace("\\", "/").replace(":", "\\:")
    font_esc = "C\\:/Windows/Fonts"
    chain += f";{last}subtitles='{ass_esc}':fontsdir='{font_esc}'[vout]"
    sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", picture, "-i", band, "-i", mix_wav,
        "-filter_complex", chain,
        "-map", "[vout]", "-map", "2:a",
        "-c:v", "libx264", "-crf", "16", "-preset", "fast", "-pix_fmt", "yuv420p", "-r", "60",
        "-c:a", "aac", "-b:a", "256k",
        "-movflags", "+faststart", "-t", f"{total:.3f}", FINAL])


def main():
    os.makedirs(OUT, exist_ok=True)
    assert len(SHOTS) == 46 and abs(sum(d for d, _ in SHOTS) - 305) < 0.05
    starts = []
    t = 0.0
    for d, _ in SHOTS:
        starts.append(t)
        t += d
    paths = []
    jobs = []
    brand = os.path.join(OUT, "shot_46.mp4")
    if not (os.path.exists(brand) and abs(ff_dur(brand) - 6.4) < 0.15):
        print("brand", flush=True)
        make_brand(brand, 6.4)
    else:
        print("brand skip", flush=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        for i, (dur, segs) in enumerate(SHOTS, start=1):
            dst = os.path.join(OUT, f"shot_{i:02d}.mp4")
            paths.append(dst)
            if i == 46:
                continue
            jobs.append(pool.submit(encode_shot, i, dur, segs, dst))
        for fut in as_completed(jobs):
            print(fut.result(), flush=True)
    picture = os.path.join(OUT, "picture.mp4")
    if not (os.path.exists(picture) and ff_dur(picture) > 300):
        print("concat", flush=True)
        concat(paths, picture)
    total = ff_dur(picture)
    print("picture", total)
    vo_durs = [ff_dur(os.path.join(VO, f"VO_{i:02d}.wav")) for i in range(1, 47)]
    ass = os.path.join(OUT, "vo.ass")
    write_ass(starts, vo_durs, ass)
    band = os.path.join(OUT, "band.png")
    make_band(band)
    mix_wav = os.path.join(OUT, "mix.wav")
    print("mix", flush=True)
    mix(starts, mix_wav, total)
    print("master", flush=True)
    finish(picture, mix_wav, ass, band, total)
    print("FINAL", FINAL, ff_dur(FINAL))


if __name__ == "__main__":
    main()
