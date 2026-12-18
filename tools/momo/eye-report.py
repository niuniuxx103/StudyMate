#!/usr/bin/env python3
"""眼睛三档（A 原版 / B 轻度 / C 重度）数值对比 + 3× 特写。

判据（用户口径）：
  - 眼区 SSIM(档位 vs A) ≥ 0.98        —— 结构不许变
  - 高频能量（Laplacian 方差）不低于 A —— 细节没被抹平
  - 边缘密度（Sobel 幅值超阈占比）不低于 A
  - C 档额外查过曝（近白像素占比）与脏边（眼层 alpha 边缘 2px 内的改动量）

输入：work/momo-eye/render/{A,B,C}-{size}.png（tools/momo/eye-bench.mjs 产出）
      apps/desktop/resources/brand/momo/faces/v4/{b,c}/*.png + 原图
输出：docs/momo-v4/eye-3x-*.png、eye-levels.json、eye-report.md
"""

import argparse
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOMO = os.path.join(ROOT, 'apps/desktop/resources/brand/momo')
FACES = ['3', '4', '5', '6', '7', '8', '9']
LEVELS = ['A', 'B', 'C']

# 1024 定机位图里的左右眼统计框（含睫毛、眼白与眼圈，见 work/eye-lab/roi-check.png）
EYE_BOXES_1024 = [(312, 312, 470, 530), (636, 348, 800, 570)]
# 3× 特写取的联合区域（左右眼一起，保证同一机位同一次裁切）
CLOSEUP_BOX_1024 = (300, 300, 810, 585)
BG = np.array([231, 227, 219], np.float64)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONT_B = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONT_B if bold else FONT, size)
    except Exception:
        return ImageFont.load_default()


def load_rgba(path):
    return np.asarray(Image.open(path).convert('RGBA')).astype(np.float64) / 255.0


def composite(rgba):
    a = rgba[..., 3:4]
    return rgba[..., :3] * a + BG / 255.0 * (1 - a)


def luma(rgba):
    c = composite(rgba)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def ssim(a, b, block=8):
    C1, C2 = 0.01 ** 2, 0.03 ** 2
    h, w = a.shape
    total, n = 0.0, 0
    for by in range(0, h - block + 1, block):
        for bx in range(0, w - block + 1, block):
            x = a[by:by + block, bx:bx + block]
            y = b[by:by + block, bx:bx + block]
            mx, my = x.mean(), y.mean()
            vx, vy = x.var(), y.var()
            cov = ((x - mx) * (y - my)).mean()
            total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2))
            n += 1
    return total / n if n else 1.0


def laplacian_var(img):
    k = np.array([[0, 1, 0], [1, -4, 1], [0, 1, 0]], np.float64)
    h, w = img.shape
    out = np.zeros((h - 2, w - 2))
    for dy in range(3):
        for dx in range(3):
            if k[dy, dx]:
                out += k[dy, dx] * img[dy:dy + h - 2, dx:dx + w - 2]
    return float(out.var()), float(np.abs(out).mean())


def sobel_density(img, thr=0.08):
    gx = np.zeros_like(img)
    gy = np.zeros_like(img)
    gx[:, 1:-1] = img[:, 2:] - img[:, :-2]
    gy[1:-1, :] = img[2:, :] - img[:-2, :]
    mag = np.hypot(gx, gy)
    return float((mag > thr).mean()), float(mag.mean())


def to_lab(rgb):
    r = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    M = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = r @ M.T
    xyz /= np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > (6 / 29) ** 3, np.cbrt(xyz), xyz / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def de00(l1, l2):
    L1, a1, b1 = l1[..., 0], l1[..., 1], l1[..., 2]
    L2, a2, b2 = l2[..., 0], l2[..., 1], l2[..., 2]
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)))
    ap1, ap2 = (1 + G) * a1, (1 + G) * a2
    Cp1, Cp2 = np.hypot(ap1, b1), np.hypot(ap2, b2)
    hp1 = np.degrees(np.arctan2(b1, ap1)) % 360
    hp2 = np.degrees(np.arctan2(b2, ap2)) % 360
    dL, dC = L2 - L1, Cp2 - Cp1
    dhp = hp2 - hp1
    dhp = np.where(dhp > 180, dhp - 360, np.where(dhp < -180, dhp + 360, dhp))
    dhp = np.where(Cp1 * Cp2 == 0, 0, dhp)
    dH = 2 * np.sqrt(Cp1 * Cp2) * np.sin(np.radians(dhp / 2))
    Lpm, Cpm = (L1 + L2) / 2, (Cp1 + Cp2) / 2
    hsum, hdiff = hp1 + hp2, np.abs(hp1 - hp2)
    hpm = np.where(Cp1 * Cp2 == 0, hsum,
                   np.where(hdiff <= 180, hsum / 2, np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2)))
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dTheta = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    RC = 2 * np.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7))
    SL = 1 + (0.015 * (Lpm - 50) ** 2) / np.sqrt(20 + (Lpm - 50) ** 2)
    SC, SH = 1 + 0.045 * Cpm, 1 + 0.015 * Cpm * T
    RT = -np.sin(np.radians(2 * dTheta)) * RC
    return np.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH))


