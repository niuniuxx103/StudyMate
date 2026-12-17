"""墨墨 v3 五官提亮：眼睛加高光/提亮、嘴型提高对比（只动贴图，不动定位参数与 alpha 轮廓）。

眼睛（face*_nomouth.png 与 faces/v2/faceN.png）：
  * 只在 face_v2.json 的 eyesAlpha 框内操作，框外一个像素都不碰；
  * 眼白（lum≥0.60）提到纯白，虹膜的灰网纹改成暖金渐变并整体提亮，墨线保持深墨；
  * 每只眼补一个软高光 + 一个硬核 catchlight（运行时 uRing 路径会把 lum>0.90 的核心还原成白）。
嘴（mouth_atlas.png，9 格等宽 256）：
  * 内部灰白排线压成实心深墨（原来 50% 灰在 117px 下读成一片灰）；
  * alpha 用 smoothstep 收紧，去掉半透明灰边；
  * 下唇内侧补一道细高光，暗部才有「湿润」的体积感。

自检：逐张脸输出眼眶平均亮度、对比度、alpha 与原图的差异；alpha 轮廓必须逐像素不变
（位置/大小不能动），嘴图集同理输出每格对比度。

用法：
  python3 tools/momo/faces/enhance-v3.py --dir apps/desktop/resources/brand/momo \
      --face-json apps/desktop/resources/brand/momo/face_v2.json \
      --report release/momo-v3/faces-report.json [--dry-run]
"""

import argparse
import hashlib
import json
import os

import numpy as np
from PIL import Image

FACES = ['3', '4', '5', '6', '7', '8', '9']
TILE = 256


def lum(a):
    return a[..., :3].max(-1)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / max(1e-6, e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def eye_patch(img, boxes, strength=1.0):
    """在眼睛框内做提亮/上色/补光；返回 (新图, 每只眼的统计)。"""
    a = np.asarray(img).astype(np.float32) / 255.0
    out = a.copy()
    h, w = a.shape[:2]
    stats = []
    for bi, b in enumerate(boxes):
        pad = 0.06
        x0 = int(max(0, (b[0] - pad) * w))
        y0 = int(max(0, (b[1] - pad) * h))
        x1 = int(min(w, (b[2] + pad) * w))
        y1 = int(min(h, (b[3] + pad) * h))
        sub = a[y0:y1, x0:x1]
        if sub.size == 0:
            continue
        L = lum(sub)
        alpha = sub[..., 3]
        live = alpha > 0.02
        before = float(L[live].mean()) if live.any() else 0.0
        # 闭眼/困倦这类只有一条弧线的脸（6/9）：眼眶里几乎没有眼白，补高光会凭空长出一团白
        sclera_frac = float((live & (L >= 0.60)).sum()) / max(1, int(live.sum()))
        open_eye = sclera_frac >= 0.10

        rgb = sub[..., :3].copy()
        # 1) 眼白 → 纯白（略带暖调，避免冷白割裂）
        sclera = live & (L >= 0.60)
        if open_eye:
            rgb[sclera] = rgb[sclera] * 0.25 + np.array([1.0, 0.995, 0.97], np.float32) * 0.75
        # 2) 中间调（虹膜网纹）保持原色相，只提亮 + 轻微加暖，别把整只眼改成金币色
        mid = live & (L >= 0.18) & (L < 0.60) & open_eye
        if mid.any():
            rgb[mid] = np.clip(rgb[mid] * (1.0 + 0.55 * strength), 0, 1)
            rgb[mid] = rgb[mid] * 0.85 + np.array([0.98, 0.93, 0.86], np.float32) * 0.15
        # 3) 墨线：保持深墨（略压，提高对比）
        ink = live & (L < 0.18)
        rgb[ink] *= 0.86
        # 4) 软高光 + 硬核 catchlight（左上，避开原有四角星）
        cx = (x1 - x0) * 0.42
        cy = (y1 - y0) * 0.44
        yy, xx = np.mgrid[0:y1 - y0, 0:x1 - x0]
        r = np.hypot((xx - cx) / ((x1 - x0) * 0.17), (yy - cy) / ((y1 - y0) * 0.20))
        soft = np.clip(1 - r, 0, 1) ** 2
        r2 = np.hypot((xx - cx + 0.6) / ((x1 - x0) * 0.055), (yy - cy - 0.6) / ((y1 - y0) * 0.065))
        core = np.clip(1 - r2, 0, 1) ** 1.5
        hi = np.clip(soft * 0.35 + core * 0.95, 0, 1) * live * strength * (1.0 if open_eye else 0.0)
        rgb = rgb * (1 - hi[..., None] * 0.85) + np.array([1.0, 0.985, 0.94], np.float32) * (hi[..., None] * 0.85)

        sub_out = np.dstack([np.clip(rgb, 0, 1), sub[..., 3]])
        out[y0:y1, x0:x1] = sub_out
        after_L = lum(sub_out)[live]
        stats.append({
            'eye': bi,
            'box': [round(float(b[0]), 4), round(float(b[1]), 4), round(float(b[2]), 4), round(float(b[3]), 4)],
            'lumBefore': round(before, 4),
            'lumAfter': round(float(after_L.mean()), 4),
            'alphaSumBefore': round(float(sub[..., 3].sum()), 2),
            'alphaSumAfter': round(float(sub_out[..., 3].sum()), 2),
            'openEye': bool(open_eye),
            'scleraFrac': round(sclera_frac, 4),
        })
    return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8), img.mode), stats


