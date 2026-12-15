"""墨墨的表情层（2D 复刻）。

产品端是 3D 贴图 + shader（momo-actor.ts 的 faceMaterial / mouthMaterial）。
这里把 face3..face9 + mouth_atlas 这套素材在 2D 里合成：

1. 先用逐行插值把旧成图上的整张脸（旧眼 + 早期版本那张嘴）抹掉，书页像素原样保留；
2. face 素材是灰度线稿，按 shader 的金脸逻辑上成「墨瞳 / 金虹膜 / 白高光」三层；
   face6、face7 是纯线条（弯眼笑、半闭眼），线条单独染白，避免黑线糊在深蓝上；
3. 嘴按 face 规格里的 mouthCenter 落位，宽度取 mouthSize，暗部压成墨色。

坐标基准：avatar-q-512.png（512×512）。
"""

from __future__ import annotations

import json
import os
from functools import lru_cache

import cv2
import numpy as np
from PIL import Image, ImageFilter, ImageDraw, ImageChops
from scipy.ndimage import gaussian_filter1d

BRAND = r"D:\伴学\apps\desktop\resources\brand\momo"
CACHE = r"D:\伴学\work\tmp\momo_noface_v2.png"

FACE_CX, FACE_CY = 270.0, 215.0          # 两眼中心中点
FACE_RX, FACE_RY = 104.0, 78.0            # 要抹掉的脸盘
BOOK_X, BOOK_Y = 264, 291                 # 手里的书，几何保护
FACE_DY = 6.0                             # 贴脸时的整体下移补偿

GOLD = np.array([1.0, 0.847, 0.004], np.float32)
WHITE = np.array([0.98, 0.965, 0.925], np.float32)
LINE_FACES = {"6", "7"}                   # 纯线条脸，线条要染白


