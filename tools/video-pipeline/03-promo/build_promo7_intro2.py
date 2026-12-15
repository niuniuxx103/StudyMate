# -*- coding: utf-8 -*-
"""promo7 开场 v2：1080x1920/60，13.0 秒。

相对 v1 的升级：整行柔边揭示代替逐字上浮、纸页投影、光斑与暗角、全片 0.7% 缓推、
时间码落定脉冲、配乐 + whoosh + tick 三层声音。
"""
import subprocess
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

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

T = {"s2": 2.50, "flip": 4.65, "s4": 7.30, "s5": 10.10, "end": 13.00}
FLIP = 0.55
LINES = ["网课最大的问题，", "不是你听不懂。", "是听完之后，", "屏幕上什么都没剩。"]
VOICE_AT = [0.42, T["s2"] + 0.34, T["flip"] + FLIP + 0.34, T["s4"] + 0.34]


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


def ease_io(p):
    """三次贝塞尔近似，慢起慢收，比纯 ease-out 更自然。"""
    p = min(1.0, max(0.0, p))
    return 4 * p ** 3 if p < 0.5 else 1 - ((-2 * p + 2) ** 3) / 2


def ease_out(p):
    p = min(1.0, max(0.0, p))
    return 1 - (1 - p) ** 3


# ------------------------------------------------------------------ 底图
def grain_plate(base, dark_edge=0.028, light=None):
    arr = np.zeros((H, W, 3), dtype="float32")
    arr[:, :] = base
    arr += np.random.default_rng(31).normal(0, 2.6, (H, W, 1))
    yy, xx = np.indices((H, W), dtype="float32")
    edge = np.minimum.reduce([xx, W - 1 - xx, yy, H - 1 - yy]).clip(0, 110) / 110.0
    arr *= (1 - dark_edge + dark_edge * edge)[..., None]
    img = Image.fromarray(np.clip(arr, 0, 255).astype("uint8"), "RGB")
    if light:
        # 柔光斑：右上偏冷的摄影棚光，制造"被照亮"的方向
        g = Image.new("L", (W, H), 0)
        ImageDraw.Draw(g).ellipse((W * 0.28, -H * 0.30, W * 1.22, H * 0.62), fill=int(255 * light[0]))
        g = g.filter(ImageFilter.GaussianBlur(230))
        img.paste(Image.new("RGB", (W, H), light[1]), (0, 0), g)
    return img


def vignette(img, strength=0.16):
    g = Image.new("L", (W, H), 0)
    ImageDraw.Draw(g).ellipse((-W * 0.35, -H * 0.22, W * 1.35, H * 1.22), fill=255)
    g = g.filter(ImageFilter.GaussianBlur(240))
    dark = Image.new("RGB", (W, H), (0, 0, 0))
    return Image.composite(img, dark, g.point(lambda v: int(255 - (255 - v) * strength)))


CACHE = {}


def dark_plate():
    if "dark" not in CACHE:
        img = grain_plate(BLACK, 0.05, (0.55, mix(PAPER, BLACK, 0.93)))
        CACHE["dark"] = vignette(img, 0.34)
    return CACHE["dark"].copy()


def paper_plate():
    if "paper" not in CACHE:
        img = grain_plate(PAPER, 0.024, (0.30, (250, 247, 240)))
        img = vignette(img, 0.10)
        ImageDraw.Draw(img).rectangle((40, 40, W - 40, H - 40),
                                      outline=mix(COPPER, PAPER, 0.66), width=1)
        CACHE["paper"] = img
    return CACHE["paper"].copy()


# ------------------------------------------------------------------ 文字层
def line_layer(s, px, weight, color, family=SERIF, track=3):
    """整行一次绘制：标点不再被字距撑开，中文断句才自然。"""
    f = font(px, weight, family)
    w = int(round(f.getlength(s))) + 14
    h = px + 60
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(layer).text((1, px + 12), s, font=f, fill=color + (255,), anchor="ls")
    return layer, w, h


