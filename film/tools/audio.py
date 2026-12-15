"""StudyMate 宣传片 · 程序化声音设计
不依赖任何外部音频素材：低音垫、脉冲、反向吸气、章节落点、UI 轻击、收尾长音全部合成。
用法： python3 tools/audio.py --mode main --out out/audio-main.wav
"""
import argparse
import math
import wave

import numpy as np

SR = 48000
rng = np.random.default_rng(20261215)

# ---------- 基础波形 ----------

def env(n, a, d, s_level=0.0, r=0.0, sus=None):
    """简化 ADSR，长度 n 采样。sus 为持续段长度（秒），其余按 a/d/r 处理。"""
    a_n = max(1, int(a * SR))
    d_n = max(1, int(d * SR))
    r_n = max(1, int(r * SR))
    e = np.zeros(n)
    a_n = min(a_n, n)
    e[:a_n] = np.linspace(0, 1, a_n) ** 0.6
    rest = n - a_n
    if rest <= 0:
        return e
    d_n = min(d_n, rest)
    e[a_n:a_n + d_n] = np.linspace(1, s_level if s_level else 0.0, d_n)
    rest -= d_n
    if rest > 0 and s_level > 0:
        hold = int((sus if sus else 0) * SR)
        hold = min(hold, rest)
        e[a_n + d_n:a_n + d_n + hold] = s_level
        rest -= hold
        if rest > 0:
            e[a_n + d_n + hold:] = np.linspace(s_level, 0, rest)
    elif rest > 0:
        e[a_n + d_n:] = np.linspace(0, 0, rest) if rest else e[a_n + d_n:]
    if r_n and rest > 0:
        e[-r_n:] *= np.linspace(1, 0, min(r_n, rest)) ** 1.4
    return e


def pad_note(freq, dur, amp=0.2, detune=0.004, bright=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for k, w in enumerate([1.0, 0.5 * bright, 0.26 * bright, 0.13 * bright, 0.07 * bright], start=1):
        for dt, g in ((1 - detune, 0.5), (1 + detune, 0.5)):
            sig += w * g * np.sin(2 * np.pi * freq * k * dt * t + rng.uniform(0, 6.28))
    lfo = 0.85 + 0.15 * np.sin(2 * np.pi * 0.07 * t + rng.uniform(0, 6.28))
    e = env(n, a=min(2.2, dur * 0.45), d=min(1.5, dur * 0.2), s_level=0.75, r=min(2.6, dur * 0.5))
    return amp * sig * e * lfo / 3.2


def pluck(freq, dur=1.1, amp=0.25):
    n = int(dur * SR)
    t = np.arange(n) / SR
    sig = (np.sin(2 * np.pi * freq * t) + 0.35 * np.sin(2 * np.pi * freq * 2.004 * t)
           + 0.16 * np.sin(2 * np.pi * freq * 3.01 * t))
    e = np.exp(-t * 3.4)
    atk = np.minimum(1, t * 300)
    return amp * sig * e * atk / 1.5


def impact(dur=2.6, amp=0.5, f0=58, f1=33):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t * 4)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t * 1.9)
    click = rng.normal(0, 1, n) * np.exp(-t * 40) * 0.25
    return amp * (body + click)


