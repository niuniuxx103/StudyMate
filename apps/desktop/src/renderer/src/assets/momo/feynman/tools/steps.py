"""B · 夜航墨星 —— 受控重建流水线（每步纯函数，路径由 run.py 传入）。

步骤与已定参数
  base   14 层取 1×（缺的从 0.5× 上采样补齐），保证同一画布 1640×2048
  headc  头型 C：下颌点 (820,1239) 固定，横向 ×1.06、纵向 ×0.94
  land   颈口只做 70px 羽化落地（把羽化烤进 head_base 的 alpha，任何合成顺序都安全）
  edge   发/衣深蓝外缘：1px 抗锯齿 + 1px 墨边（INK #0B2333×0.8 + 本材底色×0.2）
  skin   补面：中值去残影 + 均值对齐 + 颗粒回填（口径=同高度左右对称脸颊的中位）
  lines  发束暗线 3.6→0.8 收笔；嘴线统一 3.0px
  frames 五帧状态机（calm/curious/think/confused/encourage）
  halfx  0.5× 生产包
"""
import numpy as np
from PIL import Image, ImageDraw
import zlib
import kit

STATES = [
    ('calm', '平静', ('eye_l_open', 'eye_r_open'), 'mouth_0'),
    ('curious', '好奇', ('eye_l_open', 'eye_r_open'), 'mouth_1'),
    ('think', '思考', ('eye_closed',), 'mouth_0'),
    ('confused', '疑惑', ('eye_l_open', 'eye_r_open'), 'mouth_4'),
    ('encourage', '鼓励', ('eye_l_open', 'eye_r_open'), 'mouth_2'),
]
Z = ['body', 'book', 'head_base', 'eye_l_open', 'eye_r_open', 'eye_closed',
     'brow_l', 'brow_r', 'mouth_0', 'mouth_1', 'mouth_2', 'mouth_3', 'mouth_4', 'hair']
HEAD = ['head_base', 'eye_l_open', 'eye_r_open', 'eye_closed', 'brow_l', 'brow_r',
        'mouth_0', 'mouth_1', 'mouth_2', 'mouth_3', 'mouth_4', 'hair']


# ---------------------------------------------------------------- 基础几何

def ero(m, n=1):
    for _ in range(n):
        p = np.pad(m, 1, mode='edge')
        m = (p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:] &
             p[:-2, :-2] & p[:-2, 2:] & p[2:, :-2] & p[2:, 2:])
    return m


def dil2(m, n=1):
    for _ in range(n):
        p = np.pad(m, 1, mode='edge')
        m = (p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:] |
             p[:-2, :-2] | p[:-2, 2:] | p[2:, :-2] | p[2:, 2:])
    return m


def dist_to_true(free, cap):
    d = np.where(free, 0.0, float(cap)).astype(np.float32)
    cur = free.copy()
    for i in range(1, cap + 1):
        cur = dil2(cur, 1)
        d[(~free) & cur] = np.minimum(d[(~free) & cur], i)
    return d


def signed_dist(mask, cap=4):
    d_in = np.zeros(mask.shape, np.float32)
    cur = mask.copy()
    for i in range(1, cap + 1):
        cur = ero(cur, 1)
        d_in[cur] = i
    d_out = np.zeros(mask.shape, np.float32)
    cur = ~mask
    for i in range(1, cap + 1):
        cur = ero(cur, 1)
        d_out[cur] = i
    d_out[mask] = 0
    d_in[~mask] = 0
    return d_in - d_out


def extrapolate(col, ok, iters=18):
    known = ok.copy()
    c = np.where(known[..., None], col[..., :3], 0).astype(np.float32)
    for _ in range(iters):
        p = np.pad(c, ((1, 1), (1, 1), (0, 0)))
        pk = np.pad(known.astype(np.float32), 1)
        s = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] +
             p[:-2, :-2] + p[:-2, 2:] + p[2:, :-2] + p[2:, 2:])
        sw = (pk[:-2, 1:-1] + pk[2:, 1:-1] + pk[1:-1, :-2] + pk[1:-1, 2:] +
              pk[:-2, :-2] + pk[:-2, 2:] + pk[2:, :-2] + pk[2:, 2:]).astype(np.float32)
        new = (~known) & (sw > 0)
        c[new] = (s / np.maximum(sw, 1)[..., None])[new]
        known |= new
    return c


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def blue_mask(im):
    rgb = im[..., :3]
    R, G, B = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
    blue = (B > R + 5) & (B > 35) & (Y < 150)
    return ero(dil2(blue, 1), 1)


