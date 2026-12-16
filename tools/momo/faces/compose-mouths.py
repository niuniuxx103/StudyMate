#!/usr/bin/env python3
"""按 mouth.json + face_v2.json 把嘴型格合成到无嘴脸图上，产出设计对照源 faces/v2/faceN.png。

合成规则与运行时 momo-actor.ts 完全一致：
  - 嘴是一个边长 quadFacePx（=120）画布像素的正方形面片，中心落在
    (mouthCenter[0] * w, mouthCenter[1] * h)；
  - 面片贴图取 mouth_atlas.png 的第 tile 格（整格 256×256 → 缩放到 120×120），
    不做翻转；
  - 叠在无嘴层之上。

脚本同时给出「合成误差（相对 face_v2 原始基准）」：
  - 与 mouthNorm / mouthSize 的逐项偏差（px 与归一化）；
  - 说明这些偏差的来源（5.2 嘴位上移 −0.065 与格内笔触自身长宽比）。

用法：
  python3 tools/momo/faces/compose-mouths.py
  python3 tools/momo/faces/compose-mouths.py --tile 3=8,4=1,5=0,6=5,7=0,8=6,9=8
"""

import argparse
import json
import os
import sys

from PIL import Image, ImageDraw

# 每张脸默认配的嘴型：取该脸在产品里主用表情的嘴（MOUTH_BY_EXPR）
DEFAULT_TILES = {'3': 8, '4': 1, '5': 0, '6': 5, '7': 0, '8': 6, '9': 8}
FACE_KEYS = ['3', '4', '5', '6', '7', '8', '9']


def norm_box(box, w, h):
    return [round(box[0] / w, 4), round(box[1] / h, 4), round(box[2] / w, 4), round(box[3] / h, 4)]


