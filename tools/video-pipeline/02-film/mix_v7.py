# -*- coding: utf-8 -*-
"""v7 声音：去掉 v6 的底噪床（那层是「杂音」的主因），全片只留旁白 + 3 处同一款纸页擦过。"""
import json, os, subprocess, wave
import numpy as np

OUT = r"D:\伴学\release\video\out"
VID = r"D:\伴学\release\video\01-流程片-成片-v7.mp4"
TMP = os.path.join(OUT, "tmp7-mix.mp4")
SR = 48000
rng = np.random.default_rng(11)

marks = json.load(open(os.path.join(OUT, "marks7.json"), encoding="utf-8"))
p = subprocess.run(["ffmpeg", "-hide_banner", "-i", VID], capture_output=True,
                   text=True, encoding="utf-8", errors="replace")
total = 0.0
for line in p.stderr.splitlines():
    if "Duration:" in line:
        h, m, s = line.split("Duration:")[1].split(",")[0].strip().split(":")
        total = int(h) * 3600 + int(m) * 60 + float(s)
        break
print("total", total)

N = int(total * SR)
buf = np.zeros(N, dtype=np.float32)


def paper(dur=0.30, gain=0.055):
    n = int(dur * SR)
    t = np.arange(n) / SR
    x = rng.normal(0, 1, n).astype(np.float32)
    hp = np.zeros(n, dtype=np.float32)
    prev = 0.0
    for i in range(n):
        hp[i] = 0.86 * (hp[i - 1] if i else 0) + 0.86 * (x[i] - prev)
        prev = x[i]
    lp2 = np.zeros(n, dtype=np.float32)
    b = 1 - np.exp(-2 * np.pi * 5200 / SR)
    for i in range(1, n):
        lp2[i] = lp2[i - 1] + b * (hp[i] - lp2[i - 1])
    envl = np.exp(-t * 9.0) * (1 - np.exp(-t * 260))
    return (lp2 * envl * gain).astype(np.float32)


def place(x, t):
    i = int(t * SR)
    if i < 0:
        x = x[-i:]
        i = 0
    n = min(len(x), N - i)
    if n > 0:
        buf[i:i + n] += x[:n]


for sid in ("02-lib", "07-map", "18a-site"):
    t = marks[sid] - 0.14
    print("swipe", sid, round(t, 2))
    place(paper(), t)

buf = np.clip(buf, -1, 1)
st = np.stack([buf, buf], axis=1)
pcm = (st * 32767).astype("<i2")
wpath = os.path.join(OUT, "sfx7.wav")
with wave.open(wpath, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())

subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", VID, "-i", wpath,
                "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0,alimiter=limit=0.96[a]",
                "-map", "0:v", "-map", "[a]", "-c:v", "copy",
                "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", TMP], check=True)
os.replace(TMP, VID)
print("muxed", VID)
