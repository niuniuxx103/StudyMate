#!/usr/bin/env python3
"""UV 体检：重叠覆盖率、越界、零面积、密度分布，并输出 UV 布局图。

输入是 dump_uv.py 产出的 JSON。

重叠判定用像素栅格计数：每个三角形按 1024² 采样栅格化并累加覆盖次数，
计数 ≥2 的像素即重叠。比三角形两两求交稳、也快。

用法：
  python3 tools/momo/uv/analyze-uv.py docs/momo/uv/baseline-uv.json \
      --board docs/momo/preview/uv-baseline.png --report docs/momo/uv/baseline-report.json
"""

import argparse
import json
import math
import os

import numpy as np
from PIL import Image, ImageDraw

GRID = 1024


def rasterize(tris, grid=GRID):
    """返回覆盖计数栅格（int16）。"""
    cnt = np.zeros((grid, grid), dtype=np.int16)
    xs = np.arange(grid) + 0.5
    for tri in tris:
        u = np.array([tri[0], tri[2], tri[4]], dtype=np.float64) * grid
        v = np.array([tri[1], tri[3], tri[5]], dtype=np.float64) * grid
        x0, x1 = int(max(0, math.floor(u.min()))), int(min(grid - 1, math.ceil(u.max())))
        y0, y1 = int(max(0, math.floor(v.min()))), int(min(grid - 1, math.ceil(v.max())))
        if x1 < x0 or y1 < y0:
            continue
        den = (v[1] - v[2]) * (u[0] - u[2]) + (u[2] - u[1]) * (v[0] - v[2])
        if abs(den) < 1e-12:
            continue
        gx = xs[x0:x1 + 1][None, :]
        gy = xs[y0:y1 + 1][:, None]
        a = ((v[1] - v[2]) * (gx - u[2]) + (u[2] - u[1]) * (gy - v[2])) / den
        b = ((v[2] - v[0]) * (gx - u[2]) + (u[0] - u[2]) * (gy - v[2])) / den
        c = 1.0 - a - b
        inside = (a > 1e-6) & (b > 1e-6) & (c > 1e-6)
        cnt[y0:y1 + 1, x0:x1 + 1] += inside.astype(np.int16)
    return cnt


def tri_area(tri):
    return abs((tri[2] - tri[0]) * (tri[5] - tri[1]) - (tri[4] - tri[0]) * (tri[3] - tri[1])) * 0.5


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dump')
    ap.add_argument('--report', default='docs/momo/uv/uv-report.json')
    ap.add_argument('--board', default=None)
    args = ap.parse_args()

    data = json.load(open(args.dump, encoding='utf-8'))
    report = {'source': data['source'], 'grid': GRID, 'materials': {}}
    canvases = []

    for name, rec in data['materials'].items():
        tris = rec['triangles']
        if not tris:
            continue
        uv = np.array(tris)
        us, vs = uv[:, [0, 2, 4]], uv[:, [1, 3, 5]]
        uniq = len({(round(t[i], 5), round(t[i + 1], 5)) for t in tris for i in (0, 2, 4)})
        areas = np.array([tri_area(t) for t in tris])
        cnt = rasterize(tris)
        covered = int((cnt > 0).sum())
        overlap = int((cnt > 1).sum())
        info = {
            'triangles': len(tris),
            'uvUnique': uniq,
            'uvBounds': [round(float(us.min()), 4), round(float(vs.min()), 4), round(float(us.max()), 4), round(float(vs.max()), 4)],
            'outOfRangePx': int(((us < -1e-6) | (us > 1 + 1e-6) | (vs < -1e-6) | (vs > 1 + 1e-6)).sum()),
            'zeroAreaTris': int((areas < 1e-9).sum()),
            'coveredPx': covered,
            'overlapPx': overlap,
            'overlapRatio': round(overlap / covered, 4) if covered else None,
            'uvAreaSum': round(float(areas.sum()), 4),
            'verdict': 'ok' if overlap == 0 else 'overlap',
        }
        report['materials'][name] = info

        if args.board:
            img = Image.new('RGB', (GRID, GRID), (16, 16, 18))
            draw = ImageDraw.Draw(img)
            for t in tris:
                draw.polygon([(t[0] * GRID, (1 - t[1]) * GRID), (t[2] * GRID, (1 - t[3]) * GRID), (t[4] * GRID, (1 - t[5]) * GRID)],
                             outline=(120, 200, 255))
            ov = Image.fromarray(((cnt > 1) * 255).astype(np.uint8)).resize((GRID, GRID))
            img = Image.composite(Image.new('RGB', (GRID, GRID), (255, 70, 60)), img, ov.convert('L'))
            canvases.append((name, img))

    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    with open(args.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')

    if args.board and canvases:
        cell = 512
        cols = len(canvases)
        board = Image.new('RGB', (cell * cols, cell + 22), (10, 10, 12))
        for i, (name, img) in enumerate(canvases):
            board.paste(img.resize((cell, cell)), (i * cell, 22))
            ImageDraw.Draw(board).text((i * cell + 6, 5), f'{name}  {report["materials"][name]["triangles"]} tris', fill=(255, 224, 130))
        os.makedirs(os.path.dirname(args.board), exist_ok=True)
        board.save(args.board)

    print(f'{"材质":10s} {"三角":>6s} {"唯一UV":>7s} {"覆盖px":>8s} {"重叠px":>8s} {"重叠率":>7s} {"越界":>6s} {"零面积":>6s}  判定')
    for name, i in report['materials'].items():
        print(f'{name:10s} {i["triangles"]:6d} {i["uvUnique"]:7d} {i["coveredPx"]:8d} {i["overlapPx"]:8d} '
              f'{(i["overlapRatio"] or 0) * 100:6.2f}% {i["outOfRangePx"]:6d} {i["zeroAreaTris"]:6d}  {i["verdict"]}')
    print(f'\n报告：{args.report}' + (f'\n布局图：{args.board}' if args.board else ''))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
