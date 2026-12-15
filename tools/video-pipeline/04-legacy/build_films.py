# -*- coding: utf-8 -*-
import os, subprocess, json, sys

FF = r'D:\Tools\ffmpeg\bin\ffmpeg.exe'
RAW = r'D:\伴学\release\video\raw'
OUT = r'D:\伴学\release\video\out'
SHOTS = os.path.join(OUT, '_shots')
TXT = os.path.join(OUT, '_txt')
AUD = r'D:\伴学\release\video\audio'
os.makedirs(SHOTS, exist_ok=True)
os.makedirs(TXT, exist_ok=True)

FONT = "'C\\:/Windows/Fonts/msyh.ttc'"
SONG = "'C\\:/Windows/Fonts/simsun.ttc'"
DARK = '0x0E0B09'
PAPER = '0xF1ECE1'
INK = '0x1E1913'
CREAM = '0xF4EFE6'

SRC = {
 'G01': os.path.join(RAW, '2026-12-12 23-14-47.mkv'),
 'G02a': os.path.join(RAW, '2026-12-12 23-26-44.mkv'),
 'G02b': os.path.join(RAW, '2026-12-12 23-54-42.mkv'),
 'G02c': os.path.join(RAW, '2026-12-13 00-01-30.mkv'),
 'G03': os.path.join(RAW, '2026-12-13 00-30-11.mkv'),
 'G04': os.path.join(RAW, '2026-12-13 00-35-53.mkv'),
 'G05': os.path.join(RAW, '2026-12-13 00-46-06.mkv'),
 'G06': os.path.join(RAW, '2026-12-13 00-49-44.mkv'),
 'G07': os.path.join(RAW, '2026-12-13 01-06-16.mkv'),
 'G08a': os.path.join(RAW, '2026-12-13 01-15-20.mkv'),
 'G08b': os.path.join(RAW, '2026-12-13 01-17-10.mkv'),
 'G08c': os.path.join(RAW, '2026-12-13 01-19-13.mkv'),
 'G09': os.path.join(RAW, '2026-12-13 01-30-20.mkv'),
 'G11': os.path.join(RAW, '2026-12-13 02-11-20.mkv'),
 'G12': os.path.join(RAW, '2026-12-13 02-01-18.mkv'),
 'G13': os.path.join(RAW, '2026-12-13 01-36-36.mkv'),
 'G14': os.path.join(RAW, '2026-12-13 02-03-46.mkv'),
 'G14b': os.path.join(RAW, '2026-12-13 02-03-00.mkv'),
 'N04V': os.path.join(RAW, r'broll\N04_light.mp4'),
 'N06V': os.path.join(RAW, r'broll\N06_water.mp4'),
}
for k in ['N01','N02','N03','N04','N05','N06']:
    SRC[k] = os.path.join(RAW, 'broll', k + '.jpg')

CROP = {
 'app':  'crop=1680:1440:880:64',
 'browser': 'crop=2560:1440:0:80',
 'expl': 'crop=2560:1440:0:64',
 'resmon': 'crop=1265:1010:1295:530',
 'docx': 'crop=1920:1080:300:390',
 'ppt':  'crop=2126:1181:218:210',
 'input': 'crop=980:420:520:1010',
 'chat': 'crop=1180:1200:430:150',
}

_tid = [0]
def textfile(s):
    _tid[0] += 1
    p = os.path.join(TXT, 't%04d.txt' % _tid[0])
    with open(p, 'w', encoding='utf-8', newline='') as f:
        f.write(s)
    return "'" + p.replace('\\', '/').replace(':', '\\:') + "'"

def run(args, label=''):
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        print('FAIL', label)
        print(r.stderr[-3000:])
        sys.exit(1)

def drawsub(text, size=38, y='h-118', color=CREAM, fade=0.45, box=False):
    tf = textfile(text)
    b = f":box=1:boxcolor=black@0.45:boxborderw=18" if box else ":borderw=2:bordercolor=black@0.55"
    return ("drawtext=fontfile=%s:textfile=%s:fontsize=%d:fontcolor=%s:x=(w-tw)/2:y=%s"
            ":alpha='if(lt(t,%s),t/%s,1)'%s" % (FONT, tf, size, color, y, fade, fade, b))

def shot(name, src, crop, ss, dur, sub=None, subsize=38, suby='h-118', bg=DARK, zoom=False):
    out = os.path.join(SHOTS, name + '.mp4')
    z = ''
    if zoom:
        z = ",zoompan=z='1+0.03*on/(60*%s)':d=1:s=1920x1080:fps=60" % dur
    if crop == 'none':
        fg = "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080"
    else:
        fg = "%s,scale=-2:1080:flags=lanczos,setsar=1" % CROP[crop]
    vf = ("[0:v]%s[fg];color=c=%s:s=1920x1080:r=60[bgv];"
          "[bgv][fg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=60,format=yuv420p%s" % (fg, bg, z))
    if sub:
        vf += "," + drawsub(sub, size=subsize, y=suby)
    args = [FF, '-y', '-v', 'error']
    if ss > 0:
        args += ['-ss', str(ss)]
    args += ['-t', str(dur), '-i', src, '-filter_complex', vf, '-an',
             '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
             '-r', '60', '-g', '120', '-keyint_min', '60', '-sc_threshold', '0', out]
    run(args, name)

