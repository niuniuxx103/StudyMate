#!/usr/bin/env python3
"""墨墨 v6 可爱档（F/G/H）验收：actor 1:1 对比 + 去标签盲测 + 闭眼/星星眼零改动校验。

用户本轮裁定（判据：先像墨墨，再谈精致）：
  * 深色大瞳、瞳孔比例、剪影、睫毛笔触、眼在脸上的定位全部沿用 A 原图（三档共用同一份贴图）；
  * 金色不再整圈重画，只保留原版已有的金虹膜 + 外缘层次；
  * 新增笔触全部在着色器里按眼框归一化坐标叠加：瞳孔下半透光、旁边一颗小高光、
    上眼睑投影、睫毛根加深、卧蚕微光、湿润光晕；
  * 弯眼笑（6/9）、困倦半闭（7）、星星眼（8）不参与叠加，整张与 A 逐像素一致。

输出（docs/momo-v6/）：
  actor-1x-grid.png    3 表情 × 4 档（A 参考 + F/G/H），234px 实际尺寸
  actor-eye-4x.png     idle 表情下的眼区 4x 细节
  blind-AB.png         去标签盲测图（A 混在 F/G/H 里，固定种子打乱）
  eye-cute.json        渲染差异 + 闭眼表情零改动 + 盲测排列（排列不写进图）
"""

import importlib.util
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOMO = os.path.join(ROOT, 'apps/desktop/resources/brand/momo')
SPEC = json.load(open(os.path.join(MOMO, 'face_v2.json')))
BG = np.array([231, 227, 219], np.float64)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
LEVELS = ['A', 'F', 'G', 'H']
EXPRS = [('idle', '待机'), ('thinking', '思考'), ('error', '出错')]
SKIP_EXPRS = [('happy', '弯眼笑'), ('surprised', '星星眼'), ('sleeping', '困倦半闭')]
CIRCLED = ['①', '②', '③', '④']

# 复用上一轮报告脚本的度量函数（SSIM / ΔE00 / 亮度）
_spec = importlib.util.spec_from_file_location('remat_report', os.path.join(os.path.dirname(__file__), 'eye-remat-report.py'))
rr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rr)


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONTB if bold else FONT, size)
    except Exception:
        return ImageFont.load_default()


def load_render(level, expr, size=234):
    p = os.path.join(ROOT, 'work/momo-eye/actor/render', f'{level}-{expr}-{size}.png')
    return np.asarray(Image.open(p).convert('RGBA')).astype(np.float64) / 255.0


def render_checks(boxes):
    out = {}
    for expr, _ in EXPRS:
        base = load_render('A', expr)
        rows = []
        for lv in ('F', 'G', 'H'):
            cur = load_render(lv, expr)
            x0, y0, x1, y1 = boxes[expr]
            ca = rr.comp(base[y0:y1, x0:x1])
            cb = rr.comp(cur[y0:y1, x0:x1])
            la, lb = rr.luma(base[y0:y1, x0:x1]), rr.luma(cur[y0:y1, x0:x1])
            de = rr.de00(rr.to_lab(np.clip(ca, 0, 1)), rr.to_lab(np.clip(cb, 0, 1)))
            diff = np.abs(ca - cb)
            rows.append({'level': lv, 'ssim': rr.ssim_gauss(la, lb), 'de00Mean': float(de.mean()),
                         'de00P95': float(np.percentile(de, 95)),
                         'changedPx': float((diff.max(-1) > 0.05).mean()),
                         'maxDelta': float(diff.max())})
        out[expr] = rows
    return out


def skip_checks():
    """闭眼 / 星星眼 / 半闭：A 与 H（最强档）必须逐像素一致。"""
    rows = []
    for expr, cn in SKIP_EXPRS:
        a = load_render('A', expr)
        h = load_render('H', expr)
        d = np.abs(a - h)
        rows.append({'expr': expr, 'cn': cn, 'maxDelta': float(d.max()),
                     'changedPx': int((d.max(-1) > 1 / 255).sum())})
    return rows


def ball_rgb(level, expr, size=234):
    im = Image.open(os.path.join(ROOT, 'work/momo-eye/actor/render', f'{level}-{expr}-{size}.png')).convert('RGBA')
    base = Image.new('RGBA', im.size, tuple(BG.astype(int)) + (255,))
    return Image.alpha_composite(base, im).convert('RGB')


