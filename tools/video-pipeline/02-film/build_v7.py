# -*- coding: utf-8 -*-
"""StudyMate 演示片 v7：在 v6 的 24 镜头基础上，补「笔记本浮窗」「AI 对话浮窗」「六套桌宠」「三套主题」
   四段，并撤掉 v6 里那段设置页（18-settings）。旧镜头画面直接复用 out/seg6，不再二次编码。
"""
import json, os, subprocess, sys
import numpy as np
import wave
from PIL import Image, ImageDraw, ImageFont

OUT = r"D:\伴学\release\video\out"
SEG6 = os.path.join(OUT, "seg6")
SEG7 = os.path.join(OUT, "seg7")
FLT = os.path.join(OUT, "filters7")
POSTER = os.path.join(OUT, "poster-full2.png")
BRAND = os.path.join(OUT, "brand.png")
FONT_R = r"C:/Windows/Fonts/msyh.ttc"
FONT_B = r"C:/Windows/Fonts/msyhbd.ttc"
FINAL = r"D:\伴学\release\video\01-流程片-成片-v7.mp4"
FPS = 60
F0_TARGET = 116.0

for d in (SEG7, FLT):
    os.makedirs(d, exist_ok=True)

SRC = {
    "app": os.path.join(OUT, "take4-app.mp4"),
    "plan": os.path.join(OUT, "take5b-plan.mp4"),
    "tour": os.path.join(OUT, "take7-tour.mp4"),
    "repo": os.path.join(OUT, "take3e-gh.mp4"),
    "rel": os.path.join(OUT, "take3f-rel.mp4"),
    "bub": r"D:\伴学\release\video\raw\2026-12-13 02-11-20.mkv",
    "desk": r"D:\伴学\release\video\raw\recording-1797143311721.mp4",
    "site": os.path.join(OUT, "site-pan.mp4"),
    "themevid": os.path.join(OUT, "theme-shot.mp4"),
}
STILL = {"poster": POSTER, "brand": BRAND}

NEW = [
    {
        "id": "01d-note", "kind": "clip", "src": "desk", "in": 552.0,
        "crop": "1646:1010:560:400", "vo": "01d-note.wav", "pad": 0.5,
        "label": "笔记本浮窗",
        "text": "点开笔记本，这一节的笔记就摊在课件上，题号、看法、关键那句加粗。",
    },
    {
        "id": "01e-ai", "kind": "clip", "src": "desk", "in": 573.6,
        "crop": "1972:1210:300:200", "vo": "01e-ai.wav", "pad": 0.5,
        "label": "AI 对话浮窗",
        "text": "点开 AI 对话，它缩成一张小卡贴在题目旁边，你问这一步为什么这么走，它就着这道题答。",
    },
    {
        "id": "01f-pet", "kind": "clip", "src": "desk", "in": 464.0,
        "crop": "2260:1294:300:150", "vo": "01f-pet.wav", "pad": 0.3,
        "label": "桌宠 · 六套皮肤",
        "text": "设置里有六套桌宠皮肤，换一只，屏幕边上那只当场就变；呈现方式还能选立体或者平面贴纸。",
    },
    {
        "id": "01g-theme", "kind": "full", "src": "themevid", "in": 0, "dur": 9.0,
        "vo": "01g-theme.wav", "pad": 0.45, "label": "",
        "text": "外观有三套主题，基本、荷塘、月夜，换一套，整个界面跟着换，连桌宠的配色也一起换。",
    },
]
DROP = {"18-settings"}
FORCE = {"01-poster","01f-pet"}
FADE_IN = {"01f-pet": 0.45}
AFTER = "01b-bub"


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


def load_wav(path):
    with wave.open(path) as w:
        ch, sw, sr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    elif sw == 4:
        a = np.frombuffer(raw, dtype="<f4").astype(np.float32)
    else:
        a = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2 ** 31
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a, sr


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


def build_label(text):
    if not text:
        return None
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
    path = os.path.join(OUT, "lb7-%d.png" % (abs(hash(text)) % 100000))
    img.save(path)
    return path


