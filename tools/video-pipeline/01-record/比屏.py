# -*- coding: utf-8 -*-
from PIL import Image, ImageChops
import numpy as np

WS = r'C:\Users\hp\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace'
g = Image.open(WS + r'\s_clean.png').convert('RGB')       # gdigrab 1920x1080
n = Image.open(WS + r'\s_net.png').convert('RGB')         # .NET 2560x1600
crop = n.crop((30, 143, 30 + 2440, 143 + 1373)).resize((1920, 1080), Image.LANCZOS)
crop.save(r'D:\伴学\_qc\net_scaled.png')

a = np.asarray(g).astype(int)
b = np.asarray(crop).astype(int)
d = np.abs(a - b).sum(axis=2)
print('max diff', d.max(), 'mean', round(d.mean(), 2))

ys, xs = np.where(d > 90)
if len(xs):
    print('diff bbox x', xs.min(), xs.max(), 'y', ys.min(), ys.max(), 'px', len(xs))
    # 大块区域聚类：按行分布粗看
    import collections
    band = collections.Counter((y // 40) * 40 for y in ys)
    for k, v in sorted(band.items(), key=lambda kv: -kv[1])[:8]:
        print(f'  band y={k} count={v}')
# 并排 + 差异图
side = Image.new('RGB', (1920, 1080 * 2 + 20), (0, 0, 0))
side.paste(g, (0, 0))
side.paste(crop, (0, 1100))
side.save(r'D:\伴学\_qc\g_vs_net.png')
print('saved compare')