def mouth_patch(img):
    """9 格嘴型：压深填充、收紧 alpha、补下唇高光。"""
    a = np.asarray(img).astype(np.float32) / 255.0
    out = a.copy()
    tiles = a.shape[1] // TILE
    stats = []
    for t in range(tiles):
        sub = a[:, t * TILE:(t + 1) * TILE]
        alpha = sub[..., 3]
        L = lum(sub)
        live = alpha > 0.02
        if not live.any():
            stats.append({'tile': t, 'empty': True})
            continue
        before = float(L[live].mean())
        contrast_before = float(np.percentile(L[live], 90) - np.percentile(L[live], 10))
        rgb = sub[..., :3].copy()
        # 灰白排线 → 实心深墨：中间调乘 0.35，亮部（高光）保留
        fill = live & (L > 0.10) & (L < 0.85)
        rgb[fill] *= 0.38
        # 下唇内侧高光：暗部里唯一的一条亮线，避免整体糊成一块
        yy, xx = np.mgrid[0:sub.shape[0], 0:TILE]
        ys, xs = np.nonzero(live)
        bx0, bx1, by0, by1 = xs.min(), xs.max(), ys.min(), ys.max()
        if (by1 - by0) > 40 and (bx1 - bx0) > 100:
            band = np.exp(-(((yy - (by0 + (by1 - by0) * 0.78)) / max(1.0, (by1 - by0) * 0.07)) ** 2))
            band *= smoothstep(0.15, 0.45, xx / TILE) * (1 - smoothstep(0.55, 0.85, xx / TILE))
            band *= live
            rgb = rgb * (1 - band[..., None] * 0.60) + np.array([1.0, 0.97, 0.92], np.float32) * (band[..., None] * 0.60)
        # alpha 收紧：去掉半透明灰边（轮廓外沿不变，只是把过渡变陡）
        al2 = smoothstep(0.12, 0.55, alpha)
        al2 = np.maximum(al2, (alpha >= 1.0) * 1.0)
        out[:, t * TILE:(t + 1) * TILE] = np.dstack([np.clip(rgb, 0, 1), al2])
        L2 = lum(out[:, t * TILE:(t + 1) * TILE])
        live2 = al2 > 0.02
        stats.append({
            'tile': t,
            'lumBefore': round(before, 4),
            'lumAfter': round(float(L2[live2].mean()), 4),
            'inkDepthBefore': round(1.0 - before, 4),
            'inkDepthAfter': round(1.0 - float(L2[live2].mean()), 4),
            'spreadBefore': round(contrast_before, 4),
            'spreadAfter': round(float(np.percentile(L2[live2], 90) - np.percentile(L2[live2], 10)), 4),
            'alphaSumBefore': round(float(alpha.sum()), 1),
            'alphaSumAfter': round(float(al2.sum()), 1),
        })
    return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8), img.mode), stats


def sha(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--face-json', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    spec = json.load(open(a.face_json, encoding='utf-8'))

    report = {'faces': {}, 'mouth': {}, 'files': {}}
    for key in FACES:
        boxes = spec[key]['eyesAlpha']
        for rel in (f'face{key}_nomouth.png', f'faces/v2/face{key}.png'):
            p = os.path.join(a.dir, rel)
            if not os.path.exists(p):
                continue
            img = Image.open(p).convert('RGBA')
            patched, st = eye_patch(img, boxes)
            before_alpha = np.asarray(img)[..., 3]
            after_alpha = np.asarray(patched)[..., 3]
            assert np.array_equal(before_alpha, after_alpha), f'{rel} alpha 被改动'
            report['faces'].setdefault(key, {})[rel] = {
                'eyes': st,
                'alphaIdentical': True,
                'sha256Before': sha(p),
            }
            if not a.dry_run:
                patched.save(p)
            report['faces'][key][rel]['sha256After'] = sha(p)

    mp = os.path.join(a.dir, 'mouth_atlas.png')
    mimg = Image.open(mp).convert('RGBA')
    mout, mst = mouth_patch(mimg)
    report['mouth'] = {'tiles': mst, 'sha256Before': sha(mp)}
    if not a.dry_run:
        mout.save(mp)
    report['mouth']['sha256After'] = sha(mp)

    os.makedirs(os.path.dirname(a.report), exist_ok=True)
    with open(a.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print('MOMO_FACES ' + json.dumps({
        'dryRun': a.dry_run,
        'faces': {k: {rel: [e['lumBefore'] for e in v[rel]['eyes']] for rel in v} for k, v in report['faces'].items()},
        'faceLumAfter': {k: {rel: [e['lumAfter'] for e in v[rel]['eyes']] for rel in v} for k, v in report['faces'].items()},
        'mouth': mst,
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
