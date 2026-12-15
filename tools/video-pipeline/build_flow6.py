"""Assemble the approved horizontal flow6 timeline. Run from the workspace root."""
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time
import wave
import cv2
import numpy as np
import flow6_samples as s

ROOT, OUT = s.ROOT, s.OUT
WORK = s.WORK / 'full'
WORK.mkdir(parents=True, exist_ok=True)
MOVIE = OUT / '同砚-学习流程演示.mp4'
ROWS = json.loads((OUT/'时长表.json').read_text(encoding='utf-8-sig'))
N = round(ROWS[-1]['outSec']*s.FPS)
assert len(ROWS)==42
assert sum(round(a['shotDur']*s.FPS) for a in ROWS)==N
cv2.setNumThreads(4)
INK_BGR=tuple(bytes.fromhex(s.INK[1:])[::-1])
PLAN = {}

def cut(end, src_start, src_end, moves, marks=(), clicks=(), file=0, masks=(), shade=False):
    return (end,src_start,src_end,moves,marks,clicks,file,masks,shade)

def shot(num,title,stage,*cuts):
    r=ROWS[num-1]
    assert num==r['shot']
    # 配音变长时，最后一段延展到新的镜末（源区间不变，等于这段放慢一点）
    if abs(cuts[-1][0]-r['shotDur'])>1e-6:
        cuts=cuts[:-1]+((r['shotDur'],)+cuts[-1][1:],)
    start=0
    for end,a,b,keys,_,_,j,_,_ in cuts:
        media=r['sources'][j]
        assert any(lo-.001<=a<b<=hi+.001 for lo,hi in media['intervals']), (num,a,b)
        assert end>start and all(p[0]<q[0] for p,q in zip(keys,keys[1:]))
        start=end
    s.SHOTS[num]=(None,None,title,stage,round(r['shotDur']*60),r['text'],None)
    PLAN[num]=cuts

def camera(t,keys):
    for (u,x,y,w),(v,x2,y2,w2) in zip(keys,keys[1:]):
        if t <= v:
            a=s.ease(t,u,v)
            return s.mix(x,x2,a),s.mix(y,y2,a),s.mix(w,w2,a)
    return keys[-1][1:]

def source(num,j):
    path=(ROOT/ROWS[num-1]['sources'][j]['file']).resolve()
    assert path.parent in (s.SRC/'片段',s.SRC/'原始take',s.SUP)
    return path

def render(num):
    then=time.monotonic()
    frame=s.page(num)
    dst=WORK/f's{num:02}.mp4'
    scratch=WORK/f's{num:02}.tmp.mp4'
    enc=s.FF+['-loglevel','error','-f','rawvideo','-pix_fmt','bgr24','-s','1920x1080',
              '-framerate','60','-i','pipe:0','-an','-c:v','libx264','-threads','6',
              '-profile:v','high','-crf','18','-preset','fast','-pix_fmt','yuv420p',
              '-vf','scale=out_color_matrix=bt709','-color_primaries','bt709',
              '-colorspace','bt709','-color_trc','bt709','-video_track_timescale','60000',str(scratch)]
    with subprocess.Popen(enc,stdin=subprocess.PIPE) as proc:
        begin=0
        try:
            for end,a,b,moves,marks,clicks,j,boxes,shade in PLAN[num]:
                stream=s.Frames(source(num,j))
                try:
                    for k in range(round(begin*60),round(end*60)):
                        t=k/60
                        second=s.mix(a,b,(t-begin)/(end-begin))
                        im=stream.get(second)
                        for box in boxes:
                            s.privacy(im,*box)
                        patch,xy=s.crop(im,*camera(t,moves))
                        if shade:
                            width=min(s.PW,max(0,xy(918,185)[0]))
                            if width>0:
                                alpha=.63*(s.ease(t,1.12,1.9) if num==1 else 1)
                                side=patch[:,:width]
                                solid=np.full_like(side,INK_BGR)
                                cv2.addWeighted(side,1-alpha,solid,alpha,0,side)
                        for x,y,w,lo,hi in marks:
                            s.mark(patch,xy,(x,y),w,t,lo,hi)
                        for x,y,beat in clicks:
                            s.pulse(patch,xy(x,y),t,beat)
                        frame[s.Y:s.Y+s.PH,s.X:s.X+s.PW]=patch
                        proc.stdin.write(memoryview(frame))
                finally:
                    stream.cap.release()
                begin=end
        finally:
            proc.stdin.close()
        if proc.wait():
            raise RuntimeError(f'encode {num}')
    scratch.replace(dst)
    print('render',num,round(time.monotonic()-then,2),'s',dst.stat().st_size,flush=True)

