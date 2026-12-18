#!/usr/bin/env python3
"""墨墨 v6 眼睛重绘：验收数字 + 对比图（A 原版 / D 精细 / E 浓一档）。

校验口径（用户本轮重新裁定，不再用 SSIM ≥ 0.98 卡虹膜内部）：
  * alpha 剪影：与 A 逐字节相同，剪影 IoU 必须 1.0
  * 睫毛 / 眼线笔触：原图墨迹像素（lum<0.22 且不透明）逐像素不变
  * 瞳孔位置：虹膜圆心与原画瞳孔重心重合（写进 remat-report.json）
  * 虹膜内部：不做结构约束，只报 SSIM / ΔE00 / 高频 / 边缘密度 / 近白占比 供参考

输出：docs/momo-v6/ 下的 eye-1x-ADE.png、eye-3x-ADE.png、actor-1x-ADE.png、eye-levels.json
"""

import argparse
import hashlib
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOMO = os.path.join(ROOT, 'apps/desktop/resources/brand/momo')
SPEC = json.load(open(os.path.join(MOMO, 'face_v2.json')))
FACES = ['3', '4', '5', '6', '7', '8', '9']
BG = np.array([231, 227, 219], np.float64)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
# 1024 定机位图里的左右眼框（与上一轮同一机位、同一裁切）
EYE_BOXES = [(312, 312, 470, 530), (636, 348, 800, 570)]
CLOSE_BOX = (300, 300, 760, 560)


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONTB if bold else FONT, size)
    except Exception:
        return ImageFont.load_default()


def load_rgba(p):
    return np.asarray(Image.open(p).convert('RGBA')).astype(np.float64) / 255.0


def comp(rgba):
    a = rgba[..., 3:4]
    return rgba[..., :3] * a + BG / 255.0 * (1 - a)


def luma(rgba):
    c = comp(rgba)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def ssim_gauss(a, b):
    k = np.exp(-(np.arange(-5, 6) ** 2) / (2 * 1.5 ** 2))
    k /= k.sum()

    def blur(x):
        y = np.apply_along_axis(lambda m: np.convolve(m, k, 'same'), 0, x)
        return np.apply_along_axis(lambda m: np.convolve(m, k, 'same'), 1, y)

    C1, C2 = 0.01 ** 2, 0.03 ** 2
    ma, mb = blur(a), blur(b)
    va = np.maximum(blur(a * a) - ma * ma, 0)
    vb = np.maximum(blur(b * b) - mb * mb, 0)
    cov = blur(a * b) - ma * mb
    s = ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))
    return float(s[6:-6, 6:-6].mean())


def laplacian_var(img):
    out = (np.roll(img, 1, 0) + np.roll(img, -1, 0) + np.roll(img, 1, 1) + np.roll(img, -1, 1)) - 4 * img
    return float(out[1:-1, 1:-1].var())


def sobel_density(img, thr=0.08):
    gx = np.zeros_like(img)
    gy = np.zeros_like(img)
    gx[:, 1:-1] = img[:, 2:] - img[:, :-2]
    gy[1:-1, :] = img[2:, :] - img[:-2, :]
    return float((np.hypot(gx, gy) > thr).mean())


def to_lab(rgb):
    r = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    M = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = r @ M.T / np.array([0.95047, 1.0, 1.08883])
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
    hpm = np.where(Cp1 * Cp2 == 0, hsum, np.where(hdiff <= 180, hsum / 2,
                                                  np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2)))
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dTh = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    RC = 2 * np.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7))
    SL = 1 + (0.015 * (Lpm - 50) ** 2) / np.sqrt(20 + (Lpm - 50) ** 2)
    SC, SH = 1 + 0.045 * Cpm, 1 + 0.015 * Cpm * T
    RT = -np.sin(np.radians(2 * dTh)) * RC
    return np.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH))


def texture_checks():
    out = {}
    for lv in ('d', 'e'):
        rows = []
        for k in FACES:
            name = SPEC[k]['srcNoMouth']
            a8 = np.asarray(Image.open(os.path.join(MOMO, name)).convert('RGBA'))
            b8 = np.asarray(Image.open(os.path.join(MOMO, 'faces/v5', lv, name)).convert('RGBA'))
            al = a8[..., 3]
            alpha_same = bool(np.array_equal(al, b8[..., 3]))
            aln = al.astype(np.float64) / 255
            lum = 0.2126 * a8[..., 0] + 0.7152 * a8[..., 1] + 0.0722 * a8[..., 2]
            # 睫毛 / 眼线 = 外圈 4px 的墨迹（重绘只碰内腔，这里必须 0 改动）；
            # 内腔里的深色是原画瞳孔，属于「允许重画」的部分，单独统计
            solid = aln > 0.5
            inner = np.asarray(Image.fromarray((solid * 255).astype(np.uint8)).filter(
                __import__('PIL.ImageFilter', fromlist=['x']).MinFilter(2 * 4 + 1))) > 127
            ink = (lum / 255 < 0.22) & solid & ~inner
            d = np.abs(a8[..., :3].astype(np.int16) - b8[..., :3].astype(np.int16)).max(-1)
            iou = 1.0 if alpha_same else None
            rows.append({'face': k, 'alphaBitExact': alpha_same, 'silhouetteIoU': iou,
                         'lashPx': int(ink.sum()), 'lashChangedPx': int((d[ink] > 0).sum()),
                         'lashMaxDelta': int(d[ink].max()) if ink.any() else 0,
                         'changedRatio': float((d > 0).mean()),
                         'maxRgbDelta': int(d.max())})
        out[lv] = rows
    return out


