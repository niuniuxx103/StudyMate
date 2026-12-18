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
    lj['version'] = '3.5'
    cl = lj.get('change_log')
    if not isinstance(cl, dict):
        cl = {}
    cl['3.5'] = ('四处 234px 缺陷修复：①右眼上方补结构（发缘透镜窗口 + 右颊肤色补额 + 右眉按左眉镜像重绘 240px，'
                 '该区 发 67.3%→55.8% / 眉 3.7%→9.6% / 皮肤 0.0%→15.9%）；'
                 '②左耳按原层回填（剪影重建新盖住的 3041px 取 head_base 同坐标，HF 36.0→42.5、梯度 p90 45.3→70.0）；'
                 '③左颊暗杂按颜色聚类清除（连通域 5→0、716→0px）；'
                 '④think 眼重画为闭合上睑（眼裂 0px、瞳孔可见 0px、上睑覆盖 100%）。'
                 '外轮廓偏差 p50 0.61 / p90 1.56 / ≤2px 92.5%、头型 C、左眼均未改')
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

    # v3.5 验收图与数字统一由 publish35 出（四联 234px / 五帧 / 改前改后 / 数字表）
    import publish35
    publish35.main()


if __name__ == '__main__':
    main()
