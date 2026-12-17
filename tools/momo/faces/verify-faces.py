#!/usr/bin/env python3
"""无嘴脸层与 face_v2.json 的坐标一致性校验（不改动任何坐标基准）。

逐张检查：
  - 画布尺寸 == face_v2 的 w/h；
  - 左右眼墨迹框 vs eyesAlpha（运行时真正用于金瞳/眨眼遮罩的框）；
  - 是否缺单侧眼层、是否越界；
  - face6/face8 的墨色归一化是否生效（决定 gold 风格下会不会出金边毛刺）。

同时输出 eyesAlpha 的「实测建议值」（eyesAlphaDerived），供评审决定是否更新；
本脚本只读不写 face_v2.json。

用法：python3 tools/momo/faces/verify-faces.py
判定：
  FAIL —— 画布与 face_v2 不符 / 缺眼层 / face6·8 墨色归一化失效；
  WARN —— eyesAlpha 与实测眼框偏差 > 2px（已知 6/7/8/9 为后加美术，基准未回填）。
"""

import json
import os
import sys

import numpy as np
from PIL import Image

ASSET = 'apps/desktop/resources/brand/momo'
FACE_KEYS = ['3', '4', '5', '6', '7', '8', '9']
TOL_PX = 2.0
INK = [6, 8, 11]
# face9 在眼层下方多了一条腮红试验层，测眼框时只看上 55% 画布，避免把腮红算进眼框
EYE_BAND = {'9': 0.55}


def sides(alpha, band=None):
    h, w = alpha.shape
    if band:
        alpha = alpha[: int(h * band)]
    ink = alpha > 8
    mid = w // 2
    boxes = []
    for x0, x1 in ((0, mid), (mid, w)):
        ys, xs = np.nonzero(ink[:, x0:x1])
        boxes.append([int(xs.min()) + x0, int(ys.min()), int(xs.max()) + 1 + x0, int(ys.max()) + 1] if len(xs) else None)
    return boxes


def main():
    spec = json.load(open(os.path.join(ASSET, 'face_v2.json'), encoding='utf-8'))
    out = {'tolerancePx': TOL_PX, 'assetDir': ASSET, 'faces': []}
    failures, warnings = [], []

    print(f'{"face":4s} {"画布":9s} {"eyesAlpha 偏差(px) L":24s} {"R":24s} {"实测建议 eyesAlpha":34s} 墨色')
    for key in FACE_KEYS:
        s = spec[key]
        path = os.path.join(ASSET, f'face{key}_nomouth.png')
        a = np.asarray(Image.open(path).convert('RGBA')).astype(int)
        h, w = a.shape[:2]
        left, right = sides(a[..., 3], EYE_BAND.get(key))
        entry = {'face': key, 'file': os.path.basename(path), 'canvas': [w, h], 'specCanvas': [s['w'], s['h']]}

        problems = []
        if (w, h) != (s['w'], s['h']):
            problems.append(f'画布 {w}x{h} != face_v2 {s["w"]}x{s["h"]}')
        if not left or not right:
            problems.append('缺少单侧眼层')

        deltas = {}
        for name in ('eyesAlpha', 'eyesNorm', 'eyesInk'):
            d = []
            for b, ref in zip((left, right), s[name]):
                ref_px = [ref[0] * w, ref[1] * h, ref[2] * w, ref[3] * h]
                d.append([round(b[i] - ref_px[i], 1) for i in range(4)])
            deltas[name] = d
        worst_alpha = max(abs(v) for row in deltas['eyesAlpha'] for v in row)
        entry['deltasPx'] = deltas
        entry['worstEyesAlphaDeltaPx'] = round(worst_alpha, 1)
        entry['eyesAlphaDerived'] = [[round(b[0] / w, 4), round(b[1] / h, 4), round(b[2] / w, 4), round(b[3] / h, 4)] for b in (left, right)]
        if worst_alpha > TOL_PX:
            warnings.append(f'face{key}: eyesAlpha 与实测眼框最大偏差 {worst_alpha:.1f}px（建议值见报告 eyesAlphaDerived）')

        # 文档自洽：src / srcNoMouth 必须能在资源目录下解析到真实文件
        links = {}
        for field in ('src', 'srcNoMouth'):
            rel = s.get(field)
            full = os.path.join(ASSET, rel) if rel else None
            exists = bool(full and os.path.exists(full))
            links[field] = {'path': rel, 'exists': exists}
            if not exists:
                problems.append(f'{field} 指向不存在的文件：{rel}')
        entry['links'] = links

        # 墨色归一化：face6 整层纯墨；face8 仅半透明边压墨（实心眼白保留）
        rgb = a[..., :3]
        alpha = a[..., 3]
        if key == '6':
            ink_px = rgb[alpha > 8].reshape(-1, 3)
        elif key == '8':
            ink_px = rgb[(alpha > 0) & (alpha < 245)].reshape(-1, 3)
        else:
            ink_px = None
        if ink_px is not None:
            uniq = np.unique(ink_px, axis=0)
            normalized = len(uniq) <= 3 and all(list(v) == INK for v in uniq.tolist())
            entry['inkNormalized'] = bool(normalized)
            entry['inkRgbUniqueCount'] = int(len(uniq))
            if not normalized:
                problems.append('墨色归一化未生效（gold 下会出金边毛刺）')

        entry['problems'] = problems
        failures.extend(f'face{key}: {p}' for p in problems)
        out['faces'].append(entry)
        print(f'{key:4s} {f"{w}x{h}":9s} {str(deltas["eyesAlpha"][0]):24s} {str(deltas["eyesAlpha"][1]):24s} '
              f'{str(entry["eyesAlphaDerived"][0]):34s} {entry.get("inkNormalized", "n/a")}')

    out['failures'] = failures
    out['warnings'] = warnings
    os.makedirs('docs/momo', exist_ok=True)
    with open('docs/momo/faces-verify-report.json', 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
        fh.write('\n')

    print('\nFAIL：')
    print('\n'.join(f'  {p}' for p in failures) if failures else '  无')
    print('WARN：')
    print('\n'.join(f'  {p}' for p in warnings) if warnings else '  无')
    print('\n报告：docs/momo/faces-verify-report.json')
    return 0 if not failures else 1


if __name__ == '__main__':
    sys.exit(main())