def render_range(numbers):
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(render,numbers))

# Each cut gives its end on the local shot clock. All camera and emphasis beats
# refer to real positions in the source recording before the output transform.
byline=((389,408,760,444),)
teacher=((620,297,830,333),)
shot(1,'课程识别与授权',0,
     cut(.9,12.24,12.31,[(0,362,182,1294),(.9,372,180,1284)],masks=byline),
     cut(1.13,12.335,12.46,[(.9,372,180,1284),(1.13,374,180,1282)],masks=byline),
     cut(6,12.46,12.85,[(1.13,374,180,1282),(3,496,169,1160),(5.9,564,175,1092)],
         [(946,348,488,2.7,5.5)],masks=byline,shade=True))
shot(2,'课程识别与授权',0,
     cut(2.8,12.85,13.70,[(0,564,175,1092),(2.7,621,194,1035)],
         [(1096,631,88,.12,1.48)],[(1007,595,2.45)],masks=byline,shade=True),
     cut(5.3,14.1,15.9,[(2.8,336,186,1316),(5.25,470,196,1179)],
         [(1381,283,120,3.12,5.35)],masks=teacher))
shot(3,'检查采集链路',0,
     cut(7,15.9,18.9,[(0,470,196,1179),(2.2,439,237,1030),(4.45,344,414,1126),(6.9,348,458,973)],
         [(626,371,103,.5,2.47),(426,565,90,3.74,5.37),(734,565,58,5.19,7.15)],masks=teacher))
shot(4,'查看字幕覆盖率',0,
     cut(3.98,18.9,19.96,[(0,342,466,996),(1.68,355,586,900),(3.98,363,627,716)],
         [(388,777,69,1.2,2.63),(500,799,52,2.57,4.1)]),
     cut(7,19.96,20.9,[(3.98,756,574,889),(6.88,1033,644,607)],
         [(1163,862,90,4.86,6.97)]))
shot(5,'回看《双向广搜》',1,
     cut(7,0,6.8,[(0,251,4,1110),(2.35,262,33,876),(4.23,264,143,1030),(6.92,270,216,804)],
         [(275,127,338,.55,2.56),(313,337,272,4.18,7)]))
shot(6,'从最近视频到学习产出',1,
     cut(6.1,0,6.3,[(0,270,216,804),(2.65,257,228,1170),(4.3,252,292,1664),(6.1,254,339,1660)],
         [(522,370,166,.36,2.14),(297,597,76,4.95,6.2)]))
shot(7,'生成课件',1,
     cut(2.62,.4,2.72,[(0,756,307,1158),(1.94,1160,395,754),(2.62,1106,393,808)],
         clicks=[(1819,577,1.68)]),
     cut(4.27,2.72,3.94,[(2.62,267,484,1012),(4.27,279,583,857)],
         [(307,869,189,2.92,4.38)]),
     cut(5.5,3.94,4.9,[(4.27,979,365,935),(5.5,1100,398,814)]))
shot(8,'打开课件第一页',1,
     cut(1.55,3,4.6,[(0,1282,526,1160),(1.55,1489,588,953)],clicks=[(2304,779,1.19)]),
     cut(5.1,8.5,11.5,[(1.55,538,332,1564),(3.45,566,361,1460),(5.1,583,390,1398)],
         [(642,502,179,2.4,4.45)]))
shot(9,'课堂原图与题目',1,
     cut(7,0,2.25,[(0,315,215,1296),(1.44,325,225,1284),(3.72,394,260,1221),(6.96,465,325,1008)],
         [(493,447,64,4.2,6.54)]))
