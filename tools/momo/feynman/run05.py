#!/usr/bin/env python3
"""0.5× 原生重建（本版唯一出包口径）。

一条命令从 v2.3 基座重跑到 v3.4（刘海开口 + 眼区墨边保护）：
  python3 run05.py            # 默认 --pack 共享盘 B-layers-v23，--out 共享盘 B-layers-final
可选：--no-arc 跳过眉眼弧线重描（v3.3/v3.4 均用此开关），--work 改中间产物目录。
"""
import argparse, json, os, shutil
import numpy as np
import kit, steps, guide, fix35

DEF_PACK = '/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-v23'
DEF_OUT = '/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-final'
DEF_REPO = 'apps/desktop/src/renderer/src/assets/momo/feynman'
DEF_GUIDE = '/workspace/StudyMate-pt3zvs4r/.attachments/file_zc7bwk1pvol-ws-3cd77ecd/file_zc7bwk1pvol-ws_image.png'
DEF_WORK = '/workspace/StudyMate-pt3zvs4r/work/fey05'

SC = 0.5
HEAD_SCALE = (1.06, 0.94)
PIVOT = (409.5, 619.5)
FEATHER = 35                       # 70px@1× 的等价
SKIN = [('A', 'ellipse', (361.2, 492.2, 60.9, 32.9), 5),
        ('B', 'ellipse', (526.6, 499.4, 23.9, 15.0), 5)]
CHEEK = dict(axis_x=454.5, box=(30, 23), yc=481.8, dx=78.5)
HAIR_ROI = (227, 317, 645, 660)
MOUTH_ROI = (428, 554, 503, 597)
MOUTH_STATES = {'calm', 'think'}
WIN = (1.8, 0.4)                   # 发束暗线 3.6→0.8 @1× 的 0.5× 等价
MOUTH_W = 1.5                      # 嘴线 3.0@1×
BROW_W = 2.5                       # 眉眼 5.0@1×
# v3.4 刘海开口：只抬右眼上方那一束（0.5× 坐标，头型 C 之后）。
# 规则：逐列按"眼睛上缘 - gap"切断发层 α，仅作用于压眼的那一段（发底边在眼上缘 +tol 内）；
# 压在外眼角/侧发上的段（底边更低）一律不动，避免切出悬空碎片——这版剪影因此零改动。
FRINGE = dict(gap=2.0, tol=10, aa=1.0, thr=128)



def p(*a):
    print(*a, flush=True)


def calibrate(gmask, alpha):
    """用发层外接框标定 图片→画布 的 s/ox/oy（引导线就是画这个框的）。"""
    ys, xs = np.nonzero(gmask)
    sg = guide.rows_lr(gmask)
    sa = guide.alpha_lr(alpha)
    gx0, gx1 = xs.min(), xs.max()
    ax0 = min(v[0] for v in sa.values()); ax1 = max(v[1] for v in sa.values())
    ay0 = min(sa)
    gy0 = min(sg)
    s = (ax1 - ax0) / max(1, gx1 - gx0)
    ox = ax0 - gx0 * s
    oy = ay0 - gy0 * s
    return s, ox, oy, sg, sa


def guide_targets(sg, s, ox, oy, y0, y1, sy=None):
    """画布逐行（y0..y1）的左右目标 x。"""
    tl, tr = {}, {}
    gys = sorted(sg)
    ga = np.array(gys, np.float32)
    gl = np.array([sg[y][0] for y in gys], np.float32)
    gr = np.array([sg[y][1] for y in gys], np.float32)
    wd = gr - gl
    med = float(np.median(wd))
    ok = (wd > 0.60 * med) & (wd < 1.25 * med)
    gys = [y for y, k in zip(gys, ok) if k]
    ga = np.array(gys, np.float32)
    gl = gl[ok]; gr = gr[ok]
    for y in range(y0, y1):
        gy = (y - oy) / (sy or s)
        if gy < ga[0] - 6 or gy > ga[-1] + 6:
            continue
        tl[y] = float(np.interp(gy, ga, gl)) * s + ox
        tr[y] = float(np.interp(gy, ga, gr)) * s + ox
    return tl, tr


