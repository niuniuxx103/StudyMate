# -*- coding: utf-8 -*-
import json, os, re, subprocess, sys

SRC = r'D:\伴学\release\video\raw\retake2'
NORM = os.path.join(SRC, 'norm')
SHOTS = os.path.join(SRC, 'shots')
QC = r'D:\伴学\_qc'

TAKES = [
    ('01', 'G1a-课程列表.mkv'),
    ('02', 'P3-拖进度条.mkv'),
    ('03', 'P4-截图半张.mkv'),
    ('04', 'G2-唤起与重开.mkv'),
    ('05', 'G3-闭环.mkv'),
    ('06', 'G4-课程库-应用-1080p60.mp4'),
    ('07', 'G4b-知识点表-1080p60.mp4'),
    ('08', 'G5a2-生成中-1080p60.mp4'),
    ('09', 'G5b-PPT-1080p60.mp4'),
    ('10', 'G6-记得住.mkv'),
    ('11', 'G7a-设置诊断.mkv'),
    ('12', 'G7b-断网.mkv'),
    ('13', 'G7a-设置.mkv'),
]

def sh(args):
    return subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='ignore')

def probe(path):
    r = sh(['ffprobe','-v','error','-show_entries','stream=width,height,avg_frame_rate',
            '-show_entries','format=duration','-of','json', path])
    try:
        j = json.loads(r.stdout)
        s = j['streams'][0]
        return int(s['width']), int(s['height']), s['avg_frame_rate'], float(j['format']['duration'])
    except Exception:
        return None

def normalize(key, name):
    src = os.path.join(SRC, name)
    if not os.path.exists(src):
        return None
    dst = os.path.join(NORM, f'{key}.mp4')
    if os.path.exists(dst):
        return dst
    p = probe(src)
    ok = p and p[0] == 1920 and p[1] == 1080 and p[2] in ('60/1', '60')
    if ok:
        sh(['ffmpeg','-y','-loglevel','error','-i',src,'-c','copy','-an',dst])
    else:
        sh(['ffmpeg','-y','-loglevel','error','-i',src,
            '-vf','scale=1920:1080:flags=lanczos,fps=60','-c:v','h264_nvenc',
            '-preset','p4','-rc','constqp','-qp','18','-pix_fmt','yuv420p','-an',dst])
    return dst if os.path.exists(dst) else None

def freezes(path, thr=0.002, dmin=1.2):
    r = sh(['ffmpeg','-hide_banner','-i',path,'-filter:v',
            f'freezedetect=n={thr}:d={dmin}','-f','null','NUL'])
    txt = r.stderr
    st = [float(m) for m in re.findall(r'freeze_start:\s*([0-9.]+)', txt)]
    en = [float(m) for m in re.findall(r'freeze_end:\s*([0-9.]+)', txt)]
    return list(zip(st, en))

def main():
    os.makedirs(NORM, exist_ok=True)
    os.makedirs(SHOTS, exist_ok=True)
    os.makedirs(QC, exist_ok=True)
    rows = []
    for key, name in TAKES:
        n = normalize(key, name)
        if not n:
            rows.append({'key': key, 'name': name, 'error': 'missing'}); continue
        p = probe(n); dur = p[3] if p else 0
        fz = freezes(n)
        bounds = [0.0]
        for a, b in fz:
            mid = (a + b) / 2.0
            if 1.0 < mid < dur - 1.0:
                if mid - bounds[-1] > 1.0 and dur - mid > 1.0:
                    bounds.append(round(mid, 2))
        bounds.append(round(dur, 2))
        segs = []
        for i in range(len(bounds) - 1):
            a, b = bounds[i], bounds[i + 1]
            if b - a < 1.0:
                continue
            segs.append({'a': a, 'b': round(b, 2)})
        rows.append({'key': key, 'name': name, 'dur': round(dur, 2),
                     'freezes': [[round(x, 2), round(y, 2)] for x, y in fz], 'segs': segs})

    with open(os.path.join(SRC, 'segments.json'), 'w', encoding='utf-8') as f:
        json.dump(rows, f, ensure_ascii=False, indent=1)

    for r in rows:
        print(r['key'], r.get('name'), r.get('dur'), 'fz=', len(r.get('freezes', [])),
              'segs=', [f"{s['a']}-{s['b']}" for s in r.get('segs', [])])

main()
