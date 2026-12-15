"""Render the three isolated horizontal study-flow excerpts from the supplied video and voice files."""
import json
import math
import pathlib
import subprocess
import sys
import wave

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / 'release/video/交付-流程片素材包'
SUP = ROOT / 'release/video/交付-补录6画面/原始take'
OUT = ROOT / 'release/video/out/flow6'
WORK, SAMPLE = OUT/'work', OUT/'sample'
ORIG = ROOT/'tools/tts/out/vo42'
W, H, FPS = 1920, 1080, 60
X, Y, PW, PH, BASE = 108, 140, 1704, 744, 970
PAPER, INK, COPPER = '#F2EDE3', '#14161A', '#B4713B'
ACCENT = tuple(bytes.fromhex(COPPER[1:])[::-1])
FF = ['ffmpeg','-nostdin','-hide_banner','-nostats','-y']
cv2.setNumThreads(4)

# Source times are local to the original recordings. Remove only silence around the voices.
SHOTS = {
 1: (SRC/'片段/屏幕录制 2026-12-14 171654.mp4', '01-课程授权', '课程识别与授权', 0, 300,
     '我刚打开算法课，同砚就认出了正在播放的课程。', [(0.12,5.12)]),
 21: (SUP/'N1-点时间码.mp4', '21-引用回跳', '从引用回到课堂', 2, 285,
      '我把鼠标移到这条引用上，直接点它的时间码。', [(0.10,4.85)]),
 33: (SRC/'原始take/G4b-知识点表-1080p60.mp4', '33-本地文件夹', '打开本地课件与笔记', 4, 300,
      '在这里，我能找到已经导出的课件合集和这节课的笔记。', [(0.205,1.745),(1.925,3.255),(3.395,5.525)])
}

def font(size, weight, serif=False):
    f = ImageFont.truetype('C:/Windows/Fonts/Noto'+('Serif' if serif else 'Sans')+'SC-VF.ttf', size)
    f.set_variation_by_axes([weight])
    return f

def page(key):
    src, stem, title, stage, frames, subtitle, intervals = SHOTS[key]
    im = Image.new('RGB',(W,H),PAPER)
    pen = ImageDraw.Draw(im)
    pen.text((X-1,96),'同砚',font=font(50,800,True),fill=INK,anchor='ls')
    pen.line([(238,56),(238,98)],fill=COPPER,width=3)
    pen.text((270,92),title,font=font(38,650),fill=INK,anchor='ls')
    for i,name in enumerate(('听课','资料','提问','复习','导出')):
        cx=W-X-29-(4-i)*114
        pen.text((cx,90),name,font=font(28,700 if i==stage else 400),anchor='ms',fill=INK)
        if i==stage:
            pen.rectangle((cx-28,104,cx+28,107),fill=COPPER)
    f=font(32,550)
    bounds=pen.textbbox((960,BASE),subtitle,font=f,anchor='ms')
    pen.text((960,BASE),subtitle,font=f,anchor='ms',fill=INK)
    print(key,'subtitle',bounds, 'baseline',BASE,'margin',bounds[0],W-bounds[2],flush=True)
    assert min(bounds[0],W-bounds[2])>=96 and H-BASE>=87
    return cv2.cvtColor(np.asarray(im),cv2.COLOR_RGB2BGR)

def mix(a,b,u):
    return a+(b-a)*u

def ease(t,a,b):
    v=np.clip((t-a)/(b-a),0,1)
    return v*v*(3-2*v)

class Frames:
    def __init__(self,path):
        self.cap=cv2.VideoCapture(str(path))
        if not self.cap.isOpened():
            raise RuntimeError(path)
        self.fps=self.cap.get(cv2.CAP_PROP_FPS)
        self.idx=-1

    def get(self,t):
        n=int(t*self.fps+0.00001)
        if n==self.idx:
            return self.last.copy()
        if n-self.idx>30 or n<self.idx:
            self.cap.set(cv2.CAP_PROP_POS_FRAMES,n)
            self.idx=n-1
        while self.idx<n:
            ok,self.last=self.cap.read()
            if not ok:
                raise RuntimeError(str(t))
            self.idx+=1
        return self.last.copy()