shot(10,'在课程库搜索',1,
     cut(3.2,0,3.2,[(0,248,49,1283),(1.56,255,79,1240),(3.2,259,238,895)]),
     cut(6,0,2.8,[(3.2,259,238,895),(4.28,267,285,795),(5.99,270,322,694)],
         [(292,501,69,3.51,4.97)],file=1))
shot(11,'切换当前课程',1,
     cut(6,26.64,31.5,[(0,370,704,1248),(2.1,390,701,1195),(3.59,677,711,935),(5.98,838,700,766)],
         [(442,778,337,.26,2.1),(989,814,57,4.1,6)],[(1428,860,2.85)]))
shot(12,'找到课程笔记',1,
     cut(6,36,42,[(0,640,705,988),(2.66,586,704,882),(5.9,591,712,642)],
         [(918,895,96,3.75,6.1)]))
shot(13,'知识点与视频位置',1,
     cut(7,.03,1.51,[(0,326,236,1209),(2.18,350,228,1138),(4.92,369,144,1139),(6.98,406,161,1072)],
         [(1297,279,116,5.31,6.96)]))
shot(14,'定位对半展开的那一行',1,
     cut(2.22,48.7,49.68,[(0,448,259,1476),(2.22,442,293,1476)]),
     cut(8,49.68,50.57,[(2.22,442,293,1476),(3.93,508,356,995),(4.79,514,359,981),(6.92,945,368,965),(8,1036,384,873)],
         [(612,580,748,2.82,5.25),(1686,579,156,6.06,8.12)]))
shot(15,'从目录读到正文',1,
     cut(2.19,51.1,51.78,[(0,433,522,1548),(2.19,459,380,1464)]),
     cut(7,53.42,53.82,[(2.19,434,389,1528),(4.55,471,474,1435),(6.98,477,666,1418)],
         [(500,515,477,2.49,3.98),(500,862,85,5.12,6.89)]))
shot(16,'回看老师的推导',1,
     cut(8,8.3,16.3,[(0,143,101,1674),(2.78,237,121,1505),(5.41,280,270,1476),(8,239,183,1379)]))

shot(17,'把疑问写具体',2,
     cut(7.5,4.82,8.94,[(0,465,514,1290),(2.39,483,540,1217),(4.75,509,652,939),(6.15,514,548,1192),(7.5,530,566,1167)],
         [(560,932,456,3.25,5.64)],[(1613,990,7.15)]))
shot(18,'对照两种搜索方式',2,
     cut(3.12,3.12,3.96,[(0,535,329,1152),(1.49,572,285,1102),(3.12,604,178,1050)]),
     cut(4.65,4.03,4.22,[(3.12,600,116,1056),(4.65,610,180,1033)]),
     cut(7,4.37,5.08,[(4.65,597,199,1050),(6.96,620,115,1016)]))
shot(19,'核对来源编号与时间',2,
     cut(4.21,.1,3.7,[(0,616,173,1012),(2.5,633,219,949),(4.21,647,263,829)],
         [(658,407,115,.64,2.36),(900,408,167,2.32,4.26)]),
     cut(7,1.45,2.4,[(4.21,647,300,829),(5.93,646,402,790),(7,650,466,712)],
         [(1083,594,291,4.48,5.72),(723,717,143,5.69,7.05)],file=1))
shot(20,'回答引用了哪些知识点',2,
     cut(7,0,2.85,[(0,614,173,1033),(2.69,625,285,1007),(4.63,641,344,982),(7,645,388,826)],
         [(666,569,72,2.24,3.58),(714,636,299,4.57,6.89)]))
shot(21,'从引用回到课堂',2,
     cut(5.7,2.85,5.55,[(0,645,388,826),(1.56,641,343,979),(3.84,648,397,806),(5.7,650,410,765)],
         [(956,635,51,2.79,5.72)],[(791,619,5.35)]))
shot(22,'回到对应的板书',2,
     cut(6.1,8.3,13.2,[(0,217,352,984),(2.88,241,354,880),(6.1,261,357,712)]))
shot(23,'停下来自己讲一遍',2,
     cut(7,0,7,[(0,58,68,1720),(2.33,104,94,1564),(4.75,208,351,1446),(6.98,257,365,1379)]))
