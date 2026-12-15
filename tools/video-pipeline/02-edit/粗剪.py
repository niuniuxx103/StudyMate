# -*- coding: utf-8 -*-
import json, os, shutil, subprocess

SRC = r'D:\伴学\release\video\raw\retake2'
SHOTS = os.path.join(SRC, 'shots')
OUT = r'D:\伴学\release\video\交付-流程片素材包'
TMP = os.path.join(OUT, '_tmp')
for d in (OUT, TMP):
    os.makedirs(d, exist_ok=True)

idx = {x['n']: x['file'] for x in json.load(open(os.path.join(SRC, 'shot_index.json'), encoding='utf-8'))}

# (镜号, 段序号, 段内起点, 目标时长)
SL = [
    (1,  1,  0.0, 4.5),
    (2,  2,  0.0, 5.5),
    (3,  6,  0.6, 6.0),
    (4,  12, 0.8, 6.0),
    (5,  14, 0.0, 2.2),
    (5,  15, 0.0, 1.0),
    (10, 16, 0.3, 3.0),
    (11, 17, 0.2, 3.1),
    (11, 19, 0.2, 3.9),
    (12, 20, 0.1, 3.1),
    (12, 21, 0.1, 3.9),
    (13, 22, 0.1, 2.4),
    (13, 23, 0.3, 4.5),
    (18, 24, 0.0, 3.2),
    (19, 25, 0.0, 3.0),
    (19, 26, 0.2, 4.0),
    (20, 27, 0.1, 3.5),
    (20, 28, 0.1, 3.5),
    (21, 33, 0.2, 6.6),
    (24, 38, 0.2, 3.2),
    (25, 38, 2.0, 2.8),
    (26, 39, 0.2, 2.6),
    (30, 41, 0.0, 2.4),
    (31, 42, 0.1, 2.6),
    (32, 43, 0.2, 6.6),
    (33, 43, 7.0, 6.6),
    (38, 49, 0.2, 2.9),
    (38, 51, 0.2, 3.8),
    (38, 52, 0.3, 5.3),
    (40, 45, 0.3, 3.7),
    (40, 46, 0.0, 2.7),
    (41, 46, 4.6, 8.0),
]

def sh(a):
    return subprocess.run(a, capture_output=True, text=True, encoding='utf-8', errors='ignore')

parts = []
for k, (shot, n, ss, dur) in enumerate(SL):
    src = os.path.join(SHOTS, idx[n])
    out = os.path.join(TMP, f'{k:02d}.mp4')
    if not os.path.exists(out):
        r = sh(['ffmpeg','-y','-loglevel','error','-ss',str(ss),'-t',str(dur),'-i',src,
                '-c:v','h264_nvenc','-preset','p1','-rc','constqp','-qp','19',
                '-pix_fmt','yuv420p','-g','120','-an',out])
        if not os.path.exists(out):
            print('FAIL', shot, idx[n], r.stderr[:200]); continue
    parts.append((shot, out))

lst = os.path.join(TMP, 'list.txt')
with open(lst, 'w', encoding='utf-8') as f:
    for _, p in parts:
        f.write("file '%s'\n" % p.replace('\\', '/'))

film = os.path.join(OUT, '01-粗剪结构版-v8.mp4')
sh(['ffmpeg','-y','-loglevel','error','-f','concat','-safe','0','-i',lst,
    '-c','copy','-movflags','+faststart',film])
print('film ok', os.path.exists(film))

# 副本：精选片段 + 映射表
seg_dir = os.path.join(OUT, '片段')
os.makedirs(seg_dir, exist_ok=True)
used = sorted({idx[n] for _, n, _, _ in SL})
for name in used:
    src = os.path.join(SHOTS, name)
    dst = os.path.join(seg_dir, name)
    if os.path.exists(src) and not os.path.exists(dst):
        shutil.copy2(src, dst)
print('segments copied', len(used))

mapping = [{'镜': s, '片段': idx[n], '起点': ss, '时长': d} for s, n, ss, d in SL]
json.dump(mapping, open(os.path.join(OUT, '粗剪镜头表.json'), 'w', encoding='utf-8'),
          ensure_ascii=False, indent=1)
print('total', sum(d for *_, d in SL), 's')