def privacy(im,x1,y1,x2,y2):
    # Remove the instructor's byline without changing the course title or status.
    im[y1:y2,x1:x2] = cv2.resize(im[y1-3:y1,x1:x2],(x2-x1,y2-y1),interpolation=cv2.INTER_LINEAR)

def crop(im,x,y,w):
    s=PW/w
    assert x>=0 and y>=0 and x+w<=im.shape[1] and y+PH/s<=im.shape[0]
    mat=np.array([[s,0,-s*x],[0,s,-s*y]])
    out=cv2.warpAffine(im,mat,(PW,PH),flags=cv2.INTER_CUBIC,borderMode=cv2.BORDER_REPLICATE)
    return out,lambda a,b:(round((a-x)*s),round((b-y)*s))

def pulse(im,pt,t,beat):
    phase=(t-beat)/0.35
    if 0<phase<1:
        base=im.copy()
        cv2.circle(base,pt,round(12+38*phase),ACCENT,4,cv2.LINE_AA)
        cv2.addWeighted(base,math.sin(math.pi*phase)**.6,im,1-math.sin(math.pi*phase)**.6,0,im)

def mark(im,xy,point,w,t,start,stop):
    alpha=ease(t,start,start+.21)*(1-ease(t,stop-.18,stop))
    if alpha<=0: return
    tmp=im.copy()
    x,y=point
    cv2.line(tmp,xy(x,y),xy(x+w*ease(t,start,start+.38),y),ACCENT,4,cv2.LINE_AA)
    cv2.addWeighted(tmp,float(alpha),im,1-float(alpha),0,im)

def window(key,t,stream):
    if key==1:
        if t<3.3:
            # A short establishing move on the detected course precedes the actual popup.
            sec=np.interp(t,[0,.90,1.20,2.55,3.3],[12.24,12.31,12.54,13.11,13.71])
            frame=stream.get(sec)
            privacy(frame,389,408,760,444)
            z=ease(t,0,.94)
            u=ease(t,1.05,2.65)
            w=mix(1294-10*z,1160,u)
            piece,p=crop(frame,1656-w,177-2*z-16*u,w)
            if t>1.15:
                start=p(918,185)[0]
                weight=ease(t,1.15,1.9)
                shade=np.clip((start-np.arange(PW))/52,0,1)*weight*.65
                piece=(piece*(1-shade[None,:,None])+shade[None,:,None]*np.array(tuple(bytes.fromhex(INK[1:])[::-1]))).astype('uint8')
            pulse(piece,p(1007,595),t,2.95)
        else:
            frame=stream.get(14.55+(t-3.3))
            privacy(frame,620,297,830,333)
            u=ease(t,3.3,5)
            piece,p=crop(frame,336+11*u,182+3*u,1316-19*u)
            mark(piece,p,(1381,283),120,t,3.52,5.22)
    elif key==21:
        if t<3.75:
            sec=np.interp(t,[0,1.0,2.25,3.45,3.75],[2.37,3.20,4.35,5.32,5.55])
            frame=stream.get(sec)
            u=ease(t,.05,2.8)
            piece,p=crop(frame,642+4*u,331+65*u,970-160*u)
            mark(piece,p,(956,635),51,t,1.3,3.74)
            pulse(piece,p(791,619),t,3.40)
        else:
            u=ease(t,3.75,4.75)
            piece,p=crop(stream.get(10.58+t-3.75),217+4*u,358,984-14*u)
    else:
        if t<1.25:
            frame=stream.get(8.29+1.24*t)
            u=ease(t,0,1.25)
            piece,p=crop(frame,283+10*u,530+3*u,932-35*u)
            pulse(piece,p(641,671),t,.90)
        elif t<2.05:
            frame=stream.get(13.12+(t-1.25)*.95)
            piece,p=crop(frame,277,101,867)
            pulse(piece,p(352,175),t,1.70)
        else:
            sec=np.interp(t,[2.05,3.42,4.99],[14.26,15.94,16.80])
            u=ease(t,2.58,3.65)
            piece,p=crop(stream.get(sec),277+1*u,149+79*u,906-180*u)
            mark(piece,p,(325,463),123,t,2.26,3.65)
            mark(piece,p,(325,384),150,t,3.48,5.26)
    return piece