def _smoothstep(a, b, x):
    t = np.clip((x - a) / max(1e-6, b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def build_noface() -> Image.Image:
    """抹掉旧整张脸；脸区逐行线性插值重建，书页像素原样还原。"""
    if os.path.exists(CACHE):
        return Image.open(CACHE).convert("RGBA")

    im = np.array(Image.open(os.path.join(BRAND, "avatar-q-512.png")).convert("RGBA")).astype(np.float32)
    h, w = im.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]

    mask = ((xx - FACE_CX) / FACE_RX) ** 2 + ((yy - (FACE_CY + 1)) / FACE_RY) ** 2 <= 1.0
    book = (xx > BOOK_X) & (yy > BOOK_Y)
    mask = mask & (~book)
    mask = cv2.dilate(mask.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool) & (~book)

    rgb = im[:, :, :3].copy()
    rows = {}
    for y in range(h):
        xs = np.where(mask[y])[0]
        if xs.size:
            rows[y] = [(s[0], s[-1]) for s in np.split(xs, np.where(np.diff(xs) > 1)[0] + 1)]

    ys = np.array(sorted(rows.keys()))
    cL = gaussian_filter1d(np.stack([rgb[y, max(0, rows[y][0][0] - 3)] for y in ys]), 9, axis=0)
    cR = gaussian_filter1d(np.stack([rgb[y, min(w - 1, rows[y][-1][1] + 3)] for y in ys]), 9, axis=0)
    colL, colR = dict(zip(ys, cL)), dict(zip(ys, cR))
    for y, segs in rows.items():
        for x0, x1 in segs:
            t = np.clip((np.arange(x0, x1 + 1) - x0 + 1) / (x1 - x0 + 2), 0, 1)[:, None]
            rgb[y, x0:x1 + 1] = colL[y] * (1 - t) + colR[y] * t

    out = im.copy()
    out[:, :, :3] = rgb
    soft = cv2.GaussianBlur(np.ascontiguousarray(rgb), (0, 0), 7)
    w3 = mask.astype(np.float32)[:, :, None] * 0.5
    out[:, :, :3] = out[:, :, :3] * (1 - w3) + soft * w3

    # 脸上补回稀疏星点，不然是一块空白
    star = np.ascontiguousarray(out[:, :, :3])
    rng = np.random.default_rng(11)
    for _ in range(36):
        y = int(rng.integers(152, 286))
        x = int(rng.integers(180, 364))
        if not mask[y, x] or rgb[y, x].mean() > 110:
            continue
        cv2.circle(star, (x, y), 1, (200, 212, 226), -1, lineType=cv2.LINE_AA)
    out[:, :, :3] = cv2.GaussianBlur(star, (0, 0), 0.7)

    keep = book & (im[:, :, 3] > 8)
    out[keep] = im[keep]
    img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    img.save(CACHE)
    return img


SPEC = json.loads(open(os.path.join(BRAND, "face_v2.json"), encoding="utf-8").read())
MOUTH_INFO = json.loads(open(os.path.join(BRAND, "mouth.json"), encoding="utf-8").read())
ATLAS = np.array(Image.open(os.path.join(BRAND, "mouth_atlas.png")).convert("RGBA")).astype(np.float32)
TILE = {t["name"]: t for t in MOUTH_INFO["tiles"]}


@lru_cache(maxsize=8)
def _face_raw(key: str):
    return np.array(Image.open(os.path.join(BRAND, f"face{key}_nomouth.png")).convert("RGBA")).astype(np.float32)


def _ellipse_r(gx, gy, box):
    x0, y0, x1, y1 = box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    rx, ry = max(1e-4, (x1 - x0) / 2 * 1.06), max(1e-4, (y1 - y0) / 2 * 1.06)
    return np.sqrt(((gx - cx) / rx) ** 2 + ((gy - cy) / ry) ** 2)


@lru_cache(maxsize=8)
def _face_colored(key: str):
    """灰度线稿 → 金虹膜三层；纯线条脸则把线条染白。"""
    f = _face_raw(key)
    fh, fw = f.shape[:2]
    gy, gx = np.mgrid[0:fh, 0:fw]
    gx_n, gy_n = gx / fw, gy / fh
    lum = f[:, :, :3].max(axis=2) / 255.0
    ink = f[:, :, :3] / 255.0

    if key in LINE_FACES:
        # 线条本身是黑的：黑处整条染白，越亮越保留墨色
        t = (1.0 - _smoothstep(0.06, 0.55, lum))[..., None]
        col = ink * (1 - t) + WHITE * t
        return np.dstack([np.clip(col, 0, 1) * 255.0, f[:, :, 3]]).astype(np.float32)

    spec = SPEC[key]
    eL, eR = spec["eyesAlpha"][0], spec["eyesAlpha"][1]
    rg = np.minimum(_ellipse_r(gx_n, gy_n, eL), _ellipse_r(gx_n, gy_n, eR))
    eye = 1.0 - _smoothstep(0.90, 1.06, rg)

    gm = _smoothstep(0.20, 0.60, lum)
    col = ink * (1 - gm[..., None]) + (GOLD * 0.05) * gm[..., None]

    iris = _smoothstep(0.28, 0.46, rg) * (1 - _smoothstep(0.84, 1.00, rg)) * eye
    lo, hi = _smoothstep(0.20, 0.92, lum), None
    hi = lo
    iris_gold = (GOLD * 0.30) * (1 - hi)[..., None] + (GOLD * 0.88) * hi[..., None]
    col = col * (1 - (iris * 0.92)[..., None]) + iris_gold * (iris * 0.92)[..., None]

    edge = _smoothstep(0.90, 1.00, rg) * (1 - _smoothstep(1.00, 1.10, rg)) * eye
    col = col * (1 - (edge * 0.80)[..., None]) + np.array([0.05, 0.045, 0.03]) * (edge * 0.80)[..., None]

    pupil = (1 - _smoothstep(0.20, 0.40, rg)) * eye
    col = col * (1 - (pupil * 0.82)[..., None]) + np.array([0.028, 0.036, 0.046]) * (pupil * 0.82)[..., None]

    hiw = _smoothstep(0.86, 0.985, lum) * eye
    col = col * (1 - (hiw * 0.85)[..., None]) + np.array([1.0, 0.975, 0.92]) * (hiw * 0.85)[..., None]

    return np.dstack([np.clip(col, 0, 1) * 255.0, f[:, :, 3]]).astype(np.float32)


@lru_cache(maxsize=24)
def face_layer(face_key: str, mouth_name: str, mouth_scale: float = 1.25) -> Image.Image:
    """512 坐标系下的整张脸（眼 + 嘴），直接 alpha_composite 到墨滴底上。"""
    spec = SPEC[face_key]
    fh, fw = _face_raw(face_key).shape[:2]
    eL, eR = spec["eyesAlpha"][0], spec["eyesAlpha"][1]
    d_face = float(np.hypot(
        (eR[0] + eR[2] - eL[0] - eL[2]) / 2 * fw,
        (eR[1] + eR[3] - eL[1] - eL[3]) / 2 * fh,
    ))
    scale = 145.12 / max(1e-3, d_face)

    face_img = Image.fromarray(np.clip(_face_colored(face_key), 0, 255).astype(np.uint8), "RGBA")
    face_img = face_img.resize((max(1, int(round(fw * scale))), max(1, int(round(fh * scale)))), Image.LANCZOS)

    canvas = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    canvas.alpha_composite(
        face_img,
        (int(round(FACE_CX - spec["midNorm"][0] * face_img.width)),
         int(round(FACE_CY + FACE_DY - spec["midNorm"][1] * face_img.height))),
    )

    t = TILE[mouth_name]
    cell = ATLAS[:, t["tile"] * 256:(t["tile"] + 1) * 256]
    m = Image.fromarray(np.clip(cell, 0, 255).astype(np.uint8), "RGBA")
    m = m.crop(m.getbbox())
    tw = max(4, int(round(spec["mouthSize"][0] * fw * scale * mouth_scale)))
    m = m.resize((tw, max(1, int(round(m.height * tw / m.width)))), Image.LANCZOS)
    # 垫一层外扩暗边：纯白嘴直接贴在深蓝脸上会像贴纸
    pad = 6
    lined = Image.new("RGBA", (m.width + pad * 2, m.height + pad * 2), (0, 0, 0, 0))
    lined.alpha_composite(m, (pad, pad))
    al = lined.getchannel("A").filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.5))
    edge = Image.new("RGBA", lined.size, (8, 14, 22, 0))
    edge.putalpha(al.point(lambda v: int(v * 0.7)))
    m2 = Image.new("RGBA", lined.size, (0, 0, 0, 0))
    m2.alpha_composite(edge)
    m2.alpha_composite(lined)
    m = m2
    mx = FACE_CX + 2.0
    my = FACE_CY + FACE_DY + (spec["mouthCenter"][1] - spec["midNorm"][1]) * fh * scale
    canvas.alpha_composite(m, (int(round(mx - m.width / 2)), int(round(my - m.height / 2))))
    return canvas


