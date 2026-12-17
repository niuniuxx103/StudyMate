"""墨墨 P2：UV 空间烘焙 2K toon albedo（顶点色 → 贴图），并叠手绘细节层 + AO。

流程
  1. 读 `dump_bake_inputs.py` 导出的三角形属性（UV / 位置 / 法线 / 顶点色 / 材质）。
  2. UV 空间栅格化到 2048²：逐 texel 插值位置·法线·顶点色，按材质求「墨色基色」。
  3. 色差校验：把同一套颜色函数按「逐顶点求值 + 三角形内线性插值」当作参考（等价于常规烘焙的
     顶点色插值），与逐 texel 求值的结果算 CIEDE2000，分材质输出均值/分位/最大值 + 差异热力图。
  4. 手绘细节层（腮红 / 布面褶皱 / 书脊中缝阴影 / 金环金属渐变）在 3D 位置上定义，写成独立 PNG。
  5. 叠 1K AO（Cycles 烘）→ 输出最终 2K albedo + 分层源 + 报告。

所有颜色函数照抄 `momo-actor.ts` 的 `bodyMaterial()` 默认 uniform，改动前请同步那边，见
docs/momo/贴图烘焙-说明.md。

用法：
  python3 tools/momo/bake/bake-toon.py --npz release/momo-uv/bake-inputs.npz \
      --ao release/momo-toon/textures/ao_1k.png \
      --out-dir release/momo-toon --size 2048 \
      --report docs/momo/toon/bake-report.json
"""

import argparse
import json
import os

import numpy as np
from PIL import Image

# ---------------------------------------------------------------- 颜色工具


def srgb_to_linear(c):
    c = np.asarray(c, np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(c):
    c = np.clip(np.asarray(c, np.float32), 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055).astype(np.float32)


def hex_lin(h):
    v = [int(h[i:i + 2], 16) / 255.0 for i in (1, 3, 5)]
    return srgb_to_linear(v).astype(np.float32)


def linear_to_lab(rgb):
    """sRGB 线性值 → CIELAB（D65）。"""
    m = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]], np.float32)
    xyz = rgb @ m.T
    wp = np.array([0.95047, 1.0, 1.08883], np.float32)
    t = xyz / wp
    d = 6 / 29
    f = np.where(t > d ** 3, np.cbrt(t), t / (3 * d * d) + 4 / 29)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], -1).astype(np.float32)


def de00(lab1, lab2):
    """CIEDE2000（Sharma 实现，kL=kC=kH=1）。"""
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1 = np.hypot(a1, b1)
    C2 = np.hypot(a2, b2)
    Cb = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cb ** 7 / (Cb ** 7 + 25.0 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dLp = L2 - L1
    dCp = C2p - C1p
    dhp = h2p - h1p
    dhp = np.where(dhp > 180, dhp - 360, np.where(dhp < -180, dhp + 360, dhp))
    dhp = np.where(C1p * C2p == 0, 0, dhp)
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dhp) / 2)
    Lbp = (L1 + L2) / 2
    Cbp = (C1p + C2p) / 2
    hbp = np.where(np.abs(h1p - h2p) > 180, (h1p + h2p + 360) / 2, (h1p + h2p) / 2)
    hbp = np.where(C1p * C2p == 0, h1p + h2p, hbp)
    T = (1 - 0.17 * np.cos(np.radians(hbp - 30)) + 0.24 * np.cos(np.radians(2 * hbp))
         + 0.32 * np.cos(np.radians(3 * hbp + 6)) - 0.20 * np.cos(np.radians(4 * hbp - 63)))
    dth = 30 * np.exp(-(((hbp - 275) / 25) ** 2))
    Rc = 2 * np.sqrt(Cbp ** 7 / (Cbp ** 7 + 25.0 ** 7))
    Sl = 1 + (0.015 * (Lbp - 50) ** 2) / np.sqrt(20 + (Lbp - 50) ** 2)
    Sc = 1 + 0.045 * Cbp
    Sh = 1 + 0.015 * Cbp * T
    Rt = -np.sin(np.radians(2 * dth)) * Rc
    return np.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2
                   + Rt * (dCp / Sc) * (dHp / Sh)).astype(np.float32)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    """a/b 为 (...,3) 颜色，t 为标量场 (...,) 或逐通道 (...,3)。"""
    t = np.asarray(t, np.float32)
    if t.ndim == np.ndim(a) - 1:
        t = t[..., None]
    return np.asarray(a, np.float32) * (1 - t) + np.asarray(b, np.float32) * t


