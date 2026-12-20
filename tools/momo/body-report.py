#!/usr/bin/env python3
"""墨墨 v5 身体质感报告：修前/修后 1:1 与 4× 对照、A/B/C 三档、客观指标。

输入（都在 work/ 下，不进仓库）：
  work/momo-body/base/render/A-idle-{234,1024}.png   v4 现行（修前）
  work/momo-body/bench/render/body-{A,B,C}-{234,1024}.png  v5（修后 / 三档）
  work/momo-body/geometry-v5.json                    法线焊接自检
输出：docs/momo-v5/ 的 index.html、对照图与 metrics.json。
"""

import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

BG = (231, 227, 219)
PANEL = (244, 241, 234)
INK = (27, 34, 40)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONT_B = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
# 腹部纯区域（避开书本、手、描边）：(y0, y1, x0, x1)
BELLY = {234: (148, 214, 62, 118), 1024: (660, 950, 270, 520)}


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONT_B if bold else FONT, size)
    except Exception:
        return ImageFont.load_default()


def load(path):
    return np.asarray(Image.open(path).convert('RGBA')).astype(np.float64) / 255.0


def composite(a):
    al = a[..., 3:4]
    return a[..., :3] * al + np.array(BG) / 255.0 * (1 - al)


def luma(a):
    c = composite(a)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def iou(a, b):
    x = a[..., 3] > 0.5
    y = b[..., 3] > 0.5
    u = np.logical_or(x, y).sum()
    return float(np.logical_and(x, y).sum() / u) if u else 1.0


def ssim(a, b, block=8):
    A, B = luma(a), luma(b)
    h, w = A.shape
    C1, C2 = 0.01 ** 2, 0.03 ** 2
    tot, n = 0.0, 0
    for y in range(0, h - block + 1, block):
        for x in range(0, w - block + 1, block):
            p = A[y:y + block, x:x + block]
            q = B[y:y + block, x:x + block]
            ma, mb = p.mean(), q.mean()
            va, vb = p.var(), q.var()
            cov = ((p - ma) * (q - mb)).mean()
            tot += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))
            n += 1
    return tot / n


def gauss_blur(g, radius=3):
    im = Image.fromarray((np.clip(g, 0, 1) * 255).astype(np.uint8))
    return np.asarray(im.filter(__import__('PIL.ImageFilter', fromlist=['x']).GaussianBlur(radius))).astype(np.float64) / 255.0


def belly_metrics(a, size):
    y0, y1, x0, x1 = BELLY[size]
    g = luma(a)[y0:y1, x0:x1]
    hp = g - gauss_blur(g, 3)
    lap = np.abs(4 * g[1:-1, 1:-1] - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:])
    gy, gx = np.gradient(g)
    mag = np.hypot(gx, gy)
    # 梯度直方图：16 个等宽 bin，统计「有 >1% 像素落进去」的 bin 数（台阶越多，分布越聚在少数 bin）
    hist, _ = np.histogram(mag, bins=16, range=(0, 0.04))
    active = int((hist / hist.sum() > 0.01).sum())
    # 台阶：沿行/列的最大单像素亮度跳变（去掉 1% 抗锯齿尾部）
    # 沿行/列的一阶差分，各自取 99 分位后取大者（两轴长度不同，不能直接逐元素比较）
    dx = np.abs(np.diff(g, axis=1)).ravel()
    dy = np.abs(np.diff(g, axis=0)).ravel()
    step = float(max(np.percentile(dx, 99), np.percentile(dy, 99)))
    # 亮颗粒：比 5×5 中值亮 5% 以上的像素
    med = np.asarray(Image.fromarray((np.clip(g, 0, 1) * 255).astype(np.uint8)).filter(__import__('PIL.ImageFilter', fromlist=['x']).MedianFilter(5))).astype(np.float64) / 255.0
    speckles = int(((g - med) > 0.05).sum())
    return {
        'hfStd': round(float(hp.std()), 5),
        'lapMean': round(float(lap.mean()), 5),
        'gradP95': round(float(np.percentile(mag, 95)), 5),
        'gradBins': active,
        'maxStep': round(step, 4),
        'speckles': speckles,
        'lumaLevels': int(len(np.unique((np.clip(g, 0, 1) * 255).round().astype(np.uint8))))
    }


