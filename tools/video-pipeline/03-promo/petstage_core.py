# -*- coding: utf-8 -*-
"""墨墨演示台：把桌宠 8 个动作、6 套形象、悬浮窗串成一条 1080p 演示片。

舞台按摄影棚思路搭：一整块有渐变的背板 + 一条地平线 + 更深的地面，
主体站在交界上，靠背板亮度把深色墨滴的轮廓托出来。
"""
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

W, H, FPS = 1920, 1080, 60
FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"
BRAND = Path(r"D:\伴学\apps\desktop\resources\brand")
OUT = Path(r"D:\伴学\release\video\out\petstage")
OUT.mkdir(parents=True, exist_ok=True)

PAPER = (242, 237, 227)
INK = (20, 22, 26)
COPPER = (180, 113, 59)
MINT = (143, 232, 180)
FLOOR = 866

SANS = "C:/Windows/Fonts/NotoSansSC-VF.ttf"
SERIF = "C:/Windows/Fonts/NotoSerifSC-VF.ttf"


@lru_cache(maxsize=96)
def font(px, weight=400, path=SANS):
    f = ImageFont.truetype(path, px)
    try:
        f.set_variation_by_axes([weight])
    except Exception:
        pass
    return f


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def ease_out(x):
    x = max(0.0, min(1.0, x))
    return 1 - (1 - x) ** 3


def _radial(w, h, cx, cy, rx, ry, peak, falloff=1.7):
    ys, xs = np.mgrid[0:h, 0:w]
    d = np.sqrt(((xs - cx) / rx) ** 2 + ((ys - cy) / ry) ** 2)
    return np.clip(1 - d, 0, 1) ** falloff * peak


# ---------------------------------------------------------------- 舞台

def build_background():
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float32)

    # 背板：上深下浅，底部最亮，像摄影棚的无缝背景纸
    t = np.clip(ys / FLOOR, 0, 1)[..., None] ** 1.25
    back = np.array([40, 49, 44], np.float32) * (1 - t) + np.array([126, 141, 128], np.float32) * t

    # 背板上的两块柔光：左上偏冷、右下偏暖，避免死板
    back += _radial(W, H, W * 0.30, H * 0.16, W * 0.52, H * 0.60, 1.0, 2.3)[..., None] * np.array([26, 32, 30], np.float32)
    back += _radial(W, H, W * 0.86, H * 0.62, W * 0.40, H * 0.46, 1.0, 2.6)[..., None] * np.array([34, 22, 12], np.float32)

    # 地面：比背板暗一档，让交界线成立
    gt = np.clip((ys - FLOOR) / (H - FLOOR), 0, 1)[..., None]
    ground = np.array([74, 84, 76], np.float32) * (1 - gt) + np.array([22, 27, 24], np.float32) * gt
    img = np.where((ys > FLOOR)[..., None], ground, back)

    # 地平线：一道柔亮线，中间亮两头淡
    core = np.exp(-((ys - FLOOR) / 2.6) ** 2)[..., None]
    span = (0.55 + 0.45 * np.exp(-((xs - W * 0.5) / (W * 0.42)) ** 2))[..., None]
    img += core * span * np.array([96, 104, 88], np.float32)

    # 左下一束铜色侧光
    img += _radial(W, H, W * 0.06, H * 0.80, W * 0.42, H * 0.42, 1.0, 2.5)[..., None] * np.array([74, 42, 18], np.float32)

    img = np.clip(img, 0, 255)
    im = Image.fromarray(img.astype(np.uint8), "RGB").convert("RGBA")

    # 地面上极细的透视网格
    grid = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    for y in range(FLOOR + 18, H, 24):
        k = (y - FLOOR) / (H - FLOOR)
        gd.line([(0, y), (W, y)], fill=(214, 226, 210, int(6 + 16 * k)), width=1)
    for x in range(-W, W * 2, 132):
        gd.line([(x, FLOOR), (x + (x - W / 2) * 0.5, H)], fill=(214, 226, 210, 6), width=1)
    im = Image.alpha_composite(im, grid)

    # 主体脚下的柔光池（很淡，只负责托住脚）
    pool = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(pool).ellipse([W / 2 - 420, FLOOR - 96, W / 2 + 420, FLOOR + 96],
                                 fill=(255, 250, 238, 16))
    im = Image.alpha_composite(im, pool.filter(ImageFilter.GaussianBlur(52)))

    # 暗角
    vig = _radial(W, H, W / 2, H * 0.48, W * 0.86, H * 0.92, 1.0, 2.1)
    arr = np.array(im.convert("RGB"), np.float32) * np.clip(1 - vig * 0.50, 0, 1)[..., None]
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")

    # 颗粒
    rng = np.random.default_rng(7)
    arr = np.array(im.convert("RGB"), np.float32) + rng.normal(0, 1.8, (H, W, 1))
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


# ---------------------------------------------------------------- 墨墨

