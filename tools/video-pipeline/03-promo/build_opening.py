# -*- coding: utf-8 -*-
"""宣传片新开场 00a + 00b：1080×1920/60fps，7.6 秒。

00a  纯文字卡，淡入 + 缓慢推近
00b  Word 知识点表浮在纸色背景上（multiply 混合），微滚动 + 末段滑出
"""
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

FF = r"D:\Tools\ffmpeg\bin\ffmpeg.exe"
OUT = Path(r"D:\伴学\release\video\out\promo6\opening")
VO = Path(r"D:\伴学\release\video\audio\vo6_doubao")
TAB = Path(r"C:\Users\hp\AppData\Local\Temp\tab_a.jpg")

W, H, FPS = 1080, 1920, 60
PAPER = "0xF2EDE3"
INK = (20, 22, 26)
SERIF = r"C:\Windows\Fonts\NotoSerifSC-VF.ttf"
DUR_A = 3.80
DUR_B = 3.80

OUT.mkdir(parents=True, exist_ok=True)


def font(size, weight):
    f = ImageFont.truetype(SERIF, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def make_card():
    img = Image.new("RGB", (W, H), (242, 237, 227))
    d = ImageDraw.Draw(img)
    lines = [("网课最大的问题", 108, "SemiBold", 900), ("不是你听不懂", 108, "Regular", 1078)]
    for text, size, weight, cy in lines:
        f = font(size, weight)
        box = d.textbbox((0, 0), text, font=f)
        w, h = box[2] - box[0], box[3] - box[1]
        d.text(((W - w) / 2 - box[0], cy - h / 2 - box[1]), text, font=f, fill=INK)
    p = OUT / "00a_card.png"
    img.save(p)
    print("卡片", p.name, img.size)
    return p


def run(args):
    r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="ignore")
    if r.returncode != 0:
        print("ERR", " ".join(args[-6:]))
        print(r.stderr[-1200:])
    return r.returncode == 0


def _ease(p):
    if p <= 0:
        return 0.0
    if p >= 1:
        return 1.0
    return 1.0 - (1.0 - p) ** 3


def _glyph(ch, f):
    """把一个字渲染成 L 蒙版，返回 (蒙版, 相对左进点的 dx, 相对基线的 dy)。"""
    pad, by, cw, chh = 30, 200, 240, 260
    tmp = Image.new("L", (cw, chh), 0)
    ImageDraw.Draw(tmp).text((pad, by), ch, font=f, fill=255, anchor="ls")
    bb = tmp.getbbox()
    return tmp.crop(bb), bb[0] - pad, bb[1] - by