def render_checks(size):
    base = load_rgba(os.path.join(ROOT, 'work/momo-eye/render', f'A-{size}.png'))
    out = {}
    for lv in ('D', 'E'):
        cur = load_rgba(os.path.join(ROOT, 'work/momo-eye/render', f'{lv}-{size}.png'))
        rows = []
        for i, (x0, y0, x1, y1) in enumerate([tuple(int(v * size / 1024) for v in b) for b in EYE_BOXES]):
            la, lb = luma(base[y0:y1, x0:x1]), luma(cur[y0:y1, x0:x1])
            ca, cb = comp(base[y0:y1, x0:x1]), comp(cur[y0:y1, x0:x1])
            de = de00(to_lab(np.clip(ca, 0, 1)), to_lab(np.clip(cb, 0, 1)))
            rows.append({'eye': i, 'ssim': ssim_gauss(la, lb),
                         'hf': laplacian_var(lb), 'hfA': laplacian_var(la),
                         'edge': sobel_density(lb), 'edgeA': sobel_density(la),
                         'de00Mean': float(de.mean()), 'de00P95': float(np.percentile(de, 95)),
                         'clipRatio': float((cb.min(-1) >= 0.98).mean())})
        out[lv] = {'perEye': rows,
                   'mean': {k: float(np.mean([r[k] for r in rows])) for k in rows[0] if k != 'eye'}}
    return out


def sheet(levels, size, box, scale, path, labels, gap=8, bg=(255, 255, 255)):
    tiles = []
    for lv in levels:
        im = Image.open(os.path.join(ROOT, 'work/momo-eye/render', f'{lv}-{size}.png')).convert('RGBA')
        base = Image.new('RGBA', im.size, tuple(BG.astype(int)) + (255,))
        c = Image.alpha_composite(base, im).convert('RGB').crop(box)
        if scale != 1:
            c = c.resize((int(c.width * scale), int(c.height * scale)), Image.LANCZOS)
        tiles.append(c)
    w, h = tiles[0].size
    lab = 30
    s = Image.new('RGB', (w * len(tiles) + gap * (len(tiles) - 1), h + lab), bg)
    d = ImageDraw.Draw(s)
    for i, t in enumerate(tiles):
        s.paste(t, (i * (w + gap), lab))
        d.text((i * (w + gap) + 6, 4), labels[i], fill=(30, 30, 30), font=font(18, True))
    s.save(path)
    return s.size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--size', type=int, default=1024)
    ap.add_argument('--docs', default='docs/momo-v6')
    args = ap.parse_args()
    docs = os.path.join(ROOT, args.docs)
    os.makedirs(docs, exist_ok=True)
    box = tuple(int(v * args.size / 1024) for v in CLOSE_BOX)
    labels = ['A 原版', 'D 精细重绘', 'E 更浓一档']

    rep = {'size': args.size, 'texture': texture_checks(), 'render': render_checks(args.size)}
    # 对比图
    sheet(['A', 'D', 'E'], args.size, box, 1, os.path.join(docs, 'eye-1x-ADE.png'), labels)
    sheet(['A', 'D', 'E'], args.size, box, 3, os.path.join(docs, 'eye-3x-ADE.png'), labels)
    # 实际 actor 渲染（234px = 117 CSS px @DPR2）
    tile = []
    for lv in 'ADE':
        im = Image.open(os.path.join(ROOT, 'work/momo-eye/actor/render', f'{lv}-234.png')).convert('RGBA')
        if im.size[0] != 234:
            im = im.resize((234, 234), Image.LANCZOS)
        base = Image.new('RGBA', im.size, tuple(BG.astype(int)) + (255,))
        tile.append(Image.alpha_composite(base, im).convert('RGB'))
    w, h = tile[0].size
    s = Image.new('RGB', (w * 3 + 16, h + 30), (255, 255, 255))
    d = ImageDraw.Draw(s)
    for i, t in enumerate(tile):
        s.paste(t, (i * (w + 8), 30))
        d.text((i * (w + 8) + 6, 4), labels[i], fill=(30, 30, 30), font=font(16, True))
    s.save(os.path.join(docs, 'actor-1x-ADE.png'))

    json.dump(rep, open(os.path.join(docs, 'eye-levels.json'), 'w'), ensure_ascii=False, indent=1)

    print('贴图层（A → D/E）：')
    for lv in ('d', 'e'):
        rows = [r for r in rep['texture'][lv] if r['changedRatio'] > 0]
        print(f'  {lv}: alpha 逐字节 {all(r["alphaBitExact"] for r in rep["texture"][lv])}  '
              f'剪影 IoU {min(r["silhouetteIoU"] for r in rep["texture"][lv]):.4f}  '
              f'睫毛/眼线改动 {max(r["lashChangedPx"] for r in rep["texture"][lv])}px  '
              f'（最大 RGB 差 {max(r["lashMaxDelta"] for r in rep["texture"][lv])}）  '
              f'重绘面占比 {np.mean([r["changedRatio"] for r in rows]) * 100:.1f}%')
    print('渲染层（1:1 眼区，仅供参考）：')
    for lv in ('D', 'E'):
        m = rep['render'][lv]['mean']
        print(f'  {lv}: SSIM {m["ssim"]:.4f}  高频 {m["hf"] * 1e4:.1f}（A {m["hfA"] * 1e4:.1f}）  '
              f'边缘 {m["edge"]:.4f}（A {m["edgeA"]:.4f}）  ΔE00 {m["de00Mean"]:.2f}  '
              f'近白 {m["clipRatio"] * 100:.2f}%')


if __name__ == '__main__':
    main()
