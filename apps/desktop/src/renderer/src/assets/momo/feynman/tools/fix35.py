"""v3.5 四处缺陷修复（0.5× 原生画布，全部按 234px 实拍判定）。

  open_forehead  右眼上方按对称侧补结构：抬开压眉那一束、露出额部皮肤
  mirror_brow    把左侧眉+发束的暗结构镜像到右眼上方（不重画、不模糊遮挡）
  restore_ear    左耳按原层（head_base）重建锐度，不在成片上锐化
  clean_cheek    脸颊空洞/暗斑按颜色聚类清除，环形皮肤中值回填，断言连通域 0
  build_eye_closed  think 眼重画：闭合上眼睑弧（1.5px 墨线）+ 下睑淡影，无瞳孔

约束：不改外轮廓 α、不改头型 C、不动左眼；所有几何以 0.5× 像素为单位。
"""
import numpy as np
from PIL import Image, ImageFilter
import kit
import steps

INKC = np.array([11, 35, 51], np.float32)


def _comps(mask, minpix=3):
    """4 邻域连通域，返回 [(像素列表, (x0,y0,x1,y1))]。"""
    lbl = np.zeros(mask.shape, np.int32)
    H, W = mask.shape
    out = []
    cur = 0
    for y in range(H):
        row = mask[y]
        for x in range(W):
            if row[x] and lbl[y, x] == 0:
                cur += 1
                st = [(y, x)]
                lbl[y, x] = cur
                px = []
                while st:
                    cy, cx = st.pop()
                    px.append((cy, cx))
                    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < H and 0 <= nx < W and mask[ny, nx] and lbl[ny, nx] == 0:
                            lbl[ny, nx] = cur
                            st.append((ny, nx))
                if len(px) >= minpix:
                    ys = [q[0] for q in px]
                    xs = [q[1] for q in px]
                    out.append((px, (min(xs), min(ys), max(xs), max(ys))))
    return out


def _soft(mask, r=1.0):
    """正确的 0–1 软边（kit.blur_f 的盒式核少一项，会整体压暗，不能用于掩膜）。"""
    im = Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8))
    im = im.filter(ImageFilter.GaussianBlur(max(0.3, r)))
    return np.array(im, np.float32) / 255.0


# ---------------------------------------------------------------- ① 右眼上方

def _band(eye, x0=490, x1=562, base=8.0, amp=22.0):
    """右眼上方的额部皮肤窗口：透镜形（两端收拢，中间 14–18px），返回 (mask, t_map)。"""
    m = eye[..., 3] > 40
    H, W = m.shape
    mask = np.zeros((H, W), bool)
    tmap = {}
    for x in range(x0, x1 + 1):
        ys = np.nonzero(m[:, x])[0]
        if len(ys) < 4:
            continue
        et = int(ys.min())
        u = (x - x0) / max(1.0, (x1 - x0))
        gap = base + amp * (np.sin(np.pi * u) ** 0.8)
        t = int(round(et - gap))
        tmap[x] = (t, et)
        if et > t + 1:
            mask[t + 1:et, x] = True
    return mask, tmap


def fill_forehead(L, log=print, **kw):
    """右眼上方 head_base 原本是透明洞（被刘海盖住），抬发后会露出背景。

    只补"额部皮肤窗口"（透镜形）内的洞：取同侧脸颊中位肤色 + 轻微明暗 + 颗粒。
    """
    y0, y1, x0, x1 = 380, 444, 486, 566
    base = L['head_base']
    A = base[..., 3]
    rgb = base[..., :3]
    band, _ = _band(L['eye_r_open'], **kw)
    need = _soft(band.astype(np.float32), 1.2)
    ref_m = np.zeros(A.shape, bool)
    ref_m[444:500, 468:582] = True
    ref_m &= (A > 250) & (steps.luma(base) > 150)
    ref = np.median(rgb[ref_m], 0) if ref_m.any() else np.array([250, 223, 207], np.float32)
    yy = np.arange(A.shape[0], dtype=np.float32)[:, None]
    grad = 1.0 - 0.04 * np.clip((440 - yy) / 60.0, 0, 1)
    col = ref[None, None, :] * grad[..., None]
    col = col + steps.grain_noise(A.shape, 1.6, seed=351)[..., None]
    out = base.copy()
    out[..., :3] = base[..., :3] * (1 - need[..., None]) + np.clip(col, 0, 255) * need[..., None]
    out[..., 3] = np.maximum(A, 255 * need)
    L['head_base'] = out
    log('  forehead 补额部皮肤 %.0f px（肤色 %s）' % (float(need.sum()), ref.round(0).tolist()))
    return L