def video_filter(kind, tl, label_path, crop, fade_in, fade_out):
    pre = "[0:v]fps=%d" % FPS
    if crop:
        pre += ",crop=%d:%d:%d:%d" % tuple(crop)
    if kind == "clip":
        chain = (
            pre + ",split[bg][fg0];"
            "[bg]scale=1920:1200:force_original_aspect_ratio=increase,crop=1920:1080,"
            "gblur=sigma=44,eq=brightness=-0.20:saturation=0.55[bgx];"
            "[fg0]scale=1728:1080:force_original_aspect_ratio=decrease:flags=lanczos[fgx];"
            "[bgx][fgx]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2[base];"
            "[base]setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % tl
        )
    elif kind == "full":
        chain = (pre + ",scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,"
                 "setsar=1,tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % tl)
    else:
        chain = (pre + ",scale=1920:1080:flags=lanczos,setsar=1,"
                 "tpad=stop_mode=clone:stop_duration=2,trim=0:%0.3f,setpts=PTS-STARTPTS" % tl)
    if fade_in:
        chain += ",fade=t=in:st=0:d=%.2f" % fade_in
    if fade_out:
        chain += ",fade=t=out:st=%0.2f:d=%.2f" % (tl - fade_out, fade_out)
    if label_path:
        chain += "[b];[1:v]format=rgba[l];[b][l]overlay=0:0:enable='between(t,0.4,%0.2f)'[v]" % (tl - 0.5)
    else:
        chain += "[v]"
    return chain


def audio_chain(vo, tl, tempo):
    try:
        a, sr = load_wav(vo)
        f0 = f0_med(a, sr)
    except Exception:
        f0 = 0.0
    ratio = 1.0
    if f0 > 60:
        ratio = min(1.10, max(0.88, F0_TARGET / f0))
    at = tempo / ratio
    return ("aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            "asetrate=%.0f,aresample=48000,atempo=%0.5f,"
            "loudnorm=I=-17:LRA=9:TP=-2,atempo=%0.5f,apad,atrim=0:%.3f,"
            "aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo[a]"
            % (48000 * ratio, 1.0 / ratio, at, tl)), f0, ratio


def build_shot(shot, cfg):
    sid = shot["id"]
    kind = shot["kind"]
    label_path = build_label(shot.get("label")) if shot.get("label") else None
    fade_in = FADE_IN.get(sid, 0.35 if kind in STILL else 0.0)
    fade_out = 0.6 if (kind in ("brand", "poster") or sid == "15-rec") else 0.0
    crop = shot.get("crop")
    if isinstance(crop, str):
        crop = [int(x) for x in crop.split(":")]

    tempo = 1.0
    if shot.get("vo"):
        vo = os.path.join(cfg["vo"], shot["vo"])
        raw = duration(vo)
        pad = shot.get("pad", cfg["pad"])
        chars = max(len(shot["text"].replace(" ", "")), 1)
        tempo = min(1.0, max(0.90, raw / (chars / 4.45)))
        tl = round(raw / tempo + pad, 2)
    else:
        tl = round(shot.get("dur", 0), 2)
        vo = None

    vout = os.path.join(SEG7, sid + ".mp4")
    have = False
    if sid not in FORCE:
        for reuse in (vout, os.path.join(SEG6, sid + ".mp4")):
            if os.path.exists(reuse) and abs(duration(reuse) - tl) <= 0.06:
                if reuse != vout:
                    sh(["ffmpeg", "-y", "-hide_banner", "-i", reuse, "-c", "copy", vout])
                have = True
                break
    if not have:
        fpath = os.path.join(FLT, sid + ".txt")
        with open(fpath, "w", encoding="utf-8") as f:
            f.write(video_filter(kind, tl, label_path, crop, fade_in, fade_out))
        if kind in ("clip", "full"):
            src = ["-ss", str(shot["in"]), "-t", "%.2f" % (tl + 0.8), "-i", SRC[shot["src"]]]
        else:
            src = ["-framerate", str(FPS), "-loop", "1", "-t", "%.2f" % (tl + 1.0), "-i", STILL[kind]]
        if label_path:
            src += ["-framerate", str(FPS), "-loop", "1", "-t", "%.2f" % tl, "-i", label_path]
        sh(["ffmpeg", "-y", "-hide_banner"] + src +
           ["-filter_complex_script", fpath, "-map", "[v]", "-an",
            "-c:v", "libx264", "-crf", "17", "-preset", "medium",
            "-pix_fmt", "yuv420p", "-r", str(FPS), "-g", "120", vout])

    aout = os.path.join(SEG7, sid + ".wav")
    if vo:
        af, f0, ratio = audio_chain(vo, tl, tempo)
        sh(["ffmpeg", "-y", "-hide_banner", "-i", vo, "-filter_complex", af,
            "-map", "[a]", "-c:a", "pcm_s16le", "-ar", "48000", aout])
        return sid, tl, tempo, f0, ratio, have
    sh(["ffmpeg", "-y", "-hide_banner", "-f", "lavfi",
        "-i", "anullsrc=r=48000:cl=stereo", "-t", "%.2f" % tl,
        "-c:a", "pcm_s16le", aout])
    return sid, tl, tempo, 0.0, 1.0, have


def concat(list_path, files, out, extra):
    with open(list_path, "w", encoding="utf-8") as f:
        for p in files:
            f.write("file '%s'\n" % p.replace("\\", "/"))
    sh(["ffmpeg", "-y", "-hide_banner", "-f", "concat", "-safe", "0",
        "-i", list_path] + extra + [out])


def make_plan():
    cfg = json.load(open(os.path.join(OUT, "shots6.json"), encoding="utf-8"))
    shots = [s for s in cfg["shots"] if s["id"] not in DROP]
    idx = [s["id"] for s in shots].index(AFTER) + 1
    shots[idx:idx] = NEW[:2]
    j = [s["id"] for s in shots].index("19-repo")
    shots[j:j] = NEW[2:]
    cfg["shots"] = shots
    json.dump(cfg, open(os.path.join(OUT, "shots7.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    return cfg


if __name__ == "__main__":
    cfg = make_plan()
    rows = []
    marks = {}
    t = 0.0
    for s in cfg["shots"]:
        sid, tl, tempo, f0, ratio, have = build_shot(s, cfg)
        rows.append((sid, tl))
        marks[sid] = round(t, 2)
        t += tl
        print("%-12s %6.2f tempo=%.3f f0=%3.0f pitch=%.3f %s" %
              (sid, tl, tempo, f0, ratio, "reuse" if have else "new"), flush=True)

    vids = [os.path.join(SEG7, r[0] + ".mp4") for r in rows]
    wavs = [os.path.join(SEG7, r[0] + ".wav") for r in rows]
    concat(os.path.join(OUT, "vlist7.txt"), vids, os.path.join(OUT, "v7-all.mp4"), ["-c", "copy"])
    concat(os.path.join(OUT, "alist7.txt"), wavs, os.path.join(OUT, "a7-all.wav"), ["-c", "copy"])

    sh(["ffmpeg", "-y", "-hide_banner", "-i", os.path.join(OUT, "v7-all.mp4"),
        "-i", os.path.join(OUT, "a7-all.wav"), "-af", "volume=-1.2dB",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", FINAL])
    json.dump(marks, open(os.path.join(OUT, "marks7.json"), "w"), indent=1)
    print("TOTAL %.2f s -> %s" % (t, FINAL))