def calibrate_y(sg, alpha, sx, ox, y_lo=0.60, y_hi=1.15):
    sa = guide.alpha_lr(alpha, 100)
    rows = sorted(sa)
    best = None
    for sy in np.arange(y_lo, y_hi, 0.01):
        for oy in np.arange(-120, 140, 4.0):
            tl, tr = guide_targets(sg, sx, ox, oy, rows[0], rows[-1], sy=sy)
            if len(tl) < 0.5 * len(rows):
                continue
            d = []
            for y in rows[::3]:
                if y not in tl:
                    continue
                d.append(abs(sa[y][0] - tl[y])); d.append(abs(sa[y][1] - tr[y]))
            if not d:
                continue
            sc = float(np.median(d))
            if best is None or sc < best[0]:
                best = (sc, sy, oy)
    return best


def warp(hair, tl, tr):
    out = np.zeros_like(hair)
    H, W = hair.shape[:2]
    src = guide.alpha_lr(hair[..., 3])
    for y in range(H):
        if y not in src or y not in tl:
            out[y] = hair[y]; continue
        cl, cr = src[y]; a, b = tl[y], tr[y]
        if cr - cl < 10 or b - a < 10 or not (0.6 * (cr - cl) < (b - a) < 2.2 * (cr - cl)):
            out[y] = hair[y]; continue
        xs = np.arange(W, dtype=np.float32)
        ms, mt = (cl + cr) / 2.0, (a + b) / 2.0
        sx = np.where(xs < mt, cl + (xs - a) * (ms - cl) / max(1e-6, mt - a),
                      ms + (xs - mt) * (cr - ms) / max(1e-6, b - mt))
        for c in range(4):
            row = np.stack([hair[y, :, c], hair[y, :, c]])
            out[y, :, c] = kit.bilinear(row, sx, np.zeros_like(sx))
    return out



def smooth_curve(d, r=2):
    ys = sorted(d)
    v = np.array([d[y] for y in ys], np.float32)
    k = np.ones(2 * r + 1) / (2 * r + 1)
    v = np.convolve(np.pad(v, r, mode='edge'), k, 'valid')
    return {y: float(x) for y, x in zip(ys, v)}


def rebuild_silhouette(hair, tl, tr, y_max=9999):
    """只推移外缘：按行把左右边界挪到引导线；内部（含额头这种原有空洞）一律不动。"""
    H, W = hair.shape[:2]
    tl = smooth_curve(tl); tr = smooth_curve(tr)
    a0 = hair[..., 3].astype(np.float32)
    a = a0.copy()
    rgb = hair[..., :3].copy()
    old = a0 > 8
    fill = None
    xs = np.arange(W, dtype=np.float32)
    for y in sorted(tl):
        if y >= y_max:
            continue
        L, Rr = tl[y], tr[y]
        cov = np.clip(xs - (L - 0.5), 0, 1) * np.clip((Rr + 0.5) - xs, 0, 1)
        row = a0[y] * cov
        ix = np.where(a0[y] > 8)[0]
        if len(ix) < 4:
            continue
        cl, cr = ix[0], ix[-1]
        ext = np.zeros(W, bool)
        ext[max(0, int(L)):cl] = True
        ext[cr + 1:min(W, int(Rr) + 1)] = True
        row[ext] = np.maximum(row[ext], 255.0 * cov[ext])
        a[y] = row
        need = ext & (a0[y] < 8) & (row > 4)
        if need.any():
            if fill is None:
                fill = steps.extrapolate(hair, old, 24)
            rgb[y][need] = fill[y][need]
    out = hair.copy()
    out[..., :3] = rgb
    out[..., 3] = a
    return out