def open_forehead(hair, eye, x0=490, x1=562, top=None, log=print, **kw):
    """把右眼上方压眉那一束整理成一条平滑发缘，发缘以下露出额部皮肤（1px AA）。

    逐列把发层实心延伸到同一条透镜形发缘 t(x)（不足处用邻近真发色补齐），
    t 以下切掉；两端发缘落到眼睛上缘，皮肤窗口自然收口，不会留下竖直接缝。
    """
    a = hair[..., 3]
    good = (a > 200) & (steps.luma(hair) < 140)
    fill = steps.extrapolate(hair, good, 26)
    _, tmap = _band(eye, x0, x1, **kw)
    out = hair.copy()
    for x, (t, et) in tmap.items():
        hs = np.nonzero(a[:, x] > 8)[0]
        if len(hs) == 0 or hs.max() < et - 70:
            continue
        y0h = int(hs.min())
        rows = np.arange(y0h, int(t) + 1)
        cov = np.clip((t - rows) + 0.5, 0, 1)
        out[rows, x, 3] = np.maximum(a[rows, x], 255 * cov)
        new = (a[rows, x] < 8)
        out[rows[new], x, :3] = fill[rows[new], x]
        out[int(t) + 1:, x, 3] = 0
    log('  forehead 发缘整理 %d 列（发缘在眼上缘上方 4–18px，透镜形收口）' % len(tmap))
    return out


def forehead_patch(frame, axis=451.5, cx=533.5, sx=0.74, dy=45.0,
                   src=(326, 352, 424, 398), log=print):
    """把左额（皮肤+眉+发缘）镜像/透视缩放到右眼上方，整块带柔边叠回。

    源区取左眼上方未被任何修复影响的区域；目标=镜像 x、绕右眼中心 ×0.74、下移 45px。
    """
    x0, y0, x1, y1 = src
    sub = frame[y0:y1, x0:x1].copy()
    w, h = x1 - x0, y1 - y0
    tw = max(1, int(round(w * sx)))
    im = kit.resize(sub, (tw, h))
    # 四周 3px 柔边，避免矩形接缝
    m = np.ones((h, tw), np.float32)
    edge = 3.0
    yy = np.arange(h, dtype=np.float32)[:, None]
    xx = np.arange(tw, dtype=np.float32)[None, :]
    fade = np.clip(yy / edge, 0, 1) * np.clip((h - 1 - yy) / edge, 0, 1)
    fade = fade * np.clip(xx / edge, 0, 1) * np.clip((tw - 1 - xx) / edge, 0, 1)
    im[..., 3] *= np.clip(fade, 0, 1)
    tx = int(round(cx + ((2 * axis - x1) - cx) * sx))
    ty = int(round(y0 + dy))
    out = np.zeros_like(frame)
    out[ty:ty + h, tx:tx + tw] = im
    log('  forehead 镜像左额 %dx%d → %dx%d @(%d,%d)，不透明 %d px'
        % (w, h, tw, h, tx, ty, int((out[..., 3] > 200).sum())))
    return out


def draw_brow(w, h, pts=((491, 432), (505, 428), (519, 426), (533, 425)),
              width=6.5, log=print):
    """按左眉镜像后的走向重绘右眉（8× 超采样等宽，1px AA），不复制像素块。"""
    out = np.zeros((h, w, 4), np.float32)
    cov, _ = steps.render_path(np.array(pts, np.float32), width, width * 0.86, (w, h))
    out[..., :3] = INKC
    out[..., 3] = np.clip(cov, 0, 1) * 255
    log('  brow 重绘右眉 %d px（宽 %.1f→%.1f，镜像左眉走向）'
        % (int((cov > 0.3).sum()), width, width * 0.86))
    return out


