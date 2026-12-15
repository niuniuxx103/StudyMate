#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""StudyMate 演示片 v5：全屏实录（复习四轮 / 线索链 / 导图 / 费曼三轮 / 资料 / 用量 / 设置）+ GitHub。
源素材全部 2560x1600 整屏录制，成片 1920x1080，16:10 素材用暗化模糊底做边，不裁掉界面。
"""
import json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = r"D:\伴学\release\video\out"
SEG = os.path.join(OUT, "seg5")
FLT = os.path.join(OUT, "filters5")
POSTER = os.path.join(OUT, "poster-full.png")
BRAND = os.path.join(OUT, "brand.png")
FONT_R = r"C:/Windows/Fonts/msyh.ttc"
FONT_B = r"C:/Windows/Fonts/msyhbd.ttc"
FONT_M = r"C:/Windows/Fonts/consola.ttf"
FINAL = r"D:\伴学\release\video\01-流程片-成片-v5.mp4"
FPS = 60

SRC = {
    "app": os.path.join(OUT, "take4-app.mp4"),
    "plan": os.path.join(OUT, "take5b-plan.mp4"),
    "tour": os.path.join(OUT, "take7-tour.mp4"),
    "repo": os.path.join(OUT, "take3e-gh.mp4"),
    "rel": os.path.join(OUT, "take3f-rel.mp4"),
}
STILL = {"poster": POSTER, "brand": BRAND}

for d in (SEG, FLT):
    os.makedirs(d, exist_ok=True)


def sh(args):
    p = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        print("FAILED:", " ".join(args)[:600])
        print(p.stderr[-3000:])
        sys.exit(1)
    return p.stderr


def duration(path):
    p = subprocess.run(["ffmpeg", "-hide_banner", "-i", path],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    for line in p.stderr.splitlines():
        if "Duration:" in line:
            t = line.split("Duration:")[1].split(",")[0].strip()
            h, m, s = t.split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
    return -1.0


def build_poster_full():
    W, H = 1920, 1080
    src = Image.open(r"D:\伴学\release\poster\同砚海报-0.6.42-web.jpg").convert("RGB")
    sw, sh_ = src.size
    k = max(W / sw, H / sh_)
    bg = src.resize((int(sw * k) + 2, int(sh_ * k) + 2), Image.LANCZOS)
    bw, bh = bg.size
    bg = bg.crop(((bw - W) // 2, (bh - H) // 2, (bw - W) // 2 + W, (bh - H) // 2 + H))
    bg = bg.filter(ImageFilter.GaussianBlur(38))
    bg = Image.blend(bg, Image.new("RGB", (W, H), (12, 16, 14)), 0.62)
    fh = H - 80
    fw = round(sw * fh / sh_)
    fg = src.resize((fw, fh), Image.LANCZOS)
    x, y = (W - fw) // 2, 40
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rectangle([x + 8, y + 14, x + fw + 8, y + fh + 14], fill=(0, 0, 0, 135))
    shadow = shadow.filter(ImageFilter.GaussianBlur(18))
    canvas = bg.convert("RGBA")
    canvas.alpha_composite(shadow)
    canvas.paste(fg, (x, y))
    canvas.convert("RGB").save(POSTER)
    print("poster-full", fw, fh, flush=True)


def build_brand():
    W, H = 1920, 1080
    img = Image.new("RGB", (W, H), (13, 18, 22))
    d = ImageDraw.Draw(img)
    f_logo = ImageFont.truetype(FONT_B, 150)
    f_sub = ImageFont.truetype(FONT_R, 34)
    f_small = ImageFont.truetype(FONT_R, 26)
    f_mono = ImageFont.truetype(FONT_M, 26)

    def center(text, font, y, fill=(246, 243, 235)):
        box = d.textbbox((0, 0), text, font=font)
        d.text(((W - (box[2] - box[0])) / 2, y), text, font=font, fill=fill)

    center("同砚", f_logo, 352)
    center("S T U D Y   M A T E", f_sub, 545, (176, 196, 186))
    d.line([(W / 2 - 150, 620), (W / 2 + 150, 620)], fill=(70, 92, 82), width=2)
    center("v0.6.42   ·   MIT   ·   本地优先", f_small, 655, (198, 210, 202))
    center("github.com/niuniuxx103/StudyMate", f_mono, 710, (150, 176, 162))
    img.save(BRAND)


_label_cache = {}


def build_label(text):
    if text in _label_cache:
        return _label_cache[text]
    W, H = 1920, 1080
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT_B, 30)
    box = d.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    x, y = 132, 972
    pad_x, pad_y = 22, 12
    d.rounded_rectangle([x - pad_x, y - pad_y, x + tw + pad_x, y + th + pad_y],
                        radius=8, fill=(8, 14, 12, 140))
    d.rectangle([x - pad_x, y - pad_y, x - pad_x + 5, y + th + pad_y],
                fill=(120, 190, 160, 220))
    d.text((x, y - box[1] + 2), text, font=font, fill=(240, 240, 236, 240))
    path = os.path.join(OUT, "lb5-%d.png" % len(_label_cache))
    img.save(path)
    _label_cache[text] = path
    return path


def video_filter(kind, tl, label_path, fade_in, fade_out):
    if kind == "clip":
        chain = (
            "[0:v]fps=%d,split[bg][fg0];"
            "[bg]scale=1920:1200:force_original_aspect_ratio=increase,crop=1920:1080,"
            "gblur=sigma=44,eq=brightness=-0.20:saturation=0.55[bgx];"
            "[fg0]scale=1728:1080:flags=lanczos[fgx];"
            "[bgx][fgx]overlay=96:0[base];"
            "[base]setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % (FPS, tl)
        )
    else:
        chain = ("[0:v]scale=1920:1080:flags=lanczos,setsar=1,fps=%d,"
                 "tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % (FPS, tl))
    if fade_in:
        chain += ",fade=t=in:st=0:d=%.2f" % fade_in
    if fade_out:
        chain += ",fade=t=out:st=%0.2f:d=%.2f" % (tl - fade_out, fade_out)
    if label_path:
        chain += "[b];[1:v]format=rgba[l];[b][l]overlay=0:0:enable='between(t,0.4,%0.2f)'[v]" % (tl - 0.5)
    else:
        chain += "[v]"
    return chain


def build_shot(shot, cfg):
    sid = shot["id"]
    kind = shot["kind"]
    maxlen = shot.get("max", 0)
    label_path = build_label(shot["label"]) if shot.get("label") else None
    fade_in = 0.35 if kind in STILL else 0.0
    fade_out = 0.6 if (kind in ("brand", "poster") or sid == "15-rec") else 0.0

    tempo = 1.0
    if shot.get("vo"):
        vo = os.path.join(cfg["vo"], shot["vo"])
        raw = duration(vo)
        pad = shot.get("pad", cfg["pad"])
        chars = max(len(shot["text"].replace(" ", "")), 1)
        # 只允许放慢（>=0.9），绝不加速、绝不截断配音
        tempo = min(1.0, max(0.90, raw / (chars / 4.45)))
        tl = round(raw / tempo + pad, 2)
        if shot.get("max") and tl > shot["max"]:
            print("WARN %s tl=%.2f > max=%s" % (sid, tl, shot["max"]))
    else:
        tl = round(shot.get("dur", maxlen), 2)
        vo = None

    vout = os.path.join(SEG, sid + ".mp4")
    fpath = os.path.join(FLT, sid + ".txt")
    with open(fpath, "w", encoding="utf-8") as f:
        f.write(video_filter(kind, tl, label_path, fade_in, fade_out))

    if kind == "clip":
        src = ["-ss", str(shot["in"]), "-t", "%.2f" % (tl + 0.8), "-i", SRC[shot["src"]]]
    else:
        src = ["-framerate", str(FPS), "-loop", "1", "-t", "%.2f" % (tl + 1.0), "-i", STILL[kind]]
    if label_path:
        src += ["-framerate", str(FPS), "-loop", "1", "-t", "%.2f" % tl, "-i", label_path]

    sh(["ffmpeg", "-y", "-hide_banner"] + src +
       ["-filter_complex_script", fpath, "-map", "[v]", "-an",
        "-c:v", "libx264", "-crf", "17", "-preset", "medium",
        "-pix_fmt", "yuv420p", "-r", str(FPS), "-g", "120", vout])

    aout = os.path.join(SEG, sid + ".wav")
    if vo:
        fg = ("[0:a]aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,"
              "atempo=%0.4f,apad,atrim=0:%.3f,"
              "aresample=48000,aformat=channel_layouts=stereo[a]" % (tempo, tl))
        sh(["ffmpeg", "-y", "-hide_banner", "-i", vo,
            "-filter_complex", fg, "-map", "[a]", "-c:a", "pcm_s16le", "-ar", "48000", aout])
    else:
        sh(["ffmpeg", "-y", "-hide_banner", "-f", "lavfi",
            "-i", "anullsrc=r=48000:cl=stereo", "-t", "%.2f" % tl,
            "-c:a", "pcm_s16le", aout])
    return sid, tl, tempo


def concat(list_path, files, out, extra):
    with open(list_path, "w", encoding="utf-8") as f:
        for p in files:
            f.write("file '%s'\n" % p.replace("\\", "/"))
    sh(["ffmpeg", "-y", "-hide_banner", "-f", "concat", "-safe", "0",
        "-i", list_path] + extra + [out])


if __name__ == "__main__":
    cfg = json.load(open(os.path.join(OUT, "shots5.json"), encoding="utf-8"))
    build_poster_full()
    build_brand()

    rows = []
    for s in cfg["shots"]:
        sid, tl, tempo = build_shot(s, cfg)
        rows.append((sid, tl))
        print("%-13s len=%6.2f tempo=%.3f" % (sid, tl, tempo), flush=True)

    vids = [os.path.join(SEG, r[0] + ".mp4") for r in rows]
    wavs = [os.path.join(SEG, r[0] + ".wav") for r in rows]
    concat(os.path.join(OUT, "vlist5.txt"), vids, os.path.join(OUT, "v5-all.mp4"), ["-c", "copy"])
    concat(os.path.join(OUT, "alist5.txt"), wavs, os.path.join(OUT, "a5-all.wav"), ["-c", "copy"])

    sh(["ffmpeg", "-y", "-hide_banner", "-i", os.path.join(OUT, "v5-all.mp4"),
        "-i", os.path.join(OUT, "a5-all.wav"), "-af", "volume=-1.2dB",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", FINAL])
    print("TOTAL %.2f s -> %s" % (sum(r[1] for r in rows), FINAL))
