# -*- coding: utf-8 -*-
"""按豆包重配音重排流程片时长表。画面动作时间点不动，只把配音变长的镜头拉够。
以帧为最小单位累加，保证 sum(帧数) 与 N 严格一致。"""
import json
import wave
from pathlib import Path

OUT = Path(r'D:\伴学\release\video\out\flow6')
TBL = OUT / '时长表.json'
OLD = OUT / '时长表-旧配音.json'
VOICE = Path(r'D:\伴学\release\video\audio\vo42_doubao_trim')
REL = 'release/video/audio/vo42_doubao_trim'
REST = 0.35
FPS = 60

rows = json.loads(OLD.read_text(encoding='utf-8-sig'))
f = 0
report = []
for r in rows:
    k = f"{r['shot']:02d}"
    with wave.open(str(VOICE / f'VO_{k}.wav')) as w:
        sec = w.getnframes() / w.getframerate()
    dur = max(r['shotDur'], sec + REST)
    nf = round(dur * FPS)
    r['voiceFile'] = f'{REL}/VO_{k}.wav'
    r['voiceSec'] = round(sec, 3)
    r['wavSec'] = round(sec, 3)
    r['shotDur'] = round(nf / FPS, 6)
    r['gap'] = round(nf / FPS - sec, 3)
    r['inSec'] = round(f / FPS, 6)
    f += nf
    r['outSec'] = round(f / FPS, 6)
    if r.get('secondActionSec'):
        assert r['secondActionSec'] < nf / FPS, (k, r['secondActionSec'], nf / FPS)
    report.append((k, round(nf / FPS - rows[rows.index(r)]['shotDur'], 2)))

# 总帧数取 6 的倍数：48k 下每帧 800 采样，音频电平窗 960 采样，必须能整除
if f % 6:
    add = 6 - f % 6
    rows[-1]['shotDur'] = round((rows[-1]['shotDur'] * FPS + add) / FPS, 6)
    rows[-1]['outSec'] = round(rows[-1]['shotDur'] + rows[-1]['inSec'], 6)
    f += add

TBL.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding='utf-8')
t = f / FPS
print(f'总长 {t:.2f} 秒 = {int(t//60)}:{t%60:04.1f}  帧数 {f}')
print('拉长镜:', [(k, d) for k, d in report if d > 0.01])