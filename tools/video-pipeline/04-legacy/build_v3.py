#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""StudyMate 演示片 v3 构建脚本：按镜头表切片 + 配音卡点 + 拼装。"""
import json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

OUT = r"D:\伴学\release\video\out"
SEG = os.path.join(OUT, "seg")
FLT = os.path.join(OUT, "filters")
RAW_POSTER = r"D:\伴学\release\poster\同砚海报-0.6.42-web.jpg"
GH_REPO = os.path.join(OUT, "gh-repo.png")
GH_REL = os.path.join(OUT, "gh-release.png")
FONT_R = r"C:/Windows/Fonts/msyh.ttc"
FONT_B = r"C:/Windows/Fonts/msyhbd.ttc"
FONT_M = r"C:/Windows/Fonts/consola.ttf"
FINAL = r"D:\伴学\release\video\01-流程片-成片-v3.mp4"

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


def build_poster():
    im = Image.open(RAW_POSTER).convert("RGB")
    w, _ = im.size
    ch = round(w * 9 / 16)
    im.crop((0, 28, w, 28 + ch)).resize((3200, 1800), Image.LANCZOS).save(
        os.path.join(OUT, "poster-a.png"))


def build_brand():
    W, H = 3200, 1800
    img = Image.new("RGB", (W, H), (15, 21, 18))
    d = ImageDraw.Draw(img)
    f_logo = ImageFont.truetype(FONT_B, 240)
    f_sub = ImageFont.truetype(FONT_R, 54)
    f_small = ImageFont.truetype(FONT_R, 40)
    f_mono = ImageFont.truetype(FONT_M, 40)

    def center(text, font, y, fill=(246, 243, 235)):
        box = d.textbbox((0, 0), text, font=font)
        d.text(((W - (box[2] - box[0])) / 2, y), text, font=font, fill=fill)

    center("同砚", f_logo, 520)
    center("S T U D Y   M A T E", f_sub, 830, (176, 196, 186))
    d.line([(W / 2 - 220, 960), (W / 2 + 220, 960)], fill=(70, 92, 82), width=3)
    center("v0.6.42   ·   MIT   ·   本地优先", f_small, 1020, (198, 210, 202))
    center("github.com/niuniuxx103/StudyMate", f_mono, 1110, (150, 176, 162))
    img.save(os.path.join(OUT, "brand.png"))


_label_cache = {}


def build_label(text):
    if text in _label_cache:
        return _label_cache[text]
    W, H = 1920, 1080
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT_B, 34)
    box = d.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    x, y = 72, 946
    pad_x, pad_y = 26, 16
    # 半透明底板 + 左侧强调条
    d.rounded_rectangle([x - pad_x, y - pad_y, x + tw + pad_x, y + th + pad_y],
                        radius=10, fill=(10, 16, 13, 150))
    d.rectangle([x - pad_x, y - pad_y, x - pad_x + 6, y + th + pad_y],
                fill=(120, 190, 160, 230))
    d.text((x, y - box[1] + 2), text, font=font, fill=(240, 240, 236, 245))
    path = os.path.join(OUT, "label-%d.png" % len(_label_cache))
    img.save(path)
    _label_cache[text] = path
    return path


def video_filter(kind, tl, label_path):
    if kind == "clip":
        chain = ("[0:v]scale=1920:1200:flags=lanczos,crop=1920:1080:0:30,"
                 "fps=30,setsar=1,tpad=stop_mode=clone:stop_duration=3,"
                 "trim=0:%0.3f,setpts=PTS-STARTPTS" % tl)
    else:
        chain = ("[0:v]scale=3200:1800:flags=lanczos,"
                 "zoompan=z='1+0.030*on/(30*%0.2f)':x='iw/2-(iw/zoom/2)':"
                 "y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=30,"
                 "tpad=stop_mode=clone:stop_duration=3,trim=0:%0.3f,"
                 "setpts=PTS-STARTPTS,setsar=1,"
                 "fade=t=in:st=0:d=0.45,fade=t=out:st=%0.2f:d=0.55" % (tl, tl, tl - 0.55))
    if label_path:
        chain += "[b];[1:v]format=rgba[l];[b][l]overlay=0:0:enable='between(t,0.6,%0.2f)'[v]" % (tl - 0.9)
    else:
        chain += "[v]"
    return chain


