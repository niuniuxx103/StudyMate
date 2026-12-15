# -*- coding: utf-8 -*-
import os
import espeakng_loader
os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
os.environ['PHONEMIZER_ESPEAK_PATH'] = r'D:\tts_data'
os.environ['ESPEAK_DATA_PATH'] = r'D:\tts_data\espeak-ng-data'

import torch, soundfile as sf
from kokoro import KModel, KPipeline
from misaki import en, espeak

M = r'D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh'
OUT = r'D:\伴学\tools\tts\out'

en_g2p = en.G2P(trf=False, british=False, fallback=espeak.EspeakFallback(british=False), unk='')
print('en g2p ok')

kmodel = KModel(repo_id='hexgrad/Kokoro-82M-v1.1-zh',
                config=os.path.join(M, 'config.json'),
                model=os.path.join(M, 'kokoro-v1_1-zh.pth')).eval()

pipe = KPipeline(lang_code='z', repo_id='hexgrad/Kokoro-82M-v1.1-zh', model=kmodel,
                 en_callable=lambda t: en_g2p(t)[0])

tests = {
    'en1': 'StudyMate 会在 B 站视频旁边打开，你问什么它答什么。',
    'en2': '这一页为什么用双向广搜？因为 BFS 的分支太多。',
    'num1': '四十六个镜头，每个镜头三到八秒，总长五分钟左右。',
}
voice = os.path.join(M, 'voices', 'zm_010.pt')
for k, t in tests.items():
    chunks, ps_last = [], ''
    for _, ps, a in pipe(t, voice=voice, speed=1.0):
        ps_last = ps
        if a is not None:
            chunks.append(a)
    print(f'--- {k}: {t}')
    print('    phonemes:', ps_last[:110])
    if chunks:
        wav = torch.cat(chunks).numpy()
        p = os.path.join(OUT, f'_en_{k}.wav')
        sf.write(p, wav, 24000)
        print('    %.2fs -> %s' % (len(wav) / 24000, p))