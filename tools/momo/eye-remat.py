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
# 星星眼（face8）的大白星就是表情本身，重绘虹膜会把星形吃掉，整张保持原画
COPY_ONLY = {'8'}
SS = 4           # 超采样倍数
RIM_PX = 4       # 外圈保留的笔触宽度（睫毛 / 眼线）

LEVELS = {
    'd': dict(
        iris_gold=(1.00, 0.86, 0.34), iris_mid=(0.90, 0.62, 0.18),
        iris_deep=(0.54, 0.32, 0.09), iris_edge=(0.26, 0.15, 0.045),
        limbal=(0.075, 0.045, 0.020), collarette=(1.00, 0.90, 0.54),
        pupil_c=(0.052, 0.032, 0.018), pupil_e=(0.165, 0.105, 0.052),
        pupil_rim=(0.34, 0.19, 0.08),
        pupil_r=0.27, coll_r=0.45, fiber=0.24, light=0.55, metal=0.12,
        hi_main=0.95, hi_main_r=0.13, hi_sec=0.55, hi_wet=0.20,
        lid_shadow=0.12, root_ao=0.18,
        sclera=(1.000, 1.000, 1.000), sclera_shade=0.07,
        iris_fill=0.86, keep_hi=0.92,
    ),
    'e': dict(
        iris_gold=(1.00, 0.94, 0.56), iris_mid=(0.97, 0.72, 0.26),
        iris_deep=(0.62, 0.38, 0.11), iris_edge=(0.30, 0.17, 0.05),
        limbal=(0.070, 0.042, 0.018), collarette=(1.00, 0.94, 0.64),
        pupil_c=(0.034, 0.022, 0.013), pupil_e=(0.130, 0.082, 0.040),
        pupil_rim=(0.40, 0.22, 0.09),
        pupil_r=0.25, coll_r=0.44, fiber=0.30, light=0.62, metal=0.16,
        hi_main=1.00, hi_main_r=0.15, hi_sec=0.62, hi_wet=0.26,
        lid_shadow=0.14, root_ao=0.22,
        sclera=(1.000, 1.000, 1.000), sclera_shade=0.09,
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


def _dt1d(f):
    """一维平方距离变换（Felzenszwalb），f 为列向量的初始平方距离。"""
    n = f.size
    d = np.empty(n)
    v = np.zeros(n, np.int64)
    z = np.zeros(n + 1)
    k = 0
    v[0] = 0
    z[0] = -np.inf
    z[1] = np.inf
    for q in range(1, n):
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
        while s <= z[k]:
            k -= 1
            s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
        k += 1
        v[k] = q
        z[k] = s
        z[k + 1] = np.inf
    k = 0
    for q in range(n):
        while z[k + 1] < q:
            k += 1
        d[q] = (q - v[k]) ** 2 + f[v[k]]
    return d


def edt(mask):
    """mask 内每个像素到最近 mask 外像素的欧氏距离（像素单位）。"""
    f = np.where(mask, 1e12, 0.0)
    for i in range(f.shape[0]):
        f[i] = _dt1d(f[i])
    for j in range(f.shape[1]):
        f[:, j] = _dt1d(f[:, j])
    return np.sqrt(f)


def fill_holes(mask):
    """补掉被 mask 包住的透明孔洞：眼层是半透明笔触，眼白里的空隙要一起算进眼内腔。"""
    h, w = mask.shape
    free = ~mask
    seen = np.zeros((h, w), bool)
    stack = []
    for x in range(w):
        for y in (0, h - 1):
            if free[y, x] and not seen[y, x]:
                seen[y, x] = True
                stack.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if free[y, x] and not seen[y, x]:
                seen[y, x] = True
                stack.append((y, x))
    while stack:
        cy, cx = stack.pop()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and free[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                stack.append((ny, nx))
    return mask | (free & ~seen)


def iris_disc(interior, crop):
    """虹膜 = 原画黑眼球的等面积圆（略微放大到覆盖黑眼球），圆心对齐黑眼球重心。

    圆内的大块白色（眼白弧、原画高光）单独排除，保持它们是白的；细碎排线留在虹膜里
    当材质纹理。这样虹膜既贴着黑眼球的轮廓，又不会把眼白刷成金色。
    """
    lum = lum_of(crop[..., :3])
    dark = (lum < 0.50) & interior
    if dark.sum() < 200:
        return None
    ys, xs = np.nonzero(dark)
    cy, cx = ys.mean(), xs.mean()
    r = np.sqrt(dark.sum() / np.pi) * 1.30
    yy, xx = np.mgrid[0:interior.shape[0], 0:interior.shape[1]]
    disc = (np.hypot(xx - cx, yy - cy) <= r) & interior
    cs = sorted(components((lum > 0.62) & interior, min_area=60), key=lambda m: -m.sum())
    big = cs[0] if cs else np.zeros_like(interior)
    blob = disc & ~big
    return blob if blob.sum() >= 150 else None


def paint_eye(crop, interior, blob, keep, paint_mask, p):
    """在 4× 画布上重绘内腔：虹膜铺满原画黑眼球，眼白只落在外圈，高光与 AO 后叠。"""
    h, w = crop.shape[:2]
    H, W = h * SS, w * SS

    def up(mask, blur=0.0):
        img = Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR)
        if blur:
            img = img.filter(ImageFilter.GaussianBlur(blur * SS))
        return np.asarray(img).astype(np.float64) / 255.0

    up_rgb = up

    eye_m = up(interior, 0.45)
    pm = up(paint_mask, 0.45)
    irm = up(blob, 0.45)
    keep_m = np.clip(up(keep, 0.75), 0, 1)
    lum4 = up(lum_of(crop[..., :3]), 0.2)
    # 只保留「粗墨线」（睫毛 / 眼线内缘 / 眼睑阴影），网点与纸面噪点会被开运算去掉，
    # 这样眼白能刷干净，又不会把睫毛笔触一起盖掉
    ink_thick = dilate(erode((lum_of(crop[..., :3]) < 0.38) & interior, 1), 1)
    ink_m = up(ink_thick, 0.35)

    # 距离场（4× 上算再折回原尺寸）：虹膜内 / 虹膜外 / 眼内腔边界
    dt_in = edt(irm > 0.5) / SS
    dt_out = edt(irm <= 0.5) / SS
    dt_eye = edt(eye_m > 0.5) / SS
    rmax = float(dt_in.max())
    if rmax < 1.5:
        return None
    iy, ix = np.unravel_index(np.argmax(dt_in), dt_in.shape)
    icx, icy = ix / SS, iy / SS
    dl = 1.0 - dt_in / rmax          # 1 = 贴着虹膜边界（limbal / 湿润弧用）

    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64) / SS
    dx, dy = (xx - icx) / rmax, (yy - icy) / rmax
    d3 = np.hypot(dx, dy)
    ang = np.arctan2(dy, dx)

    # ---- 虹膜：以瞳孔中心为原点的径向分层 金 → 琥珀 → 深褐 → limbal
    dcol = np.clip(d3, 0.0, 1.25)
    nz = np.sqrt(np.clip(1.0 - np.clip(d3, 0, 1) ** 2, 0, 1))
    Lv = np.array([-0.40, -0.55, 0.73])
    Lv = Lv / np.linalg.norm(Lv)
    ndl = np.clip(dx * Lv[0] + dy * Lv[1] + nz * Lv[2], 0, 1)
    shade = 0.64 + 0.36 * ndl
    base = interp_stops(dcol, [(0.00, p['iris_mid']), (0.16, p['iris_gold']), (0.70, p['iris_gold']),
                               (0.86, p['iris_mid']), (0.94, p['iris_deep']),
                               (1.00, p['iris_edge']), (1.25, p['limbal'])])
    spoke = np.floor(ang * 56.0 / (2 * np.pi))
    amp = 0.55 + 0.85 * np.modf(np.abs(np.sin(spoke * 12.9898)) * 43758.5453)[0]
    fib = np.exp(-((np.mod(ang * 56.0 / (2 * np.pi), 1.0) - 0.5) / 0.20) ** 2) * amp
    fib_b = np.exp(-((np.mod(ang * 91.0 / (2 * np.pi) + 0.37, 1.0) - 0.5) / 0.15) ** 2)
    env = smoothstep(0.10, 0.30, dcol) * (1.0 - smoothstep(0.80, 1.04, dcol))
    base *= (1.0 + p['fiber'] * (fib - 0.42) * env - 0.10 * p['fiber'] * fib_b * env)[..., None]
    iris = base * shade[..., None]
    # 原画排线与笔触直接当材质纹理（黑底暗、排线亮），保住手绘颗粒不被抹平
    iris *= (0.94 + 0.30 * np.clip(lum4, 0, 1))[..., None]
    ring = np.exp(-((dcol - p['coll_r']) / 0.07) ** 2) * smoothstep(0.16, 0.30, dcol)
    iris += np.array(p['collarette'])[None, None, :] * (0.28 * ring * shade)[..., None]
    # 上眼睑压暗虹膜上半，给眼球一点体积感
    iris *= (1.0 - p['lid_shadow'] * smoothstep(0.10, 0.95, -dy))[..., None]
    glow = np.exp(-((dl - 0.14) / 0.12) ** 2) * smoothstep(-0.20, 0.90, dy)
    iris += np.array([0.60, 0.38, 0.13])[None, None, :] * (0.28 * glow)[..., None]
    u = -0.46 * dx - 0.86 * dy
    band = np.exp(-((u - 0.55) / 0.26) ** 2) * (1.0 - smoothstep(0.90, 1.10, dcol))
    iris += np.array([1.00, 0.94, 0.74])[None, None, :] * (p['metal'] * band)[..., None]
    iris *= (1.0 - 0.45 * smoothstep(0.88, 1.00, dl))[..., None]   # limbal 暗环

    # ---- 瞳孔：圆形、有渐变的深褐（不是纯黑），外缘一圈暖褐
    pdx = d3 / max(1e-6, p['pupil_r'])          # 不裁剪：裁剪会让圆外掩膜永远收不回 0
    pd = np.clip(pdx, 0, 1)
    pup = interp_stops(pd, [(0.0, p['pupil_c']), (1.0, p['pupil_e'])])
    pup *= (0.90 + 0.10 * (1.0 - pd))[..., None]
    pmask = 1.0 - smoothstep(0.97, 1.10, pdx)
    iris = iris * (1.0 - pmask[..., None]) + pup * pmask[..., None]
    iris += (np.array(p['pupil_rim'])[None, None, :]
             * (0.30 * np.exp(-((pdx - 1.10) / 0.12) ** 2) * (1.0 - pmask))[..., None])

    # ---- 眼白：通透冷白 + 上眼睑投影 + 贴着虹膜的接触暗部
    ys, xs = np.nonzero(interior)
    iy0, ih = ys.min(), ys.max() - ys.min() + 1
    top = np.clip((yy - (iy0 + 0.02 * ih)) / max(1.0, 0.45 * ih), 0, 1)
    sclera = np.array(p['sclera'])[None, None, :] * np.ones((H, W, 3))
    sclera *= (1.0 - 0.30 * p['sclera_shade'] * (1.0 - top))[..., None]
    sclera *= (1.0 - 0.20 * np.exp(-dt_out / max(1e-6, 0.14 * rmax)))[..., None]

    # 底色仍是原画：只重画虹膜圆与原画本来就白的眼白区，墨迹 / 黑边保持原样
    base_rgb = up_rgb(crop[..., :3])
    scl_m = np.clip((1.0 - irm) * pm, 0, 1)
    out = base_rgb * (1.0 - scl_m[..., None]) + sclera * scl_m[..., None]
    out = out * (1.0 - irm[..., None]) + iris * irm[..., None]

    # ---- 高光：主高光（硬核 + 柔晕）+ 二次反射（偏冷）+ 湿润弧
    hx, hy = icx - 0.30 * rmax, icy - 0.34 * rmax
    dm = np.hypot(xx - hx, yy - hy) / max(1e-6, 0.155 * rmax)
    main = (np.exp(-(dm / 0.55) ** 2) * 0.92 + np.exp(-(dm / 1.7) ** 2) * 0.14)
    main = main * (1.0 - 0.90 * keep_m)
    sx, sy = icx + 0.36 * rmax, icy + 0.42 * rmax
    ds = np.hypot(xx - sx, yy - sy) / max(1e-6, 0.10 * rmax)
    sec = np.exp(-(ds / 0.75) ** 2) * p['hi_sec']
    wet = (np.exp(-((dl - 0.16) / 0.12) ** 2) * smoothstep(0.05, 0.70, dy)
           * (0.45 + 0.55 * np.cos(ang - np.pi / 2) ** 2)) * p['hi_wet']

    out = out + np.array([1.00, 0.99, 0.96])[None, None, :] * (main * irm)[..., None]
    out = out + np.array([0.88, 0.94, 1.00])[None, None, :] * (sec * irm)[..., None]
    out = out + np.array([1.00, 0.97, 0.90])[None, None, :] * (wet * irm)[..., None]
    # 原画高光（白色椭圆 / 星星）保留形状，用软边叠白，不再硬裁出白楔子
    out = out * (1.0 - keep_m[..., None]) + keep_m[..., None] * np.array([1.0, 0.996, 0.988])[None, None, :]

    # ---- 上眼睑整体投影 + 睫毛根部 AO（只贴着内腔边缘，不再被内部排线搅出斑块）
    out *= (1.0 - p['lid_shadow'] * (1.0 - top))[..., None]
    ao = np.exp(-dt_eye / max(1e-6, 0.10 * rmax)) * p['root_ao']
    out *= (1.0 - ao)[..., None]

    out = np.clip(out, 0.0, 1.0)
    small = np.asarray(Image.fromarray((out * 255).astype(np.uint8)).resize((w, h), Image.BOX)).astype(np.float64) / 255.0
    # 极细颗粒：重绘是连续渐变，补一层手绘纸感，避免 1:1 下显得像塑料
    rng = np.random.default_rng(20261218)
    grain = rng.normal(0.0, 0.014, (h, w))[..., None]
    return np.clip(small * (1.0 + grain), 0.0, 1.0)


def process_face(key, level, p):
    src = os.path.join(MOMO, SPEC[key]['srcNoMouth'])
    if key in COPY_ONLY:
        dst = os.path.join(MOMO, 'faces/v5', level, os.path.basename(src))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(src, 'rb') as f:
            data = f.read()
        with open(dst, 'wb') as f:
            f.write(data)
        return {'face': key, 'eyes': [{'skipped': 'copy-original'}],
                'out': {'path': os.path.relpath(dst, ROOT), 'bytes': os.path.getsize(dst)}}
    im = Image.open(src).convert('RGBA')
    raw = np.asarray(im)
    arr = raw.astype(np.float64) / 255.0
    rgb = arr[..., :3].copy()
    # 内腔在全图上算，避免裁切补边改变腐蚀结果（外圈 4px 必须与全图口径一致）。
    # 眼层有大片半透明笔触，先把轮廓补成实心再腐蚀，否则眼白里的网点 / 空隙会被漏掉。
    full_solid = arr[..., 3] > 0.5
    full_interior = erode(full_solid, RIM_PX)
    # 外圈 4px 的墨迹（睫毛 / 眼线）逐像素不动 —— 硬边界，与验收脚本口径一致
    full_ring = (lum_of(arr[..., :3]) < 0.26) & full_solid & ~full_interior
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
        interior = full_interior[y0:y1, x0:x1]
        solid = full_solid[y0:y1, x0:x1]
        if interior.sum() < 150:
            stats['eyes'].append({'eye': i, 'skipped': 'no-interior'})
            continue
        # 原画黑眼球：形状就是虹膜，位置与轮廓必须沿用（硬边界）
        blob = iris_disc(interior, crop)
        if blob is None:
            stats['eyes'].append({'eye': i, 'skipped': 'no-iris'})
            continue
        ys2, xs2 = np.nonzero(interior)
        ih2 = ys2.max() - ys2.min() + 1
        iw2 = xs2.max() - xs2.min() + 1
        if ih2 < 0.85 * iw2:  # 横长眼眶 = 半闭/困倦，可见虹膜被切掉，保持原画
            # 半闭 / 困倦（face7）：可见虹膜只剩一条被眼睑切掉的带子，重绘收益低、
            # 容易在眼角出现接缝，保持原画
            stats['eyes'].append({'eye': i, 'skipped': 'half-closed', 'ratio': round(ih2 / iw2, 3)})
            continue
        lum = lum_of(crop[..., :3])
        # 保留原画高光（白色椭圆 / 星星），形状不动，只在虹膜上叠白
        bright = (lum > p['keep_hi']) & dilate(blob, 1)
        keep = np.zeros_like(interior)
        for m in components(bright, min_area=8):
            if m.sum() <= 0.30 * blob.sum():
                keep |= m
        keep = dilate(keep, 1) & blob
        # 大块墨线（睫毛 / 眼线）连同抗锯齿边一起让开；网点是半透明笔触，RGB 可以改、
        # alpha 一个字节都不动，所以按 alpha>0.02 圈定可画范围，把网点洗成干净的眼白。
        lum_all = lum_of(crop[..., :3])
        large_ink = np.zeros_like(interior)
        for m in components((lum_all < 0.35) & solid, min_area=60):
            large_ink |= m
        # 开运算只留「粗墨线」（睫毛 / 眼线），网点是细线与点阵，会被剥掉。
        # 只保护虹膜上方的墨线：下眼睑的暗带是阴影，交给重绘的 AO 重新做更通透。
        keep_ink = dilate(erode(large_ink, 1), 2)
        iy_mid = np.nonzero(blob)[0].mean()
        gy = np.mgrid[0:interior.shape[0], 0:interior.shape[1]][0]
        keep_ink = keep_ink & (gy < iy_mid)
        alpha_any = crop[..., 3] > 0.02
        paint_mask = alpha_any & (~keep_ink | blob) & ~full_ring[y0:y1, x0:x1]
        painted = paint_eye(crop, interior, blob, keep, paint_mask, p)
        if painted is None:
            stats['eyes'].append({'eye': i, 'skipped': 'flat-iris'})
            continue
        soft = np.asarray(Image.fromarray((paint_mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8))).astype(np.float64) / 255.0
        # 羽化只允许向内：再与 paint_mask 取交，外圈睫毛 / 眼线逐像素保持原样（硬边界）
        soft = np.clip(soft, 0, 1) * paint_mask
        m3 = soft[..., None]
        rgb[y0:y1, x0:x1] = crop[..., :3] * (1 - m3) + painted * m3
        stats['eyes'].append({'eye': i, 'box': [int(x0), int(y0), int(x1), int(y1)],
                              'interiorPx': int(interior.sum()), 'irisPx': int(blob.sum()),
                              'scleraPx': int((interior & ~blob).sum()), 'keptHighlights': int(keep.sum())})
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
