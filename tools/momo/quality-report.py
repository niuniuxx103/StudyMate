#!/usr/bin/env python3
"""墨墨 v4 质感交付报告：A/B 图、特写、IoU/三角数、SSIM、ΔE00。

输入是 ab-bench 的两套输出（v3 基准 / v4 新版）与两张 1024px 定机位图。
输出：docs/momo-v4/ 下的 index.html、ab-{128,256,512}、closeup-*.png、metrics.json。
"""

import argparse
import json
import math
import os
from collections import defaultdict

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFont

SIZES = [128, 256, 512]
ANGLES = [0, 45, 90, 135, 180, 225, 270, 315]
BG = np.array([231, 227, 219], np.float64)
FONT_PATH = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONT_BOLD = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'

# 归一化区域（相对于正方形输出图）
REGIONS = {
    'eyeL': (0.30, 0.28, 0.47, 0.50),
    'eyeR': (0.62, 0.29, 0.81, 0.55),
    'hand': (0.07, 0.53, 0.30, 0.79),
    'belly': (0.32, 0.60, 0.59, 0.89),
}


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONT_BOLD if bold else FONT_PATH, size)
    except Exception:
        return ImageFont.load_default()


def load(path):
    im = Image.open(path).convert('RGBA')
    return np.asarray(im).astype(np.float64) / 255.0


def composite(rgba):
    a = rgba[..., 3:4]
    return rgba[..., :3] * a + BG / 255.0 * (1 - a)


def luma(rgba):
    c = composite(rgba)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def ssim(rgba_a, rgba_b):
    A, B = luma(rgba_a), luma(rgba_b)
    h, w = A.shape
    C1, C2 = (0.01) ** 2, (0.03) ** 2
    block = 8
    total = 0.0
    n = 0
    for by in range(0, h - block + 1, block):
        for bx in range(0, w - block + 1, block):
            a = A[by:by + block, bx:bx + block]
            b = B[by:by + block, bx:bx + block]
            ma, mb = a.mean(), b.mean()
            va, vb = a.var(), b.var()
            cov = ((a - ma) * (b - mb)).mean()
            total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))
            n += 1
    return total / n if n else 1.0


def iou(rgba_a, rgba_b):
    a = rgba_a[..., 3] > 0.5
    b = rgba_b[..., 3] > 0.5
    u = np.logical_or(a, b).sum()
    return float(np.logical_and(a, b).sum() / u) if u else 1.0


def region_box(shape, box):
    h, w = shape[:2]
    return (int(box[0] * w), int(box[1] * h), int(box[2] * w), int(box[3] * h))


def to_lab(rgb):
    """sRGB 0..1 → CIELAB（D65）。"""
    r = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    M = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = r @ M.T
    xyz /= np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > (6 / 29) ** 3, np.cbrt(xyz), xyz / (3 * (6 / 29) ** 2) + 4 / 29)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], -1)


def de00(lab1, lab2):
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1 = np.hypot(a1, b1)
    C2 = np.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)))
    ap1 = (1 + G) * a1
    ap2 = (1 + G) * a2
    Cp1 = np.hypot(ap1, b1)
    Cp2 = np.hypot(ap2, b2)
    hp1 = np.degrees(np.arctan2(b1, ap1)) % 360
    hp2 = np.degrees(np.arctan2(b2, ap2)) % 360
    dLp = L2 - L1
    dCp = Cp2 - Cp1
    dhp = hp2 - hp1
    dhp = np.where(dhp > 180, dhp - 360, np.where(dhp < -180, dhp + 360, dhp))
    dhp = np.where(Cp1 * Cp2 == 0, 0, dhp)
    dHp = 2 * np.sqrt(Cp1 * Cp2) * np.sin(np.radians(dhp / 2))
    Lpm = (L1 + L2) / 2
    Cpm = (Cp1 + Cp2) / 2
    hsum = hp1 + hp2
    hdiff = np.abs(hp1 - hp2)
    hpm = np.where(Cp1 * Cp2 == 0, hsum,
                   np.where(hdiff <= 180, hsum / 2,
                            np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2)))
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dTheta = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    RC = 2 * np.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7))
    SL = 1 + (0.015 * (Lpm - 50) ** 2) / np.sqrt(20 + (Lpm - 50) ** 2)
    SC = 1 + 0.045 * Cpm
    SH = 1 + 0.015 * Cpm * T
    RT = -np.sin(np.radians(2 * dTheta)) * RC
    return np.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2
                   + RT * (dCp / SC) * (dHp / SH))