def build_grid(size=234):
    """3 表情 × 4 档，全部是 234px 实际尺寸，不做放大。"""
    lab_h, gap = 34, 10
    tiles = [[ball_rgb(lv, e, size) for lv in LEVELS] for e, _ in EXPRS]
    tw, th = tiles[0][0].size
    W = tw * len(LEVELS) + gap * (len(LEVELS) - 1)
    H = (th + lab_h) * len(EXPRS)
    out = Image.new('RGB', (W, H), (255, 255, 255))
    d = ImageDraw.Draw(out)
    for r, (expr, cn) in enumerate(EXPRS):
        for c, lv in enumerate(LEVELS):
            x = c * (tw + gap)
            y = r * (th + lab_h) + lab_h
            out.paste(tiles[r][c], (x, y))
            tag = 'A 原版（参考）' if lv == 'A' else f'{lv} 候选'
            d.text((x + 4, y - lab_h + 6), tag, fill=(30, 30, 30), font=font(16, True))
        d.text((4, r * (th + lab_h) + 6), cn, fill=(120, 120, 120), font=font(13))
    return out


def build_eye_strip(size=234, scale=2):
    """idle 下整球 2x：只看笔触，不改机位；1:1 观感请看网格图。"""
    lab_h = 28
    cols = []
    for lv in LEVELS:
        im = ball_rgb(lv, 'idle', size)
        cols.append(im.resize((im.width * scale, im.height * scale), Image.LANCZOS))
    w, h = cols[0].size
    out = Image.new('RGB', (w * len(cols) + 8 * (len(cols) - 1), h + lab_h), (255, 255, 255))
    d = ImageDraw.Draw(out)
    for i, (lv, c) in enumerate(zip(LEVELS, cols)):
        out.paste(c, (i * (w + 8), lab_h))
        d.text((i * (w + 8) + 4, 4), 'A 原版' if lv == 'A' else f'{lv} 候选', fill=(30, 30, 30), font=font(15, True))
    return out


def build_blind(size=234, seed=20261218):
    """去标签盲测：A/F/G/H 固定种子打乱，只留 ①②③④。"""
    rng = np.random.default_rng(seed)
    order = list(LEVELS)
    rng.shuffle(order)
    tiles = [ball_rgb(lv, 'idle', size) for lv in order]
    tw, th = tiles[0].size
    out = Image.new('RGB', (tw * len(tiles) + 24 * (len(tiles) - 1), th + 40), (255, 255, 255))
    d = ImageDraw.Draw(out)
    for i, t in enumerate(tiles):
        x = i * (tw + 24)
        out.paste(t, (x, 40))
        d.text((x + tw // 2 - 10, 6), CIRCLED[i], fill=(20, 20, 20), font=font(22, True))
    return out, order


def main():
    docs = os.path.join(ROOT, 'docs/momo-v6')
    os.makedirs(docs, exist_ok=True)
    boxes = {'idle': (78, 94, 168, 142), 'thinking': (76, 98, 170, 144), 'error': (76, 100, 170, 148)}
    rend = render_checks(boxes)
    skip = skip_checks()
    build_grid().save(os.path.join(docs, 'actor-1x-grid.png'))
    build_eye_strip().save(os.path.join(docs, 'actor-eye-4x.png'))
    blind, order = build_blind()
    blind.save(os.path.join(docs, 'blind-AB.png'))
    json.dump({'render': rend, 'skipExprs': skip, 'blindOrder': order},
              open(os.path.join(docs, 'eye-cute.json'), 'w'), ensure_ascii=False, indent=1)

    print('闭眼 / 星星眼 / 半闭（A 对 H，最强档）：')
    for r in skip:
        print(f'  {r["cn"]:6s} maxΔ {r["maxDelta"] * 255:.0f}/255  改动像素 {r["changedPx"]}')
    print('渲染层（234px 眼区，对 A）：')
    for expr, _ in EXPRS:
        for r in rend[expr]:
            print(f'  {expr:8s} {r["level"]}: SSIM {r["ssim"]:.4f}  ΔE00 {r["de00Mean"]:.2f}  '
                  f'可见差异像素 {r["changedPx"] * 100:.1f}%  maxΔ {r["maxDelta"]:.2f}')
    print('盲测排列（不写进图）：', order)


if __name__ == '__main__':
    main()
