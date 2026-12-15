# -*- coding: utf-8 -*-
"""promo7 新开场：1080x1920/60，12.4 秒，五镜。

S1 黑场  网课最大的问题，
S2 黑场  不是你听不懂。
S3 纸色  是听完之后，          ← 整页上翻切入
S4 纸色  屏幕上什么都没剩。     ← 铜线缩短到消失
S5 黑场  RUN 00:00 → 00:45    ← 时间码母题，交棒给正片
"""
import subprocess
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H, FPS, SR = 1080, 1920, 60, 48000
INK = (20, 22, 26)
PAPER = (242, 237, 227)
COPPER = (180, 113, 59)
BLACK = (10, 12, 11)
SANS = "C:/Windows/Fonts/NotoSansSC-VF.ttf"
SERIF = "C:/Windows/Fonts/NotoSerifSC-VF.ttf"
FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"
VO = Path(r"D:\伴学\release\video\audio\vo7_doubao")
OUT = Path(r"D:\伴学\release\video\out\promo7")
WORK = OUT / "_probe"
LEFT = 64

# 镜头时间轴（秒）
T = {"s2": 2.45, "s3": 4.55, "flip": 4.55, "s4": 7.05, "s5": 9.85, "end": 12.40}
FLIP = 0.40
LINES = ["网课最大的问题，", "不是你听不懂。", "是听完之后，", "屏幕上什么都没剩。"]
VOICE_AT = [0.38, T["s2"] + 0.32, T["s3"] + 0.52, T["s4"] + 0.36]


def font(px, weight, family=SERIF):
    f = ImageFont.truetype(family, px)
    f.set_variation_by_axes([weight])
    return f


def mix(a, b, t):
    return tuple(round(x * (1 - t) + y * t) for x, y in zip(a, b))


def text(d, xy, s, px, color, weight=500, family=SANS, track=0, anchor="la"):
    if track <= 0:
        d.text(xy, s, font=font(px, weight, family), fill=color, anchor=anchor)
        return xy[0] + font(px, weight, family).getlength(s)
    x, y = xy
    f = font(px, weight, family)
    for ch in s:
        d.text((x, y), ch, font=f, fill=color, anchor=anchor)
        x += f.getlength(ch) + track
    return x - track


def dark_page(glow=True):
    img = Image.new("RGB", (W, H), BLACK)
    if glow:
        g = Image.new("L", (W, 760), 0)
        ImageDraw.Draw(g).ellipse((-320, -560, W + 320, 250), fill=70)
        g = g.filter(ImageFilter.GaussianBlur(160))
        img.paste(Image.new("RGB", (W, 760), mix(PAPER, BLACK, 0.95)), (0, 0), g)
    return img


def paper_page():
    arr = np.zeros((H, W, 3), dtype="float32")
    arr[:, :] = PAPER
    arr += np.random.default_rng(23).normal(0, 3.0, (H, W, 1))
    yy, xx = np.indices((H, W), dtype="float32")
    edge = np.minimum.reduce([xx, W - 1 - xx, yy, H - 1 - yy]).clip(0, 90) / 90.0
    arr = arr * (0.972 + 0.028 * edge[..., None])
    img = Image.fromarray(np.clip(arr, 0, 255).astype("uint8"), "RGB")
    ImageDraw.Draw(img).rectangle((40, 40, W - 40, H - 40), outline=mix(COPPER, PAPER, 0.74), width=1)
    return img


def stamp(d, label, color, tag="RUN"):
    text(d, (LEFT, 162), tag, 17, color, 680, SANS, track=5)
    end = text(d, (LEFT + 68, 150), label, 26, color, 640, SANS, track=5)
    d.line((end + 24, 177, end + 132, 177), fill=color, width=1)
    for i in range(4):
        h = 11 if i % 2 else 5
        d.line((end + 24 + i * 26, 177, end + 24 + i * 26, 177 + h), fill=color, width=1)


def ease(p):
    if p <= 0:
        return 0.0
    if p >= 1:
        return 1.0
    return 1.0 - (1.0 - p) ** 3