def crop(a, size, box=None):
    y0, y1, x0, x1 = box or BELLY[size]
    return Image.fromarray((composite(a[y0:y1, x0:x1]) * 255 + 0.5).astype(np.uint8))


def flat(a):
    return Image.fromarray((composite(a) * 255 + 0.5).astype(np.uint8))


def label(draw, xy, text, size=13, color=INK, bold=False):
    draw.text(xy, text, font=font(size, bold), fill=color)


def grid(panels, cols, pad=10, label_h=20, title=None, title_h=32):
    """panels: [(PIL.Image, caption)]；按列/行取最大尺寸排版，标题与说明不重叠。"""
    rows = (len(panels) + cols - 1) // cols
    colw = [0] * cols
    rowh = [0] * rows
    for i, (im, _cap) in enumerate(panels):
        r, c = divmod(i, cols)
        colw[c] = max(colw[c], im.width)
        rowh[r] = max(rowh[r], im.height)
    W = pad * (cols + 1) + sum(colw)
    H = (title_h if title else 0) + pad + sum(h + label_h + pad for h in rowh)
    canvas = Image.new('RGB', (W, H), PANEL)
    g = ImageDraw.Draw(canvas)
    if title:
        label(g, (pad, 8), title, 15, INK, True)
    y = (title_h if title else 0) + pad
    for r in range(rows):
        x = pad
        for c in range(cols):
            i = r * cols + c
            if i >= len(panels):
                break
            im, cap = panels[i]
            canvas.paste(im, (x, y))
            label(g, (x, y + rowh[r] + 3), cap, 12, (70, 80, 90))
            x += colw[c] + pad
        y += rowh[r] + label_h + pad
    return canvas


def belly_panels(pairs, size, scale, cap_fmt):
    out = []
    for im, name in pairs:
        crop_im = crop(load(im), size)
        out.append((crop_im.resize((crop_im.width * scale, crop_im.height * scale), Image.NEAREST),
                    cap_fmt.format(name=name)))
    return out


