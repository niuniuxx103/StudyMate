# -*- coding: utf-8 -*-
"""把本轮补录的 8 条素材归拢成交付包：转封装 mp4、抽帧做 QC 总览、写说明。"""
import json
import os
import shutil
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

RAW = r"D:\伴学\release\video\raw\retake2"
OUT = r"D:\伴学\release\video\交付-补录6画面"
TAKES = os.path.join(OUT, "原始take")
QC = os.path.join(OUT, "QC")

SHOTS = [
    ("N1-点时间码.mkv", "镜14+16 · 点来源时间码跳回那一页", "应用内点「53:48」→ 系统浏览器打开 → 切回对话"),
    ("N2-播放器停在538.mkv", "镜15 · 浏览器停在 53:48 那一页", "播放器全屏的白板画面，底部有黑边，后期可放大裁掉"),
    ("N3-课程资料未覆盖.mkv", "镜 · 问一句课上没讲的", "答案首句即「课程资料未覆盖这一点」，下接「以下是通用知识」"),
    ("N4-说不会就停.mkv", "镜 · 说「我不会」之后追问停下", "用户说不会 → 助手「本轮收尾」→ 底部「问完了 · 收个尾」"),
    ("N5-半张废图扔掉.mkv", "镜 · 半张废图被扔掉", "只截到白板下半 → 「已识别 3 字」→ 点 × 拿掉"),
    ("N6-桌宠在角上.mkv", "镜 · 桌宠在空白角看一眼", "桌宠停在右下空白处，6 秒待机"),
    ("N7-Windows版本窗口.mkv", "镜 · Windows 版本窗口", "winver：Windows 11 / 版本 26H2（26300.9974）"),
    ("N8-安装包被系统拦住.mkv", "镜 · 安装包被系统拦一下", "SmartScreen「Windows 已保护你的电脑」+ 不运行"),
]

# 建议入片区间（秒）：只保留动作段，掐掉准备与收尾
CUTS = {
    "N1-点时间码.mkv": [[0.0, 5.0], [13.5, 16.9]],
    "N2-播放器停在538.mkv": [[0.5, 7.0]],
    "N3-课程资料未覆盖.mkv": [[18.0, 30.0]],
    "N4-说不会就停.mkv": [[0.5, 6.8]],
    "N5-半张废图扔掉.mkv": [[0.5, 7.0]],
    "N6-桌宠在角上.mkv": [[0.5, 7.8]],
    "N7-Windows版本窗口.mkv": [[0.3, 6.8]],
    "N8-安装包被系统拦住.mkv": [[0.3, 6.8]],
}


def run(cmd):
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if p.returncode != 0:
        print("FFMPEG FAIL:", " ".join(cmd)[:200])
        print(p.stdout.decode("utf-8", "ignore")[-1500:])
    return p.returncode == 0


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-show_entries", "stream=width,height,r_frame_rate", "-of", "json", path],
        stdout=subprocess.PIPE).stdout.decode("utf-8", "ignore")
    d = json.loads(out)
    st = d["streams"][0]
    return float(d["format"]["duration"]), st["width"], st["height"]


def grab(path, t, dest, w=480):
    run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{t:.2f}", "-i", path,
         "-frames:v", "1", "-vf", f"scale={w}:-2", dest])