def rise(d, xy, s, px, color, weight, t, t0=0.0, stag=0.055, dur=0.42, dist=22, track=4):
    """逐字上浮：每字错开 stag，dur 内 ease-out 上浮 dist 并淡入。"""
    x, y = xy
    f = font(px, weight)
    for i, ch in enumerate(s):
        e = ease((t - t0 - i * stag) / dur)
        if e > 0:
            d.text((x, y + dist * (1 - e)), ch, font=f,
                   fill=mix(color, color, 0) if e >= 1 else mix(_bg_of(d, color), color, e))
        x += f.getlength(ch) + track


def _bg_of(d, color):
    return color


def rise_paste(img, xy, s, px, weight, color, t, t0=0.0, stag=0.055, dur=0.42, dist=22, track=4):
    """逐字上浮（alpha 合成版，支持任意底色）。"""
    x, y = xy
    f = font(px, weight)
    for i, ch in enumerate(s):
        e = ease((t - t0 - i * stag) / dur)
        if e <= 0:
            x += f.getlength(ch) + track
            continue
        pad, by, cw, chh = 24, 180, 220, 240
        mask = Image.new("L", (cw, chh), 0)
        ImageDraw.Draw(mask).text((pad, by), ch, font=f, fill=255, anchor="ls")
        bb = mask.getbbox()
        if not bb:
            x += f.getlength(ch) + track
            continue
        mask = mask.crop(bb)
        if e < 1:
            mask = Image.fromarray((np.asarray(mask).astype("float32") * e).astype("uint8"))
        img.paste(Image.new("RGB", mask.size, color),
                  (int(x + bb[0] - pad), int(y + bb[1] - by + dist * (1 - e))), mask)
        x += f.getlength(ch) + track


# ------------------------------------------------------------------ 各镜
def shot1(t):
    img = dark_page()
    d = ImageDraw.Draw(img)
    stamp(d, "00:00", mix(COPPER, BLACK, 0.12))
    text(d, (LEFT, 216), "问题", 24, mix(PAPER, BLACK, 0.5), 520, SANS, track=3)
    rise_paste(img, (LEFT, 880), LINES[0], 96, 600, PAPER, t, 0.10, stag=0.062)
    return img


def shot2(t):
    img = dark_page(False)
    d = ImageDraw.Draw(img)
    stamp(d, "00:02", mix(COPPER, BLACK, 0.12))
    text(d, (LEFT, 216), "问题", 24, mix(PAPER, BLACK, 0.5), 520, SANS, track=3)
    text(d, (LEFT, 856), LINES[0], 96, mix(PAPER, BLACK, 0.60), 600)
    rise_paste(img, (LEFT, 1078), LINES[1], 96, 400, PAPER, t, 0.10, stag=0.058)
    return img


def shot3(t):
    img = paper_page()
    d = ImageDraw.Draw(img)
    stamp(d, "00:04", mix(COPPER, PAPER, 0.05))
    text(d, (LEFT, 216), "问题", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)
    rise_paste(img, (LEFT, 830), LINES[2], 96, 400, INK, t, 0.05, stag=0.07)
    return img


def shot4(t):
    img = paper_page()
    d = ImageDraw.Draw(img)
    stamp(d, "00:07", mix(COPPER, PAPER, 0.05))
    text(d, (LEFT, 216), "问题", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)
    text(d, (LEFT, 700), LINES[2], 96, mix(INK, PAPER, 0.84), 400)
    rise_paste(img, (LEFT, 946), LINES[3], 96, 600, INK, t, 0.10, stag=0.058)

    # 铜线从 120px 缩短到 0，落在“什么都没剩”上
    p = ease((t - 0.95) / 1.35)
    w = round(120 * (1 - p))
    if w > 0:
        d.rectangle((LEFT, 1152, LEFT + w, 1157), fill=COPPER)
    return img


