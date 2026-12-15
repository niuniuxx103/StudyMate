# -*- coding: utf-8 -*-
"""promo7 开场：1080x1920/60，7.6 秒（00a 纸色逐字上浮 + 00b 知识点表纸化浮入）。

与 promo6 那版开场的差别：左对齐、纸面纹理、顶部 RUN 00:00 时间码母题、铜框。
"""
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1080, 1920, 60
INK = (20, 22, 26)
PAPER = (242, 237, 227)
COPPER = (180, 113, 59)
SANS = "C:/Windows/Fonts/NotoSansSC-VF.ttf"
SERIF = "C:/Windows/Fonts/NotoSerifSC-VF.ttf"
FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"
VO = Path(r"D:\伴学\release\video\audio\vo6_doubao")
TAB = Path(r"C:\Users\hp\AppData\Local\Temp\tab_a.jpg")
OUT = Path(r"D:\伴学\release\video\out\promo7")
DUR_A, DUR_B = 3.80, 3.80
LEFT = 88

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


def timecode(d, x, y, label, color, px=26, tag="RUN"):
    text(d, (x, y + px * 0.12), tag, px * 0.68, color, 680, SANS, track=5)
    end = text(d, (x + px * 2.6, y), label, px, color, 640, SANS, track=5)
    d.line((end + 24, y + px * 0.62, end + 132, y + px * 0.62), fill=color, width=1)
    for i in range(4):
        h = 11 if i % 2 else 5
        d.line((end + 24 + i * 26, y + px * 0.62, end + 24 + i * 26, y + px * 0.62 + h),
               fill=color, width=1)


def paper_plate():
    """纸面底 + 颗粒 + 四边压深 + 1px 内描边，A/B 共用。"""
    arr = np.zeros((H, W, 3), dtype="float32")
    arr[:, :] = PAPER
    noise = np.random.default_rng(11).normal(0, 3.0, (H, W, 1))
    arr = arr + noise
    yy, xx = np.indices((H, W), dtype="float32")
    edge = np.minimum.reduce([xx, W - 1 - xx, yy, H - 1 - yy]).clip(0, 90) / 90.0
    arr = arr * (0.972 + 0.028 * edge[..., None])
    img = Image.fromarray(np.clip(arr, 0, 255).astype("uint8"), "RGB")
    ImageDraw.Draw(img).rectangle((40, 40, W - 40, H - 40), outline=mix(COPPER, PAPER, 0.74), width=1)
    return img


def ease(p):
    if p <= 0:
        return 0.0
    if p >= 1:
        return 1.0
    return 1.0 - (1.0 - p) ** 3


def glyph(ch, f):
    pad, by, cw, chh = 30, 200, 240, 260
    tmp = Image.new("L", (cw, chh), 0)
    ImageDraw.Draw(tmp).text((pad, by), ch, font=f, fill=255, anchor="ls")
    bb = tmp.getbbox()
    return tmp.crop(bb), bb[0] - pad, bb[1] - by


TRACK, STAG, GDUR, RISE = 4, 0.055, 0.42, 22
LINES = [("网课最大的问题", font(104, 620), 900, 0.00),
         ("不是你听不懂", font(104, 400), 1044, 0.62)]
ITEMS = []
for s, f, base, t0 in LINES:
    adv = [f.getlength(ch) for ch in s]
    x = LEFT
    for i, ch in enumerate(s):
        m, dx, dy = glyph(ch, f)
        ITEMS.append({"m": m, "ink": Image.new("RGB", m.size, INK),
                      "xy": (int(round(x + dx)), int(round(base + dy))),
                      "t0": t0 + i * STAG,
                      "arr": np.asarray(m).astype(np.float32)})
        x += adv[i] + TRACK


def frame_a(t):
    img = paper_plate()
    d = ImageDraw.Draw(img)
    timecode(d, LEFT, 150, "00:00", mix(COPPER, PAPER, 0.05), 26)
    text(d, (LEFT, 214), "开场 · 问题", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)

    for it in ITEMS:
        e = ease((t - it["t0"]) / GDUR)
        if e <= 0:
            continue
        mask = it["m"] if e >= 1 else Image.fromarray((it["arr"] * e).astype("uint8"))
        img.paste(it["ink"], (it["xy"][0], it["xy"][1] + int(round(RISE * (1 - e)))), mask)

    lp = ease((t - 1.40) / 0.50)
    if lp > 0:
        d.rectangle((LEFT, 1150, LEFT + round(120 * lp), 1155), fill=COPPER)

    d.line((LEFT, 1760, W - 64, 1760), fill=mix(INK, PAPER, 0.85), width=1)
    text(d, (LEFT, 1792), "同砚 StudyMate", 24, mix(INK, PAPER, 0.55), 540, SANS, track=3)
    text(d, (W - 64, 1792), "00 / 07", 22, mix(INK, PAPER, 0.5), 500, SANS, anchor="ra")

    s = 1.0 + 0.022 * (t / DUR_A)
    nw, nh = int(W * s), int(H * s)
    big = img.resize((nw, nh), Image.BILINEAR)
    ox, oy = (nw - W) // 2, (nh - H) // 2
    return big.crop((ox, oy, ox + W, oy + H))


