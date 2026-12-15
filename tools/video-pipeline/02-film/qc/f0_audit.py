import os, wave
import numpy as np

def load(p):
    with wave.open(p) as w:
        ch, sw, sr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        a = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768
    elif sw == 4:
        a = np.frombuffer(raw, dtype='<f4').astype(np.float32)
    else:
        a = np.frombuffer(raw, dtype='<i4').astype(np.float32) / 2**31
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a, sr

def f0_med(a, sr):
    vals = []
    win = int(sr * 0.04)
    hop = int(sr * 0.02)
    lo, hi = int(sr / 300), int(sr / 70)
    for i in range(0, len(a) - win - hi, hop):
        x = a[i:i + win + hi]
        if np.sqrt(np.mean(x ** 2)) < 0.02:
            continue
        x = x - x.mean()
        ac = np.correlate(x[:win + hi], x[:win + hi], 'full')[win + hi - 1:]
        seg = ac[lo:hi]
        if len(seg) == 0:
            continue
        k = int(np.argmax(seg)) + lo
        if ac[k] > 0.3 * ac[0]:
            vals.append(sr / k)
    return np.median(vals) if vals else 0

d = r'D:\伴学\release\video\audio\vo5'
for f in sorted(os.listdir(d)):
    if f.endswith('.wav'):
        a, sr = load(os.path.join(d, f))
        print('%-20s f0=%5.0f Hz  dur=%5.2fs' % (f, f0_med(a, sr), len(a) / sr))