def luma(im):
    return 0.2126 * im[..., 0] + 0.7152 * im[..., 1] + 0.0722 * im[..., 2]


# ---------------------------------------------------------------- base

def build_base(src_dir, half_dir, out_dir, canvas=(1640, 2048), log=print):
    """14 层统一到 1×；1× 缺失的从 0.5× 上采样。"""
    import os
    made = []
    for n in Z:
        f1 = os.path.join(src_dir, n + '.png')
        if os.path.exists(f1):
            im = kit.load(f1); src = '1x'
        else:
            im = kit.resize(kit.load(os.path.join(half_dir, n + '.png')), canvas)
            src = '0.5x→1x'
        if im.shape[:2] != (canvas[1], canvas[0]):
            im = kit.resize(im, canvas)
        kit.save(im, os.path.join(out_dir, n + '.png'))
        made.append((n, src)); log('  base %-12s %s' % (n, src))
    return made


# ---------------------------------------------------------------- head C

def headc(layers, fx, fy, pivot, names=HEAD, log=print):
    """绕 pivot 各向异性缩放（先裁 alpha 包围盒，再 LANCZOS 缩放，再按 pivot 落位）。"""
    px, py = pivot
    out = {}
    for n in names:
        im = layers[n]
        al = im[..., 3]
        ys, xs = np.nonzero(al > 0)
        if len(ys) == 0:
            out[n] = im; continue
        x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
        sub = im[y0:y1, x0:x1]
        nw, nh = max(1, int(round(sub.shape[1] * fx))), max(1, int(round(sub.shape[0] * fy)))
        rs = kit.resize(sub, (nw, nh))
        nx = int(round(px + (x0 - px) * fx)); ny = int(round(py + (y0 - py) * fy))
        canvas = np.zeros_like(im)
        h, w = rs.shape[:2]
        canvas[ny:ny + h, nx:nx + w] = rs
        out[n] = canvas
        log('  headc %-12s %dx%d → %dx%d @(%d,%d)' % (n, x1 - x0, y1 - y0, nw, nh, nx, ny))
    return out


def new_anchor(p, pivot, fx, fy):
    return (pivot[0] + (p[0] - pivot[0]) * fx, pivot[1] + (p[1] - pivot[1]) * fy)


# ---------------------------------------------------------------- land

def neck_feather(head_base, feather=70, band=(640, 1000), log=print):
    """把颈口 70px 羽化烤进 head_base 的 alpha：只做竖直渐变，不逐列插值。"""
    al = head_base[..., 3]
    colband = al[:, band[0]:band[1]]
    rows = np.where(colband.max(1) > 8)[0]
    yb = int(rows.max())
    y1 = yb - feather
    yy = np.arange(al.shape[0], dtype=np.float32)
    w = np.clip((yb - yy) / max(1, feather), 0, 1)
    w = w * w * (3 - 2 * w)
    w = np.where(yy <= y1, 1.0, w)
    out = head_base.copy()
    out[..., 3] = al * w[:, None]
    log('  land head_base 颈底 y=%d，羽化 %dpx（y %d–%d）' % (yb, feather, y1, yb))
    return out


# ---------------------------------------------------------------- edge

INK = np.array([11, 35, 51], np.float32)


