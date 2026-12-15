# -*- coding: utf-8 -*-
"""盘点 release/video 下所有视频：时长、分辨率、帧率、大小，输出 JSON。"""
import json
import os
import re
import subprocess

FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"
ROOT = r"D:\伴学\release\video"
OUT = r"D:\伴学\release\video\out\promo7\_probe\lib.json"

TARGETS = [
    # 成片
    os.path.join(ROOT, r"out\promo6\同砚-宣传片-promo6-540p-含开场.mp4"),
    os.path.join(ROOT, r"out\promo6\同砚-宣传片-promo6-540p.mp4"),
    os.path.join(ROOT, r"out\promo7\同砚-promo7-开场-13s-1080x1920.mp4"),
    os.path.join(ROOT, r"out\flow6\同砚-学习流程演示.mp4"),
    os.path.join(ROOT, r"out\v8\master_loud.mp4"),
    os.path.join(ROOT, r"out\p3\master-v4.mp4"),
    os.path.join(ROOT, r"out\p3\master-v3.mp4"),
    os.path.join(ROOT, r"out\promo5\picture.mp4"),
    os.path.join(ROOT, r"交付-流程片素材包\01-粗剪结构版-v8.mp4"),
]

DIRS = [
    os.path.join(ROOT, r"交付-流程片素材包\原始take"),
    os.path.join(ROOT, r"交付-流程片素材包\片段"),
]


def probe(path):
    p = subprocess.run([FF, "-hide_banner", "-i", path], capture_output=True, text=True,
                       errors="ignore")
    txt = p.stderr
    d = re.search(r"Duration: (\d+):(\d+):([\d.]+)", txt)
    sec = None
    if d:
        sec = int(d.group(1)) * 3600 + int(d.group(2)) * 60 + float(d.group(3))
    v = re.search(r"Video:.*?(\d{2,4})x(\d{2,4})", txt)
    f = re.search(r"(\d+(?:\.\d+)?) fps", txt)
    a = "Audio:" in txt
    return {
        "dur": round(sec, 2) if sec else None,
        "res": f"{v.group(1)}x{v.group(2)}" if v else "",
        "fps": f.group(1) if f else "",
        "audio": a,
        "mb": round(os.path.getsize(path) / 1048576, 2),
    }


rows = []
seen = set()
for t in TARGETS:
    if os.path.exists(t):
        rows.append(dict(name=os.path.basename(t), dir=os.path.dirname(t), tag="成片", **probe(t)))
        seen.add(os.path.abspath(t))

for d in DIRS:
    for n in sorted(os.listdir(d)):
        if os.path.splitext(n)[1].lower() not in (".mp4", ".mkv", ".mov"):
            continue
        p = os.path.join(d, n)
        if os.path.abspath(p) in seen:
            continue
        rows.append(dict(name=n, dir=d, tag="素材", **probe(p)))

with open(OUT, "w", encoding="utf-8") as fp:
    json.dump(rows, fp, ensure_ascii=False, indent=1)
print(f"{len(rows)} 条 → {OUT}")