def reveal(base, s, px, weight, color, xy, t, t0, dur=0.78, rise=9, feather=120, track=3):
    """整行柔边揭示：从左向右扫开，边缘 120px 羽化，同时整行上浮 9px。"""
    key = (s, px, weight, color, track)
    if key not in CACHE:
        CACHE[key] = line_layer(s, px, weight, color, track=track)
    layer, w, h = CACHE[key]
    e = ease_io((t - t0) / dur)
    if e <= 0:
        return
    vis = int(round(w * e))
    if vis <= 26:          # 太窄就先不画，避免露出半笔像个污点
        return
    m = np.zeros((h, w), dtype=np.uint8)
    ramp = min(feather, vis)
    m[:, :vis - ramp] = 255
    if ramp > 0:
        m[:, vis - ramp:vis] = np.linspace(0, 255, ramp, dtype=np.uint8)[None, :]
    alpha = Image.fromarray(m)
    out = layer.copy()
    out.putalpha(ImageChops.multiply(layer.getchannel("A"), alpha))
    dy = int(round(rise * (1 - e)))
    base.paste(out, (int(xy[0]), int(xy[1]) + dy), out)


def stamp(d, label, color, tag="RUN"):
    text(d, (LEFT, 162), tag, 17, color, 680, SANS, track=5)
    end = text(d, (LEFT + 68, 150), label, 26, color, 640, SANS, track=5)
    d.line((end + 24, 177, end + 132, 177), fill=color, width=1)
    for i in range(4):
        h = 11 if i % 2 else 5
        d.line((end + 24 + i * 26, 177, end + 24 + i * 26, 177 + h), fill=color, width=1)


# ------------------------------------------------------------------ 镜头
def shot1(t):
    img = dark_plate()
    d = ImageDraw.Draw(img)
    stamp(d, "00:00", mix(COPPER, BLACK, 0.08))
    text(d, (LEFT, 216), "问题", 24, mix(PAPER, BLACK, 0.5), 520, SANS, track=3)
    reveal(img, LINES[0], 96, 600, PAPER, (LEFT, 872), t, 0.12)
    return img


def shot2(t):
    img = dark_plate()
    d = ImageDraw.Draw(img)
    stamp(d, "00:02", mix(COPPER, BLACK, 0.08))
    text(d, (LEFT, 216), "问题", 24, mix(PAPER, BLACK, 0.5), 520, SANS, track=3)
    # 上一句在 0.55 秒内暗到 58%，同时微微上移 6px
    k = ease_io(t / 0.60)
    y0 = 872 - 6 * k
    text(d, (LEFT, y0), LINES[0], 96, mix(PAPER, BLACK, 0.55 * k), 600)
    reveal(img, LINES[1], 96, 400, PAPER, (LEFT, 1074), t, 0.05, dur=0.62)
    return img


def shot3(t):
    img = paper_plate()
    d = ImageDraw.Draw(img)
    stamp(d, "00:04", mix(COPPER, PAPER, 0.05))
    text(d, (LEFT, 216), "问题", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)
    reveal(img, LINES[2], 96, 400, INK, (LEFT, 828), t, 0.10, dur=0.72)
    return img


def shot4(t):
    img = paper_plate()
    d = ImageDraw.Draw(img)
    stamp(d, "00:07", mix(COPPER, PAPER, 0.05))
    text(d, (LEFT, 216), "问题", 24, mix(INK, PAPER, 0.45), 520, SANS, track=3)
    k = ease_io(t / 0.6)
    text(d, (LEFT, 722 - 6 * k), LINES[2], 96, mix(INK, PAPER, 0.82), 400)
    reveal(img, LINES[3], 96, 600, INK, (LEFT, 948), t, 0.16, dur=0.70)

    # 铜线：先展开到 120px，再在 1.0 秒里收成 0——"什么都没剩"
    grow = ease_out((t - 0.85) / 0.42)
    shrink = ease_io((t - 1.92) / 0.56)
    wnow = round(120 * grow * (1 - shrink))
    if wnow > 0:
        d.rectangle((LEFT, 1150, LEFT + wnow, 1155), fill=COPPER)
    return img


