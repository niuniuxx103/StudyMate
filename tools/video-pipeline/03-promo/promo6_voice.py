"""Use tools/tts/venv/Scripts/python.exe for local synthesis."""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
VO = ROOT / 'release/video/audio/vo6'
SHOTS = [
    ('01', 6, '刚才明明听懂了，怎么轮到自己讲，就卡住了？'),
    ('02', 5, '想再听一遍，点一下同砚回答里的时间码。'),
    ('03', 5, '老师讲到这里的那一刻，你又找到了。'),
    ('04a', 7, '有时候，你甚至记得老师在白板上画的那个圈。'),
    ('04b', 7, '可想再听听他画圈时说的那句话，又该从哪里找起呢？'),
    ('04c', 6, '我们做同砚，就是想把找这句话的时间，还给你。'),
    ('05', 6, '比如这道题，老师为什么要用双向广搜？'),
    ('06', 7, '同砚先在本机查找这门课里和问题有关的知识点与字幕。'),
    ('07', 7, '你问的内容，课上讲过，同砚才会依据这门课来答。'),
    ('08', 7, '回答里的引用编号，还要经过核对，确认来源确实存在。'),
    ('09', 5, '那要是问了一件老师没讲过的事呢？'),
    ('10', 7, '找不到课堂依据，它会直接告诉你，课程资料没有覆盖这一点。'),
    ('11', 7, '这些能查回去的内容，来自上课时留下的画面和字幕。'),
    ('12', 6, '屏幕上等不到字幕，同砚还会去找平台提供的字幕。'),
    ('13', 8, '字幕够用的时候，本机语音识别就先待命，找不到字幕才接手。'),
    ('14', 7, '语音识别可以离线运行，向同砚提问仍然需要联网。'),
    ('15', 6, '可碰上这样的手写推导，少截了半页，你还看得懂吗？'),
    ('16', 9, '网页能获取进度和字幕，想把老师的板书也收下来，还得用 Windows 上的 B 站客户端。'),
    ('17', 9, '同砚会把模糊、重复、没截完整的画面先筛一遍，再整理课件。'),
    ('18', 6, '点一下生成课件，留下的页面就能组成一份 PPT。'),
    ('19', 6, '每一页都按照它在课堂上第一次出现的时间排好。'),
    ('20', 7, '每页保留整张原图，公式和手写保持原样，文字也就不能单独编辑。'),
    ('21', 5, '可文件存好了，过几天你还会打开它吗？'),
    ('22', 7, '同砚把四轮复习安排在学完后的第一、第三、第七和第十五天。'),
    ('23', 6, '只有把上一轮做完，下一轮才会排进你的计划。'),
    ('24', 7, '第一轮，先判断线索、整理导图，再试着把知识讲给同砚听。'),
    ('25', 7, '它最多追问三次，你说一句不会，追问就停下来。'),
    ('26', 8, '刚才没讲明白的知识点，同砚会替你记下来，留到下一轮再练。'),
    ('27', 8, '当天的必做任务全部完成才算打卡，漏掉的日子也能在当月补上。'),
    ('28', 6, '四轮走完，你整理过的笔记和导图依然保留着。'),
    ('29', 6, '现在，盖住解释，你能把刚才那道题讲出来了吗？'),
    ('30', 6, '同砚，陪你把听懂这件事变短。'),
]


def tighten(data,sr,key):
    # Remove only the centre of long, quiet pauses, staying clear of syllable onsets.
    import numpy as np
    pause = .09 if key.startswith('04') else .142
    loud = np.flatnonzero(abs(data)>.002)
    parts = []
    start = 0
    for gap in np.where(np.diff(loud)>sr*(pause*2+.035))[0]:
        left = loud[gap]+int(sr*pause)
        right = loud[gap+1]-int(sr*pause)
        ramp = round(sr*.006)
        data[left-ramp:left] *= np.linspace(1,0,ramp)
        data[right:right+ramp] *= np.linspace(0,1,ramp)
        parts.append(data[start:left])
        start = right
    return np.concatenate(parts+[data[start:]])


def speak():
    os.environ['HF_HUB_OFFLINE'] = '1'
    sys.path.insert(0,str(ROOT/'tools/tts'))
    import tts
    import numpy as np
    import soundfile as sf
    VO.mkdir(exist_ok=True,parents=True)
    tts.load()
    for key, seconds, line in SHOTS:
        speed = .95
        dest = VO/(key+'.wav')
        for attempt in range(2):
            tts.speak(line,voice='zm_010',speed=speed,out=str(dest),gap=0)
            data,sr = sf.read(dest)
            voiced = np.flatnonzero(abs(data)>.003)
            assert len(voiced) and sr==24000
            low = max(0,voiced[0]-int(sr*.135))
            high = min(len(data),voiced[-1]+int(sr*.19))
            data = data[low:high]
            if attempt == 0:
                # Use the first reading to set a slower pace without stretching the waveform.
                speed = max(.69,round(.95*(len(data)/sr-.32)/(seconds-.20),3))
                print('first',key,round(len(data)/sr,4),flush=True)
        data = tighten(data,sr,key)
        sf.write(dest,data,sr,subtype='PCM_16')
        print(key,seconds,round(len(data)/sr,4),speed,flush=True)


if __name__=='__main__':
    speak()
