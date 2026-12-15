# -*- coding: utf-8 -*-
"""墨墨演示台 · 主片：8 个动作 → 6 套形象 → 悬浮窗，28 秒 1080p60。

动作关键帧直接照 src/renderer/src/moling/momo-actions.ts 的通道值复刻，
只是把 3D 的旋转换成 2D 的压扁/倾斜，观感对齐产品实机。
"""
import json
import math
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, r"D:\伴学\tools\video-pipeline\03-promo")
import petstage_core as pc

W, H, FPS = pc.W, pc.H, pc.FPS
OUT = pc.OUT
FF = pc.FF

# ---------------------------------------------------------------- 动作库

def K(t, **kw):
    return dict(t=t, **kw)


ACTIONS = {
    "hello": dict(label="打招呼", en="hello", dur=1.8, keys=[
        K(0, tiltx=0), K(0.18, tiltx=0.30, squash=-0.06), K(0.34, tiltx=-0.08, lift=0.045),
        K(0.5, tiltx=0.30, squash=-0.06), K(0.68, tiltx=-0.08, lift=0.045),
        K(0.85, tiltx=0.06), K(1, tiltx=0)]),
    "hop": dict(label="惊喜弹跳", en="hop", dur=1.6, keys=[
        K(0, squash=0, lift=0), K(0.14, squash=-0.16, lift=-0.02), K(0.3, squash=0.12, lift=0.16),
        K(0.46, squash=0.05, lift=0.10), K(0.62, squash=-0.13, lift=-0.008),
        K(0.78, squash=0.04, lift=0.0455), K(1, squash=0, lift=0)]),
    "think": dict(label="思考", en="think", dur=2.2, keys=[
        K(0, tiltz=0.18, tiltx=0.10), K(0.3, tiltz=0.34, tiltx=0.16), K(0.55, tiltz=0.28, tiltx=0.12),
        K(0.78, tiltz=0.38, tiltx=0.16), K(1, tiltz=0.18, tiltx=0.10)]),
    "nap": dict(label="打盹", en="nap", dur=2.2, keys=[
        K(0, tiltz=-0.06, tiltx=0.1, lift=-0.018, squash=-0.06),
        K(0.35, tiltz=-0.20, tiltx=0.28, lift=-0.035, squash=-0.075),
        K(0.6, tiltz=-0.07, tiltx=0.1, lift=-0.02, squash=-0.062),
        K(0.85, tiltz=-0.22, tiltx=0.30, lift=-0.04, squash=-0.08),
        K(1, tiltz=-0.06, tiltx=0.1, lift=-0.018, squash=-0.06)]),
    "cheer": dict(label="欢呼", en="cheer", dur=1.6, keys=[
        K(0, squash=0, lift=0), K(0.12, squash=-0.1, lift=-0.014), K(0.28, squash=0.07, lift=0.09),
        K(0.45, squash=0, lift=0.01), K(0.58, squash=-0.06, lift=-0.01),
        K(0.74, squash=0.05, lift=0.06), K(0.9, squash=0, lift=0), K(1, squash=0, lift=0)]),
    "shy": dict(label="害羞", en="shy", dur=2.0, keys=[
        K(0, tiltz=-0.18, tiltx=0.10, lift=-0.012), K(0.28, tiltz=-0.34, tiltx=0.18, lift=-0.030, squash=-0.10),
        K(0.5, tiltz=-0.2, tiltx=0.08, lift=-0.02, squash=-0.04),
        K(0.72, tiltz=-0.36, tiltx=0.20, lift=-0.034, squash=-0.11), K(1, tiltz=-0.18, tiltx=0.10, lift=-0.012)]),
    "oops": dict(label="出错", en="oops", dur=1.2, keys=[
        K(0), K(0.12, tiltz=0.12, squash=-0.05), K(0.26, tiltz=-0.12, squash=-0.02),
        K(0.4, tiltz=0.09), K(0.54, tiltz=-0.06), K(0.7, tiltz=0.03), K(1)]),
    "pat": dict(label="被摸头", en="pat", dur=1.9, keys=[
        K(0), K(0.10, squash=-0.12, lift=-0.032, tiltz=0.018), K(0.24, squash=-0.05, lift=-0.008, tiltz=-0.012),
        K(0.38, squash=-0.11, lift=-0.028, tiltz=0.030), K(0.52, squash=-0.04, lift=-0.006, tiltz=-0.014),
        K(0.68, squash=0.040, lift=0.050, tiltz=0.006), K(0.84, squash=-0.006, lift=0.010), K(1)]),
}

