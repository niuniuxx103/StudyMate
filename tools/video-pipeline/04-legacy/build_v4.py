#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""StudyMate 演示片 v4：逐镜头核帧 -> 旁白贴画面 -> 60fps 抗抖 -> 拼装。"""
import json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = r"D:\伴学\release\video\out"
SEG = os.path.join(OUT, "seg4")
FLT = os.path.join(OUT, "filters4")
RAW_POSTER = r"D:\伴学\release\poster\同砚海报-0.6.42-web.jpg"
GH_REPO = os.path.join(OUT, "gh-repo.png")
GH_REL = os.path.join(OUT, "gh-release.png")
FONT_R = r"C:/Windows/Fonts/msyh.ttc"
FONT_B = r"C:/Windows/Fonts/msyhbd.ttc"
FONT_M = r"C:/Windows/Fonts/consola.ttf"
FINAL = r"D:\伴学\release\video\01-流程片-成片-v4.mp4"
FPS = 60

for d in (SEG, FLT):
    os.makedirs(d, exist_ok=True)


def sh(args):
    p = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p.returncode != 0:
        print("FAILED:", " ".join(args)[:500])
        print(p.stderr[-2500:])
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
    """整张海报完整入画：模糊底 + 居中全身，不裁切。"""
    W, H = 1920, 1080
    src = Image.open(RAW_POSTER).convert("RGB")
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
    canvas.convert("RGB").save(os.path.join(OUT, "poster-full.png"))
    print("poster-full", fw, fh, flush=True)


def build_brand():
    W, H = 1920, 1080
    img = Image.new("RGB", (W, H), (15, 21, 18))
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
    img.save(os.path.join(OUT, "brand.png"))


_label_cache = {}


def build_label(text):
    if text in _label_cache:
        return _label_cache[text]
    W, H = 1920, 1080
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT_B, 32)
    box = d.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    x, y = 64, 950
    pad_x, pad_y = 24, 14
    d.rounded_rectangle([x - pad_x, y - pad_y, x + tw + pad_x, y + th + pad_y],
                        radius=9, fill=(10, 16, 13, 148))
    d.rectangle([x - pad_x, y - pad_y, x - pad_x + 5, y + th + pad_y],
                fill=(120, 190, 160, 225))
    d.text((x, y - box[1] + 2), text, font=font, fill=(240, 240, 236, 245))
    path = os.path.join(OUT, "lb4-%d.png" % len(_label_cache))
    img.save(path)
    _label_cache[text] = path
    return path


STILL_SRC = {"poster": lambda: os.path.join(OUT, "poster-full.png"),
             "github": lambda: GH_REPO,
             "release": lambda: GH_REL,
             "brand": lambda: os.path.join(OUT, "brand.png")}


def video_filter(kind, tl, label_path, fade_in, fade_out, geo="app"):
    if kind == "clip":
        if geo == "full":
            box = "crop=2380:1339:100:100,scale=1920:1080:flags=lanczos"
        else:
            box = "crop=1800:1120:420:180,scale=1920:1080:flags=lanczos"
        chain = ("[0:v]fps=%d,%s,setsar=1,"
                 "tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % (FPS, box, tl))
    elif kind in ("github", "release"):
        chain = ("[0:v]scale=1920:1200:flags=lanczos,crop=1920:1080:0:60,setsar=1,fps=%d,"
                 "tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % (FPS, tl))
    else:
        chain = ("[0:v]scale=1920:1080:flags=lanczos,setsar=1,fps=%d,"
                 "tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % (FPS, tl))
    if fade_in:
        chain += ",fade=t=in:st=0:d=%.2f" % fade_in
    if fade_out:
        chain += ",fade=t=out:st=%0.2f:d=%.2f" % (tl - fade_out, fade_out)
    if label_path:
        chain += "[b];[1:v]format=rgba[l];[b][l]overlay=0:0:enable='between(t,0.5,%0.2f)'[v]" % (tl - 0.6)
    else:
        chain += "[v]"
    return chain


def build_shot(shot, cfg):
    sid = shot["id"]
    kind = shot["kind"]
    maxlen = shot["max"]
    label_path = build_label(shot["label"]) if shot.get("label") else None
    fade_in = 0.5 if kind in STILL_SRC else 0.0
    fade_out = 0.55 if (kind in ("brand", "poster") or sid.startswith("22-")) else 0.0

    tempo = 1.0
    if shot.get("vo"):
        vo = os.path.join(cfg["vo"], shot["vo"])
        raw = duration(vo)
        pad = shot.get("pad", cfg["pad"])
        chars = max(len(shot["text"].replace(" ", "")), 1)
        tempo = min(1.0, max(0.82, raw / (chars / 4.45)))
        if raw / tempo + pad > maxlen:
            tempo = raw / max(maxlen - pad, 1.0)
        tl = round(min(maxlen, raw / tempo + pad), 2)
        tl = max(tl, 3.4)
    else:
        tl = round(shot.get("dur", maxlen), 2)
        vo = None

    vout = os.path.join(SEG, sid + ".mp4")
    fpath = os.path.join(FLT, sid + ".txt")
    with open(fpath, "w", encoding="utf-8") as f:
        f.write(video_filter(kind, tl, label_path, fade_in, fade_out, shot.get("geo", "app")))

    if kind == "clip":
        src = ["-ss", str(shot["in"]), "-t", "%.2f" % (tl + 0.6), "-i", cfg["raw"]]
    else:
        src = ["-framerate", str(FPS), "-loop", "1", "-t", "%.2f" % (tl + 1.0), "-i", STILL_SRC[kind]()]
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
    cfg = json.load(open(os.path.join(OUT, "shots4.json"), encoding="utf-8"))
    build_poster_full()
    build_brand()

    rows = []
    for s in cfg["shots"]:
        sid, tl, tempo = build_shot(s, cfg)
        rows.append((sid, tl))
        print("%-14s len=%6.2f tempo=%.3f" % (sid, tl, tempo), flush=True)

    vids = [os.path.join(SEG, r[0] + ".mp4") for r in rows]
    wavs = [os.path.join(SEG, r[0] + ".wav") for r in rows]
    concat(os.path.join(OUT, "vlist4.txt"), vids, os.path.join(OUT, "v4-all.mp4"), ["-c", "copy"])
    concat(os.path.join(OUT, "alist4.txt"), wavs, os.path.join(OUT, "a4-all.wav"), ["-c", "copy"])

    sh(["ffmpeg", "-y", "-hide_banner", "-i", os.path.join(OUT, "v4-all.mp4"),
        "-i", os.path.join(OUT, "a4-all.wav"), "-af", "volume=-1.2dB",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", FINAL])
    print("TOTAL %.2f s -> %s" % (sum(r[1] for r in rows), FINAL))

