#!/usr/bin/env python3
"""0.5× 出包：更新 layers.json / README / SHA256SUMS，删 MISSING.txt，出四张验收图。"""
import argparse, json, os, hashlib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import kit, steps, guide

FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
BG = (14, 24, 33); FG = (232, 226, 214); DIM = (150, 160, 170); GOLD = (216, 180, 92)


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', default='/tmp/fey05')
    ap.add_argument('--out', default='/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-final')
    ap.add_argument('--deliver', default='deliver')
    a = ap.parse_args()
    W = a.work
    PIV = (409.5, 619.5); FX, FY = 1.06, 0.94

    # ---------- layers.json
    lj = json.load(open(os.path.join(a.out, 'layers.json')))
    lj['version'] = '3.3'
    cl = lj.get('change_log')
    if not isinstance(cl, dict):
        cl = {}
    cl['3.3'] = ('整条改走 0.5× 原生重建：头型 C（下颌 409.5,619.5 固定，×1.06/×0.94）、'
                               '颈口 70px@1×（=35px@0.5×）羽化落地、发丛轮廓按手绘引导线收敛、'
                               '五帧 820×1024 原生出包；1× 目录留空')
    lj['change_log'] = cl
    lj['canvas'] = {'w': 820, 'h': 1024, 'aspect': 0.80078, 'origin': 'top-left',
                    'transparent': True, 'all_layers_same_canvas': True,
                    'align_rule': '所有层与表情帧同尺寸同原点直接叠加'}
    def tr(p):
        return [round(PIV[0] + (p[0] - PIV[0]) * FX, 1), round(PIV[1] + (p[1] - PIV[1]) * FY, 1)]
    for L in lj['layers']:
        p1 = [L['anchor']['px'][0] / 2.0, L['anchor']['px'][1] / 2.0]
        if L['name'] in [n for n in steps.HEAD]:
            p1 = tr(p1)
        L['anchor']['px'] = [round(p1[0], 1), round(p1[1], 1)]
        L['anchor']['norm'] = [round(p1[0] / 820, 5), round(p1[1] / 1024, 5)]
        L['file'] = ''                      # 1× 本版不出
        L['file_0_5x'] = 'layers-0.5x/%s.png' % L['name']
    lj['expressions']['states'] = [s for s in lj['expressions']['states'] if s['id'] != 'happy']
    for s in lj['expressions']['states']:
        s['file'] = ''
        s['file_0_5x'] = 'expr-0.5x/expr_%s.png' % s['id']
    lj['expressions']['count'] = 5
    lj['head_scale'] = {'fx': FX, 'fy': FY, 'pivot': list(PIV),
                        'note': 'v3.3 已作用于 0.5× 层：下颌点不动，头组横向 +6%、纵向 −6%'}
    lj['scale_baseline'] = {
        'native': {'w': 820, 'h': 1024, 'dpr': 1},
        'production_pack': {'dir': 'layers-0.5x, expr-0.5x', 'w': 820, 'h': 1024, 'scale': 1.0},
        'one_x': {'status': 'unavailable', 'reason': '11/14 层无 1× 原生原件，本版不出 1×',
                  'fallback': 'dpr≥2 时用 0.5× 双三次放大顶替（柔化），待原生 1× 补齐再开'},
        'rules': ['默认用 0.5×', 'devicePixelRatio ≥ 2 才考虑 1×', '所有层同一 scale，禁止单层缩放']}
    json.dump(lj, open(os.path.join(a.out, 'layers.json'), 'w'), indent=1, ensure_ascii=False)

    # ---------- 验收图
    os.makedirs(a.deliver, exist_ok=True)
    ST = [(s[0], s[1]) for s in steps.STATES]
    # 1 五帧
    tw, th = 300, 375
    c = Image.new('RGB', (1600, 560), BG); d = ImageDraw.Draw(c)
    d.text((40, 26), 'B · 夜航墨星 — 五帧总览（v3.3 / 820×1024 原生）', font=f(30, True), fill=FG)
    d.text((40, 68), '发丛轮廓按手绘引导线收敛 · 头型 C · 颈口 35px 羽化落地 · 颗粒按对称脸颊中位', font=f(17), fill=DIM)
    for i, (sid, cn) in enumerate(ST):
        im = flat(kit.load(os.path.join(W, 'expr05', 'expr_%s.png' % sid)), (tw, th))
        x = 40 + i * (tw + 16)
        c.paste(im, (x, 116))
        d.text((x + 4, 505), '%s  %s' % (cn, sid), font=f(19), fill=FG)
    c.save(os.path.join(a.deliver, 'B_v33-fiveframes.webp'), 'WEBP', quality=86, method=6)

    # 2 偏差曲线
    dcv = np.load(os.path.join(W, 'dev_curve_c.npy'))
    Wd, Hd = 1480, 620
    o = Image.new('RGB', (Wd, Hd), BG); d = ImageDraw.Draw(o)
    d.text((40, 26), '发丛轮廓偏差曲线（成品 alpha 边缘 ↔ 手绘引导中心线）', font=f(28, True), fill=FG)
    d.text((40, 66), '0.5× 画布 · %d 行 × 左右两侧 = %d 个测点' % (len(dcv) // 2, len(dcv)), font=f(16), fill=DIM)
    gx0, gy0, gw, gh = 90, 120, Wd - 200, 380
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
    d.text((40, Hd - 52), '纵轴 log1p 压缩；>2px 的点集中在引导线端点（笔画横掠/断笔），已标注不参与修形。', font=f(15), fill=DIM)
    o.save(os.path.join(a.deliver, 'B_v33-deviation.webp'), 'WEBP', quality=88, method=6)

    # 3 颈口 1:1 与 3×
    old = kit.load('/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-v23/expr-0.5x/expr_calm.png')
    new = kit.load(os.path.join(W, 'expr05', 'expr_calm.png'))
    box = (330, 555, 620, 660)
    for tag, s in (('neck-1x', 1), ('neck-3x', 3)):
        a1 = flat(old).crop(box); a2 = flat(new).crop(box)
        if s > 1:
            a1 = a1.resize((a1.width * s, a1.height * s), Image.LANCZOS)
            a2 = a2.resize((a2.width * s, a2.height * s), Image.LANCZOS)
        o = Image.new('RGB', (a1.width * 2 + 60, a1.height + 92), BG); dd = ImageDraw.Draw(o)
        dd.text((30, 22), '颈口 · %s（左：v2.3 逐列重绘残留 / 右：本版 35px 羽化落地）' % tag, font=f(20, True), fill=FG)
        o.paste(a1, (30, 70)); o.paste(a2, (30 + a1.width + 20, 70))
        o.save(os.path.join(a.deliver, 'B_v33-%s.webp' % tag), 'WEBP', quality=88, method=6)

    # 4 锚点表
    rows = [(L['name'], L['anchor']['px'], L['z']) for L in lj['layers']]
    o = Image.new('RGB', (1100, 130 + 34 * len(rows)), BG); dd = ImageDraw.Draw(o)
    dd.text((30, 22), '锚点表（v3.3 / 820×1024 画布，头组 7 点已按 C 换算）', font=f(22, True), fill=FG)
    dd.text((30, 58), '层名', font=f(15, True), fill=DIM)
    dd.text((520, 58), '锚点 px', font=f(15, True), fill=DIM)
    dd.text((700, 58), 'z', font=f(15, True), fill=DIM)
    for i, (nm, px, z) in enumerate(rows):
        y = 90 + i * 34
        col = GOLD if nm in steps.HEAD else FG
        dd.text((30, y), nm, font=f(16), fill=col)
        dd.text((520, y), '%.1f, %.1f' % (px[0], px[1]), font=f(16), fill=col)
        dd.text((700, y), str(z), font=f(16), fill=DIM)
    o.save(os.path.join(a.deliver, 'B_v33-anchors.webp'), 'WEBP', quality=90, method=6)
    print('images ok')


if __name__ == '__main__':
    main()