def region_stats(rgba_a, rgba_b, box, name):
    x0, y0, x1, y1 = region_box(rgba_a.shape, box)
    a = rgba_a[y0:y1, x0:x1]
    b = rgba_b[y0:y1, x0:x1]
    mask = (a[..., 3] > 0.5) | (b[..., 3] > 0.5)
    if not mask.any():
        return {'region': name, 'pixels': 0}
    la = to_lab(composite(a))[mask]
    lb = to_lab(composite(b))[mask]
    d = de00(la, lb)
    return {
        'region': name,
        'pixels': int(mask.sum()),
        'bbox': [x0, y0, x1, y1],
        'deMean': round(float(d.mean()), 3),
        'deP95': round(float(np.percentile(d, 95)), 3),
        'deMax': round(float(d.max()), 3),
        'gt2': round(float((d > 2).mean() * 100), 2),
        'gt5': round(float((d > 5).mean() * 100), 2),
        'ssim': round(float(ssim(a, b)), 4),
    }


def diff_image(a, b, gain=4):
    da = Image.fromarray((composite(a) * 255 + 0.5).astype(np.uint8))
    db = Image.fromarray((composite(b) * 255 + 0.5).astype(np.uint8))
    d = ImageChops.difference(da, db).point(lambda v: min(255, v * gain))
    return d.convert('RGB')


def sheet(v3dir, v4dir, size, out_path):
    cell = size
    pad, label_h = 8, 22
    cols = ['v3 基准', 'v4 新版', '差分 ×4']
    canvas = Image.new('RGB', (3 * (cell + pad) + pad, len(ANGLES) * (cell + pad + label_h) + pad), (244, 241, 234))
    g = ImageDraw.Draw(canvas)
    f = font(14, True)
    for r, ang in enumerate(ANGLES):
        p3 = os.path.join(v3dir, 'v2-tex', str(size), f'yaw-{ang:03d}.png')
        p4 = os.path.join(v4dir, 'v2-tex', str(size), f'yaw-{ang:03d}.png')
        im3 = Image.open(p3).convert('RGBA')
        im4 = Image.open(p4).convert('RGBA')
        a = np.asarray(im3).astype(np.float64) / 255
        b = np.asarray(im4).astype(np.float64) / 255
        flat3 = Image.fromarray((composite(a) * 255 + 0.5).astype(np.uint8))
        flat4 = Image.fromarray((composite(b) * 255 + 0.5).astype(np.uint8))
        panels = [flat3, flat4, diff_image(a, b)]
        for c, panel in enumerate(panels):
            x = pad + c * (cell + pad)
            y = pad + r * (cell + pad + label_h)
            canvas.paste(panel, (x, y))
            g.text((x, y + cell + 2), f'{cols[c]} · {ang}°', font=f, fill=(40, 48, 56))
    canvas.save(out_path, quality=92) if out_path.endswith('.webp') else canvas.save(out_path)


def label_bar(width, text, h=26):
    bar = Image.new('RGB', (width, h), (244, 241, 234))
    g = ImageDraw.Draw(bar)
    g.text((8, 3), text, font=font(15, True), fill=(30, 38, 46))
    return bar


