"""Portrait rough cut. Use the TTS venv for promo6_voice.py, then Python 3.14 here."""
import json
import math
import re
import subprocess as sp
import sys
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_promo6_sample as sample
from build_promo6_sample import (
    W, H, FPS, FF, VIDEO, TAKES, INK, PAPER, GREEN, COPPER, SANS, SERIF, RESAMPLE,
    caption, decoded, empty, fill_text, font, mix, place, smooth
)
from promo6_voice import SHOTS, VO as _VO

OUT = VIDEO / 'out/promo6'
VO = VIDEO / 'audio/vo6_doubao'      # 豆包 TTS 重配版；旧 Kokoro 版仍在 audio/vo6，可回退
TAIL = {'04c': .7, '07': .45, '10': .55, '11': .6, '15': .5,
        '17': .45, '21': .7, '22': .45, '28': .7, '29': .5, '30': 1.4}
MOVIE = OUT / '同砚-宣传片-promo6-540p.mp4'
TAKE = VIDEO / '交付-流程片素材包/原始take'
CLIP = VIDEO / '交付-流程片素材包/片段'
PANEL = (24,214,515,737)
TEXT = mix(INK,PAPER,.1)
RULE = mix(INK,PAPER,.68)
SOFT = mix(GREEN,PAPER,.88)
DARK = mix(GREEN,INK,.22)
SUB_SIZE = 40
SUB_BASELINE = 1720


@lru_cache(maxsize=1)
def background():
    # Keep the same paper area and dark surround even when a shot has two sources.
    sky = sample.night_sky(decoded(TAKES/'N4-说不会就停.mp4',2.1))
    base = Image.blend(sky,Image.new('RGB',(W,H),DARK),.48)
    draw = ImageDraw.Draw(base)
    draw.rectangle(PANEL,fill=PAPER,outline=mix(COPPER,PAPER,.45),width=1)
    return base


def heading(layer,*lines):
    for i,line in enumerate(lines):
        y = 124+round((i-(len(lines)-1)/2)*50)
        caption(layer,270,y,line,36 if len(lines)>1 else 39,PAPER,660,
                family=SERIF,limit=436)


