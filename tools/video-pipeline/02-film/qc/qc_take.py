import subprocess, os, sys
from PIL import Image, ImageDraw, ImageFont

SRC = sys.argv[1] if len(sys.argv) > 1 else r'D:\伴学\release\video\out\take3-app.mp4'
PREFIX = sys.argv[2] if len(sys.argv) > 2 else 'qt3'
OUT = r'D:\伴学\release\video\out'
F = ImageFont.truetype(r'C:\Windows\Fonts\msyhbd.ttc', 24)

def dur(p):
    r = subprocess.run(['ffmpeg','-hide_banner','-i',p], capture_output=True, text=True, errors='replace')
    for line in r.stderr.splitlines():
        if 'Duration:' in line:
            t = line.split('Duration:')[1].split(',')[0].strip()
            h,m,s = t.split(':'); return int(h)*3600+int(m)*60+float(s)
    return 0

total = dur(SRC)
print('total', total)
step = 6.0
ts = [i*step for i in range(int(total//step)+1)]
frames = []
for i,t in enumerate(ts):
    p = os.path.join(OUT, f'{PREFIX}_{i:03d}.jpg')
    subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','error','-ss',str(t),'-i',SRC,
                    '-frames:v','1','-q:v','3',p])
    frames.append((t,p))

per = 12; tw = 640; th = 400
for g in range(0, len(frames), per):
    chunk = frames[g:g+per]
    rows = (len(chunk)+3)//4
    sheet = Image.new('RGB',(4*tw, rows*(th+30)),(18,18,18))
    d = ImageDraw.Draw(sheet)
    for k,(t,p) in enumerate(chunk):
        im = Image.open(p).convert('RGB').resize((tw,th), Image.LANCZOS)
        x=(k%4)*tw; y=(k//4)*(th+30)
        sheet.paste(im,(x,y+30))
        d.text((x+8,y+3), f'{int(t//60)}:{t%60:05.1f}', font=F, fill=(255,220,90))
    sheet.save(os.path.join(OUT, f'{PREFIX}-grid{g//per+1}.jpg'), quality=86)
    print(f'{PREFIX}-grid{g//per+1}.jpg', sheet.size)