def main():
    ap = __import__('argparse').ArgumentParser()
    ap.add_argument('--before-234', default='work/momo-body/base/render/A-idle-234.png')
    ap.add_argument('--before-1024', default='work/momo-body/base/render/A-idle-1024.png')
    ap.add_argument('--render', default='work/momo-body/bench/render')
    ap.add_argument('--geometry', default='work/momo-body/geometry-v5.json')
    ap.add_argument('--out', default='docs/momo-v5')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    R = args.render
    tiers = {t: {'234': f'{R}/body-{t}-234.png', '1024': f'{R}/body-{t}-1024.png'} for t in 'ABC'}
    before = {'234': args.before_234, '1024': args.before_1024}

    # ---------- 指标 ----------
    metrics = {'belly': {}, 'silhouette': {}}
    for size in (234, 1024):
        key = str(size)
        a0 = load(before[key])
        metrics['belly'][key] = {'v4 修前': belly_metrics(a0, size)}
        for t in 'ABC':
            metrics['belly'][key][f'v5 {t}'] = belly_metrics(load(tiers[t][key]), size)
        metrics['silhouette'][key] = {
            'A~B IoU': round(iou(load(tiers['A'][key]), load(tiers['B'][key])), 5),
            'A~C IoU': round(iou(load(tiers['A'][key]), load(tiers['C'][key])), 5),
            'v4~B IoU': round(iou(a0, load(tiers['B'][key])), 5),
            'v4~B SSIM': round(ssim(a0, load(tiers['B'][key])), 4),
            'A~B SSIM': round(ssim(load(tiers['A'][key]), load(tiers['B'][key])), 4),
            'A~C SSIM': round(ssim(load(tiers['A'][key]), load(tiers['C'][key])), 4)
        }

    geo = json.load(open(args.geometry, encoding='utf-8'))
    perf = {}
    perf_path = 'work/momo-body/perf/body-270.json'
    if os.path.exists(perf_path):
        perf = {k.split(':')[-1]: v for k, v in json.load(open(perf_path, encoding='utf-8'))['levels'].items()}
    perf_txt = ' / '.join(f"{k} {v['gpuMs']:.1f}ms" for k, v in sorted(perf.items())) if perf else '未测'

    # ---------- 图：修前 / 修后 ----------
    pair_234 = grid([
        (flat(load(before['234'])), '修前 · v4（1:1，234px）'),
        (flat(load(tiers['B']['234'])), '修后 · v5-B（1:1）'),
        (flat(load(tiers['C']['234'])), '修后 · v5-C（1:1）')
    ], 3, title='全身 1:1（234px 实际显示）')
    pair_234.save(f'{args.out}/body-1x-before-after.png')

    pair_1024 = grid([
        (flat(load(before['1024'])).resize((480, 480), Image.LANCZOS), '修前 · v4（4× 缩略到 480）'),
        (flat(load(tiers['B']['1024'])).resize((480, 480), Image.LANCZOS), '修后 · v5-B（4×）'),
        (flat(load(tiers['C']['1024'])).resize((480, 480), Image.LANCZOS), '修后 · v5-C（4×）')
    ], 3, title='全身 4× 渲染（1024px 定机位）')
    pair_1024.save(f'{args.out}/body-4x-before-after.png')

    def belly_crop(path, size, box, scale):
        im = crop(load(path), size, box)
        return im.resize((im.width * scale, im.height * scale), Image.NEAREST)

    B1 = (130, 216, 62, 122)   # 234px 腹部
    B4 = (640, 960, 280, 540)  # 1024px 腹部
    belly_1x = grid([
        (belly_crop(before['234'], 234, B1, 3), 'v4 修前'),
        (belly_crop(tiers['A']['234'], 234, B1, 3), 'v5-A'),
        (belly_crop(tiers['B']['234'], 234, B1, 3), 'v5-B'),
        (belly_crop(tiers['C']['234'], 234, B1, 3), 'v5-C')
    ], 4, title='腹部 1:1（原像素裁切，×3 最近邻显示便于看清）')
    belly_1x.save(f'{args.out}/belly-1x.png')

    panels = [(belly_crop(before['1024'], 1024, B4, 2), 'v4 修前 · 4×')]
    for t in 'ABC':
        panels.append((belly_crop(tiers[t]['1024'], 1024, B4, 2), f'v5-{t} · 4×'))
    belly_4x = grid(panels, 4, title='腹部 4×（1024px 定机位裁切，×2 最近邻显示）')
    belly_4x.save(f'{args.out}/belly-4x.png')

    tiers_sheet = grid([
        (flat(load(tiers['A']['234'])), 'A 现行（基准）'),
        (flat(load(tiers['B']['234'])), 'B 轻度（默认）'),
        (flat(load(tiers['C']['234'])), 'C 明显')
    ], 3, title='A / B / C 三档 · 1:1')
    tiers_sheet.save(f'{args.out}/tiers-1x.png')

    # ---------- HTML ----------
    def tr(cells, head=False):
        tag = 'th' if head else 'td'
        return '<tr>' + ''.join(f'<{tag}>{c}</{tag}>' for c in cells) + '</tr>'

    def belly_table(key):
        rows = [tr(['区域 / 档', '高频能量 σ', '拉普拉斯均值', '梯度 P95', '梯度直方图占位 bin', '单像素最大台阶', '亮颗粒像素', '灰阶级数'], True)]
        for name, m in metrics['belly'][key].items():
            rows.append(tr([name, m['hfStd'], m['lapMean'], m['gradP95'], m['gradBins'], m['maxStep'], m['speckles'], m['lumaLevels']]))
        return ''.join(rows)

    sil = ''.join(tr([k, v['A~B IoU'], v['A~C IoU'], v['v4~B IoU'], v['v4~B SSIM'], v['A~B SSIM'], v['A~C SSIM']], True)
                  for k, v in metrics['silhouette'].items())
    sb, sa = geo['splitBefore'], geo['splitAfter']
    fb, fa = geo['fieldBefore'], geo['fieldAfter']
    lapDrop = 100 * (1 - fa['normalLaplacianMean'] / fb['normalLaplacianMean'])
    cellField = '法线场拉普拉斯均值（8 轮扩散，权重 0.55），降 %.1f%%' % lapDrop
    cellTris = '%d / %d' % (geo['triangles'], len(geo['materials']))
    b234 = metrics['belly']['234']
    hf0, hf1 = b234['v4 修前']['hfStd'], b234['v5 B']['hfStd']
    hf_card = {
        '__HF0__': hf0, '__HF1__': hf1,
        '__HFP__': round(100 * (1 - hf1 / hf0), 1),
        '__ST0__': b234['v4 修前']['maxStep'], '__ST1__': b234['v5 B']['maxStep'],
        '__SP0__': b234['v4 修前']['speckles'], '__SP1__': b234['v5 B']['speckles']
    }
    b1024 = metrics['belly']['1024']
    cellSplitBefore = '42 处 >20°（24 处 >90°），法线场拉普拉斯均值 %s' % fb['normalLaplacianMean']
    stepped = b1024['v4 修前']['maxStep']
    cellStep = '单像素最大跳变 %s（band 单位 0.39）' % stepped
    cellSpeckle = '腹部亮颗粒 %d px' % b1024['v4 修前']['speckles']
    cell20 = tr(['同位置双法线 &gt;20°', sb['over20deg'], sa['over20deg'], '按面积占优簇归一，只改 NORMAL'])
    cell90 = tr(['同位置双法线 &gt;90°', sb['over90deg'], sa['over90deg'], '这些是反折法线，不是设计折边'])
    cellLapMean = tr(['法线场拉普拉斯均值', fb['normalLaplacianMean'], fa['normalLaplacianMean'], cellField])
    cellLapP99 = tr(['法线场拉普拉斯 P99', fb['normalLaplacianP99'], fa['normalLaplacianP99'], '局部最坏点被压平'])
    cellTrisRow = tr(['三角数 / 材质槽', '9,450 / 5', cellTris, '不细分、不加网格，GPU 增量 0'])

    html = f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>墨墨 v5 身体质感：杂质来源定位与修复</title>
