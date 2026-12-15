"""星球形态的 2D 复刻（产品里的 molingAvatar='planet'）。

参考产品验收截图 work/verify/moling/70-planet-pond-4x.png：
透明星球、表面星空与蓝色云雾、左上暖白轮廓光，两条白色弯月眼。

做法：球面法线做光照 + 极坐标星点随经度自转 + 正弦叠加的低频云雾。
"""

from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SIZE = 512
R = 196.0
CX = CY = SIZE / 2


def _norm(v):
    return v / np.linalg.norm(v)


LIGHT = _norm(np.array([-0.45, -0.62, 0.64], np.float32))

_ax = (np.arange(SIZE, dtype=np.float32) - CX) / R
XX, YY = np.meshgrid(_ax, _ax)
RR = np.sqrt(XX ** 2 + YY ** 2)
INSIDE = RR <= 1.0
NZ = np.sqrt(np.clip(1 - RR ** 2, 0, 1))
NDL = np.clip(XX * LIGHT[0] + YY * LIGHT[1] + NZ * LIGHT[2], 0, 1)
FRES = np.clip((RR - 0.72) / 0.34, 0, 1) ** 2.1
RIM = np.clip(NDL * 1.15, 0, 1) * FRES


def _stars(n=430, seed=5):
    rng = np.random.default_rng(seed)
    lon = rng.uniform(0, 2 * np.pi, n)
    lat = np.arcsin(rng.uniform(-1, 1, n))
    size = rng.uniform(0.7, 2.4, n)
    gain = rng.uniform(0.35, 1.0, n)
    return lon, lat, size, gain


SLON, SLAT, SSIZE, SGAIN = _stars()


def _clouds(t):
    """低频云雾：两层正弦叠加，随 t 缓慢漂移。"""
    a = (np.sin(XX * 2.6 + t * 0.30 + YY * 1.4) + np.sin(YY * 3.1 - t * 0.22 + XX * 1.7)) * 0.5
    b = (np.sin((XX + YY) * 4.2 - t * 0.17) + np.sin((XX - YY) * 3.4 + t * 0.13)) * 0.5
    return np.clip((a * 0.6 + b * 0.4) * 0.5 + 0.5, 0, 1)


def frame(t: float, blink: float = 0.0) -> Image.Image:
    cloud = _clouds(t)
    # 底色：上偏灰蓝、下偏亮蓝，像一颗装着一片海的玻璃球
    vert = np.clip((YY + 1) * 0.5, 0, 1) ** 1.25
    base = np.zeros((SIZE, SIZE, 3), np.float32)
    base[..., 0] = 16 + 26 * vert + 10 * cloud
    base[..., 1] = 34 + 62 * vert + 26 * cloud
    base[..., 2] = 58 + 96 * vert + 34 * cloud
    base += (NDL ** 1.7)[..., None] * np.array([26, 34, 40], np.float32)
    base += RIM[..., None] * np.array([232, 228, 214], np.float32) * 0.92
    edge_dark = np.clip((RR - 0.90) / 0.12, 0, 1)
    base *= (1 - edge_dark * 0.35)[..., None]

    alpha = np.clip((1.0 - RR) / 0.045, 0, 1) * 255
    base = np.clip(base, 0, 255)

    img = Image.fromarray(np.dstack([base, alpha]).astype(np.uint8), "RGBA")

    # 星空：只画朝前的点，随经度转
    d = ImageDraw.Draw(img)
    shift = t * 0.42
    coslat = np.cos(SLAT)
    lon = SLON + shift
    x = np.sin(lon) * coslat
    z = np.cos(lon) * coslat
    y = np.sin(SLAT)
    front = z > 0.10
    for i in np.where(front)[0]:
        px = CX + x[i] * R * 0.985
        py = CY + y[i] * R * 0.985
        if (px - CX) ** 2 + (py - CY) ** 2 > (R * 0.99) ** 2:
            continue
        s = SSIZE[i] * (0.55 + 0.55 * z[i])
        a = int(np.clip(255 * SGAIN[i] * (0.25 + 0.85 * z[i]), 0, 255))
        d.ellipse([px - s, py - s, px + s, py + s], fill=(246, 244, 232, a))

    # 眼睛：两道白色弯月，眨眼时压扁
    eye_open = 1.0 - min(1.0, blink)
    for ex in (-0.155, 0.155):
        ex_px = CX + ex * R
        ey_px = CY - 0.045 * R
        w = 0.115 * R
        h = max(2.0, 0.052 * R * (0.22 + 0.78 * eye_open))
        arc = Image.new("RGBA", (int(w * 2) + 8, int(h * 2) + 8), (0, 0, 0, 0))
        ad = ImageDraw.Draw(arc)
        ad.arc([4, 4, 4 + w * 2, 4 + h * 3.0], 200, 340, fill=(250, 248, 240, 255), width=max(3, int(0.021 * R)))
        arc = arc.filter(ImageFilter.GaussianBlur(0.7))
        img.alpha_composite(arc, (int(ex_px - w - 4), int(ey_px - h - 4)))

    return img