def subtitles(layer,lines):
    # Typeset at design coordinates. Only the cropped glyph strip is scaled for the proof.
    for i,line in enumerate(lines):
        face = font(SUB_SIZE,570,SANS)
        width = math.ceil(face.getlength(line))
        assert width <= 904, line
        strip = Image.new('RGBA',(width+8,70))
        ImageDraw.Draw(strip).text((4,48),line,anchor='ls',font=face,fill=PAPER)
        baseline = SUB_BASELINE-56*(len(lines)-i-1)
        strip = strip.resize((strip.width//2,35),RESAMPLE)
        layer.alpha_composite(strip,(270-strip.width//2,baseline//2-24))


def opening(layer,u):
    chat = still('N4',2.1)
    heading(layer,'那每一半展开后，','大概有多少种选法？')
    avatar = chat.crop((365,302,405,343)).resize((50,50),RESAMPLE)
    layer.paste(avatar,(53,256))
    caption(layer,118,281,'同砚',25,INK,660,'left')
    caption(layer,55,348,'怎么就能避免 2 的 40 次方',28,INK,480,'left')
    caption(layer,55,389,'那种爆炸？',28,INK,480,'left')
    draw = ImageDraw.Draw(layer)
    draw.line((54,432,484,432),fill=RULE,width=1)
    first = fill_text(chat,(1362,526,1529,557),round(340+36*smooth(u)),INK)
    layer.alpha_composite(first,(480-first.width,490))
    if u<.53:
        for i in range(3):
            x = 364+32*i
            value = (math.cos(u*24-1.1*i)+1)/2
            draw.ellipse((x-6,616,x+6,628),fill=mix(INK,PAPER,.67*value))
    else:
        answer = fill_text(chat,(1364,559,1471,593),178,INK)
        layer.alpha_composite(answer,(477-answer.width,604))
        draw.line((315,658,315+round(156*smooth((u-.53)/.15)),654),fill=COPPER,width=5)


def columns(layer,u):
    frame = still('171922',28.1)
    heading(layer,'网页能读到什么？')
    draw = ImageDraw.Draw(layer)
    draw.line((264,251,264,701),fill=RULE,width=1)
    for x,title in [(145,'同砚'),(389,'网页课堂')]:
        caption(layer,x,271,title,31,INK,680,family=SERIF)
        draw.line((x-94,311,x+94,311),fill=RULE)
    for i,(name,status) in enumerate([('浏览器扩展','在线'),('B 站客户端','已暂停'),('课件','等待截图')]):
        y = 364+i*122
        active = (0 if u<.33 else 2 if u<.68 else 1)
        if i==active:
            draw.rectangle((46,y-29,244,y+74),fill=SOFT)
            draw.rectangle((46,y-29,49,y+74),fill=GREEN)
        caption(layer,145,y,name,25,INK,540)
        caption(layer,145,y+43,status,29 if i==2 else 26,GREEN,760)
    # Remove the yellow marker from the slide, keeping the original ink.
    for box,width,y in [((1761,462,1959,524),159,377),((1959,462,2206,524),196,432)]:
        ink = fill_text(frame,box,width,mix(INK,PAPER,.33),True)
        place(layer,ink,389,y+round(8-16*smooth(u)))
    place(layer,fill_text(frame,(1871,787,1949,833),102,TEXT,True),389,530)
    place(layer,fill_text(frame,(1952,787,2125,833),195,TEXT,True),389,593)


@lru_cache(maxsize=6)
def still(key,sec):
    if key.isnumeric():
        source = CLIP/('屏幕录制 2026-12-14 '+key+'.mp4')
    else:
        directory = TAKES if key.startswith('N') else TAKE
        source = next(directory.glob(key+'-*'))
    return decoded(source,sec)


@lru_cache(maxsize=1)
def answer():
    return sample.table_frame(),sample.hand_icon(still('N1',3.35))


def timeline(layer,u):
    table,hand = answer()
    layer.alpha_composite(table)
    sample.click(layer,hand,4.02*u)


def accent(layer,x,y,width,u):
    length = round(width*smooth(u))
    if length:
        ImageDraw.Draw(layer).line((x,y,x+length,y-2),fill=COPPER,width=4)


def word(layer,y,text,size=30,color=INK,bold=550,width=425,x=270):
    caption(layer,x,y,text,size,color,bold,limit=width)


@lru_cache(maxsize=100)
def crop_ink(source,sec,box,width,light=False,colour=TEXT):
    return fill_text(still(source,sec),box,width,colour,not light)


def ink(layer,source,sec,box,width,y,light=False,colour=TEXT,x=270):
    place(layer,crop_ink(source,sec,box,width,light,colour),x,y)


def line_items(layer,items,u):
    draw = ImageDraw.Draw(layer)
    step = 430/len(items)
    y1 = 256+step/2
    j = min(len(items)-1,int(len(items)*u))
    progress = u*len(items)-j
    for i,(head,foot) in enumerate(items):
        y = round(y1+i*step)
        if i==j:
            draw.rectangle((47,y-round(step*.44),492,y+round(step*.44)),fill=SOFT)
            accent(layer,65,y+round(step*.39),405,progress)
        caption(layer,65,y-20,head,26,INK,620,'left',limit=410)
        caption(layer,65,y+24,foot,23,GREEN,550,'left',limit=410)


def pair_rule(layer,left,right,u):
    draw = ImageDraw.Draw(layer)
    draw.line((270,262,270,592),fill=RULE,width=1)
    for i,label in enumerate([left,right]):
        x = 149+242*i
        word(layer,310,label,28,INK,660,194,x)
        draw.line((x-93,357,x+93,357),fill=RULE,width=1)
        if i==int(u>=.46):
            accent(layer,x-89,356,178, (u if i==0 else u-.46)*3.6)


def clip_stream(source,start,length,box,output_width):
    x,y,r,b = box
    height = round(output_width*(b-y)/(r-x))
    vf = f'fps=30,crop={r-x}:{b-y}:{x}:{y},scale={output_width}:{height}:flags=lanczos'
    cmd = FF + ['-ss',str(start),'-t',str(length),'-i',str(source),'-vf',vf,
                '-f','rawvideo','-pix_fmt','rgb24','-']
    data = sp.check_output(cmd)
    size = 3*height*output_width
    return [Image.frombytes('RGB',(output_width,height),data[j:j+size])
            for j in range(0,len(data),size)]


@lru_cache(maxsize=1)
def motion(key):
    if key=='04b':
        return clip_stream(TAKE/'P3-拖进度条.mkv',4.6,5.35,(362,968,1388,1022),434)
    if key=='18':
        return clip_stream(TAKE/'G5a2-生成中-1080p60.mp4',.55,5.8,(1586,546,1910,620),440)
    if key=='23':
        return clip_stream(TAKE/'G6-记得住.mkv',5.4,5,(746,480,1144,588),398)
    return clip_stream(TAKE/'P4-截图半张.mkv',6,5.9,(920,246,1770,740),434)


def filmed(layer,key,u,y):
    frames = motion(key)
    frame = frames[round((len(frames)-1)*smooth(u))]
    layer.paste(frame,(270-frame.width//2,y-frame.height//2))


@lru_cache(maxsize=2)
def mascot(end):
    if not end:
        image = still('G2',3.1).crop((1696,819,1841,995)).convert('RGBA')
        rgb = np.asarray(image)[:,:,:3].astype(float)
        image.putalpha(Image.fromarray(np.uint8(np.clip((249-rgb.min(2))*4,0,255))))
    else:
        image = still('N6',4.25).crop((1710,808,1891,982)).convert('RGBA')
        matte = Image.new('L',image.size)
        ImageDraw.Draw(matte).polygon([(115,14),(106,16),(105,29),(120,49),(134,62),
           (146,78),(151,98),(158,100),(156,142),(150,148),(133,147),(114,160),
           (92,165),(67,164),(47,156),(31,141),(23,122),(24,97),(36,70),(52,51),
           (83,21),(101,7),(112,5),(118,9)],fill=255)
        image.putalpha(matte)
    return image.crop(image.getbbox())


def board(layer,u):
    sheet = sample.board_frame(still('N2',2.6),u*1.9)
    layer.alpha_composite(sheet)


def opening_story(layer,key,u):
    if key=='04a':
        heading(layer,'还记得那个圈吗？')
        obj = crop_ink('P4',1.4,(1247,355,1633,630),428)
        w = round(284+138*smooth(u))
        place(layer,obj.resize((w,round(w*obj.height/obj.width)),RESAMPLE),270,478)
    elif key=='04b':
        heading(layer,'他说的那句话，','该从哪里找起？')
        ink(layer,'P3',7.7,(1247,355,1633,630),331,417)
        filmed(layer,key,u,621)
        accent(layer,61,661,round(380*(1-u*.35)),u*1.6)
    else:
        end = key=='30'
        heading(layer,*(['陪你把听懂这件事变短。'] if end else ['把找这句话的时间，','还给你。']))
        buddy = mascot(end)
        move = smooth(u*1.85)
        width = round(118+move*75)
        pos = (round(392-122*move),round(497-98*move+4*math.sin(u*7)))
        place(layer,buddy.resize((width,round(width*buddy.height/buddy.width)),RESAMPLE),*pos)
        if u>.29 or end:
            caption(layer,270,613,'同砚',68,INK,700,family=SERIF)
            accent(layer,195,682,150,(u-.34)*2.6)


def ask(layer,u):
    heading(layer,'为什么用双向广搜？')
    ink(layer,'G3',7.2,(946,827,1250,858),364,317,True,GREEN)
    draw = ImageDraw.Draw(layer)
    draw.rectangle((47,391,492,628),outline=RULE,width=2)
    prompt = '双向广搜的复杂度为什么是 2^(N/2)，而不是 2^N？'
    txt = prompt[:round(len(prompt)*smooth((u-.06)/.68))]
    for i,s in enumerate([txt[:11],txt[11:]]):
        if s:
            caption(layer,67,448+i*51,s,25,INK,540,'left',limit=405)
    if u<.76 and int(u*12)%2==0:
        x = 68+round(font(25,540,SANS).getlength(txt if len(txt)<=11 else txt[11:]))
        y = 448 if len(txt)<=11 else 499
        draw.line((x,y-14,x,y+14),fill=GREEN,width=2)
    draw.rounded_rectangle((372,556,470,605),radius=22,fill=GREEN)
    word(layer,580,'发送',22,PAPER,560,74,421)
    if u>.72:
        place(layer,answer()[1],421,round(666-66*smooth((u-.72)/.2)))


def knowledge(layer,u):
    heading(layer,'这门课里，哪里讲过？')
    draw = ImageDraw.Draw(layer)
    data = [(418,'双向广搜解决超大数值背包计数'),(485,'双向广搜中排序与双指针整合方案'),
            (552,'双向广搜及双指针优化方案计数'),(619,'双向广搜处理背包计数问题')]
    for i,(y,title) in enumerate(data):
        pos = round(305+115*i-17*smooth(u))
        if min(3,int(u*4))==i:
            draw.rectangle((46,pos-36,493,pos+56),fill=SOFT)
            accent(layer,63,pos+52,round(374*(u*4-i)),1)
        caption(layer,63,pos-6,title,24,INK,560,'left',limit=410)
        ink(layer,'G4b',2,(1290,y-17,1422,y+24),143,pos+32,False,GREEN,135)


def in_class(layer,u):
    heading(layer,'课上讲过的，它才答。')
    pair_rule(layer,'回答','课堂来源',u)
    for i,line in enumerate(['数据拆成','两个部分，','每一部分','各自展开']):
        word(layer,412+i*54,line,28,INK,550,186,149)
    word(layer,424,'[S6]',37,GREEN,720,180,391)
    ink(layer,'N1',15,(730,166,890,199),173,507,False,INK,391)
    if u>.5:
        ImageDraw.Draw(layer).arc((295,467,486,546),-80,-80+round(360*smooth((u-.5)*3)),fill=COPPER,width=3)


def citation(layer,u):
    heading(layer,'引用能查回去吗？')
    ink(layer,'G3',27.5,(654,312,1090,354),422,308)
    ink(layer,'G3',27.5,(653,404,1076,438),421,395)
    ImageDraw.Draw(layer).line((52,472,487,472),fill=RULE)
    word(layer,544,'[S6]   [kp:0]',38,GREEN,610)
    word(layer,634,'37:12',47,GREEN,680)
    accent(layer,165,581,210,(u-.15)*3.4)
    accent(layer,191,682,159,(u-.55)*3.1)


def uncovered(layer,key,u):
    if key=='09':
        heading(layer,'课上没讲过的呢？')
        lines = ['这节课老师说过','他平时用哪个 IDE','写代码吗？']
        for i,s in enumerate(lines):
            word(layer,362+78*i-round(18*smooth(u)),s,40,INK,580)
        accent(layer,332,464,79,(u-.42)*3)
        if u>.62:
            ink(layer,'N3',22,(1459,158,1874,192),401,634,True,GREEN)
    else:
        heading(layer,'找不到课堂依据时')
        ink(layer,'N3',22,(916,301,1130,342),390,334)
        accent(layer,73,371,389,u*3)
        for i,s in enumerate(['给出的字幕与知识点片段中','没有提到老师平时使用哪个 IDE。']):
            word(layer,460+i*50,s,26,INK)
        if u>.50:
            word(layer,629,'以下是通用知识',27,GREEN,640)
            accent(layer,172,664,196,(u-.5)*3)


def capture(layer,key,u):
    if key=='11':
        heading(layer,'课堂留下了什么？')
        labels = [('页面识别','疑似课程'),('字幕','1,619 段 · 覆盖 98%'),('知识点','13 / 13')]
        line_items(layer,labels,u)
        for i,x in enumerate([403,713,1333]):
            check=still('171922',11).crop((x-16,531,x+16,563)).resize((36,36),RESAMPLE)
            mask=Image.new('L',check.size)
            ImageDraw.Draw(mask).ellipse((1,1,34,34),fill=255)
            layer.paste(check,(429,round(310+i*143)),mask)
    elif key=='12':
        heading(layer,'字幕从哪里来？')
        word(layer,317,'先等屏幕字幕',36,INK,580)
        ink(layer,'171922',16,(733,530,798,568),85,390,True,GREEN)
        y=round(438+90*smooth((u-.29)*3))
        draw=ImageDraw.Draw(layer)
        draw.line((270,438,270,y),fill=COPPER,width=3)
        draw.line([(257,y-12),(270,y),(283,y-12)],fill=COPPER,width=3)
        if u>.44:
            word(layer,587,'再找平台字幕',36,GREEN,670)
            word(layer,651,'屏幕上等不到时',23,TEXT)
    elif key=='13':
        heading(layer,'字幕够用时')
        pair_rule(layer,'字幕','语音转写',u)
        ink(layer,'171654',16,(383,739,486,773),152,449,True,GREEN,149)
        word(layer,536,'覆盖 97.9%',26,TEXT,540,187,149)
        ink(layer,'171654',16,(1473,828,1516,859),95,449,True,GREEN,391)
        word(layer,536,'模型就绪',27,TEXT,540,187,391)
        if u>.54:
            word(layer,649,'找不到字幕，才在本机转写',26,GREEN,630)
    elif key=='14':
        heading(layer,'离线能做什么？')
        word(layer,292,'本机语音识别',27,INK)
        word(layer,364,'可以离线运行',35,GREEN,670)
        ImageDraw.Draw(layer).line((51,444,488,444),fill=RULE)
        ink(layer,'G7b',22,(1318,548,1603,587),371,515,True)
        if u>.36:
            ink(layer,'G7b',22,(585,697,876,727),385,609,True,INK)
            accent(layer,80,657,374,(u-.45)*3)
    elif key=='15':
        heading(layer,'少截了半页，','还看得懂吗？')
        filmed(layer,key,u,459)
        if u>.45:
            accent(layer,301,615,177,(u-.45)*2.2)
    elif key=='17':
        heading(layer,'先筛掉不合用的画面')
        pair_rule(layer,'筛选记录','课件',u)
        ink(layer,'171654',19,(752,770,807,802),113,438,True,GREEN,149)
        word(layer,520,'blank 2',28,INK,500,174,149)
        ink(layer,'G5a2',8,(295,543,386,575),119,438,True,GREEN,391)
        word(layer,520,'尚未生成',27,INK,560,178,391)
        for i,s in enumerate(['模糊','重复','不完整']):
            start=.15+i*.198
            if u>=start:
                x=129+i*140
                y=round(639+14*(1-smooth((u-start)*6)))
                word(layer,y,s,28,GREEN,660,116,x)
                accent(layer,x-45,680,90,(u-start)*5.3)
    else:
        heading(layer,'把课件带走')
        word(layer,308,'课件 PPT',38,INK,680)
        filmed(layer,key,u,469)
        if u>.45:
            word(layer,613,'已是最新，可直接打开',28,GREEN,600)
            accent(layer,128,662,281,(u-.56)*3)


def slides(layer,key,u):
    if key=='19':
        heading(layer,'按第一次出现的时间排')
        draw=ImageDraw.Draw(layer)
        for i,box in enumerate([(485,326,645,385),(69,371,183,445)]):
            cy = 352+i*221
            width = 198+round(26*smooth((u-i*.45)*2.1))
            if i==0:
                ink(layer,'G5b',1.25,box,width,cy-28,False,INK,310)
                ink(layer,'G5b',1.25,(484,439,808,476),283,cy+41,False,INK,311)
            else:
                obj=crop_ink('G5b',1.25,box,202,False,INK).copy()
                obj.putalpha(obj.getchannel('A').point(lambda a:min(255,a*3)))
                place(layer,obj,310,cy)
            word(layer,cy,str(i+1),38,GREEN,680,60,99)
            if i==int(u>=.47):
                draw.rectangle((54,cy-94,485,cy+94),outline=COPPER,width=3)
    else:
        heading(layer,'一页，保留一张原图')
        ink(layer,'G5b',3,(484,329,644,385),186,303)
        ink(layer,'G5b',3,(483,409,798,475),370,419)
        ink(layer,'G5b',3,(484,598,620,635),155,512,False,TEXT,138)
        for i,formula in enumerate(['1 <= n <= 40','1 <= w <= 2 * 10^9','0 <= v[i] <= 10^9']):
            y=560+i*55
            caption(layer,76,y,formula,26,INK,530,'left')
            accent(layer,76,y+22,round(font(26,530,SANS).getlength(formula)),3*u-i)


def files(layer,key,u):
    if key=='21':
        heading(layer,'存好了，还会打开吗？')
        source,t = 'G4b',17.8
        boxes = [(292,277,455,309),(292,356,470,390),(292,437,466,468)]
    else:
        heading(layer,'复习结束，笔记还在。')
        source,t = '162245',63
        boxes = [(385,308,635,347),(385,406,606,454),(385,503,628,551)]
    draw=ImageDraw.Draw(layer)
    for i,box in enumerate(boxes):
        focus = min(2,int(u*3)) if key=='21' else (0 if u<.46 else 2)
        y=336+142*i-round(smooth(u)*23)
        if focus==i:
            draw.rectangle((47,y-50,492,y+50),fill=SOFT)
        obj = crop_ink(source,t,box,290 if i!=2 or key=='28' else 248,True,
                       GREEN if i==focus else TEXT)
        layer.alpha_composite(obj,(81,y-obj.height//2))
        if focus==i:
            accent(layer,82,y+39,obj.width,smooth((u-i/3)*4) if key=='21' else u*2)


def review_dates(layer,key,u):
    if key=='22':
        heading(layer,'学完以后，哪天复习？')
        ink(layer,'G6',2,(271,92,562,126),382,286,True,GREEN)
        draw=ImageDraw.Draw(layer)
        draw.line((116,368,116,660),fill=RULE,width=2)
        for i,(label,day) in enumerate(zip('一二三四',[1,3,7,15])):
            y=371+i*95
            active = u*4>=i
            draw.ellipse((105,y-11,127,y+11),fill=GREEN if active else RULE)
            word(layer,y,'第'+label+'轮',26,INK,550,124,219)
            word(layer,y,'第 '+str(day)+' 天',31,GREEN if active else TEXT,680,156,393)
            if active:
                accent(layer,329,y+31,127,u*4-i)
    elif key=='23':
        heading(layer,'做完上一轮，','再安排下一轮。')
        filmed(layer,key,u,369)
        word(layer,550,'复习计划',32,INK,630)
        word(layer,631,'今日任务',27,GREEN,660)
        accent(layer,186,678,168,(u-.39)*2)
    elif key=='24':
        heading(layer,'第一轮，试着讲出来。')
        choices = [(46,136,170,178),(181,136,315,178),(333,136,463,178)]
        for i,box in enumerate(choices):
            y=328+i*142
            active=min(2,int(u*3))==i
            if active:
                ImageDraw.Draw(layer).rectangle((60,y-57,479,y+57),fill=SOFT)
            ink(layer,'N4',1,box,212,y,True,GREEN if active else TEXT)
            if active:
                accent(layer,169,y+44,209,(u*3-i)*1.3)
    elif key=='25':
        heading(layer,'追问，最多三次。')
        word(layer,304,'那每一半展开后，',27)
        word(layer,352,'大概有多少种选法？',27)
        if u>.22:
            ink(layer,'N4',3,(1364,523,1525,589),217,466,True,GREEN,367)
        if u>.57:
            ink(layer,'N4',3,(430,653,507,683),113,585,True,TEXT,120)
            word(layer,651,'好，那这块先不硬啃了',28,GREEN,640,367,219)
            accent(layer,62,689,290,(u-.6)*3)
    elif key=='26':
        heading(layer,'卡在哪里，留到下一轮。')
        pair_rule(layer,'这次没讲清','待复习',u)
        ink(layer,'N4',6,(1364,523,1525,589),168,486,True,TEXT,149)
        for i,s in enumerate(['双向广搜','解决超大数值','背包计数']):
            word(layer,417+i*59,s,25,GREEN,630,177,391)
        word(layer,643,'我标成待复习',32,GREEN,660)
        accent(layer,160,684,222,(u-.57)*3)
    elif key=='27':
        heading(layer,'当天必做任务全部做完，','才算打卡。')
        pair_rule(layer,'今日任务','本月记录',u)
        word(layer,457,'必做任务',26,GREEN,620,177,149)
        word(layer,541,'全部完成',25,INK,580,186,149)
        for i,x in enumerate([901,1000,1100]):
            img=still('G6',11).crop((x-39,289,x+39,375)).resize((55,61),RESAMPLE)
            layer.paste(img,(301+i*62,428))
        word(layer,541,'当月可补卡',25,INK,580,185,391)
        if u>.4:
            ink(layer,'G6',11,(929,858,1268,891),373,643,True,GREEN)
    else:
        heading(layer,'现在，能讲出来了吗？')
        ink(layer,'G4b',6.7,(378,334,756,387),409,317,False,GREEN)
        ink(layer,'G4b',6.7,(378,417,710,455),348,386)
        lines=['双向广搜从起点和终点同时按层展开，','每次选择节点数较少的一侧扩展，','在中线相遇时得到最短路径。']
        for i,s in enumerate(lines):
            y=494+i*68
            word(layer,y,s,24,INK,500)
            width=round(450*smooth(u*3.8-i))
            if width:
                ImageDraw.Draw(layer).rectangle((45,y-24,45+width,y+24),fill=SOFT)
        if u>.8:
            word(layer,557,'？',58,GREEN,720)


def split_narration(key,line):
    # Verbatim breaks at natural phrase boundaries, including the Latin product names.
    breaks = {
        '06':'同砚先在本机查找这门课里',
        '11':'这些能查回去的内容，',
        '12':'屏幕上等不到字幕，',
        '16':'网页能获取进度和字幕，想把老师的板书也收下来，',
        '18':'点一下生成课件，',
        '19':'每一页都按照它在课堂上',
        '22':'同砚把四轮复习安排在学完后的',
        '23':'只有把上一轮做完，',
        '27':'当天的必做任务全部完成才算打卡，',
    }
    if key in breaks:
        prefix=breaks[key]
        assert line.startswith(prefix)
        parts=[prefix,line[len(prefix):]]
    else:
        pivots = [m.end() for m in re.finditer('，',line)]
        if not pivots or len(line)<17:
            parts=[line]
        else:
            pivot=min(pivots,key=lambda p:abs(len(line)/2-p))
            parts=[line[:pivot],line[pivot:]]
    if key=='16':
        parts=['网页能获取进度和字幕，','想把老师的板书也收下来，',parts[1]]
    assert ''.join(parts)==line
    return parts


def compose(key,u,phrase):
    layer=empty()
    if key=='01':
        opening(layer,u)
    elif key=='02':
        timeline(layer,u)
    elif key=='03':
        board(layer,u)
    elif key.startswith('04') or key=='30':
        opening_story(layer,key,u)
    elif key=='05':
        ask(layer,u)
    elif key=='06':
        knowledge(layer,u)
    elif key=='07':
        in_class(layer,u)
    elif key=='08':
        citation(layer,u)
    elif key in ('09','10'):
        uncovered(layer,key,u)
    elif key=='16':
        columns(layer,u)
    elif key<='18':
        capture(layer,key,u)
    elif key in ('19','20'):
        slides(layer,key,u)
    elif key in ('21','28'):
        files(layer,key,u)
    else:
        review_dates(layer,key,u)
    subtitles(layer,[phrase])
    return layer


def narration():
    samples=[]
    shots=[]
    rng=np.random.default_rng(11)
    for key,goal,line in SHOTS:
        with wave.open(str(VO/(key+'.wav'))) as wav:
            assert wav.getframerate()==24000 and wav.getnchannels()==1
            block=np.frombuffer(wav.readframes(wav.getnframes()),dtype='<i2').astype(float)
        frames=math.ceil((len(block)/24000+TAIL.get(key,.3))*FPS)
        words=split_narration(key,line)
        weights=[sum(1.0 if ord(c)>127 else .44 for c in phrase) for phrase in words]
        active=np.flatnonzero(abs(block)>130)
        gaps=np.flatnonzero(np.diff(active)>2400)
        pause=(active[gaps]+active[gaps+1])/2
        cues=[0]
        for ratio in np.cumsum(weights)[:-1]/sum(weights):
            boundary=ratio*len(block)
            if len(pause):
                nearest=pause[np.argmin(abs(pause-boundary))]
                if abs(nearest-boundary)<.77*24000:
                    boundary=nearest
            cues.append(round(boundary/800))
        if key=='02':
            for offset,hz in [(.935,1580),(.967,1980)]:
                x=np.arange(1320)/24000
                start=round(len(block)*offset)
                block[start:start+len(x)] += 3250*np.sin(x*math.tau*hz)*np.exp(-x*134)
        shots.append((key,frames,words,cues))
        # 尾息补 ±6 LSB 的抖动噪声，不用数字零：纯零会被判"纯静音"，且空场会显得死
        pad=800*frames-len(block)
        tail=rng.integers(-6,7,pad).astype(float) if pad>0 else np.zeros(0)
        samples.append(np.concatenate([block,tail]))
    track=np.concatenate(samples)
    assert len(shots)==32
    return shots,np.clip(track,-32767,32767).astype('<i2').tobytes()


def normalize(track):
    fixed=('aresample=48000,pan=stereo|c0=c0|c1=c0,'
           'acompressor=threshold=0.095:ratio=3.5:attack=2:release=80:makeup=1.8,'
           'loudnorm=I=-14:TP=-2.1:LRA=7')
    cmd=['ffmpeg','-nostdin','-hide_banner','-f','s16le','-ar','24000','-ac','1','-i','-',
         '-af',fixed+':print_format=json','-f','null','-']
    log=sp.run(cmd,input=track,capture_output=True,check=True).stderr.decode(errors='replace')
    measured=json.loads(log[log.rfind('{'):log.rfind('}')+1])
    for key in ['I','LRA','TP','thresh']:
        fixed+=':measured_'+key+'='+measured['input_'+key.lower()]
    return fixed+':offset='+measured['target_offset']+':linear=true,aresample=48000'


def make():
    shots,track=narration()
    sound=OUT/'旁白-vo6.wav'
    with wave.open(str(sound),'wb') as output:
        output.setparams((1,2,24000,0,'NONE','not compressed'))
        output.writeframes(track)
    times=np.cumsum([n for key,n,words,cues in shots])/FPS
    cuts=','.join(f'{n:.6f}' for n in times[:-1])
    cmd=FF+['-f','rawvideo','-pix_fmt','rgb24','-s','540x960','-framerate','30','-i','-',
            '-i',str(sound),'-af',normalize(track)+f',atrim=end_sample={len(track)},asetpts=N/SR/TB',
            '-c:a','aac','-b:a','224k','-ar','48000',
            '-c:v','libx264','-preset','veryfast','-profile:v','high','-crf','18',
            '-pix_fmt','yuv420p','-force_key_frames',cuts,'-movflags','+faststart',str(MOVIE)]
    edges=[]
    with sp.Popen(cmd,stdin=sp.PIPE) as encoder:
        for key,frames,words,cues in shots:
            for i in range(frames):
                cue=sum(i>=start for start in cues)-1
                layer=compose(key,i/(frames-1),words[cue])
                margins=sample.distances(layer.getchannel('A'))
                assert min(margins[:2])>=40 and min(margins[2:])>=60,(key,i,margins)
                edges.append(margins)
                canvas=background().copy()
                canvas.paste(layer,(0,0),layer)
                encoder.stdin.write(canvas.tobytes())
            print(key,frames,'frames',flush=True)
    if encoder.returncode:
        raise RuntimeError('encoder failed')
    print('margins',np.min(edges,axis=0),'frames',len(edges),'time',times[-1],flush=True)


def inspect():
    shots,_=narration()
    w,h=306,544
    gap=26
    cellw,cellh=2*w+8,h+50
    sheet=Image.new('RGB',(cellw*2+3*gap,cellh*4+5*gap),PAPER)
    positions={'01':.77,'02':.95,'04c':.83,'05':.945,'09':.54,'11':.51,
               '13':.73,'15':.79,'16':.53,'18':.63,'23':.48,'24':.8,'25':.9,'29':.92}
    cmd=FF+['-i',str(MOVIE),'-map','0:v:0','-pix_fmt','yuv420p','-f','rawvideo','-']
    values=[]
    with sp.Popen(cmd,stdout=sp.PIPE) as stream:
        for j,(key,n,words,cues) in enumerate(shots):
            for i in range(n):
                data=stream.stdout.read(W*H*3//2)
                assert len(data)==W*H*3//2,(key,i)
                values.append(np.frombuffer(data,np.uint8,count=W*H).mean())
                if i==round(n*positions.get(key,.65)):
                    # Each sheet has eight pairs of identically sized, labelled frames.
                    pix=sp.check_output(FF+['-f','rawvideo','-s','540x960','-pix_fmt','yuv420p',
                                           '-i','-','-pix_fmt','rgb24','-f','rawvideo','-'],input=data)
                    pic=Image.frombytes('RGB',(W,H),pix).resize((w,h),RESAMPLE)
                    row,col=divmod(j%16,4)
                    x=gap+(col//2)*(cellw+gap)+(col%2)*(w+8)
                    y=gap+row*(cellh+gap)
                    draw=ImageDraw.Draw(sheet)
                    if col%2==0:
                        draw.rectangle((x,y,x+cellw-1,y+cellh-1),fill=DARK)
                    draw.text((x+w//2,y+23),key,font=font(28,630,SANS),anchor='mm',fill=PAPER)
                    sheet.paste(pic,(x,y+50))
            if j in (15,31):
                sheet.save(OUT/f'联系表-{1+j//16}.jpg',quality=96,subsampling=0)
        assert not stream.stdout.read(1)
    assert stream.returncode==0
    print('luma Y',len(values),min(values),np.argmin(values),max(values),np.argmax(values))


if __name__=='__main__':
    if '--inspect' not in sys.argv:
        make()
    inspect()