CH = ["squash", "tiltz", "tiltx", "lift"]


def sample(spec, phase):
    p = (phase % 1 + 1) % 1 if phase < 1 else 1.0
    keys = spec["keys"]
    a, b = keys[0], keys[-1]
    for i in range(len(keys) - 1):
        if keys[i]["t"] <= p <= keys[i + 1]["t"]:
            a, b = keys[i], keys[i + 1]
            break
    span = max(1e-6, b["t"] - a["t"])
    k = pc.smooth(min(1, max(0, (p - a["t"]) / span)))
    return {c: (a.get(c, 0.0) + (b.get(c, 0.0) - a.get(c, 0.0)) * k) for c in CH}


# ---------------------------------------------------------------- 时间线

INTRO = 2.4
ORDER = ["hello", "hop", "think", "nap", "cheer", "shy", "oops", "pat"]
CURSOR = INTRO
MOVES = []
for name in ORDER:
    d = ACTIONS[name]["dur"]
    MOVES.append((name, CURSOR, d))
    CURSOR += d
SHOWCASE = CURSOR              # 形象段
SHOWCASE_DUR = 4.2
FLOAT = SHOWCASE + SHOWCASE_DUR
FLOAT_DUR = 6.4
TAIL = FLOAT + FLOAT_DUR       # 品牌尾
TOTAL = TAIL + 2.0


# ---------------------------------------------------------------- 素材

class Skin:
    def __init__(self, path, name):
        im = Image.open(path).convert("RGBA")
        self.base = im.crop(im.getbbox())
        self.name = name

    def at(self, h):
        b = self.base
        w = max(1, int(b.width * h / b.height))
        return b.resize((w, h), Image.LANCZOS)


def load_skins():
    root = pc.BRAND / "skins"
    # 默认蛙（pet-skins.ts 里的 frog 项）没有 skins/<id> 目录，成品图在 pseudo3d/preview.png
    out = [Skin(pc.BRAND / "pseudo3d" / "preview.png", "默认蛙")]
    for sid in ["lilac-glasses", "rain-frog", "orange-hat", "snow-bunny", "round-glasses"]:
        meta = json.loads((root / sid / "skin.json").read_text(encoding="utf-8"))
        out.append(Skin(root / sid / "flat.png", meta.get("name", sid)))
    return out


# ---------------------------------------------------------------- 每帧

BG = pc.build_background()
MOMO = pc.Momo()
SKINS = load_skins()
RNG_SEEDS = [(i * 37 % 1000) / 1000 for i in range(26)]


def dust(canvas, t):
    """背板前的浮尘，给静止画面一点空气感。"""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for i, s in enumerate(RNG_SEEDS):
        x = (s * W * 1.4 + t * (6 + 10 * s) - 200) % (W + 220) - 110
        y = 140 + (s * 760 + t * (4 + 8 * s)) % 600
        r = 1.2 + 2.2 * s
        a = int(10 + 22 * abs(math.sin(t * 0.7 + s * 7)))
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 244, 222, a))
    layer = layer.filter(ImageFilter.GaussianBlur(0.8))
    canvas.alpha_composite(layer)


