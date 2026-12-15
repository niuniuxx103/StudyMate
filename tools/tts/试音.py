# -*- coding: utf-8 -*-
import os, sys, time
import torch

M = r'D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh'
sys.path.insert(0, os.path.dirname(M))

from kokoro import KModel, KPipeline

t0 = time.time()
kmodel = KModel(
    repo_id='hexgrad/Kokoro-82M-v1.1-zh',
    config=os.path.join(M, 'config.json'),
    model=os.path.join(M, 'kokoro-v1_1-zh.pth'),
).eval()
print('model loaded %.1fs' % (time.time() - t0))

pipe = KPipeline(lang_code='z', repo_id='hexgrad/Kokoro-82M-v1.1-zh', model=kmodel)
print('pipeline ok, g2p =', type(pipe.g2p).__name__)

text = '这一页讲的是双向广搜，为什么不用单向 BFS？因为搜索树太宽。'
voice = os.path.join(M, 'voices', 'zf_001.pt')

t1 = time.time()
chunks = []
for gs, ps, audio in pipe(text, voice=voice, speed=1.0):
    print('  chunk:', ps[:60], 'samples=', None if audio is None else audio.shape)
    if audio is not None:
        chunks.append(audio)
print('synth %.2fs' % (time.time() - t1))

if chunks:
    import soundfile as sf
    wav = torch.cat(chunks).numpy()
    out = r'D:\伴学\tools\tts\out\_probe.wav'
    os.makedirs(os.path.dirname(out), exist_ok=True)
    sf.write(out, wav, 24000)
    print('wrote', out, '%.2fs audio' % (len(wav) / 24000))