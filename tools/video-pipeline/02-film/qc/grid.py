import subprocess, os
from PIL import Image, ImageDraw, ImageFont
SRC = r'D:\伴学\release\video\raw\recording-1797143311721.mp4'
OUT = r'D:\伴学\release\video\out'
ts = [50.0, 92.0, 190.0, 545.0, 580.0, 613.0, 533.0, 480.0]
for t in ts:
    p = os.path.join(OUT, f'g_{int(t)}.png')
    subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','error','-ss',str(t),'-i',SRC,
                    '-frames:v','1','-vf','scale=1280:800',p])
    im = Image.open(p).convert('RGB')
    d = ImageDraw.Draw(im)
    for x in range(0,1280,100):
        d.line([(x,0),(x,800)], fill=(255,0,0), width=1)
        d.text((x+2,2), str(int(x*2)), font=ImageFont.truetype(r'C:\Windows\Fonts\consola.ttf',14), fill=(255,80,80))
    for y in range(0,800,50):
        d.line([(0,y),(1280,y)], fill=(0,255,255), width=1)
        d.text((2,y), str(int(y*2)), font=ImageFont.truetype(r'C:\Windows\Fonts\consola.ttf',14), fill=(0,255,255))
    im.save(os.path.join(OUT, f'g_{int(t)}.png'))
    print(p)
