# -*- coding: utf-8 -*-
"""promo7 样张 v2：三种竖屏镜头语法各一张 1080x1920。设计坐标即输出坐标，Pillow 直绘。

A 黑场大字  #0A0C0B
B 纸面卡片  #F2EDE3
C 带框录屏  #0E2A22
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1080, 1920
INK = (20, 22, 26)
PAPER = (242, 237, 227)
COPPER = (180, 113, 59)
BLACK = (10, 12, 11)
DEEP = (14, 42, 34)
SANS = "C:/Windows/Fonts/NotoSansSC-VF.ttf"
SERIF = "C:/Windows/Fonts/NotoSerifSC-VF.ttf"
OUT = Path(r"D:\伴学\release\video\out\promo7")
PROBE = OUT / "_probe"

OUT.mkdir(parents=True, exist_ok=True)


def font(px, weight, family=SERIF):
    f = ImageFont.truetype(family, px)
    f.set_variation_by_axes([weight])
    return f


def mix(a, b, t):
    return tuple(round(x * (1 - t) + y * t) for x, y in zip(a, b))


def text(d, xy, s, px, color, weight=500, family=SERIF, track=0, anchor="la"):
    if track <= 0:
        d.text(xy, s, font=font(px, weight, family), fill=color, anchor=anchor)
        return xy[0] + font(px, weight, family).getlength(s)
    x, y = xy
    f = font(px, weight, family)
    for ch in s:
        d.text((x, y), ch, font=f, fill=color, anchor=anchor)
        x += f.getlength(ch) + track
    return x - track


def timecode(d, x, y, label, color, px=26):
    """RUN 00:45 母题：小标签 + 等距数字 + 右侧刻度。"""
    text(d, (x, y + px * 0.12), "RUN", px * 0.68, color, 680, SANS, track=5)
    end = text(d, (x + px * 2.6, y), label, px, color, 640, SANS, track=5)
    d.line((end + 24, y + px * 0.62, end + 132, y + px * 0.62), fill=color, width=1)
    for i in range(4):
        h = 11 if i % 2 else 5
        d.line((end + 24 + i * 26, y + px * 0.62, end + 24 + i * 26, y + px * 0.62 + h),
               fill=color, width=1)


def paper(w=W, h=H, grain=3.0):
    """纸面：底色 + 颗粒 + 四边极淡压深，避免纯色的塑料感。"""
    arr = np.zeros((h, w, 3), dtype="float32")
    arr[:, :] = PAPER
    noise = np.random.default_rng(7).normal(0, grain, (h, w, 1))
    arr = arr + noise
    y, x = np.indices((h, w), dtype="float32")
    edge = np.minimum.reduce([x, w - 1 - x, y, h - 1 - y]).clip(0, 90) / 90.0
    arr = arr * (0.972 + 0.028 * edge[..., None])
    return Image.fromarray(np.clip(arr, 0, 255).astype("uint8"), "RGB")


def shadowed(rgba, blur=26, alpha=135, offset=(0, 18)):
    """返回 [柔投影 + 素材] 的 RGBA，四周外扩 blur*2。"""
    pad = blur * 2
    sh = Image.new("L", (rgba.width + 2 * pad, rgba.height + 2 * pad), 0)
    ImageDraw.Draw(sh).rectangle((pad, pad, pad + rgba.width, pad + rgba.height), fill=alpha)
    sh = sh.filter(ImageFilter.GaussianBlur(blur))
    out = Image.new("RGBA", sh.size, (0, 0, 0, 0))
    out.putalpha(sh)
    if rgba.mode != "RGBA":
        rgba = rgba.convert("RGBA")
    out.alpha_composite(rgba, (pad + offset[0], pad + offset[1]))
    return out


# ---------------------------------------------------------------- A 黑场大字
def frame_a():
    img = Image.new("RGB", (W, H), BLACK)
    # 顶部一道极淡的冷光，让黑场有方向
    glow = Image.new("L", (W, 700), 0)
    ImageDraw.Draw(glow).ellipse((-300, -520, W + 300, 240), fill=64)
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    img.paste(Image.new("RGB", (W, 700), mix(PAPER, BLACK, 0.94)), (0, 0), glow)
    d = ImageDraw.Draw(img)

    timecode(d, 64, 150, "00:45", mix(COPPER, BLACK, 0.1), 26)
    text(d, (64, 212), "第 4 段 · 回带", 24, mix(PAPER, BLACK, 0.52), 520, SANS, track=2)

    text(d, (64, 600), "这句话，", 126, PAPER, 620, SERIF)
    text(d, (64, 760), "在第 40 秒。", 126, PAPER, 400, SERIF)
    d.rectangle((70, 964, 210, 969), fill=COPPER)
    text(d, (64, 1024), "讲台、笔记、复习，都从这一秒接上。", 34,
         mix(PAPER, BLACK, 0.42), 420, SANS, track=1)

    # 右侧时间轴：时间码母题的结构化
    ax = 966
    d.line((ax, 580, ax, 1290), fill=mix(PAPER, BLACK, 0.86), width=1)
    for i, (label, cy, on) in enumerate([("00:38", 660, 0), ("00:45", 840, 1),
                                        ("01:12", 1040, 0), ("01:32", 1220, 0)]):
        d.line((ax - (18 if on else 10), cy, ax, cy),
               fill=COPPER if on else mix(PAPER, BLACK, 0.78), width=2 if on else 1)
        text(d, (ax + 14, cy - 12), label, 20,
             COPPER if on else mix(PAPER, BLACK, 0.6), 620 if on else 480, SANS, track=2)

    d.line((64, 1760, 1016, 1760), fill=mix(PAPER, BLACK, 0.84), width=1)
    text(d, (64, 1792), "同砚 StudyMate", 26, mix(PAPER, BLACK, 0.36), 540, SANS, track=3)
    text(d, (1016, 1792), "02 / 07", 22, mix(PAPER, BLACK, 0.5), 500, SANS, anchor="ra")
    return img


# ---------------------------------------------------------------- B 纸面卡片
def frame_b():
    img = paper()
    d = ImageDraw.Draw(img)
    d.rectangle((40, 40, W - 40, H - 40), outline=mix(COPPER, PAPER, 0.74), width=1)

    text(d, (96, 152), "03", 26, COPPER, 640, SANS, track=4)
    text(d, (146, 152), "核对", 26, mix(INK, PAPER, 0.42), 500, SANS, track=4)
    d.line((96, 200, 984, 200), fill=mix(INK, PAPER, 0.84), width=1)

    text(d, (96, 430), "找不到依据，", 98, INK, 620, SERIF)
    text(d, (96, 552), "它就说没覆盖。", 98, INK, 400, SERIF)
    d.rectangle((102, 716, 218, 721), fill=COPPER)

    body = ["引用能跳回原片的那一句；", "课程里没有，就直接说没有。", "不猜、不补、不圆场。"]
    for i, line in enumerate(body):
        text(d, (96, 800 + i * 76), line, 38, mix(INK, PAPER, 0.3), 420, SANS, track=1)

    d.line((96, 1180, 984, 1180), fill=mix(INK, PAPER, 0.86), width=1)
    text(d, (96, 1214), "这是它的边界，也是它可信的原因。", 31,
         mix(INK, PAPER, 0.42), 460, SANS, track=2)

    timecode(d, 96, 1560, "01:32", mix(INK, PAPER, 0.52), 24)

    d.line((96, 1760, 984, 1760), fill=mix(INK, PAPER, 0.86), width=1)
    text(d, (96, 1792), "同砚 StudyMate", 24, mix(INK, PAPER, 0.55), 540, SANS, track=3)
    text(d, (984, 1792), "03 / 07", 22, mix(INK, PAPER, 0.5), 500, SANS, anchor="ra")
    return img


# ---------------------------------------------------------------- C 带框录屏
def frame_c():
    base = Image.new("RGB", (W, H), DEEP)
    g4 = Image.open(PROBE / "g4.png").convert("RGB")

    # 背景肌理：界面裁切 → 模糊 → 压进墨绿，只留结构感
    bg = g4.crop((250, 60, 1920, 780)).resize((W, round(720 * W / 1670)), Image.Resampling.LANCZOS)
    bg = bg.filter(ImageFilter.GaussianBlur(42))
    bg = Image.blend(bg, Image.new("RGB", bg.size, DEEP), 0.66).resize((W, H), Image.Resampling.BILINEAR)
    base.paste(bg, (0, 0))
    base.paste(Image.new("RGB", (W, 260), DEEP), (0, 0))

    d = ImageDraw.Draw(base)
    timecode(d, 64, 150, "01:12", mix(COPPER, DEEP, 0.02), 26)
    text(d, (64, 236), "它记得你听到第几秒。", 80, PAPER, 600, SERIF)
    text(d, (64, 348), "所以「往回找」这件事，只剩一次点击。", 32, mix(PAPER, DEEP, 0.36), 420, SANS, track=1)

    # 前景 1：列表项标题区，放大到刚好落进左边距，铜描边 + 投影
    text(d, (40, 500), "课程库 · 最近视频", 20, mix(PAPER, DEEP, 0.55), 520, SANS, track=3)
    d.line((40, 532, 1040, 532), fill=mix(PAPER, DEEP, 0.82), width=1)
    title = g4.crop((296, 152, 1040, 236))
    title = title.resize((round(title.width * 1.42), round(title.height * 1.42)), Image.Resampling.LANCZOS)
    card = shadowed(title, blur=28, alpha=150, offset=(0, 20))
    base.paste(card, (40 - 56, 560 - 56), card)
    ImageDraw.Draw(base).rectangle((40, 560, 40 + title.width, 560 + title.height),
                                   outline=COPPER, width=2)

    # 前景 2：按钮组，错位压在下层，形成纵深
    btns = g4.crop((1418, 160, 1902, 230))
    btns = btns.resize((round(btns.width * 1.32), round(btns.height * 1.32)), Image.Resampling.LANCZOS)
    bcard = shadowed(btns, blur=18, alpha=110, offset=(0, 14))
    bx, by = 1080 - 40 - btns.width, 712
    base.paste(bcard, (bx - 36, by - 36), bcard)
    ImageDraw.Draw(base).rectangle((bx, by, bx + btns.width, by + btns.height),
                                   outline=mix(COPPER, DEEP, 0.3), width=1)

    d.line((64, 880, 1016, 880), fill=mix(PAPER, DEEP, 0.8), width=1)
    text(d, (64, 922), "同一条时间码，讲台、笔记、复习三处都对得上。", 34,
         mix(PAPER, DEEP, 0.28), 420, SANS, track=1)

    # 右下时间轴，与黑场镜头同一母题
    ax = 966
    d.line((ax, 1060, ax, 1520), fill=mix(PAPER, DEEP, 0.82), width=1)
    for label, cy, on in [("00:38", 1100, 0), ("00:45", 1200, 1), ("01:12", 1370, 0), ("01:32", 1490, 0)]:
        d.line((ax - (18 if on else 10), cy, ax, cy),
               fill=COPPER if on else mix(PAPER, DEEP, 0.72), width=2 if on else 1)
        text(d, (ax + 14, cy - 12), label, 20,
             COPPER if on else mix(PAPER, DEEP, 0.55), 620 if on else 480, SANS, track=2)

    d.line((64, 1760, 1016, 1760), fill=mix(PAPER, DEEP, 0.76), width=1)
    text(d, (64, 1792), "同砚 StudyMate", 26, mix(PAPER, DEEP, 0.38), 540, SANS, track=3)
    text(d, (1016, 1792), "01 / 07", 22, mix(PAPER, DEEP, 0.5), 500, SANS, anchor="ra")
    return base


if __name__ == "__main__":
    shots = [("01_带框录屏", frame_c), ("02_黑场大字", frame_a), ("03_纸面卡片", frame_b)]
    made = []
    for name, fn in shots:
        img = fn()
        assert img.size == (W, H), (name, img.size)
        p = OUT / f"promo7-样张-{name}-1080x1920.png"
        img.save(p)
        made.append((name, p))
        print("OK", p.name, round(p.stat().st_size / 1024), "KB")

    tw, th = 360, 640
    sheet = Image.new("RGB", (tw * 3 + 80, th + 60), (32, 32, 32))
    for i, (name, p) in enumerate(made):
        sheet.paste(Image.open(p).resize((tw, th), Image.Resampling.LANCZOS), (20 + i * (tw + 20), 30))
    sheet.save(OUT / "promo7-样张-联系表.png")
    print("联系表 promo7-样张-联系表.png")