def frame(t):
    img = BG.copy()
    dust(img, t)

    # ---- 开场：舞台从黑里浮出来
    if t < INTRO:
        k = pc.ease_out(t / 1.5)
        veil = Image.new("RGBA", (W, H), (0, 0, 0, int(255 * (1 - k))))
        # 主体从中线下方升起
        rise = 0.34 * (1 - pc.ease_out(t / 1.7))
        momo_h = 600
        if k > 0.02:
            MOMO.draw(img, 960, pc.FLOOR, momo_h, lift=-rise, shadow_k=k * 0.9,
                      rim=0.42 * k)
        img.alpha_composite(veil)
        return img

    # ---- 动作段
    if t < SHOWCASE:
        idx = None
        for i, (name, start, dur) in enumerate(MOVES):
            if start <= t < start + dur:
                idx = i
                local = (t - start)
                spec = ACTIONS[name]
                s = sample(spec, local / spec["dur"])
                break
        if idx is None:
            s = dict(squash=0, tiltz=0, tiltx=0, lift=0)
            name = ORDER[-1]
        # 动作切换的过渡：前 0.12 秒把上一段的尾巴混进来，避免瞬跳
        MOMO.draw(img, 960, pc.FLOOR, 600,
                  squash=s["squash"], tiltz=s["tiltz"], tiltx=s["tiltx"], lift=s["lift"])
        # 左下角动作名
        spec = ACTIONS[name]
        pc.tag(img, (96, 898), f"{idx + 1:02d} / {len(ORDER):02d}", 22, pc.COPPER)
        pc.label(img, (96, 986), spec["label"], 54, pc.PAPER, 600)
        pc.label(img, (100 + 0, 1030), spec["en"], 24, pc.mix(pc.PAPER, (40, 48, 44), 0.45), 400)
        return img

    # ---- 形象段
    if t < FLOAT:
        lt = t - SHOWCASE
        kx = pc.ease_out(lt / 0.75)
        mx = 960 + (230 - 960) * kx
        mh = 600 + (372 - 600) * kx
        MOMO.draw(img, mx, pc.FLOOR, mh)
        d = ImageDraw.Draw(img)
        d.text((230, pc.FLOOR + 46), "墨墨", font=pc.font(23, 500),
               fill=pc.PAPER + (int(235 * kx),), anchor="mm",
               stroke_width=3, stroke_fill=(28, 34, 30, int(210 * kx)))

        xs = [520, 760, 1000, 1240, 1480, 1720]
        for i, sk in enumerate(SKINS):
            k = pc.ease_out((lt - 0.36 - i * 0.13) / 0.55)
            if k <= 0:
                continue
            h = int(172 * (0.86 + 0.14 * k))
            sp = sk.at(h)
            x = xs[i]
            y = pc.FLOOR + int(24 * (1 - k))
            sh = Image.new("RGBA", (196, 54), (0, 0, 0, 0))
            ImageDraw.Draw(sh).ellipse([18, 12, 178, 46], fill=(0, 0, 0, int(120 * k)))
            img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(8)), (int(x - 98), int(y - 23)))
            sp2 = sp.copy()
            sp2.putalpha(sp2.getchannel("A").point(lambda v: int(v * k)))
            img.alpha_composite(sp2, (int(x - sp.width / 2), int(y - sp.height)))
            ImageDraw.Draw(img).text((x, y + 44), sk.name, font=pc.font(23, 500),
                                     fill=pc.PAPER + (int(235 * k),), anchor="mm",
                                     stroke_width=3, stroke_fill=(28, 34, 30, int(200 * k)))
        pc.tag(img, (96, 168), "形象", 24, pc.COPPER)
        pc.label(img, (96, 232), "六套皮肤，切换即刻生效", 30, pc.mix(pc.PAPER, (40, 48, 44), 0.3), 400)
        return img

    # ---- 悬浮窗段
    if t < TAIL:
        lt = t - FLOAT
        MOMO.draw(img, 520, pc.FLOOR, 480)
        CX, CW = 1070, 560

        # 气泡
        a1 = pc.ease_out((lt - 0.45) / 0.55)
        if a1 > 0:
            card = pc.paper_card(CW, 118, radius=26)
            d = ImageDraw.Draw(card)
            d.text((34, 46), "这页讲的是双向广搜，要我记下来吗？", font=pc.font(24, 400),
                   fill=pc.INK + (248,), anchor="ls")
            d.text((34, 90), "气泡 · chatter", font=pc.font(18, 400),
                   fill=pc.mix(pc.INK, pc.PAPER, 0.58) + (240,), anchor="ls")
            paste_alpha(img, pc.with_shadow(card), int(CX + 70 * (1 - a1)), int(238 + 10 * (1 - a1)), a1)

        # 任务
        a2 = pc.ease_out((lt - 1.10) / 0.55)
        if a2 > 0:
            card = pc.paper_card(CW, 140, radius=26)
            d = ImageDraw.Draw(card)
            d.text((34, 44), "正在整理 · 第 3 章", font=pc.font(24, 500), fill=pc.INK + (248,), anchor="ls")
            d.text((34, 84), "任务 · job", font=pc.font(18, 400),
                   fill=pc.mix(pc.INK, pc.PAPER, 0.58) + (240,), anchor="ls")
            d.rounded_rectangle([34, 104, CW - 34, 112], radius=4, fill=pc.mix(pc.COPPER, pc.PAPER, 0.80) + (255,))
            d.rounded_rectangle([34, 104, int(34 + (CW - 68) * 0.62), 112], radius=4, fill=pc.COPPER + (255,))
            paste_alpha(img, pc.with_shadow(card), int(CX + 70 * (1 - a2)), int(388 + 10 * (1 - a2)), a2)

        # 笔记
        a3 = pc.ease_out((lt - 1.75) / 0.55)
        if a3 > 0:
            card = pc.paper_card(CW, 246, radius=26)
            d = ImageDraw.Draw(card)
            d.text((34, 50), "随堂笔记", font=pc.font(29, 600), fill=pc.INK + (252,), anchor="ls")
            d.line([34, 72, 118, 72], fill=pc.COPPER + (210,), width=3)
            for j, ln in enumerate(["· 双向广搜从两端同时展开", "· 每次扩一层，交点即最短路", "· 已存第 3 章，共 5 张卡"]):
                d.text((34, 112 + j * 40), ln, font=pc.font(22, 400),
                       fill=pc.mix(pc.INK, pc.PAPER, 0.10) + (248,), anchor="ls")
            d.text((34, 228), "笔记 · content", font=pc.font(18, 400),
                   fill=pc.mix(pc.INK, pc.PAPER, 0.58) + (240,), anchor="ls")
            paste_alpha(img, pc.with_shadow(card), int(CX + 70 * (1 - a3)), int(560 + 10 * (1 - a3)), a3)

        pc.tag(img, (96, 168), "悬浮窗", 24, pc.COPPER)
        pc.label(img, (96, 232), "气泡、任务、笔记，都在桌面边上", 30, pc.mix(pc.PAPER, (40, 48, 44), 0.3), 400)
        return img

    # ---- 品牌尾
    lt = t - TAIL
    k = 1 - pc.ease_out(lt / 1.2)
    MOMO.draw(img, 960, pc.FLOOR, 560, alpha=int(255 * k), shadow_k=k, rim=0.42 * k)
    veil = Image.new("RGBA", (W, H), (0, 0, 0, int(150 * pc.ease_out(lt / 1.2))))
    img.alpha_composite(veil)
    a = pc.ease_out((lt - 0.5) / 0.6)
    if a > 0:
        d = ImageDraw.Draw(img)
        d.text((960, 940), "同砚 StudyMate", font=pc.font(46, 600, pc.SERIF), fill=pc.PAPER + (int(240 * a),), anchor="mm")
    return img


