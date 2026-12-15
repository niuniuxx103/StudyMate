import wave, struct, os, math, json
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

d = r'D:\伴学\release\video\audio\vo5'
rows = []
for f in sorted(os.listdir(d)):
    if not f.endswith('.wav'):
        continue
    a, sr = load(os.path.join(d, f))
    dur = len(a) / sr
    # trim silence
    env = np.abs(a)
    thr = env.max() * 0.02
    idx = np.where(env > thr)[0]
    lead = idx[0] / sr if len(idx) else 0
    tail = (len(a) - idx[-1]) / sr if len(idx) else 0
    frame = int(sr * 0.03)
    e = np.array([np.sqrt(np.mean(a[i:i + frame] ** 2)) for i in range(0, len(a) - frame, frame)])
    voiced = e[e > e.max() * 0.1]
    # spectral centroid on loudest 1s
    seg = a[max(0, int(len(a) / 2 - sr)):int(len(a) / 2 + sr)]
    if len(seg) > 1024:
        sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg))))
        fr = np.fft.rfftfreq(len(seg), 1 / sr)
        cen = float((sp * fr).sum() / sp.sum())
    else:
        cen = 0
    rows.append((f, round(dur, 2), round(lead, 2), round(tail, 2), round(float(np.median(voiced)), 4), round(cen)))

print('%-16s %6s %6s %6s %8s %6s' % ('file', 'dur', 'lead', 'tail', 'rms', 'centroid'))
for r in rows:
    print('%-16s %6.2f %6.2f %6.2f %8.4f %6.0f' % r)

# final video audio: silence gaps
import subprocess
mk = [x for x in os.listdir(r'D:\伴学\release\video') if x.startswith('01-流程片-成片-v5')][0]
p = os.path.join(r'D:\伴学\release\video', mk)
subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', p, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', r'C:\Users\hp\AppData\Local\Temp\v5-a.wav'], check=True)
a, sr = load(r'C:\Users\hp\AppData\Local\Temp\v5-a.wav')
frame = int(sr * 0.02)
e = np.array([np.sqrt(np.mean(a[i:i + frame] ** 2)) for i in range(0, len(a) - frame, frame)])
sil = e < 0.004
# runs of silence
runs = []
s = None
for i, v in enumerate(sil):
    if v and s is None:
        s = i
    if not v and s is not None:
        runs.append((s * 0.02, (i - s) * 0.02)); s = None
if s is not None:
    runs.append((s * 0.02, (len(sil) - s) * 0.02))
big = [(round(t, 2), round(l, 2)) for t, l in runs if l >= 0.8]
print('total %.2fs, silence >=0.8s: %d, sum %.1fs' % (len(a) / sr, len(big), sum(x[1] for x in big)))
print(big[:60])
print('frames with e<0.02 range:', len(runs))
