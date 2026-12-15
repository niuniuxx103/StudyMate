# -*- coding: utf-8 -*-
"""三套主题对照镜头：真实截图三张，逐个落位。输出 1920x1080/60fps。"""
import subprocess
from PIL import Image, ImageDraw, ImageFont

OUT = r"D:\伴学\release\video\out\theme-shot.mp4"
SRC = [r"D:\伴学\release\video\out\theme\basic2.png",
       r"D:\伴学\release\video\out\theme\lotus2.png",
       r"D:\伴学\release\video\out\theme\moon2.png"]
CAPS = ["基本", "荷塘", "月夜"]
W, H, FPS, DUR = 1920, 1080, 60, 9.0
BG = (14, 21, 18)
INK = (241, 236, 225)
MUTE = (126, 148, 132)
SERIF = r"C:/Windows/Fonts/msyhbd.ttc"

TW, TH = 520, 347
Y = 320
XS = [120, 700, 1280]
STARTS = [0.5, 1.35, 2.2]
FADE = 0.55

tiles = [Image.open(p).convert("RGB").resize((TW, TH), Image.LANCZOS) for p in SRC]
f_cap = ImageFont.truetype(SERIF, 46)
f_head = ImageFont.truetype(SERIF, 28)

n = int(DUR * FPS)
p = subprocess.Popen([
    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, H), "-r", str(FPS), "-i", "-",
    "-an", "-c:v", "libx264", "-crf", "17", "-preset", "medium",
    "-pix_fmt", "yuv420p", "-g", "120", OUT], stdin=subprocess.PIPE)


def ease(p):
    return 1 - (1 - p) ** 3


for i in range(n):
    t = i / FPS
    c = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(c)
    d.text((120, 196), "外观 · 三套主题", font=f_head, fill=MUTE)
    for k in range(3):
        a = (t - STARTS[k]) / FADE
        if a <= 0:
            continue
        a = min(1.0, a)
        dy = int(round(18 * (1 - ease(a))))
        img = tiles[k]
        c.paste(img, (XS[k], Y + dy), Image.new("L", (TW, TH), int(a * 255)))
        d.rectangle([XS[k] - 1, Y + dy - 1, XS[k] + TW, Y + dy + TH], outline=(52, 66, 58))
        cap = CAPS[k]
        tw = d.textlength(cap, font=f_cap)
        d.text((XS[k] + (TW - tw) / 2, Y + TH + 44 + dy), cap, font=f_cap,
               fill=tuple(int(BG[j] * (1 - a) + INK[j] * a) for j in range(3)))
        d.line([XS[k] + TW / 2 - 28, Y + TH + 28 + dy, XS[k] + TW / 2 + 28, Y + TH + 28 + dy],
               fill=(150, 74, 42), width=2)
    p.stdin.write(c.tobytes())
p.stdin.close()
p.wait()
print("done", OUT)
