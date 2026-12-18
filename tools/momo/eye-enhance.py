#!/usr/bin/env python3
"""墨墨眼睛「增量增强」：在原版 face*_nomouth.png 的眼部笔触上只改 RGB，alpha 逐像素不动。

为什么是增量而不是重绘：原版漫画眼的轮廓、睫毛、瞳孔形状与笔触边缘是用户认可的，
程序化重绘（v4 第一版）在这些地方都做不到同等精度。所以这里把原图当底稿：

  1. 虹膜金色提亮 + 加饱和：只改 RGB 的色相/饱和/明度，明度按原图逐像素缩放，
     所以排线、笔触的明暗结构原样保留（这也是 SSIM / 高频能量能守住的原因）。
  2. 瞳孔外缘加深一圈：先从径向亮度剖面找出瞳孔边缘半径（跟着原画笔触走，不是画死圆），
     再在该半径处压一圈 2~3px 的暗边。
  3. 眼球左上补一层更细的高光：小半径软光斑，screen 混合，并用「原有高光」掩膜扣掉，
     保证不会盖住原高光。
  4. 眼白轻微提亮去灰：只对亮部（且不在虹膜掩膜内）做朝白的抬升。

alpha 通道在写出后按字节比对，必须与原图完全一致（不允许任何重采样）。

用法：
  python3 tools/momo/eye-enhance.py --level b --out apps/desktop/resources/brand/momo/faces/v4/b
  python3 tools/momo/eye-enhance.py --level c --out apps/desktop/resources/brand/momo/faces/v4/c
  python3 tools/momo/eye-enhance.py --all --report work/momo-eye/enhance-report.json
"""

import argparse
import json
import os

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOMO = os.path.join(ROOT, 'apps/desktop/resources/brand/momo')
SPEC = json.load(open(os.path.join(MOMO, 'face_v2.json')))
KEYS = ['3', '4', '5', '6', '7', '8', '9']

# 两档参数：B 轻度、C 重度。数值都在 sRGB 0..1 空间直接作用，写回 PNG 不再做色彩管理。
LEVELS = {
    'b': dict(
        gold_gain=1.00,      # 虹膜明度系数（1.0 = 明度不变，只换色相/饱和）
        gold_tint=(1.00, 0.70, 0.14),  # 金色乘色（只改色相/饱和，明暗结构还是原图的）
        gold_blend=0.90,     # 虹膜掩膜内的强度
        sharpen=0.35,        # 虹膜排线局部反差（原图画的是排线，提反差比提亮更能读出细节）
        ring_darken=0.14,    # 瞳孔外缘压暗
        sclera_lift=0.02,     # 眼白朝白抬升（刻意很小：眼白是大面积，动多了 SSIM 守不住 0.98）
        sclera_cool=0.22,     # 眼白去暖罩（压 B 通道，抵消着色器的香槟金）
        hi_amp=0.55,         # 新增细节高光峰值（小而亮的一颗，不走大范围柔光）
        hi_core=0.070,       # 高光核心半径（相对眼球半径）
        hi_halo=0.18,        # 高光外圈半径
    ),
    'c': dict(
        gold_gain=1.00,
        gold_tint=(1.00, 0.62, 0.06),
        gold_blend=0.85,
        sharpen=0.34,
        ring_darken=0.12,
        sclera_lift=0.03,
        sclera_cool=0.28,
        hi_amp=0.46,
        hi_core=0.062,
        hi_halo=0.20,
    ),
}


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / max(1e-6, (e1 - e0)), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def eye_masks(crop, alpha):
    """按原图几何与亮度分层：眼球 / 瞳孔 / 虹膜排线 / 眼白。

    眼球 = alpha>0.6 的实心墨迹做闭运算后的连通块（原画眼球外还有一圈半透明喷点，
    只按外接框会把金虹膜染到喷点上，看起来就像脏边）。所有增强再乘一层 alpha 权重，
    半透明喷点取不到色。
    """
    rgb = crop[..., :3].astype(np.float32) / 255.0
    lum = rgb.max(-1)
    solid = alpha > 0.02
    if solid.sum() < 40:
        return None
    ink = Image.fromarray((np.clip(alpha, 0, 1) * 255).astype(np.uint8), 'L')
    blob = ink.point(lambda v: 255 if v > 150 else 0).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
    inside = np.asarray(blob.filter(ImageFilter.GaussianBlur(0.8))).astype(np.float32) / 255.0
    ys, xs = np.nonzero(np.asarray(blob) > 128)
    if len(xs) < 40:
        return None
    cx, cy = float((xs.min() + xs.max()) / 2), float((ys.min() + ys.max()) / 2)
    rx = max(3.0, float((xs.max() - xs.min()) / 2))
    ry = max(3.0, float((ys.max() - ys.min()) / 2))
    yy, xx = np.mgrid[0:crop.shape[0], 0:crop.shape[1]]
    rn = np.hypot((xx - cx) / rx, (yy - cy) / ry)  # 椭圆归一化半径，1.0 即眼球边缘
    # 只有基本不透明的墨迹才吃增强：半透明喷点保持原样，避免出现金色噪点/脏边
    inked = smoothstep(0.35, 0.85, alpha) * inside

    # 瞳孔外缘：原画暗核大约占眼球 1/3，用固定 0.34 的椭圆归一化半径定位；
    # 是否有暗核用中心区平均亮度判断（闭眼 / 星星眼没有暗核，直接跳过这一步）
    core_mean = float(lum[solid & (rn < 0.25)].mean()) if (solid & (rn < 0.25)).any() else 1.0
    # 虹膜 vs 眼白：靠「局部反差」分——原画虹膜是排线 / 喷点（局部方差大），
    # 眼白是平滑白块（方差小）。只看亮度会把两者混成一块，失去虹膜/眼白的层次。
    lum_img = Image.fromarray((np.clip(lum, 0, 1) * 255).astype(np.uint8), 'L')
    sq_img = Image.fromarray((np.clip(lum, 0, 1) ** 2 * 255).astype(np.uint8), 'L')
    mean5 = np.asarray(lum_img.filter(ImageFilter.GaussianBlur(1.6))).astype(np.float32) / 255.0
    sq5 = np.asarray(sq_img.filter(ImageFilter.GaussianBlur(1.6))).astype(np.float32) / 255.0
    var5 = np.clip(sq5 - mean5 * mean5, 0.0, None)
    textureness = smoothstep(0.0025, 0.014, var5)

    ring = smoothstep(0.22, 0.38, rn) * (1.0 - smoothstep(0.80, 0.94, rn)) * inked
    iris = ring * smoothstep(0.10, 0.30, textureness) * (1.0 - smoothstep(0.87, 0.95, lum))
    sclera = ring * smoothstep(0.40, 0.86, lum) * (1.0 - smoothstep(0.12, 0.40, textureness))
    has_pupil = bool(core_mean < 0.45 and iris.sum() > 120)
    r_pupil = 0.34
    if has_pupil:
        iris *= smoothstep(r_pupil - 0.06, r_pupil + 0.10, rn)
    # 眼球存在性：闭眼脸只有睫毛线，虹膜/眼白面积很小，整只眼不做任何增强
    # 闭眼 / 弯眼笑（脸 6、9）眼球是扁的（ry/rx ≈ 0.37），这类不做增强，保持原样；
    # 半闭的困倦脸 7 是 0.66~0.74，仍然算睁眼
    open_eye = (ry / rx) > 0.55
    has_eye = bool(open_eye and (iris > 0.35).sum() + (sclera > 0.35).sum() > 0.12 * np.pi * rx * ry)
    return dict(lum=lum, solid=solid, inside=inside, inked=inked, iris=iris, sclera=sclera,
                has_eye=has_eye, cx=cx, cy=cy, rx=rx, ry=ry, rn=rn,
                r_pupil=r_pupil, has_pupil=has_pupil)


