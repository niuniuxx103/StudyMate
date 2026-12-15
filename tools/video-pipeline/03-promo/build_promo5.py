# -*- coding: utf-8 -*-
"""宣传片 v5《一条纸带》。

调用：py -3 D:\\伴学\\tools\\video-pipeline\\03-promo\\build_promo5.py

1080x1920 / 60fps / 58.0s。一条纸连续走，三次同形变化，无硬切。
配乐 A Singular Perversion，拉到 92 BPM。
"""
from __future__ import annotations

import json
import os
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = r"D:\伴学"
OUT = os.path.join(ROOT, r"release\video\out\promo5")
FINAL = os.path.join(ROOT, r"release\video\02-宣传片-成片-v5.mp4")
FONT_S = r"C:/Windows/Fonts/NotoSansSC-VF.ttf"
FONT_R = r"C:/Windows/Fonts/NotoSerifSC-VF.ttf"
PET_PATH = os.path.join(ROOT, r"apps\desktop\resources\brand\momo\avatar-q-256.png")
BOARD = os.path.join(ROOT, r"work\verify\video\25-51-063-board.png")
G5B = os.path.join(ROOT, r"release\video\交付-流程片素材包\原始take\G5b-PPT-1080p60.mp4")
G5A = os.path.join(ROOT, r"release\video\交付-流程片素材包\原始take\G5a-生成资料.mkv")
MUSIC = os.path.join(ROOT, r"release\video\music\S2_宣传片_bpm94_CC-BY_KevinMacLeod_ASingularPerversion.mp3")
W, H, FPS, DUR = 1080, 1920, 60, 58.0
PAPER = np.array([241, 236, 225], np.float32)
INK = (18, 20, 24)
DARK = np.array([15, 17, 19], np.float32)
COPPER = (180, 113, 59)
GRAY = (94, 90, 82)


def font(path, size, weight):
    f = ImageFont.truetype(path, size)
    f.set_variation_by_axes([weight])
    return f


def text_sprite(text, size, weight, fill, serif=False, max_w=None):
    f = font(FONT_R if serif else FONT_S, size, weight)
    d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    box = d.textbbox((0, 0), text, font=f)
    tw, th = box[2] - box[0] + 8, box[3] - box[1] + 8
    img = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    ImageDraw.Draw(img).text((4 - box[0], 4 - box[1]), text, font=f, fill=fill + (255,))
    if max_w and img.width > max_w:
        nh = max(1, int(img.height * max_w / img.width))
        img = img.resize((max_w, nh), Image.Resampling.LANCZOS)
    return img


def ease(t, a, b):
    if t <= a:
        return 0.0
    if t >= b:
        return 1.0
    u = (t - a) / (b - a)
    return 1 - (1 - u) ** 3


def lerp(a, b, u):
    return a * (1 - u) + b * u


def grab(src, ss, dst):
    if os.path.exists(dst):
        return
    subprocess.check_call([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", str(ss), "-i", src, "-frames:v", "1", dst,
    ])


def load_rgba(path, box):
    im = Image.open(path).convert("RGB")
    im = im.resize(box, Image.Resampling.LANCZOS)
    return im


def paste(base, sprite, x, y):
    if sprite.mode != "RGBA":
        sprite = sprite.convert("RGBA")
    x, y = int(x), int(y)
    if x >= W or y >= H or x + sprite.width <= 0 or y + sprite.height <= 0:
        return
    base.paste(sprite, (x, y), sprite)


