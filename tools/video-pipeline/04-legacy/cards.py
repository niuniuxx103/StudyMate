import json, subprocess, os, sys
from PIL import Image, ImageDraw, ImageFont

SRC = r'D:\伴学\release\video\raw\recording-1797143311721.mp4'
OUT = r'D:\伴学\release\video\out'
F = ImageFont.truetype(r'C:\Windows\Fonts\msyhbd.ttc', 26)

def grab(t, path):
    subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','error','-ss',str(t),'-i',SRC,
                    '-frames:v','1','-vf','scale=2560:1600','-q:v','3',path], check=False)

def tile(items, col, tw, out):
    th = int(tw*10/16)
    rows = (len(items)+col-1)//col
    sheet = Image.new('RGB', (col*tw, rows*(th+34)), (18,18,18))
    d = ImageDraw.Draw(sheet)
    for i,(lab,t) in enumerate(items):
        p = os.path.join(OUT, f'c_{lab.replace(" ","_")}_{t}.jpg')
        if not os.path.exists(p): grab(t, p)
        im = Image.open(p).convert('RGB').resize((tw,th), Image.LANCZOS)
        x = (i%col)*tw; y = (i//col)*(th+34)
        sheet.paste(im,(x,y+34))
        d.text((x+8,y+4), f'{lab}  {t}s', font=F, fill=(255,220,90))
    sheet.save(out, quality=88)
    print(out, sheet.size)

if __name__ == '__main__':
    groups = json.load(open(os.path.join(OUT,'cards.json'), encoding='utf-8'))
    for name, items in groups.items():
        tile([tuple(x) for x in items], 4, 640, os.path.join(OUT, name))