def lift_fringe(hair, eye, gap=2.0, tol=10, aa=1.0, thr=128, log=print):
    """只抬"压住右眼的那一束"：逐列按眼睛上缘 - gap 切断发层 α（1px AA）。

    - 判定：该列发层底边（α>thr 的最下一行）落在 [眼上缘-8, 眼上缘+tol] 内，才算压眼那一束；
      底边更低的是外眼角/侧发，一律不动（否则会切出悬空碎片、并把剪影一起带走）。
    - 只读取 eye 层的 α 作几何基准，不改 eye 层本身。
    """
    m = eye[..., 3] > 40
    ea = eye[..., 3]
    H, W = m.shape
    out = hair.copy()
    a = hair[..., 3]
    lifts = []
    for x in range(W):
        ys = np.nonzero(m[:, x])[0]
        if len(ys) < 4:
            continue
        et = int(ys.min())
        hs = np.nonzero(a[:, x] > thr)[0]
        if len(hs) == 0:
            continue
        b = int(hs.max())
        if b > et + tol or b < et - 8:
            continue
        target = float(et - gap)
        if b <= target:
            continue
        y0 = max(0, int(min(b, target) - 4))
        y1 = min(H, et + tol + 1)
        yy = np.arange(y0, y1, dtype=np.float32)
        out[y0:y1, x, 3] = a[y0:y1, x] * np.clip((target - yy) / aa + 0.5, 0, 1)
        lifts.append(b - target)
    m2 = (ea[442:487, 487:580] > 40)
    before = float((a[442:487, 487:580][m2] / 255.0).mean()) if m2.any() else 0.0
    after = float((out[..., 3][442:487, 487:580][m2] / 255.0).mean()) if m2.any() else 0.0
    log('  fringe 抬升 %d 列（平均 %.1fpx 最大 %.1fpx），眼区发遮盖 %.1f%% → %.1f%%'
        % (len(lifts), (np.mean(lifts) if lifts else 0), (max(lifts) if lifts else 0),
           100 * before, 100 * after))
    return out


