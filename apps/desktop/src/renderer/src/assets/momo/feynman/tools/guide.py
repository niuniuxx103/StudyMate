"""引导线：从用户手绘截图中提取发丛左右轮廓，映射到 0.5× 画布，并按行收敛发层。

口径（沿用上一轮，不放宽）
  deviation(y) = |成品 alpha 边缘 x − 引导中心线 x|
  引导中心线 = 该行红色笔画的中位 x（左、右各一条）
  映射用最小二乘拟合 scale/offset（手绘线与发层当前轮廓是唯一对应关系）
"""
import json
import numpy as np
from PIL import Image
import kit


def red_mask(path):
    a = np.array(Image.open(path).convert('RGB'), np.int16)
    R, G, B = a[..., 0], a[..., 1], a[..., 2]
    m = (R > 120) & (R - G > 45) & (R - B > 35)
    return m


def rows_lr(mask, y0=0, y1=None, min_run=2):
    """每行红笔最左/最右（剔除笔画宽度带来的内侧点）。"""
    H = mask.shape[0]
    y1 = H if y1 is None else y1
    out = {}
    for y in range(y0, y1):
        xs = np.where(mask[y])[0]
        if len(xs) < min_run:
            continue
        # 只取稀疏笔画：把同一行里相邻 <3px 的点并成一段，取各段中位
        segs = []
        s = xs[0]; p = xs[0]
        for x in xs[1:]:
            if x - p > 3:
                segs.append((s, p)); s = x
            p = x
        segs.append((s, p))
        if len(segs) >= 2:
            out[y] = (segs[0][1], segs[-1][0])
        else:
            out[y] = (segs[0][0], segs[0][1])
    return out


def alpha_lr(alpha, thr=128):
    H, W = alpha.shape
    out = {}
    for y in range(H):
        xs = np.where(alpha[y] > thr)[0]
        if len(xs) < 4:
            continue
        out[y] = (int(xs[0]), int(xs[-1]))
    return out


def fit(sg, sa):
    """用同一批行拟合 s、o（x_canvas = s*x_img + o），左右分别拟合后取中位。"""
    ys = [y for y in sg if y in sa]
    if len(ys) < 20:
        return None
    gi, ci, side = [], [], []
    for y in ys:
        gi.append(sg[y][0]); ci.append(sa[y][0]); side.append(0)
        gi.append(sg[y][1]); ci.append(sa[y][1]); side.append(1)
    gi = np.array(gi, float); ci = np.array(ci, float)
    A = np.stack([gi, np.ones_like(gi)], 1)
    sol, *_ = np.linalg.lstsq(A, ci, rcond=None)
    resid = float(np.abs(A @ sol - ci).mean())
    return float(sol[0]), float(sol[1]), resid, len(ys)


def warp_hair(rgba, target_l, target_r, feather_in=6):
    """按行把发层水平重映射：左缘→target_l，右缘→target_r，内部线性过渡。"""
    H, W = rgba.shape[:2]
    out = np.zeros_like(rgba)
    ys = np.arange(H)
    src = alpha_lr(rgba[..., 3])
    for y in ys:
        if y not in src or target_l.get(y) is None:
            out[y] = rgba[y]
            continue
        cl, cr = src[y]
        tl, tr = target_l[y], target_r[y]
        if cr - cl < 8 or tr - tl < 8:
            out[y] = rgba[y]
            continue
        xs = np.arange(W, dtype=np.float32)
        # 目标像素 → 源像素（分段线性）
        mid_s, mid_t = (cl + cr) / 2, (tl + tr) / 2
        sx = np.where(xs < mid_t,
                      cl + (xs - tl) * (mid_s - cl) / max(1e-6, mid_t - tl),
                      mid_s + (xs - mid_t) * (cr - mid_s) / max(1e-6, tr - mid_t))
        for c in range(4):
            out[y, :, c] = kit.bilinear(rgba[..., c][y][None, :].repeat(2, 0), sx,
                                        np.zeros_like(sx))[0]
    return out


def run(img_path, hair_path, out_json, canvas=(820, 1024), log=print):
    m = red_mask(img_path)
    sg = rows_lr(m)
    hair = kit.load(hair_path)
    sa = alpha_lr(hair[..., 3])
    f = fit(sg, sa)
    if f is None:
        log('  引导线行数不足，跳过'); return None
    s, o, resid, nrow = f
    log('  引导线 %d 行，拟合 s=%.4f o=%.2f 残差 %.2fpx（%d 行参与）' % (len(sg), s, o, resid, nrow))
    tl, tr = {}, {}
    for y, (l, r) in sg.items():
        yy = int(round(y * s + o * 0 + (0)))
        tl[y] = s * l + o
        tr[y] = s * r + o
    data = {'scale': s, 'offset': o, 'fit_resid': resid, 'rows': len(sg),
            'left': {str(k): v for k, v in tl.items()}, 'right': {str(k): v for k, v in tr.items()}}
    json.dump(data, open(out_json, 'w'))
    return data


if __name__ == '__main__':
    import sys
    run(sys.argv[1], sys.argv[2], sys.argv[3])
