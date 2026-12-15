"""540 x 960 proof for the three portrait compositions. Run with --voice in the TTS venv first."""
import io
import json
import math
import subprocess as sp
import sys
import wave
from functools import lru_cache
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
VIDEO = ROOT / 'release/video'
TAKES = VIDEO / '交付-补录6画面/原始take'
PAIR = VIDEO / '交付-流程片素材包/片段/屏幕录制 2026-12-14 171922.mp4'
OUT = VIDEO / 'out/promo6/sample'
WORK = OUT / 'work'
WORK.mkdir(exist_ok=True, parents=True)
MOVIE = OUT / '同砚-01-02-16.mp4'
W, H, FPS = 540, 960, 30
CUTS = [('01',150), ('02',180), ('16',210)]
INK, PAPER, COPPER = '#14161A', '#F2EDE3', '#B4713B'
GREEN = '#125343'
SANS, SERIF = 'NotoSansSC', 'NotoSerifSC'
FF = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y']


if __name__ == '__main__' and '--voice' in sys.argv:
    import os
    os.environ['HF_HUB_OFFLINE'] = '1'
    sys.path.insert(0,str(ROOT/'tools/tts'))
    import tts
    for handle,line,speed in [
        ('01a','刚才明明听懂了，',1.00), ('01b','怎么轮到自己讲，就卡住了？',.97),
        ('02a','想再听一遍？',1.02), ('02b','点一下同砚回答里的时间码。',1.00),
        ('02c','回到这一段。',.91), ('16a','网页能读进度和字幕。',.96),
        ('16b','要收下板书，得用 Windows 上的 B 站客户端。',.99)
    ]:
        tts.speak(line,'zm_010',speed,str(WORK/(handle+'.wav')),gap=0.0)
    sys.exit()

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageColor
RESAMPLE = Image.Resampling.LANCZOS


def mix(a,b,t):
    return tuple(round(x*(1-t)+y*t) for x,y in zip(ImageColor.getrgb(a),ImageColor.getrgb(b)))


def smooth(t):
    t = min(1,max(0,t))
    return t*t*(3-2*t)


def decoded(file,sec):
    cmd = FF + ['-ss', str(sec), '-i', str(file), '-frames:v','1','-c:v','png','-f','image2pipe','-']
    return Image.open(io.BytesIO(sp.check_output(cmd))).convert('RGB')


@lru_cache(maxsize=48)
def font(px,weight,family):
    assert px >= 20
    face = ImageFont.truetype('C:/Windows/Fonts/'+family+'-VF.ttf', px)
    face.set_variation_by_axes([weight])
    return face


