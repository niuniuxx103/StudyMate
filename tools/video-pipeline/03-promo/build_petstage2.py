"""同砚 · 墨墨演示台 v2

在 v1 基础上补三件事：
1. 表情：换成产品里的 face + mouth 素材（momo_face.py），八个动作各有脸；
2. 星球形态：按 products 的 molingAvatar='planet' 复刻（planet.py）；
3. 悬浮窗：气泡 + 重点笔记 + 笔记本 + AI 问答，四个都不落。

运行：python build_petstage2.py --still   → 出七张关键帧
      python build_petstage2.py           → 渲 mp4
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).parent))
import momo_face as mf
import petstage_core as pc
import planet

W, H, FPS = pc.W, pc.H, pc.FPS
FLOOR = pc.FLOOR
PAPER, INK, COPPER, MINT = pc.PAPER, pc.INK, pc.COPPER, pc.MINT
OUT = Path(r"D:\伴学\release\video\out\petstage")
OUT.mkdir(parents=True, exist_ok=True)
FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"

# ---------------------------------------------------------------- 脸

# 动作 → (face 键, 嘴型, 嘴宽系数)
# 动作 → (眼型, 嘴型, 嘴宽系数)。眼型见 momo_face.EYE_MODE
ACTION_FACE = {
    "hello": ("smile", "grin", 1.00),
    "hop": ("surprise", "tinyo", 0.75),
    "think": ("think", "small", 0.85),
    "nap": ("sleep", "closed", 1.00),
    "cheer": ("smile", "grin", 1.00),
    "shy": ("smile", "smile", 0.95),
    "oops": ("open", "closed", 1.00),
    "pat": ("smile", "smile", 0.95),
}
IDLE_FACE = ("open", "smile", 0.95)


class Momo2(pc.Momo):
    def __init__(self):
        self.faces = {k: mf.face2(*v) for k, v in ACTION_FACE.items()}
        self.faces["idle"] = mf.face2(*IDLE_FACE)
        self.base = self.faces["idle"]

    def use(self, key):
        self.base = self.faces.get(key, self.faces["idle"])


# ---------------------------------------------------------------- 动作

ACTIONS = {
    "hello": {"dur": 1.8, "label": "打招呼", "en": "hello",
              "keys": [(0, {}), (0.18, {"tiltz": 0.30, "squash": -0.06}),
                       (0.34, {"tiltz": -0.08, "lift": 0.045}), (0.5, {"tiltz": 0.30, "squash": -0.06}),
                       (0.66, {"tiltz": -0.08, "lift": 0.045}), (1, {"tiltz": 0.0})]},
    "hop": {"dur": 1.6, "label": "惊喜弹跳", "en": "hop",
            "keys": [(0, {}), (0.14, {"squash": -0.16, "lift": -0.02}), (0.3, {"squash": 0.12, "lift": 0.16}),
                     (0.46, {"squash": 0.05, "lift": 0.10}), (0.62, {"squash": -0.14, "lift": -0.03}),
                     (0.78, {"squash": 0.04, "lift": 0.04}), (1, {})]},
    "think": {"dur": 2.2, "label": "思考", "en": "think",
              "keys": [(0, {"tiltz": 0.18, "tiltx": 0.10}), (0.3, {"tiltz": 0.34, "tiltx": 0.16}),
                       (0.55, {"tiltz": 0.28, "tiltx": 0.12}), (0.78, {"tiltz": 0.38, "tiltx": 0.16}),
                       (1, {"tiltz": 0.18, "tiltx": 0.10})]},
    "nap": {"dur": 2.2, "label": "打盹", "en": "nap",
            "keys": [(0, {"tiltz": -0.06, "tiltx": 0.10, "lift": -0.018, "squash": -0.06}),
                     (0.35, {"tiltz": -0.20, "tiltx": 0.28, "lift": -0.035, "squash": -0.075}),
                     (0.6, {"tiltz": -0.07, "tiltx": 0.10, "lift": -0.020, "squash": -0.062}),
                     (0.85, {"tiltz": -0.22, "tiltx": 0.30, "lift": -0.040, "squash": -0.08}),
                     (1, {"tiltz": -0.06, "tiltx": 0.10, "lift": -0.018, "squash": -0.06})]},
    "cheer": {"dur": 1.6, "label": "欢呼", "en": "cheer",
              "keys": [(0, {}), (0.12, {"squash": -0.10, "lift": -0.014}), (0.28, {"squash": 0.07, "lift": 0.09}),
                       (0.45, {"squash": 0.0, "lift": 0.01}), (0.6, {"squash": -0.09, "lift": -0.012}),
                       (0.78, {"squash": 0.06, "lift": 0.075}), (1, {})]},
    "shy": {"dur": 2.0, "label": "害羞", "en": "shy",
            "keys": [(0, {"tiltz": -0.18, "tiltx": 0.10, "lift": -0.012}),
                     (0.3, {"tiltz": -0.30, "tiltx": 0.20, "lift": -0.026}),
                     (0.62, {"tiltz": -0.14, "tiltx": 0.12, "lift": -0.014}),
                     (1, {"tiltz": -0.18, "tiltx": 0.10, "lift": -0.012})]},
    "oops": {"dur": 1.2, "label": "出错", "en": "oops",
             "keys": [(0, {}), (0.12, {"tiltz": 0.12, "squash": -0.05}), (0.26, {"tiltz": -0.12, "squash": -0.02}),
                      (0.4, {"tiltz": 0.09}), (0.55, {"tiltz": -0.08}), (0.7, {"tiltz": 0.05}),
                      (1, {"tiltz": 0.0})]},
    "pat": {"dur": 1.9, "label": "被摸头", "en": "pat",
            "keys": [(0, {}), (0.18, {"squash": -0.13, "lift": -0.03, "tiltx": 0.16}),
                     (0.42, {"squash": 0.05, "lift": 0.03, "tiltx": 0.02}),
                     (0.62, {"squash": -0.10, "lift": -0.022, "tiltx": 0.13}),
                     (0.84, {"squash": 0.04, "lift": 0.02}), (1, {})]},
}
ORDER = ["hello", "hop", "think", "nap", "cheer", "shy", "oops", "pat"]


def sample(spec, u):
    keys = spec["keys"]
    for i in range(len(keys) - 1):
        t0, a = keys[i]
        t1, b = keys[i + 1]
        if t0 <= u <= t1:
            k = pc.smooth((u - t0) / max(1e-6, t1 - t0))
            out = {}
            for ch in ("squash", "tiltz", "tiltx", "lift"):
                out[ch] = a.get(ch, 0.0) * (1 - k) + b.get(ch, 0.0) * k
            return out
    return {"squash": 0.0, "tiltz": 0.0, "tiltx": 0.0, "lift": 0.0}


# ---------------------------------------------------------------- 时间线

INTRO = 2.4
MOVES, _t = [], INTRO
for _n in ORDER:
    MOVES.append((_n, _t, ACTIONS[_n]["dur"]))
    _t += ACTIONS[_n]["dur"]
PLANET_T = _t                    # 16.9
PLANET_DUR = 4.3
SHOW = PLANET_T + PLANET_DUR     # 21.2
SHOW_DUR = 4.2
OVER = SHOW + SHOW_DUR           # 25.4
OVER_DUR = 9.0
TAIL = OVER + OVER_DUR           # 34.4
TOTAL = TAIL + 2.0

# ---------------------------------------------------------------- 场景部件

BG = pc.build_background()
MOMO = Momo2()
SKINS = []


def load_skins():
    root = pc.BRAND / "skins"
    out = [("默认蛙", pc.BRAND / "pseudo3d" / "preview.png")]
    for sid in ["lilac-glasses", "rain-frog", "orange-hat", "snow-bunny", "round-glasses"]:
        meta = json.loads((root / sid / "skin.json").read_text(encoding="utf-8"))
        out.append((meta.get("name", sid), root / sid / "flat.png"))
    res = []
    for name, p in out:
        im = Image.open(p).convert("RGBA")
        res.append((name, im.crop(im.getbbox())))
    return res


SKINS = load_skins()
DUST = [(i * 37 % 1000) / 1000 for i in range(26)]


def dust(canvas, t):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for i, s in enumerate(DUST):
        x = (s * W * 1.4 + t * (6 + 10 * s) - 200) % (W + 220) - 110
        y = 140 + (s * 760 + t * (4 + 8 * s)) % 600
        r = 0.8 + 1.6 * s
        a = int(26 + 46 * s)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 250, 238, a))
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(0.6)))


def paste_alpha(canvas, layer, cx, cy, k=1.0):
    if k <= 0:
        return
    if k < 1:
        layer = layer.copy()
        layer.putalpha(layer.getchannel("A").point(lambda v: int(v * k)))
    canvas.alpha_composite(layer, (int(cx - layer.width / 2), int(cy - layer.height / 2)))


def bubble(text, tail=True):
    """墨墨旁的一句话气泡：纸色底 + 左下小尖角。宽度按文字量出来。"""
    pad = 34
    f = pc.font(30, 500, pc.SANS)
    tw = int(f.getlength(text))
    w = tw + pad * 2 + 12
    h = 104
    card = pc.paper_card(w, h, radius=26, alpha=250)
    d = ImageDraw.Draw(card)
    d.rounded_rectangle([pad, 34, pad + 34, 38], radius=2, fill=COPPER + (170,))
    d.text((pad, 84), text, font=f, fill=INK, anchor="ls")
    body = pc.with_shadow(card, blur=18, alpha=95, dy=10)
    if tail:
        t = Image.new("RGBA", (36, 36), (0, 0, 0, 0))
        ImageDraw.Draw(t).polygon([(6, 2), (32, 2), (8, 32)], fill=PAPER + (250,))
        body.alpha_composite(t.filter(ImageFilter.GaussianBlur(0.6)),
                             (int(pc.CARD_PAD + 18), int(pc.CARD_PAD + h - 34)))
    return body


def card_note():
    w, h = 660, 226
    c = pc.paper_card(w, h, radius=22, alpha=250)
    d = ImageDraw.Draw(c)
    d.rounded_rectangle([0, 0, 6, h], radius=3, fill=COPPER + (235,))
    pc.label(c, (40, 54), "重点笔记", 32, INK, 600)
    pc.tag(c, (w - 190, 46), "自动归档", 22, COPPER)
    for i, s in enumerate(["双向广搜：从两端同时展开", "每扩一层，交点即最短路"]):
        y = 96 + i * 44
        d.ellipse([42, y - 5, 50, y + 3], fill=COPPER + (220,))
        pc.label(c, (64, y + 8), s, 26, pc.mix(INK, PAPER, 0.25), 400, family=pc.SANS)
    pc.label(c, (40, h - 26), "第 3 章 · 已存 3 条", 22, pc.mix(INK, PAPER, 0.55), 400, family=pc.SANS)
    return pc.with_shadow(c, blur=18, alpha=100, dy=10)


def card_book():
    w, h = 660, 200
    c = pc.paper_card(w, h, radius=22, alpha=250)
    d = ImageDraw.Draw(c)
    d.rounded_rectangle([0, 0, 6, h], radius=3, fill=pc.mix(COPPER, MINT, 0.55) + (235,))
    pc.label(c, (40, 54), "笔记本", 32, INK, 600)
    pc.tag(c, (w - 150, 46), "12 页", 22, COPPER)
    pc.label(c, (40, 112), "计算机基础 · 第 3 章", 28, pc.mix(INK, PAPER, 0.2), 500, family=pc.SANS)
    # 三张小页签，暗示是一本多页的册子
    for i in range(3):
        x = 40 + i * 62
        d.rounded_rectangle([x, 136, x + 48, 178], radius=6,
                            fill=pc.mix(PAPER, INK, 0.06 + 0.03 * i) + (255,),
                            outline=pc.mix(PAPER, INK, 0.22) + (200,))
    pc.label(c, (w - 320, h - 22), "最近编辑 · 2 分钟前", 22, pc.mix(INK, PAPER, 0.55), 400, family=pc.SANS)
    return pc.with_shadow(c, blur=18, alpha=100, dy=10)


def card_ask():
    w, h = 660, 236
    c = pc.paper_card(w, h, radius=22, alpha=250)
    d = ImageDraw.Draw(c)
    d.rounded_rectangle([0, 0, 6, h], radius=3, fill=pc.mix(COPPER, (60, 90, 140), 0.45) + (235,))
    pc.label(c, (40, 54), "AI 问答", 32, INK, 600)
    pc.tag(c, (w - 210, 46), "结合当前页面", 22, COPPER)
    q = Image.new("RGBA", (w - 80, 46), (0, 0, 0, 0))
    ImageDraw.Draw(q).rounded_rectangle([0, 0, q.width - 1, 45], radius=14,
                                        fill=pc.mix(PAPER, INK, 0.08) + (255,))
    pc.label(q, (18, 31), "问：这页的复杂度是多少？", 25, pc.mix(INK, PAPER, 0.2), 500, family=pc.SANS)
    c.alpha_composite(q, (40, 84))
    pc.label(c, (40, 168), "答：每个节点只入队一次，O(b^(d/2))。", 27, INK, 500, family=pc.SANS)
    pc.label(c, (40, h - 20), "引用 第 3 章 P42 · 可继续追问", 22, pc.mix(INK, PAPER, 0.55), 400, family=pc.SANS)
    return pc.with_shadow(c, blur=18, alpha=100, dy=10)


# ---------------------------------------------------------------- 每帧

def frame(t):
    img = BG.copy()
    d = ImageDraw.Draw(img)
    dust(img, t)

    # 开场：黑幕退去
    if t < INTRO:
        k = pc.ease_out(t / 1.5)
        MOMO.use("idle")
        MOMO.draw(img, 960, FLOOR, 600, lift=-0.34 * (1 - k))
        veil = int(255 * (1 - k))
        if veil > 0:
            img.alpha_composite(Image.new("RGBA", (W, H), (6, 8, 10, veil)))
        return img

    # ---- 动作段
    if t < PLANET_T:
        cur, local = ORDER[-1], 0.0
        for name, start, dur in MOVES:
            if start <= t < start + dur:
                cur, local = name, t - start
                break
        spec = ACTIONS[cur]
        s = sample(spec, local / spec["dur"])
        MOMO.use(cur)
        MOMO.draw(img, 960, FLOOR, 600, squash=s["squash"], tiltz=s["tiltz"],
                  tiltx=s["tiltx"], lift=s["lift"])
        idx = ORDER.index(cur) + 1
        pc.tag(img, (96, 898), f"{idx:02d} / {len(ORDER):02d}", 22, COPPER)
        pc.label(img, (96, 986), spec["label"], 54, PAPER, 600)
        pc.label(img, (100, 1030), spec["en"], 24, pc.mix(PAPER, (40, 48, 44), 0.45), 400)
        # 表情名，右侧对齐，给"有表情"这件事一个注脚
        pc.label(img, (W - 96, 986), f"表情 · {spec['label']}", 26,
                 pc.mix(PAPER, (40, 48, 44), 0.35), 400, anchor="rs", family=pc.SANS)
        return img

    # ---- 星球形态
    if t < SHOW:
        lt = t - PLANET_T
        kin = pc.ease_out(lt / 0.7)
        kout = 1.0 - pc.ease_out(max(0.0, lt - (PLANET_DUR - 0.55)) / 0.55)
        k = min(kin, kout)
        size = int(560 * (0.86 + 0.14 * kin))
        pl = planet.frame(lt, blink=0.0).resize((size, size), Image.LANCZOS)
        paste_alpha(img, pl, 960, FLOOR - size // 2 - 6, k)
        # 地面倒影
        refl = pl.transpose(Image.FLIP_TOP_BOTTOM).crop((0, 0, size, 130)).filter(ImageFilter.GaussianBlur(6))
        refl.putalpha(refl.getchannel("A").point(lambda v: int(v * 0.18 * k)))
        img.alpha_composite(refl, (960 - size // 2, FLOOR + 6))
        if k > 0.02:
            pc.tag(img, (96, 898), "形态", 22, COPPER)
            pc.label(img, (96, 986), "星球形态", 54, PAPER, 600)
            pc.label(img, (100, 1030), "原版形象 · 球面星空缓缓自转", 24,
                     pc.mix(PAPER, (40, 48, 44), 0.45), 400, family=pc.SANS)
        return img

    # ---- 形象陈列
    if t < OVER:
        lt = t - SHOW
        kx = pc.ease_out(lt / 0.75)
        MOMO.use("idle")
        mx = 960 + (230 - 960) * kx
        mh = 600 + (372 - 600) * kx
        MOMO.draw(img, mx, FLOOR, mh)
        d.text((230, FLOOR + 46), "墨墨", font=pc.font(23, 500), fill=PAPER + (int(235 * kx),),
               anchor="mm", stroke_width=3, stroke_fill=(28, 34, 30, 210))
        xs = [520, 760, 1000, 1240, 1480, 1720]
        for i, (name, sp0) in enumerate(SKINS):
            k = pc.ease_out((lt - 0.36 - i * 0.13) / 0.55)
            if k <= 0:
                continue
            h = int(172 * (0.86 + 0.14 * k))
            sp = sp0.resize((max(1, int(sp0.width * h / sp0.height)), h), Image.LANCZOS)
            x = xs[i]
            y = FLOOR + int(24 * (1 - k))
            sh = Image.new("RGBA", (196, 54), (0, 0, 0, 0))
            ImageDraw.Draw(sh).ellipse([18, 12, 178, 46], fill=(0, 0, 0, int(120 * k)))
            img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(8)), (int(x - 98), int(y - 23)))
            sp2 = sp.copy()
            sp2.putalpha(sp2.getchannel("A").point(lambda v: int(v * k)))
            img.alpha_composite(sp2, (int(x - sp.width / 2), int(y - sp.height)))
            ImageDraw.Draw(img).text((x, y + 44), name, font=pc.font(23, 500),
                                     fill=PAPER + (int(235 * k),), anchor="mm",
                                     stroke_width=3, stroke_fill=(28, 34, 30, 200))
        pc.tag(img, (96, 168), "形象", 24, COPPER)
        pc.label(img, (96, 232), "六套皮肤，切换即刻生效", 30, pc.mix(PAPER, (40, 48, 44), 0.3), 400)
        return img

    # ---- 悬浮窗：气泡 + 重点笔记 + 笔记本 + AI 问答
    if t < TAIL:
        lt = t - OVER
        MOMO.use("idle")
        MOMO.draw(img, 400, FLOOR, 470)

        k1 = pc.ease_out((lt - 0.15) / 0.5)
        if k1 > 0:
            b = bubble("这页讲的是双向广搜，要我记下来吗？")
            paste_alpha(img, b, 700, 296, k1)

        items = [(card_note, 0.55, 312), (card_book, 1.45, 548), (card_ask, 2.45, 800)]
        for fn, delay, cy in items:
            k = pc.ease_out((lt - delay) / 0.6)
            if k <= 0:
                continue
            cd = fn()
            dx = int((1 - k) * 70)
            paste_alpha(img, cd, 1345 + dx, cy, k)

        pc.tag(img, (96, 898), "悬浮窗", 22, COPPER)
        pc.label(img, (96, 986), "气泡、重点笔记、笔记本、AI 问答", 40, PAPER, 600)
        pc.label(img, (100, 1030), "bubble · note · notebook · ask", 24,
                 pc.mix(PAPER, (40, 48, 44), 0.45), 400, family=pc.SANS)
        return img

    # ---- 尾
    a = pc.ease_out((t - TAIL) / 1.1)
    MOMO.use("idle")
    MOMO.draw(img, 960, FLOOR, 480, alpha=int(255 * (1 - a)))
    img.alpha_composite(Image.new("RGBA", (W, H), (6, 8, 10, int(196 * a))))
    if a > 0.25:
        k = (a - 0.25) / 0.75
        pc.label(img, (960, 950), "同砚 StudyMate", 46, pc.mix((6, 8, 10), PAPER, k), 600, anchor="ms")
    return img


def render():
    print(f"总时长 {TOTAL:.2f}s / {int(TOTAL * FPS)} 帧")
    print(f"动作 {INTRO:.1f}-{PLANET_T:.1f}s｜星球 {PLANET_T:.1f}-{SHOW:.1f}s｜"
          f"形象 {SHOW:.1f}-{OVER:.1f}s｜悬浮窗 {OVER:.1f}-{TAIL:.1f}s")
    dst = OUT / "同砚-墨墨演示台2-1080p60.mp4"
    cmd = [FF, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba",
           "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "19",
           "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709",
           "-colorspace", "bt709", "-movflags", "+faststart", str(dst)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(TOTAL * FPS)
    for i in range(n):
        p.stdin.write(np.asarray(frame(i / FPS).convert("RGBA"), np.uint8).tobytes())
        if i % 60 == 0:
            print(f"  {i}/{n}", flush=True)
    p.stdin.close()
    p.wait()
    print("OK", dst.stat().st_size / 1e6, "MB")


def stills():
    for tt in (1.0, 3.2, 7.4, 13.6, 18.6, 22.8, 27.4, 31.0, 35.2):
        frame(tt).convert("RGB").save(OUT / f"v2_{tt:05.2f}.jpg", quality=92)
    print("静帧已出")


if __name__ == "__main__":
    if "--still" in sys.argv:
        stills()
    else:
        render()