def build_shot(shot, cfg):
    sid = shot["id"]
    kind = shot["kind"]
    maxlen = shot["max"]
    pad = shot.get("pad", cfg["pad"])
    tempo_default = cfg["tempo"]
    audios = [os.path.join(cfg["vo"], a) for a in shot["audios"]]

    raw_len = sum(duration(a) for a in audios) + 0.3 * (len(audios) - 1)
    tl = min(maxlen, round(raw_len / tempo_default + pad, 2))
    tl = max(tl, 4.0)
    tempo = tempo_default
    if raw_len / tempo > tl - 0.55:
        tempo = raw_len / max(tl - 0.55, 1.0)

    label_path = build_label(shot["label"]) if shot.get("label") else None

    vout = os.path.join(SEG, sid + ".mp4")
    fpath = os.path.join(FLT, sid + ".txt")
    with open(fpath, "w", encoding="utf-8") as f:
        f.write(video_filter(kind, tl, label_path))

    if kind == "clip":
        src = ["-ss", str(shot["in"]), "-t", "%.2f" % tl, "-i", cfg["raw"]]
    else:
        img = {"poster": os.path.join(OUT, "poster-a.png"),
               "github": GH_REPO, "release": GH_REL,
               "brand": os.path.join(OUT, "brand.png")}[kind]
        src = ["-framerate", "30", "-loop", "1", "-t", "%.2f" % (tl + 1.0), "-i", img]
    if label_path:
        src += ["-loop", "1", "-t", "%.2f" % tl, "-i", label_path]

    sh(["ffmpeg", "-y", "-hide_banner"] + src +
       ["-filter_complex_script", fpath, "-map", "[v]", "-an",
        "-c:v", "libx264", "-crf", "18", "-preset", "medium",
        "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", vout])

    aout = os.path.join(SEG, sid + ".wav")
    inputs = []
    for a in audios:
        inputs += ["-i", a]
    n = len(audios)
    fg, labels = "", ""
    norm = "aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo"
    for i in range(n):
        if i < n - 1:
            fg += "[%d:a]%s,apad=pad_dur=0.3[p%d];" % (i, norm, i)
            labels += "[p%d]" % i
        else:
            fg += "[%d:a]%s[q%d];" % (i, norm, i)
            labels += "[q%d]" % i
    fg += ("%sconcat=n=%d:v=0:a=1,atempo=%0.4f,apad,atrim=0:%.3f,"
           "aresample=48000,aformat=channel_layouts=stereo[a]" % (labels, n, tempo, tl))
    sh(["ffmpeg", "-y", "-hide_banner"] + inputs +
       ["-filter_complex", fg, "-map", "[a]", "-c:a", "pcm_s16le", "-ar", "48000", aout])
    return sid, tl, tempo


def concat(list_path, files, out, extra):
    with open(list_path, "w", encoding="utf-8") as f:
        for p in files:
            f.write("file '%s'\n" % p.replace("\\", "/"))
    sh(["ffmpeg", "-y", "-hide_banner", "-f", "concat", "-safe", "0",
        "-i", list_path] + extra + [out])


if __name__ == "__main__":
    cfg = json.load(open(os.path.join(OUT, "shots.json"), encoding="utf-8"))
    build_poster()
    build_brand()

    rows = []
    for s in cfg["shots"]:
        sid, tl, tempo = build_shot(s, cfg)
        rows.append((sid, tl))
        print("%-16s len=%6.2f tempo=%.3f" % (sid, tl, tempo), flush=True)

    vids = [os.path.join(SEG, r[0] + ".mp4") for r in rows]
    wavs = [os.path.join(SEG, r[0] + ".wav") for r in rows]
    concat(os.path.join(OUT, "vlist.txt"), vids, os.path.join(OUT, "v-all.mp4"), ["-c", "copy"])
    concat(os.path.join(OUT, "alist.txt"), wavs, os.path.join(OUT, "a-all.wav"), ["-c", "copy"])

    sh(["ffmpeg", "-y", "-hide_banner", "-i", os.path.join(OUT, "v-all.mp4"),
        "-i", os.path.join(OUT, "a-all.wav"), "-af", "volume=-1.2dB",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", FINAL])
    print("TOTAL %.2f s -> %s" % (sum(r[1] for r in rows), FINAL))
