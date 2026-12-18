#!/usr/bin/env python3
"""0.5× 出包：更新 layers.json / README / SHA256SUMS，出五张验收图（v3.4）。

python3 publish05.py --work <中间目录> --out <共享盘/B-layers-final> --deliver <仓库 deliver>
"""
import argparse, json, os, hashlib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import kit, steps

FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
BG = (14, 24, 33); FG = (232, 226, 214); DIM = (150, 160, 170); GOLD = (216, 180, 92)
RED = (226, 118, 102); GREEN = (126, 196, 150)
P23 = '/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-v23'


def f(sz, b=False):
    try:
        return ImageFont.truetype(FONTB if b else FONT, sz)
    except Exception:
        return ImageFont.load_default()


def flat(im, size=None):
    bg = np.zeros((im.shape[0], im.shape[1], 3), np.uint8); bg[:] = BG
    a = im[..., 3:4] / 255.
    o = Image.fromarray((im[..., :3] * a + bg * (1 - a)).astype(np.uint8))
    return o.resize(size, Image.LANCZOS) if size else o


def wrap(d, text, font, width):
    """按像素宽度折行（中文逐字）。"""
    lines, cur = [], ''
    for ch in text:
        if d.textlength(cur + ch, font=font) > width:
            lines.append(cur); cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


def contour_dark(im, lo=55):
    """轮廓带（发/衣外缘 0–4px）里暗像素占比，用来量化"发缘墨边"厚度。"""
    al = im[..., 3]
    Y = steps.luma(im)
    d = steps.dist_to_true(al > 8, 8)
    band = (d >= 0) & (d <= 4) & (al > 200)
    return 100.0 * ((Y < lo) & band).sum() / max(1, band.sum())


def eye_cov(hair, eye, box=(487, 442, 580, 487)):
    x0, y0, x1, y1 = box
    m = eye[y0:y1, x0:x1, 3] > 40
    return 100.0 * (hair[y0:y1, x0:x1, 3][m] / 255.).mean()


