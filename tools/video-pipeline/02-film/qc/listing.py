import json, subprocess, os
OUT = r'D:\伴学\release\video\out'
SEG = os.path.join(OUT, 'seg4')
cfg = json.load(open(os.path.join(OUT, 'shots4.json'), encoding='utf-8'))

def dur(p):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', p], capture_output=True, text=True, errors='replace')
    for line in r.stderr.splitlines():
        if 'Duration:' in line:
            t = line.split('Duration:')[1].split(',')[0].strip()
            h, m, s = t.split(':')
            return int(h) * 3600 + int(m) * 60 + float(s)
    return 0.0

t = 0.0
for s in cfg['shots']:
    d = dur(os.path.join(SEG, s['id'] + '.mp4'))
    a = int(t); b = int(t + d)
    print('%-12s %5.2fs  %02d:%02d-%02d:%02d  in=%s  %s' % (
        s['id'], d, a // 60, a % 60, b // 60, b % 60, s.get('in', '-'), s.get('label', '')))
    t += d
print('TOTAL %.2f  %02d:%02d' % (t, int(t) // 60, int(t) % 60))
