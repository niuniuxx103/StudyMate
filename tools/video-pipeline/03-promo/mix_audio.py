#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""宣传片 v3 声音：品牌片底床 + 自制转场音效（纸页/低频），48k 立体声。"""
import wave, numpy as np, os

SR = 48000
DUR = 60.0
P3 = r"D:\伴学\release\video\out\p3"
OUT = os.path.join(P3, "mix.wav")

CUTS = [0.55, 5.6, 13.2, 21.6, 31.2, 40.4, 48.4, 55.0]
rng = np.random.default_rng(11)


def read_wav(path):
    w = wave.open(path)
    n, sr = w.getnframes(), w.getframerate()
    d = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
    d = d.reshape(-1, w.getnchannels())
    if w.getnchannels() == 1:
        d = np.repeat(d, 2, axis=1)
    if sr != SR:
        idx = np.linspace(0, len(d) - 1, int(len(d) * SR / sr))
        d = d[idx.astype(np.int64)]
    return d


def env(t, attack=0.004, decay=0.55):
    return (1 - np.exp(-t / attack)) * np.exp(-t / decay)


def swipe(dur=0.42):
    """一段被扫开的纸：噪声 → 高通+带通 → 两头收紧的包络。"""
    n = int(SR * dur)
    t = np.arange(n) / SR
    x = rng.normal(0, 1, n).astype(np.float32)
    # 简易一阶低通 / 高通混合，做出“纸面摩擦”的质感
    lp = np.copy(x)
    a = 0.72
    for _ in range(1):
        pass
    lp = np.cumsum(x) / np.arange(1, n + 1)
    hp = x - lp
    band = np.convolve(hp, np.ones(9) / 9, mode="same")
    e = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 2.2
    s = band * e
    s = s / (np.abs(s).max() + 1e-9)
    return s * 0.5


def thud(freq=52, dur=0.55, gain=0.9):
    n = int(SR * dur)
    t = np.arange(n) / SR
    s = np.sin(2 * np.pi * freq * t) * 0.6 + np.sin(2 * np.pi * freq * 2 * t) * 0.18
    s *= env(t, 0.003, 0.22)
    s = s / (np.abs(s).max() + 1e-9)
    return s * gain


def tick(freq=2600, dur=0.035, gain=0.35):
    n = int(SR * dur)
    t = np.arange(n) / SR
    s = np.sin(2 * np.pi * freq * t) * env(t, 0.001, 0.010)
    return (s / (np.abs(s).max() + 1e-9)) * gain


bed = read_wav(os.path.join(P3, "score60.wav"))
bed = bed[: int(SR * DUR)]
if len(bed) < int(SR * DUR):
    bed = np.vstack([bed, np.zeros((int(SR * DUR) - len(bed), 2), dtype=np.float32)])

# 底床：整体 0.62，前 0.4s 淡入，最后 2.5s 淡出
bed *= 0.62
t_all = np.arange(len(bed)) / SR
fade_in = np.clip(t_all / 0.45, 0, 1)[:, None]
fade_out = np.clip((DUR - t_all) / 2.9, 0, 1)[:, None]
bed *= fade_in * fade_out

fx = np.zeros((int(SR * DUR), 2), dtype=np.float32)


def place(sig, at, gain=1.0, pan=0.0):
    i = int(SR * at)
    if i >= len(fx):
        return
    sig = sig[: len(fx) - i]
    lg = gain * (1 - max(pan, 0) * 0.5)
    rg = gain * (1 + min(pan, 0) * 0.5)
    fx[i : i + len(sig), 0] += sig * lg
    fx[i : i + len(sig), 1] += sig * rg


# 开场：低频落地
place(thud(48, 0.7, 0.75), 0.55)
# 每个场景切点：纸页 +（墨色场景）低频
for i, c in enumerate(CUTS):
    if i == 0:
        continue
    place(swipe(0.40), c - 0.18, 0.55, pan=(-0.2 if i % 2 else 0.2))
    if i in (2, 4, 6):          # 进入深色章节，压一层低频
        place(thud(46, 0.5, 0.35), c - 0.05)
    if i == 7:
        place(thud(40, 0.9, 0.55), c)

# 尾卡出字：很轻的两下“嗒”
place(tick(2400, 0.03, 0.22), 55.35)
place(tick(2000, 0.03, 0.16), 56.10)

mix = bed + fx
# 软限幅
peak = np.abs(mix).max()
if peak > 0.92:
    mix *= 0.92 / peak

w = wave.open(OUT, "wb")
w.setnchannels(2)
w.setsampwidth(2)
w.setframerate(SR)
w.writeframes((np.clip(mix, -1, 1) * 32767).astype(np.int16).tobytes())
w.close()
print("mix ok", OUT, round(float(np.abs(mix).max()), 3))