def main():
    os.makedirs(OUT, exist_ok=True)
    beats = [round(0.30 + i * (60 / 92), 4) for i in range(90)]
    with open(os.path.join(OUT, "beats.json"), "w", encoding="utf-8") as f:
        json.dump({"bpm": 92, "offset": 0.30, "beats": beats}, f, ensure_ascii=False, indent=2)

    grab(G5B, 1.2, os.path.join(OUT, "ppt.png"))
    grab(G5A, 22.0, os.path.join(OUT, "doc.png"))
    board_full = Image.open(BOARD).convert("RGB")
    bw, bh = board_full.size
    page_a = board_full.crop((0, 0, bw // 2, bh)).resize((380, 520), Image.Resampling.LANCZOS)
    page_b = board_full.crop((bw // 2, 0, bw, bh)).resize((380, 520), Image.Resampling.LANCZOS)
    pet = Image.open(PET_PATH).convert("RGBA")
    pet_big = pet.resize((150, 150), Image.Resampling.LANCZOS)
    pet_sm = pet.resize((28, 28), Image.Resampling.LANCZOS)

    wen = text_sprite("问", 280, 700, INK, serif=True)
    n1 = text_sprite("两小时十一分", 96, 700, INK, serif=True)
    n2 = text_sprite("组卷 4.3–5 秒", 56, 600, COPPER, serif=True)
    n3 = text_sprite("3200 字预算", 56, 600, INK, serif=True)
    q = text_sprite("这一页为什么用双向广搜？", 40, 600, (241, 236, 225), serif=False)
    a1 = text_sprite("从两端一起找，在中间碰上", 34, 500, (220, 216, 208))
    a2 = text_sprite("25:51", 72, 700, COPPER, serif=True)
    cite = text_sprite("[kp:665]  25:51", 40, 600, COPPER, serif=False)
    head = text_sprite("双向广搜的核心思想", 36, 600, COPPER)
    brand = text_sprite("同砚", 96, 700, INK, serif=True)
    credit = text_sprite("v0.6.42 · MIT · 本地优先", 26, 500, GRAY)
    cells = [text_sprite(s, 40, 600, INK, serif=True) for s in ("第1天", "第3天", "第7天", "第15天")]

    cues = [
        (8.2, 10.2, "一节课"),
        (10.4, 13.6, "两小时十一分"),
        (14.2, 17.6, "听完要留下"),
        (18.2, 20.6, "组卷四到五秒"),
        (20.8, 23.6, "三千二百字"),
        (24.4, 26.4, "问这一页"),
        (26.6, 28.8, "答案带着出处"),
        (29.0, 30.8, "能点回去"),
        (31.2, 33.8, "二十五分五十一"),
        (34.4, 36.0, "停在这一秒"),
        (36.4, 38.4, "抽出这一条"),
        (38.6, 40.0, "落成这一页眉"),
        (40.4, 42.4, "原图并排"),
        (42.6, 44.0, "页眉是标题"),
        (44.2, 46.2, "四轮复习"),
        (46.4, 48.0, "薄弱点还在"),
        (50.2, 52.0, "收成一份"),
        (52.4, 55.2, "同砚"),
        (55.4, 57.3, "本地优先"),
    ]
    cue_sprites = {c[2]: text_sprite(c[2], 26, 500, INK) for c in cues}
    cue_light = {c[2]: text_sprite(c[2], 26, 500, (241, 236, 225)) for c in cues}

    rng = np.random.default_rng(42)
    noise = rng.normal(0, 3.0, (H + 80, W, 3)).astype(np.float32)

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS),
        "-i", "-", "-an",
        "-c:v", "libx264", "-crf", "16", "-preset", "veryfast",
        "-pix_fmt", "yuv420p", "-r", str(FPS),
        os.path.join(OUT, "picture.mp4"),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    nframes = int(DUR * FPS)
    try:
        for i in range(nframes):
            t = i / FPS
            # 纸色：24s 翻深，40s 翻回，57.5 进黑
            if t < 24:
                col = PAPER
            elif t < 24.8:
                col = lerp(PAPER, DARK, ease(t, 24, 24.8))
            elif t < 40:
                col = DARK
            elif t < 40.7:
                col = lerp(DARK, PAPER, ease(t, 40, 40.7))
            elif t < 57.5:
                col = PAPER
            else:
                col = lerp(PAPER, np.zeros(3), ease(t, 57.5, 58.0))
            drift = int((t * 11) % 60)
            frame = np.clip(col + noise[drift:drift + H, :, :], 0, 255).astype(np.uint8)
            im = Image.fromarray(frame, "RGB")
            d = ImageDraw.Draw(im)
            light = t < 24 or t >= 40.7

            # T1 墨点渗成「问」。8 秒后收到顶上，给数字让开，22 秒拉成框。
            if t < 23.6:
                u = ease(t, 0.4, 7.6)
                if t < 8:
                    sc, yy = 0.2 + 0.8 * u, 620
                else:
                    sc, yy = lerp(1.0, 0.42, ease(t, 8, 9.2)), int(lerp(620, 180, ease(t, 8, 9.2)))
                ww = max(1, int(wen.width * sc))
                hh = max(1, int(wen.height * sc))
                spr = wen.resize((ww, hh), Image.Resampling.LANCZOS)
                if t > 21.2:
                    k = ease(t, 21.2, 22.8)
                    spr = spr.resize((int(lerp(ww, 820, k)), max(8, int(lerp(hh, 18, k)))), Image.Resampling.BILINEAR)
                    yy = int(lerp(yy, 250, k))
                x = 130 + (820 - spr.width) // 2
                paste(im, spr, x, yy)
                if t > 22.6:
                    k = ease(t, 22.6, 23.5)
                    d.rounded_rectangle([130, 240, 130 + int(820 * k), 340], radius=16, outline=COPPER, width=3)

            # 数字。只留一行大字，不再和「问」叠在同一处。
            if 8.4 <= t < 24.2:
                sc = 0.72 + 0.28 * ease(t, 14, 17.2)
                big = n1.resize((max(1, int(n1.width * sc)), max(1, int(n1.height * sc))), Image.Resampling.LANCZOS)
                paste(im, big, 130, 520 + int(20 * (1 - ease(t, 8.4, 9.6))))
                if t > 18:
                    paste(im, n2, 130, 760 + int(20 * (1 - ease(t, 18, 19.2))))
                if t > 20.2:
                    paste(im, n3, 130, 880 + int(20 * (1 - ease(t, 20.2, 21.4))))

            # 深色段：问、答、时间码
            if 24.4 <= t < 40.2:
                paste(im, q, 130, 280)
                if t > 26.2:
                    paste(im, a1, 130, 420 + int(16 * (1 - ease(t, 26.2, 27.2))))
                if t > 31:
                    k = ease(t, 31, 32.2)
                    tc = a2.resize((max(1, int(a2.width * (0.7 + 0.3 * k))), max(1, int(a2.height * (0.7 + 0.3 * k)))), Image.Resampling.LANCZOS)
                    paste(im, tc, 130, 560)
                if t > 36:
                    k = ease(t, 36, 38.5)
                    bar_w = int(80 + 640 * k)
                    d.rounded_rectangle([130, 860, 130 + bar_w, 960], radius=12, fill=(28, 24, 20))
                    if k > 0.45:
                        paste(im, cite, 150, 888)

            # 两页升起，引用落成页眉
            if 40 <= t < 52.1:
                rise = ease(t, 40, 41.6)
                y = int(lerp(1500, 430, rise))
                # 合拢
                if t < 50:
                    gap = 40
                else:
                    gap = int(lerp(40, -160, ease(t, 50, 51.8)))
                paste(im, page_a, 130, y)
                paste(im, page_b, 130 + 380 + gap, y)
                if t > 40:
                    paste(im, head, 150, y - 56)

            # 四格
            if 44 <= t < 50.2:
                for k, cell in enumerate(cells):
                    if t > 44 + k * 0.7:
                        x = 130 + (k % 4) * 200
                        y = 1280
                        d.rounded_rectangle([x, y, x + 180, y + 150], radius=12, outline=COPPER if k < 3 else (176, 64, 48), width=3)
                        paste(im, cell, x + 28, y + 48)
                        if k == 3 and t > 46.6:
                            d.ellipse([x + 78, y + 20, x + 98, y + 40], fill=(176, 64, 48))

            # 桌宠探头
            if 33.0 <= t <= 34.2:
                u = (t - 33.0) / 1.2
                slide = np.sin(u * np.pi)
                paste(im, pet_big, int(940 + 80 * (1 - slide)), int(1480 - 30 * slide))

            # 品牌
            if 52.05 <= t < 57.6:
                paste(im, brand, 130, 760)
                paste(im, credit, 130, 900)
                bob = int(3 * np.sin(t * 3))
                paste(im, pet_sm, 130 + credit.width + 12, 898 + bob)

            # 字幕，底部 240px 内、左对齐
            for a, b, text in cues:
                if a <= t < b:
                    sp = cue_sprites[text] if light else cue_light[text]
                    paste(im, sp, 130, 1720)
                    break

            proc.stdin.write(im.tobytes())
            if i % 300 == 0:
                print(f"frame {i}/{nframes}", flush=True)
    finally:
        proc.stdin.close()
        proc.wait()
    if proc.returncode != 0:
        raise RuntimeError("promo picture failed")

    # 94 → 92 BPM，时长约 57.4s，尾上补到 58
    pic = os.path.join(OUT, "picture.mp4")
    pre = os.path.join(OUT, "mix_pre.wav")
    rate = 92 / 94
    # 压一下动态，尾部垫一层极轻底噪，只在最后 0.4 秒落到静音
    subprocess.check_call([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", MUSIC,
        "-f", "lavfi", "-t", "58", "-i", "anoisesrc=c=pink:r=48000:a=0.06",
        "-filter_complex",
        f"[0:a]atempo={rate:.6f},apad=whole_dur=58,acompressor=threshold=-18dB:ratio=2.5:attack=10:release=180:makeup=3,alimiter=limit=0.7[mu];"
        "[1:a]afade=t=out:st=57.55:d=0.4[bed];"
        "[mu][bed]amix=inputs=2:normalize=0:duration=first,afade=t=out:st=57.55:d=0.4[a]",
        "-map", "[a]", "-t", "58", "-ar", "48000", "-c:a", "pcm_s16le", pre,
    ])
    measured = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", pre, "-af", "loudnorm=I=-14:TP=-1.0:LRA=6:print_format=json", "-f", "null", "-"],
        capture_output=True,
    )
    text = measured.stderr.decode("utf-8", "replace")
    blob = text[text.rfind("{"):text.rfind("}") + 1]
    m = json.loads(blob)
    af = (
        "loudnorm=I=-14:TP=-1.0:LRA=6:linear=true:"
        f"measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
        f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}"
    )
    mix = os.path.join(OUT, "mix.wav")
    subprocess.check_call([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", pre,
        "-af", af, "-ar", "48000", "-c:a", "pcm_s16le", mix,
    ])
    subprocess.check_call([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", pic, "-i", mix,
        "-map", "0:v", "-map", "1:a",
        "-c:v", "libx264", "-b:v", "12M", "-minrate", "12M", "-maxrate", "12M", "-bufsize", "12M",
        "-x264-params", "nal-hrd=cbr",
        "-preset", "fast", "-pix_fmt", "yuv420p", "-r", "60",
        "-c:a", "aac", "-b:a", "256k",
        "-movflags", "+faststart", "-t", "58", FINAL,
    ])
    print("FINAL", FINAL)


if __name__ == "__main__":
    main()
