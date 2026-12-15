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
    r_n = min(max(1, int(r * SR)), n)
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
    if r_n:
        k = min(r_n, n)
        e[-k:] *= np.linspace(1, 0, k) ** 1.4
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
        'dur': 220.0,
        'sections': [(0, 22, 'dm', 0.85), (22, 36, 'bb', 1.0), (36, 66, 'gm', 1.02),
                     (66, 92, 'f', 1.06), (92, 116, 'c', 0.95), (116, 138, 'f', 1.02),
                     (138, 156, 'dm2', 0.85), (156, 178, 'gm', 1.0), (178, 194, 'bb', 0.95),
                     (194, 208, 'dm', 0.9), (208, 220, 'dm', 0.55)],
        'bounds': [22, 36, 66, 92, 116, 138, 156, 178, 194, 208],
        'pulse': [(36, 66), (66, 92), (156, 178)],
        'ticks': [2.0, 3.4, 4.8, 7.2, 8.8, 10.6, 12.4, 15.2, 18.6,
                  26.5, 30.2, 32.4,
                  40.6, 44.2, 47.0, 49.4, 52.6, 55.2, 58.0, 61.0, 63.4,
                  70.4, 74.0, 77.6, 82.0, 86.0, 90.0,
                  96.4, 100.2, 104.0, 108.0, 112.0,
                  122.0, 126.4, 130.0, 134.0,
                  142.0, 146.0, 150.0,
                  160.4, 164.0, 168.0, 172.0,
                  157.7, 159.2, 165.9, 170.9,
                  182.0, 186.0, 190.0,
                  198.0, 202.0, 205.0],
        'plucks': [22.0, 36.0, 66.0, 92.0, 116.0, 138.0, 156.0, 178.0, 194.0],
        'logo': 16.5,
        'endcard': 208.8,
        'whoosh': [21.5, 35.5, 65.5, 91.5, 115.5, 137.5, 155.5, 165.4, 177.5, 193.5],
        'paper': [70.0, 70.1, 70.2, 70.3, 70.4],
        'out': 'out/audio-main.wav',
    },
    'short': {
        'dur': 76.33,
        'sections': [(0, 5.71, 'dm', 0.85), (5.71, 9.71, 'bb', 1.0), (9.71, 24.53, 'gm', 1.06),
                     (24.53, 35.96, 'f', 1.06), (35.96, 45.61, 'c', 0.98), (45.61, 51.24, 'f', 1.02),
                     (51.24, 57.24, 'dm2', 0.9), (57.24, 63.24, 'gm', 1.0), (63.24, 69.67, 'bb', 0.95),
                     (69.67, 76.33, 'dm', 0.6)],
        'bounds': [5.71, 9.71, 24.53, 35.96, 45.61, 51.24, 57.24, 63.24, 69.67],
        'pulse': [(9.71, 24.53), (24.53, 35.96), (57.24, 63.24)],
        'ticks': [1.4, 2.2, 3.0, 4.0, 4.8,
                  6.6, 7.8, 8.8,
                  11.0, 13.0, 15.2, 17.4, 19.6, 21.8, 23.6,
                  26.0, 28.0, 30.2, 32.4, 34.6,
                  37.4, 39.8, 42.2, 44.6,
                  47.0, 49.4,
                  52.6, 54.8,
                  58.2, 60.2, 62.2,
                  57.7, 58.9, 61.3,
                  64.6, 66.6, 68.6],
        'plucks': [5.71, 9.71, 24.53, 35.96, 45.61, 51.24, 57.24, 63.24, 69.67],
        'logo': 4.4,
        'endcard': 71.2,
        'whoosh': [5.3, 9.3, 24.1, 35.5, 45.2, 50.8, 56.8, 58.6, 62.8, 69.2],
        'paper': [26.0, 26.1, 26.2, 26.3, 26.4],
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
    air_env = np.minimum(1, np.arange(n) / (SR * 3)) * 0.0042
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
            g = (0.52 if k % 4 == 0 else 0.22) * rng.uniform(0.86, 1.12)
            jt = rng.uniform(-0.008, 0.008)
            add(L, impact(0.62, 0.052 * g, 58, 38), tpos + jt)
            add(R, impact(0.62, 0.052 * g, 58, 38), tpos + jt)
            tpos += beat * 2
            k += 1

    # UI 轻击
    for t in cfg['ticks']:
        f = 2000 + rng.uniform(0, 900)
        g = 0.040 + rng.uniform(0, 0.022)
        j = rng.uniform(-0.006, 0.006)
        add(L, tick(g, f), t + j)
        add(R, tick(g * 0.9, f * 1.03), t + j + 0.005)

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

    # 高通 34 Hz（一对 one-pole 串起来，去掉次低轰鸣与直流）
    L = hpf(hpf(L, 34.0), 34.0)
    R = hpf(hpf(R, 34.0), 34.0)
    # 轻微高频滚降，去掉合成器的「嘶」
    L = lpf(L, 15000.0)
    R = lpf(R, 15000.0)

    # 软限幅：先抬到目标电平，再用 tanh 压住峰值，避免削波与爆音
    peak = max(np.abs(L).max(), np.abs(R).max())
    L *= 1.02 / peak
    R *= 1.02 / peak
    L = np.tanh(L * 1.15) / 1.15
    R = np.tanh(R * 1.15) / 1.15
    peak = max(np.abs(L).max(), np.abs(R).max())
    g = 0.84 / peak
    return L * g, R * g


def hpf(x, fc):
    """一阶高通"""
    a = np.exp(-2 * np.pi * fc / SR)
    y = np.empty_like(x)
    prev_x = 0.0
    prev_y = 0.0
    for i in range(len(x)):
        y[i] = a * (prev_y + x[i] - prev_x)
        prev_x = x[i]
        prev_y = y[i]
    return y


def lpf(x, fc):
    """一阶低通"""
    a = np.exp(-2 * np.pi * fc / SR)
    y = np.empty_like(x)
    prev = 0.0
    for i in range(len(x)):
        prev = (1 - a) * x[i] + a * prev
        y[i] = prev
    return y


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