# ---------------------------------------------------------------- 着色器复刻
# 与 momo-actor.ts 的 makeUniforms() 默认值逐项对应
U = {
    'uTop': hex_lin('#334b4f'),
    'uBot': hex_lin('#0a1214'),
    'uGlowColor': hex_lin('#2f7ad0'),
    'uGlow': 1.0,
    'uNoiseAmp': 0.2,
    'uNoiseFreq': 1.7,
    'uHandSeam': hex_lin('#07080A'),
    'uHandCol': hex_lin('#57A0C4'),
    'uHandEdge': hex_lin('#FFE8CF'),
    'uBlue': hex_lin('#2E6F94'),
    'uBlueDark': hex_lin('#123A52'),
    'uBlueLight': hex_lin('#57A0C4'),
    'uBlueY0': 0.455,
    'uBlueY1': 0.545,
    'uTone': 2.2,
}
# 运行时按材质重新定色（momo-actor.ts tuned 表，数值即线性基色）
BOOK_TINT = {
    'Book': np.array([1.0, 0.97, 0.92], np.float32),
    'BookCover': np.array([1.0, 0.87, 0.66], np.float32),
    'BookGold': np.array([1.0, 0.78, 0.32], np.float32),
}


def hash31(p):
    p = (p * 0.3183099 + 0.1) % 1.0
    p = p * 17.0
    return (p[..., 0] * p[..., 1] * p[..., 2] * (p[..., 0] + p[..., 1] + p[..., 2])) % 1.0


def vnoise(x):
    i = np.floor(x)
    f = x - i
    f = f * f * (3.0 - 2.0 * f)
    out = 0.0
    for dz in (0, 1):
        for dy in (0, 1):
            for dx in (0, 1):
                w = ((f[..., 0] if dx else 1 - f[..., 0])
                     * (f[..., 1] if dy else 1 - f[..., 1])
                     * (f[..., 2] if dz else 1 - f[..., 2]))
                out = out + w * hash31(i + np.array([dx, dy, dz], np.float32))
    return out


def fbm3(p):
    return vnoise(p) * 0.65 + vnoise(p * 2.03 + 11.3) * 0.35


def ink_body(pos, col, nrm, ymin, ymax, noise=1.0):
    """momo-actor.ts bodyMaterial()/Body 分支的漫反射基色（线性空间）。

    noise=0 时去掉 fbm 扰动：贴图只保留低频色彩，颗粒交给运行时那层 12% 的程序化噪声，
    避免「贴图噪声 × 程序化噪声」叠成脏斑（v3 的默认值）。
    """
    def C(v):
        return np.broadcast_to(np.asarray(v, np.float32), pos.shape)

    inkH = np.clip((pos[..., 1] - ymin) / max(1e-4, ymax - ymin), 0.0, 1.0)
    inkN = fbm3(pos * U['uNoiseFreq'] + np.array([0.0, 1.7, 0.0], np.float32))
    ink = mix(C(U['uBot']), C(U['uTop']), smoothstep(0.0, 0.66, inkH))
    ink = ink * (1.0 + (inkN - 0.5) * U['uNoiseAmp'] * noise)[..., None]
    ink = ink * mix(0.60, 1.0, smoothstep(0.0, 0.34, inkH))[..., None]
    glowM = smoothstep(0.62, 0.04, inkH) * (0.62 + 0.38 * smoothstep(-0.35, 0.55, pos[..., 0]))
    ink = ink + C(U['uGlowColor']) * (glowM * U['uGlow'] * 0.55)[..., None]

    # uBodyDuo = 1：下半身压成蓝色
    blueMask = 1.0 - smoothstep(U['uBlueY0'], U['uBlueY1'], inkH)
    tBlue = np.clip((U['uBlueY0'] - inkH) / U['uBlueY0'], 0.0, 1.0)
    blue = mix(C(U['uBlueDark']), C(U['uBlue']), smoothstep(0.0, 0.22, tBlue))
    blue = mix(blue, C(U['uBlueLight']), smoothstep(0.62, 1.0, tBlue))
    blue = blue * (1.0 + (inkN - 0.5) * U['uNoiseAmp'] * 0.80 * noise)[..., None]
    ink = mix(ink, blue, blueMask)

    vSeam = col[..., 0]
    seam = 1.0 - smoothstep(0.10, 1.0, vSeam)
    ink = mix(ink, C(U['uHandSeam']), seam * 0.75)
    return ink * U['uTone']