shot(24,'看懂四轮复习排期',3,
     cut(2.4,0,.97,[(0,267,22,1512),(2.4,312,103,1342)]),
     cut(8,.97,2.7,[(2.4,256,19,879),(4.05,261,29,720),(7.98,268,42,601)],
         [(362,130,37,2.64,3.94),(411,130,36,3.78,5.1),(460,130,36,4.98,6.28),(511,130,46,6.11,8)]))
shot(25,'第一轮的三项任务',3,
     cut(4.82,0,1.03,[(0,6,8,897),(2.09,6,11,742),(4.82,9,18,663)],
         [(59,185,99,.85,2.38),(225,185,93,2.2,3.59),(370,185,102,3.46,4.87)]),
     cut(7,1.03,1.6,[(4.82,260,99,1199),(7,317,136,1103)]))
shot(26,'读费曼追问记录',3,
     cut(6.4,1.6,3.4,[(0,317,136,1103),(2.7,358,194,1031),(4.41,382,211,934),(6.4,390,239,919)],
         [(490,349,428,1.97,4.08),(429,385,372,4.15,6.46)]))
shot(27,'讲不清时可以跳过',3,
     cut(7,3.4,5.3,[(0,390,239,919),(2.41,346,229,1300),(4.32,931,328,766),(6.96,1092,398,624)],
         [(1372,558,138,4.09,5.74),(1372,591,67,5.56,7.02)]))
shot(28,'留下待复习的知识点',3,
     cut(6.6,5.3,7.4,[(0,318,385,1330),(2.71,325,496,1074),(4.33,367,546,962),(6.6,389,600,912)],
         [(433,684,75,.83,2.55),(436,747,257,3.77,6.48)]))
shot(29,'对照打卡与缺卡记录',3,
     cut(4.45,.8,2.36,[(0,556,157,1096),(2.57,648,201,894),(4.45,664,265,779)]),
     cut(7,2.36,3.4,[(4.45,583,303,1047),(6.1,643,568,869),(7,683,601,813)],
         [(935,884,181,6.01,7.07)]))
shot(30,'看今日任务和第四轮',3,
     cut(2.55,3.4,5.91,[(0,568,359,1083),(2.55,657,378,914)]),
     cut(5.07,5.91,8.32,[(2.55,648,526,1262),(4.16,945,653,963),(5.07,995,674,912)],
         [(1635,1060,111,3.65,5.13)]),
     cut(8,8.32,11.4,[(5.07,252,9,878),(7.94,265,49,604)],
         [(510,129,47,5.95,8.1)]))
shot(31,'查看本地数据目录',4,
     cut(2.02,1.7,2.58,[(0,252,37,723),(2.02,274,87,603)],clicks=[(624,220,1.69)]),
     cut(4.36,2.83,5.1,[(2.02,274,87,603),(4.36,256,131,1007)],
         [(298,390,85,3.12,4.39)]),
     cut(7.1,5.1,8.8,[(4.36,820,157,1096),(5.9,1206,233,704),(7.1,1298,251,613)],
         [(1711,406,189,5.3,7.18)],masks=((1579,373,1608,400),)))
shot(32,'打开课程文件夹',4,
     cut(3.35,8.3,10,[(0,277,530,1042),(1.63,287,530,921),(3.35,302,531,792)],
         [(590,689,99,1.5,2.97)],[(641,671,3)]),
     cut(7,11.8,13.9,[(3.35,270,100,929),(5.42,276,102,846),(7,281,110,761)],
         [(328,189,70,4.86,6.61)],[(352,175,6.65)]))
shot(33,'打开本地课件与笔记',4,
     cut(6.4,14.3,16.9,[(0,277,139,926),(2.53,278,209,789),(4.31,280,225,754),(6.4,286,205,666)],
         [(325,463,123,1.03,3.65),(325,384,150,3.59,6.5)]))
shot(34,'再读保存下来的笔记',4,
     cut(1.39,63.65,65.3,[(0,372,267,867),(1.39,365,283,793)],[(423,500,190,.01,1.43)]),
     cut(6,18.12,19.09,[(1.39,331,277,1156),(3.51,352,343,1106),(5.99,361,550,1078)],
         [(390,392,367,1.69,3.16),(388,637,62,3.97,5.79)],file=1))

