# -*- coding: utf-8 -*-
"""开场海报位：墨底 + 海报卡 + 右侧版本/许可栏，替代 v7 的模糊铺底。"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1920, 1080
INK = (16, 20, 17)
PAPER = (246, 240, 228)
SAGE = (126, 148, 132)
ACCENT = (150, 74, 42)
SERIF = r"C:/Windows/Fonts/NotoSerifSC-VF.ttf"
SANS = r"C:/Windows/Fonts/NotoSansSC-VF.ttf"
LATIN = r"C:/Windows/Fonts/bahnschrift.ttf"
MONO = r"C:/Windows/Fonts/consola.ttf"

OUT = r"D:\伴学\release\video\out\poster-full2.png"
SRC = r"D:\伴学\apps\web\site\assets\poster-01.jpg"


def f(path, size, weight=None):
    font = ImageFont.truetype(path, size)
    if weight:
        try:
            font.set_variation_by_name(weight)
        except Exception:
            pass
    return font


def tracked(d, text, font, x, y, color, track):
    for ch in text:
        d.text((x, y), ch, font=font, fill=color)
        x += font.getlength(ch) + track


c = Image.new("RGB", (W, H), INK)
d = ImageDraw.Draw(c)

# 海报：高 900
ph = 900
pw = int(ph * 1200 / 1800)
px, py = 196, 92
pim = Image.open(SRC).convert("RGB").resize((pw, ph), Image.LANCZOS)
# 阴影
sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
ImageDraw.Draw(sh).rounded_rectangle([px - 18, py - 10, px + pw + 18, py + ph + 30],
                                    radius=10, fill=(0, 0, 0, 150))
c.paste(Image.alpha_composite(c.convert("RGBA"), sh.filter(ImageFilter.GaussianBlur(26)).point(lambda v: v)
                              ).convert("RGB"), (0, 0))
c.paste(pim, (px, py))
d.rectangle([px - 1, py - 1, px + pw, py + ph], outline=(246, 240, 228))

# 右侧品牌与规格
x0 = 940
d.text((x0, 168), "同砚", font=f(SERIF, 116, "Black"), fill=PAPER)
tracked(d, "S T U D Y   M A T E", f(LATIN, 22), x0 + 4, 320, SAGE, 4)
d.rectangle([x0 + 4, 372, x0 + 4 + 76, 372 + 3], fill=ACCENT)

rows = [("版本", "v0.6.42"), ("平台", "Windows x64"),
        ("许可", "MIT · 全部开源"), ("运行", "全本地，不上传课件")]
y = 436
for k, v in rows:
    d.line([x0 + 4, y - 20, x0 + 700, y - 20], fill=(58, 68, 60), width=1)
    tracked(d, k, f(SANS, 19), x0 + 4, y, SAGE, 5)
    d.text((x0 + 150, y - 5), v, font=f(SANS, 30), fill=PAPER)
    y += 116

d.line([x0 + 4, 936, x0 + 700, 936], fill=(58, 68, 60), width=1)
d.text((x0 + 4, 954), "把一节课沉淀成知识点，再用四轮复习把它们记住。",
       font=f(SANS, 26), fill=(214, 208, 196))
tracked(d, "github.com/niuniuxx103/StudyMate", f(MONO, 20), x0 + 4, 1000, SAGE, 0.5)

c.save(OUT)
print(OUT, c.size)