def ink_hand(pos, col, nrm, ymin, ymax, noise=1.0):
    """Hand 分支（handStyle='current'：uHandV2=uHandV3=0）。"""
    def C(v):
        return np.broadcast_to(np.asarray(v, np.float32), pos.shape)

    ink = ink_body(pos, col, nrm, ymin, ymax, noise) / U['uTone']  # 手部不吃 uTone
    inkN = fbm3(pos * U['uNoiseFreq'] + np.array([0.0, 1.7, 0.0], np.float32))
    n = nrm / np.maximum(1e-6, np.linalg.norm(nrm, axis=-1, keepdims=True))
    hand = mix(ink, C(U['uHandCol']), np.broadcast_to(np.float32(0.72), pos.shape[:-1]))
    hand = hand * (1.0 + (inkN - 0.5) * 0.09 * noise)[..., None]
    dome = smoothstep(-0.20, 0.70, n[..., 1] * 0.72 + n[..., 2] * 0.36)
    return hand * (0.55 + 0.85 * dome)[..., None]


def albedo_fn(name, noise=1.0):
    if name == 'Body':
        return lambda p, c, n, ctx: ink_body(p, c, n, ctx['ymin'], ctx['ymax'], noise)
    if name == 'Hand':
        return lambda p, c, n, ctx: ink_hand(p, c, n, ctx['ymin'], ctx['ymax'], noise)
    tint = BOOK_TINT[name]

    def f(p, c, n, ctx):
        # 书本三个槽顶点色恒为 1（无信息），基色取运行时 tuned 表；顶点色仍做乘法以留出绘画空间
        return tint * c[..., :3]

    return f


# ---------------------------------------------------------------- 栅格化

def rasterize(size, uv, pos, nrm, col, mat, mat_names, ctx, noise=1.0):
    H = W = size
    alb = np.zeros((H, W, 3), np.float32)
    ref = np.zeros((H, W, 3), np.float32)
    rpos = np.zeros((H, W, 3), np.float32)
    rnrm = np.zeros((H, W, 3), np.float32)
    rcol = np.zeros((H, W, 4), np.float32)
    rmat = np.full((H, W), -1, np.int8)
    cover = np.zeros((H, W), bool)

    for mi, name in enumerate(mat_names):
        fn = albedo_fn(name, noise)
        sel = np.nonzero(mat == mi)[0]
        if sel.size == 0:
            continue
        corner_ref = fn(pos[sel], col[sel], nrm[sel], ctx)  # (n,3,3)
        for k, ti in enumerate(sel):
            t = uv[ti]                      # (3,2)
            px = t[:, 0] * W - 0.5
            py = (1.0 - t[:, 1]) * H - 0.5
            x0, x1 = int(np.floor(px.min())), int(np.ceil(px.max()))
            y0, y1 = int(np.floor(py.min())), int(np.ceil(py.max()))
            x0, x1 = max(0, x0), min(W - 1, x1)
            y0, y1 = max(0, y0), min(H - 1, y1)
            if x1 < x0 or y1 < y0:
                continue
            gx, gy = np.meshgrid(np.arange(x0, x1 + 1, dtype=np.float32),
                                 np.arange(y0, y1 + 1, dtype=np.float32))
            det = ((py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2]))
            if abs(det) < 1e-12:
                continue
            w0 = ((py[1] - py[2]) * (gx - px[2]) + (px[2] - px[1]) * (gy - py[2])) / det
            w1 = ((py[2] - py[0]) * (gx - px[2]) + (px[0] - px[2]) * (gy - py[2])) / det
            w2 = 1.0 - w0 - w1
            inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
            if not inside.any():
                continue
            w = np.stack([w0, w1, w2], -1)[inside]
            tp = (w[..., None] * pos[ti]).sum(1)
            tn = (w[..., None] * nrm[ti]).sum(1)
            tc = (w[..., None] * col[ti]).sum(1)
            tr = (w[..., None] * corner_ref[k]).sum(1)
            ta = fn(tp, tc, tn, ctx)
            ys, xs = np.nonzero(inside)
            ys = ys + y0
            xs = xs + x0
            alb[ys, xs] = ta
            ref[ys, xs] = tr
            rpos[ys, xs] = tp
            rnrm[ys, xs] = tn
            rcol[ys, xs] = tc
            rmat[ys, xs] = mi
            cover[ys, xs] = True
    return dict(alb=alb, ref=ref, rpos=rpos, rnrm=rnrm, rcol=rcol, rmat=rmat, cover=cover)


