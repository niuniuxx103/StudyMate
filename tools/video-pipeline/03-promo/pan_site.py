# -*- coding: utf-8 -*-
"""把展示站整页长图做成 1920x1080 的纵向缓移镜头（60fps），给流程片 v6 用。"""
import subprocess, sys
from PIL import Image

TALL = r"D:\伴学\release\video\out\site-tall3.png"
OUT = r"D:\伴学\release\video\out\site-pan.mp4"
W, H, FPS = 1920, 1080, 60
DUR = 10.3
HOLD1, PAN_END = 2.4, 7.6
Y_MAX = 1560


def ease(p):
    return 4 * p * p * p if p < 0.5 else 1 - pow(-2 * p + 2, 3) / 2


src = Image.open(TALL).convert("RGB")
print("tall", src.size)
n = int(DUR * FPS)
p = subprocess.Popen([
    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H), "-r", str(FPS), "-i", "-",
    "-an", "-c:v", "libx264", "-crf", "17", "-preset", "medium",
    "-pix_fmt", "yuv420p", "-g", "120", OUT], stdin=subprocess.PIPE)

for i in range(n):
    t = i / FPS
    if t <= HOLD1:
        y = 0
    elif t <= PAN_END:
        y = int(round(Y_MAX * ease((t - HOLD1) / (PAN_END - HOLD1))))
    else:
        y = Y_MAX
    y = max(0, min(src.height - H, y))
    p.stdin.write(src.crop((0, y, W, y + H)).tobytes())
p.stdin.close()
p.wait()
print("done", n, "frames ->", OUT)
