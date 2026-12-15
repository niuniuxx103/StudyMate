# -*- coding: utf-8 -*-
"""压缩 vo42_doubao 里过长的句内停顿：超过 MAXP 的静音压到 KEEP，首尾只留 EDGE。
音色、语速、音高都不动，只删气口。"""
import wave
from pathlib import Path

import numpy as np

SRC = Path(r'D:\伴学\release\video\audio\vo42_doubao')
DST = Path(r'D:\伴学\release\video\audio\vo42_doubao_trim')
DST.mkdir(parents=True, exist_ok=True)

SR = 24000
THR = 180        # 低于这个振幅当静音
MAXP = 0.42      # 超过这个时长才动
KEEP = 0.26      # 压完保留
EDGE = 0.08      # 首尾静音保留


def load(p):
    with wave.open(str(p)) as w:
        assert w.getframerate() == SR and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32)


def save(p, x):
    with wave.open(str(p), 'wb') as w:
        w.setparams((1, 2, SR, 0, 'NONE', 'not compressed'))
        w.writeframes(np.clip(x, -32767, 32767).astype('<i2').tobytes())


def trim(x):
    act = np.abs(x) > THR
    idx = np.flatnonzero(act)
    if not len(idx):
        return x
    a = max(0, idx[0] - int(EDGE * SR))
    b = min(len(x), idx[-1] + int(EDGE * SR))
    x = x[a:b]
    act = np.abs(x) > THR
    runs, i, n = [], 0, len(x)
    while i < n:
        if not act[i]:
            j = i
            while j < n and not act[j]:
                j += 1
            runs.append((i, j))
            i = j
        else:
            i += 1
    parts, cur = [], 0
    for s, e in runs:
        if e - s > MAXP * SR:
            k = int(KEEP * SR) // 2
            parts.append((cur, s + k))
            cur = e - k
    parts.append((cur, n))
    return np.concatenate([x[p:q] for p, q in parts if q > p])


if __name__ == '__main__':
    tot0 = tot1 = 0
    for p in sorted(SRC.glob('VO_*.wav')):
        x = load(p)
        y = trim(x)
        save(DST / p.name, y)
        tot0 += len(x) / SR
        tot1 += len(y) / SR
        print(f'{p.name} {len(x)/SR:6.2f} -> {len(y)/SR:6.2f}')
    print(f'合计 {tot0:.1f}s -> {tot1:.1f}s  省 {tot0-tot1:.1f}s')