shot(35,'网页课程的进度和字幕',0,
     cut(1.81,17.16,18.98,[(0,1712,464,501),(1.81,1721,475,471)]),
     cut(4.42,19.12,21.71,[(1.81,472,335,1048),(3.18,548,335,805),(4.42,594,335,719)],
         [(623,370,99,2.09,3.37),(737,370,121,3.22,4.45)]),
     cut(7,21.71,24,[(4.42,623,455,1025),(5.53,810,505,836),(7,1087,613,559)],
         [(1163,782,87,5.56,7.12),(1495,782,105,5.8,7.14)]))
shot(36,'核对课件采集状态',0,
     cut(1.63,25.17,26.34,[(0,1712,464,498),(1.63,1720,470,486)]),
     cut(3.16,27.81,28.89,[(1.63,1713,536,774),(3.16,1728,544,732)]),
     cut(7,28.9,31,[(3.16,495,335,1025),(4.88,588,335,811),(7,618,335,661)],
         [(628,370,87,3.53,4.96),(866,370,82,4.77,7.09)]))
shot(37,'试问课堂之外的问题',2,
     cut(1.61,.15,2.24,[(0,777,226,1137),(1.61,858,270,984)]),
     cut(6.09,2.44,6,[(1.61,779,566,1138),(3.21,788,607,1049),(4.93,787,646,901),(6.09,777,578,1142)],
         [(1189,857,305,2.01,3.39),(817,926,391,4.2,5.65)]),
     cut(7,6.24,6.5,[(6.09,943,101,972),(7,1035,109,878)]))
shot(38,'区分课堂资料与通用知识',2,
     cut(6,12.14,18.1,[(0,821,184,1098),(1.57,866,247,1034),(3.64,887,256,959),(6,892,257,885)],
         [(925,342,208,1.75,5.84)]))
shot(39,'逐条核对字幕来源',2,
     cut(8,18.1,26.1,[(0,892,257,885),(2.08,875,246,1034),(4.18,899,365,743),(5.04,906,373,737),(7.84,1219,359,680)],
         [(986,532,148,2.81,5.11),(1464,532,142,5.66,8.15)]))
shot(40,'断网后再提问',2,
     cut(4.47,5.98,8.73,[(0,488,506,1245),(1.33,492,558,1188),(3.21,516,642,974),(4.47,521,568,1159)],
         clicks=[(1604,990,4.12)]),
     cut(5.84,8.94,9.1,[(4.47,735,477,956),(5.84,873,512,784)]),
     cut(8,15,17,[(5.84,511,410,1163),(8,547,486,1088)],
         [(589,729,231,6.41,8.02)]))
shot(41,'本机识别与联网提问',2,
     cut(7,17,24,[(0,547,486,1088),(2.38,515,526,1170),(3.76,524,560,1143),(5.62,534,530,968),(7,542,535,765)],
         [(585,729,116,4.84,7.06),(885,729,205,5.88,7.1)]))
shot(42,'从引用回到这一步',2,
     cut(3.62,0,3.44,[(0,761,397,1338),(1.4,791,512,1252),(3.62,992,600,950)],
         [(1301,864,299,1.83,3.65)],[(1391,842,3.27)]),
     cut(7.4,6.1,9.5,[(3.62,183,456,1426),(5.76,209,476,1286),(7.38,221,478,1212)]))


CREDIT='"At The End Of All Things" by Scott Buckley - released under CC-BY 4.0. www.scottbuckley.com.au'
CHAPTERS=[(1,'课程识别与授权'),(3,'采集链路与字幕'),(5,'回看课程与生成课件'),
          (10,'课程库与知识点笔记'),(17,'提问与核对来源'),(21,'从引用回到课堂'),
          (24,'四轮复习与费曼追问'),(31,'本地数据与导出'),(35,'网页、资料和网络边界'),(42,'回到板书')]
AUDIO=WORK/'mix.f32'

