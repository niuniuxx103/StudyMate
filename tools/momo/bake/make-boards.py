"""把 P2 的渲染与贴图拼成评审用对比板（不参与运行时，只是交付证据图）。

产出：
  preview/toon-old-new.png     同机位 旧（墨色基色）/ 新（基色+手绘层+AO）
  preview/toon-256px.png       同一张渲染缩到 256px / 117px（BALL_PX 实际尺寸）看细节是否还在
  preview/toon-texture-board.png  albedo / AO / ΔE 热力图 / 材质分区

用法：
  python3 tools/momo/bake/make-boards.py --dir release/momo-toon --out docs/momo/preview
"""

import argparse
import os

from PIL import Image, ImageDraw, ImageFont

FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
FONT_B = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
BG = (24, 26, 28)
FG = (228, 232, 236)
DIM = (150, 158, 166)


def font(sz, bold=False):
    return ImageFont.truetype(FONT_B if bold else FONT, sz)


def label(d, xy, text, sz=18, color=FG, bold=False):
    d.text(xy, text, font=font(sz, bold), fill=color)


def board_old_new(prev, out):
    a = Image.open(os.path.join(prev, 'old_three-quarter.png')).convert('RGB').resize((330, 330), Image.LANCZOS)
    b = Image.open(os.path.join(prev, 'new_three-quarter.png')).convert('RGB').resize((330, 330), Image.LANCZOS)
    c = Image.open(os.path.join(prev, 'old_front.png')).convert('RGB').resize((330, 330), Image.LANCZOS)
    e = Image.open(os.path.join(prev, 'new_front.png')).convert('RGB').resize((330, 330), Image.LANCZOS)
    W, H = 700, 800
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    label(d, (20, 14), 'P2 toon texture - same camera / same lights', 20, FG, True)
    label(d, (20, 42), 'old = baked ink base only (no hand-painted layers, no AO)', 15, DIM)
    label(d, (20, 62), 'new = base + blush / cloth folds / gutter / gold + 1K AO', 15, DIM)
    im.paste(a, (20, 92))
    im.paste(b, (360, 92))
    im.paste(c, (20, 450))
    im.paste(e, (360, 450))
    label(d, (20, 424), 'OLD  three-quarter', 15, DIM, True)
    label(d, (360, 424), 'NEW  three-quarter', 15, FG, True)
    label(d, (20, 782), 'OLD  front', 15, DIM, True)
    label(d, (360, 782), 'NEW  front', 15, FG, True)
    im.save(out, optimize=True)
    return out


def board_256(prev, out):
    base = Image.open(os.path.join(prev, 'new_front.png')).convert('RGB')
    old = Image.open(os.path.join(prev, 'old_front.png')).convert('RGB')
    W, H = 790, 470
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    label(d, (20, 14), 'detail survival at real UI size', 20, FG, True)
    label(d, (20, 42), 'left: 256px render   right: 117px (BALL_PX)   - what you cannot see at 117 is cut', 15, DIM)
    x = 20
    for name, src, size in (('NEW 256px', base, 256), ('OLD 256px', old, 256)):
        im.paste(src.resize((size, size), Image.LANCZOS), (x, 90))
        label(d, (x, 350), name, 15, FG if name.startswith('NEW') else DIM, True)
        x += size + 30
    im.paste(base.resize((117, 117), Image.LANCZOS), (x + 30, 90))
    label(d, (x + 30, 212), 'NEW 117px', 13, FG, True)
    im.paste(old.resize((117, 117), Image.LANCZOS), (x + 30, 240))
    label(d, (x + 30, 362), 'OLD 117px', 13, DIM, True)
    im.save(out, optimize=True)
    return out


def board_texture(tex, out):
    def thumb(p, sz):
        return Image.open(p).convert('RGB').resize((sz, sz), Image.LANCZOS)

    a = thumb(os.path.join(tex, 'albedo_2k.png'), 320)
    b = thumb(os.path.join(tex, 'ao_1k.png'), 320)
    c = thumb(os.path.join(tex, 'deltaE-heatmap.png'), 320)
    e = thumb(os.path.join(tex, 'layers', '08_material_id.png'), 320)
    W, H = 700, 790
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    label(d, (20, 14), 'P2 texture set (2K atlas, shared by 5 material slots)', 19, FG, True)
    im.paste(a, (20, 60))
    im.paste(b, (360, 60))
    im.paste(c, (20, 440))
    im.paste(e, (360, 440))
    label(d, (20, 384), 'albedo 2048  (sRGB, KTX2 ETC1S)', 14, FG)
    label(d, (360, 384), 'AO 1024  (Cycles)', 14, FG)
    label(d, (20, 764), 'deltaE00 heatmap 0-6 (mean 0.20)', 14, FG)
    label(d, (360, 764), 'material id: Body/Hand/Cover/Book/Gold', 14, FG)
    im.save(out, optimize=True)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    print('BOARD', board_old_new(os.path.join(a.dir, 'preview'), os.path.join(a.out, 'toon-old-new.png')))
    print('BOARD', board_256(os.path.join(a.dir, 'preview'), os.path.join(a.out, 'toon-256px.png')))
    print('BOARD', board_texture(os.path.join(a.dir, 'textures'), os.path.join(a.out, 'toon-texture-board.png')))


if __name__ == '__main__':
    main()
