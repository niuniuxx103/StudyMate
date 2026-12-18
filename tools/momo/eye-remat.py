#!/usr/bin/env python3
"""墨墨 v6 眼睛重绘材质（D 精细 / E 浓一档）—— 保结构，只换眼内材质。

边界（用户重新裁定）：
  * 必须原样保留：alpha 剪影、睫毛与眼线笔触、瞳孔轮廓位置、眼在脸部的定位。
  * 允许重画：虹膜内部（径向纹理、金→琥珀→深褐分层、亮环暗环、渐变瞳孔）、
    高光（主高光 + 二次反射 + 湿润感）、眼睑投影与睫毛根部 AO、眼白通透。

做法：
  1. 取每只眼的 alpha 形状，内缩 4px 得到「眼内腔」：外圈 4px 的睫毛 / 眼线笔触
     一律不动（这是硬边界），内腔才允许重画。
  2. 原画的大块白色（眼白弧）与独立的白色高光块用连通域分开：最大的一块是眼白，
     其余小块的形状原样保留、贴回重绘结果上，避免把用户认可的原有高光弄丢。
  3. 内腔在 4× 超采样画布上重绘：眼白（微冷白 + 上眼睑投影 + 接触暗部）
     → 虹膜（球面着色 + 径向纤维 + 亮环 + limbal 暗环 + 眼睑投影）
     → 瞳孔（渐变深褐 + 暖褐外缘，不是纯黑）→ 主高光 / 二次反射 / 湿润弧
     → 睫毛根 AO。再 area 降采样。
  4. 只把结果写回内腔（1px 羽化），alpha 逐字节拷贝。

用法：
  python3 tools/momo/eye-remat.py --all --report work/momo-eye/remat-report.json
  python3 tools/momo/eye-remat.py --face 3 --level d
"""

import argparse
import hashlib
import json
import os

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MOMO = os.path.join(ROOT, 'apps/desktop/resources/brand/momo')
SPEC = json.load(open(os.path.join(MOMO, 'face_v2.json')))
KEYS = ['3', '4', '5', '6', '7', '8', '9']
SS = 4           # 超采样倍数
RIM_PX = 4       # 外圈保留的笔触宽度（睫毛 / 眼线）

LEVELS = {
    'd': dict(
        iris_gold=(1.00, 0.82, 0.34), iris_mid=(0.90, 0.62, 0.17),
        iris_deep=(0.56, 0.34, 0.10), iris_edge=(0.26, 0.15, 0.05),
        limbal=(0.07, 0.045, 0.020), collarette=(1.00, 0.90, 0.56),
        pupil_c=(0.052, 0.032, 0.018), pupil_e=(0.165, 0.105, 0.052),
        pupil_rim=(0.34, 0.19, 0.08),
        pupil_r=0.32, coll_r=0.47, fiber=0.42, light=0.55, metal=0.15,
        hi_main=0.95, hi_main_r=0.13, hi_sec=0.55, hi_wet=0.20,
        lid_shadow=0.17, root_ao=0.32,
        sclera=(0.968, 0.974, 0.982), sclera_shade=0.18,
        iris_fill=0.86, keep_hi=0.92,
    ),
    'e': dict(
        iris_gold=(1.00, 0.90, 0.52), iris_mid=(0.98, 0.72, 0.24),
        iris_deep=(0.62, 0.38, 0.11), iris_edge=(0.28, 0.16, 0.05),
        limbal=(0.06, 0.038, 0.016), collarette=(1.00, 0.96, 0.74),
        pupil_c=(0.034, 0.022, 0.013), pupil_e=(0.130, 0.082, 0.040),
        pupil_rim=(0.40, 0.22, 0.09),
        pupil_r=0.30, coll_r=0.46, fiber=0.50, light=0.62, metal=0.20,
        hi_main=1.00, hi_main_r=0.15, hi_sec=0.62, hi_wet=0.26,
        lid_shadow=0.20, root_ao=0.36,
        sclera=(0.980, 0.985, 0.990), sclera_shade=0.22,
        iris_fill=0.90, keep_hi=0.90,
    ),
}


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / max(1e-6, (e1 - e0)), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lum_of(rgb):
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def erode(mask, r):
    if r <= 0:
        return mask
    img = Image.fromarray((mask * 255).astype(np.uint8))
    return np.asarray(img.filter(ImageFilter.MinFilter(2 * r + 1))) > 127