def soundtrack():
    from scipy.ndimage import gaussian_filter1d, maximum_filter1d
    from scipy.signal import resample_poly
    # Each utterance keeps its original samples and pauses. Distribute the free
    # space between the incoming operation and the viewer's time to read it.
    voice=np.zeros(N*400,np.float32)
    for r in ROWS:
        with wave.open(str(ROOT/r['voiceFile']),'rb') as f:
            assert (f.getnchannels(),f.getframerate(),f.getsampwidth())==(1,24000,2)
            samples=np.frombuffer(f.readframes(f.getnframes()),'<i2').astype('f')/32768
        start=round(24000*r['inSec'])
        free=round(24000*r['shotDur'])-len(samples)
        assert free>=0
        pos=start+round(free*.4)
        voice[pos:pos+len(samples)]=samples
    song=next((ROOT/'release/video/music').glob('S1*AtTheEndOfAllThings.mp3'))
    seconds=N/60
    decoded=subprocess.check_output(s.FF+['-v','error','-ss','8','-i',str(song),
        '-t',str(seconds),'-vn','-af','highpass=f=65,equalizer=f=205:t=q:w=1.05:g=-5.5',
        '-ar','48000','-ac','2','-f','f32le','pipe:1'])
    bg=np.frombuffer(decoded,'<f4').reshape(-1,2).copy()
    assert len(bg)==N*800,len(bg)
    del decoded
    # Automate the bed on a 10 ms clock, with look-ahead and slow releases.
    def levels(x):
        return 10*np.log10(1e-11+np.mean(x*x,axis=1))
    music_db=levels(bg.reshape(-1,960))
    speech_db=levels(voice.reshape(-1,240))
    gate=maximum_filter1d(np.clip((speech_db+49)/17,0,1),37)
    duck=gaussian_filter1d(gate,13)
    # Aim for -31 dBFS in breathing room and about -36 dBFS underneath speech.
    gain=-31-np.clip(gaussian_filter1d(music_db,235),-32,-15)-duck*5
    smoothed=np.interp(np.arange(len(bg))/480,np.arange(len(gain)),gain)
    bg*=(10**(smoothed/20)).astype('f')[:,None]
    del smoothed
    lead=round(.49*48000)
    tail=round(2.68*48000)
    bg[:lead]*=np.linspace(0,1,lead)[:,None]
    bg[-tail:]*=np.linspace(1,0,tail)[:,None]**.76
    vocal=resample_poly(voice,2,1)*10**(10.8/20)
    bg+=vocal[:,None]
    bg.astype('<f4').tofile(AUDIO)
    print('audio',len(bg),float(np.abs(vocal).max()),float(np.abs(bg).max()),flush=True)

def manifest():
    concat=WORK/'timeline.ffconcat'
    chapters=WORK/'chapters.txt'
    items=['ffconcat version 1.0']
    for r in ROWS:
        clip=WORK/('s%02d.mp4'%r['shot'])
        assert clip.is_file(),clip
        items.extend(["file '"+clip.name+"'",'duration %.6f'%r['shotDur']])
    concat.write_text('\n'.join(items)+'\n',encoding='utf-8')
    meta=[';FFMETADATA1','title=同砚 · 学习流程演示','comment='+CREDIT+' | Excerpt, EQ, fades and voice mix | https://creativecommons.org/licenses/by/4.0/']
    for k,(num,name) in enumerate(CHAPTERS):
        a=ROWS[num-1]['inSec']
        b=ROWS[CHAPTERS[k+1][0]-1]['inSec'] if k+1<len(CHAPTERS) else N/60
        meta+=['[CHAPTER]','TIMEBASE=1/1000',f'START={round(a*1000)}',f'END={round(b*1000)}','title='+name]
    chapters.write_text('\n'.join(meta)+'\n',encoding='utf-8')
    return concat,chapters