def run(args):
    r=subprocess.run(FF+args,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,encoding='utf-8',errors='replace')
    if r.returncode:
        raise RuntimeError(r.stderr[-1200:])
    return r.stderr

def sound(key):
    _,stem,_,_,n,_,intervals=SHOTS[key]
    path=WORK/(stem+'.wav')
    with wave.open(str(ORIG/f'VO_{key:02}.wav'),'rb') as s:
        sr=s.getframerate()
        assert sr==24000 and s.getnchannels()==1 and s.getsampwidth()==2
        pcm=np.frombuffer(s.readframes(s.getnframes()),'<i2')
    chunks=[]
    for a,b in intervals:
        z=pcm[round(a*sr):round(b*sr)].astype(float)
        fade=np.linspace(0,1,120)
        z[:120]*=fade
        z[-120:]*=fade[::-1]
        chunks.append(z)
    audio=np.concatenate(chunks).astype('<i2')
    assert len(audio)==n*400
    with wave.open(str(path),'wb') as s:
        s.setnchannels(1)
        s.setsampwidth(2)
        s.setframerate(sr)
        s.writeframes(audio.tobytes())
    return path

def assess(path):
    logs=run(['-i',str(path),'-vn','-af','silencedetect=n=-45dB:d=0.4,loudnorm=I=-14:TP=-1.7:LRA=9:print_format=json','-f','null','-'])
    result=json.loads(logs[logs.rindex('{'):logs.rindex('}')+1])
    return float(result['input_i']),float(result['input_tp']),logs.count('silence_start:')

def mux(key,video,audio):
    _,stem,_,_,n,_,_=SHOTS[key]
    target=SAMPLE/(stem+'.mp4')
    chain='aresample=48000,pan=stereo|c0=c0|c1=c0'
    vol=0
    for i in range(5):
        filt=chain+f',volume={vol:.3f}dB,alimiter=limit=0.759:level=false:attack=5:release=85:latency=1'
        run(['-i',str(video),'-i',str(audio),'-map','0:v','-map','1:a','-c:v','copy','-af',filt,'-c:a','aac','-b:a','224k','-ar','48000','-movflags','+faststart','-t',str(n/60),str(target)])
        lufs,peak,quiet=assess(target)
        print(stem,lufs,peak,quiet,flush=True)
        if abs(-14-lufs)<=.18 and peak<=-1.5 and quiet==0: break
        vol+=-14-lufs
    assert abs(-14-lufs)<=.5 and peak<=-1.5 and quiet==0

def build(key):
    src,stem,_,_,n,_,_=SHOTS[key]
    vid=WORK/(stem+'.mp4')
    backing=page(key)
    audio=sound(key)
    stream=Frames(src)
    args=FF+['-loglevel','error','-f','rawvideo','-pix_fmt','bgr24','-s','1920x1080','-framerate','60','-i','pipe:0','-an','-c:v','libx264','-threads','6','-profile:v','high','-crf','18','-preset','fast','-pix_fmt','yuv420p','-vf','scale=out_color_matrix=bt709','-color_primaries','bt709','-colorspace','bt709','-color_trc','bt709','-movflags','+faststart',str(vid)]
    with subprocess.Popen(args,stdin=subprocess.PIPE) as proc:
        try:
            for idx in range(n):
                backing[Y:Y+PH,X:X+PW]=window(key,idx/FPS,stream)
                proc.stdin.write(memoryview(backing))
        finally:
            proc.stdin.close()
            stream.cap.release()
        assert proc.wait()==0
    mux(key,vid,audio)

if __name__=='__main__':
    for folder in (WORK,SAMPLE):
        folder.mkdir(exist_ok=True,parents=True)
    for k in (list(map(int,sys.argv[1:])) or SHOTS):
        build(k)