def dilate(mask, r):
    if r <= 0:
        return mask
    img = Image.fromarray((mask * 255).astype(np.uint8))
    return np.asarray(img.filter(ImageFilter.MaxFilter(2 * r + 1))) > 127


def components(mask, min_area=1):
    """4 邻域连通域（图很小，直接 BFS）。"""
    h, w = mask.shape
    seen = np.zeros_like(mask, bool)
    out = []
    for y in range(h):
        for x in range(w):
            if not mask[y, x] or seen[y, x]:
                continue
            stack = [(y, x)]
            seen[y, x] = True
            cur = []
            while stack:
                cy, cx = stack.pop()
                cur.append((cy, cx))
                for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
            if len(cur) >= min_area:
                m = np.zeros_like(mask, bool)
                ys = [p[0] for p in cur]
                xs = [p[1] for p in cur]
                m[ys, xs] = True
                out.append(m)
    return out


def interp_stops(t, stops):
    out = np.zeros(t.shape + (3,), np.float64)
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        m = (t >= t0) & (t <= t1)
        if m.any():
            f = ((t[m] - t0) / max(1e-6, t1 - t0))[..., None]
            out[m] = np.array(c0)[None, :] * (1 - f) + np.array(c1)[None, :] * f
    return out


def iris_params(pupil, interior, p):
    """虹膜圆心对齐原画瞳孔重心（瞳孔位置是硬边界），半径按眼内腔尺寸取。"""
    ys, xs = np.nonzero(interior)
    ih = ys.max() - ys.min() + 1
    xs2, ys2 = np.nonzero(interior)
    iw = xs2.max() - xs2.min() + 1
    py, px = np.nonzero(pupil)
    if len(py):
        cy, cx = py.mean(), px.mean()
        rp = np.sqrt(len(py) / np.pi)
    else:
        cy, cx = ys.mean(), xs.mean()
        rp = 0.18 * ih
    if ih < 0.72 * iw:
        r = 0.44 * iw          # 半闭眼：按宽度定，纵向靠内腔裁切
    else:
        r = min(0.36 * iw, 0.44 * ih)
    return dict(icx=float(cx), icy=float(cy), r=r, rp=float(rp))


