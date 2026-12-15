# -*- coding: utf-8 -*-
"""批量试音：同一句话用多个音色合成，输出到 out/试音/"""
import os, sys, time, json
import torch, soundfile as sf
from kokoro import KModel, KPipeline

M = r'D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh'
OUT = r'D:\伴学\tools\tts\out\试音'
os.makedirs(OUT, exist_ok=True)

TEXT = '这一页为什么用双向广搜？因为单向搜索的分支太多，广度撑不住。'

kmodel = KModel(repo_id='hexgrad/Kokoro-82M-v1.1-zh',
                config=os.path.join(M, 'config.json'),
                model=os.path.join(M, 'kokoro-v1_1-zh.pth')).eval()
pipe = KPipeline(lang_code='z', repo_id='hexgrad/Kokoro-82M-v1.1-zh', model=kmodel)

cands = sys.argv[1:] if len(sys.argv) > 1 else ['zm_009', 'zm_010', 'zm_012', 'zm_013', 'zm_020', 'zm_030', 'zm_037', 'zm_050', 'zm_056', 'zm_064', 'zm_080', 'zm_096']

report = []
for v in cands:
    vp = os.path.join(M, 'voices', v + '.pt')
    if not os.path.exists(vp):
        continue
    t = time.time()
    chunks = [a for _, _, a in pipe(TEXT, voice=vp, speed=1.0) if a is not None]
    if not chunks:
        continue
    wav = torch.cat(chunks).numpy()
    p = os.path.join(OUT, v + '.wav')
    sf.write(p, wav, 24000)
    dur = len(wav) / 24000
    report.append({'voice': v, 'dur': round(dur, 2), 'gen': round(time.time() - t, 2)})
    print(f'{v}  {dur:.2f}s  gen {time.time()-t:.2f}s')

json.dump(report, open(os.path.join(OUT, 'report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)