def paste_alpha(canvas, layer, x, y, a):
    """layer 是 with_shadow 后的带边图，左上角要按 padding 回退。"""
    x -= pc.CARD_PAD
    y -= pc.CARD_PAD
    if a >= 0.999:
        canvas.alpha_composite(layer, (int(x), int(y)))
        return
    l2 = layer.copy()
    l2.putalpha(l2.getchannel("A").point(lambda v: int(v * a)))
    canvas.alpha_composite(l2, (int(x), int(y)))


# ---------------------------------------------------------------- 渲染

def render(path):
    n = round(TOTAL * FPS)
    cmd = [FF, "-loglevel", "error", "-y",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-an", "-c:v", "libx264", "-profile:v", "high", "-crf", "19", "-preset", "medium",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart",
           "-vf", "scale=out_color_matrix=bt709", "-color_primaries", "bt709",
           "-colorspace", "bt709", "-color_trc", "bt709", str(path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    try:
        for i in range(n):
            img = frame(i / FPS)
            proc.stdin.write(img.convert("RGB").tobytes())
            if i % 60 == 0:
                print(f"  {i}/{n}", flush=True)
    finally:
        proc.stdin.close()
        proc.wait()
    return path


if __name__ == "__main__":
    print(f"总时长 {TOTAL:.2f}s / {round(TOTAL * FPS)} 帧")
    print(f"动作段 {INTRO:.1f}-{SHOWCASE:.1f}s，形象段 {SHOWCASE:.1f}-{FLOAT:.1f}s，悬浮窗 {FLOAT:.1f}-{TAIL:.1f}s")
    if "--still" in sys.argv:
        for t in (1.2, 3.4, 8.0, 12.0, 19.0, 24.0, 27.0):
            frame(t).convert("RGB").save(str(OUT / f"still_{t:05.2f}.jpg"), quality=93)
        print("静帧已出")
    else:
        p = render(OUT / "同砚-墨墨演示台-1080p60.mp4")
        print("OK", p.stat().st_size / 1048576, "MB")