def paint_eye(crop, interior, iris_zone, sclera_zone, keep_hi, ip, p):
    """在 4× 画布重绘内腔：眼白画在原画亮处，虹膜画在原画黑眼球处。"""
    h, w = crop.shape[:2]
    H, W = h * SS, w * SS

    def up(mask, blur=0.0):
        img = Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR)
        if blur:
            img = img.filter(ImageFilter.GaussianBlur(blur * SS))
        return np.asarray(img).astype(np.float64) / 255.0

    in_hi = up(interior, 0.7)
    scl_m = up(sclera_zone, 0.7)
    keep_hi = up(keep_hi, 0.5)
    ink = (crop[..., 3] > 0.5) & (lum_of(crop[..., :3]) < 0.22)
    ink_hi = up(ink)

    r, icx, icy = ip['r'], ip['icx'], ip['icy']
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64) / SS
    dx, dy = (xx - icx) / (r * 1.02), (yy - icy) / (r * 0.99)
    d = np.clip(np.hypot(dx, dy), 0, 1.2)
    ang = np.arctan2(dy, dx)

    # ---- 眼白：微冷白 + 上眼睑投影 + 靠近虹膜的接触暗部
    ys, xs = np.nonzero(interior)
    iy0, ih = ys.min(), ys.max() - ys.min() + 1
    top = np.clip((yy - (iy0 + 0.04 * ih)) / max(1.0, 0.40 * ih), 0, 1)
    sclera = np.array(p['sclera'])[None, None, :] * np.ones((H, W, 3))
    sclera *= (1.0 - p['sclera_shade'] * (1.0 - top))[..., None]
    sclera *= (1.0 - 0.14 * (1.0 - smoothstep(1.02, 1.30, d)))[..., None]

    # ---- 虹膜：球面着色 + 径向纤维 + 亮环 + limbal + 下缘透光
    nz = np.sqrt(np.clip(1.0 - d * d, 0, 1))
    Lv = np.array([-0.46, -0.62, 0.64])
    Lv = Lv / np.linalg.norm(Lv)
    ndl = np.clip(dx * Lv[0] + dy * Lv[1] + nz * Lv[2], 0, 1)
    shade = (1.0 - p['light']) + p['light'] * ndl
    base = interp_stops(np.clip(d, 0, 1), [(0.00, p['iris_gold']), (0.30, p['iris_mid']),
                                           (0.62, p['iris_deep']), (0.87, p['iris_edge']),
                                           (1.00, p['limbal'])])
    fib = np.exp(-((np.mod(ang * 30.0 / (2 * np.pi), 1.0) - 0.5) / 0.24) ** 2)
    fib_b = np.exp(-((np.mod(ang * 71.0 / (2 * np.pi) + 0.37, 1.0) - 0.5) / 0.18) ** 2)
    env = smoothstep(0.10, 0.30, d) * (1.0 - smoothstep(0.74, 0.99, d))
    base *= (1.0 + p['fiber'] * (fib - 0.45) * env - 0.16 * p['fiber'] * fib_b * env)[..., None]
    ring = np.exp(-((d - p['coll_r']) / 0.045) ** 2) * smoothstep(0.10, 0.24, d)
    base += np.array(p['collarette'])[None, None, :] * (0.42 * ring)[..., None] * shade[..., None]
    iris = base * shade[..., None]
    lid = smoothstep(0.0, 0.62, -dy) * smoothstep(0.28, 1.05, d)
    iris *= (1.0 - p['lid_shadow'] * lid)[..., None]
    iris *= (1.0 - 0.62 * smoothstep(0.86, 1.0, d))[..., None]
    glowlo = np.exp(-((d - 0.90) / 0.085) ** 2) * smoothstep(0.0, 0.85, dy)
    iris += np.array([0.55, 0.36, 0.12])[None, None, :] * (0.30 * glowlo)[..., None]
    u = -0.50 * dx - 0.80 * dy
    band = np.exp(-((u - 0.52) / 0.30) ** 2) * (1.0 - smoothstep(0.86, 1.0, d))
    iris += np.array([1.00, 0.93, 0.72])[None, None, :] * (p['metal'] * band)[..., None]

    # ---- 瞳孔：渐变深褐 + 暖褐外缘
    rp = p['pupil_r']
    pd = np.clip(d / rp, 0, 1)
    pup = interp_stops(pd, [(0.0, p['pupil_c']), (1.0, p['pupil_e'])])
    pup *= (0.88 + 0.12 * (1.0 - pd))[..., None]
    pup += np.array(p['pupil_rim'])[None, None, :] * (0.34 * np.exp(-((d - rp * 1.06) / 0.032) ** 2))[..., None]
    pmask = (1.0 - smoothstep(rp * 1.00, rp * 1.07, d))[..., None]
    iris = iris * (1.0 - pmask) + pup * pmask

    # ---- 高光：小硬核 + 柔晕、二次反射、湿润弧
    hx, hy = icx - 0.26 * r, icy - 0.30 * r
    dm = np.hypot(xx - hx, yy - hy) / (0.070 * r)
    main = np.exp(-(dm / 0.62) ** 2) * 0.95 + np.exp(-(dm / 1.9) ** 2) * 0.10
    sx, sy = icx + 0.34 * r, icy + 0.40 * r
    ds = np.hypot(xx - sx, yy - sy) / (0.055 * r)
    sec = np.exp(-(ds / 0.70) ** 2) * p['hi_sec']
    wet = (smoothstep(0.80, 0.93, d) * (1.0 - smoothstep(0.93, 1.01, d))
           * smoothstep(0.10, 0.65, dy) * (0.5 + 0.5 * np.cos(ang - np.pi / 2)) ** 2) * p['hi_wet']

    out = sclera * scl_m[..., None] + iris * (1.0 - scl_m[..., None])
    out = out + np.array([1.0, 0.99, 0.96])[None, None, :] * main[..., None] * (1.0 - scl_m[..., None])
    out = out + np.array([0.88, 0.94, 1.0])[None, None, :] * sec[..., None] * (1.0 - scl_m[..., None])
    out = out + np.array([1.0, 0.97, 0.90])[None, None, :] * wet[..., None] * (1.0 - scl_m[..., None])
    out = out * (1.0 - keep_hi[..., None]) + keep_hi[..., None] * np.array([1.0, 0.996, 0.988])[None, None, :]
    near = np.zeros((H, W))
    for k in range(1, 7):
        wgt = (1.0 - k / 7.0) ** 1.4
        for shift, ax in ((k, 0), (-k, 0), (k, 1), (-k, 1)):
            near = np.maximum(near, np.roll(ink_hi, shift, ax) * wgt)
    out *= (1.0 - p['root_ao'] * near)[..., None]

    out = np.clip(out, 0.0, 1.0)
    return (np.asarray(Image.fromarray((out * 255).astype(np.uint8)).resize((w, h), Image.BOX)).astype(np.float64) / 255.0)