class Momo:
    def __init__(self):
        raw = Image.open(BRAND / "momo" / "avatar-q-512.png").convert("RGBA")
        self.base = raw.crop(raw.getbbox())

    def sprite(self, h, squash=0.0, tiltz=0.0, tiltx=0.0):
        b = self.base
        sy = 1 + squash
        sx = 1 - squash * 0.55
        w = max(1, int(b.width * h / b.height * sx))
        hh = max(1, int(h * sy))
        s = b.resize((w, hh), Image.LANCZOS)
        if abs(tiltz) > 1e-4:
            s = s.rotate(-math.degrees(tiltz), resample=Image.BICUBIC, expand=True)
            # 旋转会在四周留出透明边，裁掉它底部才真正踩在地面上
            s = s.crop(s.getbbox())
        if abs(tiltx) > 1e-4:
            k = 1 - min(0.16, abs(tiltx) * 0.42)
            s = s.resize((s.width, max(1, int(s.height * k))), Image.LANCZOS)
        return s

    def draw(self, canvas, cx, footy, h, squash=0.0, tiltz=0.0, tiltx=0.0,
             lift=0.0, shadow_k=1.0, reflection=True, rim=0.42,
             rim_color=(255, 240, 214), alpha=255):
        s = self.sprite(h, squash, tiltz, tiltx)
        if alpha < 255:
            a = s.getchannel("A").point(lambda v: int(v * alpha / 255))
            s.putalpha(a)
        x = int(cx - s.width / 2)
        y = int(footy - s.height - lift * h)

        if shadow_k > 0:
            sw = int(s.width * (0.66 - 0.12 * lift))
            sh = int(max(10, s.height * 0.06))
            sh_img = Image.new("RGBA", (sw * 2, sh * 2), (0, 0, 0, 0))
            ImageDraw.Draw(sh_img).ellipse(
                [(sw * 2 - sw) // 2, (sh * 2 - sh) // 2, (sw * 2 + sw) // 2, (sh * 2 + sh) // 2],
                fill=(0, 0, 0, int(170 * shadow_k * (1 - 0.55 * lift))))
            sh_img = sh_img.filter(ImageFilter.GaussianBlur(sh * 0.9))
            canvas.alpha_composite(sh_img, (int(cx - sw), int(footy - sh * 0.62)))

        if reflection:
            ref = s.transpose(Image.FLIP_TOP_BOTTOM)
            ref = ref.crop((0, 0, ref.width, min(ref.height, 130)))
            ref = ref.filter(ImageFilter.GaussianBlur(2.6))
            g = ImageOps.invert(Image.linear_gradient("L").resize((ref.width, ref.height)))
            a = ImageChops.multiply(ref.getchannel("A"), g.point(lambda v: v // 4))
            ref.putalpha(a)
            canvas.alpha_composite(ref, (x, int(footy) + 2))

        if rim > 0:
            edge = s.getchannel("A").filter(ImageFilter.MaxFilter(11)).filter(ImageFilter.GaussianBlur(6))
            glow = Image.new("RGBA", s.size, rim_color + (0,))
            glow.putalpha(edge.point(lambda v: int(v * rim)))
            canvas.alpha_composite(glow, (x, y - 1))

        canvas.alpha_composite(s, (x, y))
        return s


# ---------------------------------------------------------------- 卡片与文字

def paper_card(w, h, radius=24, alpha=248, border=None):
    """卡片本体，不带阴影；调用方直接在 (0,0)..(w,h) 上画字，再用 with_shadow 包边。

    注意：ImageDraw 在 RGBA 上是直接写像素、不做混合，所以半透明高光必须
    画在独立图层再 alpha_composite，否则会把底下的内容挖穿。
    """
    card = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=PAPER + (alpha,),
                        outline=(border or mix(COPPER, PAPER, 0.62)) + (120,), width=2)
    hi = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(hi).rounded_rectangle([2, 2, w - 3, max(6, h // 3)], radius=radius - 4,
                                         fill=(255, 255, 255, 18))
    card = Image.alpha_composite(card, hi)
    return card


CARD_PAD = 54


def with_shadow(card, blur=20, alpha=110, dy=16):
    pad = CARD_PAD
    canvas = Image.new("RGBA", (card.width + pad * 2, card.height + pad * 2), (0, 0, 0, 0))
    sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    sh.paste(Image.new("RGBA", card.size, (0, 0, 0, alpha)), (pad, pad + dy))
    canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(blur)))
    canvas.alpha_composite(card, (pad, pad))
    return canvas


def paste_center(canvas, layer, cx, cy):
    canvas.alpha_composite(layer, (int(cx - layer.width / 2), int(cy - layer.height / 2)))


def label(canvas, xy, text, px=40, color=PAPER, weight=500, anchor="ls", family=SERIF):
    d = ImageDraw.Draw(canvas)
    d.text(xy, text, font=font(px, weight, family), fill=color + (255,), anchor=anchor)


def tag(canvas, xy, text, px=26, color=COPPER, weight=500):
    """小标签：左侧一枚铜色竖条 + 宽字距字。"""
    d = ImageDraw.Draw(canvas)
    x, y = xy
    d.rectangle([x, y - px * 0.62, x + 6, y + 4], fill=color + (255,))
    f = font(px, weight)
    cx = x + 20
    for ch in text:
        d.text((cx, y), ch, font=f, fill=color + (235,), anchor="ls")
        cx += f.getlength(ch) + px * 0.16