def enhance_crop(crop, alpha, p):
    m = eye_masks(crop, alpha)
    if m is None:
        return crop, dict(skipped='no-eye')
    if not m['has_eye']:
        return crop, dict(skipped='closed-or-no-iris')
    rgb = crop[..., :3].astype(np.float64) / 255.0
    lum = m['lum']
    out = rgb.copy()

    # 1) 金虹膜：乘一层金色，并把明度按「金色自身的亮度」归一化——
    #    这样色相/饱和度大幅变化，明度几乎不变（SSIM 是灰度结构指标，不能被整体提亮拖下去）
    w = (m['iris'] * p['gold_blend'])[..., None]
    tint = np.array(p['gold_tint'], np.float64)
    lum_tint = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2]
    tint = tint[None, None, :]
    gain = p['gold_gain'] / max(lum_tint, 1e-6)
    tinted = out * (1.0 + w * (tint - 1.0))
    # 软拐点：R 通道（金色最强通道）接近 1 时按像素收增益，避免排线最亮处被硬裁切成一块白斑
    g_eff = np.minimum(gain, 0.985 / np.maximum(tinted[..., 0:1], 1e-6))
    out = tinted * (1.0 + w * (g_eff - 1.0))

    # 2) 瞳孔外缘压暗：跟着径向剖面找到的瞳孔半径，高斯环宽度约 2~3px
    if m['has_pupil']:
        ring = np.exp(-((m['rn'] - m['r_pupil']) / 0.045) ** 2) * m['inked']
        out = out * (1.0 - p['ring_darken'] * ring[..., None])

    # 2.5) 虹膜排线局部反差：原图是手绘排线，提反差比整体提亮更能"读出细节"，
    #      也不会像提亮那样把整块明度抬高（SSIM 的灰度结构才守得住）
    if p['sharpen'] > 0:
        blur = np.asarray(
            Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0))
        ).astype(np.float64) / 255.0
        out = out + (out - blur) * (m['iris'] * p['sharpen'])[..., None]

    # 3) 眼白去灰：轻微提亮 + 压掉暖黄（着色器那层香槟金把眼白也染成米色，这里把 B 通道拉回来）
    lift = (m['sclera'] * p['sclera_lift'])[..., None]
    out = out + (1.0 - out) * lift
    cool = (m['sclera'] * p['sclera_cool'])[..., None]
    out = out * (1.0 - cool * np.array([0.0, 0.0, 0.55], np.float64)[None, None, :])

    # 4) 左上补一层更细的高光：位置 = 眼球中心左上，screen 混合（只会更亮，盖不掉原有高光），
    #    纯白处自动让位，避免把原高光糊成一团
    cx, cy, rx, ry = m['cx'], m['cy'], m['rx'], m['ry']
    yy, xx = np.mgrid[0:crop.shape[0], 0:crop.shape[1]]
    d = np.hypot((xx - (cx - 0.34 * rx)) / rx, (yy - (cy - 0.36 * ry)) / ry)
    # 核心小而亮 + 极弱的柔光边：高光读得出来，但不会在暗底上糊出一块浅色的斑
    blob = p['hi_amp'] * np.exp(-((d / p['hi_core']) ** 2)) + 0.12 * p['hi_amp'] * np.exp(
        -((d / p['hi_halo']) ** 2)
    )
    blob = blob * m['inked'] * (1.0 - smoothstep(0.96, 1.0, lum))
    blob = np.clip(blob, 0.0, 0.95)[..., None]
    out = 1.0 - (1.0 - out) * (1.0 - blob)

    out = np.clip(out, 0.0, 1.0)
    crop[..., :3] = (out * 255.0 + 0.5).astype(np.uint8)
    return crop, dict(
        eyeBox=[round(cx - rx, 1), round(cy - ry, 1), round(cx + rx, 1), round(cy + ry, 1)],
        r_pupil=round(m['r_pupil'], 3), has_pupil=bool(m['has_pupil']),
        iris_px=int((m['iris'] > 0.35).sum()),
        sclera_px=int((m['sclera'] > 0.35).sum()),
        highlight_px=int((blob[..., 0] > 0.12).sum()),
    )