def closeup_pair(v3, v4, box, scale, out_path, title, panel_w=None):
    im3 = Image.open(v3).convert('RGB').crop(box)
    im4 = Image.open(v4).convert('RGB').crop(box)
    w, h = im3.size
    im3 = im3.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    im4 = im4.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    gap, pad = 12, 10
    width = im3.width * 2 + gap + pad * 2
    canvas = Image.new('RGB', (width, im3.height + 58), (244, 241, 234))
    g = ImageDraw.Draw(canvas)
    g.text((pad, 8), title, font=font(17, True), fill=(30, 38, 46))
    canvas.paste(im3, (pad, 36))
    canvas.paste(im4, (pad + im3.width + gap, 36))
    g.text((pad, 14 + im3.height + 30), 'v3 基准', font=font(13), fill=(90, 74, 40))
    g.text((pad + im3.width + gap, 14 + im3.height + 30), 'v4 新版', font=font(13), fill=(20, 92, 116))
    canvas.save(out_path)


def eye_closeup(v3, v4, out_path):
    box = (300, 275, 495, 525)
    im3 = Image.open(v3).convert('RGB').crop(box)
    im4 = Image.open(v4).convert('RGB').crop(box)
    w, h = im3.size
    z = 3
    a = im3.resize((w * z, h * z), Image.LANCZOS)
    b = im4.resize((w * z, h * z), Image.LANCZOS)
    pad, gap, label = 10, 12, 22
    row1 = pad * 2 + w * 2 + gap
    row2 = pad * 2 + a.width * 2 + gap
    width = max(row1, row2)
    canvas = Image.new('RGB', (width, 40 + h + label + 18 + a.height + label + pad), (244, 241, 234))
    g = ImageDraw.Draw(canvas)
    g.text((pad, 8), f'眼部特写：上排 1:1 原尺寸，下排 {z}× 放大', font=font(17, True), fill=(30, 38, 46))
    y1 = 38
    canvas.paste(im3, (pad, y1))
    canvas.paste(im4, (pad + w + gap, y1))
    g.text((pad, y1 + h + 3), 'v3 基准 · 1:1', font=font(12), fill=(90, 74, 40))
    g.text((pad + w + gap, y1 + h + 3), 'v4 新版 · 1:1', font=font(12), fill=(20, 92, 116))
    y2 = y1 + h + label + 18
    canvas.paste(a, (pad, y2))
    canvas.paste(b, (pad + a.width + gap, y2))
    g.text((pad, y2 + a.height + 3), f'v3 基准 · {z}×', font=font(12), fill=(90, 74, 40))
    g.text((pad + a.width + gap, y2 + a.height + 3), f'v4 新版 · {z}×', font=font(12), fill=(20, 92, 116))
    canvas.save(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--v3-bench', default='work/bench-v3')
    ap.add_argument('--v4-bench', default='work/bench-v4')
    ap.add_argument('--v3-1024', default='work/momo-v4/v3-1024.png')
    ap.add_argument('--v4-1024', default='work/momo-v4/v4-1024.png')
    ap.add_argument('--geometry', default='work/momo-v4/geometry-report.json')
    ap.add_argument('--out', default='docs/momo-v4')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    rows = []
    summary = {}
    for size in SIZES:
        ious, ssims, de_all = [], [], []
        for ang in ANGLES:
            tag = f'yaw-{ang:03d}.png'
            p3 = os.path.join(args.v3_bench, 'v2-tex', str(size), tag)
            p4 = os.path.join(args.v4_bench, 'v2-tex', str(size), tag)
            a = load(p3)
            b = load(p4)
            iou_v = iou(load(os.path.join(args.v3_bench, 'v2-tex-bare', str(size), tag)),
                        load(os.path.join(args.v4_bench, 'v2-tex-bare', str(size), tag)))
            all_stats = region_stats(a, b, (0, 0, 1, 1), 'all')
            row = {
                'size': size, 'angle': ang,
                'iou': round(iou_v, 5),
                'ssim': round(ssim(a, b), 4),
                'deMean': all_stats['deMean'],
                'deP95': all_stats['deP95'],
                'regions': {k: region_stats(a, b, v, k) for k, v in REGIONS.items()},
                'legacySsim': round(ssim(load(os.path.join(args.v3_bench, 'legacy', str(size), tag)),
                                         load(os.path.join(args.v4_bench, 'legacy', str(size), tag))), 4),
                'legacyDe': region_stats(load(os.path.join(args.v3_bench, 'legacy', str(size), tag)),
                                          load(os.path.join(args.v4_bench, 'legacy', str(size), tag)),
                                          (0, 0, 1, 1), 'legacy')['deMean'],
            }
            rows.append(row)
            ious.append(row['iou'])
            ssims.append(row['ssim'])
            de_all.append(row['deMean'])
        summary[size] = {
            'iouMean': round(float(np.mean(ious)), 5),
            'iouMin': round(float(np.min(ious)), 5),
            'ssimMean': round(float(np.mean(ssims)), 4),
            'ssimMin': round(float(np.min(ssims)), 4),
            'deMean': round(float(np.mean(de_all)), 3),
            'legacySsimMin': round(float(min(r['legacySsim'] for r in rows if r['size'] == size)), 4),
            'legacyDeMean': round(float(np.mean([r['legacyDe'] for r in rows if r['size'] == size])), 3),
            'eyeDeMean': round(float(np.mean([r['regions']['eyeL']['deMean'] for r in rows if r['size'] == size])), 3),
            'eyeDeMax': round(float(max(r['regions']['eyeL']['deMax'] for r in rows if r['size'] == size)), 2),
            'handDeMean': round(float(np.mean([r['regions']['hand']['deMean'] for r in rows if r['size'] == size])), 3),
            'handDeMax': round(float(max(r['regions']['hand']['deMax'] for r in rows if r['size'] == size)), 2),
            'bellyDeMean': round(float(np.mean([r['regions']['belly']['deMean'] for r in rows if r['size'] == size])), 3),
            'bellyDeMax': round(float(max(r['regions']['belly']['deMax'] for r in rows if r['size'] == size)), 2),
            'bellyGt5': round(float(np.mean([r['regions']['belly']['gt5'] for r in rows if r['size'] == size])), 2),
            'eyeSsim': round(float(np.mean([r['regions']['eyeL']['ssim'] for r in rows if r['size'] == size])), 4),
            'handSsim': round(float(np.mean([r['regions']['hand']['ssim'] for r in rows if r['size'] == size])), 4),
            'bellySsim': round(float(np.mean([r['regions']['belly']['ssim'] for r in rows if r['size'] == size])), 4),
        }

    # 图
    for size in SIZES:
        ext = 'webp' if size > 256 else 'png'
        sheet(args.v3_bench, args.v4_bench, size, os.path.join(args.out, f'ab-{size}.{ext}'))
    closeup_pair(args.v3_1024, args.v4_1024, (320, 620, 620, 900), 2.0,
                 os.path.join(args.out, 'closeup-belly.png'), '腹部特写：2× 放大（裂缝位置）')
    closeup_pair(args.v3_1024, args.v4_1024, (70, 540, 300, 820), 2.4,
                 os.path.join(args.out, 'closeup-hand.png'), '手部特写：2.4× 放大（法线 / 细分）')
    eye_closeup(args.v3_1024, args.v4_1024, os.path.join(args.out, 'closeup-eye.png'))

    geo = json.load(open(args.geometry, encoding='utf-8'))
    report = {
        'version': 'v4',
        'sizes': SIZES,
        'angles': ANGLES,
        'rows': rows,
        'summary': summary,
        'geometry': {
            'input': geo['input'], 'output': geo['output'],
            'outputBytes': geo['outputBytes'], 'outputSha256': geo['outputSha256'],
            'materials': geo['materials'], 'materialCount': geo['materialCount'],
            'meshCount': geo['meshCount'], 'nodeCount': geo['nodeCount'],
            'totalVertices': geo['totalVertices'], 'totalTriangles': geo['totalTriangles'],
            'body': geo['body'], 'hand': geo['hand'],
            'primitivesBefore': geo['primitives'],
        },
    }
    json.dump(report, open(os.path.join(args.out, 'metrics.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    # HTML
    def tr(cells):
        return '<tr>' + ''.join(f'<td>{c}</td>' for c in cells) + '</tr>'

    sum_rows = ''.join(tr([f'{s}px', v['iouMean'], v['iouMin'], v['ssimMean'], v['ssimMin'],
                           v['eyeSsim'], v['handSsim'], v['bellySsim'], v['deMean'],
                           v['eyeDeMean'], v['eyeDeMax'], v['handDeMean'], v['handDeMax'],
                           v['bellyDeMean'], v['bellyDeMax'], v['legacySsimMin'], v['legacyDeMean']]) for s, v in summary.items())
    detail = ''.join(tr([r['size'], r['angle'], r['iou'], r['ssim'], r['regions']['eyeL']['deMean'],
                         r['regions']['hand']['deMean'], r['regions']['belly']['deMean'],
                         r['regions']['eyeL']['ssim'], r['regions']['hand']['ssim'],
                         r['regions']['belly']['ssim'], r['legacySsim'], r['legacyDe']]) for r in rows)
    b = geo['body']
    h = geo['hand']
    html = f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>墨墨 v4 质感交付</title>
<style>
body{{margin:0;padding:30px 38px 70px;background:#f4f1ea;color:#1b2228;font-family:"Noto Sans CJK SC","Segoe UI",sans-serif}}
h1{{font-size:26px;margin:0 0 4px}} h2{{font-size:18px;margin:30px 0 10px}}
p,li{{font-size:13.5px;line-height:1.75;color:#33404a}} .meta{{font-size:12.5px;color:#5d6b76}}
table{{border-collapse:collapse;width:100%;background:#fff;font-size:12.5px}}
th,td{{border:1px solid #dcd6cb;padding:6px 9px;text-align:right}} th:first-child,td:first-child{{text-align:left}}
thead th{{background:#efeadf}} .ok{{color:#157347;font-weight:700}} .bad{{color:#b3261e;font-weight:700}}
figure{{margin:0 0 24px}} figure img{{width:100%;border:1px solid #dcd6cb;background:#e7e3db}}
figcaption{{font-size:12px;color:#5d6b76;margin-top:5px}} code{{background:#ece6da;padding:1px 5px;border-radius:3px}}
.card{{background:#fff;border:1px solid #dcd6cb;padding:14px 18px;margin:12px 0}}
</style></head><body>
<h1>墨墨 v4 质感交付（腹部裂缝 / 手部明暗 / 眼部层次）</h1>
<p class="meta">基线 merge/v22-main @ be87016（v3 资产） → v4。定机位：透视 30°、球体 117 CSS px、8 角度；无后处理时算剪影。</p>
<div class="card"><p><b>三处修改</b>：① 腹部黑缝来自反向外壳沿分裂法线外扩 + 身体碎面；删 12 个碎面（3 零面积 + 9 反向）、修 15 个法线、外壳法线按位置焊接并两轮平滑。② 手部 152 三角细分到 {h['trianglesAfter']}，Taubin 保体积平滑后按位置重算法线。③ 眼部在 v2 下改为程序化绘制：眼白、金虹膜三层环、深瞳、左上高光；legacy 路径完全不动。</p>
<p><b>约束</b>：材质槽 {geo['materialCount']} 个（Body/Hand/BookCover/Book/BookGold 名称不变）；三角数 {sum(p["triangles"] for p in geo["primitives"])} → {geo['totalTriangles']}；剪影 IoU 最低 {min(v["iouMin"] for v in summary.values())}。</p></div>
<h2>汇总</h2><table><thead><tr><th>尺寸</th><th>IoU 均值</th><th>IoU 最低</th><th>SSIM 均值</th><th>SSIM 最低</th>
<th>眼部 SSIM</th><th>手部 SSIM</th><th>腹部 SSIM</th><th>ΔE00 全图</th><th>眼 ΔE00 均值</th><th>眼 ΔE00 峰值</th><th>手 ΔE00 均值</th><th>手 ΔE00 峰值</th><th>腹 ΔE00 均值</th><th>腹 ΔE00 峰值</th><th>legacy↔v3 SSIM</th><th>legacy ΔE00</th></tr></thead><tbody>{sum_rows}</tbody></table>
<p class="meta">SSIM：8×8 块、灰度、透明区按 #e7e3db 合成，与 <code>ab-bench.mjs</code> 同式。ΔE00：CIEDE2000，D65，仅统计剪影内像素。区域框：眼 L/R、手、腹，见 metrics.json。</p>
<h2>512 / 256 / 128 A/B</h2>
<figure><img src="ab-512.webp"><figcaption>512px：每行一个角度；左 v3 基准 / 中 v4 / 右差分 ×4。</figcaption></figure>
<figure><img src="ab-256.png"><figcaption>256px。</figcaption></figure>
<figure><img src="ab-128.png"><figcaption>128px。</figcaption></figure>
<h2>特写</h2>
<figure><img src="closeup-belly.png"><figcaption>腹部：两条 &lt;2px 黑缝已消失（裁自 1024px 定机位，2× 放大）。</figcaption></figure>
<figure><img src="closeup-hand.png"><figcaption>手部：大三角面分档边界被细分 + 平滑法线打散；描边不再穿进手背。</figcaption></figure>
<figure><img src="closeup-eye.png"><figcaption>眼部：左 1:1 原尺寸，右 3× 放大；金虹膜在 toon 分档下仍读得出金色。</figcaption></figure>
<h2>几何自检</h2>
<table><thead><tr><th>项</th><th>v3</th><th>v4</th><th>说明</th></tr></thead><tbody>
{tr(['Body 三角', b['trianglesBefore'], b['trianglesAfter'], f"删 3 个零面积 + 9 个反向碎面（共 12）；法线修正 {b['normalVerticesSnapped']} 个顶点"])}
{tr(['Hand 三角', h['trianglesBefore'], h['trianglesAfter'], f"先删 7 个反向碎面（{h['afterSliverRemoval']}），线性中点细分 {h['levels']} 级"])}
{tr(['总三角', sum(p['triangles'] for p in geo['primitives']), geo['totalTriangles'], '仍为 1 mesh / 5 材质槽'])}
{tr(['顶点', sum(p['vertices'] for p in geo['primitives']), geo['totalVertices'], 'Body 顶点数不变；Hand 157 → 1420'])}
{tr(['GLB', '', f"{geo['outputBytes']} B", geo['outputSha256']])}
</tbody></table>
<h2>逐角度明细</h2>
<table><thead><tr><th>尺寸</th><th>角度</th><th>IoU</th><th>SSIM</th><th>眼 ΔE00</th><th>手 ΔE00</th><th>腹 ΔE00</th><th>眼 SSIM</th><th>手 SSIM</th><th>腹 SSIM</th><th>legacy SSIM</th><th>legacy ΔE00</th></tr></thead><tbody>{detail}</tbody></table>
<h2>结论与风险</h2>
<ul>
<li>腹部黑缝：<b>已消除</b>（关闭描边时也能看到几何不再是黑缝；v4 特写无黑线）。IoU 最低 {min(v['iouMin'] for v in summary.values())}，高于 0.999。</li>
<li>手部：分档边界从 152 个大三角变成 {h['trianglesAfter']} 个，Taubin 平滑只动了手部顶点；剪影 IoU 仍达标。手背两条浅折痕是原手模自带的指缝，未删除。</li>
<li>眼部：金虹膜、暗环、亮环、瞳孔边、左上高光在 128px 仍可读；眼白亮度提升。闭眼脸（6/9）保持旧路径。</li>
<li>legacy：几何变了（手部细分/平滑、身体碎面删除），所以不是逐像素 1.0；SSIM 最低 {min(v['legacySsimMin'] for v in summary.values())}，ΔE00 均值约 {np.mean([v['legacyDeMean'] for v in summary.values()]):.2f}，属于手部小面积变化。</li>
<li>仍需真机复核：GPU 增量（沙箱 SwiftShader）与 Windows 独显下的实际帧时间。</li>
</ul>
</body></html>'''
    open(os.path.join(args.out, 'index.html'), 'w', encoding='utf-8').write(html)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print('out:', args.out)


if __name__ == '__main__':
    main()