def main():
    for sub in (TAKES, QC):
        os.makedirs(sub, exist_ok=True)

    # 1) 转封装成 mp4（h264 直接 copy，不重编码）
    for name, _, _ in SHOTS:
        src = os.path.join(RAW, name)
        dst = os.path.join(TAKES, name.replace(".mkv", ".mp4"))
        if not os.path.exists(dst):
            run(["ffmpeg", "-y", "-loglevel", "error", "-i", src,
                 "-c", "copy", "-movflags", "+faststart", dst])

    # 2) QC 总览：每条 3 帧
    rows = []
    for name, title, note in SHOTS:
        path = os.path.join(RAW, name)
        dur, w, h = probe(path)
        frames = []
        for frac in (0.15, 0.5, 0.85):
            dest = os.path.join(QC, f"{os.path.splitext(name)[0]}_{int(frac*100)}.jpg")
            grab(path, dur * frac, dest)
            if os.path.exists(dest):
                frames.append(Image.open(dest).convert("RGB"))
        rows.append((name, title, dur, w, h, frames))

    pad = 12
    cw, ch = 480, 270
    label_h = 46
    W = pad + (cw + pad) * 3
    H = sum(label_h + ch + pad for _ in rows) + pad
    sheet = Image.new("RGB", (W, H), (16, 20, 18))
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 17)
    except Exception:
        font = ImageFont.load_default()

    y = pad
    for name, title, dur, w, h, frames in rows:
        d.text((pad, y + 4), f"{name}   {dur:.1f}s  {w}x{h}   {title}", fill=(200, 235, 220), font=font)
        for i, img in enumerate(frames[:3]):
            sheet.paste(img, (pad + i * (cw + pad), y + label_h))
        y += label_h + ch + pad

    sheet.save(os.path.join(OUT, "QC-总览.jpg"), quality=88)

    # 3) 说明
    lines = ["# 补录：6 个画面（8 条素材）", ""]
    lines.append("全部 1920x1080 / 60fps / h264，`原始take\\` 里是可直接拖进剪辑软件的 mp4。")
    lines.append("")
    lines.append("| 素材 | 对应画面 | 时长 | 建议入片区间 | 说明 |")
    lines.append("| --- | --- | --- | --- | --- |")
    for name, title, note in SHOTS:
        dur, _, _ = probe(os.path.join(RAW, name))
        segs = CUTS.get(name, [])
        seg_text = " + ".join(f"{a:.1f}–{b:.1f}s" for a, b in segs) if segs else "整条"
        lines.append(f"| {name} | {title} | {dur:.1f}s | {seg_text} | {note} |")
    lines.append("")
    lines.append("## 剪辑要点")
    lines.append("")
    lines.append("- **N1** 6–13 秒那段是浏览器，带标签栏和地址栏，**不要用**；只用 0–5s（点时间码）与 13.5s 后（切回对话）。完整的「停在 53:48 那一页」用 N2。")
    lines.append("- **N2** 画面底部有约 120px 黑边、顶部约 25px 黑条，放大 1.12 倍居中裁掉即可；白板内容在画面中部，不会伤到。")
    lines.append("- **N3** 前 18 秒是打字与等待，剪掉；18 秒后答案已经出来，首句就是「课程资料未覆盖这一点」。")
    lines.append("- **N4** 静态镜头，「问完了 · 收个尾」在画面左下，配旁白时留够 5 秒。")
    lines.append("- **N5** 0.5–4 秒是「已识别 3 字」，5 秒后附件被拿掉，卡点可以放在 4.5 秒。")
    lines.append("- **N6** 桌宠是待机微动，没有大动作，适合做背景层。")
    lines.append("- **N7** winver 浮在应用之上，不是应用内的关于页，旁白别念成「设置里能看到」。")
    lines.append("- **N8** SmartScreen 紫底是系统强调色，不是调色错误；「不运行」按钮要保留，别裁掉。")
    lines.append("")
    lines.append("## 目录")
    lines.append("")
    lines.append("- `原始take\\` 8 条 mp4（h264 直拷，无损）")
    lines.append("- `QC-总览.jpg` 每条 3 帧（15% / 50% / 85% 位置）")
    lines.append("- `补录说明.md` 本文件")
    lines.append("")

    with open(os.path.join(OUT, "补录说明.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines))

    total = sum(os.path.getsize(os.path.join(TAKES, f)) for f in os.listdir(TAKES))
    print("done", round(total / 1024 / 1024, 1), "MB")


if __name__ == "__main__":
    main()