def caption(plane,x,y,s,px=24,color=PAPER,weight=500,align='center',family=SANS,limit=None):
    face = font(px,weight,family)
    box = face.getbbox(s)
    obj = Image.new('RGBA',(box[2]-box[0]+2,box[3]-box[1]+2))
    ImageDraw.Draw(obj).text((1-box[0],1-box[1]), s, font=face,fill=color)
    obj = obj.crop(obj.getbbox())
    if limit and obj.width > limit:
        obj = obj.resize((limit,obj.height),RESAMPLE)
    left = x if align=='left' else x-obj.width//2
    top = round(y-obj.height//2)
    plane.alpha_composite(obj,(left,top))
    return (left,top,left+obj.width,top+obj.height)


def paper_bg(night, split=False):
    y,x = np.indices((H,W),dtype=float)
    y += (x-270)*0.035 + 6*np.sin(x/125)
    def transition(v):
        s = np.clip(v,0,1)
        return s*s*(3-2*s)
    strength = transition((y-150)/105)*transition((814-y)/112)
    if split:
        strength *= transition((x-259)/24)
    mask = Image.fromarray(np.uint8(strength*255))
    return Image.composite(Image.new('RGB',(W,H),PAPER),night,mask)


def empty():
    return Image.new('RGBA',(W,H))


def subtitle(plane,*lines):
    for i,s in enumerate(lines):
        caption(plane,270,859+(i-(len(lines)-1)/2)*44,s,32,PAPER,570,limit=444)


def fill_text(src,box,width,color=None,dark=False):
    # Isolate the recorded strokes and preserve their shape when moving a cropped label.
    fragment = src.crop(box)
    values = np.asarray(fragment.convert('L'),dtype=float)
    if dark:
        alpha = np.clip((224-values)/190,0,1)
    else:
        alpha = np.clip((values-47)/155,0,1)
    mask = Image.fromarray(np.uint8(alpha*255))
    layer = Image.new('RGB',fragment.size,color) if color else fragment
    layer.putalpha(mask)
    layer = layer.crop(layer.getbbox())
    return layer.resize((width,round(layer.height*width/layer.width)),RESAMPLE)


def place(plane,obj,x,y):
    plane.alpha_composite(obj,(x-obj.width//2,y-obj.height//2))


def night_sky(chat):
    stars = chat.crop((517,470,1130,619)).transpose(Image.Transpose.ROTATE_90)
    field = stars.resize((W,H),RESAMPLE).filter(ImageFilter.GaussianBlur(.8))
    return Image.blend(field,Image.new('RGB',(W,H),INK),0.32)


def question(plane):
    caption(plane,270,85,'这一页为什么用双向广搜，',32,PAPER,660,family=SERIF)
    caption(plane,270,128,'而不是单向 BFS？',32,PAPER,660,family=SERIF)


# Source x=657..1597, y=352..578. Every cell is kept on one line.
# Both references are identical, so the first two rows share a citation below the grid.
TABLE = (46,303,493,523)
ROWS = [
    ('方案','枚举量','是否可行'),
    ('动态规划','表规模受 2×10|9| 限制','不可行'),
    ('单向全展开','2|n|（n=40 → 2|40|）','不可行'),
    ('双向广搜','2·2^(n/2) + 排序双指针整合','')
]


def table_frame():
    plane = empty()
    question(plane)
    draw = ImageDraw.Draw(plane)
    caption(plane,47,271,'五、对比小结',29,INK,700,'left',SERIF)
    draw.line((241,273,491,273),fill=mix(INK,PAPER,.65),width=1)
    left,top,right,bottom = TABLE
    edges = (left,159,404,right)
    rule = mix(INK,PAPER,.57)
    draw.rectangle((left,top,right,top+55),fill=mix(COPPER,PAPER,.81))
    draw.rectangle(TABLE,outline=rule,width=2)
    for x in edges[1:-1]:
        draw.line((x,top,x,bottom),fill=rule)
    for row,cells in enumerate(ROWS):
        y = top+row*55
        if row:
            draw.line((left,y,right,y),fill=rule)
        for col,value in enumerate(cells):
            if '|' in value:
                parts = value.split('|')
                face = font(20,490,SANS)
                x = round((edges[1]+edges[2]-sum(face.getlength(s) for s in parts))/2)
                assert x > edges[1]+2
                for i,part in enumerate(parts):
                    draw.text((x,y+35-(10 if i%2 else 0)),part,fill=INK,font=face,anchor='ls')
                    x += round(face.getlength(part))
                assert x < edges[2]-2
            elif value:
                a,b = edges[col:col+2]
                bounds = caption(plane,(a+b)//2,y+27,value,20,INK,700 if row==0 else 490,
                                 limit=b-a-9)
                assert a+2 < bounds[0] and bounds[2] < b-2
                if col==2:
                    print('right column', value, bounds)
    caption(plane,47,552,'前两项  [S2] [kp:743] [29:05–32:04]',20,INK,460,'left',limit=442)
    draw.line((47,586,492,586),fill=rule,width=1)
    caption(plane,48,622,'来源',22,INK,550,'left')
    caption(plane,115,622,'KP  双向广搜',24,GREEN,720,'left')
    caption(plane,48,668,'两侧展开排序后双指针凑和',23,GREEN,620,'left')
    caption(plane,433,622,'53:48',27,GREEN,720)
    return plane


def click(plane,hand,t):
    press = smooth((t-3.64)/.16)*(1-smooth((t-3.83)/.24))
    draw = ImageDraw.Draw(plane)
    radius = round(53-4*press)
    arc = (433-radius,622-radius+18,433+radius,622+radius-18)
    draw.arc(arc, -98, -98+round(360*smooth(t/1.13)),fill=COPPER,width=3+round(press*2))
    if t < 1.65:
        return
    slide = smooth((t-1.65)/1.45)
    x = round(340+91*slide)
    y = round(690-46*slide-6*math.sin(slide*math.pi)+4*press)
    if 3.65 <= t < 4.1:
        r = round(10+19*smooth((t-3.65)/.32))
        draw.arc((x-r,y-r,x+r,y+r),-15,195,fill=COPPER,width=3)
    h = round(hand.height*(.84-.18*press))
    plane.alpha_composite(hand.resize((round(h*hand.width/hand.height),h),RESAMPLE),(x-h//3,y))


def hand_icon(frame):
    # Recorded N1 hover at x=794, y=614. Mask only the pointer, not its label.
    cursor = frame.crop((784,611,811,645)).convert('RGBA')
    mask = Image.new('L',cursor.size)
    ImageDraw.Draw(mask).polygon([(1,16),(4,14),(8,17),(8,4),(11,2),(14,4),
        (14,10),(18,10),(20,12),(23,13),(25,15),(24,27),(21,31),(10,31)],
        fill=255)
    cursor.putalpha(mask)
    return cursor.resize((37,47),RESAMPLE)


def first(chat,t):
    plane = empty()
    dx = round(11*smooth(t/4.95))
    face = chat.crop((365,302,405,343)).resize((52,52),RESAMPLE)
    plane.paste(face,(52,86-dx))
    caption(plane,119,111-dx,'同砚',25,PAPER,590,'left')
    for i,line in enumerate(['那每一半展开后','大概有多少种选法，怎么就能','避免 2 的 40 次方那种爆炸？']):
        caption(plane,52,190+43*i-dx,line,27,PAPER,480,'left',limit=431)
    draw = ImageDraw.Draw(plane)
    draw.line((54,352-dx,484,352-dx),fill=mix(PAPER,INK,.74),width=1)
    caption(plane,96,408,'你',26,PAPER,590,'left')
    bubble = fill_text(chat,(1362,526,1529,557),round(352+28*smooth(t/4.8)),PAPER)
    place(plane,bubble,271,496)
    if t < 2.62:
        for i in range(3):
            x = 106+25*i
            value = (math.cos(t*5-1.1*i)+1)*.5
            draw.ellipse((x-5,608,x+5,618),fill=mix(INK,PAPER,.25+.72*value))
    else:
        latter = fill_text(chat,(1364,559,1471,593),169,PAPER)
        place(plane,latter,175,611)
    if t>3.35:
        draw.line((226,536,226+round(156*smooth((t-3.35)/.55)),532),fill=COPPER,width=5)
    if t < 1.96:
        subtitle(plane,'刚才明明听懂了，')
    elif t < 3.48:
        subtitle(plane,'怎么轮到自己讲，')
    else:
        subtitle(plane,'就卡住了？')
    return plane


def board_frame(board,t):
    plane = empty()
    question(plane)
    caption(plane,50,276,'回到课堂',29,INK,700,'left',SERIF)
    caption(plane,428,276,'53:48',27,GREEN,720)
    draw = ImageDraw.Draw(plane)
    draw.line((48,310,492,310),fill=mix(INK,PAPER,.60),width=1)
    # The two rows on the board are far apart. Keep both groups and their divider.
    growth = smooth(t/1.9)
    upper = fill_text(board,(139,68,872,421),round(254+31*growth),INK,True)
    lower = fill_text(board,(346,614,1712,1005),round(414+28*growth),INK,True)
    place(plane,upper,213,411)
    place(plane,lower,270,607)
    x = round(86-10*growth)
    draw.line((x-22,676,x-22+round(48*smooth((t-.45)/.46)),675),fill=COPPER,width=4)
    return plane


def comparison(pair,t):
    plane = empty()
    draw = ImageDraw.Draw(plane)
    caption(plane,270,113,'网页能读到什么？',43,PAPER,680,family=SERIF)
    caption(plane,147,275,'同砚',31,PAPER,640,family=SERIF)
    caption(plane,391,275,'网页课堂',31,INK,670,family=SERIF)
    draw.line((52,314,240,314),fill=mix(PAPER,INK,.58))
    draw.line((297,314,486,314),fill=mix(INK,PAPER,.57))
    states = [
        ((1159,751,1257,782), (1490,751,1529,782), 144, 61, 365),
        ((1159,791,1257,822), (1535,791,1602,822), 146, 90, 489),
        ((1046,530,1095,560), (1045,563,1126,594), 64, 122, 613)
    ]
    for label,state,w1,w2,y in states:
        start,end = {365:(0,2.5),489:(4.33,7.4),613:(2.5,4.33)}[y]
        emphasis = smooth((t-start)/.64)*smooth((end-t)/.42)
        place(plane,fill_text(pair,label,w1,PAPER),147,y)
        status = fill_text(pair,state,w2+round(12*emphasis))
        place(plane,status,147,y+46)
    for start,end,line_y in [(0,2.5,446),(2.5,4.33,694),(4.33,7.4,570)]:
        if start <= t < end:
            radius = round((72+15*math.sin(t*2.6))*smooth((t-start)/.35)*smooth((end-t)/.21))
            draw.line((147-radius,line_y,147+radius,line_y),fill=COPPER,width=4)
    # The original highlighted title wraps at a word boundary, without player chrome.
    for box,width,y in [((1761,462,1959,524),163,377),((1959,462,2206,524),201,432)]:
        region = pair.crop(box)
        region = region.resize((width,round(width*region.height/region.width)),RESAMPLE)
        place(plane,region.convert('RGBA'),391,y+round(9-17*smooth(t/7)))
    place(plane,fill_text(pair,(1871,787,1949,833),108,INK,True),391,530)
    place(plane,fill_text(pair,(1952,787,2125,833),197,INK,True),391,593)
    if t<2.42:
        subtitle(plane,'网页能读进度和字幕。')
    elif t<3.83:
        subtitle(plane,'要收下板书，')
    else:
        subtitle(plane,'得用 Windows 上的','B 站客户端。')
    return plane


def soundtrack():
    sr = 24000
    track = np.zeros(sr*18,dtype=float)
    for key, onset in [('01a',.15),('01b',2.10),('02a',5.06),('02b',6.56),
                       ('02c',9.53),('16a',11.17),('16b',13.54)]:
        with wave.open(str(WORK/(key+'.wav'))) as stream:
            assert stream.getframerate()==sr and stream.getnchannels()==1
            block = np.frombuffer(stream.readframes(stream.getnframes()),dtype='<i2').astype(float)
        if key == '16b':
            block = np.interp(np.arange(0,len(block),.96),np.arange(len(block)),block)
        voiced = np.flatnonzero(abs(block)>130)
        first_note = round(onset*sr)-voiced[0]
        low = max(0,voiced[0]-int(.09*sr))
        high = min(len(block),voiced[-1]+int(.11*sr))
        track[first_note+low:first_note+high] += block[low:high]
    # Short downstroke and release, synchronized to the two pointer states.
    for onset,frequency in [(8.78,1540),(8.95,2000)]:
        t = np.arange(round(sr*.055))/sr
        start = round(sr*onset)
        pulse = np.sin(t*math.tau*frequency)+.54*np.sin(t*math.tau*frequency*1.65)
        track[start:start+len(t)] += 3100*pulse*np.exp(-t*130)
    path = WORK/'narration.wav'
    with wave.open(str(path),'wb') as output:
        output.setparams((1,2,sr,len(track),'NONE','not compressed'))
        output.writeframes(np.clip(track,-32767,32767).astype('<i2').tobytes())
    compressor = ('aresample=48000,pan=stereo|c0=c0|c1=c0,'
                  'acompressor=threshold=0.095:ratio=3.5:attack=2:release=80:makeup=1.8,')
    norm = compressor+'loudnorm=I=-14:TP=-2.1:LRA=7'
    result = sp.run(['ffmpeg','-hide_banner','-nostdin','-i',str(path),'-af',
                     norm+':print_format=json','-f','null','-'],capture_output=True,check=True)
    report = result.stderr.decode('utf8',errors='replace')
    measured = json.loads(report[report.rfind('{'):report.rfind('}')+1])
    for key in ['I','LRA','TP','thresh']:
        norm += ':measured_'+key+'='+measured['input_'+key.lower()]
    return path,norm+':offset='+measured['target_offset']+':linear=true,aresample=48000'


def assets():
    chat = decoded(TAKES/'N4-说不会就停.mp4',2.1)
    hand = hand_icon(decoded(TAKES/'N1-点时间码.mp4',3.35))
    board = decoded(TAKES/'N2-播放器停在538.mp4',2.6)
    pair = decoded(PAIR,28.1)
    night = night_sky(chat)
    backgrounds = {'01':night,'02':paper_bg(night),'16':paper_bg(night,True)}
    return chat,hand,board,pair,backgrounds,table_frame()


def compose(inputs,shot,index):
    chat,hand,board,pair,backgrounds,table = inputs
    t = index/FPS
    if shot == '01':
        plane = first(chat,t)
    elif shot == '16':
        plane = comparison(pair,t)
    elif index < 119:
        plane = table.copy()
        click(plane,hand,t)
        subtitle(plane,'想再听一遍？' if t<1.50 else '点一下同砚回答里的时间码。')
    else:
        plane = board_frame(board,(index-119)/FPS)
        if index>=132:
            subtitle(plane,'回到这一段。')
    return backgrounds[shot],plane


def build():
    inputs = assets()
    sound,norm = soundtrack()
    cmd = FF + ['-f','rawvideo','-pix_fmt','rgb24','-s','540x960','-framerate','30','-i','-',
                '-i',str(sound),'-af',norm,'-c:a','aac','-b:a','224k','-ar','48000',
                '-c:v','libx264','-profile:v','high','-crf','18','-pix_fmt','yuv420p',
                '-force_key_frames','5,11','-movflags','+faststart',str(MOVIE)]
    with sp.Popen(cmd,stdin=sp.PIPE) as encoder:
        for shot,count in CUTS:
            for i in range(count):
                bg,layer = compose(inputs,shot,i)
                canvas = bg.copy()
                canvas.paste(layer,(0,0),layer)
                encoder.stdin.write(canvas.tobytes())
            print('encoded',shot,count,flush=True)
    if encoder.returncode:
        raise RuntimeError('video encoder failed')


def luminance(rgb):
    values = np.asarray(rgb,dtype=float)/255
    return np.where(values<=.04045,values/12.92,((values+.055)/1.055)**2.4) @ [.2126,.7152,.0722]


def distances(mask):
    l,t,r,b = mask.getbbox()
    return l,W-r,t,H-b


def check():
    inputs = assets()
    strip = Image.new('RGB',(3*W,H),INK)
    cmd = FF + ['-i',str(MOVIE),'-map','0:v:0','-pix_fmt','rgb24','-f','rawvideo','-']
    samples = []
    grids = []
    with sp.Popen(cmd,stdout=sp.PIPE) as frames:
        for slot,(shot,n) in enumerate(CUTS):
            mask_edges = []
            video_edges = []
            for i in range(n):
                raw = frames.stdout.read(W*H*3)
                assert len(raw)==W*H*3
                still = Image.frombytes('RGB',(W,H),raw)
                bg,layer = compose(inputs,shot,i)
                alpha = layer.getchannel('A')
                mask_edges.append(distances(alpha))
                # Intersect the visible foreground with the actual compositing matte.
                pixels = np.asarray(still)
                delta = np.abs(pixels.astype(np.int16)-np.asarray(bg)).max(axis=-1)
                visible = (delta>18) & (np.asarray(alpha)>0)
                video_edges.append(distances(Image.fromarray(visible)))
                if shot=='02' and i<119:
                    paper = np.median(pixels[649:687,353:385],axis=(0,1))
                    source_mask = np.asarray(layer)
                    for a,b,c,d in [(110,600,270,641),(45,649,338,687),(392,602,474,639)]:
                        core = (source_mask[b:d,a:c]==(*ImageColor.getrgb(GREEN),255)).all(axis=2)
                        green = np.median(pixels[b:d,a:c][core],axis=0)
                        ratio = (luminance(paper)+.05)/(luminance(green)+.05)
                        samples.append((ratio,i,green.tolist(),paper.tolist()))
                    y,x = np.nonzero(visible[299:531,42:498])
                    grids.append((x.min()+42,y.min()+299,x.max()+42,y.max()+299))
                if i==[121,114,166][slot]:
                    strip.paste(still,(slot*W,0))
                if shot=='02' and i==37:
                    still.save(OUT/'镜02-修正版.png')
            print(shot,n,'alpha',np.min(mask_edges,axis=0),'decoded',np.min(video_edges,axis=0),flush=True)
            assert np.all(np.min(mask_edges,axis=0)>=[40,40,60,60])
        assert not frames.stdout.read(1)
    assert frames.returncode==0
    print('wcag min',min(samples),'grid',np.min(grids,axis=0),np.max(grids,axis=0))
    assert np.all(np.array(grids)==TABLE)
    assert min(samples)[0]>=4.5
    strip.save(OUT/'三镜联系表.png')


if __name__ == '__main__':
    if '--check' not in sys.argv:
        build()
    check()
