#!/usr/bin/env python3
"""face6 / face8 线上版 vs 源集包内版的 A/B 取证。

判据（自动产出，写进 JSON）：
  - 画布尺寸是否一致；
  - alpha 通道是否逐像素一致（决定笔触轮廓是否同一版）；
  - RGB 差异像素占比、差异像素的 alpha 分布；
  - 线上版 RGB 是否已被压成墨色 [6,8,11]（normalize-faces.mjs 的产物特征）。

输出：docs/momo/face6-face8-decision.json、docs/momo/preview/face6-face8-ab.png
用法：python3 tools/momo/faces/ab-face6-face8.py --pkg-dir /path/to/momo-opt/p3/faces-out
"""

import argparse
import json
import os

import numpy as np
from PIL import Image, ImageDraw

REPO = 'apps/desktop/resources/brand/momo'
INK = [6, 8, 11]


def heat(mask, color=(255, 90, 60)):
    """把布尔掩码画成高对比热区：命中=橙，未命中=深灰。"""
    h, w = mask.shape
    img = np.zeros((h, w, 3), dtype=np.uint8)
    img[:] = (28, 28, 30)
    img[mask] = color
    return Image.fromarray(img, 'RGB')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pkg-dir', default='/tmp/dl/src/momo-opt/p3/faces-out')
    ap.add_argument('--report', default='docs/momo/face6-face8-decision.json')
    ap.add_argument('--board', default='docs/momo/preview/face6-face8-ab.png')
    args = ap.parse_args()

    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    os.makedirs(os.path.dirname(args.board), exist_ok=True)
    report = {'verdict': {}, 'faces': {}}
    rows = []

    for key in ('6', '8'):
        repo_p = os.path.join(REPO, f'face{key}_nomouth.png')
        pkg_p = os.path.join(args.pkg_dir, f'face{key}_nomouth.png')
        a = np.asarray(Image.open(repo_p).convert('RGBA')).astype(int)
        b = np.asarray(Image.open(pkg_p).convert('RGBA')).astype(int)
        same_shape = a.shape == b.shape
        same_alpha = bool(np.array_equal(a[..., 3], b[..., 3]))
        rgb_diff = np.any(a[..., :3] != b[..., :3], axis=-1)
        alpha = a[..., 3]
        diff_alpha = alpha[rgb_diff]
        # face6 整层纯墨；face8 只把半透明边压墨，实心眼白（a=255）保留白色
        sel = (alpha > 8) if key == '6' else ((alpha > 0) & (alpha < 245))
        ink_uniq = np.unique(a[..., :3][sel].reshape(-1, 3), axis=0)
        repo_ink_only = len(ink_uniq) <= 3 and all(list(v) == INK for v in ink_uniq.tolist())
        solid = a[..., :3][alpha >= 245].reshape(-1, 3)
        solid_white_ratio = round(float((solid.min(axis=1) >= 245).mean()), 4) if solid.size else 0.0
        info = {
            'repo': {'path': repo_p, 'bytes': os.path.getsize(repo_p)},
            'package': {'path': pkg_p, 'bytes': os.path.getsize(pkg_p)},
            'canvas': list(a.shape[1::-1]),
            'sameAlpha': same_alpha,
            'rgbDiffPixels': int(rgb_diff.sum()),
            'rgbDiffRatio': round(float(rgb_diff.mean()), 4),
            'diffAlphaRange': [int(diff_alpha.min()), int(diff_alpha.max())] if diff_alpha.size else None,
            'diffAlphaAtLeast245Ratio': round(float((diff_alpha >= 245).mean()), 4) if diff_alpha.size else None,
            'repoInkUniform': bool(repo_ink_only),
            'repoInkRgb': ink_uniq.tolist()[:4],
            'repoSolidWhiteRatio': solid_white_ratio,
            'shapeEqual': bool(same_shape),
        }
        # 判定：alpha 完全一致 = 同一笔触版，只是 RGB 处理阶段不同
        if same_shape and same_alpha and repo_ink_only:
            info['verdict'] = '以线上版为准（同一笔触，线上版已完成墨色归一化）'
            report['verdict'][key] = 'keep-repo'
        else:
            info['verdict'] = '需人工复核（alpha 或画布不同）'
            report['verdict'][key] = 'review'
        report['faces'][key] = info
        rows.append((key, repo_p, pkg_p, rgb_diff))

    with open(args.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')

    # 对照板：线上 4× / 包内 4× / RGB 差异热区 / alpha 差异热区
    zoom, pad, label_h = 4, 8, 18
    strips = []
    for key, repo_p, pkg_p, rgb_diff in rows:
        a = Image.open(repo_p).convert('RGBA')
        b = Image.open(pkg_p).convert('RGBA')
        alpha_diff = np.asarray(a)[..., 3] != np.asarray(b)[..., 3]
        tiles = []
        for name, im in ((f'线上 face{key} 4x', a), (f'包内 face{key} 4x', b)):
            im = im.resize((im.width * zoom, im.height * zoom), Image.NEAREST)
            bg = Image.new('RGBA', im.size, (58, 58, 62, 255))
            bg.alpha_composite(im)
            tiles.append((name, bg.convert('RGB')))
        for name, im in ((f'RGB 差异 {int(rgb_diff.sum())}px', heat(rgb_diff)),
                         (f'alpha 差异 {int(alpha_diff.sum())}px', heat(alpha_diff, (80, 180, 255)))):
            im = im.resize((im.width * zoom, im.height * zoom), Image.NEAREST)
            tiles.append((name, im))
        w = sum(t.width for _, t in tiles) + pad * (len(tiles) + 1)
        h = max(t.height for _, t in tiles) + label_h + pad * 2
        strip = Image.new('RGB', (w, h), (10, 10, 12))
        x = pad
        for name, t in tiles:
            strip.paste(t, (x, label_h + pad))
            ImageDraw.Draw(strip).text((x + 2, 4), name, fill=(255, 224, 130))
            x += t.width + pad
        strips.append(strip)

    W = max(s.width for s in strips)
    H = sum(s.height + pad for s in strips) + pad
    board = Image.new('RGB', (W, H), (10, 10, 12))
    y = pad
    for s in strips:
        board.paste(s, (0, y))
        y += s.height + pad
    board.save(args.board)

    for key, info in report['faces'].items():
        print(f'face{key}: 画布同={info["shapeEqual"]} alpha全等={info["sameAlpha"]} '
              f'RGB差异={info["rgbDiffPixels"]}px({info["rgbDiffRatio"]*100:.2f}%) '
              f'差异像素alpha∈{info["diffAlphaRange"]} 线上墨色统一={info["repoInkUniform"]}')
        print(f'        判定：{info["verdict"]}')
    print(f'\n报告：{args.report}\n对照板：{args.board}')


if __name__ == '__main__':
    main()