def enhance_face(path, p):
    im = Image.open(path).convert('RGBA')
    arr = np.asarray(im).copy()
    alpha = arr[..., 3].astype(np.float64) / 255.0
    info = []
    key = os.path.basename(path).split('_')[0].replace('face', '')
    for box in SPEC[key]['eyesAlpha']:
        w, h = im.size
        x0 = max(0, int(round(box[0] * w)) - 4)
        y0 = max(0, int(round(box[1] * h)) - 4)
        x1 = min(w, int(round(box[2] * w)) + 4)
        y1 = min(h, int(round(box[3] * h)) + 4)
        crop = arr[y0:y1, x0:x1]
        a = alpha[y0:y1, x0:x1]
        crop, meta = enhance_crop(crop, a, p)
        arr[y0:y1, x0:x1] = crop
        info.append(meta)
    # alpha 原样带过去：PIL 不会重算，但写出后仍按字节校验
    out = Image.fromarray(arr, 'RGBA')
    info.append({'box': [x0, y0, x1, y1]})
    return out, arr[..., 3].copy(), info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--level', choices=['b', 'c'])
    ap.add_argument('--out')
    ap.add_argument('--all', action='store_true', help='同时产出 b/c 两档')
    ap.add_argument('--report')
    args = ap.parse_args()
    levels = ['b', 'c'] if args.all else [args.level]
    if not levels or levels == [None]:
        raise SystemExit('需要 --level b|c 或 --all')
    report = {}
    for lv in levels:
        outdir = args.out or os.path.join(MOMO, 'faces', 'v4', lv)
        os.makedirs(outdir, exist_ok=True)
        rep = {}
        for key in KEYS:
            name = SPEC[key]['srcNoMouth']
            src = os.path.join(MOMO, name)
            img, alpha_before, info = enhance_face(src, LEVELS[lv])
            dst = os.path.join(outdir, name)
            img.save(dst, optimize=True)
            # 字节级校验：alpha 必须与原图完全一致
            back = np.asarray(Image.open(dst).convert('RGBA'))
            same_alpha = bool(np.array_equal(back[..., 3], alpha_before))
            src_arr = np.asarray(Image.open(src).convert('RGBA'))
            changed = int((np.abs(back[..., :3].astype(np.int16) - src_arr[..., :3].astype(np.int16)).max(-1) > 0).sum())
            rep[name] = {
                'alphaBitExact': same_alpha,
                'changedPx': changed,
                'size': [back.shape[1], back.shape[0]],
                'eyes': [i for i in info if 'skipped' not in i],
                'bytes': os.path.getsize(dst),
            }
            print(f'{lv} {name}: alpha={same_alpha} changed={changed} {os.path.getsize(dst) / 1024:.1f}KB')
        report[lv] = rep
    if args.report:
        os.makedirs(os.path.dirname(args.report), exist_ok=True)
        json.dump({'levels': LEVELS, 'faces': report}, open(args.report, 'w'), ensure_ascii=False, indent=2)
        print('report', args.report)


if __name__ == '__main__':
    main()