def process_face(key, level, p):
    src = os.path.join(MOMO, SPEC[key]['srcNoMouth'])
    im = Image.open(src).convert('RGBA')
    raw = np.asarray(im)
    arr = raw.astype(np.float64) / 255.0
    rgb = arr[..., :3].copy()
    stats = {'face': key, 'eyes': []}
    for i, box in enumerate(SPEC[key]['eyesAlpha']):
        w0, h0 = arr.shape[1], arr.shape[0]
        x0 = max(0, int(np.floor(box[0] * w0)) - 2)
        y0 = max(0, int(np.floor(box[1] * h0)) - 2)
        x1 = min(w0, int(np.ceil(box[2] * w0)) + 2)
        y1 = min(h0, int(np.ceil(box[3] * h0)) + 2)
        crop = arr[y0:y1, x0:x1]
        alpha = crop[..., 3] > 0.5
        if alpha.sum() < 200:
            stats['eyes'].append({'eye': i, 'skipped': 'empty'})
            continue
        ys, xs = np.nonzero(alpha)
        oh = ys.max() - ys.min() + 1
        ow = xs.max() - xs.min() + 1
        # 闭眼 / 弯眼笑（很扁的眼眶）不做材质重绘：没有虹膜可画
        if oh / max(1, ow) < 0.62:
            stats['eyes'].append({'eye': i, 'skipped': 'closed', 'ratio': round(oh / ow, 3)})
            continue
        interior = erode(alpha, RIM_PX)
        if interior.sum() < 150:
            stats['eyes'].append({'eye': i, 'skipped': 'no-interior'})
            continue
        # 原画的大块白：最大连通域是眼白（要重画），其余小块是高光（保留形状）
        lum = lum_of(crop[..., :3])
        # 原画瞳孔：内腔里最大的深色块（位置是硬边界，虹膜圆心要对齐它）
        dark = (lum < 0.26) & interior
        dcomps = sorted(components(dark, min_area=12), key=lambda m: -m.sum())
        pupil = dcomps[0] if dcomps else np.zeros_like(interior)
        ys2, xs2 = np.nonzero(interior)
        ih2 = ys2.max() - ys2.min() + 1
        iw2 = xs2.max() - xs2.min() + 1
        if ih2 < 0.85 * iw2:  # 横长眼眶 = 半闭/困倦，可见虹膜被切掉，保持原画
            # 半闭 / 困倦（face7）：可见虹膜只剩一条被眼睑切掉的带子，重绘收益低、
            # 容易在眼角出现接缝，保持原画
            stats['eyes'].append({'eye': i, 'skipped': 'half-closed', 'ratio': round(ih2 / iw2, 3)})
            continue
        ip = iris_params(pupil, interior, p)
        # 保留原画高光（虹膜圆内的亮块），形状不动
        bright = (lum > p['keep_hi']) & interior
        keep = np.zeros_like(interior)
        gy0, gx0 = np.mgrid[0:interior.shape[0], 0:interior.shape[1]]
        d_center = np.hypot(gx0 - ip['icx'], gy0 - ip['icy'])
        for m in components(bright, min_area=8):
            # 只保留「整块落在虹膜内、面积不大」的原画高光（星星眼 / 白色椭圆），
            # 大块的白色眼白与散点噪声不进虹膜。
            if m.sum() <= 0.20 * np.pi * ip['r'] ** 2 and (d_center[m] < 0.95 * ip['r']).all():
                keep |= m
        gy, gx = np.mgrid[0:interior.shape[0], 0:interior.shape[1]]
        keep = dilate(keep, 1) & interior & (np.hypot(gx - ip['icx'], gy - ip['icy']) < ip['r'] * 0.98)
        gy, gx = np.mgrid[0:interior.shape[0], 0:interior.shape[1]]
        disc = np.hypot(gx - ip['icx'], gy - ip['icy']) <= ip['r']
        keep = keep & disc
        sclera_zone = interior & ~disc
        iris_zone = interior & disc
        painted = paint_eye(crop, interior, iris_zone, sclera_zone, keep, ip, p)
        soft = np.asarray(Image.fromarray((interior * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8))).astype(np.float64) / 255.0
        m3 = np.clip(soft, 0, 1)[..., None]
        rgb[y0:y1, x0:x1] = crop[..., :3] * (1 - m3) + painted * m3
        stats['eyes'].append({'eye': i, 'box': [int(x0), int(y0), int(x1), int(y1)],
                              'interiorPx': int(interior.sum()), 'irisPx': int(iris_zone.sum()),
                              'scleraPx': int(sclera_zone.sum()), 'keptHighlights': int(keep.sum()),
                              'irisR': round(ip['r'], 2)})
    out8 = (np.clip(np.concatenate([rgb, arr[..., 3:4]], -1), 0, 1) * 255 + 0.5).astype(np.uint8)
    out8[..., 3] = raw[..., 3]  # alpha 逐字节拷贝
    dst = os.path.join(MOMO, 'faces/v5', level, os.path.basename(src))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    Image.fromarray(out8, 'RGBA').save(dst)
    stats['out'] = {'path': os.path.relpath(dst, ROOT), 'bytes': os.path.getsize(dst),
                    'alphaSha256': hashlib.sha256(raw[..., 3].tobytes()).hexdigest()[:16]}
    return stats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--face', default='')
    ap.add_argument('--level', default='d', choices=list(LEVELS))
    ap.add_argument('--report', default='')
    args = ap.parse_args()
    keys = KEYS if args.all else ([args.face] if args.face else [])
    if not keys:
        raise SystemExit('用法：--all 或 --face 3')
    levels = list(LEVELS) if args.all else [args.level]
    rep = {}
    for lv in levels:
        rep[lv] = [process_face(k, lv, LEVELS[lv]) for k in keys]
        done = sum(1 for s in rep[lv] for e in s['eyes'] if 'skipped' not in e)
        print(f'{lv}: {done} 只眼重绘')
    if args.report:
        path = os.path.join(ROOT, args.report)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        json.dump(rep, open(path, 'w'), ensure_ascii=False, indent=1)
        print('报告', args.report)


if __name__ == '__main__':
    main()