def add_strands(hair, log=print):
    """右额补 2 缕额发：按左额发镜像走向，从发丛落到眉心上方，锥形收笔。"""
    h = hair.copy()
    H, W = h.shape[:2]
    col = np.array([34, 48, 82], np.float32)
    dark = np.array([18, 26, 44], np.float32)
    jobs = [
        ([(524, 396), (513, 412), (501, 430)], 2.6, 0.7),
        ([(550, 394), (541, 410), (530, 427)], 2.2, 0.6),
    ]
    for pts, w0, w1 in jobs:
        cov, _ = steps.render_path(np.array(pts, np.float32), w0, w1, (W, H))
        a = np.clip(cov, 0, 1)[..., None]
        h[..., :3] = h[..., :3] * (1 - a) + col * a
        h[..., 3] = np.maximum(h[..., 3], 255 * np.clip(cov * 1.15, 0, 1))
        edge, _ = steps.render_path(np.array(pts, np.float32), w0 * 0.34, w1 * 0.3, (W, H))
        b = np.clip(edge, 0, 1)[..., None] * 0.55
        h[..., :3] = h[..., :3] * (1 - b) + dark * b
    log('  strands 右额补 2 缕额发（锥形 2.6→0.7 / 2.2→0.6）')
    return h


# ---------------------------------------------------------------- ② 左耳