def tab_paper():
    """Word 白底换纸色：逐像素 multiply，白→纸色，压掉 JPEG 噪点；顺手抹掉正文里的文本光标。"""
    img = Image.open(TAB).convert("RGB")
    img.paste(img.crop((900, 352, 1010, 512)), (1118, 352))   # 用同行空白列覆盖文本光标，保持框线连续
    arr = np.asarray(img).astype("float32") / 255.0
    arr[arr > 0.985] = 1.0
    paper = np.array(PAPER, dtype="float32") / 255.0
    out = (arr * paper * 255.0).clip(0, 255).astype("uint8")
    p = OUT / "_probe" / "tab_paper.png"
    p.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out).save(p)
    return Image.fromarray(out)


def frame_b(t, tab):
    img = paper_plate()
    d = ImageDraw.Draw(img)
    timecode(d, LEFT, 150, "00:03", mix(COPPER, PAPER, 0.05), 26)
    text(d, (LEFT, 214), "结果 · 知识点表", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)
    text(d, (LEFT, 300), "听完，就有了一张表。", 64, INK, 560)

    slide = DUR_B - 0.9
    y = 496 + 16 * t - (0 if t < slide else (t - slide) * 1400)
    crop = tab.crop((391, 347, 1476, 1024))        # 含表头与 9 行完整，避开工具栏、滚动条与右侧图标
    crop = crop.resize((1000, 623), Image.Resampling.LANCZOS)
    holder = Image.new("RGBA", (crop.width + 8, crop.height + 8), (0, 0, 0, 0))
    holder.paste(crop, (4, 4))
    ImageDraw.Draw(holder).rectangle((4, 4, 4 + crop.width - 1, 4 + crop.height - 1),
                                     outline=mix(COPPER, PAPER, 0.35), width=1)
    img.paste(holder, (40, int(y)), holder)

    text(d, (LEFT, int(y) + 676), "30 个知识点 · 72 页课件 · 72 分钟", 24,
         mix(INK, PAPER, 0.45), 480, SANS, track=2)

    d.line((LEFT, 1760, W - 64, 1760), fill=mix(INK, PAPER, 0.85), width=1)
    text(d, (LEFT, 1792), "同砚 StudyMate", 24, mix(INK, PAPER, 0.55), 540, SANS, track=3)
    text(d, (W - 64, 1792), "00 / 07", 22, mix(INK, PAPER, 0.5), 500, SANS, anchor="ra")
    return img


def run(args):
    r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="ignore")
    if r.returncode != 0:
        print("ERR", " ".join(args[-6:]))
        print(r.stderr[-1500:])
    return r.returncode == 0


if __name__ == "__main__":
    tab = tab_paper()
    voice = OUT / "_probe" / "opening_voice.wav"
    run([FF, "-hide_banner", "-loglevel", "error",
         "-i", str(VO / "00a.wav"), "-i", str(VO / "00b.wav"),
         "-filter_complex", f"[0:a]aresample=48000,apad=pad_dur={DUR_A - 3.36:.2f}[a];"
                            f"[1:a]aresample=48000,apad=pad_dur={DUR_B - 3.39:.2f}[b];"
                            f"[a][b]concat=n=2:v=0:a=1[cat];[cat]loudnorm=I=-16:TP=-2:LRA=11[out]",
         "-map", "[out]", "-ar", "48000", "-ac", "1", "-y", str(voice)])
    print("voice", voice.exists(), round(voice.stat().st_size / 1024) if voice.exists() else 0, "KB")

    dest = OUT / "同砚-promo7-开场-1080x1920.mp4"
    cmd = [FF, "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", str(voice),
           "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
           "-t", f"{DUR_A + DUR_B}", "-y", str(dest)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n_a, n_b = int(DUR_A * FPS), int(DUR_B * FPS)
    marks = {}
    for n in range(n_a):
        img = frame_a(n / FPS)
        p.stdin.write(img.tobytes())
        if n in (0, 30, 90, 150, 210):
            marks[n] = img.copy()
    for n in range(n_b):
        t = n / FPS
        img = frame_b(t, tab)
        p.stdin.write(img.tobytes())
        if n in (0, 60, 150, 200):
            marks[n_a + n] = img.copy()
    p.stdin.close()
    p.wait()
    print("开场", "OK" if dest.exists() else "FAIL",
          round(dest.stat().st_size / 1024 / 1024, 1) if dest.exists() else 0, "MB")

    tw, th = 243, 432
    keys = sorted(marks)
    sheet = Image.new("RGB", (tw * len(keys) + 20 * (len(keys) + 1), th + 40), (28, 28, 28))
    for i, k in enumerate(keys):
        sheet.paste(marks[k].resize((tw, th), Image.Resampling.LANCZOS), (20 + i * (tw + 20), 20))
    sheet.save(OUT / "promo7-开场-联系表.png")
    print("联系表", len(keys), "帧")