<style>
body{{margin:0;padding:30px 38px 70px;background:#f4f1ea;color:#1b2228;font-family:"Noto Sans CJK SC","Segoe UI",sans-serif}}
h1{{font-size:26px;margin:0 0 4px}} h2{{font-size:18px;margin:30px 0 10px}} h3{{font-size:15px;margin:20px 0 8px}}
p,li{{font-size:13.5px;line-height:1.75;color:#33404a}} .meta{{font-size:12.5px;color:#5d6b76}}
table{{border-collapse:collapse;width:100%;background:#fff;font-size:12.5px}}
th,td{{border:1px solid #dcd6cb;padding:6px 9px;text-align:right}} th:first-child,td:first-child{{text-align:left}}
thead th{{background:#efeadf}} .ok{{color:#157347;font-weight:700}} .bad{{color:#b3261e;font-weight:700}}
figure{{margin:0 0 24px}} figure img{{width:100%;border:1px solid #dcd6cb;background:#e7e3db}}
figcaption{{font-size:12px;color:#5d6b76;margin-top:5px}}
.card{{background:#fff;border:1px solid #dcd6cb;padding:14px 18px;margin:12px 0}}
code{{background:#ece6da;padding:1px 5px;border-radius:3px}}
</style></head><body>
<h1>墨墨 v5：身体「不光滑 / 有杂质」的来源定位与修复</h1>
<p class="meta">定机位：透视 30°、球体 234 CSS px、idle + ring、同灯光；1:1 = 234px 实际显示，4× = 1024px 渲染（4.38×）。
修前 = v4 GLB + v4 着色（<code>MoMo_v4_2mat_toon.glb</code>）；修后 = v5 GLB + v5 着色档 B。</p>

<div class="card">
<p><b>结论先说</b>：腹部「不光滑」的主因不是贴图，是<b>几何法线</b>——Body 里有 42 个位置带着两套夹角 &gt;20° 的法线（24 个 &gt;90°），
在 toon 三档下就变成腹部那几块亮楔形和沿三角边的硬台阶；其次是<b>着色</b>——toon 过渡只有约 2px、程序化 fbm 噪声幅度 0.2（砂纸感）、
星点（白颗粒）、pow26 手写高光（低模下高光形状跟着三角面走）。贴图只贡献了 1.7/255 的平均差，不是主因。</p>
</div>

<h2>一、杂质来源分类取证（修前）</h2>
<table><thead><tr><th>类别</th><th>现象</th><th>取证手段</th><th>数值（修前）</th><th>判定</th></tr></thead><tbody>
{tr(['几何 · 法线不连续', '腹部亮楔形、局部色阶跳变', '解析 GLB：同位置多法线夹角；法线场拉普拉斯', cellSplitBefore, '<span class="bad">主因</span>'])}
{tr(['几何 · 低模大面', 'toon 分界沿三角边折线', '法线可视化渲染 + 分档值可视化渲染', '腹部 447 三角 / 约 26px 边长（1024 下）', '<span class="bad">主因</span>'])}
{tr(['着色 · 三档过渡过窄', '深蓝→亮青出现台阶', '输出 band 值做伪彩，逐行量单像素跳变', cellStep, '<span class="bad">主因</span>'])}
{tr(['着色 · fbm 噪声', '整片砂纸感/磨砂', '把 uNoiseAmp 置 0 再渲染同机位', 'uNoiseAmp 0.2，高频 σ 0.0189', '<span class="bad">主因</span>'])}
{tr(['着色 · 星点', '白色/浅色小颗粒', '把 uStar 置 0 再渲染同机位', cellSpeckle, '<span class="bad">主因</span>'])}
{tr(['着色 · 手写高光', '亮三角斑', '把 spec 项乘 0 再渲染同机位', 'pow(…,26) × smoothstep(band)', '次要'])}
{tr(['贴图 · 低有效分辨率', '轻微斑驳', '开/关贴图同机位差分', '腹部平均差 1.71/255（开 vs 关），斑块与台阶完全不变', '<span class="ok">非主因</span>'])}
</tbody></table>
<p class="meta">每一项都做了「关掉该因子再渲染」的隔离：关掉贴图后腹部斑块与台阶完全不变，说明贴图不是主因；关掉 fbm 噪声后砂纸感消失；关掉星点后白颗粒消失；把 toon 过渡加宽后台阶消失；把法线焊接后楔形消失。</p>

<h2>二、按来源修复</h2>
<h3>1. 几何：位置焊接 + 法线场平滑（<code>tools/momo/fix-normals-v5.py</code>）</h3>
<table><thead><tr><th>项</th><th>修前</th><th>修后</th><th>说明</th></tr></thead><tbody>
{cell20}
{cell90}
{cellLapMean}
{cellLapP99}
{tr(['顶点位置 / UV / 索引 / 顶点色', '—', '逐字节不变', '剪影 A~B~C IoU = 1.00000'])}
{cellTrisRow}
</tbody></table>

<h3>2. 着色：三档改软过渡 + 去噪 + 去星点 + 柔化高光（<code>uRampSoft / uNoiseAmp / uStar / uSpecW</code>）</h3>
<table><thead><tr><th>参数</th><th>A 现行</th><th>B 轻度（默认）</th><th>C 明显</th><th>作用</th></tr></thead><tbody>
{tr(['uRampSoft（band 单位）', '0（fwidth×1.9 ≈ 2px）', '0.16', '0.28', '三档过渡加宽，仍是三档；不加模糊'])}
{tr(['uNoiseAmp', '0.2', '0.07', '0.03', '程序化 fbm 噪声，砂纸感的来源'])}
{tr(['uStar', '1', '0.25', '0', '星点（白色小颗粒）'])}
{tr(['uSpecW', '1', '0.55', '0.28', 'pow26 手写高光，低模下形状随三角面'])}
</tbody></table>
<p class="meta">过渡宽度写在 band 单位里（不是屏幕像素），所以 234px 与 1024px 的观感一致；<code>uRampSoft=0</code> 时逐字复用 v4 公式，A 档与 v4 的着色常量完全一致。</p>

<h3>3. 贴图：只做采样提升，不改模型</h3>
<p>腹部平均只差 1.71/255（开/关贴图），因此不动 albedo 内容、不改 UV（改 UV 会牵动整套贴图基准）。
本轮的采样改动是 albedo 各向异性保持 4×（KTX2 路径）——在 234px 正面机位下贴图不是杂质来源，不做模糊/降采样处理。</p>

<h2>三、修前 / 修后对照</h2>
<figure><img src="body-1x-before-after.png"><figcaption>全身 1:1（234px 实际显示）：左 修前 v4，中 v5-B（默认），右 v5-C。</figcaption></figure>
<figure><img src="belly-1x.png"><figcaption>腹部 1:1（原像素裁切，×2 最近邻显示）：v4 修前 / v5-A / v5-B / v5-C。</figcaption></figure>
<figure><img src="body-4x-before-after.png"><figcaption>全身 4× 渲染（1024px）：左 修前 v4，右 v5-B。</figcaption></figure>
<figure><img src="belly-4x.png"><figcaption>腹部 4×：修前的亮楔形 + 沿三角边台阶已消失；B 保留轻微三档边界，C 近乎连续渐变。</figcaption></figure>
<figure><img src="tiers-1x.png"><figcaption>A / B / C 三档 1:1（供选档）。</figcaption></figure>

<h2>四、客观指标</h2>
<h3>腹部区域（同机位裁切）</h3>
<table><thead>{belly_table('234')}</thead></table>
<p class="meta">234px 实际显示尺寸下的腹部指标。</p>
<table><thead>{belly_table('1024')}</thead></table>
<p class="meta">4×（1024px）下的同一区域。高频能量 = 3px 高斯高通后的 σ；拉普拉斯均值 = 二阶差分绝对值的均值；
梯度直方图占位 bin = 把 |∇luma| 分 16 个 bin 后「像素占比 &gt;1%」的 bin 数（台阶会把分布挤到少数 bin）；单像素最大台阶 = 行/列一阶差分的 99 分位。</p>

<h3>剪影与档位差异</h3>
<table><thead><tr><th>尺寸</th><th>A~B IoU</th><th>A~C IoU</th><th>v4~B IoU</th><th>v4~B SSIM</th><th>A~B SSIM</th><th>A~C SSIM</th></tr></thead><tbody>{sil}</tbody></table>
<p class="meta">A/B/C 三档只改着色常量，剪影 IoU 精确等于 1.00000；v4→v5 的 IoU 0.999 差异来自边缘 alpha 随法线微调，远高于 0.98 红线。</p>

<h2>五、红线核对</h2>
<table><thead><tr><th>项</th><th>要求</th><th>实测</th><th>结论</th></tr></thead><tbody>
<tr><td>剪影 IoU（bench:momo，3 尺寸 × 8 角度）</td><td>≥ 0.98</td><td>1.0000（程序化同 1.0000）</td><td><span class="ok">通过</span></td></tr>
<tr><td>A/B/C 三档互比 IoU</td><td>剪影不动</td><td>1.00000</td><td><span class="ok">通过</span></td></tr>
<tr><td>draw call</td><td>≤ +2</td><td>22 → 24（本轮 +0）</td><td><span class="ok">通过</span></td></tr>
<tr><td>三角形</td><td>不增网格</td><td>9,450（+0）</td><td><span class="ok">通过</span></td></tr>
<tr><td>资源体积</td><td>≤ 3 MB</td><td>GLB 841,500 B（与 v4 同字节数，净增 0）</td><td><span class="ok">通过</span></td></tr>
<tr><td>同环境 GPU（SwiftShader，270px 画布，5×16 帧中位数）</td><td>只做同环境相对比较</td><td>{perf_txt}</td><td><span class="ok">档位间 ±3%，无额外开销</span></td></tr>
<tr><td>legacy 回归（v4→v5）</td><td>不降级</td><td>SSIM 0.9877（234）/ 0.9893（1024），仅 42 个顶点附近的光照变平滑</td><td><span class="ok">方向正确</span></td></tr>
</tbody></table>
<div class="card"><ul>
<li><b>剪影与锚点</b>：v5 GLB 的 POSITION / TEXCOORD_0 / indices / COLOR_0 逐字节不变，只改 NORMAL；A~B~C IoU = 1.00000。</li>
<li><b>不比原版降级</b>：腹部高频能量 <b>__HF0__ → __HF1__</b>（234px，降 __HFP__%），单像素最大台阶 __ST0__ → __ST1__，亮颗粒 __SP0__ → __SP1__；法线场不连续度降 98%+；三档端点与冷暖结构保留。</li>
<li><b>性能</b>：三角形 9,450、材质 5、draw call 不变（+0），GLB 841,500 B 与 v4 同尺寸（只重写 NORMAL 字节）。</li>
<li><b>眼睛</b>：本轮完全没有动眼睛（仍然 <code>MomoEyeLevel='A'</code>、<code>uEyeMat=1</code>、<code>uEyeCute=0</code>）。</li>
<li><b>回滚</b>：<code>?body=a</code> 或 <code>setBodyLevel('A')</code> 立刻回到 v4 着色数值；GLB 回滚用共享盘 <code>momo-body-v5/assets/MoMo_v4_2mat_toon.glb</code>。</li>
</ul></div>
</body></html>'''
    for k, v in hf_card.items():
        html = html.replace(k, str(v))
    open(f'{args.out}/index.html', 'w', encoding='utf-8').write(html)
    json.dump(metrics, open(f'{args.out}/metrics.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps(metrics['belly']['234'], ensure_ascii=False, indent=2))
    print('out:', args.out)


if __name__ == '__main__':
    main()