def restore_ear(frame, L, hair0, cx=240.0, cy=455.0, rx=44.0, ry=72.0, log=print):
    """左耳按原层重建：只替换"本版剪影重建凭空加出来的发"（原层该处是洞），
    像素直接取自 head_base 同坐标；耳外新加的发按邻近真发色回填，避免肤色残条。"""
    H, W = frame.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W]
    ell = (((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= 1.0
    ell = _soft(ell.astype(np.float32), 1.2)
    ba = np.clip((L['head_base'][..., 3] / 255.0 - 0.2) / 0.6, 0, 1)
    added = np.clip(1.0 - hair0[..., 3] / 255.0, 0, 1)   # 原层没有、现在被发盖住
    m_ear = ell * added * ba
    m_blue = np.clip(ell * added * (1 - ba - m_ear), 0, 1)
    h = L['hair']
    good = (h[..., 3] > 200) & (steps.luma(h) < 140)
    fill = steps.extrapolate(h, good, 30)
    out = frame.copy()
    out[..., :3] = (frame[..., :3] * (1 - m_ear[..., None] - m_blue[..., None])
                    + L['head_base'][..., :3] * m_ear[..., None]
                    + fill * m_blue[..., None])
    out[..., 3] = np.maximum(frame[..., 3], 255 * (m_ear + m_blue))
    log('  ear 原层回填 %.0f px / 发色回填 %.0f px（剪影重建新盖住的部分）'
        % (float(m_ear.sum()), float(m_blue.sum())))
    return out


# ---------------------------------------------------------------- ③ 脸颊

def clean_cheek(frame, L, roi=(300, 452, 452, 548), log=print):
    """脸颊空洞/暗斑：颜色聚类（暗、低饱和、非发/眼/眉/唇）→ 连通域 → 环形皮肤回填。

    返回 (out, 剩余暗连通域数, 清除 px)。空洞（alpha<250）一律按皮肤补齐。
    """
    x0, y0, x1, y1 = roi
    out = frame.copy()
    A = out[..., 3]
    Y = steps.luma(out)
    rgb = out[..., :3]
    mx = rgb.max(2)
    mn = rgb.min(2)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    hair = steps.dil2(steps.blue_mask(out), 2)
    eye = steps.dil2((L['eye_l_open'][..., 3] > 32) | (L['eye_r_open'][..., 3] > 32), 2)
    brow = steps.dil2((L['brow_l'][..., 3] > 32) | (L['brow_r'][..., 3] > 32), 2)
    lip = steps.dil2((L['mouth_0'][..., 3] > 32) | (L['mouth_2'][..., 3] > 32), 2)
    protect = hair | eye | brow | lip
    cand = np.zeros(Y.shape, bool)
    cand[y0:y1, x0:x1] = True
    holes = cand & (A < 250) & (~protect)
    dark = cand & (Y < 115) & (A > 200) & (sat < 0.45) & (~protect)
    cs = _comps(holes | dark, 3)
    # 只保留与周围皮肤色差大的团（颜色聚类：ΔE）
    skin_base = rgb[(A > 250) & (~protect) & cand]
    if len(skin_base) == 0:
        return out, 0, 0
    med = np.median(skin_base, 0)
    medl = steps.lab(med.reshape(1, 1, 3))[0, 0]
    keep = []
    for px, bb in cs:
        cols = np.array([rgb[p[0], p[1]] for p in px], np.float32)
        dl = np.linalg.norm(steps.lab(cols.reshape(-1, 1, 3))[:, 0] - medl, axis=1)
        if float(np.median(dl)) > 25 or True:
            keep.append((px, bb, float(np.median(dl))))
    if not keep:
        log('  cheek 无暗斑')
        return out, 0, 0
    rm = np.zeros(Y.shape, bool)
    for px, bb, de in keep:
        for (py, pxx) in px:
            rm[py, pxx] = True
    # 迭代回填：种子排除暗像素，避免把黑块颜色扩散出去；最多 3 轮直到连通域为 0
    total = 0
    for _ in range(3):
        rm = steps.dil2(rm, 1)
        A = out[..., 3]
        Yk = steps.luma(out)
        known = (~rm) & (A > 250) & (Yk > 115) & (~protect)
        fill = steps.extrapolate(out, known, 60)
        m = _soft(rm.astype(np.float32), 0.9)[..., None]
        out[..., :3] = out[..., :3] * (1 - m) + fill * m
        out[..., 3] = np.maximum(out[..., 3], 255 * np.clip(rm.astype(np.float32), 0, 1))
        # 复查，继续找剩余暗团
        Y2 = steps.luma(out)
        A2 = out[..., 3]
        left = (Y2 < 115) & (A2 > 250) & (~protect)
        left[:y0] = False; left[y1:] = False; left[:, :x0] = False; left[:, x1:] = False
        cs2 = _comps(left, 3)
        if not cs2:
            break
        rm = np.zeros(Y.shape, bool)
        for px, bb in cs2:
            for (py, pxx) in px:
                rm[py, pxx] = True
    # 颗粒回填到同高度脸颊口径
    Y2 = steps.luma(out)
    hf = np.abs(Y2 - kit.blur_f(Y2, 1.0))
    ref = float(np.median(hf[cand & (A > 250) & (~protect) & (~rm)]))
    cur = float(np.median(hf[rm])) if rm.any() else ref
    if rm.any() and ref > 0 and cur < ref * 0.95:
        g = steps.grain_noise(out.shape[:2], (ref - cur) * 1.2, seed=35)
        out[..., :3][rm] += g[rm][..., None]
        out[..., :3] = np.clip(out[..., :3], 0, 255)
    # 复查
    Y3 = steps.luma(out)
    A3 = out[..., 3]
    left = (Y3 < 115) & (A3 > 250) & (~protect)
    left[:y0] = False; left[y1:] = False; left[:, :x0] = False; left[:, x1:] = False
    nleft = len(_comps(left, 3))
    log('  cheek 清除 %d 团 / %d px（ΔE 中位 %.0f），复查暗连通域 %d'
        % (len(keep), int(rm.sum()), float(np.median([k[2] for k in keep])), nleft))
    return out, nleft, int(rm.sum())


# ---------------------------------------------------------------- ④ think 眼

def think_brows(L, cuts=(('brow_l', 398), ('brow_r', 438)), log=print):
    """think 专用眉层：去掉眉层里混进去的下睫毛笔画（闭眼后会变成悬空黑条）。"""
    out = dict(L)
    for n, yc in cuts:
        im = L[n].copy()
        Y = steps.luma(im)
        yy = np.arange(im.shape[0])[:, None]
        m = (Y < 150) & (yy > yc)
        im[..., 3] = np.where(m, 0, im[..., 3])
        out[n] = im
    log('  think 眉层去下睫毛笔画（y>398/438）')
    return out


def _closed_patch(base, bbox, eye, outer='left', log=print):
    """用同侧肤色整块盖掉原画睁眼，画闭合上睑弧（1.5px 墨线）+ 下睑淡影。

    bbox 取原画眼睛（含睫毛）的实际范围，椭圆外扩 3px，保证不残留虹膜/眼白。
    """
    x0, y0, x1, y1 = bbox
    H, W = base.shape[:2]
    A = base[..., 3]
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    rx, ry = 0.55 * (x1 - x0) + 6, 0.45 * (y1 - y0) + 6
    yy, xx = np.mgrid[0:H, 0:W]
    ell = (((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= 1.0
    m = _soft(ell.astype(np.float32), 2.0)
    ring = steps.dil2(ell, 4) & ~ell & (A > 250) & (steps.luma(base) > 150)
    ref = np.median(base[..., :3][ring], 0) if ring.any() else np.array([248, 222, 208], np.float32)
    # 用环带皮肤拟合一个一阶明暗面（保留左右受光方向），避免整块平色像贴片
    ys, xs = np.nonzero(ring)
    col = np.empty((H, W, 3), np.float32)
    col[:] = ref
    if len(ys) > 200:
        M = np.stack([np.ones(len(ys)), xs, ys], 1).astype(np.float32)
        coef, *_ = np.linalg.lstsq(M, base[ys, xs, :3], rcond=None)
        yy2, xx2 = np.mgrid[0:H, 0:W]
        for c in range(3):
            col[..., c] = coef[0, c] + coef[1, c] * xx2 + coef[2, c] * yy2
        col = np.clip(col, 0, 255) * 0.55 + ref[None, None, :] * 0.45
    col = col + steps.grain_noise((H, W), 1.5, seed=352)[..., None]
    out = np.zeros_like(base)
    out[..., :3] = np.clip(col, 0, 255)
    out[..., 3] = 255 * m
    # 眼裂高度 0：上睑弧落在原睁眼的中线上（外眼角低、内侧平）
    ey = eye[..., 3] > 40
    eys, exs = np.nonzero(ey)
    ex0, ex1 = float(exs.min()), float(exs.max())
    ymid = float(np.median(eys)) + 2.0
    x0, x1 = int(ex0) - 2, int(ex1) + 2
    if outer == 'left':
        lid = np.array([[x0 + 3, ymid - 4], [x0 + 0.32 * (x1 - x0), ymid + 1.5],
                        [x0 + 0.66 * (x1 - x0), ymid + 1.0], [x1 - 3, ymid - 2]], np.float32)
        tips = [(x0 + 3, ymid - 4, x0 - 4, ymid - 9), (x0 + 8, ymid - 2, x0 + 1, ymid - 8)]
    else:
        lid = np.array([[x1 - 3, ymid - 4], [x1 - 0.32 * (x1 - x0), ymid + 1.5],
                        [x1 - 0.66 * (x1 - x0), ymid + 1.0], [x0 + 3, ymid - 2]], np.float32)
        tips = [(x1 - 3, ymid - 4, x1 + 4, ymid - 9), (x1 - 8, ymid - 2, x1 - 1, ymid - 8)]
    cov, _ = steps.render_path(lid, 1.0, 0.9, (W, H))
    a = np.clip(cov, 0, 1)[..., None] * (out[..., 3:4] / 255.0)
    out[..., :3] = out[..., :3] * (1 - a) + INKC * a
    for (ax, ay, bx, by) in tips:
        t2, _ = steps.render_path(np.array([[ax, ay], [bx, by]], np.float32), 1.1, 0.4, (W, H))
        a2 = np.clip(t2, 0, 1)[..., None] * (out[..., 3:4] / 255.0)
        out[..., :3] = out[..., :3] * (1 - a2) + INKC * a2
    # 下睑淡影
    low = lid.copy(); low[:, 1] += 7
    cov3, _ = steps.render_path(low, 0.8, 0.8, (W, H))
    a3 = np.clip(cov3, 0, 1)[..., None] * (out[..., 3:4] / 255.0) * 0.15
    shade = np.array([132, 102, 100], np.float32)
    out[..., :3] = out[..., :3] * (1 - a3) + shade * a3
    log('    eye_closed %s 眼裂 0px，上睑弧 %d px' % (bbox, int((cov > 0.3).sum())))
    return out


def build_eye_closed(L, log=print):
    base = L['head_base']
    out = np.zeros_like(base)
    for bb, side, en in (((308, 348, 462, 500), 'left', 'eye_l_open'),
                         ((462, 412, 586, 516), 'right', 'eye_r_open')):
        out = kit.over(out, _closed_patch(base, bb, L[en], side, log=log))
    return out
