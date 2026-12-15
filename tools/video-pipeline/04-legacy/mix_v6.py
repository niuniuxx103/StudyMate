# -*- coding: utf-8 -*-
"""v6 声音：全片一条纸面底噪 + 只用两种音效（纸页擦过 ×5 / 尾卡一声低落）"""
import json, os, subprocess, wave
import numpy as np

OUT = r"D:\伴学\release\video\out"
VID = r"D:\伴学\release\video\01-流程片-成片-v6.mp4"
TMP = r"D:\伴学\release\video\01-流程片-成片-v6-mix.mp4"
SR = 48000
rng = np.random.default_rng(11)

marks = json.load(open(os.path.join(OUT, "marks6.json"), encoding="utf-8"))
total = 0.0
for sid, t in marks.items():
    pass
import subprocess as sp
p = sp.run(["ffmpeg", "-hide_banner", "-i", VID], capture_output=True, text=True, encoding="utf-8", errors="replace")
for line in p.stderr.splitlines():
    if "Duration:" in line:
        h, m, s = line.split("Duration:")[1].split(",")[0].strip().split(":")
        total = int(h) * 3600 + int(m) * 60 + float(s)
        break
print("total", total)

N = int(total * SR)
buf = np.zeros(N, dtype=np.float32)

# ---------- 床：纸面/房间底噪 ----------
white = rng.normal(0, 1, N).astype(np.float32)
lp = np.zeros(N + 1, dtype=np.float32)
a = 0.0025                       # 一阶低通，截止 ~19Hz? 实际取 700Hz 附近
a = 1 - np.exp(-2 * np.pi * 700 / SR)
for i in range(1, N + 1):
    lp[i] = lp[i - 1] + a * (white[i - 1] - lp[i - 1])
bed = lp[1:]
# 慢速起伏（每 6s 一个平滑随机点）
seg = int(6 * SR)
pts = rng.uniform(0.55, 1.0, N // seg + 3)
xs = np.arange(0, len(pts) * seg, seg)
env = np.interp(np.arange(N), xs, pts).astype(np.float32)
bed *= env
bed *= 0.0055 / (np.sqrt(np.mean(bed ** 2)) + 1e-9)   # 归一化到约 -45 dBFS RMS
buf += bed

# ---------- 音效 1：纸页擦过（噪声带通 + 快速衰减） ----------
def paper(dur=0.30, gain=0.075):
    n = int(dur * SR)
    t = np.arange(n) / SR
    x = rng.normal(0, 1, n).astype(np.float32)
    # 带通：一阶高通 + 一阶低通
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

# ---------- 音效 2：低落（尾卡） ----------
def drop(dur=0.55, gain=0.05, f=64.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    body = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * f * 1.9 * t)
    envl = np.exp(-t * 6.5) * (1 - np.exp(-t * 900))
    return (body * envl * gain).astype(np.float32)

def place(x, t):
    i = int(t * SR)
    if i < 0:
        x = x[-i:]; i = 0
    n = min(len(x), N - i)
    if n > 0:
        buf[i:i + n] += x[:n]

sw = paper()
for sid in ("01b-bub", "02-lib", "08-feyn", "19-repo", "21-brand"):
    t = marks[sid] - 0.16
    print("swipe", sid, round(t, 2))
    place(sw, t)
place(drop(), marks["21-brand"] + 0.9)

# ---------- 写 wav ----------
buf = np.clip(buf, -1, 1)
st = np.stack([buf, buf], axis=1)
pcm = (st * 32767).astype("<i2")
with wave.open(os.path.join(OUT, "bed6.wav"), "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes(pcm.tobytes())

subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", VID, "-i", os.path.join(OUT, "bed6.wav"),
                "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0,alimiter=limit=0.96[a]",
                "-map", "0:v", "-map", "[a]", "-c:v", "copy",
                "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", TMP], check=True)
print("muxed", TMP)