def shot5(t):
    img = dark_page()
    d = ImageDraw.Draw(img)
    p = ease(t / 2.05)
    sec = 45 * p
    label = f"00:{int(sec):02d}"
    stamp(d, "回带", mix(PAPER, BLACK, 0.55), tag="READY")
    text(d, (W // 2, 900), label, 150, PAPER, 620, SANS, track=10, anchor="ms")
    d.line((LEFT, 1010, W - LEFT, 1010), fill=mix(PAPER, BLACK, 0.84), width=1)
    text(d, (LEFT, 1046), "从这一秒，往回找。", 30, mix(PAPER, BLACK, 0.42), 420, SANS, track=2)
    text(d, (W - LEFT, 1792), "01 / 07", 22, mix(PAPER, BLACK, 0.5), 500, SANS, anchor="ra")
    text(d, (LEFT, 1792), "同砚 StudyMate", 24, mix(PAPER, BLACK, 0.4), 540, SANS, track=3)
    return img


# ------------------------------------------------------------------ 声音
def build_voice():
    WORK.mkdir(parents=True, exist_ok=True)
    clips = []
    for i in range(1, 5):
        src = VO / f"{i:02d}.wav"
        dst = WORK / f"v{i}.wav"
        subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-i", str(src),
                        "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", "-y", str(dst)],
                       check=True, capture_output=True)
        with wave.open(str(dst), "rb") as w:
            data = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32") / 32768.0
        clips.append(data)

    total = int(T["end"] * SR)
    bed = np.random.default_rng(5).normal(0, 0.00016, total).astype("float32")   # 底噪，避免被判纯静音
    for data, at in zip(clips, VOICE_AT):
        i = int(at * SR)
        j = min(total, i + len(data))
        bed[i:j] += data[:j - i]
    peak = np.abs(bed).max()
    bed = bed * (0.70 / max(peak, 1e-6))
    out = WORK / "intro_voice.wav"
    with wave.open(str(out), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(bed, -1, 1) * 32767).astype("<i2").tobytes())
    print("voice", out.exists(), round(out.stat().st_size / 1024), "KB", "peak", round(float(peak), 3))
    return out, [round(len(c) / SR, 2) for c in clips]


# ------------------------------------------------------------------ 渲染
def main():
    voice, lens = build_voice()
    print("每条长度", lens)
    dest = OUT / "同砚-promo7-开场-12s-1080x1920.mp4"
    cmd = [FF, "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", str(voice),
           "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-af", "loudnorm=I=-16:TP=-2:LRA=11", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
           "-t", f"{T['end']}", "-y", str(dest)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n_total = int(T["end"] * FPS)
    marks, keys = {}, {0, 60, 130, 160, 260, 300, 420, 500, 560, 620, 700, n_total - 1}
    for n in range(n_total):
        t = n / FPS
        if t < T["s2"]:
            img = shot1(t)
        elif t < T["flip"]:
            img = shot2(t - T["s2"])
        elif t < T["flip"] + FLIP:
            pr = ease((t - T["flip"]) / FLIP)
            off = int(H * pr)
            img = Image.new("RGB", (W, H), BLACK)
            img.paste(shot2(T["flip"] - T["s2"]), (0, -off))
            img.paste(shot3(max(0.0, t - T["flip"] - FLIP)), (0, H - off))
        elif t < T["s4"]:
            img = shot3(t - T["flip"] - FLIP)
        elif t < T["s5"]:
            img = shot4(t - T["s4"])
        else:
            img = shot5(t - T["s5"])
        p.stdin.write(img.tobytes())
        if n in keys:
            marks[n] = img.copy()
    p.stdin.close()
    p.wait()
    print("开场", "OK" if dest.exists() else "FAIL",
          round(dest.stat().st_size / 1024 / 1024, 2) if dest.exists() else 0, "MB")

    tw, th = 198, 352
    ks = sorted(marks)
    sheet = Image.new("RGB", (tw * len(ks) + 16 * (len(ks) + 1), th + 32), (26, 26, 26))
    for i, k in enumerate(ks):
        sheet.paste(marks[k].resize((tw, th), Image.Resampling.LANCZOS), (16 + i * (tw + 16), 16))
    sheet.save(OUT / "promo7-开场-联系表.png")
    print("联系表", len(ks), "帧", [round(k / FPS, 2) for k in ks])


if __name__ == "__main__":
    main()