def dilate(arr, cover, iters):
    """把已覆盖 texel 的值向外扩散，填满岛缝，避免 mipmap 采到黑边。"""
    a = arr.copy()
    c = cover.copy()
    for _ in range(iters):
        if c.all():
            break
        acc = np.zeros_like(a)
        cnt = np.zeros(c.shape, np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            sc = np.roll(c, (dy, dx), (0, 1))
            sa = np.roll(a, (dy, dx), (0, 1))
            acc = acc + sa * (sc[..., None] if a.ndim > 2 else sc)
            cnt = cnt + sc
        fill = (cnt > 0) & (~c)
        denom = np.maximum(cnt, 1)
        d = denom[..., None] if a.ndim > 2 else denom
        a[fill] = (acc / d)[fill]
        c = c | (cnt > 0)
    return a, c


def colorize(delta, vmax=6.0):
    """ΔE → turbo 近似色带（0 蓝 → 0.5 绿黄 → 1 红）。"""
    t = np.clip(delta / vmax, 0.0, 1.0)
    stops = [(0.00, (0.19, 0.07, 0.23)), (0.25, (0.10, 0.50, 0.60)),
             (0.50, (0.20, 0.75, 0.35)), (0.75, (0.95, 0.80, 0.20)),
             (1.00, (0.85, 0.10, 0.10))]
    out = np.zeros(t.shape + (3,), np.float32)
    for i in range(len(stops) - 1):
        p0, c0 = stops[i]
        p1, c1 = stops[i + 1]
        m = (t >= p0) & (t <= p1)
        f = ((t[m] - p0) / (p1 - p0))[..., None]
        out[m] = np.array(c0, np.float32) * (1 - f) + np.array(c1, np.float32) * f
    return out


# ---------------------------------------------------------------- 主流程

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--npz', required=True)
    ap.add_argument('--ao', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--size', type=int, default=2048)
    ap.add_argument('--report', required=True)
    ap.add_argument('--face-json', required=True, help='face_v2.json，用来把脸颊位置换算到 3D')
    ap.add_argument('--noise', type=float, default=1.0, help='fbm 噪声强度倍率；0 = 去掉贴图噪声（v3 默认）')
    ap.add_argument('--blush', type=float, default=1.0, help='腮红强度倍率')
    ap.add_argument('--ao-mix', type=float, default=0.5, help='AO 混合强度（原 0.5）')
    a = ap.parse_args()

    d = np.load(a.npz, allow_pickle=True)
    uv, pos, nrm, col, mat = d['tri_uv'], d['tri_posg'], d['tri_nrmg'], d['tri_col'], d['tri_mat']
    mat_names = [str(x) for x in d['mat_names']]
    bbox_g = d['bbox_g']
    bl = mat == mat_names.index('Body')
    ctx = {'ymin': float(bbox_g[1][0]), 'ymax': float(bbox_g[1][1])}

    size = a.size
    R = rasterize(size, uv, pos, nrm, col, mat, mat_names, ctx, a.noise)
    alb, ref, cover, rmat = R['alb'], R['ref'], R['cover'], R['rmat']

    # ---- 色差校验（按材质）
    check = {}
    dmaps = {}
    for mi, name in enumerate(mat_names):
        m = cover & (rmat == mi)
        de = de00(linear_to_lab(alb[m]), linear_to_lab(ref[m]))
        dmaps[name] = (m, de)
        check[name] = {
            'texels': int(m.sum()),
            'mean': round(float(de.mean()), 3),
            'p95': round(float(np.percentile(de, 95)), 3),
            'max': round(float(de.max()), 3),
            'meanLE2': bool(de.mean() <= 2.0),
        }
    de_map = np.zeros((size, size), np.float32)
    for name, (m, de) in dmaps.items():
        de_map[m] = de
    all_de = np.concatenate([v[1] for v in dmaps.values()])

    os.makedirs(os.path.join(a.out_dir, 'textures', 'layers'), exist_ok=True)
    os.makedirs(os.path.dirname(a.report), exist_ok=True)

    # 热力图：左=ΔE 色带，右=同尺度灰度，便于肉眼定位问题 texel
    heat = colorize(de_map)
    heat[~cover] = 0.06
    Image.fromarray((heat * 255).astype(np.uint8), 'RGB').save(
        os.path.join(a.out_dir, 'textures', 'deltaE-heatmap.png'))
    grey = np.clip(de_map / 6.0, 0, 1)
    Image.fromarray((np.dstack([grey, grey, grey]) * 255).astype(np.uint8), 'RGB').save(
        os.path.join(a.out_dir, 'textures', 'deltaE-grey.png'))

    # ---- 手绘细节层（在 3D 位置上定义，全部基于位置/法线图，不受 UV 布局影响）
    rpos, rnrm_d, rcol_d = R['rpos'], R['rnrm'], R['rcol']
    need = cover.copy()
    pos_d, _ = dilate(rpos, need, 8)
    nrm_d, _ = dilate(rnrm_d, need, 8)
    col_d, _ = dilate(rcol_d, need, 8)
    nrm_d = nrm_d / np.maximum(1e-6, np.linalg.norm(nrm_d, axis=-1, keepdims=True))

    body_m = rmat == mat_names.index('Body')
    hand_m = rmat == mat_names.index('Hand')
    book_m = rmat == mat_names.index('Book')
    cover_m = rmat == mat_names.index('BookCover')
    gold_m = rmat == mat_names.index('BookGold')

    # 书本局部坐标系（书脊在中缝一侧）
    book_pts = pos[mat >= 2].reshape(-1, 3)
    bc = book_pts.mean(0)
    _, _, vt = np.linalg.svd(book_pts - bc, full_matrices=False)
    ax_u, ax_v, ax_n = vt[0], vt[1], vt[2]
    s_u = (rpos - bc) @ ax_u
    s_v = (rpos - bc) @ ax_v
    s_n = (rpos - bc) @ ax_n
    u_lo, u_hi = np.percentile(book_pts @ ax_u, [0.5, 99.5]) - bc @ ax_u
    if abs(u_hi) < abs(u_lo):
        ax_u = -ax_u
        s_u = -s_u
        u_lo, u_hi = -u_hi, -u_lo

    # (1) 腮红：脸层之下、脸颊位置。脸层坐标系照抄 momo-actor.ts 的 buildFace()：
    #     faceW = EYE_SEP / sepNorm，faceH = faceW * h / w，中心 = EYE_MID + 偏移
    face = json.load(open(a.face_json, encoding='utf-8'))['6']
    EYE_SEP, EYE_MID = 0.335, (-0.015, 0.505)
    faceW = EYE_SEP / face['sepNorm']
    faceH = faceW * face['h'] / face['w']
    fcx = EYE_MID[0] + (face['midNorm'][0] - 0.5) * faceW
    fcy = EYE_MID[1] + (0.5 - face['midNorm'][1]) * faceH
    cheeks = []
    for eye in face['eyesNorm']:
        u = (eye[0] + eye[2]) / 2 + (-0.04 if eye[0] < 0.5 else 0.04)  # 略往外，落在眼下方脸颊
        cheeks.append((fcx + (u - 0.5) * faceW, fcy + (0.5 - 0.62) * faceH))
    blush = np.zeros((size, size), np.float32)
    for ccx, ccy in cheeks:
        d = np.hypot((pos_d[..., 0] - ccx) * 0.85, (pos_d[..., 1] - ccy) * 1.15)
        w = np.clip(1.0 - (d / 0.118) ** 2, 0.0, 1.0) ** 1.4  # 中心最浓、向外连续衰减
        w = w * smoothstep(-0.05, 0.35, nrm_d[..., 2])  # 只在前脸
        blush = np.maximum(blush, w * body_m)
    blush_col = np.array([1.0, 0.52, 0.46], np.float32)  # 线性空间的暖粉
    blush_amp = 0.40 * a.blush

    # (2) 布面褶皱：沿书脊方向拉长的两道折痕（单一方向 + 二次谐波，避免做成斑块）
    wave = np.sin(s_u * 26.0) * 0.72 + np.sin(s_u * 61.0 + 0.7) * 0.28
    fold = 1.0 - smoothstep(0.42, 1.0, 0.5 + 0.5 * wave)  # 只取暗的一侧
    fold = fold * cover_m
    fold_amp = 0.30

    # (3) 书脊中缝阴影：从书脊侧往里 0.09 内快速衰减
    spine = 1.0 - smoothstep(0.02, 0.11, (u_hi - s_u))
    spine = spine * (book_m | cover_m)
    gutter_amp = {'Book': 0.34, 'BookCover': 0.28}

    # (4) 金环金属渐变：沿环切向的明暗 + 边缘压暗，读成金属反光
    gold_pts = rpos[gold_m]
    gold_c = gold_pts.mean(0)
    rel = rpos - gold_c
    ang = np.arctan2(rel @ ax_v, rel @ ax_u)
    rad = np.linalg.norm(rel - (rel @ ax_n)[..., None] * ax_n, axis=-1)
    gold_t = 0.5 + 0.5 * np.sin(ang + 0.9)
    gold_t3 = gold_t[..., None]
    gold_col = (np.array([0.42, 0.26, 0.06], np.float32) * (1 - gold_t3)
                + np.array([1.0, 0.83, 0.38], np.float32) * gold_t3)
    gold_col = gold_col * mix(0.72, 1.05, smoothstep(0.003, 0.020, rad))[..., None]

    # ---- 合成
    alb_lin = alb.copy()
    base_lin = alb_lin.copy()  # 分层源的「底层」：只有墨色，不含 AO 与手绘层
    ao_img = Image.open(a.ao).convert('L').resize((size, size), Image.BILINEAR)
    ao = np.asarray(ao_img, np.float32) / 255.0
    ao = np.where(cover, ao, 1.0)
    # 卡通风格只取 AO 的「暗部层次」，物理遮挡值整体抬到 0.5 以上，避免书面/页芯发脏
    ao_floor, ao_mix = 0.50, a.ao_mix
    ao_eff = ao_floor + (1.0 - ao_floor) * ao
    ao_stats = {}
    for mi, name in enumerate(mat_names):
        m = cover & (rmat == mi)
        ao_stats[name] = {'mean': round(float(ao[m].mean()), 3),
                          'p10': round(float(np.percentile(ao[m], 10)), 3),
                          'occludedLt01': round(float((ao[m] < 0.1).mean()), 3)}
    alb_lin = alb_lin * (1.0 - ao_mix * (1.0 - ao_eff))[..., None]

    alb_lin = alb_lin * (1.0 - fold_amp * fold)[..., None]
    gut = np.where(book_m, gutter_amp['Book'], np.where(cover_m, gutter_amp['BookCover'], 0.0))
    alb_lin = alb_lin * (1.0 - gut * spine)[..., None]
    alb_lin = mix(alb_lin, blush_col, blush * blush_amp)
    alb_lin = mix(alb_lin, gold_col, gold_m.astype(np.float32))

    # ---- 岛缝扩散：v3 把岛间距压到 8px、图集利用率从 22% 提到 55%，
    # 16px 扩散在 mip 2~3 上仍会被黑背景污染成「缝里发黑」，这里加到 48px。
    alb_fill, _ = dilate(alb_lin, cover, 48)
    base_fill, _ = dilate(base_lin, cover, 48)

    tex_dir = os.path.join(a.out_dir, 'textures')
    lay_dir = os.path.join(tex_dir, 'layers')
    s8 = lambda x: (np.clip(x, 0, 1) * 255 + 0.5).astype(np.uint8)
    Image.fromarray(s8(linear_to_srgb(alb_fill)), 'RGB').save(os.path.join(tex_dir, 'albedo_2k.png'))
    Image.fromarray(s8(linear_to_srgb(base_fill)), 'RGB').save(
        os.path.join(lay_dir, '00_base_vertexcolor.png'))

    # 分层源：alpha 通道即强度，颜色即该层用的颜色
    def save_rgba(path, color_lin, alpha):
        rgb = s8(linear_to_srgb(np.broadcast_to(color_lin, (size, size, 3))))
        al = s8(alpha)
        Image.fromarray(np.dstack([rgb, al]), 'RGBA').save(path)

    save_rgba(os.path.join(lay_dir, '02_blush.png'), blush_col, blush * blush_amp)
    Image.fromarray(s8(1.0 - fold_amp * fold), 'L').save(os.path.join(lay_dir, '03_cover_folds.png'))
    Image.fromarray(s8(1.0 - gut * spine), 'L').save(os.path.join(lay_dir, '04_gutter.png'))
    save_rgba(os.path.join(lay_dir, '05_gold_gradient.png'), np.array([1, 0.83, 0.38], np.float32),
              gold_m.astype(np.float32) * gold_t)
    Image.fromarray(s8(col_d[..., 0]), 'L').save(os.path.join(lay_dir, '06_mask_seam.png'))
    Image.fromarray(s8(col_d[..., 1]), 'L').save(os.path.join(lay_dir, '07_mask_shadow.png'))
    Image.fromarray(s8(rmat.astype(np.float32) / max(1, len(mat_names) - 1) * cover), 'L').save(
        os.path.join(lay_dir, '08_material_id.png'))

    # ---- 256px 判据：整张贴图缩到 256 还能看出多少信息（供评审「看不出来就不要做」）
    small = Image.fromarray(s8(linear_to_srgb(alb_fill)), 'RGB').resize((256, 256), Image.LANCZOS)
    small.save(os.path.join(tex_dir, 'albedo_256-preview.png'))

    report = {
        'npz': a.npz,
        'size': size,
        'params': {'noise': a.noise, 'blush': a.blush, 'aoMix': a.ao_mix},
        'materials': mat_names,
        'context': {'bodyYMin': ctx['ymin'], 'bodyYMax': ctx['ymax']},
        'deltaE': {
            'note': '参考=逐顶点求值后在三角形内线性插值（常规烘焙语义）；烘焙=逐 texel 求值',
            'perMaterial': check,
            'overall': {'mean': round(float(all_de.mean()), 3),
                        'p95': round(float(np.percentile(all_de, 95)), 3),
                        'max': round(float(all_de.max()), 3),
                        'texels': int(all_de.size)},
            'gateMeanLE2': all(bool(v['meanLE2']) for v in check.values()),
        },
        'layers': {
            'blush': {'color_linear': [round(float(x), 4) for x in blush_col],
                      'amplitude': blush_amp, 'blend': 'normal', 'file': 'layers/02_blush.png'},
            'coverFolds': {'amplitude': fold_amp, 'blend': 'multiply(1-a*amp)',
                           'file': 'layers/03_cover_folds.png'},
            'gutter': {'amplitude': gutter_amp, 'blend': 'multiply(1-a*amp)',
                       'file': 'layers/04_gutter.png'},
            'goldGradient': {'blend': 'normal', 'file': 'layers/05_gold_gradient.png'},
            'ao': {'file': 'textures/ao_1k.png', 'amplitude': ao_mix, 'floor': ao_floor,
                   'blend': 'multiply(1-amp*(1-(floor+(1-floor)*ao)))'},
        },
        'coverage': round(float(cover.mean()), 4),
        'aoStats': ao_stats,
        'faceFrame': {'faceW': round(faceW, 4), 'faceH': round(faceH, 4),
                      'center': [round(fcx, 4), round(fcy, 4)],
                      'cheeks': [[round(x, 4), round(y, 4)] for x, y in cheeks]},
        'bookFrame': {'center': [round(float(x), 4) for x in bc],                      'axisU': [round(float(x), 4) for x in ax_u],
                      'axisV': [round(float(x), 4) for x in ax_v],
                      'axisN': [round(float(x), 4) for x in ax_n],
                      'uRange': [round(float(u_lo), 4), round(float(u_hi), 4)]},
    }
    with open(a.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print('MOMO_BAKE ' + json.dumps({
        'size': size,
        'params': {'noise': a.noise, 'blush': a.blush, 'aoMix': a.ao_mix}, 'coverage': report['coverage'],
        'deltaE': {k: v['mean'] for k, v in check.items()},
        'deltaEOverall': report['deltaE']['overall'],
        'gate': report['deltaE']['gateMeanLE2'],
        'out': os.path.join(tex_dir, 'albedo_2k.png'),
    }))


if __name__ == '__main__':
    main()
