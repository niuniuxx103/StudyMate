# -*- coding: utf-8 -*-
"""Kokoro-82M-v1.1-zh 配音封装：离线、CPU、中英混读。"""
import os
import re
import time
import torch
import soundfile as sf

MODEL_DIR = r'D:\伴学\tools\tts\models\Kokoro-82M-v1.1-zh'
REPO_ID = 'hexgrad/Kokoro-82M-v1.1-zh'
SR = 24000

# 字母读法（中文习惯）
LETTER = {
    'A': '诶', 'B': '必', 'C': '西', 'D': '迪', 'E': '衣', 'F': '艾弗',
    'G': '吉', 'H': '艾尺', 'I': '爱', 'J': '杰', 'K': '开', 'L': '艾勒',
    'M': '艾姆', 'N': '恩', 'O': '欧', 'P': '批', 'Q': '扣', 'R': '啊',
    'S': '艾斯', 'T': '提', 'U': '优', 'V': '维', 'W': '达不溜', 'X': '艾克斯',
    'Y': '歪', 'Z': '贼德',
}

# 常用词表（长词优先匹配）
WORDS = [
    ('studymate', '斯达迪美特'),
    ('deepseek', '迪普西克'),
    ('pptx', '批批提艾克斯'),
    ('docx', '道克斯'),
    ('excel', '埃克塞尔'),
    ('windows', '温豆斯'),
    ('wps', '达不溜批艾斯'),
    ('ppt', '批批提'),
    ('pdf', '批迪艾弗'),
    ('bfs', '必艾弗艾斯'),
    ('dfs', '迪艾弗艾斯'),
    ('api', '诶批艾'),
    ('ai', '诶艾'),
    ('edge', '艾吉'),
    ('word', '沃德'),
    ('app', '诶批批'),
    ('ui', '优艾'),
    ('cpu', '西批优'),
    ('gpu', '吉批优'),
    ('bug', '八哥'),
]
WORDS.sort(key=lambda x: -len(x[0]))

_model = None
_pipe = None


def load(device='cpu'):
    global _model, _pipe
    if _pipe is None:
        from kokoro import KModel, KPipeline
        _model = KModel(repo_id=REPO_ID,
                        config=os.path.join(MODEL_DIR, 'config.json'),
                        model=os.path.join(MODEL_DIR, 'kokoro-v1_1-zh.pth')).to(device).eval()
        _pipe = KPipeline(lang_code='z', repo_id=REPO_ID, model=_model)
    return _pipe


def normalize(text):
    """英文词 -> 中文读音；去掉模型读不了的符号。"""
    t = text
    for k, v in WORDS:
        t = re.sub(k, v, t, flags=re.IGNORECASE)
    t = re.sub(r'[A-Za-z]+', lambda m: ''.join(LETTER.get(c.upper(), '') for c in m.group()), t)
    # 模型对 = + & % 等处理差，换成词
    t = t.replace('=', '等于').replace('+', '加').replace('%', '百分之').replace('&', '和')
    t = re.sub(r'[\\/|_*#@$^~{}<>\[\]]', '，', t)
    return t


def speak(text, voice='zm_010', speed=1.0, out=None, gap=0.22):
    """合成一句，返回 (path, duration)。"""
    pipe = load()
    vpath = os.path.join(MODEL_DIR, 'voices', voice + '.pt')
    t = normalize(text)
    chunks = []
    for _, _, audio in pipe(t, voice=vpath, speed=speed):
        if audio is not None:
            chunks.append(audio)
    if not chunks:
        return None, 0.0
    wav = torch.cat(chunks)
    dur = len(wav) / SR
    if out:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        # 尾部留一点静音，避免剪辑时被切掉字尾
        pad = torch.zeros(int(SR * gap))
        sf.write(out, torch.cat([wav, pad]).numpy(), SR)
    return out, dur


if __name__ == '__main__':
    load()
    cases = [
        'StudyMate 会在 B 站视频旁边打开，你问什么它答什么。',
        '这一页为什么用双向广搜？因为 BFS 的分支太多。',
        '生成的三份 docx 和一个 pptx 都落在同一个文件夹里。',
        '四十六个镜头，每个镜头三到八秒。',
    ]
    for c in cases:
        p, d = speak(c, 'zm_010', 1.0, r'D:\伴学\tools\tts\out\_norm_%d.wav' % cases.index(c))
        print(f'{d:5.2f}s  {normalize(c)}')