def edge_rebuild(im, band=4.5, aa=1.0, ink_ring=1.0, ink_mix=0.80, dt_bg=6,
                 guard=None, hair_lim=None):
    """guard：需要保护的区域（眼层）；hair_lim：该区域里"真正的发层"alpha。"""
    A = im[..., 3]
    mask = blue_mask(im)
    d = signed_dist(mask, cap=int(band) + 1)
    bd = np.abs(d) <= band
    dT = dist_to_true(A < 8, dt_bg + 2)
    inner = extrapolate(im, mask & (d > 1.5), 18)
    outer_ok = (~mask) & (A > 200) & (d < -3.0)
    outer = extrapolate(im, outer_ok, 18)
    covY = smoothstep(0.5 + d / aa)
    covX = smoothstep(0.5 + (d - ink_ring) / aa)
    inkc = INK * ink_mix + inner * (1 - ink_mix)
    col = (outer * (1 - covY[..., None]) + inkc * np.clip(covY - covX, 0, 1)[..., None]
           + inner * covX[..., None])
    # 贴着透明区的外轮廓：外侧不该是"邻近材质"（会把肤色/金发拉进发丛），
    # 直接按本材底色 + alpha 收边，避免外插色污染
    sil = bd & (dT <= dt_bg) & (d < 0.5)
    col = np.where(sil[..., None], (inkc * np.clip(covY - covX, 0, 1)[..., None] +
                                    inner * covX[..., None]), col)
    # 只在"真外轮廓（贴透明区）"和"发压皮肤的内缘"上做墨边，
    # 衣服内部的浅色细节洞口不动（否则会在整件衣服上撒墨点）
    R, G = im[..., 0], im[..., 1]
    skin_side = (~mask) & (d < -1.5) & (A > 250) & (R > 170) & (G > 140)
    active = bd & ((dT <= dt_bg) | (dil2(skin_side, 3) & (d < 1.5)))
    if guard is not None:
        # 眼区：只给真正的发层（及其 1px 外沿）上墨，
        # 避免把眼球自身的深色睫毛/眼线当成发缘，把可见眼压成黑块
        near_hair = dil2(hair_lim > 8, 1) if hair_lim is not None else np.zeros(guard.shape, bool)
        active = active & (~guard | near_hair)
    out = np.array(im, copy=True)
    out[..., :3] = np.where(active[..., None], col, out[..., :3])
    side = active & (d < 0.5) & (dT <= dt_bg)
    out[..., 3] = np.where(side, 255.0 * covY, out[..., 3])
    dead = side & (out[..., 3] < 6) & (A < 40)
    out[..., 3] = np.where(dead, 0, out[..., 3])
    out[..., :3] = np.where(dead[..., None], 0, out[..., :3])
    return out


# ---------------------------------------------------------------- skin

def lab(rgb):
    r, g, b = [np.clip(rgb[..., i], 0, 255) / 255.0 for i in range(3)]
    f = lambda u: np.where(u > 0.04045, ((u + 0.055) / 1.055) ** 2.4, u / 12.92)
    r, g, b = f(r), f(g), f(b)
    X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    Y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
    gg = lambda u: np.where(u > 0.008856, np.cbrt(u), 7.787 * u + 16 / 116)
    fx, fy, fz = gg(X), gg(Y), gg(Z)
    return np.stack([116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)], -1)


def hf(g, r=2.0):
    return g - kit.blur_f(g, r)


def medfilt(a, r):
    p = np.pad(a, ((r, r), (r, r), (0, 0)), mode='edge')
    st = np.stack([p[dy:dy + a.shape[0], dx:dx + a.shape[1]]
                   for dy in range(2 * r + 1) for dx in range(2 * r + 1)], 0)
    return np.median(st, 0).astype(np.float32)


def grain_noise(shape, amp, seed=3):
    rng = np.random.default_rng(seed)
    h, w = shape
    g = rng.normal(0, 1, (h + 3, w + 3)).astype(np.float32)
    im = Image.fromarray(((g - g.min()) / (np.ptp(g) + 1e-6) * 255).astype(np.uint8))
    t = np.array(im.resize((w, h), Image.BICUBIC), np.float32)
    t = hf(t, 1.4)
    return t / max(1e-6, float(np.abs(t).mean())) * amp


def cheek_ref(im, skin, axis_x=904, box=(60, 46), yc=946, dx=148):
    """口径：同高度、左右对称两块脸颊的中位（HF 中位）。"""
    H, W = im.shape[:2]
    Y = luma(im)
    h = hf(Y, 1.0)
    vals = []
    for cx in (axis_x - dx, axis_x + dx):
        cx = int(round(cx)); yc = int(round(yc))
        x0, x1 = cx - int(box[0]) // 2, cx + int(box[0]) // 2
        y0, y1 = yc, yc + int(box[1])
        m = skin[y0:y1, x0:x1]
        if m.sum() > 50:
            vals.append(float(np.median(np.abs(h[y0:y1, x0:x1][m]))))
    return (float(np.median(vals)) if vals else 0.0), vals


