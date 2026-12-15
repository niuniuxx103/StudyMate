# -*- coding: utf-8 -*-
import json, os, subprocess
from PIL import Image, ImageDraw

SRC = r'D:\伴学\release\video\raw\retake2'
NORM = os.path.join(SRC, 'norm')
SHOTS = os.path.join(SRC, 'shots')
QC = r'D:\伴学\_qc'
os.makedirs(SHOTS, exist_ok=True)
os.makedirs(QC, exist_ok=True)

rows = json.load(open(os.path.join(SRC, 'segments.json'), encoding='utf-8'))

def sh(a):
    return subprocess.run(a, capture_output=True, text=True, encoding='utf-8', errors='ignore')

items = []
for r in rows:
    if 'segs' not in r:
        continue
    src = os.path.join(NORM, r['key'] + '.mp4')
    if not os.path.exists(src):
        continue
    for i, s in enumerate(r['segs']):
        a, b = s['a'], s['b']
        name = f"{r['key']}_{i+1:02d}_{int(a)}s.mp4"
        out = os.path.join(SHOTS, name)
        if not os.path.exists(out):
            sh(['ffmpeg','-y','-loglevel','error','-ss',str(a),'-to',str(b),'-i',src,
                '-c:v','h264_nvenc','-preset','p1','-rc','constqp','-qp','20',
                '-pix_fmt','yuv420p','-an',out])
        if os.path.exists(out):
            items.append((name, out, a, b, r['name']))

print('segments exported:', len(items))

# QC 网格：每段取中点一帧，320x180，9 列
TW, TH, COLS = 320, 180, 9
rowsN = (len(items) + COLS - 1) // COLS
sheet = Image.new('RGB', (TW * COLS, TH * rowsN), (18, 18, 20))
dr = ImageDraw.Draw(sheet)
for idx, (name, out, a, b, srcname) in enumerate(items):
    mid = (a + b) / 2.0
    tmp = os.path.join(QC, '_f.jpg')
    sh(['ffmpeg','-y','-loglevel','error','-ss',str(mid),'-i',out,'-frames:v','1',
        '-vf',f'scale={TW}:{TH}','-q:v','3',tmp])
    if not os.path.exists(tmp):
        continue
    im = Image.open(tmp).convert('RGB')
    r_, c_ = idx // COLS, idx % COLS
    sheet.paste(im, (c_ * TW, r_ * TH))
    lab = f"{idx+1}"
    dr.rectangle([c_ * TW, r_ * TH, c_ * TW + 30, r_ * TH + 18], fill=(0, 0, 0))
    dr.text((c_ * TW + 6, r_ * TH + 4), lab, fill=(255, 220, 80))

sheet.save(os.path.join(QC, 'qc_grid.jpg'), quality=88)
print('grid', sheet.size)

with open(os.path.join(SRC, 'shot_index.json'), 'w', encoding='utf-8') as f:
    json.dump([{'n': i + 1, 'file': it[0], 'a': it[2], 'b': it[3], 'take': it[4]}
               for i, it in enumerate(items)], f, ensure_ascii=False, indent=1)
print('done')
