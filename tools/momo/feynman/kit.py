"""图像基础件（无第三方依赖，除 numpy/Pillow）。

约定：图像一律为 float32 RGBA，形状 (H, W, 4)，取值 0–255。
"""
import numpy as np
from PIL import Image

W, H = 1640, 2048


def load(path):
    return np.array(Image.open(path).convert('RGBA'), np.float32)


def save(a, path):
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(path)


def _box(a, r, axis):
    if r <= 0:
        return a
    p = np.pad(a, ((r, r), (0, 0)) if axis == 0 else ((0, 0), (r, r)), mode='edge')
    n = a.shape[axis]
    c = np.cumsum(p, axis=axis)
    if axis == 0:
        out = c[2 * r:2 * r + n] - c[0:n]
    else:
        out = c[:, 2 * r:2 * r + n] - c[:, 0:n]
    return out / (2 * r + 1)


def blur_f(a, sigma):
    """三次盒式模糊近似高斯（对 2D 或 3D 数组的最后两维生效）。"""
    if sigma <= 0:
        return a.copy()
    r = max(1, int(round(sigma * 0.87)))
    x = a
    for _ in range(3):
        x = _box(x, r, 1)
        x = _box(x, r, 0)
    return x


def premul(rgba):
    a = rgba[..., 3:4] / 255.0
    out = rgba.copy()
    out[..., :3] *= a
    return out


def unpremul(rgba):
    a = np.maximum(rgba[..., 3:4], 1e-6) / 255.0
    out = rgba.copy()
    out[..., :3] /= a
    return out


def resize(rgba, size, resample=Image.LANCZOS):
    """按 alpha 预乘缩放，避免边缘发黑/发白。"""
    p = premul(rgba)
    chans = []
    for c in range(4):
        im = Image.fromarray(np.clip(p[..., c], 0, 255).astype(np.uint8))
        chans.append(np.array(im.resize(size, resample), np.float32))
    out = np.stack(chans, -1)
    return unpremul(out)


def over(bottom, top):
    """source-over 合成。"""
    ta = top[..., 3:4] / 255.0
    ba = bottom[..., 3:4] / 255.0
    oa = ta + ba * (1 - ta)
    rgb = top[..., :3] * ta + bottom[..., :3] * ba * (1 - ta)
    rgb = rgb / np.maximum(oa, 1e-6)
    out = np.zeros_like(bottom)
    out[..., :3] = rgb
    out[..., 3:4] = oa * 255
    return out


def bilinear(a, x, y):
    h, w = a.shape[:2]
    x = np.clip(x, 0, w - 1.001); y = np.clip(y, 0, h - 1.001)
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int)
    fx = (x - x0)[..., None]; fy = (y - y0)[..., None]
    v00 = a[y0, x0]; v10 = a[y0, x0 + 1]
    v01 = a[y0 + 1, x0]; v11 = a[y0 + 1, x0 + 1]
    if a.ndim == 2:
        fx = fx[..., 0]; fy = fy[..., 0]
    return (v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) +
            v01 * (1 - fx) * fy + v11 * fx * fy)


def save_grid(path, tiles, pad=12, bg=(14, 24, 33)):
    """横向拼图（tiles 为 HxWx3 uint8 列表）。"""
    h = max(t.shape[0] for t in tiles)
    w = sum(t.shape[1] for t in tiles) + pad * (len(tiles) + 1)
    out = np.zeros((h + pad * 2, w, 3), np.uint8)
    out[:] = bg
    x = pad
    for t in tiles:
        out[pad:pad + t.shape[0], x:x + t.shape[1]] = t
        x += t.shape[1] + pad
    Image.fromarray(out).save(path)
    return path