@lru_cache(maxsize=8)
def base_with_face(face_key: str, mouth_name: str, mouth_scale: float = 1.25) -> Image.Image:
    img = build_noface()
    img.alpha_composite(face_layer(face_key, mouth_name, mouth_scale))
    return img
# ---------------------------------------------------------------- 原眼 + 新嘴

AVATAR = Image.open(os.path.join(BRAND, "avatar-q-512.png")).convert("RGBA")
EYE_BOX = {"L": (198.0, 206.0, 30.0, 40.0), "R": (342.0, 224.0, 31.0, 41.0)}

# 表情 → (纵向压扁比, 中心下移, 整体缩放)
EYE_MODE = {
    "open": (1.00, 0.0, 1.00),
    "smile": (0.58, 7.0, 1.00),
    "sleep": (0.26, 13.0, 1.00),
    "surprise": (1.06, -2.0, 1.08),
    "think": (0.94, 2.0, 0.94),
}


@lru_cache(maxsize=8)
def _eye_patch(side: str):
    cx, cy, rx, ry = EYE_BOX[side]
    pad = 8
    box = (int(cx - rx - pad), int(cy - ry - pad), int(cx + rx + pad), int(cy + ry + pad))
    p = AVATAR.crop(box)
    m = Image.new("L", p.size, 0)
    ImageDraw.Draw(m).ellipse([pad, pad, p.width - pad, p.height - pad], fill=255)
    m = m.filter(ImageFilter.GaussianBlur(3))
    p.putalpha(ImageChops.multiply(p.getchannel("A"), m))
    return p, cx, cy