def build_a_anim():
    """逐字上浮 + 铜线落款 + 全程 2.2% 缓推。逐帧 Pillow 渲染，rawvideo 直灌 ffmpeg。"""
    import numpy as np
    TRACK, STAG, GDUR, RISE = 4, 0.055, 0.42, 22
    lines = [("网课最大的问题", font(108, "SemiBold"), 940, 0.00),
             ("不是你听不懂", font(108, "Regular"), 1118, 0.62)]
    items = []
    for text, f, base, t0 in lines:
        adv = [f.getlength(ch) for ch in text]
        x = (W - (sum(adv) + TRACK * (len(text) - 1))) / 2
        for i, ch in enumerate(text):
            m, dx, dy = _glyph(ch, f)
            items.append({"m": m, "ink": Image.new("RGB", m.size, INK),
                          "xy": (int(round(x + dx)), int(round(base + dy))),
                          "t0": t0 + i * STAG, "arr": np.asarray(m).astype(np.float32)})
            x += adv[i] + TRACK

    dest = OUT / "00a.mp4"
    cmd = [FF, "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", str(VO / "00a.wav"),
           "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", f"{DUR_A}", "-y", str(dest)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    marks = {0: 0.0, 12: 0.2, 24: 0.4, 36: 0.6, 48: 0.8, 60: 1.0, 84: 1.4, 114: 1.9}
    keys = {}
    for n in range(int(DUR_A * FPS)):
        t = n / FPS
        img = Image.new("RGB", (W, H), (242, 237, 227))
        for it in items:
            e = _ease((t - it["t0"]) / GDUR)
            if e <= 0:
                continue
            if e >= 1:
                mask = it["m"]
            else:
                mask = Image.fromarray((it["arr"] * e).astype("uint8"))
            img.paste(it["ink"], (it["xy"][0], it["xy"][1] + int(round(RISE * (1 - e)))), mask)
        lp = _ease((t - 1.40) / 0.50)
        if lp > 0:
            hw = int(150 * lp)
            ImageDraw.Draw(img).rectangle([W // 2 - hw, 1190, W // 2 + hw, 1193], fill=(180, 113, 59))
        s = 1.0 + 0.022 * (t / DUR_A)
        nw, nh = int(W * s), int(H * s)
        big = img.resize((nw, nh), Image.BILINEAR)
        ox, oy = (nw - W) // 2, (nh - H) // 2
        img = big.crop((ox, oy, ox + W, oy + H))
        p.stdin.write(img.tobytes())
        if n in marks:
            keys[n] = img.copy()
    p.stdin.close()
    p.wait()
    print("00a", "OK" if dest.exists() else "FAIL", dest.stat().st_size if dest.exists() else 0)

    tw, th = 270, 480
    sheet = Image.new("RGB", (tw * 4, th * 2), (255, 255, 255))
    for i, n in enumerate(sorted(keys)):
        sheet.paste(keys[n].resize((tw, th), Image.LANCZOS), (tw * (i % 4), th * (i // 4)))
    sheet.save(OUT / "00a_关键帧.png")
    print("关键帧联系表 00a_关键帧.png", list(marks.values()))
    return dest


def make_tab():
    """把 Word 白底换成纸色：逐像素 multiply，白→纸色、浅灰线→深一点的纸色、黑字不动。"""
    import numpy as np
    img = Image.open(TAB).convert("RGB")
    arr = np.asarray(img).astype("float32") / 255.0
    arr[arr > 0.985] = 1.0          # 压掉 JPEG 噪点，避免纸面发脏
    paper = np.array([242, 237, 227], dtype="float32") / 255.0
    out = (arr * paper * 255.0).clip(0, 255).astype("uint8")
    p = OUT / "tab_paper.png"
    Image.fromarray(out).save(p)
    print("表格纸化", p.name, img.size)
    return p


def build_b(tab):
    dest = OUT / "00b.mp4"
    slide_start = DUR_B - 0.9
    ok = run([FF, "-hide_banner", "-loglevel", "error",
              "-f", "lavfi", "-i", f"color=c={PAPER}:s={W}x{H}:d={DUR_B}:r={FPS}",
              "-loop", "1", "-framerate", str(FPS), "-t", f"{DUR_B}", "-i", str(tab),
              "-i", str(VO / "00b.wav"),
              "-filter_complex",
              # 表格窗口：1042×620 起于 (398,378)，避开右侧滚动条和底部状态栏；图已预混好纸色
              f"[1:v]crop=1042:620:398:'378+t*16',scale=1000:596[tab];"
              f"[0:v][tab]overlay=x=40:y='if(lt(t,{slide_start}),520,520-(t-{slide_start})*1400)':"
              f"eval=frame,format=yuv420p[v]",
              "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p",
              "-r", str(FPS), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", f"{DUR_B}", "-y", str(dest)])
    print("00b", "OK" if ok else "FAIL", dest.stat().st_size if dest.exists() else 0)
    return dest


if __name__ == "__main__":
    card = make_card()
    a = build_a_anim()
    b = build_b(make_tab())
    if a.exists() and b.exists():
        lst = OUT / "concat.txt"
        lst.write_text(f"file '{a.as_posix()}'\nfile '{b.as_posix()}'\n", encoding="utf-8")
        joined = OUT / "同砚-开场-00a00b-1080x1920.mp4"
        run([FF, "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst),
             "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
             "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-y", str(joined)])
        print("拼接", joined.name, round(joined.stat().st_size / 1024 / 1024, 1), "MB")