def deviation(alpha, tl, tr):
    sa = guide.alpha_lr(alpha)
    dl, dr = [], []
    for y, (l, r) in sa.items():
        if y in tl:
            dl.append(abs(l - tl[y])); dr.append(abs(r - tr[y]))
    d = np.array(dl + dr) if dl else np.array([0.0])
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', default=DEF_PACK)
    ap.add_argument('--guide', default=DEF_GUIDE)
    ap.add_argument('--out', default=DEF_OUT)
    ap.add_argument('--repo-assets', default=DEF_REPO)
    ap.add_argument('--work', default=DEF_WORK)
    ap.add_argument('--no-arc', action='store_true')
    a = ap.parse_args()
    W = a.work
    for d in ('','expr','expr05','layers','layers05'):
        os.makedirs(os.path.join(W, d), exist_ok=True)

    p('== 1 载入 0.5× 原生层')
    L = {n: kit.load(os.path.join(a.pack, 'layers-0.5x', n + '.png')) for n in steps.Z}
    hair_orig = L['hair'].copy()      # 原层发（v3.5 左耳回填用，判断"新盖住"）
    p('   14 层，820×1024 原生')

    p('== 2 头发轮廓按引导线收敛')
    m = guide.red_mask(a.guide)
    s, ox, oy0, sg, sa = calibrate(m, L['hair'][..., 3])
    cy = calibrate_y(sg, L['hair'][..., 3], s, ox)
    sy, oy = (cy[1], cy[2]) if cy else (s / s * s, oy0)
    p('   标定 sx=%.4f sy=%.4f ox=%.1f oy=%.1f（发层轮廓 ↔ 引导线，网格搜索）' % (s, sy, ox, oy))
    H = L['hair'].shape[0]
    tl, tr = guide_targets(sg, s, ox, oy, 0, H, sy=sy)
    # 只保留"引导线确实定义了轮廓"的行：目标宽度与该行发层宽度差 >55px 的（笔画横扫顶部/断笔）剔除
    sa0 = guide.alpha_lr(L['hair'][..., 3])
    bad = [y for y in tl if y in sa0 and abs((tr[y] - tl[y]) - (sa0[y][1] - sa0[y][0])) > 55]
    for y in bad:
        tl.pop(y, None); tr.pop(y, None)
    p('   剔除未定义轮廓的行 %d（横向笔画/断笔）' % len(bad))
    d0 = deviation(L['hair'][..., 3], tl, tr)
    tl = smooth_curve(tl); tr = smooth_curve(tr)
    L['hair'] = rebuild_silhouette(L['hair'], tl, tr)
    d1 = deviation(L['hair'][..., 3], tl, tr)
    p('   收敛前 |dev| p50=%.2f p90=%.2f max=%.2f' % tuple(np.percentile(d0, [50, 90, 100])))
    p('   收敛后 |dev| p50=%.2f p90=%.2f max=%.2f  ≤2px 行占比 %.0f%%'
      % (*np.percentile(d1, [50, 90, 100]), 100 * (d1 <= 2).mean()))
    json.dump({'sx': s, 'sy': sy, 'ox': ox, 'oy': oy, 'rows': len(tl),
               'dev_p50': float(np.percentile(d1, 50)), 'dev_p90': float(np.percentile(d1, 90)),
               'dev_max': float(d1.max()), 'ratio_le2': float((d1 <= 2).mean()),
               'left': {str(k): v for k, v in tl.items()},
               'right': {str(k): v for k, v in tr.items()}}, open(os.path.join(W, 'guides.json'), 'w'))
    np.save(os.path.join(W, 'dev_curve.npy'), d1)

    p('== 3 头型 C + 颈口 70px 羽化（0.5× 下 35px）')
    hm = steps.headc(L, HEAD_SCALE[0], HEAD_SCALE[1], PIVOT)
    L.update(hm)
    hair0 = steps.headc({'hair': hair_orig}, HEAD_SCALE[0], HEAD_SCALE[1], PIVOT,
                        names=['hair'], log=lambda *x: None)['hair']
    L['head_base'] = steps.neck_feather(L['head_base'], FEATHER, band=(310, 510))
    # 引导线随 C 一起变换，作为验收基准
    tl2 = {y: PIVOT[0] + (v - PIVOT[0]) * HEAD_SCALE[0] for y, v in tl.items()}
    tr2 = {y: PIVOT[0] + (v - PIVOT[0]) * HEAD_SCALE[0] for y, v in tr.items()}
    # 行的纵向也变；重建 y 索引
    tl3, tr3 = {}, {}
    for y in tl:
        ny = int(round(PIVOT[1] + (y - PIVOT[1]) * HEAD_SCALE[1]))
        if 0 <= ny < H:
            tl3[ny] = tl2[y]; tr3[ny] = tr2[y]
    d2 = deviation(L['hair'][..., 3], tl3, tr3)
    p('   C 之后 |dev| p50=%.2f p90=%.2f max=%.2f  ≤2px %.0f%%'
      % (*np.percentile(d2, [50, 90, 100]), 100 * (d2 <= 2).mean()))

    p('== 3b 刘海开口：只抬右眼上方那一束（左眼不进判定）')
    hair_pre = L['hair'].copy()          # 抬升前发层，供验收图对照（不进包）
    kit.save(hair_pre, os.path.join(W, 'hair_prelift.png'))
    L['hair'] = lift_fringe(L['hair'], L['eye_r_open'], gap=FRINGE['gap'],
                            tol=FRINGE['tol'], aa=FRINGE['aa'], thr=FRINGE['thr'])
    d3 = deviation(L['hair'][..., 3], tl3, tr3)
    p('   开口后 |dev| p50=%.2f p90=%.2f max=%.2f  ≤2px %.0f%%（外轮廓未动）'
      % (*np.percentile(d3, [50, 90, 100]), 100 * (d3 <= 2).mean()))
    np.save(os.path.join(W, 'dev_curve_c.npy'), d3)

    p('== 3c 右眼上方补结构 + think 眼重画（v3.5）')
    fix35.fill_forehead(L)
    L['hair'] = fix35.open_forehead(L['hair'], L['eye_r_open'])
    L['brow_r'] = kit.over(L['brow_r'], fix35.draw_brow(L['hair'].shape[1], L['hair'].shape[0]))
    L['eye_closed'] = fix35.build_eye_closed(L)
    think_L = fix35.think_brows(L)

    if not a.no_arc:
        p('== 4 眉眼弧线按 2.5px 统一（8× 超采样）')
        for n, box in (('brow_l', (300, 360, 420, 400)), ('brow_r', (480, 400, 600, 430)),
                       ('eye_closed', (300, 390, 620, 480))):
            L[n] = steps.unify_ink(L[n], box, BROW_W)

    p('== 5 五帧 + 质感三项')
    info = {}
    # 眼区保护：发缘墨边只作用在真正的发层上，不把眼球自身的睫毛/眼线当发缘压黑
    guard = steps.dil2(L['eye_r_open'][..., 3] > 8, 1)
    hair_lim = L['hair'][..., 3]
    eys, exs = np.nonzero(L['eye_r_open'][..., 3] > 8)
    eye_box = (int(exs.min()) - 2, int(eys.min()) - 2, int(exs.max()) + 3, int(eys.max()) + 3)

    def render(Lx, st):
        f = steps.compose(Lx, st)
        f = steps.edge_rebuild(f, band=2.6, aa=0.6, ink_ring=0.6, dt_bg=4,
                               guard=guard, hair_lim=Lx['hair'][..., 3])
        f, g = steps.skin_fix(f, SKIN, cheek=CHEEK)
        f = steps.hair_lines(f, roi=HAIR_ROI, w0=WIN[0], w1=WIN[1],
                             scale=SC, exclude=eye_box)
        if st[0] in MOUTH_STATES:
            f = steps.mouth_line(f, roi=MOUTH_ROI, width=MOUTH_W, scale=SC)
        return f, g

    # 刘海改前对照帧（同一套处理，只差发层那一束）
    Lpre = dict(L); Lpre['hair'] = hair_pre
    fpre, _ = render(Lpre, steps.STATES[0])
    kit.save(fpre, os.path.join(W, 'expr', 'expr_calm_prelift.png'))
    kit.save(fpre, os.path.join(W, 'expr05', 'expr_calm_prelift.png'))

    # v3.5：先出五帧（含耳回填/脸颊清理），再统一保存
    pre = {}
    cheek = {}
    for st in steps.STATES:
        f, g = render(think_L if st[0] == 'think' else L, st)
        f = fix35.restore_ear(f, L, hair0)
        f, nleft, _ = fix35.clean_cheek(f, L)
        pre[st[0]] = (f, g)
        cheek[st[0]] = nleft
    for st in steps.STATES:
        f, g = pre[st[0]]
        f = np.round(np.clip(f, 0, 255))      # 出 8bit 前定死取整，保证逐字节可复现
        kit.save(f, os.path.join(W, 'expr', 'expr_%s.png' % st[0]))
        kit.save(kit.resize(f, (820, 1024)), os.path.join(W, 'expr05', 'expr_%s.png' % st[0]))
        info[st[0]] = g
        p('   %-9s ok（脸颊剩余暗连通域 %d）' % (st[0], cheek[st[0]]))
    for n in steps.Z:
        kit.save(L[n], os.path.join(W, 'layers05', n + '.png'))

    p('== 6 发布')
    for sub in ('expr', 'expr-0.5x', 'layers', 'layers-0.5x'):
        os.makedirs(os.path.join(a.out, sub), exist_ok=True)
    for st in steps.STATES:
        n = st[0]
        for src, dst in ((os.path.join(W, 'expr', 'expr_%s.png' % n), os.path.join(a.out, 'expr')),
                         (os.path.join(W, 'expr05', 'expr_%s.png' % n), os.path.join(a.out, 'expr-0.5x')),
                         (os.path.join(W, 'expr05', 'expr_%s.png' % n), os.path.join(a.repo_assets, 'expr'))):
            os.makedirs(dst, exist_ok=True); shutil.copy(src, dst)
    for n in steps.Z:
        for src, dst in ((os.path.join(W, 'layers05', n + '.png'), os.path.join(a.out, 'layers-0.5x')),
                         (os.path.join(W, 'layers05', n + '.png'), os.path.join(a.repo_assets, 'layers'))):
            os.makedirs(dst, exist_ok=True); shutil.copy(src, dst)
    json.dump({'version': 'v3.5', 'scale': 0.5, 'grain': info,
               'cheek_dark_left': cheek,
               'dev_pre_lift': {'p50': float(np.percentile(d2, 50)), 'p90': float(np.percentile(d2, 90)),
                                'max': float(d2.max()), 'le2': float((d2 <= 2).mean())},
               'dev': {'p50': float(np.percentile(d3, 50)), 'p90': float(np.percentile(d3, 90)),
                       'max': float(d3.max()), 'le2': float((d3 <= 2).mean())},
               'fringe': FRINGE},
              open(os.path.join(W, 'build-info.json'), 'w'), indent=1, ensure_ascii=False)
    p('   done')


if __name__ == '__main__':
    main()