def ink_box(img):
    alpha = img.getchannel('A')
    box = alpha.point(lambda v: 255 if v > 8 else 0).getbbox()
    return list(box) if box else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--asset-dir', default='apps/desktop/resources/brand/momo')
    ap.add_argument('--out-dir', default='apps/desktop/resources/brand/momo/faces/v2')
    ap.add_argument('--report', default='docs/momo/faces-v2-compose-report.json')
    ap.add_argument('--board', default='docs/momo/preview/faces-v2-board.png')
    ap.add_argument('--tile', default=None, help='覆盖嘴型映射，例如 3=8,6=5')
    args = ap.parse_args()

    tiles = dict(DEFAULT_TILES)
    if args.tile:
        for pair in args.tile.split(','):
            k, v = pair.split('=')
            tiles[k.strip()] = int(v)

    spec = json.load(open(os.path.join(args.asset_dir, 'face_v2.json'), encoding='utf-8'))
    mouth = json.load(open(os.path.join(args.asset_dir, 'mouth.json'), encoding='utf-8'))
    atlas = Image.open(os.path.join(args.asset_dir, 'mouth_atlas.png')).convert('RGBA')

    count = mouth['count']
    cell = mouth['atlasW'] // count
    quad = mouth['quadFacePx']
    scale = quad / cell
    os.makedirs(args.out_dir, exist_ok=True)
    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    os.makedirs(os.path.dirname(args.board), exist_ok=True)

    report = {
        'source': {'atlas': 'mouth_atlas.png', 'count': count, 'cellPx': cell, 'quadFacePx': quad},
        'rule': '嘴面片 = quadFacePx 正方形，中心 = mouthCenter 归一化坐标，贴图 = 图集整格缩放到 quadFacePx',
        'faces': [],
    }
    boards = []

    for key in FACE_KEYS:
        if key not in spec:
            continue
        s = spec[key]
        w, h = s['w'], s['h']
        base = Image.open(os.path.join(args.asset_dir, f'face{key}_nomouth.png')).convert('RGBA')
        if base.size != (w, h):
            raise SystemExit(f'face{key}_nomouth.png 尺寸 {base.size} 与 face_v2 的 {w}x{h} 不一致')

        tile = tiles[key]
        tile_img = atlas.crop((tile * cell, 0, (tile + 1) * cell, cell))
        tile_ink = ink_box(tile_img)
        mouth_layer = tile_img.resize((quad, quad), Image.LANCZOS)

        cx = s['mouthCenter'][0] * w
        cy = s['mouthCenter'][1] * h
        ox = round(cx - quad / 2)
        oy = round(cy - quad / 2)

        out = base.copy()
        # 超出画布的部分裁掉（运行时嘴是独立网格，不受画布裁剪，这里只影响对照图可视区域）
        crop = mouth_layer.crop((-ox, -oy, w - ox, h - oy)) if (ox < 0 or oy < 0 or ox + quad > w or oy + quad > h) else mouth_layer
        out.alpha_composite(crop, (max(0, ox), max(0, oy)))
        dst = os.path.join(args.out_dir, f'face{key}.png')
        out.save(dst, optimize=True)

        # 合成后的嘴墨迹框（画布坐标），与 face_v2 基准逐项比
        mbox = ink_box(tile_img)
        if mbox:
            expected = [
                cx + (mbox[0] - cell / 2) * scale,
                cy + (mbox[1] - cell / 2) * scale,
                cx + (mbox[2] - cell / 2) * scale,
                cy + (mbox[3] - cell / 2) * scale,
            ]
        else:
            expected = None
        base_box = s.get('mouthNorm')
        size_box = None
        if s.get('mouthSize'):
            mw, mh = s['mouthSize'][0] * w, s['mouthSize'][1] * h
            size_box = [cx - mw / 2, cy - mh / 2, cx + mw / 2, cy + mh / 2]
        shift = round(base_box[1] + base_box[3] - 2 * s['mouthCenter'][1], 4) if base_box else None
        entry = {
            'face': key,
            'canvas': [w, h],
            'tile': tile,
            'tileName': next((t['name'] for t in mouth['tiles'] if t['tile'] == tile), '?'),
            'tileInkPx': [mbox[2] - mbox[0], mbox[3] - mbox[1]] if mbox else None,
            'mouthCenterPx': [round(cx, 2), round(cy, 2)],
            'compositeInkBoxPx': [round(v, 2) for v in expected] if expected else None,
            'compositeInkBoxNorm': norm_box(expected, w, h) if expected else None,
            'mouthNorm': base_box,
            'deltaVsMouthNormPx': [round(expected[i] - base_box[i] * (w if i % 2 == 0 else h), 2) for i in range(4)] if expected and base_box else None,
            'mouthNormCenterYMinusMouthCenterY': shift,
            'clippedPx': [max(0, -ox), max(0, -oy), max(0, ox + quad - w), max(0, oy + quad - h)],
            'outBytes': os.path.getsize(dst),
        }
        report['faces'].append(entry)

        # 板上缩略：无嘴层 / 合成层
        boards.append((f'face{key} + tile{tile}', out))

    with open(args.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')

    # 对照板：无嘴层与合成层并排，2 倍放大
    pad, label_h, scale_up = 8, 20, 2
    cells = []
    for key in FACE_KEYS:
        s = spec[key]
        base = Image.open(os.path.join(args.asset_dir, f'face{key}_nomouth.png')).convert('RGBA')
        comp = Image.open(os.path.join(args.out_dir, f'face{key}.png')).convert('RGBA')
        for name, im in ((f'face{key} 无嘴', base), (f'face{key} +嘴(t{tiles[key]})', comp)):
            im = im.resize((im.width * scale_up, im.height * scale_up), Image.LANCZOS)
            bg = Image.new('RGBA', im.size, (58, 58, 62, 255))
            bg.alpha_composite(im)
            cell = Image.new('RGBA', (bg.width, bg.height + label_h), (18, 18, 20, 255))
            cell.paste(bg, (0, label_h))
            ImageDraw.Draw(cell).text((4, 5), name, fill=(255, 224, 130, 255))
            cells.append(cell)
    W = sum(c.width + pad for c in cells) + pad
    H = max(c.height for c in cells) + pad * 2
    board = Image.new('RGBA', (W, H), (10, 10, 12, 255))
    x = pad
    for c in cells:
        board.paste(c, (x, pad))
        x += c.width + pad
    board.convert('RGB').save(args.board)

    print(f'{"face":4s} {"tile":4s} {"合成墨迹框(px)":28s} {"vs mouthNorm(px)":28s} 裁剪(px)')
    for e in report['faces']:
        print(f'{e["face"]:4s} {e["tile"]:<4d} {str(e["compositeInkBoxPx"]):28s} {str(e["deltaVsMouthNormPx"]):28s} {e["clippedPx"]}')
    print(f'\n输出：{args.out_dir}/face3..9.png')
    print(f'报告：{args.report}')
    print(f'对照板：{args.board}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