def eyes_on(base: Image.Image, mode: str = "open") -> Image.Image:
    """把原图那双金色眼睛按表情重贴。

    压扁成月牙时，先用眼睛上下沿的实际颜色补一块竖直渐变盖住原眼，
    再贴压扁的眼片——这样不会有矩形补丁的痕迹。
    """
    sy, dy, tot = EYE_MODE.get(mode, EYE_MODE["open"])
    out = base.copy()
    for side in ("L", "R"):
        p, cx, cy = _eye_patch(side)
        if sy < 0.99:
            arr = np.array(p)
            top = arr[0:3, :, :3].reshape(-1, 3).mean(axis=0)
            bot = arr[-3:, :, :3].reshape(-1, 3).mean(axis=0)
            hh, ww = arr.shape[:2]
            k = np.linspace(0, 1, hh)[:, None, None]
            grad = (top[None, None, :] * (1 - k) + bot[None, None, :] * k).repeat(ww, axis=1)
            cover = Image.new("RGBA", (ww, hh), (0, 0, 0, 0))
            cover.paste(Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), "RGB"), (0, 0))
            m = Image.new("L", (ww, hh), 0)
            ImageDraw.Draw(m).ellipse([2, 2, ww - 2, hh - 2], fill=255)
            cover.putalpha(m.filter(ImageFilter.GaussianBlur(2)))
            out.alpha_composite(cover, (int(cx - ww / 2), int(cy - hh / 2)))

        w = max(2, int(round(p.width * tot)))
        h = max(2, int(round(p.height * sy * tot)))
        q = p.resize((w, h), Image.LANCZOS)
        out.alpha_composite(q, (int(round(cx - w / 2)), int(round(cy + dy - h / 2))))
    return out

def mouth_at(img: Image.Image, name: str, scale: float = 1.25) -> Image.Image:
    out = img.copy()
    sp = _mouth_dark(name, 80.0 * scale)
    out.alpha_composite(sp, (int(round(264 - sp.width / 2)), int(round(262 - sp.height / 2))))
    return out


@lru_cache(maxsize=32)
def _mouth_tile(name: str, width: float) -> Image.Image:
    t = TILE[name]
    cell = ATLAS[:, t["tile"] * 256:(t["tile"] + 1) * 256]
    m = Image.fromarray(np.clip(cell, 0, 255).astype(np.uint8), "RGBA")
    m = m.crop(m.getbbox())
    return m.resize((max(2, int(round(width))), max(2, int(round(m.height * width / m.width)))), Image.LANCZOS)


@lru_cache(maxsize=32)
def _mouth_dark(name: str, width: float) -> Image.Image:
    sp = _mouth_tile(name, width)
    lin = Image.new("RGBA", (sp.width + 12, sp.height + 12), (0, 0, 0, 0))
    lin.alpha_composite(sp, (6, 6))
    al = lin.getchannel("A").filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.4))
    edge = Image.new("RGBA", lin.size, (8, 14, 22, 0))
    edge.putalpha(al.point(lambda v: int(v * 0.68)))
    out = Image.new("RGBA", lin.size, (0, 0, 0, 0))
    out.alpha_composite(edge)
    out.alpha_composite(lin)
    return out


@lru_cache(maxsize=48)
def face2(eye: str, mouth: str, scale: float = 1.25) -> Image.Image:
    """无脸底 + 原眼（按表情变形）+ 新嘴。"""
    return mouth_at(eyes_on(build_noface(), eye), mouth, scale)
