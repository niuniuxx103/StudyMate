#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""同砚 · 宣传片 v3（60s 排版驱动版）

设计语言：
  两色版面（墨 ink / 纸 paper）+ 铜色 accent，只做一套字体层级：
  Noto Serif SC 特粗（中文标题）· Bahnschrift/Segoe（英文小标，宽字距）· Consolas（数字/编号）
  运动只有四种：升起淡入、字距收紧、横向幕布擦除、静帧缓推。不用渐变、光晕、粒子。
"""
import os, sys, math, json, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops
from functools import lru_cache

W, H = 1920, 1080
FPS = 60
ROOT = r"D:\伴学\release\video"
P3 = os.path.join(ROOT, "out", "p3")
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


# ---------- 基础 ----------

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


@lru_cache(maxsize=400)
def line_img(text, path, size, weight, color, track, alpha=255):
    """按字距渲染一行字，返回 RGBA（含极小边距）。"""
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
        a = img.getchannel("A").point(lambda v: int(v * alpha))
        img.putalpha(a)
    canvas.alpha_composite(img, (int(x), int(y + dy)))


def hline(canvas, x0, y, x1, color, alpha=255, w=1):
    if x1 <= x0:
        return
    d = ImageDraw.Draw(canvas)
    d.rectangle([x0, y, x1, y + w - 1], fill=(color[0], color[1], color[2], alpha))


def frame_border(canvas, x, y, w, h, color, alpha=255, width=1):
    d = ImageDraw.Draw(canvas)
    d.rectangle([x, y, x + w - 1, y + h - 1], outline=(color[0], color[1], color[2], alpha), width=width)


def has_cjk(s):
    return any("\u4e00" <= ch <= "\u9fff" or ch in "，。；：？！·、—→「」（）" for ch in s)


def micro(canvas, text, x, y, color, alpha=255, size=19, track=5.0, path=None, weight=None):
    if path is None:
        path = SANS if has_cjk(text) else LATIN
    put(canvas, line_img(text, path, size, weight, color, track, alpha), x, y)


# ---------- 素材 ----------

STILLS = {}


def load_still(name, w):
    if name not in STILLS:
        p = os.path.join(P3, name + ".png")
        im = Image.open(p).convert("RGB")
        STILLS[name] = im
    im = STILLS[name]
    h = int(im.height * w / im.width)
    return im.resize((w, h), Image.LANCZOS)


def card(canvas, name, x, y, w, h, base, reveal=1.0, push=0.0, alpha=1.0, shadow=True, border=True):
    """把截图装进卡片：缓推 + 横向幕布揭示 + 纸面阴影。"""
    im = load_still(name, w)
    if push:
        pw = int(im.width * (1 + push))
        ph = int(im.height * (1 + push))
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

    if shadow:
        sh = Image.new("RGBA", (w + 120, h + 120), (0, 0, 0, 0))
        d = ImageDraw.Draw(sh)
        d.rounded_rectangle([60, 66, 60 + w, 66 + h], radius=6, fill=(0, 0, 0, 105 if base == "paper" else 150))
        sh = sh.filter(ImageFilter.GaussianBlur(26))
        if alpha < 1.0:
            sh.putalpha(sh.getchannel("A").point(lambda v: int(v * alpha)))
        canvas.alpha_composite(sh, (int(x) - 60, int(y) - 60))

    if alpha < 1.0:
        layer.putalpha(layer.getchannel("A").point(lambda v: int(v * alpha)))
    canvas.alpha_composite(layer, (int(x), int(y)))
    if border and reveal >= 0.98:
        frame_border(canvas, x, y, w, h, PAPER if base == "ink" else INK, 60 if base == "ink" else 40)


def caption(canvas, num, text, x, y, base):
    c = PAPER if base == "ink" else INK
    micro(canvas, num, x, y, ACCENT, 255, 18, 4)
    micro(canvas, text, x + 46, y, c, 140, 18, 3)


# ---------- 版面骨架 ----------

MARGIN = 128


def base_canvas(kind):
    if kind == "ink":
        c = Image.new("RGBA", (W, H), INK + (255,))
    else:
        c = Image.new("RGBA", (W, H), PAPER + (255,))
    return c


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


# ---------- 场景 ----------

def sc_open(c, t, dur):
    """0.0-5.6 开场：两行标题从槽里升起。"""
    top_label(c, "paper", "同砚 · STUDY MATE", None)
    x, y = MARGIN + 8, 330
    l1 = line_img("看网课的时候，", SERIF, 104, "Black", INK, -1)
    l2 = line_img("旁边有人。", SERIF, 104, "Black", INK, -1)
    p1 = ease_out((t - 0.55) / 0.85)
    p2 = ease_out((t - 1.35) / 0.85)
    put(c, l1, x, y + lerp(34, 0, p1), alpha=p1)
    put(c, l2, x, y + 168 + lerp(34, 0, p2), alpha=p2)
    # 铜色短横线，从 0 画到 260
    p3 = ease_io((t - 2.3) / 0.9)
    hline(c, x, y + 168 + 214, x + int(260 * p3), ACCENT, 255, 3)
    # 右下角一行小注
    p4 = ease_out((t - 3.0) / 0.9)
    put(c, line_img("把一节课，变成可以复习的东西。", SANS, 28, None, INK, 0, 150), x + 4, y + 168 + 258, alpha=p4)


def sc_numbers(c, t, dur):
    """5.6-13.2 结课之后留下的四样东西。"""
    top_label(c, "ink", "一节课之后", "01 / 06")
    put(c, line_img("它留下四样东西", SERIF, 56, "Bold", PAPER, -0.5), MARGIN + 4, 172,
        alpha=ease_out((t - 0.2) / 0.7))
    rows = [("段字幕", 1164, "从原片切到每一秒"), ("个知识点", 25, "挂在时间锚点上"),
            ("张课件", 23, "整页保真"), ("轮复习", 4, "D+1 / D+3 / D+7 / D+15")]
    y0 = 424
    step = 148
    for i, (label, val, note_txt) in enumerate(rows):
        rs = 0.55 + i * 0.34
        p = ease_out((t - rs) / 0.55)
        y = y0 + i * step
        if p <= 0.01:
            continue
        hline(c, MARGIN, y - 30, W - MARGIN, PAPER, int(22 * p))
        # 数字：等宽，右对齐到 560；与右侧标签底边对齐
        n = int(round(val * ease_out((t - rs - 0.1) / 0.5)))
        num = line_img(str(n), MONO, 96, None, PAPER, 0, 255)
        lab = line_img(label, SERIF, 44, "Medium", PAPER, 0.5, 255)
        note = line_img(note_txt, SANS, 23, None, SAGE, 0.4, int(255 * 0.95))
        base_y = y + 40
        put(c, num, 560 - num.width, base_y - num.height + 12, alpha=p)
        put(c, lab, 600, base_y - lab.height, alpha=p)
        put(c, note, 602, base_y + 16, alpha=p * 0.95)


def sc_screen(c, t, dur):
    """13.2-21.6 它读你的屏幕。"""
    top_label(c, "paper", "它读你的屏幕", "02 / 06")
    put(c, line_img("字幕、课件、你说的话", SERIF, 50, "Medium", INK, 0), MARGIN + 4, 214,
        alpha=ease_out((t - 0.2) / 0.6))
    put(c, line_img("都落在同一秒上。", SERIF, 50, "Medium", INK, 0), MARGIN + 4, 286,
        alpha=ease_out((t - 0.45) / 0.6))
    cw = 900
    ch = int(cw * 1600 / 2560)
    card(c, "lib", 860, 372, cw, ch, "paper", reveal=(t - 0.55) / 1.1, push=0.004 * t)
    caption(c, "01", "资料库 · 1164 段字幕 / 25 个知识点", 860, 372 + ch + 24, "paper")
    p = ease_out((t - 1.9) / 0.7)
    put(c, line_img("你问到哪一段，它答的就是那一段。", SANS, 30, None, INK, 0.3, int(255 * p)),
        MARGIN + 4, 792, alpha=p)


def sc_ask(c, t, dur):
    """21.6-31.2 费曼：一句话被追问。"""
    top_label(c, "ink", "费曼讲解", "03 / 06")
    lines = ("扩出来的词，", "如果不在对面集合里，", "就得先确认它在总词表里，", "才能放进下一层？")
    x, y = MARGIN + 4, 186
    for i, s in enumerate(lines):
        p = ease_out((t - 0.15 - i * 0.34) / 0.7)
        put(c, line_img(s, SERIF, 48, "Medium", PAPER, 0), x, y + i * 76, alpha=p, dy=lerp(20, 0, p))
    p_ul = ease_io((t - 1.8) / 1.0)
    hline(c, x + 4, y + 76 * 3 + 72, x + 4 + int(560 * p_ul), ACCENT, 255, 3)

    cw = 880
    ch = int(cw * 1600 / 2560)
    card(c, "feyn", 880, 186, cw, ch, "ink", reveal=(t - 0.55) / 1.0, push=0.004 * t)
    caption(c, "02", "四轮问答 · 每一问都指向没讲清的地方", 880, 186 + ch + 22, "ink")

    p2 = ease_out((t - 4.3) / 0.8)
    if p2 > 0:
        put(c, line_img("先查总词表；取用即删。", SERIF, 50, "Bold", ACCENT, 0), x, 596, alpha=p2, dy=lerp(24, 0, p2))
        put(c, line_img("答不上来的地方，它替你记下来。", SANS, 26, None, SAGE, 0.5), x + 2, 668, alpha=p2)


def sc_review(c, t, dur):
    """31.2-40.4 复习不是重看，是四轮。"""
    top_label(c, "paper", "复习", "04 / 06")
    put(c, line_img("复习不是重看。", SERIF, 58, "Bold", INK, -0.5), MARGIN + 4, 168,
        alpha=ease_out((t - 0.1) / 0.6))
    put(c, line_img("是四轮：线索 → 导图 → 复述 → 记录。", SERIF, 34, "Medium", INK, 0), MARGIN + 4, 246,
        alpha=ease_out((t - 0.4) / 0.7))
    names = [("clue", "01", "线索推理 · 四条线索串成骨架", 0), ("map", "02", "思维导图 · 十九个节点", 1),
             ("panel", "03", "讲解记录 · 追问与补充", 2)]
    cw = 536
    ch = int(cw * 1600 / 2560)
    gap = 24
    x0 = MARGIN + 4
    y0 = 380
    for name, num, cap, i in names:
        p = ease_out((t - 0.7 - i * 0.30) / 0.9)
        if p <= 0:
            continue
        card(c, name, x0 + i * (cw + gap), y0, cw, ch, "paper", reveal=p, push=0.004 * max(t - i, 0), alpha=min(1.0, p * 1.6))
        caption(c, num, cap, x0 + i * (cw + gap), y0 + ch + 22, "paper")
    p4 = ease_out((t - 2.4) / 0.8)
    put(c, line_img("看懂了，才算学过。", SANS, 28, None, INK, 0.4), MARGIN + 4, 782, alpha=p4)
    # 间隔重复的刻度线：D+1 / D+3 / D+7 / D+15
    p5 = ease_io((t - 3.0) / 1.2)
    tx0, ty, tw = MARGIN + 4, 902, 620
    if p5 > 0:
        hline(c, tx0, ty, tx0 + int(tw * p5), INK, 90, 1)
        for i, lab in enumerate(("D+1", "D+3", "D+7", "D+15")):
            fx = tx0 + int(tw * (0.0 + 0.31 * i))
            if fx > tx0 + tw * p5:
                continue
            hline(c, fx, ty - 8, fx, INK, 110, 2)
            micro(c, lab, fx - 8, ty + 18, INK, 120, 18, 2.5)


def sc_local(c, t, dur):
    """40.4-48.4 全部留在本机。"""
    top_label(c, "ink", "本地优先", "05 / 06")
    put(c, line_img("课件和复习数据", SERIF, 88, "Black", PAPER, -1), MARGIN + 4, 300,
        alpha=ease_out((t - 0.15) / 0.8), dy=lerp(28, 0, ease_out((t - 0.15) / 0.8)))
    p2 = ease_out((t - 0.95) / 0.8)
    put(c, line_img("都留在本机。", SERIF, 88, "Black", PAPER, -1), MARGIN + 4, 424, alpha=p2, dy=lerp(28, 0, p2))
    p3 = ease_io((t - 1.9) / 1.0)
    hline(c, MARGIN + 4, 566, MARGIN + 4 + int(288 * p3), ACCENT, 255, 3)

    specs = [("LICENSE", "MIT"), ("RUNTIME", "Electron + 本地 Node core"), ("ACCOUNT", "不需要登录"),
             ("PLATFORM", "Windows x64")]
    x = 1076
    y = 300
    for i, (k, v) in enumerate(specs):
        p = ease_out((t - 1.6 - i * 0.26) / 0.6)
        if p <= 0:
            continue
        hline(c, x, y - 18, W - MARGIN, PAPER, int(30 * p))
        micro(c, k, x, y, SAGE, int(255 * p), 19, 5)
        put(c, line_img(v, SANS, 30, None, PAPER, 0.4, int(255 * p)), x, y + 34, alpha=p)
        y += 128


def sc_repo(c, t, dur):
    """48.4-55.0 开源。"""
    top_label(c, "paper", "开源仓库", "06 / 06")
    put(c, line_img("代码全在 GitHub。", SERIF, 52, "Bold", INK, -0.5), MARGIN + 4, 176,
        alpha=ease_out((t - 0.1) / 0.6))
    micro(c, "github.com/niuniuxx103/StudyMate", MARGIN + 6, 250, INK, 120, 20, 3, MONOR)
    cw = 810
    ch = int(cw * 1600 / 2560)
    card(c, "repo", MARGIN + 2, 336, cw, ch, "paper", reveal=(t - 0.5) / 0.9)
    caption(c, "01", "仓库 · MIT · 8 commits", MARGIN + 2, 336 + ch + 20, "paper")
    card(c, "rel", MARGIN + 2 + cw + 36, 336, cw, ch, "paper", reveal=(t - 0.8) / 0.9)
    caption(c, "02", "Release · v0.6.42 · Windows x64", MARGIN + 2 + cw + 36, 336 + ch + 20, "paper")
    p = ease_out((t - 2.6) / 0.7)
    put(c, line_img("装完就能用。", SANS, 30, None, INK, 0.4), MARGIN + 4, 900, alpha=p)


def sc_brand(c, t, dur):
    """55.0-60.0 尾卡。"""
    logo = line_img("同砚", SERIF, 190, "Black", PAPER, 45)
    put(c, logo, (W - logo.width) // 2, 330, alpha=ease_out((t - 0.05) / 0.9),
        dy=lerp(26, 0, ease_out((t - 0.05) / 0.9)))
    p2 = ease_out((t - 0.85) / 0.9)
    micro_ = line_img("S T U D Y   M A T E", LATIN, 24, None, SAGE, 12)
    put(c, micro_, (W - micro_.width) // 2, 630, alpha=p2)
    p3 = ease_io((t - 1.5) / 1.0)
    w = 300
    hline(c, (W - w) // 2, 690, (W - w) // 2 + int(w * p3), PAPER, 90, 1)
    p4 = ease_out((t - 1.8) / 0.9)
    t1 = line_img("v0.6.42   ·   MIT   ·   本地优先", SANS, 25, None, PAPER, 1.2, 210)
    put(c, t1, (W - t1.width) // 2, 726, alpha=p4)
    t2 = line_img("github.com/niuniuxx103/StudyMate", MONOR, 22, None, SAGE, 0.6, 190)
    put(c, t2, (W - t2.width) // 2, 776, alpha=p4)
    # 结尾渐隐到墨色
    if t > dur - 0.7:
        k = min(1.0, (t - (dur - 0.7)) / 0.7)
        veil = Image.new("RGBA", (W, H), INK + (int(255 * k * 0.55),))
        c.alpha_composite(veil)


SCENES = [
    (0.55, 5.6, "paper", sc_open),
    (5.6, 13.2, "ink", sc_numbers),
    (13.2, 21.6, "paper", sc_screen),
    (21.6, 31.2, "ink", sc_ask),
    (31.2, 40.4, "paper", sc_review),
    (40.4, 48.4, "ink", sc_local),
    (48.4, 55.0, "paper", sc_repo),
    (55.0, 60.0, "ink", sc_brand),
]
TOTAL = 60.0


# ---------- 合成 ----------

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
    # 找当前场景
    idx = -1
    for i, (s, e, kind, fn) in enumerate(SCENES):
        if s <= t < e:
            idx = i
            break
    if idx >= 0:
        s, e, kind, fn = SCENES[idx]
        c = compose_scene(kind, fn, t - s, e - s, min(1.0, t / TOTAL))
        # 场景交接处的横向幕布（0.42s）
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

    # 抠像：轻微锐度 + 颗粒 + 暗角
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
        img = frame_at(t, int(t * FPS))
        img.save(os.path.join(P3, "still_%05.2f.png" % t))
        print("still", t, flush=True)


def render(path):
    cmd = ["ffmpeg", "-y", "-hide_banner", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", "%dx%d" % (W, H), "-r", str(FPS), "-i", "-",
           "-an", "-c:v", "libx264", "-crf", "16", "-preset", "slow",
           "-pix_fmt", "yuv420p", "-g", "120", path]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    n = int(TOTAL * FPS)
    for fi in range(n):
        img = frame_at(fi / FPS, fi)
        p.stdin.write(img.tobytes())
        if fi % 600 == 0:
            print("frame", fi, "/", n, flush=True)
    p.stdin.close()
    p.wait()
    print("done", path, flush=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "stills":
        dump_stills([2.5, 4.8, 9.0, 12.0, 17.5, 20.0, 25.0, 29.5, 34.0, 38.5, 44.0, 47.5, 52.0, 57.5])
    else:
        out = os.path.join(ROOT, "02-宣传片-成片-v3.mp4")
        render(out)