def skin_fix(im, regions, cheek=None, log=print):
    A = im[..., 3]
    rgb = im[..., :3]
    Y = luma(im)
    mx = rgb.max(2); mn = rgb.min(2)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    hair = dil2(blue_mask(im), 2)
    skin = (A > 250) & (~hair) & (Y > 175) & (sat < 0.38)
    ck = cheek or {}
    ref, pair = cheek_ref(im, skin, **ck)
    out = np.array(im, copy=True)
    H, W = im.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W]
    hfY = np.abs(hf(luma(im), 1.0))
    for name, kind, par, mr in regions:
        if kind == 'ellipse':
            cx, cy, rx, ry = par
            m = (((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= 1
        else:
            x0, y0, x1, y1 = par
            m = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1)
        m = m & skin
        if m.sum() < 100:
            log('  skin %s 皮肤像素不足' % name); continue
        ys, xs = np.nonzero(m)
        y0, y1 = ys.min() - mr - 2, ys.max() + mr + 3
        x0, x1 = xs.min() - mr - 2, xs.max() + mr + 3
        sub = rgb[y0:y1, x0:x1].copy()
        msub = m[y0:y1, x0:x1]
        ring = dil2(msub, 5) & ~msub & skin[y0:y1, x0:x1]
        patch = medfilt(sub, mr)
        d = lab(sub)[ring].mean(0) - lab(patch)[msub].mean(0)
        patch[msub] += np.array([d[0], d[1] * 0.9, d[2] * 0.9], np.float32)
        # 颗粒回填：以对称脸颊中位为目标，迭代到 0.95–1.05
        amp = 0.0
        for _ in range(4):
            cur = float(np.median(np.abs(hf(patch.mean(2), 1.0))[msub]))
            if cur >= ref * 1.00:
                break
            amp += (ref * 1.0 - cur) * 0.55
            patch[msub] += grain_noise(msub.shape, amp, seed=zlib.crc32(str(name).encode()) % 1000)[msub][..., None]
        patch = np.clip(patch, 0, 255)
        f = np.clip(kit.blur_f(msub.astype(np.float32) * 255, 0.7) / 255.0, 0, 1)[..., None]
        out[y0:y1, x0:x1, :3] = patch * f + sub * (1 - f)
        out[y0:y1, x0:x1, 3] = np.maximum(out[y0:y1, x0:x1, 3], msub * 255)
        cur = float(np.median(hfY[y0:y1, x0:x1][msub]))
        dE = float(np.linalg.norm(lab(out[y0:y1, x0:x1, :3])[msub].mean(0) - lab(sub)[ring].mean(0)))
        log('  skin %-2s px=%5d med=%d  HF比 %.2f  ΔE %.1f'
            % (name, int(msub.sum()), mr, cur / max(1e-6, ref), dE))
    return out, {'ref': ref, 'pair': pair}


# ---------------------------------------------------------------- lines

def thin(mask, maxiter=60):
    img = mask.astype(np.uint8).copy()

    def nb(a):
        p = np.pad(a, 1)
        P2 = p[:-2, 1:-1]; P3 = p[:-2, 2:]; P4 = p[1:-1, 2:]; P5 = p[2:, 2:]
        P6 = p[2:, 1:-1]; P7 = p[2:, :-2]; P8 = p[1:-1, :-2]; P9 = p[:-2, :-2]
        B = P2 + P3 + P4 + P5 + P6 + P7 + P8 + P9
        seq = [P2, P3, P4, P5, P6, P7, P8, P9, P2]
        A = sum(((seq[i] == 0) & (seq[i + 1] == 1)).astype(np.uint8) for i in range(8))
        return B, A, P2, P3, P4, P5, P6, P7, P8, P9

    for _ in range(maxiter):
        changed = False
        for step in (0, 1):
            B, A, P2, P3, P4, P5, P6, P7, P8, P9 = nb(img)
            if step == 0:
                c = (img == 1) & (B >= 2) & (B <= 6) & (A == 1) & ((P2 * P4 * P6) == 0) & ((P4 * P6 * P8) == 0)
            else:
                c = (img == 1) & (B >= 2) & (B <= 6) & (A == 1) & ((P2 * P4 * P8) == 0) & ((P2 * P6 * P8) == 0)
            if c.any():
                img[c] = 0
                changed = True
        if not changed:
            break
    return img.astype(bool)


def trace(skel):
    # 顺序定死（排序后遍历），避免 set 迭代受 PYTHONHASHSEED 影响导致重跑不逐字节一致
    pts = sorted(map(tuple, np.argwhere(skel)))
    ptset = set(pts)
    used = set()
    paths = []

    def nbrs(p):
        y, x = p
        return [(y + dy, x + dx) for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                if (dy or dx) and (y + dy, x + dx) in ptset]

    starts = [p for p in pts if len(nbrs(p)) == 1]
    for s in starts + pts:
        if s in used:
            continue
        path = [s]; used.add(s); cur = s
        while True:
            nx = [q for q in nbrs(cur) if q not in used]
            if not nx:
                break
            nx.sort(key=lambda q: abs(q[0] - cur[0]) + abs(q[1] - cur[1]))
            cur = nx[0]; path.append(cur); used.add(cur)
        if len(path) >= 12:
            paths.append(np.array([(x, y) for y, x in path], np.float32))
    return paths


def render_path(path, w0, w1, size, ss=8):
    W, H = size
    n = len(path)
    p = path[::max(1, n // 24)].astype(np.float32)
    if len(p) < 2:
        return np.zeros((H, W), np.float32), []
    img = Image.new('L', (W * ss, H * ss), 0)
    dr = ImageDraw.Draw(img)
    # 简单 Catmull-Rom 加密
    dense = []
    for i in range(len(p) - 1):
        a, b = p[i], p[i + 1]
        c = p[min(i + 2, len(p) - 1)]; d0 = p[max(i - 1, 0)]
        for t in np.linspace(0, 1, 12, endpoint=False):
            t2, t3 = t * t, t * t * t
            q = 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d0) * t2 +
                       (-a + 3 * b - 3 * c + d0) * t3)
            dense.append(q)
    dense.append(p[-1])
    m = len(dense) - 1
    widths = []
    for i in range(m):
        t = i / max(1, m)
        wpx = (w0 * (1 - t) + w1 * t) * ss
        widths.append(wpx)
        dr.line([dense[i][0] * ss, dense[i][1] * ss, dense[i + 1][0] * ss, dense[i + 1][1] * ss],
                fill=255, width=max(1, int(round(wpx))))
        r = wpx / 2
        for (cx, cy) in (dense[i], dense[i + 1]):
            dr.ellipse([cx * ss - r, cy * ss - r, cx * ss + r, cy * ss + r], fill=255)
    arr = np.array(img.resize((W, H), Image.BOX), np.float32) / 255.0
    return arr, widths


def hair_lines(im, roi=(480, 600, 1260, 1320), w0=3.6, w1=0.8, log=print,
               scale=1.0, limit=None, exclude=None):
    """scale：画布相对 1× 的比例（0.5× 画布传 0.5，否则擦除/模糊足迹会放大一倍）。
    exclude：要从 ROI 里挖掉的矩形（x0,y0,x1,y1），用于把眼球区排除在暗线检测外。"""
    rgb = im[..., :3]
    A = im[..., 3]
    Y = luma(im)
    mask = blue_mask(im)
    d = signed_dist(mask, cap=6)
    x0, y0, x1, y1 = roi
    r = np.zeros(Y.shape, bool); r[y0:y1, x0:x1] = True
    if exclude is not None:
        ex0, ey0, ex1, ey1 = exclude
        r[ey0:ey1, ex0:ex1] = False
    base = kit.blur_f(Y, 6.0)      # 检测用基线，刻意不随 scale 缩（缩了会丢掉发束暗线）
    line = mask & r & (d > 3.0 * scale) & (Y < base - 8) & (Y < 125)
    if limit is not None:
        line = line & limit
    ed = np.full(Y.shape, 99.0, np.float32)
    cur = line.copy()
    ed[cur] = 0
    for i in range(1, 5):
        cur = ero(cur, 1)
        ed[(ed == 99) & cur] = i
    thin_px = line & (ed <= 3.2)
    skel = thin(thin_px)
    paths = [p for p in trace(skel) if len(p) >= 55]
    keep = np.zeros(Y.shape, bool)
    for p in paths:
        for (px_, py_) in p.astype(int):
            if 0 <= py_ < Y.shape[0] and 0 <= px_ < Y.shape[1]:
                keep[py_, px_] = True
    if not paths:
        log('  lines 未找到发束暗线'); return im
    newcov = np.zeros(Y.shape, np.float32)
    for p in paths:
        c, _ = render_path(p, w0, w1, (im.shape[1], im.shape[0]))
        newcov = np.maximum(newcov, c)
    col = np.median(rgb[line], 0) if line.any() else np.array([22, 32, 52], np.float32)
    lowc = np.stack([kit.blur_f(rgb[..., c], 4.0 * scale) for c in range(3)])
    lowc = np.moveaxis(lowc, 0, -1)
    erase = np.clip(dil2(line, max(1, int(round(2 * scale)))).astype(np.float32) * 0.85, 0, 1)
    out = np.array(im, copy=True)
    er = erase[..., None]
    out[..., :3] = out[..., :3] * (1 - er) + lowc * er
    a = np.clip(newcov, 0, 1)[..., None] * (np.clip(A[..., None] / 255.0, 0, 1))
    out[..., :3] = out[..., :3] * (1 - a) + col * a
    log('  lines 发束 %d 条（骨架 %d px），宽 %.1f→%.1f，擦除 %d px'
        % (len(paths), int(skel.sum()), w0, w1, int(erase.sum())))
    return out


def mouth_line(im, roi=(855, 1100, 995, 1190), width=3.0, log=print, scale=1.0):
    rgb = im[..., :3]
    Y = luma(im)
    x0, y0, x1, y1 = roi
    R, G = rgb[..., 0], rgb[..., 1]
    m = np.zeros(Y.shape, bool); m[y0:y1, x0:x1] = True
    ink = m & (Y < 150) & (R > G + 20)
    if ink.sum() < 40:
        log('  mouth 无嘴线，跳过'); return im
    sk = thin(ink)
    paths = [p for p in trace(sk) if len(p) >= 18]
    if not paths:
        log('  mouth 骨架不足，跳过'); return im
    cov = np.zeros(Y.shape, np.float32)
    for p in paths:
        c, _ = render_path(p, width, width, (im.shape[1], im.shape[0]))
        cov = np.maximum(cov, c)
    col = np.median(rgb[ink], 0)
    lowc = np.moveaxis(np.stack([kit.blur_f(rgb[..., c], 4.0 * scale) for c in range(3)]), 0, -1)
    er = np.clip(dil2(ink, max(1, int(round(2 * scale)))).astype(np.float32) * 0.9, 0, 1)[..., None]
    out = np.array(im, copy=True)
    out[..., :3] = out[..., :3] * (1 - er) + lowc * er
    a = np.clip(cov, 0, 1)[..., None]
    out[..., :3] = out[..., :3] * (1 - a) + col * a
    log('  mouth 线宽 %.1f，%d 条，擦除 %d px' % (width, len(paths), int(er.sum())))
    return out


# ---------------------------------------------------------------- frames

def compose(layers, state):
    name, cn, eyes, mouth = state
    out = np.zeros_like(layers['body'])
    order = ['body', 'book', 'head_base'] + list(eyes) + ['brow_l', 'brow_r', mouth, 'hair']
    for n in order:
        out = kit.over(out, layers[n])
    return out


def unify_ink(layer, box, width, log=print):
    """眉眼弧线重描：骨架提取 → 8× 超采样等宽重绘（起收笔一致，1px 抗锯齿）。"""
    x0, y0, x1, y1 = box
    Y = luma(layer)
    A = layer[..., 3]
    m = np.zeros(Y.shape, bool)
    m[y0:y1, x0:x1] = True
    ink = m & (Y < 95) & (A > 200)
    if ink.sum() < 30:
        log('  arc %s 线像素不足，跳过' % box)
        return layer
    sk = thin(ink)
    paths = [p for p in trace(sk) if len(p) >= 14]
    if not paths:
        return layer
    cov = np.zeros(Y.shape, np.float32)
    for p in paths:
        c, _ = render_path(p, width, width, (layer.shape[1], layer.shape[0]))
        cov = np.maximum(cov, c)
    col = np.median(layer[..., :3][ink], 0)
    low = np.moveaxis(np.stack([kit.blur_f(layer[..., c], 3.0) for c in range(3)]), 0, -1)
    er = np.clip(dil2(ink, 2).astype(np.float32) * 0.9, 0, 1)[..., None]
    out = np.array(layer, copy=True)
    out[..., :3] = out[..., :3] * (1 - er) + low * er
    al = np.clip(cov, 0, 1)[..., None] * (np.clip(A[..., None] / 255.0, 0, 1))
    out[..., :3] = out[..., :3] * (1 - al) + col * al
    al2 = np.clip(dil2(cov > 0.3, 1).astype(np.float32), 0, 1)[..., None]
    out[..., 3:4] = np.maximum(out[..., 3:4], 255 * al2 * (A[..., None] / 255.0))
    log('  arc %d 条，宽 %.1fpx，擦 %d px' % (len(paths), width, int(er.sum())))
    return out
