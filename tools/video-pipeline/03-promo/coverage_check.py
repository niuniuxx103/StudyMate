# -*- coding: utf-8 -*-
"""统计每条成片用了哪些素材：读取时长表与 promo6 SHOTS，和素材全集做差集。"""
import json
import os
from collections import defaultdict
from pathlib import Path

V = Path(r"D:\伴学\release\video")
ROWS = json.loads((V / r"out\flow6\时长表.json").read_text(encoding="utf-8-sig"))

used = defaultdict(float)
shots_of = defaultdict(list)
for r in ROWS:
    for src in r["sources"]:
        for a, b in src["intervals"]:
            used[src["file"]] += b - a
            shots_of[src["file"]].append(r["shot"])

print(f"flow6：{len(ROWS)} 镜，引用 {len(used)} 个素材文件\n")
tot = sum(used.values())
print(f"素材总用量 {tot:.1f} 秒（成片 306.3 秒，其余是同一素材的重复取用与卡片镜）\n")

for f, s in sorted(used.items(), key=lambda x: -x[1]):
    print(f"  {s:6.1f}s  {f.replace('release/video/', '')}")

# 素材全集
pool = []
for sub in (r"交付-流程片素材包\原始take", r"交付-流程片素材包\片段",
            r"交付-补录6画面\原始take", r"raw\broll"):
    d = V / sub
    if d.exists():
        for p in sorted(d.iterdir()):
            if p.suffix.lower() in (".mp4", ".mkv", ".mov"):
                pool.append((sub, p.name))

used_names = {Path(f).name for f in used}
print(f"\n可用画面素材 {len(pool)} 个，flow6 用到 {len(used_names & {n for _, n in pool})} 个\n")

print("未被 flow6 使用：")
for sub, n in pool:
    if n not in used_names:
        print(f"  {sub}\\{n}")