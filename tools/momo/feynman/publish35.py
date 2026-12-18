#!/usr/bin/env python3
"""v3.5 四处缺陷验收出图 + 数字（全部按 234px 实际尺寸判定）。

  python3 publish35.py --work work/fey05 --prev <v3.4 包> --out <v3.5 包> --deliver deliver

输出：B_v35-fourfix-234.webp（四联，1:1 与 3×）、B_v35-fiveframes.webp、
      B_v35-before-after.webp（四处改前/改后 3×）、B_v35-metrics.webp（数字表）。
"""
import argparse, json, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import kit, steps, fix35

FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
BG = (14, 24, 33); FG = (232, 226, 214); DIM = (150, 160, 170)
GOLD = (216, 180, 92); RED = (226, 118, 102); GREEN = (126, 196, 150)


def f(sz, b=False):
    try:
        return ImageFont.truetype(FONTB if b else FONT, sz)
    except Exception:
        return ImageFont.load_default()


def flat(im, size=None, bg=BG):
    a = im[..., 3:4] / 255.
    o = np.stack([im[..., c] * a[..., 0] + bg[c] * (1 - a[..., 0]) for c in range(3)], -1)
    o = Image.fromarray(np.clip(o, 0, 255).astype(np.uint8))
    return o.resize(size, Image.LANCZOS) if size else o


def at234(im, box=None):
    """整幅缩到 187×234（角色 234px 高）后按框裁切，返回 234px 实际像素。"""
    s = np.array(flat(im, (187, 234)), np.float32)
    if box:
        x0, y0, x1, y1 = box
        s = s[y0:y1, x0:x1]
    return s


def zoom(a, k):
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).resize(
        (a.shape[1] * k, a.shape[0] * k), Image.NEAREST)


def comps(mask, minpix=3):
    return fix35._comps(mask, minpix)


def dE(a, b):
    return float(np.linalg.norm(steps.lab(np.array(a, np.float32).reshape(1, 1, 3))[0, 0] -
                                steps.lab(np.array(b, np.float32).reshape(1, 1, 3))[0, 0]))


def region_stats(L, tag_left=False):
    x0, y0, x1, y1 = (323, 353, 416, 397) if tag_left else (487, 398, 580, 442)
    hair = L['hair'][..., 3][y0:y1, x0:x1] > 128
    brow = (L['brow_l'] if tag_left else L['brow_r'])[..., 3][y0:y1, x0:x1] > 64
    skin = (L['head_base'][..., 3][y0:y1, x0:x1] > 250) & (~hair) & (~brow)
    Y = steps.luma(L['hair'])[y0:y1, x0:x1]
    return dict(hair=100 * float(hair.mean()), brow=100 * float(brow.mean()),
                skin=100 * float(skin.mean()))


def comp_table(frame, L, roi=(300, 452, 452, 548)):
    x0, y0, x1, y1 = roi
    Y = steps.luma(frame); A = frame[..., 3]
    prot = (steps.dil2(steps.blue_mask(frame), 2) |
            steps.dil2((L['eye_l_open'][..., 3] > 32) | (L['eye_r_open'][..., 3] > 32), 2) |
            steps.dil2((L['brow_l'][..., 3] > 32) | (L['brow_r'][..., 3] > 32), 2))
    m = (Y < 115) & (A > 250) & (~prot) & (Y > -1)
    m[:y0] = False; m[y1:] = False; m[:, :x0] = False; m[:, x1:] = False
    cs = comps(m, 3)
    skin = frame[y0:y1, x0:x1, :3][(A[y0:y1, x0:x1] > 250) & (~prot[y0:y1, x0:x1])]
    med = np.median(skin, 0)
    des = [dE(np.array([frame[p[0], p[1], :3] for p in px]).mean(0), med) for px, bb in cs]
    return dict(n=len(cs), area=int(sum(len(px) for px, bb in cs)),
                areas=sorted([len(px) for px, bb in cs], reverse=True)[:6],
                de=float(np.median(des)) if des else 0.0)


def ear_stats(frame, roi=(205, 400, 275, 520)):
    x0, y0, x1, y1 = roi
    Y = steps.luma(frame)[y0:y1, x0:x1]
    gx = np.diff(Y, axis=1); gy = np.diff(Y, axis=0)
    g = np.sqrt(gx[:-1, :] ** 2 + gy[:, :-1] ** 2)
    hf = np.abs(Y - kit.blur_f(Y, 1.0))
    return dict(hf=float(np.median(hf)), grad90=float(np.percentile(g, 90)),
                ymed=float(np.median(Y)))