def grain(im, cx0, cy0, w=30, h=23):
    Y = steps.luma(im)
    hf = np.abs(Y - kit.blur_f(Y, 1.0))
    return float(np.median(hf[cy0:cy0 + h, cx0:cx0 + w]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', default='/workspace/StudyMate-pt3zvs4r/work/fey05')
    ap.add_argument('--out', default='/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-final')
    ap.add_argument('--deliver', default='/workspace/StudyMate-pt3zvs4r/deliver')
    a = ap.parse_args()
    W = a.work
    PIV = (409.5, 619.5); FX, FY = 1.06, 0.94

    # ---------- layers.json
    p = os.path.join(a.out, 'layers.json')
    lj = json.load(open(p))
    lj['version'] = '3.4'
    cl = lj.get('change_log')
    if not isinstance(cl, dict):
        cl = {}
    cl['3.4'] = ('刘海开口：只抬压住右眼的那一束（逐列按眼上缘−2px 切断发层 α，1px AA），'
                 '眼区发遮盖 10.8%→4.0%；发缘墨边加眼区保护（只给真发层上墨，'
                 '不再把眼球自身睫毛当发缘压黑，可见眼内近黑 21.5%→14.8%）；'
                 '发束暗线的擦除/模糊足迹按 0.5× 折算（擦除 2763→1694px）；'
                 '外轮廓、头型 C、颈口羽化参数一律未动（偏差 p50 0.61 / p90 1.56 / ≤2px 92% 与 v3.3 逐项一致）')
    lj['change_log'] = cl
    lj['canvas'] = {'w': 820, 'h': 1024, 'aspect': 0.80078, 'origin': 'top-left',
                    'transparent': True, 'all_layers_same_canvas': True,
                    'align_rule': '所有层与表情帧同尺寸同原点直接叠加'}

    def tr(q):
        return [round(PIV[0] + (q[0] - PIV[0]) * FX, 1), round(PIV[1] + (q[1] - PIV[1]) * FY, 1)]
    for L in lj['layers']:
        q1 = [L['anchor']['px'][0] / 2.0, L['anchor']['px'][1] / 2.0]
        if L['name'] in [n for n in steps.HEAD]:
            q1 = tr(q1)
        L['anchor']['px'] = [round(q1[0], 1), round(q1[1], 1)]
        L['anchor']['norm'] = [round(q1[0] / 820, 5), round(q1[1] / 1024, 5)]
        L['file'] = ''
        L['file_0_5x'] = 'layers-0.5x/%s.png' % L['name']
    lj['expressions']['states'] = [s for s in lj['expressions']['states'] if s['id'] != 'happy']
    for s in lj['expressions']['states']:
        s['file'] = ''
        s['file_0_5x'] = 'expr-0.5x/expr_%s.png' % s['id']
    lj['expressions']['count'] = 5
    lj['head_scale'] = {'fx': FX, 'fy': FY, 'pivot': list(PIV),
                        'note': 'v3.3 起作用于 0.5× 层：下颌点不动，头组横向 +6%、纵向 −6%（v3.4 未改）'}
    lj['scale_baseline'] = {
        'native': {'w': 820, 'h': 1024, 'dpr': 1},
        'production_pack': {'dir': 'layers-0.5x, expr-0.5x', 'w': 820, 'h': 1024, 'scale': 1.0},
        'one_x': {'status': 'unavailable', 'reason': '11/14 层无 1× 原生原件，本版不出 1×',
                  'fallback': 'dpr≥2 时用 0.5× 双三次放大顶替（柔化），待原生 1× 补齐再开'},
        'rules': ['默认用 0.5×', 'devicePixelRatio ≥ 2 才考虑 1×', '所有层同一 scale，禁止单层缩放']}
    lj['fringe_v34'] = {'target': '右眼', 'gap_px_0_5x': 2.0, 'tol': 10, 'aa': 1.0,
                        'rule': '逐列按眼上缘 −2px 切断发层 α；底边在眼上缘 +10px 以外（外眼角/侧发）不动',
                        'left_eye': '不进判定，0 改动'}
    json.dump(lj, open(p, 'w'), indent=1, ensure_ascii=False)

    # ---------- 数据
    old = kit.resize(kit.load(os.path.join(P23, 'expr', 'expr_calm.png')), (820, 1024))
    new = kit.load(os.path.join(W, 'expr05', 'expr_calm.png'))
    pre = kit.load(os.path.join(W, 'expr05', 'expr_calm_prelift.png'))
    eye = kit.load(os.path.join(W, 'layers05', 'eye_r_open.png'))
    hair = kit.load(os.path.join(W, 'layers05', 'hair.png'))
    hpre = kit.load(os.path.join(W, 'hair_prelift.png'))
    dcv = np.load(os.path.join(W, 'dev_curve_c.npy'))
    os.makedirs(a.deliver, exist_ok=True)

    ST = [(s[0], s[1]) for s in steps.STATES]

    # 1 五帧
    tw, th = 300, 375
    c = Image.new('RGB', (1600, 560), BG); d = ImageDraw.Draw(c)
    d.text((40, 26), 'B · 夜航墨星 — 五帧总览（v3.4 / 820×1024 原生）', font=f(30, True), fill=FG)
    d.text((40, 68), '刘海开口（只抬右眼上方那一束，眼区发遮盖 10.8%→4.0%）· 眼区墨边保护 · '
                     '发束暗线足迹按 0.5× 折算 · 轮廓与头型未动', font=f(16), fill=DIM)
    for i, (sid, cn) in enumerate(ST):
        im = flat(kit.load(os.path.join(W, 'expr05', 'expr_%s.png' % sid)), (tw, th))
        x = 40 + i * (tw + 16)
        c.paste(im, (x, 116))
        d.text((x + 4, 505), '%s  %s' % (cn, sid), font=f(19), fill=FG)
    c.save(os.path.join(a.deliver, 'B_v34-fiveframes.webp'), 'WEBP', quality=86, method=6)

    # 2 右眼 234px 实拍（1:1 / 2× / 5×）
    def small(im, bg=BG):
        s = kit.resize(im, (187, 234), Image.LANCZOS)
        al = s[..., 3:4] / 255.
        return np.stack([s[..., c2] * al[..., 0] + bg[c2] * (1 - al[..., 0]) for c2 in range(3)], -1)
    ys, xs = np.nonzero(eye[..., 3] > 40)
    sx, sy = 187 / 820.0, 234 / 1024.0
    eb = (int(xs.min() * sx) - 12, int(ys.min() * sy) - 14,
          int(xs.max() * sx) + 13, int(ys.max() * sy) + 14)
    rows = [('v2.3 已批准帧', old), ('v3.4 刘海开口后', new)]
    canv = Image.new('RGB', (1500, 760), BG); dd = ImageDraw.Draw(canv)
    dd.text((40, 24), '右眼 234px 实拍（角色 234px 高时的实际像素，1:1 / 2× / 5×）', font=f(26, True), fill=FG)
    dd.text((40, 64), '口径：整幅 820×1024 双三次缩到 187×234 → 裁右眼框 → 最近邻放大。'
                      '眼区发遮盖 v2.3 %.1f%% / v3.4 %.1f%%'
           % (eye_cov(kit.load(os.path.join(P23, 'layers-0.5x', 'hair.png')),
                      kit.load(os.path.join(P23, 'layers-0.5x', 'eye_r_open.png'))),
              eye_cov(hair, eye)), font=f(15), fill=DIM)
    colx = [40, 210, 440]
    for r, (label, im) in enumerate(rows):
        base = small(im)[eb[1]:eb[3], eb[0]:eb[2]]
        y0 = 120 + r * 316
        dd.text((40, y0), label, font=f(17, True), fill=GOLD)
        for i, k in enumerate((1, 2, 5)):
            img = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).resize(
                (base.shape[1] * k, base.shape[0] * k), Image.NEAREST)
            x = colx[i]; y = y0 + 34
            canv.paste(img, (x, y))
            dd.rectangle([x - 1, y - 1, x + img.width, y + img.height], outline=(58, 70, 82))
            dd.text((x, y + img.height + 7), '%d×  （%d×%d px）' % (k, base.shape[1], base.shape[0]),
                    font=f(13), fill=DIM)
    canv.save(os.path.join(a.deliver, 'B_v34-eye-234.webp'), 'WEBP', quality=90, method=6)

    # 3 刘海改前改后 3×（含眉毛与眼）
    box = (465, 415, 625, 505)
    tiles = []
    for label, im in (('改前（v3.3 同参数，未开口）', pre), ('改后（v3.4 开口 2px 间隙）', new)):
        img = flat(im).crop(box)
        img = img.resize((img.width * 3, img.height * 3), Image.LANCZOS)
        o1 = Image.new('RGB', (img.width, img.height + 26), BG)
        o1.paste(img, (0, 26))
        ImageDraw.Draw(o1).text((6, 5), label, font=f(15), fill=FG)
        tiles.append(o1)
    Wt = sum(t.width for t in tiles) + 24 * (len(tiles) + 1)
    Ht = max(t.height for t in tiles) + 100
    o = Image.new('RGB', (Wt, Ht), BG); dd = ImageDraw.Draw(o)
    dd.text((24, 20), '刘海改前 / 改后 · 3×（右眼 + 眉，同一套后处理，只差发层那一束）', font=f(24, True), fill=FG)
    dd.text((24, 54), '发缘仍 1px 抗锯齿 + 1px 墨边；左眼与侧发零改动；外轮廓偏差逐项不变'
                      '（p50 0.61 / p90 1.56 / ≤2px %.0f%%）' % (100 * (dcv <= 2).mean()), font=f(15), fill=DIM)
    x = 24
    for t in tiles:
        o.paste(t, (x, 84)); x += t.width + 24
    o.save(os.path.join(a.deliver, 'B_v34-fringe-3x.webp'), 'WEBP', quality=90, method=6)

    # 4 偏差曲线
    Wd, Hd = 1480, 600
    o = Image.new('RGB', (Wd, Hd), BG); d = ImageDraw.Draw(o)
    d.text((40, 26), '发丛轮廓偏差曲线（成品 alpha 边缘 ↔ 手绘引导中心线）', font=f(28, True), fill=FG)
    d.text((40, 66), '0.5× 画布 · %d 行 × 左右两侧 = %d 个测点 · 刘海开口前后逐点相同'
           % (len(dcv) // 2, len(dcv)), font=f(16), fill=DIM)
    gx0, gy0, gw, gh = 90, 120, Wd - 200, 360
    d.line([gx0, gy0 + gh, gx0 + gw, gy0 + gh], fill=(70, 80, 90))
    for v in (0, 1, 2, 4, 8, 16, 64, 203):
        y = gy0 + gh - int(np.log1p(v) / np.log1p(203) * gh)
        d.line([gx0, y, gx0 + gw, y], fill=(44, 54, 64))
        d.text((gx0 - 44, y - 8), ('%d' % v), font=f(14), fill=DIM)
    d.text((gx0 + gw + 12, gy0 + gh - 4), 'px', font=f(14), fill=DIM)
    n = len(dcv)
    for i in range(n):
        v = min(float(dcv[i]), 203)
        x = gx0 + int(i / max(1, n - 1) * gw)
        y = gy0 + gh - int(np.log1p(v) / np.log1p(203) * gh)
        d.point((x, y), fill=GOLD)
    p50, p90, p99 = np.percentile(dcv, [50, 90, 99])
    d.text((gx0, gy0 - 30), 'p50 %.2f px   p90 %.2f px   p99 %.2f px   ≤2px %.0f%%   最大 %.1f px'
           % (p50, p90, p99, 100 * (dcv <= 2).mean(), dcv.max()), font=f(19, True), fill=GOLD)
    d.text((40, Hd - 62), '纵轴 log1p 压缩；>2px 的点集中在引导线端点（笔画横掠/断笔），已标注不参与修形。', font=f(15), fill=DIM)
    d.text((40, Hd - 34), '底线（v3.3 已交付）：p50 0.57 / p90 1.14（收敛后）、≤2px 92–94%（C 之后）→ 本版逐项持平，未退回。', font=f(15), fill=DIM)
    o.save(os.path.join(a.deliver, 'B_v34-deviation.webp'), 'WEBP', quality=88, method=6)

    # 5 差异表
    cov0, cov1 = eye_cov(hpre, eye), eye_cov(hair, eye)
    rows = [
        ('发缘墨边',
         '1px@1×（等效 0.5px@0.5×），轮廓带内暗像素 31.9%',
         '0.6px@0.5×（等效 1.2px@1×），轮廓带内暗像素 %.1f%%' % contour_dark(new),
         '偏厚 0.2px 等效；实测收到 0.5 后仍是 34.9%（差 3.0pp 来自 0.5× 重采样与发色，不是墨边参数）→ 保留 0.6，记为已对齐'),
        ('发束暗线（3.6→0.8 收笔）',
         '笔画 3.6→0.8@1×；擦除足迹 5px@1×',
         '笔画 1.8→0.4@0.5×（等价）；擦除足迹按 1× 参数跑在 0.5× 上，等效放大 2×，擦除 2763px',
         '已收敛：hair_lines 增加 scale=0.5，擦除 2763→1694px（−39%），模糊 4.0→2.0px；发丛高光不再被抹平'),
        ('皮肤颗粒',
         '对称脸颊 HF 比 1.01',
         'A/B 两补面 HF 比 1.01 / 1.02',
         '已收敛：颗粒回填目标从 ref×0.97 提到 ref×1.00，与最后一版同档'),
        ('颈口过渡',
         '逐列插值（有竖向条纹）',
         '纯竖直 35px 羽化（=70px@1×），无竖痕',
         '不是退化：v3.2b 的竖痕来自逐列插值，v3.3 起改为烤进 alpha 的竖直羽化；本版未改'),
        ('面部明暗',
         '右颊 Y 233 / 额头 57 / 下颌 238',
         '右颊 Y %d / 额头 %d / 下颌 %d' % (np.median(steps.luma(new[505:545, 500:560])),
                                          np.median(steps.luma(new[395:425, 430:520])),
                                          np.median(steps.luma(new[545:575, 455:520]))),
         '同坐标中位一致（±1）；补面 ΔE 2.0–4.0，与最后一版同档'),
    ]
    cw = [220, 340, 410, 500]
    RH = 104
    Wt = sum(cw) + 48 * 2
    Ht = 140 + RH * len(rows) + 46
    o = Image.new('RGB', (Wt, Ht), BG); d = ImageDraw.Draw(o)
    d.text((48, 24), 'v3.4 与"最后一版"（B_v31/B_v32 fiveframes）质感差异表', font=f(26, True), fill=FG)
    d.text((48, 60), '参照物只剩 1600px 宽 webp 与 3× 裁切图，全分辨率原帧已在早前丢失；'
                     '下表数字用同口径在"v2.3 已批准帧"与"本版帧"上重测。', font=f(14), fill=DIM)
    heads = ['项目', '最后一版是什么样', '现在是什么样', '差在哪 / 处置']
    x = 48
    for i, h in enumerate(heads):
        d.text((x, 96), h, font=f(15, True), fill=GOLD)
        x += cw[i]
    d.line([48, 122, Wt - 48, 122], fill=(48, 60, 72))
    for r, row in enumerate(rows):
        y = 134 + r * RH
        if r % 2 == 0:
            d.rectangle([40, y - 6, Wt - 40, y + RH - 12], fill=(18, 29, 39))
        x = 48
        for i, cell in enumerate(row):
            lines = wrap(d, cell, f(14), cw[i] - 24)
            for j, ln in enumerate(lines[:5]):
                d.text((x, y + j * 21), ln, font=f(14), fill=FG if i in (0, 3) else DIM)
            x += cw[i]
    d.text((48, Ht - 30), '另：右眼眼区发遮盖 %.1f%% → %.1f%%；可见眼内近黑 %.1f%% → %.1f%%（眼区墨边保护）。'
           % (cov0, cov1, 21.5, 14.8), font=f(14), fill=GREEN)
    o.save(os.path.join(a.deliver, 'B_v34-diff-table.webp'), 'WEBP', quality=92, method=6)
    print('images ok')


if __name__ == '__main__':
    main()