def shot5(t):
    img = dark_plate()
    d = ImageDraw.Draw(img)
    stamp(d, "回带", mix(PAPER, BLACK, 0.55), tag="READY")
    p = ease_out(t / 1.22)
    sec = 45 * p
    label = f"00:{int(sec):02d}"
    # 落定时 2% 脉冲
    pop = 1 + 0.02 * np.sin(np.pi * min(1.0, max(0.0, (t - 1.22) / 0.36)))
    px = int(round(150 * pop))
    text(d, (W // 2, 900), label, px, PAPER, 620, SANS, track=10, anchor="ms")
    d.line((LEFT, 1010, W - LEFT, 1010), fill=mix(PAPER, BLACK, 0.84), width=1)
    text(d, (LEFT, 1046), "从这一秒，往回找。", 30, mix(PAPER, BLACK, 0.42), 420, SANS, track=2)
    text(d, (W - LEFT, 1792), "01 / 07", 22, mix(PAPER, BLACK, 0.5), 500, SANS, anchor="ra")
    text(d, (LEFT, 1792), "同砚 StudyMate", 24, mix(PAPER, BLACK, 0.4), 540, SANS, track=3)
    return img


# ------------------------------------------------------------------ 声音
def load_wav(path):
    with wave.open(str(path), "rb") as w:
        n, ch, sw, sr = w.getnframes(), w.getnchannels(), w.getsampwidth(), w.getframerate()
        raw = w.readframes(n)
    data = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768.0
    if ch > 1:
        data = data.reshape(-1, ch).mean(axis=1)
    if sr != SR:
        idx = np.linspace(0, len(data) - 1, int(len(data) * SR / sr))
        data = np.interp(idx, np.arange(len(data)), data).astype("float32")
    return data


def to_wav(src, dst):
    subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-i", str(src),
                    "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", "-y", str(dst)],
                   check=True, capture_output=True)
    return load_wav(dst)


def pick_window(music, need):
    """挑一段 14 秒里能量最平稳的窗口，避免切到前奏静音或强收束。"""
    step = SR // 4
    body_n = len(music) // step * step
    frame = np.abs(music[:body_n]).reshape(-1, step).mean(axis=1)
    win = int(need * 4)
    if len(frame) <= win:
        return 0
    c = np.concatenate([[0], np.cumsum(frame)])
    means = (c[win:] - c[:-win]) / win
    body = np.median(means)
    score = np.abs(means - body)
    best = int(np.argmin(score))
    return best * step