def region_metrics(rgba_a, rgba_b, box, name):
    x0, y0, x1, y1 = box
    a = rgba_a[y0:y1, x0:x1]
    b = rgba_b[y0:y1, x0:x1]
    la, lb = luma(a), luma(b)
    lap_a, lap_abs_a = laplacian_var(la)
    lap_b, lap_abs_b = laplacian_var(lb)
    edge_a, gmag_a = sobel_density(la)
    edge_b, gmag_b = sobel_density(lb)
    ca, cb = composite(a), composite(b)
    diff = np.abs(ca - cb).max(-1)
    clip = float((cb.min(-1) >= 0.98).mean())
    de = de00(to_lab(np.clip(ca, 0, 1)), to_lab(np.clip(cb, 0, 1)))
    return {
        'region': name,
        'ssim': ssim(la, lb),
        'lapVar': lap_b,
        'lapVarA': lap_a,
        'lapAbs': lap_abs_b,
        'lapAbsA': lap_abs_a,
        'edgeDensity': edge_b,
        'edgeDensityA': edge_a,
        'gradMean': gmag_b,
        'gradMeanA': gmag_a,
        'clipRatio': clip,
        'de00Mean': float(de.mean()),
        'de00P95': float(np.percentile(de, 95)),
        'changedRatio': float((diff > 1.5 / 255).mean()),
        'maxRgbDelta': float(diff.max() * 255),
    }