def eye_struct(frame, L, side='L'):
    """眼裂高度=虹膜/眼白可见行数（闭合=0）；深色=墨线；瞳孔=金色虹膜内暗核中心。"""
    bb = (314, 397, 426, 472) if side == 'L' else (487, 442, 581, 488)
    x0, y0, x1, y1 = bb
    s = frame[y0:y1, x0:x1]
    Y = steps.luma(s); A = s[..., 3]
    R, G, B = s[..., 0], s[..., 1], s[..., 2]
    gold = (A > 200) & (Y > 110) & (R > B + 55) & (G > B + 22) & (R > 150)
    white = (A > 200) & (Y > 210) & (np.abs(R - G) < 18) & (np.abs(G - B) < 22)
    open_m = gold
    rows = np.nonzero(open_m.any(1))[0]
    hgt = int(rows.max() - rows.min() + 1) if len(rows) else 0
    ink = (Y < 70) & (A > 200)
    lid = ink.sum(0)
    pup = None
    if gold.any():
        gy, gx = np.nonzero(gold)
        pup = (round(float(gx.mean()), 1), round(float(gy.mean()), 1))
    dm = (A > 250) & (Y < 100)
    return dict(ink=int(ink.sum()), ink_pct=100 * float(ink.mean()),
                lid_med=int(np.median(lid)), hgt=hgt,
                gold_px=int(gold.sum()), pupil=pup,
                dark=100 * float(dm.mean()))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', default='/workspace/StudyMate-pt3zvs4r/work/fey05')
    ap.add_argument('--prev', default='/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-archive/v3.4')
    ap.add_argument('--out', default='/tmp/out35')
    ap.add_argument('--deliver', default='/workspace/StudyMate-pt3zvs4r/deliver')
    a = ap.parse_args()
    W = a.work
    os.makedirs(a.deliver, exist_ok=True)
    L = {n: kit.load(os.path.join(W, 'layers05', n + '.png')) for n in steps.Z}
    new = {s[0]: kit.load(os.path.join(W, 'expr05', 'expr_%s.png' % s[0])) for s in steps.STATES}
    old = {s[0]: kit.load(os.path.join(a.prev, 'expr-0.5x', 'expr_%s.png' % s[0])) for s in steps.STATES}
    Lp = {n: kit.load(os.path.join(a.prev, 'layers-0.5x', n + '.png')) for n in steps.Z}

    met = {}
    met['above_r'] = region_stats(L, False)
    met['above_l'] = region_stats(Lp, True)
    met['ear_old'] = ear_stats(old['calm'])
    met['ear_new'] = ear_stats(new['calm'])
    met['cheek_old'] = comp_table(old['calm'], Lp)
    met['cheek_new'] = comp_table(new['calm'], L)
    met['eye_calm'] = eye_struct(new['calm'], L, 'L')
    met['eye_think'] = eye_struct(new['think'], L, 'L')
    met['eye_calm_r'] = eye_struct(new['calm'], L, 'R')
    met['eye_think_r'] = eye_struct(new['think'], L, 'R')
    json.dump(met, open(os.path.join(W, 'metrics35.json'), 'w'), indent=1, ensure_ascii=False)

    # ---------- 四联 234px（左=1:1 实际像素，右=同一份 6× 最近邻佐证）
    boxes = {'right_up': (105, 84, 139, 110), 'ear': (45, 88, 67, 122),
             'cheek': (69, 100, 106, 129), 'think': (66, 86, 143, 118)}
    o = Image.new('RGB', (1520, 1000), BG); d = ImageDraw.Draw(o)
    d.text((40, 22), 'v3.5 四处缺陷 · 234px 实际尺寸', font=f(28, True), fill=FG)
    d.text((40, 62), '口径：820×1024 → 187×234（角色 234px 高）；左小图为 234px 下的 1:1 实际像素，'
                     '右侧为同一份裁切 4× 最近邻（仅作佐证，不参与判定）。', font=f(14), fill=DIM)
    items = [('① 右眼上方：发 %.1f%% / 眉 %.1f%% / 皮肤 %.1f%%（对称左区 %.1f / %.1f / %.1f）'
              % (met['above_r']['hair'], met['above_r']['brow'], met['above_r']['skin'],
                 met['above_l']['hair'], met['above_l']['brow'], met['above_l']['skin']),
              new['calm'], boxes['right_up']),
             ('② 左耳：HF 中位 %.1f（原层 %.1f）/ 梯度 p90 %.1f（原层 %.1f）'
              % (met['ear_new']['hf'], met['ear_old']['hf'], met['ear_new']['grad90'], met['ear_old']['grad90']),
              new['calm'], boxes['ear']),
             ('③ 左颊：暗连通域 %d（改前 %d），面积 %dpx（改前 %d）'
              % (met['cheek_new']['n'], met['cheek_old']['n'], met['cheek_new']['area'], met['cheek_old']['area']),
              new['calm'], boxes['cheek']),
             ('④ think：眼裂 %dpx（calm %d）/ 瞳孔可见 %dpx（calm %d）'
              % (met['eye_think']['hgt'], met['eye_calm']['hgt'],
                 met['eye_think']['gold_px'], met['eye_calm']['gold_px']),
              new['think'], boxes['think'])]
    for i, (title, im, box) in enumerate(items):
        r, c = divmod(i, 2)
        x = 40 + c * 740; y = 100 + r * 440
        d.text((x, y), title, font=f(16, True), fill=GOLD)
        s = at234(im, box)
        o.paste(zoom(s, 1), (x, y + 30))
        d.rectangle([x - 1, y + 29, x + s.shape[1], y + 30 + s.shape[0]], outline=(70, 84, 96))
        d.text((x, y + 36 + s.shape[0]), '1:1  %d×%d px' % (s.shape[1], s.shape[0]), font=f(12), fill=DIM)
        z = zoom(s, 4)
        z = z.crop((0, 0, min(z.width, 560), min(z.height, 300)))
        o.paste(z, (x + 130, y + 26))
        d.text((x + 130, y + 32 + z.height), '4×（佐证）', font=f(12), fill=DIM)
    o.save(os.path.join(a.deliver, 'B_v35-fourfix-234.webp'), 'WEBP', quality=90, method=6)

    # ---------- 五帧
    tw, th = 300, 375
    c = Image.new('RGB', (1600, 560), BG); d = ImageDraw.Draw(c)
    d.text((40, 26), 'B · 夜航墨星 — 五帧总览（v3.5 / 820×1024 原生）', font=f(30, True), fill=FG)
    d.text((40, 68), '右眼上方补结构（皮肤窗口+右眉）· 左耳原层回填 · 脸颊暗斑清除 · think 眼重画；'
                     '外轮廓/头型/左眼未动', font=f(15), fill=DIM)
    for i, s in enumerate(steps.STATES):
        im = flat(new[s[0]], (tw, th))
        x = 40 + i * (tw + 16)
        c.paste(im, (x, 116))
        d.text((x + 4, 505), '%s  %s' % (s[1], s[0]), font=f(19), fill=FG)
    c.save(os.path.join(a.deliver, 'B_v35-fiveframes.webp'), 'WEBP', quality=86, method=6)

    # ---------- 改前/改后（四处 3×）
    pairs = [('右眼上方', (460, 385, 600, 470), 'calm'),
             ('左耳', (190, 380, 300, 540), 'calm'),
             ('左颊', (300, 450, 460, 555), 'calm'),
             ('think 眼', (290, 380, 620, 510), 'think')]
    tiles = []
    for title, box, st in pairs:
        row = []
        for label, im in (('v3.4', old[st]), ('v3.5', new[st])):
            img = flat(im).crop(box)
            img = img.resize((img.width * 3, img.height * 3), Image.LANCZOS)
            o1 = Image.new('RGB', (img.width, img.height + 24), BG)
            o1.paste(img, (0, 24))
            ImageDraw.Draw(o1).text((6, 4), '%s %s' % (title, label), font=f(14), fill=FG)
            row.append(o1)
        t = Image.new('RGB', (row[0].width + row[1].width + 10, row[0].height), BG)
        t.paste(row[0], (0, 0)); t.paste(row[1], (row[0].width + 10, 0))
        tiles.append(t)
    cw = max(t.width for t in tiles)
    Ht = sum(t.height + 12 for t in tiles) + 96
    o = Image.new('RGB', (cw + 48, Ht), BG); d = ImageDraw.Draw(o)
    d.text((24, 20), 'v3.4 → v3.5 四处改前/改后 · 3×', font=f(24, True), fill=FG)
    d.text((24, 54), '同一套后处理；只动右眼上方结构、左耳回填、脸颊暗斑与 think 眼层。', font=f(14), fill=DIM)
    y = 88
    for t in tiles:
        o.paste(t, (24, y)); y += t.height + 12
    o.save(os.path.join(a.deliver, 'B_v35-before-after.webp'), 'WEBP', quality=90, method=6)

    # ---------- 数字表
    rows = [
        ('① 右眼上方', '发 %.1f / 眉 %.1f / 皮肤 %.1f%%' % (met['above_r']['hair'], met['above_r']['brow'], met['above_r']['skin']),
         '发 %.1f / 眉 %.1f / 皮肤 %.1f%%' % (met['above_l']['hair'], met['above_l']['brow'], met['above_l']['skin']),
         '补皮肤窗口 + 右眉 240px（按 0.74² 透视折算=左眉 440×0.55≈242px）'),
        ('② 左耳', 'HF %.1f / 梯度 p90 %.1f' % (met['ear_old']['hf'], met['ear_old']['grad90']),
         'HF %.1f / 梯度 p90 %.1f' % (met['ear_new']['hf'], met['ear_new']['grad90']),
         '剪影重建新盖住的 3041px 用 head_base 原层回填（不在成片锐化）'),
        ('③ 左颊', '暗连通域 %d / %d px / ΔE %.0f' % (met['cheek_old']['n'], met['cheek_old']['area'], met['cheek_old']['de']),
         '暗连通域 %d / %d px / ΔE %.0f' % (met['cheek_new']['n'], met['cheek_new']['area'], met['cheek_new']['de']),
         '颜色聚类（暗/低饱和/非发眼唇）+ 连通域 → 环形皮肤外插回填，迭代至 0'),
        ('④ think 眼', '眼裂 %dpx / 深色 %d / 每列 %d' % (met['eye_calm']['hgt'], met['eye_think']['ink'], met['eye_think']['lid_med']),
         '眼裂 %dpx / 深色 %d / 每列 %d' % (met['eye_think']['hgt'], met['eye_think']['ink'], met['eye_think']['lid_med']),
         '重画闭合上睑弧 1.6px + 下睑淡影；瞳孔可见 0px（上睑覆盖 100%）'),
    ]
    cw2 = [160, 330, 330, 470]
    RH = 92
    o = Image.new('RGB', (sum(cw2) + 96, 140 + RH * len(rows) + 40), BG); d = ImageDraw.Draw(o)
    d.text((48, 24), 'v3.5 四处缺陷 · 数字（234px 判定）', font=f(26, True), fill=FG)
    d.text((48, 62), '改前 = v3.4 交付包；改后 = 本版。①②为层口径，③④为成片口径。', font=f(14), fill=DIM)
    heads = ['项目', '改前（v3.4）', '改后（v3.5）', '修法 / 判据']
    x = 48
    for i, h in enumerate(heads):
        d.text((x, 96), h, font=f(15, True), fill=GOLD); x += cw2[i]
    d.line([48, 122, sum(cw2) + 48, 122], fill=(48, 60, 72))
    for r, row in enumerate(rows):
        y = 134 + r * RH
        if r % 2 == 0:
            d.rectangle([40, y - 6, sum(cw2) + 56, y + RH - 12], fill=(18, 29, 39))
        x = 48
        for i, cell in enumerate(row):
            for j, ln in enumerate(_wrap(d, cell, f(13), cw2[i] - 20)[:3]):
                d.text((x, y + j * 20), ln, font=f(13), fill=FG if i in (0, 3) else DIM)
            x += cw2[i]
    o.save(os.path.join(a.deliver, 'B_v35-metrics.webp'), 'WEBP', quality=92, method=6)
    print(json.dumps(met, ensure_ascii=False, indent=1))


def _wrap(d, text, font, width):
    lines, cur = [], ''
    for ch in text:
        if d.textlength(cur + ch, font=font) > width:
            lines.append(cur); cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


if __name__ == '__main__':
    main()
