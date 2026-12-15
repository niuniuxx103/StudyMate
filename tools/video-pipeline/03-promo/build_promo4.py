#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""同砚 · 宣传片 v4（机制讲解版，约 79s）

在 v3 的排版语言（墨/纸两色 + 铜色，Noto Serif SC 特粗标题、Bahnschrift 宽字距英文小标、
Consolas 等宽数字、四种运动、颗粒与暗角）之上，加一层单人旁白：
每一幕只讲一个机制，画面用真实界面做证据，不摆浮空截图。
"""
import os, sys, math, json, subprocess, wave
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from functools import lru_cache

W, H = 1920, 1080
FPS = 60
ROOT = r"D:\伴学\release\video"
P3 = os.path.join(ROOT, "out", "p3")
VO = os.path.join(ROOT, "audio", "promo4")
os.makedirs(P3, exist_ok=True)

INK = (16, 20, 17)
INK2 = (27, 33, 28)
PAPER = (246, 240, 228)
PAPER_D = (226, 218, 202)
ACCENT = (150, 74, 42)
SAGE = (126, 148, 132)

SERIF = r"C:/Windows/Fonts/NotoSerifSC-VF.ttf"
SANS = r"C:/Windows/Fonts/NotoSansSC-VF.ttf"
LATIN = r"C:/Windows/Fonts/bahnschrift.ttf"
MONO = r"C:/Windows/Fonts/consolab.ttf"
MONOR = r"C:/Windows/Fonts/consola.ttf"


def ease_out(t):
    t = min(max(t, 0.0), 1.0)
    return 1 - (1 - t) ** 3


def ease_io(t):
    t = min(max(t, 0.0), 1.0)
    return 3 * t * t - 2 * t * t * t


def lerp(a, b, t):
    return a + (b - a) * t


_font_cache = {}


def font(path, size, weight=None):
    key = (path, size, weight)
    if key not in _font_cache:
        f = ImageFont.truetype(path, size)
        if weight:
            try:
                f.set_variation_by_name(weight)
            except Exception:
                pass
        _font_cache[key] = f
    return _font_cache[key]


@lru_cache(maxsize=500)
def line_img(text, path, size, weight, color, track, alpha=255):
    f = font(path, size, weight)
    track = round(track, 1)
    widths = [f.getlength(ch) for ch in text]
    total = int(sum(widths) + track * (len(text) - 1)) + 8
    asc, desc = f.getmetrics()
    hgt = asc + desc + 8
    img = Image.new("RGBA", (max(total, 1), hgt), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x = 4.0
    c = (color[0], color[1], color[2], alpha)
    for ch, wch in zip(text, widths):
        d.text((x, 4), ch, font=f, fill=c)
        x += wch + track
    return img


def put(canvas, img, x, y, alpha=1.0, dy=0):
    if alpha <= 0:
        return
    if alpha < 1.0:
        img = img.copy()
        img.putalpha(img.getchannel("A").point(lambda v: int(v * alpha)))
    canvas.alpha_composite(img, (int(x), int(y + dy)))


def hline(canvas, x0, y, x1, color, alpha=255, w=1):
    if x1 <= x0:
        return
    ImageDraw.Draw(canvas).rectangle([x0, y, x1, y + w - 1], fill=(color[0], color[1], color[2], alpha))


def frame_border(canvas, x, y, w, h, color, alpha=255, width=1):
    ImageDraw.Draw(canvas).rectangle([x, y, x + w - 1, y + h - 1],
                                    outline=(color[0], color[1], color[2], alpha), width=width)


def has_cjk(s):
    return any("\u4e00" <= ch <= "\u9fff" or ch in "，。；：？！·、—→「」（）" for ch in s)


def micro(canvas, text, x, y, color, alpha=255, size=19, track=5.0, path=None, weight=None):
    if path is None:
        path = SANS if has_cjk(text) else LATIN
    put(canvas, line_img(text, path, size, weight, color, track, alpha), x, y)


STILLS = {}


def load_still(name, w):
    if name not in STILLS:
        STILLS[name] = Image.open(os.path.join(P3, name + ".png")).convert("RGB")
    im = STILLS[name]
    h = int(im.height * w / im.width)
    return im.resize((w, h), Image.LANCZOS)


def ch_of(name, w):
    im = Image.open(os.path.join(P3, name + ".png"))
    return int(im.height * w / im.width)


def card(canvas, name, x, y, w, h, base, reveal=1.0, push=0.0, alpha=1.0, shadow=True, border=True):
    im = load_still(name, w)
    if push:
        pw, ph = int(im.width * (1 + push)), int(im.height * (1 + push))
        big = im.resize((pw, ph), Image.LANCZOS)
        im = big.crop(((pw - w) // 2, (ph - h) // 2, (pw - w) // 2 + w, (ph - h) // 2 + h))
    else:
        im = im.resize((w, h), Image.LANCZOS)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    layer.paste(im, (0, 0))
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w - 1, h - 1], radius=4, fill=255)
    layer.putalpha(mask)
    if reveal < 1.0:
        cut = int(w * ease_io(reveal))
        if cut <= 2:
            return
        layer = layer.crop((0, 0, cut, h))
    if shadow and reveal >= 0.96:
        sh = Image.new("RGBA", (w + 120, h + 120), (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle([60, 66, 60 + w, 66 + h], radius=6,
                                            fill=(0, 0, 0, 105 if base == "paper" else 150))
        sh = sh.filter(ImageFilter.GaussianBlur(26))
        if alpha < 1.0:
            sh.putalpha(sh.getchannel("A").point(lambda v: int(v * alpha)))
        canvas.alpha_composite(sh, (int(x) - 60, int(y) - 60))
    if alpha < 1.0:
        layer.putalpha(layer.getchannel("A").point(lambda v: int(v * alpha)))
    canvas.alpha_composite(layer, (int(x), int(y)))
    if border and reveal >= 0.98:
        frame_border(canvas, x, y, w, h, PAPER if base == "ink" else INK, 96 if base == "ink" else 44)


def caption(canvas, num, text, x, y, base, a=1.0):
    if a <= 0.02:
        return
    k = int(255 * min(1.0, a))
    c = PAPER if base == "ink" else INK
    micro(canvas, num, x, y, ACCENT, k, 18, 4)
    micro(canvas, text, x + 46, y, c, int(140 * min(1.0, a)), 18, 3)


MARGIN = 128


def base_canvas(kind):
    return Image.new("RGBA", (W, H), (INK if kind == "ink" else PAPER) + (255,))


def top_label(canvas, base, left, right):
    c = PAPER if base == "ink" else INK
    micro(canvas, left, MARGIN, 74, c, 120, 19, 6)
    if right:
        img = line_img(right, LATIN, 19, None, c, 6, 120)
        put(canvas, img, W - MARGIN - img.width, 74)
    hline(canvas, MARGIN, 118, W - MARGIN, c, 34)


def progress(canvas, base, p):
    c = PAPER if base == "ink" else INK
    hline(canvas, MARGIN, H - 52, MARGIN + int((W - 2 * MARGIN) * p), c, 46)


# ---------------- 场景 --------------

def sc_open(c, t, dur):
    top_label(c, "paper", "同砚 · STUDY MATE", "00 / 07")
    x, y = MARGIN + 8, 312
    l1 = line_img("看网课最大的浪费，", SERIF, 84, "Black", INK, -1)
    l2 = line_img("不是没听懂，", SERIF, 84, "Black", INK, -1)
    l3 = line_img("是看完就没了。", SERIF, 96, "Black", ACCENT, -1)
    p1 = ease_out((t - 0.35) / 0.8)
    p2 = ease_out((t - 1.05) / 0.8)
    p3 = ease_out((t - 1.85) / 0.9)
    put(c, l1, x, y, alpha=p1, dy=lerp(28, 0, p1))
    put(c, l2, x, y + 132, alpha=p2, dy=lerp(28, 0, p2))
    put(c, l3, x, y + 264, alpha=p3, dy=lerp(28, 0, p3))
    p4 = ease_io((t - 3.2) / 0.9)
    hline(c, x, y + 264 + 150, x + int(300 * p4), INK, 120, 3)
    p5 = ease_out((t - 3.6) / 0.9)
    put(c, line_img("同砚把一节课，变成记得住的东西。", SANS, 30, None, INK, 0.4, 170),
        x + 4, y + 264 + 196, alpha=p5)


def sc_read(c, t, dur):
    top_label(c, "ink", "一 · 读屏，不是录屏", "01 / 07")
    put(c, line_img("不存视频，只存结构。", SERIF, 54, "Bold", PAPER, -0.5), MARGIN + 4, 168,
        alpha=ease_out((t - 0.2) / 0.65))
    put(c, line_img("课件几页、字幕几段、说到哪个知识点，当场挂上时间码。", SANS, 27, None, SAGE, 0.5),
        MARGIN + 6, 244, alpha=ease_out((t - 0.5) / 0.7))
    cw = 800
    ch = ch_of("lib", cw)
    card(c, "lib", MARGIN + 4, 330, cw, ch, "ink", reveal=(t - 0.6) / 1.0, push=0.003 * t)
    caption(c, "01", "资料库 · 按课程聚合，每段字幕带时间码", MARGIN + 4, 330 + ch + 24, "ink",
            a=ease_out((t - 0.95) / 0.4))

    x2 = MARGIN + 4 + cw + 60
    cw2 = 660
    ch2 = ch_of("bub", cw2)
    card(c, "bub", x2, 330, cw2, ch2, "ink", reveal=(t - 1.5) / 1.0, push=0.003 * max(t - 0.9, 0))
    caption(c, "02", "看课时的悬浮卡 · 不占窗口、不打断", x2, 330 + ch2 + 24, "ink",
            a=ease_out((t - 1.85) / 0.4))

    p = ease_out((t - 5.8) / 0.8)
    put(c, line_img("省下的是磁盘，留下的是结构。", SERIF, 42, "Bold", PAPER, 0),
        MARGIN + 4, 878, alpha=p, dy=lerp(18, 0, p))


def sc_leave(c, t, dur):
    top_label(c, "paper", "二 · 一节课留下的东西", "02 / 07")
    put(c, line_img("一节课之后", SERIF, 46, "Bold", INK, -0.3), MARGIN + 4, 160,
        alpha=ease_out((t - 0.15) / 0.6))
    rows = [("段字幕", 1164), ("个知识点", 25), ("张课件", 23), ("轮复习", 4)]
    y0 = 312
    step = 100
    for i, (label, val) in enumerate(rows):
        rs = 0.8 + i * 0.62
        p = ease_out((t - rs) / 0.5)
        if p <= 0.01:
            continue
        y = y0 + i * step
        hline(c, MARGIN, y - 26, MARGIN + 700, INK, int(26 * p))
        n = int(round(val * ease_out((t - rs - 0.08) / 0.45)))
        num = line_img(str(n), MONO, 70, None, INK, 0, 255)
        lab = line_img(label, SERIF, 34, "Medium", INK, 0.5)
        put(c, num, MARGIN + 380 - num.width, y - num.height + 20, alpha=p)
        put(c, lab, MARGIN + 412, y - lab.height + 24, alpha=p)

    x2 = 1010
    cw = 520
    ch = ch_of("note", cw)
    card(c, "note", x2, 190, cw, ch, "paper", reveal=(t - 4.0) / 0.9, push=0.003 * max(t - 3.8, 0))
    caption(c, "01", "笔记本 · 摊在课件上看", x2, 190 + ch + 18, "paper", a=ease_out((t - 4.3) / 0.4))
    ch2 = ch_of("ai", cw)
    card(c, "ai", x2, 190 + ch + 92, cw, ch2, "paper", reveal=(t - 5.4) / 0.9, push=0.003 * max(t - 5.2, 0))
    caption(c, "02", "AI 对话 · 就着这道题答", x2, 190 + ch + 92 + ch2 + 18, "paper",
            a=ease_out((t - 5.7) / 0.4))

    p = ease_out((t - 9.0) / 0.8)
    put(c, line_img("问到哪一段，它答的就是那一秒。", SERIF, 44, "Bold", INK, 0),
        MARGIN + 4, 908, alpha=p, dy=lerp(18, 0, p))


def sc_ask(c, t, dur):
    top_label(c, "ink", "三 · 费曼讲解 + 追问", "03 / 07")
    lines = ("讲不出来，", "就是没学会。", "", "你用自己的话复述，", "它一句一句追着问。")
    x, y = MARGIN + 4, 176
    for i, s in enumerate(lines):
        if not s:
            continue
        p = ease_out((t - 0.15 - i * 0.30) / 0.7)
        put(c, line_img(s, SERIF, 46, "Medium", PAPER, 0), x, y + i * 72, alpha=p, dy=lerp(20, 0, p))
    p_ul = ease_io((t - 2.0) / 1.0)
    hline(c, x + 4, y + 72 * 4 + 66, x + 4 + int(420 * p_ul), ACCENT, 255, 3)

    cw = 840
    ch = ch_of("feyn", cw)
    card(c, "feyn", 860, 176, cw, ch, "ink", reveal=(t - 0.55) / 1.0, push=0.003 * t)
    caption(c, "01", "讲解 · 四个结构点，用你自己的话讲一遍", 860, 176 + ch + 22, "ink",
            a=ease_out((t - 0.9) / 0.4))

    p2 = ease_out((t - 4.4) / 0.8)
    put(c, line_img("答不上来的地方，它替你记下来。", SERIF, 46, "Bold", ACCENT, 0),
        x, 600, alpha=p2, dy=lerp(22, 0, p2))
    put(c, line_img("讲解记录：是什么 / 为什么 / 怎么用 / 易错点", SANS, 25, None, SAGE, 0.5),
        x + 2, 672, alpha=p2)

    for k in range(4):
        pk = ease_out((t - 7.4 - k * 0.2) / 0.5)
        if pk <= 0:
            continue
        cx = 860 + k * 168
        hline(c, cx, 806, cx + 132, PAPER, int(70 * pk))
        micro(c, "追问 %d" % (k + 1), cx, 820, PAPER, int(210 * pk), 22, 4)
    p3 = ease_out((t - 8.6) / 0.7)
    put(c, line_img("四轮问下来，没讲清的地方一个都跑不掉。", SANS, 24, None, SAGE, 0.5),
        864, 872, alpha=p3)


def sc_review(c, t, dur):
    top_label(c, "paper", "四 · 四轮间隔复习", "04 / 07")
    put(c, line_img("复习不是重看。", SERIF, 58, "Bold", INK, -0.5), MARGIN + 4, 158,
        alpha=ease_out((t - 0.1) / 0.55))
    put(c, line_img("线索 → 导图 → 复述 → 记录。", SERIF, 32, "Medium", INK, 0), MARGIN + 4, 232,
        alpha=ease_out((t - 0.4) / 0.65))
    names = [("clue", "01", "线索推理 · 候选串成链"), ("map", "02", "思维导图 · 十九节点"),
             ("panel", "03", "讲解记录 · 追问与补充")]
    cw = 500
    ch = ch_of("clue", cw)
    gap = 26
    x0 = MARGIN + 4
    y0 = 340
    for name, num, cap, i in [(n[0], n[1], n[2], k) for k, n in enumerate(names)]:
        p = ease_out((t - [1.6, 3.4, 5.4][i]) / 0.85)
        if p <= 0:
            continue
        card(c, name, x0 + i * (cw + gap), y0, cw, ch, "paper", reveal=p,
             push=0.003 * max(t - i, 0), alpha=min(1.0, p * 1.6))
        caption(c, num, cap, x0 + i * (cw + gap), y0 + ch + 22, "paper", a=p)
    p5 = ease_io((t - 7.2) / 1.1)
    tx0, ty, tw = MARGIN + 4, 872, 640
    if p5 > 0:
        hline(c, tx0, ty, tx0 + int(tw * p5), INK, 90, 1)
        for i, lab in enumerate(("D+1", "D+3", "D+7", "D+15")):
            fx = tx0 + int(tw * (0.0 + 0.31 * i))
            if fx > tx0 + tw * p5:
                continue
            hline(c, fx, ty - 8, fx, INK, 110, 2)
            micro(c, lab, fx - 8, ty + 18, INK, 120, 18, 2.5)
    p = ease_out((t - 8.4) / 0.8)
    put(c, line_img("隔一天、隔三天、隔七天、隔十五天，把你叫回来。", SANS, 26, None, INK, 0.4, 200),
        tx0 + 700, ty - 10, alpha=p)


def sc_local(c, t, dur):
    top_label(c, "ink", "五 · 本地优先", "05 / 07")
    put(c, line_img("跑在你自己机器上", SERIF, 78, "Black", PAPER, -1), MARGIN + 4, 268,
        alpha=ease_out((t - 0.15) / 0.75), dy=lerp(26, 0, ease_out((t - 0.15) / 0.75)))
    p2 = ease_out((t - 0.85) / 0.75)
    put(c, line_img("一个字节都不出机。", SERIF, 78, "Black", ACCENT, -1), MARGIN + 4, 384,
        alpha=p2, dy=lerp(26, 0, p2))
    p3 = ease_io((t - 1.8) / 0.9)
    hline(c, MARGIN + 4, 520, MARGIN + 4 + int(260 * p3), PAPER, 120, 3)

    specs = [("ACCOUNT", "不需要登录"), ("UPLOAD", "课件不上传"),
             ("RUNTIME", "Electron + 本机 Node core"), ("LICENSE", "MIT")]
    x, y = 1046, 268
    for i, (k, v) in enumerate(specs):
        p = ease_out((t - 1.1 - i * 0.95) / 0.55)
        if p <= 0:
            continue
        hline(c, x, y - 16, W - MARGIN, PAPER, int(28 * p))
        micro(c, k, x, y, SAGE, int(255 * p), 18, 5)
        put(c, line_img(v, SANS, 27, None, PAPER, 0.4), x, y + 30, alpha=p)
        y += 116
    p4 = ease_out((t - 4.8) / 0.8)
    put(c, line_img("看课、提问、复习，都在这台机器上闭环。", SANS, 27, None, SAGE, 0.5),
        MARGIN + 6, 640, alpha=p4)


def sc_repo(c, t, dur):
    top_label(c, "paper", "六 · 开源", "06 / 07")
    put(c, line_img("代码全在 GitHub。", SERIF, 50, "Bold", INK, -0.5), MARGIN + 4, 168,
        alpha=ease_out((t - 0.1) / 0.55))
    micro(c, "github.com/niuniuxx103/StudyMate", MARGIN + 6, 236, INK, 120, 19, 3, MONOR)
    cw = 720
    ch = ch_of("repo", cw)
    card(c, "repo", MARGIN + 4, 310, cw, ch, "paper", reveal=(t - 0.45) / 0.85)
    caption(c, "01", "仓库 · MIT", MARGIN + 4, 310 + ch + 20, "paper", a=ease_out((t - 0.75) / 0.4))
    card(c, "rel", MARGIN + 4 + cw + 40, 310, cw, ch, "paper", reveal=(t - 0.75) / 0.85)
    caption(c, "02", "Release · v0.6.42 · Windows x64", MARGIN + 4 + cw + 40, 310 + ch + 20, "paper",
            a=ease_out((t - 1.05) / 0.4))
    p = ease_out((t - 2.4) / 0.7)
    put(c, line_img("装完就能用。", SANS, 28, None, INK, 0.4), MARGIN + 4, 310 + ch + 84, alpha=p)


def sc_brand(c, t, dur):
    logo = line_img("同砚", SERIF, 180, "Black", PAPER, 42)
    put(c, logo, (W - logo.width) // 2, 320, alpha=ease_out((t - 0.05) / 0.85),
        dy=lerp(24, 0, ease_out((t - 0.05) / 0.85)))
    p2 = ease_out((t - 0.75) / 0.85)
    sub = line_img("S T U D Y   M A T E", LATIN, 23, None, SAGE, 12)
    put(c, sub, (W - sub.width) // 2, 604, alpha=p2)
    p3 = ease_io((t - 1.3) / 0.9)
    wv = 280
    hline(c, (W - wv) // 2, 660, (W - wv) // 2 + int(wv * p3), PAPER, 90, 1)
    p4 = ease_out((t - 1.6) / 0.85)
    t1 = line_img("v0.6.42   ·   MIT   ·   本地优先", SANS, 24, None, PAPER, 1.2, 210)
    put(c, t1, (W - t1.width) // 2, 694, alpha=p4)
    t2 = line_img("github.com/niuniuxx103/StudyMate", MONOR, 21, None, SAGE, 0.6, 190)
    put(c, t2, (W - t2.width) // 2, 742, alpha=p4)
    if t > dur - 0.9:
        k = min(1.0, (t - (dur - 0.9)) / 0.9)
        c.alpha_composite(Image.new("RGBA", (W, H), INK + (int(255 * k * 0.5),)))


# ---------------- 时间轴 --------------

VO_LEAD = [0.35, 0.55, 0.55, 0.55, 0.55, 0.55, 0.45]
VO_TAIL = [2.6, 1.6, 1.6, 1.6, 1.7, 1.5, 0.9]
VOS = ["p1.wav", "p2.wav", "p3.wav", "p4.wav", "p5.wav", "p6.wav", "p7.wav"]
KINDS = ["paper", "ink", "paper", "ink", "paper", "ink", "paper"]
FUNCS = [sc_open, sc_read, sc_leave, sc_ask, sc_review, sc_local, sc_repo]
BRAND_DUR = 3.6


def wav_len(p):
    with wave.open(p) as w:
        return w.getnframes() / w.getframerate()


def build_timing():
    items = []
    for i, v in enumerate(VOS):
        d = wav_len(os.path.join(VO, v))
        items.append((d, i))
    scenes, starts = [], []
    t = 0.0
    for d, i in items:
        dur = VO_LEAD[i] + d + VO_TAIL[i]
        starts.append(t)
        scenes.append((t, t + dur, KINDS[i], FUNCS[i], i))
        t += dur
    starts.append(t)
    scenes.append((t, t + BRAND_DUR, "ink", sc_brand, 7))
    t += BRAND_DUR
    return scenes, starts, t


SCENES, STARTS, TOTAL = build_timing()


def make_audio(path):
    """逐段配音做音高归一 + 响度归一，按场景起点铺进同一条静音轨。"""
    sr = 48000
    N = int(TOTAL * sr) + sr
    buf = np.zeros(N, dtype=np.float32)
    for i, v in enumerate(VOS):
        src = os.path.join(VO, v)
        tmp = os.path.join(VO, "_q%d.wav" % i)
        a = read_wav(src)
        f0 = f0_med(a, sr)
        ratio = min(1.10, max(0.88, 116.0 / f0)) if f0 > 60 else 1.0
        af = ("asetrate=%d,aresample=%d,atempo=%.5f,loudnorm=I=-17:LRA=9:TP=-2" %
              (int(sr * ratio), sr, 1.0 / ratio))
        subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src,
                        "-af", af, "-ac", "1", "-ar", str(sr), "-c:a", "pcm_s16le", tmp], check=True)
        x = read_wav(tmp)
        at = int((STARTS[i] + VO_LEAD[i]) * sr)
        n = min(len(x), N - at)
        buf[at:at + n] += x[:n]
        print("vo", i, "f0=%.0f ratio=%.3f len=%.2f" % (f0, ratio, len(x) / sr), flush=True)

    # 三处极轻的纸页声，落在换幕的接缝上
    rng = np.random.default_rng(5)
    for k in (1, 3, 5):
        at = int(STARTS[k] * sr)
        n = int(0.30 * sr)
        tt = np.arange(n) / sr
        x = rng.normal(0, 1, n).astype(np.float32)
        hp = np.zeros(n, dtype=np.float32)
        prev = 0.0
        for j in range(n):
            hp[j] = 0.86 * (hp[j - 1] if j else 0) + 0.86 * (x[j] - prev)
            prev = x[j]
        b = 1 - np.exp(-2 * np.pi * 5000 / sr)
        lp = np.zeros(n, dtype=np.float32)
        for j in range(1, n):
            lp[j] = lp[j - 1] + b * (hp[j] - lp[j - 1])
        env = np.exp(-tt * 9.0) * (1 - np.exp(-tt * 260))
        buf[at:at + n] += (lp * env * 0.05).astype(np.float32)

    buf = np.clip(buf, -1, 1)
    st = np.stack([buf, buf], axis=1)
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((st * 32767).astype("<i2").tobytes())
    print("audio", path, round(len(buf) / sr, 2), flush=True)


def read_wav(p):
    with wave.open(p) as w:
        sw = w.getsampwidth()
        raw = w.readframes(w.getnframes())
        ch = w.getnchannels()
        sr = w.getframerate()
    if sw == 2:
        a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    else:
        a = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2 ** 31
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a


def f0_med(a, sr):
    vals, win, hop = [], int(sr * 0.04), int(sr * 0.02)
    lo, hi = int(sr / 300), int(sr / 70)
    for i in range(0, len(a) - win - hi, hop):
        x = a[i:i + win + hi]
        if np.sqrt(np.mean(x ** 2)) < 0.02:
            continue
        x = x - x.mean()
        ac = np.correlate(x, x, "full")[win + hi - 1:]
        seg = ac[lo:hi]
        if len(seg) == 0:
            continue
        k = int(np.argmax(seg)) + lo
        if ac[k] > 0.3 * ac[0]:
            vals.append(sr / k)
    return float(np.median(vals)) if vals else 0.0


# ---------------- 合成 --------------

_noise_tiles = [np.random.default_rng(7 + i).normal(0, 1, (H // 2, W // 2)).astype(np.float32) for i in range(6)]
_vy, _vx = np.mgrid[0:H, 0:W].astype(np.float32)
_r = np.sqrt(((_vx - W / 2) / (W / 2)) ** 2 + ((_vy - H / 2) / (H / 2)) ** 2)
_vign = np.clip(1.0 - 0.13 * np.clip((_r - 0.55) / 0.95, 0, 1) ** 1.5, 0, 1)[..., None]


def compose_scene(kind, fn, tl, dur, p):
    c = base_canvas(kind)
    fn(c, tl, dur)
    progress(c, kind, p)
    return c


def frame_at(t, fi):
    idx = -1
    for i, (s, e, kind, fn, _) in enumerate(SCENES):
        if s <= t < e:
            idx = i
            break
    if idx >= 0:
        s, e, kind, fn, _ = SCENES[idx]
        c = compose_scene(kind, fn, t - s, e - s, min(1.0, t / TOTAL))
        WIPE = 0.42
        if idx + 1 < len(SCENES) and t > e - WIPE:
            nxt = SCENES[idx + 1]
            b = compose_scene(nxt[2], nxt[3], 0, nxt[1] - nxt[0], min(1.0, t / TOTAL))
            k = ease_io((t - (e - WIPE)) / WIPE)
            seam = int(W * k)
            c.paste(b.crop((0, 0, seam, H)), (0, 0))
            hline(c, max(seam - 2, 0), 0, seam, ACCENT if nxt[2] == "ink" else INK, 220, 2)
    else:
        c = base_canvas("ink")

    arr = np.asarray(c.convert("RGB"), dtype=np.float32)
    n = _noise_tiles[fi % len(_noise_tiles)]
    oy = (fi * 37) % (H // 2)
    ox = (fi * 91) % (W // 2)
    n = np.roll(np.roll(n, oy, axis=0), ox, axis=1)
    n = np.repeat(np.repeat(n, 2, axis=0), 2, axis=1)[:H, :W]
    arr += arr * (n[..., None] * 0.012) + n[..., None] * 1.1
    arr *= _vign
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def dump_stills(times):
    for t in times:
        frame_at(t, int(t * FPS)).save(os.path.join(P3, "p4still_%05.2f.png" % t))
        print("still", round(t, 2), flush=True)


def render(path):
    cmd = ["ffmpeg", "-y", "-hide_banner", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", "%dx%d" % (W, H), "-r", str(FPS), "-i", "-",
           "-c:v", "libx264", "-crf", "16", "-preset", "slow",
           "-pix_fmt", "yuv420p", "-g", "120", path]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    n = int(TOTAL * FPS)
    for fi in range(n):
        p.stdin.write(frame_at(fi / FPS, fi).tobytes())
        if fi % 900 == 0:
            print("frame", fi, "/", n, flush=True)
    p.stdin.close()
    p.wait()
    print("done", path, flush=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "stills":
        dump_stills([4.0, 7.4, 12.0, 17.5, 22.0, 30.0, 36.0, 44.0, 52.0, 58.0, 66.0, 71.0, 75.0, 78.0])
    else:
        make_audio(os.path.join(P3, "vo4.wav"))
        raw = os.path.join(P3, "v4-raw.mp4")
        render(raw)
        out = os.path.join(ROOT, "02-宣传片-成片-v4.mp4")
        subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-i", raw, "-i", os.path.join(P3, "vo4.wav"),
                        "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                        "-c:a", "aac", "-b:a", "192k", "-shortest",
                        "-movflags", "+faststart", out], check=True)
        print("TOTAL", round(TOTAL, 2), out, flush=True)