def eye_alpha_edge_dirty(orig, level):
    """眼层贴图：alpha 边缘 2px 带内的平均改动量（>8/255 视作脏边风险）。"""
    ha, hb = orig[..., 3], level[..., 3]
    assert np.array_equal(ha, hb), 'alpha 必须逐像素一致'
    edge = np.zeros(ha.shape, bool)
    e = ha > 0.02
    for dy in (-2, -1, 1, 2):
        for dx in (-2, -1, 1, 2):
            edge |= e != np.roll(np.roll(e, dy, 0), dx, 1)
    d = np.abs(level[..., :3] - orig[..., :3]).max(-1) * 255
    return {
        'edgePx': int(edge.sum()),
        'edgeMeanDelta': float(d[edge].mean()) if edge.any() else 0.0,
        'edgeP99Delta': float(np.percentile(d[edge], 99)) if edge.any() else 0.0,
        'innerMeanDelta': float(d[~edge].mean()),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--size', type=int, default=1024)
    ap.add_argument('--src', default='work/momo-eye/render')
    ap.add_argument('--docs', default='docs/momo-v4')
    ap.add_argument('--v3', default='', help='v3 基准渲染图（同机位 1024），用于证明 A 档 = v3')
    args = ap.parse_args()
    size = args.size
    scale = size / 1024.0
    boxes = [tuple(int(v * scale) for v in b) for b in EYE_BOXES_1024]
    close_box = tuple(int(v * scale) for v in CLOSEUP_BOX_1024)

    renders = {lv: load_rgba(os.path.join(ROOT, args.src, f'{lv}-{size}.png')) for lv in LEVELS}
    box = boxes[0]
    report = {'size': size, 'boxes': boxes, 'render': {}, 'texture': {}}
    for lv in ['B', 'C']:
        rows = [region_metrics(renders['A'], renders[lv], b, f'eye{i}') for i, b in enumerate(boxes)]
        agg = {k: float(np.mean([r[k] for r in rows])) for k in rows[0] if k not in ('region',)}
        report['render'][lv] = {'perEye': rows, 'mean': agg}

    if args.v3 and os.path.exists(os.path.join(ROOT, args.v3)):
        v3 = load_rgba(os.path.join(ROOT, args.v3))
        rows = [region_metrics(v3, renders['A'], b, f'eye{i}') for i, b in enumerate(boxes)]
        report['aVsV3'] = {
            'src': args.v3,
            'perEye': rows,
            'mean': {k: float(np.mean([r[k] for r in rows])) for k in rows[0] if k != 'region'},
        }

    # 贴图层指标（结构不变的最强证据：alpha 一致 + 眼区 SSIM）
    tex = {}
    for lv in ['b', 'c']:
        rows = []
        for key in FACES:
            name = f'face{key}_nomouth.png'
            orig = np.asarray(Image.open(os.path.join(MOMO, name)).convert('RGBA')).astype(np.float64) / 255.0
            mod = np.asarray(Image.open(os.path.join(MOMO, 'faces', 'v4', lv, name)).convert('RGBA')).astype(np.float64) / 255.0
            spec = json.load(open(os.path.join(MOMO, 'face_v2.json')))[key]
            w, h = spec['w'], spec['h']
            for i, b in enumerate(spec['eyesAlpha']):
                x0, y0, x1, y1 = (int(b[0] * w), int(b[1] * h), int(b[2] * w), int(b[3] * h))
                a = orig[y0:y1, x0:x1]
                m = mod[y0:y1, x0:x1]
                la, lm = luma(a), luma(m)
                rows.append({
                    'face': key, 'eye': i,
                    'ssim': ssim(la, lm),
                    'lapVarA': laplacian_var(la)[0], 'lapVar': laplacian_var(lm)[0],
                    'edgeA': sobel_density(la)[0], 'edgeDensity': sobel_density(lm)[0],
                    'changed': float((np.abs(m[..., :3] - a[..., :3]).max(-1) > 1.5 / 255).mean()),
                    'edgeDirty': eye_alpha_edge_dirty(a, m),
                })
        tex[lv] = rows
    report['texture'] = tex

    # 3× 特写 + 对比图
    os.makedirs(os.path.join(ROOT, args.docs), exist_ok=True)
    panels = []
    for lv in LEVELS:
        im = Image.open(os.path.join(ROOT, args.src, f'{lv}-{size}.png')).convert('RGB')
        c = im.crop(close_box)
        c = c.resize((c.width * 3, c.height * 3), Image.LANCZOS)
        c.save(os.path.join(ROOT, args.docs, f'eye-3x-{lv}.png'))
        panels.append((f'{lv} 档' + ('（原版）' if lv == 'A' else '（轻度增强）' if lv == 'B' else '（重度增强）'), c))
    label_h = 44
    pw, ph = panels[0][1].size
    sheet = Image.new('RGB', (pw, (ph + label_h) * len(panels) + 8), (24, 26, 28))
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(panels):
        y = i * (ph + label_h) + 4
        sheet.paste(im, (0, y + label_h))
        color = '#e8e2d6' if i == 0 else '#ffd54a' if i == 1 else '#ff9d4a'
        d.text((10, y + 8), label, fill=color, font=font(24, True))
        if i:
            mm = report['render']['B' if i == 1 else 'C']['mean']
            d.text((10 + 240, y + 12), f'SSIM {mm["ssim"]:.4f} · 高频 {mm["lapVar"] * 1e4:.1f}×1e4', fill='#9aa4ad', font=font(18))
    sheet.save(os.path.join(ROOT, args.docs, 'eye-3x-compare.png'))

    json.dump(report, open(os.path.join(ROOT, args.docs, 'eye-levels.json'), 'w'), ensure_ascii=False, indent=2)
    if 'aVsV3' in report:
        m = report['aVsV3']['mean']
        print(f'A 档 vs v3 基准：SSIM {m["ssim"]:.5f}  改动像素比 {m["changedRatio"] * 100:.2f}%  最大 RGB 差 {m["maxRgbDelta"]:.0f}')
    print(f'{"档":<3}{"SSIM":>8}{"高频能量×1e4":>14}{"A 档高频":>11}{"边缘密度":>10}{"近白占比":>10}{"ΔE00":>8}{"改动比":>8}')
    for lv in ['B', 'C']:
        m = report['render'][lv]['mean']
        print(f'{lv:<3}{m["ssim"]:>8.4f}{m["lapVar"] * 1e4:>14.2f}{m["lapVarA"] * 1e4:>11.2f}{m["edgeDensity"]:>10.4f}'
              f'{m["clipRatio"] * 100:>9.2f}%{m["de00Mean"]:>8.2f}{m["changedRatio"] * 100:>7.1f}%')
    print('\n贴图层（7 张脸 × 2 眼，只算睁眼）：')
    for lv in ['b', 'c']:
        rows = [r for r in tex[lv] if r['changed'] > 0]
        if not rows:
            continue
        print(f'  {lv}: SSIM min {min(r["ssim"] for r in rows):.4f} 高频比 min '
              f'{min(r["lapVar"] / max(r["lapVarA"], 1e-9) for r in rows):.2f} 边缘密度比 min '
              f'{min(r["edgeDensity"] / max(r["edgeA"], 1e-9) for r in rows):.2f} 脏边均值 '
              f'{max(r["edgeDirty"]["edgeMeanDelta"] for r in rows):.1f}/255')


if __name__ == '__main__':
    main()