def finish():
    concat,chapters=manifest()
    preview=WORK/'master.tmp.mp4'
    gain=2.09
    ceiling=.739
    for trial in range(5):
        filt=f'volume={gain:.3f}dB,alimiter=limit={ceiling:.4f}:level=false:attack=5:release=90:latency=1'
        s.run(['-f','concat','-safe','0','-i',str(concat),'-f','f32le','-ar','48000','-ac','2','-i',str(AUDIO),
               '-f','ffmetadata','-i',str(chapters),'-map','0:v:0','-map','1:a:0','-map_metadata','2','-map_chapters','2',
               '-c:v','copy','-af',filt,'-c:a','aac','-b:a','224k','-ar','48000','-metadata:s:a:0','language=zho',
               '-movflags','+faststart','-video_track_timescale','60000','-t',str(N/60),str(preview)])
        loud,tp,quiet=s.assess(preview)
        print('master',trial, 'gain',gain,'ceil',ceiling,'I',loud,'TP',tp,'silences',quiet,flush=True)
        if abs(loud+14)<=.15 and tp<=-1.55 and quiet==0:
            break
        if tp> -1.55: ceiling*=10**((-1.78-tp)/20)
        gain+=-14-loud
    assert abs(loud+14)<=.5 and tp<=-1.5 and not quiet
    preview.replace(MOVIE)
    print(MOVIE, MOVIE.stat().st_size,flush=True)

def verify():
    specs=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_chapters','-show_format','-of','json',str(MOVIE)],encoding='utf8'))
    v,a=specs['streams'][:2]
    assert v['codec_name']=='h264' and str(v['profile']) in ['High','100'] and int(v['nb_frames'])==N
    assert (v['width'],v['height'],v['pix_fmt'],v['avg_frame_rate'])==(1920,1080,'yuv420p','60/1')
    assert a['codec_name']=='aac' and int(a['sample_rate'])==48000 and 192000<=int(a['bit_rate'])<=256000
    assert len(specs['chapters'])==len(CHAPTERS)
    assert abs(float(a['duration'])-float(v['duration']))<.02 and float(v['duration'])==N/60
    with MOVIE.open('rb') as src:
        start=src.read(2500000)
        assert 0<start.index(b'moov')<start.index(b'mdat')
    cap=cv2.VideoCapture(str(MOVIE))
    anchors=[0]
    events=np.zeros(N,dtype=np.int32)
    
    ref=None
    prev=None
    same=0
    max_same=0
    max_at=0
    i=0
    for i in range(N):
        ok,im=cap.read()
        assert ok,i
        focus=im[s.Y:s.Y+s.PH,s.X:s.X+s.PW]
        small=cv2.cvtColor(cv2.resize(focus,(568,248),interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2GRAY)
        if ref is None: ref=small
        if np.count_nonzero(cv2.absdiff(ref,small)>=15)>=.02*small.size:
            anchors.append(i)
            ref=small
            events[i]=1
        if prev is not None and cv2.absdiff(prev,small).max()<=2:
            same+=1
            if same>max_same:
                max_same=same
                max_at=i
        else:
            same=0
        prev=small
        if i in (0,N//2,N-1) or i%3600==0:
            print('decoded',i,'mean',round(float(small.mean()),3),'std',round(float(small.std()),3),flush=True)
    assert not cap.read()[0]
    cap.release()
    gaps=np.diff(anchors+[N])
    counts=np.cumsum(events)
    windows=counts[359:]-counts[:-359]
    assert len(windows)==N-359
    report={'frames':N,'seconds':N/60,'size':MOVIE.stat().st_size,'checked_windows':len(windows),
            'windows_without_change':int(np.count_nonzero(windows==0)),'min_events':int(windows.min()),
            'longest_change_gap_sec':float(gaps.max()/60),'gap_start_sec':anchors[int(gaps.argmax())]/60,
            'longest_identical_sec':max_same/60,'ends_at':max_at/60,'I_TP_silence':s.assess(MOVIE)}
    (WORK/'qc_full.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    print(report,flush=True)
    assert windows.min()>0 and gaps.max()<360
    loud,peak,quiet=report['I_TP_silence']
    assert abs(loud+14)<=.5 and peak<=-1.5 and quiet==0


if __name__ == '__main__':
    if sys.argv[1]=='render':
        render_range([int(k) for k in sys.argv[2:]] or list(PLAN))
    elif sys.argv[1]=='mix':
        soundtrack()
        finish()
    elif sys.argv[1]=='finish':
        finish()
    elif sys.argv[1]=='qc':
        verify()