def swell(dur=1.8, amp=0.16, f0=180, f1=1500):
    """反向吸气：噪声 + 上行正弦，用于章节前的推力"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    noise = rng.normal(0, 1, n)
    # 简易差分高通，去掉低频轰鸣
    noise = np.diff(noise, prepend=0)
    sweep = np.sin(2 * np.pi * np.cumsum(f0 + (f1 - f0) * (t / dur) ** 2) / SR) * 0.18
    e = (t / dur) ** 2.4
    return amp * (noise * 0.5 + sweep) * e


def whoosh(dur=0.7, amp=0.2):
    n = int(dur * SR)
    t = np.arange(n) / SR
    noise = rng.normal(0, 1, n)
    noise = np.diff(noise, prepend=0)
    e = np.exp(-((t - dur * 0.45) ** 2) / (2 * (dur * 0.18) ** 2))
    return amp * noise * e


def tick(amp=0.07, f=2400, dur=0.035):
    n = int(dur * SR)
    t = np.arange(n) / SR
    return amp * (rng.normal(0, 1, n) * np.exp(-t * 260) + 0.5 * np.sin(2 * np.pi * f * t) * np.exp(-t * 190))


def blip(f=880, amp=0.09, dur=0.16):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f2 = f * (1 + 0.5 * np.exp(-t * 30))
    return amp * np.sin(2 * np.pi * np.cumsum(f2) / SR) * np.exp(-t * 22)


def paper(dur=0.28, amp=0.06):
    n = int(dur * SR)
    t = np.arange(n) / SR
    noise = np.diff(rng.normal(0, 1, n), prepend=0)
    return amp * noise * np.exp(-t * 24) * (0.6 + 0.4 * np.sin(2 * np.pi * 60 * t))


# ---------- 混音 ----------

def add(buf, sig, at, gain=1.0):
    i = int(at * SR)
    if i >= len(buf):
        return
    n = min(len(sig), len(buf) - i)
    buf[i:i + n] += sig[:n] * gain


def reverb(buf, mix=0.22):
    """稀疏抽头混响，够用且便宜"""
    out = buf.copy()
    for d, g in ((0.029, 0.34), (0.041, 0.28), (0.058, 0.22), (0.083, 0.17), (0.121, 0.12), (0.163, 0.08)):
        n = int(d * SR)
        out[n:] += buf[:-n] * g
    return buf * (1 - mix) + out * mix * 0.9


NOTE = {'D2': 73.42, 'F2': 87.31, 'G2': 98.0, 'A2': 110.0, 'Bb2': 116.54, 'C3': 130.81,
        'D3': 146.83, 'E3': 164.81, 'F3': 174.61, 'G3': 196.0, 'A3': 220.0, 'Bb3': 233.08,
        'C4': 261.63, 'C#4': 277.18, 'D4': 293.66, 'E4': 329.63, 'F4': 349.23, 'A4': 440.0}

CHORDS = {
    'dm': ['D2', 'D3', 'F3', 'A3', 'E4'],
    'bb': ['Bb2', 'D3', 'F3', 'A3'],
    'f':  ['F2', 'C3', 'F3', 'A3'],
    'gm': ['G2', 'D3', 'G3', 'Bb3'],
    'a':  ['A2', 'E3', 'A3', 'C#4'],
    'c':  ['C3', 'G3', 'C4', 'E4'],
    'dm2': ['D2', 'A2', 'D3', 'F3'],
}

BUILD = {
    'main': {
        'dur': 200.0,
        'sections': [(0, 14, 'dm', 0.9), (14, 32, 'bb', 1.0), (32, 60, 'f', 1.05),
                     (60, 74, 'gm', 1.0), (74, 84, 'a', 1.1), (84, 114, 'f', 1.0),
                     (114, 136, 'c', 0.95), (136, 152, 'dm2', 0.85), (152, 178, 'f', 1.05),
                     (178, 191, 'dm', 1.0), (191, 200, 'dm', 0.6)],
        'bounds': [14, 32, 60, 84, 114, 136, 152, 178],
        'pulse': [(32, 60), (84, 114), (152, 178)],
        'ticks': [2.0, 2.9, 3.5, 4.6, 6.3, 6.44, 6.57, 6.7, 6.83, 6.96,
                  34.3, 34.52, 34.74, 34.96, 63.3, 63.56, 63.82,
                  86.0, 86.09, 86.18, 86.27, 86.36, 90.2,
                  116.6, 116.8, 117.0, 117.2,
                  153.4, 153.6, 153.8],
        'plucks': [14.0, 32.0, 60.0, 84.0, 114.0, 136.0, 152.0, 178.0],
        'logo': 10.0,
        'endcard': 185.4,
        'whoosh': [9.3, 31.6, 59.6, 83.6, 113.6, 135.6, 151.6, 177.6],
        'paper': [86.0, 86.1, 86.2, 86.3, 86.4],
        'out': 'out/audio-main.wav',
    },
    'short': {
        'dur': 79.1,
        'sections': [(0, 9.3, 'dm', 0.9), (9.3, 26.7, 'gm', 1.05), (26.7, 46.0, 'f', 1.05),
                     (46.0, 63.4, 'c', 1.0), (63.4, 72.0, 'dm', 0.95), (72.0, 79.1, 'dm', 0.6)],
        'bounds': [9.3, 26.7, 46.0, 63.4],
        'pulse': [(9.3, 26.7), (26.7, 46.0), (46.0, 63.4)],
        'ticks': [2.0, 2.9, 3.5, 6.3, 6.44, 6.57, 6.7,
                  10.5, 10.7, 10.9, 12.4, 14.0, 15.6,
                  27.0, 27.1, 27.2, 27.3, 29.0,
                  46.4, 46.6, 46.8, 47.0],
        'plucks': [9.3, 26.7, 46.0, 63.4],
        'logo': 10.0,
        'endcard': 73.0,
        'whoosh': [9.0, 26.3, 45.6, 63.0],
        'paper': [27.0, 27.1, 27.2, 27.3, 27.4],
        'out': 'out/audio-short.wav',
    },
}


def build(cfg):
    dur = cfg['dur']
    n = int(dur * SR)
    L = np.zeros(n)
    R = np.zeros(n)

    # 底噪空气
    air = rng.normal(0, 1, n)
    air = np.diff(air, prepend=0) * 0.5
    air_env = np.minimum(1, np.arange(n) / (SR * 3)) * 0.006
    L += air * air_env
    R += np.roll(air, 917) * air_env

    # 和声垫
    for (s, e, ch, gain) in cfg['sections']:
        seg = e - s
        if seg <= 0.2:
            continue
        for i, name in enumerate(CHORDS[ch]):
            f = NOTE[name]
            g = (0.85 if i == 0 else 0.55) * gain
            note = pad_note(f, seg + 1.6, amp=0.30 * g, bright=0.8 if i else 1.15)
            add(L, note, s, 1.0)
            add(R, pad_note(f * 1.0015, seg + 1.6, amp=0.30 * g, bright=0.8 if i else 1.15), s, 1.0)

    # 章节前的吸气与落点
    for b in cfg['bounds']:
        add(L, swell(1.8, 0.13), b - 1.85)
        add(R, swell(1.8, 0.13), b - 1.8)
        add(L, impact(1.9, 0.17), b - 0.02)
        add(R, impact(1.9, 0.17), b - 0.02)

    # 章节卡片拨弦
    for p in cfg['plucks']:
        f = NOTE['A4'] if p not in (cfg['logo'],) else NOTE['D4']
        add(L, pluck(f * 0.5, 1.6, 0.09), p + 0.02)
        add(R, pluck(f * 0.5 * 1.002, 1.6, 0.09), p + 0.03)

    # 低频脉冲（96 BPM）
    beat = 60 / 96
    for (s, e) in cfg['pulse']:
        tpos = s
        k = 0
        while tpos < e - 0.2:
            g = 0.55 if k % 2 == 0 else 0.3
            add(L, impact(0.5, 0.058 * g, 62, 40), tpos)
            add(R, impact(0.5, 0.058 * g, 62, 40), tpos)
            tpos += beat
            k += 1

    # UI 轻击
    for t in cfg['ticks']:
        add(L, tick(0.055), t)
        add(R, tick(0.05), t + 0.004)

    # 纸质翻页
    for t in cfg['paper']:
        add(L, paper(0.3, 0.05), t)
        add(R, paper(0.3, 0.045), t + 0.01)

    # 光扫
    for t in cfg['whoosh']:
        add(L, whoosh(0.75, 0.13), t)
        add(R, whoosh(0.75, 0.12), t + 0.02)

    # Logo 与结尾卡
    add(L, impact(3.0, 0.4), cfg['logo'])
    add(R, impact(3.0, 0.38), cfg['logo'] + 0.01)
    for i, f in enumerate([NOTE['D4'], NOTE['A4'], NOTE['F4'] * 2]):
        add(L, pluck(f, 2.4, 0.07), cfg['logo'] + 0.02 + i * 0.06)
        add(R, pluck(f * 1.002, 2.4, 0.07), cfg['logo'] + 0.04 + i * 0.06)

    add(L, impact(2.4, 0.26), cfg['endcard'])
    add(R, impact(2.4, 0.24), cfg['endcard'])

    mix = reverb(np.stack([L, R]), mix=0.2)
    L, R = mix[0], mix[1]

    # 尾部与整体淡入淡出
    fade_in = int(0.25 * SR)
    L[:fade_in] *= np.linspace(0, 1, fade_in)
    R[:fade_in] *= np.linspace(0, 1, fade_in)
    tail = int(min(3.2, dur * 0.06) * SR)
    L[-tail:] *= np.linspace(1, 0, tail) ** 1.5
    R[-tail:] *= np.linspace(1, 0, tail) ** 1.5

    peak = max(np.abs(L).max(), np.abs(R).max())
    g = 0.89 / peak
    L *= g
    R *= g
    return L, R


def write_wav(path, L, R):
    data = np.stack([L, R], axis=1)
    pcm = (np.clip(data, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--mode', default='main', choices=['main', 'short'])
    ap.add_argument('--out', default=None)
    a = ap.parse_args()
    cfg = BUILD[a.mode]
    L, R = build(cfg)
    out = a.out or cfg['out']
    write_wav(out, L, R)
    print(f'{a.mode}: {cfg["dur"]}s → {out}')