def build_audio():
    WORK.mkdir(parents=True, exist_ok=True)
    total = int(T["end"] * SR)

    voice = np.zeros(total, dtype="float32")
    for i in range(1, 5):
        clip = to_wav(VO / f"{i:02d}.wav", WORK / f"v{i}.wav")
        at = int(VOICE_AT[i - 1] * SR)
        j = min(total, at + len(clip))
        voice[at:j] += clip[:j - at]
    voice *= 0.62 / max(np.abs(voice).max(), 1e-6)

    music = to_wav(VO / "intro_music.m4a", WORK / "music.wav")
    start = pick_window(music, T["end"] + 1.0)
    seg = music[start:start + total]
    if len(seg) < total:
        seg = np.pad(seg, (0, total - len(seg)))
    seg = seg / max(np.abs(seg).max(), 1e-6)

    # 淡入 1.2s、淡出 1.8s
    env = np.ones(total, dtype="float32")
    a = int(1.2 * SR)
    env[:a] = np.linspace(0, 1, a) ** 1.6
    z = int(1.8 * SR)
    env[-z:] = np.linspace(1, 0, z) ** 1.3

    # 人声段 ducking
    duck = np.ones(total, dtype="float32")
    for at in VOICE_AT:
        i, j = int((at - 0.15) * SR), int((at + 2.2) * SR)
        duck[max(0, i):min(total, j)] = 0.66
    kern = 241
    duck = np.convolve(duck, np.ones(kern) / kern, mode="same")

    music_bed = seg * env * duck * 0.155

    # whoosh：上翻 0.7 秒，低频噪声 + 包络
    n = int(0.75 * SR)
    noise = np.random.default_rng(9).normal(0, 1, n).astype("float32")
    k = 121
    noise = np.convolve(noise, np.ones(k) / k, mode="same")
    whoosh = noise * np.sin(np.linspace(0, np.pi, n)) ** 2
    whoosh *= 0.11 / max(np.abs(whoosh).max(), 1e-6)
    at = int((T["flip"] - 0.06) * SR)
    mixbuf = np.zeros(total, dtype="float32")
    j = min(total, at + n)
    mixbuf[at:j] += whoosh[:j - at]

    # tick：时间码落定
    n = int(0.05 * SR)
    tt = np.arange(n) / SR
    tick = np.sin(2 * np.pi * 1180 * tt) * np.exp(-tt * 90)
    tick *= 0.055 / max(np.abs(tick).max(), 1e-6)
    at = int((T["s5"] + 1.24) * SR)
    j = min(total, at + n)
    mixbuf[at:j] += tick[:j - at]

    bed = np.random.default_rng(5).normal(0, 0.00018, total).astype("float32")
    out = voice + music_bed + mixbuf + bed
    out *= 0.86 / max(np.abs(out).max(), 1e-6)

    path = WORK / "intro_voice2.wav"
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(out, -1, 1) * 32767).astype("<i2").tobytes())
    print("audio", round(path.stat().st_size / 1024), "KB",
          "music@", round(start / SR, 2), "s", "peak", round(float(np.abs(out).max()), 3))
    return path


# ------------------------------------------------------------------ 渲染
def main():
    audio = build_audio()
    dest = OUT / "同砚-promo7-开场-13s-1080x1920.mp4"
    cmd = [FF, "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", str(audio),
           "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
           "-t", f"{T['end']}", "-y", str(dest)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n_total = int(T["end"] * FPS)
    keys = {0, 45, 90, 148, 170, 200, 275, 300, 380, 440, 500, 560, 604, 660, 720, 779}
    marks = {}
    for n in range(n_total):
        t = n / FPS
        if t < T["s2"]:
            img = shot1(t)
        elif t < T["flip"]:
            img = shot2(t - T["s2"])
        elif t < T["flip"] + FLIP:
            pr = ease_io((t - T["flip"]) / FLIP)
            off = int(H * pr)
            img = Image.new("RGB", (W, H), BLACK)
            img.paste(shot2(T["flip"] - T["s2"]), (0, -off))
            paper = shot3(max(0.0, t - T["flip"] - FLIP))
            # 纸页下缘投一条软影，压过黑页
            sh = Image.new("L", (W, 140), 0)
            ImageDraw.Draw(sh).rectangle((0, 0, W, 140), fill=150)
            sh = sh.filter(ImageFilter.GaussianBlur(42))
            img.paste(Image.new("RGB", (W, 140), (0, 0, 0)), (0, H - off - 40), sh)
            img.paste(paper, (0, H - off))
        elif t < T["s4"]:
            img = shot3(t - T["flip"] - FLIP)
        elif t < T["s5"]:
            img = shot4(t - T["s4"])
        else:
            img = shot5(t - T["s5"])

        s = 1.0 + 0.007 * (t / T["end"])
        nw, nh = int(W * s), int(H * s)
        img = img.resize((nw, nh), Image.BILINEAR).crop(((nw - W) // 2, (nh - H) // 2,
                                                        (nw - W) // 2 + W, (nh - H) // 2 + H))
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
    sheet.save(OUT / "promo7-开场2-联系表.png")
    print("联系表", len(ks), "帧", [round(k / FPS, 2) for k in ks])


if __name__ == "__main__":
    main()