def card(name, dur, bg, lines, fades=None, colors=None, sizes=None, ys=None, fonts=None):
    """lines: list of (text) ; each faded in at fades[i]"""
    vf = "color=c=%s:s=1920x1080:r=60,format=yuv420p" % bg
    for i, t in enumerate(lines):
        tf = textfile(t)
        col = colors[i] if colors else INK
        sz = sizes[i] if sizes else 46
        y = ys[i] if ys else str(380 + i * 110)
        ft = fonts[i] if fonts else FONT
        st = fades[i] if fades else 0.8
        vf += (",drawtext=fontfile=%s:textfile=%s:fontsize=%d:fontcolor=%s:x=(w-tw)/2:y=%s"
               ":alpha='if(lt(t,%s),t/%s,1)'" % (ft, tf, sz, col, y, st, st))
    out = os.path.join(SHOTS, name + '.mp4')
    run([FF, '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=%s:s=1920x1080:r=60' % bg,
         '-filter_complex', vf, '-t', str(dur), '-an', '-c:v', 'libx264', '-preset', 'veryfast',
         '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '60', '-g', '120', out], name)

# ---------------- 流程片 ----------------
def build_flow():
    starts = {}
    t = 0.0
    seq = []
    # S0
    card('f_S0', 12, DARK, ['第 27 分钟，讲了什么？'], fades=[2.6], colors=[CREAM], sizes=[54], ys=['h/2-40'], fonts=[SONG])
    seq.append(('f_S0', 12)); t += 12
    starts['S1'] = t
    shot('f_S1a', SRC['G02c'], 'none', 0, 9)
    shot('f_S1b', SRC['G02b'], 'none', 2, 4)
    shot('f_S1c', SRC['G03'], 'input', 0.5, 6, sub='问不出口的问题')
    seq += [('f_S1a', 9), ('f_S1b', 4), ('f_S1c', 6)]; t += 19
    starts['S2'] = t
    shot('f_S2a', SRC['G01'], 'app', 0, 6, sub='无需账号')
    shot('f_S2b', SRC['G01'], 'app', 6, 8)
    shot('f_S2c', SRC['G04'], 'app', 0, 6, sub='课程不出这台机器')
    seq += [('f_S2a', 6), ('f_S2b', 8), ('f_S2c', 6)]; t += 20
    starts['S3'] = t
    shot('f_S3a', SRC['G03'], 'app', 0, 11, sub='每条结论都有时间点')
    shot('f_S3b', SRC['G03'], 'app', 11, 13)
    shot('f_S3c', SRC['G03'], 'app', 24, 10, sub='点一下就回到原片')
    seq += [('f_S3a', 11), ('f_S3b', 13), ('f_S3c', 10)]; t += 34
    starts['S4'] = t
    shot('f_S4a', SRC['G04'], 'app', 4, 10)
    shot('f_S4b', SRC['G04'], 'app', 14, 10, sub='1:12:19 · 1619 段字幕')
    shot('f_S4c', SRC['G03'], 'app', 40, 9)
    seq += [('f_S4a', 10), ('f_S4b', 10), ('f_S4c', 9)]; t += 29
    starts['S5'] = t
    shot('f_S5a', SRC['G05'], 'expl', 0, 7, sub='Word 笔记 · 逐页 PPT · 课件对齐')
    shot('f_S5b', SRC['G06'], 'docx', 0, 8)
    shot('f_S5c', SRC['G07'], 'ppt', 0, 7)
    shot('f_S5d', SRC['G06'], 'docx', 8, 6)
    seq += [('f_S5a', 7), ('f_S5b', 8), ('f_S5c', 7), ('f_S5d', 6)]; t += 28
    starts['S6'] = t
    shot('f_S6a', SRC['G08a'], 'app', 0, 4, sub='D+1 · D+3 · D+7 · D+15')
    shot('f_S6b', SRC['G08c'], 'app', 0, 10)
    shot('f_S6c', SRC['G08c'], 'app', 7.5, 7.3)
    seq += [('f_S6a', 4), ('f_S6b', 10), ('f_S6c', 7.3)]; t += 21.3
    starts['S7'] = t
    shot('f_S7a', SRC['G13'], 'expl', 0, 10, sub='课程不出本机')
    shot('f_S7b', SRC['G09'], 'app', 0, 12)
    shot('f_S7c', SRC['G09'], 'app', 26, 9, sub='联网只发生在"生成"这一步')
    shot('f_S7d', SRC['G09'], 'app', 35.5, 4.5, sub='已经生成的，照开')
    shot('f_S7e', SRC['G12'], 'resmon', 0, 6, sub='静置时 ≈ 0.1 KB/s')
    shot('f_S7f', SRC['G14'], 'browser', 0, 5, sub='MIT · v0.6.42')
    seq += [('f_S7a', 10), ('f_S7b', 12), ('f_S7c', 9), ('f_S7d', 4.5), ('f_S7e', 6), ('f_S7f', 5)]; t += 46.5
    starts['S8'] = t
    card('f_S8', 18, DARK, ['不替代老师：答案可能错，请核对时间点',
                            '不承诺全对：识别在嘈杂音频下会掉字',
                            '不做协作：一门课的资料只在这台机器',
                            '不支持 macOS：目前只有 Windows'],
         fades=[0.6, 2.2, 3.8, 5.4], colors=[CREAM]*4, sizes=[42]*4,
         ys=['330', '450', '570', '690'])
    seq.append(('f_S8', 18)); t += 18
    starts['S9'] = t
    card('f_S9', 11, PAPER, ['同砚', 'STUDY MATE', 'v0.6.42 · MIT · github.com/niuniuxx103/StudyMate'],
         fades=[0.5, 2.2, 3.6], colors=[INK, '0x6A6155', '0x6A6155'],
         sizes=[150, 40, 26], ys=['380', '600', '680'], fonts=[SONG, FONT, FONT])
    seq.append(('f_S9', 11)); t += 11
    total = t
    # concat
    lst = os.path.join(SHOTS, 'flow_list.txt')
    with open(lst, 'w', encoding='utf-8') as f:
        for n, d in seq:
            f.write("file '%s'\n" % os.path.join(SHOTS, n + '.mp4').replace('\\', '/'))
    silent = os.path.join(OUT, 'flow_silent.mp4')
    run([FF, '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', silent], 'concat flow')
    # audio
    pars = [(0.0, 13.40), (15.35, 30.25), (31.90, 54.30), (55.90, 76.45), (78.35, 94.60),
            (96.25, 113.95), (115.70, 153.05), (154.85, 168.90), (171.00, 176.90)]
    keys = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9']
    narr = os.path.join(AUD, 'narration', 'flow-full_fix.wav')
    music = os.path.join(AUD, 'bed_flow.wav')
    inputs = [FF, '-y', '-v', 'error', '-i', silent, '-i', narr, '-i', music]
    fc = []
    for i, (a, b) in enumerate(pars):
        d = b - a
        fc.append("[1:a]atrim=%s:%s,asetpts=PTS-STARTPTS,adelay=%d|%d,volume=0.88[n%d]"
                  % (a, b, int((starts[keys[i]] + 0.5) * 1000), int((starts[keys[i]] + 0.5) * 1000), i))
    fc.append("[2:a]volume=0.10,afade=t=in:st=0:d=4,afade=t=out:st=%s:d=6[m]" % (total - 7))
    mixin = ''.join('[n%d]' % i for i in range(len(pars)))
    fc.append("%s[m]amix=inputs=%d:normalize=0,alimiter=limit=0.95[a]" % (mixin, len(pars) + 1))
    out = os.path.join(OUT, 'flow.mp4')
    run(inputs + ['-filter_complex', ';'.join(fc), '-map', '0:v', '-map', '[a]',
                  '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', out], 'mux flow')
    return total, starts

# ---------------- 宣传片 ----------------
def build_promo():
    seq = []
    # Act1: 24s black with captions
    card('p_A1', 24, '0x000000', ['你听过', '你记过', '然后呢'],
         fades=[4.2, 9.2, 15.2], colors=[CREAM]*3, sizes=[44]*3, ys=['h/2-30']*3)
    seq.append(('p_A1', 24))
    # Act2 montage 54s
    mont = [
        ('p_m1', SRC['G02c'], 'none', 2, 3, '两倍速'),
        ('p_m2', SRC['G02c'], 'none', 12, 3, '找不到'),
        ('p_m3', SRC['N01'], 'none', 0, 3, '记了'),
        ('p_m4', SRC['N02'], 'none', 0, 3, '忘了'),
        ('p_m5', SRC['N05'], 'none', 0, 3, None),
        ('p_m6', SRC['G03'], 'input', 1.0, 3, '想说'),
        ('p_m7', SRC['G03'], 'chat', 2.0, 3, '算了'),
        ('p_m8', SRC['G02c'], 'none', 6, 3, None),
        ('p_m9', SRC['G04'], 'app', 2, 3, '三十一节'),
        ('p_m10', SRC['G04'], 'app', 16, 3, '一千一百六十四段'),
        ('p_m11', SRC['G04'], 'app', 26, 3, None),
        ('p_m12', SRC['G04'], 'app', 31, 3, None),
        ('p_m13', SRC['N03'], 'none', 0, 3, '学完了吗'),
        ('p_m14', SRC['N04'], 'none', 0, 3, None),
        ('p_m15', SRC['N04V'], 'none', 0, 4, None),
    ]
    acc = 0
    for n, s, c, ss, d, sub in mont:
        shot(n, s, c, ss, d, sub=sub, subsize=34)
        seq.append((n, d)); acc += d
    # black cards
    card('p_m16', 6, '0x000000', ['好像学了'], fades=[1.2], colors=[CREAM], sizes=[40], ys=['h/2-30'])
    card('p_m17', 6, '0x000000', ['又好像没有'], fades=[1.2], colors=[CREAM], sizes=[40], ys=['h/2-30'])
    seq += [('p_m16', 6), ('p_m17', 6)]; acc += 12
    print('act2 seconds', acc)
    # Act3 120s
    a3 = [
        ('p_A3a', SRC['G03'], 'app', 0, 14, '不懂的时候'),
        ('p_A3b', SRC['G03'], 'app', 10, 12, '现在问'),
        ('p_A3c', SRC['G03'], 'app', 24, 14, '它记得这一秒'),
        ('p_A3e', SRC['G04'], 'app', 0, 14, '四十五分钟'),
        ('p_A3f', SRC['G04'], 'app', 12, 13, '你要的十五秒'),
        ('p_A3g', SRC['G04'], 'app', 20, 13, '一按就到'),
        ('p_A3i', SRC['G05'], 'expl', 0, 10, '看完之后'),
        ('p_A3j', SRC['G06'], 'docx', 0, 10, '它会留下东西'),
        ('p_A3k', SRC['G07'], 'ppt', 0, 10, None),
        ('p_A3l', SRC['G08a'], 'app', 0, 10, '三十一节课，都在本机'),
    ]
    for n, s, c, ss, d, sub in a3:
        shot(n, s, c, ss, d, sub=sub, subsize=34)
        seq.append((n, d))
    # Act4 36s：屏幕 → 桌面（AI 空镜接上）
    act4_start = sum(d for _, d in seq)
    shot('p_A4', SRC['G09'], 'app', 0, 28, sub=None)
    shot('p_A4b', SRC['N06V'], 'none', 0, 8, sub=None)
    seq += [('p_A4', 28), ('p_A4b', 8)]
    # Act5 32s brand
    card('p_A5', 32, PAPER, ['砚', '同 砚', 'STUDY MATE', '本机运行 · 开源 · v0.6.42',
                             'github.com/niuniuxx103/StudyMate'],
         fades=[1.0, 9.0, 21.0, 25.0, 28.0], colors=[INK, '0x2A241C', '0x2A241C', '0x6A6155', '0x6A6155'],
         sizes=[200, 96, 32, 26, 22], ys=['150', '440', '630', '700', '752'],
         fonts=[SONG, SONG, FONT, FONT, FONT])
    seq.append(('p_A5', 32))
    total = sum(d for _, d in seq)
    lst = os.path.join(SHOTS, 'promo_list.txt')
    with open(lst, 'w', encoding='utf-8') as f:
        for n, d in seq:
            f.write("file '%s'\n" % os.path.join(SHOTS, n + '.mp4').replace('\\', '/'))
    silent = os.path.join(OUT, 'promo_silent.mp4')
    run([FF, '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', silent], 'concat promo')
    narr = os.path.join(AUD, 'narration', 'promo-line_fix.wav')
    music = os.path.join(AUD, 'bed_promo.wav')
    out = os.path.join(OUT, 'promo.mp4')
    fc = ("[1:a]adelay=%d|%d,volume=0.90[r];"
          "[2:a]adelay=20000|20000,volume=0.30,afade=t=in:st=0:d=6,afade=t=out:st=%s:d=8[m];"
          "[r][m]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]"
          % (int(act4_start * 1000), int(act4_start * 1000), total - 9))
    run([FF, '-y', '-v', 'error', '-i', silent, '-i', narr, '-i', music,
         '-filter_complex', fc, '-map', '0:v', '-map', '[a]', '-c:v', 'copy',
         '-c:a', 'aac', '-b:a', '192k', '-t', str(total), out], 'mux promo')
    return total

if __name__ == '__main__':
    what = sys.argv[1] if len(sys.argv) > 1 else 'all'
    if what in ('flow', 'all'):
        d, st = build_flow()
        print('flow total', round(d, 2), json.dumps({k: round(v, 2) for k, v in st.items()}, ensure_ascii=False))
    if what in ('promo', 'all'):
        print('promo total', round(build_promo(), 2))




