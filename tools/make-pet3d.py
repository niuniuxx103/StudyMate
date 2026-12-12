#!/usr/bin/env python3
"""角色图 → 抠像 / 调色 / 伪 3D 桌面宠物资源管线。

特点：
- 只做确定性的像素运算（颜色分类、alpha 解混、色调映射、阴影合成），
  不做生成式重绘，不改原画五官与线条走向。
- 背景自动取边框主色；本体取最大实色连通域；装饰按「暖色 / 高饱和冷色 /
  白色点阵 / 白色柔光」拆成独立图层。
- 换角色只需要改 JSON 里的少量阈值，见 tools/pet3d-frog.json。

用法：
  python tools/make-pet3d.py --config tools/pet3d-frog.json
  python tools/make-pet3d.py --config tools/pet3d-frog.json --out work/verify/pet3d

依赖：Pillow、numpy、scipy。
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as ndi

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DEFAULT_CONFIG = {
    "source": "apps/desktop/resources/brand/frog-source.jpg",
    "out": "work/verify/pet3d",
    "master_size": 1024,
    "sizes": [16, 24, 32, 48, 64, 128, 256],
    "app_out": "",
    "app_strength": "medium",
    "app_size": 360,
    "bg": "auto",
    "bg_sample_border": 10,
    "solid_threshold": 0.235,
    "body_min_area": 0.03,
    "body_seed": [0.5, 0.5],
    "edge_band": 4,
    "decor_threshold": 0.035,
    "white_min_alpha": 0.18,
    "warm_rb": 0.2,
    "glow_sigma": 14,
    "glow_gain": 0.9,
    "dots_radius": 14,
    "decor_min_area": 60,
    "shrink_px": 1.0,
    "feather_px": 0.7,
    "exclude_rects": [],
    "auto_threshold": False,
    "halo_carve": False,
    "halo_chroma": 0.07,
    "halo_lum": 0.86,
    "skin_id": "",
    "skin_name": "",
    "fit_canvas": None,
    "fit_pad": 0.02,
    "thumb_size": 160,
    "strengths": {
        "medium": {
            "label": "中",
            "saturate": 1.24,
            "vibrance": 0.7,
            "lift": 0.022,
            "contrast": 1.05,
            "inner_shadow": 0.17,
            "inner_offset": 3.0,
            "inner_blur": 4.0,
            "rim": 0.45,
            "rim_width": 1.2,
            "extrude": 1.3,
            "contact": 0.18,
            "glow_gain": 1.05,
        }
    },
}


# --------------------------------------------------------------------------- #
# 基础工具
# --------------------------------------------------------------------------- #
def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def deep_merge(base: dict, extra: dict) -> dict:
    out = dict(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(path: str | None) -> dict:
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if path:
        with open(path, "r", encoding="utf-8") as f:
            cfg = deep_merge(cfg, json.load(f))
    return cfg


def smoothstep(x, edge0, edge1):
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0, 1)
    return t * t * (3 - 2 * t)


def shift2(a, dy, dx, order=1):
    return ndi.shift(a, (dy, dx), order=order, mode="constant", cval=0.0)


def to_u8(rgb):
    return np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8)


def rgba_image(rgb, alpha):
    arr = np.concatenate([to_u8(rgb), (np.clip(alpha, 0, 1) * 255).astype(np.uint8)[..., None]], 2)
    return Image.fromarray(arr, "RGBA")


def estimate_bg(rgb, border):
    h, w, _ = rgb.shape
    strips = [
        rgb[:border, :, :].reshape(-1, 3),
        rgb[-border:, :, :].reshape(-1, 3),
        rgb[:, :border, :].reshape(-1, 3),
        rgb[:, -border:, :].reshape(-1, 3),
    ]
    return np.median(np.concatenate(strips, 0), axis=0)


def white_alpha(rgb, bg):
    """像素朝白色混合了多少：0=纯底色，1=纯白。"""
    den = 1.0 - bg
    num = rgb - bg
    valid = den > 0.05
    t = np.where(valid, num / np.maximum(den, 1e-6), 0.0)
    wsum = (valid * den).sum(-1)
    return np.clip((t * valid * den).sum(-1) / np.maximum(wsum, 1e-6), 0, 1)


def unmix_opaque(rgb, bg, mask, erode=2, band=3):
    """把与底色混合的抗锯齿边还原成「不透明颜色 + alpha」。

    取最近的核心像素作前景色估计，把观测色投影到 (bg -> F) 上得到 alpha，
    再反解出未与底色混合的颜色，从源头去掉绿边/底色溢出。
    """
    mask = mask.astype(bool)
    if not mask.any():
        z = np.zeros(mask.shape, np.float32)
        return np.zeros_like(rgb), z
    core = ndi.binary_erosion(mask, iterations=erode)
    if not core.any():
        core = mask
    idx = ndi.distance_transform_edt(~core, return_indices=True)[1]
    fg = rgb[idx[0], idx[1]]
    v = fg - bg
    den = (v * v).sum(-1)
    proj = ((rgb - bg) * v).sum(-1) / np.maximum(den, 1e-6)
    a = np.clip(proj, 0, 1)
    color = (rgb - (1 - a)[..., None] * bg) / np.maximum(a[..., None], 1e-4)

    region = ndi.binary_dilation(mask, iterations=band)
    a = np.where(region, a, 0.0)
    a = np.where(core, 1.0, a)
    color = np.where(core[..., None], rgb, color)
    return np.clip(color, 0, 1), a.astype(np.float32)


# --------------------------------------------------------------------------- #
# 抠像
# --------------------------------------------------------------------------- #
def exclude_mask(shape, rects):
    """归一化矩形（x0,y0,x1,y1）转成布尔掩码；用于排除水印等固定区域。"""
    h, w = shape
    m = np.zeros((h, w), bool)
    for r in rects or []:
        x0 = int(round(r[0] * w))
        y0 = int(round(r[1] * h))
        x1 = int(round(r[2] * w))
        y1 = int(round(r[3] * h))
        m[max(0, y0) : min(h, y1), max(0, x0) : min(w, x1)] = True
    return m


def auto_solid_threshold(rgb, bg, cfg):
    """按「最大连通域占比」自动挑前景阈值：不同底色的角色图不用逐张手调。"""
    diff = np.abs(rgb - bg).max(-1)
    total = diff.size
    seed_y = int(cfg["body_seed"][1] * rgb.shape[0])
    seed_x = int(cfg["body_seed"][0] * rgb.shape[1])
    for t in (0.30, 0.26, 0.235, 0.21, 0.19, 0.17, 0.15, 0.13, 0.11, 0.09):
        solid = ndi.binary_fill_holes(ndi.binary_closing(diff > t, iterations=2))
        lbl, n = ndi.label(solid)
        if not n:
            continue
        sizes = ndi.sum(solid, lbl, range(1, n + 1))
        label = lbl[seed_y, seed_x]
        area = float(sizes[label - 1]) if label else float(sizes.max())
        ratio = area / total
        if cfg["body_min_area"] <= ratio <= 0.60:
            print(f"  自动阈值 {t:.3f}（本体占比 {ratio:.1%}）")
            return t
    return cfg["solid_threshold"]


def flood_bg(diff, cfg):
    """从四边泛洪标记背景：只认与画布边缘连通的低差异区域。"""
    fixed = float(cfg.get("flood_tol") or 0)
    candidates = [fixed] if fixed > 0 else [0.03, 0.04, 0.05, 0.06, 0.08, 0.10, 0.12, 0.16]
    fallback = None
    for t in candidates:
        bgish = diff <= t
        lbl, n = ndi.label(bgish)
        if not n:
            continue
        border = set(lbl[0, :].tolist()) | set(lbl[-1, :].tolist())
        border |= set(lbl[:, 0].tolist()) | set(lbl[:, -1].tolist())
        border.discard(0)
        if not border:
            continue
        bgm = np.isin(lbl, list(border))
        ratio = float(bgm.mean())
        fallback = bgm
        if 0.15 <= ratio <= 0.85:
            print(f"  泛洪底色容差 {t:.2f}（背景占比 {ratio:.1%}）")
            return bgm
    return fallback if fallback is not None else np.zeros_like(diff, bool)


def build_masks(rgb, cfg):
    bg = np.array(cfg["bg_value"], np.float32)
    diff = np.abs(rgb - bg).max(-1)  # 0..1
    skip = exclude_mask(diff.shape, cfg.get("exclude_rects"))
    diff[skip] = 0.0

    solid = diff > cfg["solid_threshold"]
    solid = ndi.binary_closing(solid, iterations=2)
    solid = ndi.binary_fill_holes(solid)
    lbl, n = ndi.label(solid)
    if n == 0:
        raise SystemExit("没有检测到前景，请调低 solid_threshold 或检查 bg")
    sizes = ndi.sum(solid, lbl, range(1, n + 1))
    order = np.argsort(-sizes)
    total = rgb.shape[0] * rgb.shape[1]
    seed_y = int(cfg["body_seed"][1] * rgb.shape[0])
    seed_x = int(cfg["body_seed"][0] * rgb.shape[1])
    body_label = lbl[seed_y, seed_x]
    if body_label == 0 or sizes[body_label - 1] < cfg["body_min_area"] * total:
        body_label = int(order[0] + 1)
    body = lbl == body_label
    body = ndi.binary_fill_holes(ndi.binary_closing(body, iterations=2))
    print(f"  本体连通域 {int(sizes[body_label - 1])} px / {total} ({sizes[body_label - 1] / total:.1%})")

    body_a = np.zeros_like(diff, np.float32)
    body_rgb = rgb.copy()
    bgm = np.zeros_like(diff, bool)
    if cfg.get("matte_mode") == "flood":
        # 从画布四边泛洪取背景：内部与底色相近的区域（纸面、白衣服）不会被误判成透明，
        # 适合底色与角色局部同色系的图，避免「人还在但透出背景网点」的鬼影。
        bgm = flood_bg(diff, cfg)
        bgm |= skip
        fg_all = ndi.binary_fill_holes(~bgm)
        fg_all = ndi.binary_opening(fg_all, iterations=1)
        lbl2, n2 = ndi.label(fg_all)
        sizes2 = ndi.sum(fg_all, lbl2, range(1, n2 + 1))
        seed_label = lbl2[seed_y, seed_x]
        if seed_label == 0 or sizes2[seed_label - 1] < cfg["body_min_area"] * total:
            seed_label = int(np.argmax(sizes2) + 1)
        body = lbl2 == seed_label
        body = ndi.binary_fill_holes(ndi.binary_closing(body, iterations=2))
        if cfg.get("halo_carve"):
            # 柔光底纹（白/奶油色光晕）与本体同属非背景区，会被泛洪整体并成实心块，
            # 造成「白饼 + 深色挤出环」。这里只剥离与本体边界连通、低饱和且高亮度的像素，
            # 让它们回到 glow / dots 层，纸张等有色装饰不受影响。
            chroma = rgb.max(-1) - rgb.min(-1)
            lum_ = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
            pale = body & (chroma < cfg["halo_chroma"]) & (lum_ > cfg["halo_lum"])
            edge_ = body & ~ndi.binary_erosion(body, iterations=1)
            halo = ndi.binary_propagation(pale & edge_, mask=pale)
            if halo.any():
                body = ndi.binary_fill_holes(body & ~halo)
                print(f"  剥离柔光底纹 {int(halo.sum())} px")
        color, _ = unmix_opaque(rgb, bg, body, erode=2, band=cfg["edge_band"])
        band = ndi.binary_dilation(body, iterations=2) & ~ndi.binary_erosion(body, iterations=2) & body
        body_rgb = np.where(band[..., None], color, rgb)
        body_a = np.clip((ndi.gaussian_filter(body.astype(np.float32), 1.4) - 0.28) / 0.44, 0, 1)
        print(f"  泛洪抠像 本体 {int(body.sum())} px / {total} ({body.sum() / total:.1%})")
    else:
        color, a = unmix_opaque(rgb, bg, body, erode=3, band=cfg["edge_band"])
        body_a = a
        body_rgb = np.where((body_a > 0.02)[..., None], color, rgb)

    # ---- 装饰 ----
    body_zone = ndi.binary_dilation(body, iterations=2) | skip
    fg = (diff > cfg["decor_threshold"]) & ~body_zone & ~bgm
    # 去掉 JPEG 噪点底噪，但不做二值截断，柔光外缘才不会有锯齿状硬边
    aw = np.clip(white_alpha(rgb, bg) - cfg.get("white_floor", 0.03), 0, 1) * (~body_zone) * (~bgm)

    # 白色柔光：低频；白色点阵：用形态学顶帽把比结构元小的亮点单独拿出来
    size = int(cfg["dots_radius"]) * 2 + 1
    base = ndi.grey_opening(aw, size=(size, size))
    dots_a = np.clip(aw - base, 0, 1)
    dots_a = np.where(dots_a > 0.05, dots_a, 0)
    dots_a = np.clip(ndi.gaussian_filter(dots_a, 0.6) * 1.5, 0, 0.62)
    glow_a = ndi.gaussian_filter(aw * (1 - dots_a), cfg["glow_sigma"])
    glow_a = ndi.gaussian_filter(glow_a, cfg.get("glow_blur2", 0)) * cfg["glow_gain"]
    glow_a = np.clip(glow_a * (~body_zone), 0, 1)

    warm = ((rgb[..., 0] - rgb[..., 2]) > cfg["warm_rb"]) & (rgb[..., 0] > 0.55)
    solid_decor = fg & (warm | ((diff > 0.18) & (aw < cfg["white_min_alpha"])))
    solid_decor = ndi.binary_closing(solid_decor, iterations=1)
    lbl2, n2 = ndi.label(solid_decor)
    stars_mask = np.zeros_like(solid_decor)
    strokes_mask = np.zeros_like(solid_decor)
    star_count = dot_count = 0
    for i in range(1, n2 + 1):
        comp = lbl2 == i
        if comp.sum() < cfg["decor_min_area"]:
            continue
        warm_ratio = float((comp & warm).sum()) / max(int(comp.sum()), 1)
        if warm_ratio > 0.12:
            stars_mask |= comp
            star_count += 1
        else:
            if float((comp & (aw > 0.3)).sum()) / max(int(comp.sum()), 1) > 0.5:
                dot_count += 1
                continue
            strokes_mask |= comp
    print(f"  装饰：星星 {star_count} 组 / 弧线 {int(strokes_mask.sum())} px / 点阵 {int((dots_a > 0.1).sum())} px")

    star_rgb, star_a = unmix_opaque(rgb, bg, stars_mask, erode=1, band=3)
    stroke_rgb, stroke_a = unmix_opaque(rgb, bg, strokes_mask, erode=1, band=3)

    dots_rgb = np.full_like(rgb, np.array([0.8, 0.98, 0.88], np.float32))
    glow_rgb = np.full_like(rgb, np.array([0.91, 1.0, 0.96], np.float32))

    # 眼镜高光层：红框内上左边缘的一条窄带，便于做微视差
    red = (rgb[..., 0] - rgb[..., 1] > 0.18) & (rgb[..., 0] - rgb[..., 2] > 0.1) & (body_a > 0.5)
    red_core = ndi.binary_erosion(red, iterations=2)
    glint = np.clip(red.astype(np.float32) - shift2(red.astype(np.float32), 3, 3), 0, 1)
    glint = ndi.gaussian_filter(glint, 1.2) * red.astype(np.float32) * 0.55
    glint = np.clip(glint, 0, 1)
    glint_rgb = np.clip(rgb + (1 - rgb) * 0.75, 0, 1)
    glint_rgb = np.where(glint[..., None] > 0.01, glint_rgb, rgb)

    return {
        "bg": bg,
        "body_rgb": body_rgb,
        "body_a": body_a,
        "body_mask": body,
        "glow_rgb": glow_rgb,
        "glow_a": glow_a,
        "dots_rgb": dots_rgb,
        "dots_a": dots_a,
        "stroke_rgb": stroke_rgb,
        "stroke_a": stroke_a,
        "star_rgb": star_rgb,
        "star_a": star_a,
        "glint_rgb": glint_rgb,
        "glint_a": glint,
        "red_mask": red_core,
    }


# --------------------------------------------------------------------------- #
# 调色与伪 3D
# --------------------------------------------------------------------------- #
def grade(rgb, alpha, cfg, protect_dark=True):
    lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    sat = (mx - mn) / np.maximum(mx, 1e-4)
    k = 1 + (cfg["saturate"] - 1) * (1 - sat * cfg["vibrance"])
    out = lum[..., None] + (rgb - lum[..., None]) * k[..., None]
    out = (out - 0.55) * cfg["contrast"] + 0.55
    out = np.clip(out, 0, 1) ** (1 - cfg["lift"] * 2)
    if protect_dark:
        w = smoothstep(lum, 0.10, 0.34)[..., None]
        out = rgb * (1 - w) + out * w
    out = np.where(alpha[..., None] > 0.01, out, rgb)
    return np.clip(out, 0, 1)


def build_shadow(shape, body_mask, unit):
    ys, xs = np.where(body_mask)
    if len(xs) == 0:
        return np.zeros(shape, np.float32)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    cx = (x0 + x1) / 2
    cy = y1 - 0.012 * shape[1]
    rx = (x1 - x0) * 0.42
    ry = max((y1 - y0) * 0.075, 4 * unit)
    yy, xx = np.mgrid[0 : shape[0], 0 : shape[1]]
    m = (((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= 1
    m = ndi.gaussian_filter(m.astype(np.float32), max(1.0, 6.0 * unit))
    return np.clip(m, 0, 1)


def shade_body(rgb, a, cfg, unit, tint):
    ext_dy = cfg["extrude"] * unit
    ext_a = np.clip(shift2(a, ext_dy, 0), 0, 1) * 0.96
    ext_rgb = np.broadcast_to(tint * cfg.get("extrude_tint", 0.7), rgb.shape).copy()

    # 沿轮廓内侧的一圈环境暗部：让整只看起来是鼓起来的，而不是平贴
    dist = ndi.distance_transform_edt(a > 0.5)
    ring = np.exp(-dist / max(1.0, 2.6 * unit)) * a
    ambient = ring * cfg.get("ambient", 0.08)

    # 右下方向内阴影
    off = cfg["inner_offset"] * unit
    gap = np.clip(a - shift2(a, -off, -off), 0, 1)
    gap = ndi.gaussian_filter(gap, max(0.8, cfg["inner_blur"] * unit * 0.5)) * a
    op = np.clip(ambient + gap * cfg["inner_shadow"], 0, 0.6)

    # 从头顶到脚底的纵向明暗，是最直接的体积提示
    ys, xs = np.where(a > 0.5)
    if len(ys):
        y0, y1 = float(ys.min()), float(ys.max())
        yy = np.arange(a.shape[0], dtype=np.float32)[:, None]
        tv = np.clip((yy - y0) / max(y1 - y0, 1.0), 0, 1)
        op = np.clip(op + cfg.get("vertical", 0.06) * smoothstep(tv, 0.3, 1.0), 0, 0.6)

    inner = rgb * (1 - op[..., None]) + tint * op[..., None]

    rw = max(0.7, cfg["rim_width"] * unit)
    rim = np.clip(a - shift2(a, rw, rw), 0, 1)
    rim = ndi.gaussian_filter(rim, max(0.6, rw * 0.7)) * a
    rim_out = inner + (1 - inner) * (rim * cfg["rim"])[..., None]
    return ext_rgb, ext_a, np.clip(rim_out, 0, 1)


# --------------------------------------------------------------------------- #
# 合成
# --------------------------------------------------------------------------- #
def over(dst_rgb, dst_a, src_rgb, src_a):
    out_a = src_a + dst_a * (1 - src_a)
    safe = np.maximum(out_a, 1e-6)[..., None]
    out_rgb = (src_rgb * src_a[..., None] + dst_rgb * dst_a[..., None] * (1 - src_a[..., None])) / safe
    return out_rgb, out_a


def resize_rgba(rgb, a, width, height):
    """预乘 alpha 后缩放，避免边缘出现底色/黑边。"""
    prem = np.clip(rgb * a[..., None], 0, 1)
    arr = np.concatenate([to_u8(prem), (a * 255).astype(np.uint8)[..., None]], 2)
    im = Image.fromarray(arr, "RGBA").resize((width, height), Image.LANCZOS)
    out = np.asarray(im).astype(np.float32) / 255
    oa = out[..., 3]
    orgb = out[..., :3] / np.maximum(oa[..., None], 1e-4)
    return np.clip(orgb, 0, 1), np.clip(oa, 0, 1)


def shrink_feather(alpha, shrink, feather):
    if shrink > 0:
        size = int(round(shrink)) * 2 + 1
        alpha = ndi.minimum_filter(alpha, size=size)
    if feather > 0:
        alpha = ndi.gaussian_filter(alpha, feather)
    return np.clip(alpha, 0, 1)


def compose(rgb_a_list, width, height, body_index=None, cfg=None):
    rgb = np.zeros((height, width, 3), np.float32)
    a = np.zeros((height, width), np.float32)
    for i, (lr, la) in enumerate(rgb_a_list):
        lr2, la2 = resize_rgba(lr, la, width, height)
        if i == body_index:
            la2 = shrink_feather(la2, cfg["shrink_px"], cfg["feather_px"])
        rgb, a = over(rgb, a, lr2, la2)
    return rgb, a


def export_app_layers(layers_master, out_dir, width, cfg, M, mh):
    """把某一档导出成应用可直接堆叠的图层：同一画布、同一尺寸、按顺序命名。"""
    h = int(round(mh * width / M))
    scale = width / 130.0
    os.makedirs(out_dir, exist_ok=True)
    stacked = []
    for name, lr, la in layers_master:
        r2, a2 = resize_rgba(lr, la, width, h)
        if name == "body":
            # 收缩羽化按 130px 的视觉量折算到导出尺寸，接进应用后不再重复处理
            a2 = shrink_feather(a2, cfg["shrink_px"] * scale, cfg["feather_px"] * scale)
        rgba_image(r2, a2).save(os.path.join(out_dir, f"{name}.png"))
        stacked.append((r2, a2))
    preview_rgb = np.zeros((h, width, 3), np.float32)
    preview_a = np.zeros((h, width), np.float32)
    for r2, a2 in stacked:
        preview_rgb, preview_a = over(preview_rgb, preview_a, r2, a2)
    rgba_image(preview_rgb, preview_a).save(os.path.join(out_dir, "preview.png"))
    return [name for name, _, _ in layers_master], h


def crop_layer(rgb, a, box):
    x0, y0, x1, y1 = box
    return rgb[y0 : y1 + 1, x0 : x1 + 1], a[y0 : y1 + 1, x0 : x1 + 1]


def bbox_of(alphas, thr=0.05):
    shape = alphas[0].shape
    union = np.zeros(shape, bool)
    for a in alphas:
        union |= a > thr
    ys, xs = np.where(union)
    if not len(xs):
        return (0, 0, shape[1] - 1, shape[0] - 1)
    return (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))


def paste_canvas(rgb, a, cw, ch, dx, dy):
    out_rgb = np.zeros((ch, cw, 3), np.float32)
    out_a = np.zeros((ch, cw), np.float32)
    h, w = a.shape
    x0, y0 = max(0, dx), max(0, dy)
    x1, y1 = min(cw, dx + w), min(ch, dy + h)
    if x1 > x0 and y1 > y0:
        out_rgb[y0:y1, x0:x1] = rgb[y0 - dy : y1 - dy, x0 - dx : x1 - dx]
        out_a[y0:y1, x0:x1] = a[y0 - dy : y1 - dy, x0 - dx : x1 - dx]
    return out_rgb, out_a


def over_all(pairs):
    rgb = np.zeros_like(pairs[0][0])
    a = np.zeros(pairs[0][1].shape, np.float32)
    for lr, la in pairs:
        rgb, a = over(rgb, a, lr, la)
    return rgb, a


def fit_transform(alphas, canvas, pad):
    """按内容包围盒等比缩放，底部居中放进统一画布：不同构图视觉高度一致。"""
    cw, ch = canvas
    x0, y0, x1, y1 = bbox_of(alphas)
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    scale = min(cw * (1 - 2 * pad) / bw, ch * (1 - 2 * pad) / bh)
    tw, th = max(1, round(bw * scale)), max(1, round(bh * scale))
    return (x0, y0, x1, y1), scale, tw, th


def export_skin(layers, flat, out_dir, cfg, meta):
    """导出应用用的统一画布分层 + 扁平图 + 缩略图 + skin.json。"""
    cw, ch = cfg["fit_canvas"]
    pad = float(cfg["fit_pad"])
    alpha_of = {n: a for n, _, a in layers}
    # 归一化基准用「本体」包围盒：装饰（作业纸/光晕/涂鸦）不参与，避免高装饰图角色被压小
    body_box = bbox_of([alpha_of["body"]], thr=0.5) if "body" in alpha_of else bbox_of([a for n, _, a in layers if n != "shadow"], 0.25)
    content_box = bbox_of([a for n, _, a in layers if n != "shadow"], thr=0.25)
    body_h = body_box[3] - body_box[1] + 1
    content_h = content_box[3] - content_box[1] + 1
    content_w = content_box[2] - content_box[0] + 1
    ratio = float(cfg.get("body_height_ratio", 0.65))
    overflow = float(cfg.get("overflow", 1.06))
    scale = min(
        ratio * ch / body_h,
        overflow * ch * (1 - pad) / content_h,
        overflow * cw * (1 - pad) / content_w,
    )
    tw, th = max(1, round(content_w * scale)), max(1, round(content_h * scale))
    # 裁切范围要把投影一并包进来，否则脚底阴影会被切掉
    crop_box = bbox_of([a for _, _, a in layers])

    # 统一变换：同一 crop_box、同一缩放、同一落点
    cx0, cy0 = crop_box[0], crop_box[1]
    content_h = content_box[3] - content_box[1] + 1
    dest_h = max(1, round((crop_box[3] - crop_box[1] + 1) * scale))
    dest_w = max(1, round((crop_box[2] - crop_box[0] + 1) * scale))
    ox = round((cw - round((content_box[2] - content_box[0] + 1) * scale)) / 2) - round((content_box[0] - cx0) * scale)
    oy = ch - dest_h - max(1, round(pad * ch * 0.5))
    oy = max(0, oy)
    ox = max(0, min(ox, cw - dest_w))

    sdir = os.path.join(out_dir, "layers", "medium")
    os.makedirs(sdir, exist_ok=True)
    fitted = []
    for name, rgb, a in layers:
        cr, ca = crop_layer(rgb, a, crop_box)
        rr, ra = resize_rgba(cr, ca, dest_w, dest_h)
        wr, wa = paste_canvas(rr, ra, cw, ch, ox, oy)
        rgba_image(wr, wa).save(os.path.join(sdir, f"{name}.png"))
        fitted.append((name, wr, wa))

    pr, pa = over_all([(r, a) for _, r, a in fitted])
    rgba_image(pr, pa).save(os.path.join(out_dir, "preview.png"))

    fr, fa = crop_layer(flat[0], flat[1], crop_box)
    fr, fa = resize_rgba(fr, fa, dest_w, dest_h)
    flat_rgb, flat_a = paste_canvas(fr, fa, cw, ch, ox, oy)
    rgba_image(flat_rgb, flat_a).save(os.path.join(out_dir, "flat.png"))

    # 缩略图：透明底、正方形，供设置页网格直接用
    ts = int(cfg["thumb_size"])
    tw_, th_ = ts, round(ch * ts / cw)
    th_rgb, th_a = resize_rgba(pr, pa, tw_, th_)
    thumb = np.zeros((ts, ts, 3), np.float32)
    thumb_a = np.zeros((ts, ts), np.float32)
    ty = max(0, (ts - th_) // 2)
    thumb[ty : ty + th_, :, :] = th_rgb[: ts - ty]
    thumb_a[ty : ty + th_, :] = th_a[: ts - ty]
    rgba_image(thumb, thumb_a).save(os.path.join(out_dir, "thumb.png"))

    meta = dict(meta)
    meta["contentBBox"] = {"x": content_box[0], "y": content_box[1],
                           "w": content_box[2] - content_box[0] + 1,
                           "h": content_h}
    meta["contentBBoxNorm"] = [round(content_box[0] / meta["masterSize"][0], 4),
                               round(content_box[1] / meta["masterSize"][1], 4),
                               round((content_box[2] + 1) / meta["masterSize"][0], 4),
                               round((content_box[3] + 1) / meta["masterSize"][1], 4)]
    meta["scaleBasis"] = {
        "canvas": [cw, ch],
        "contentPx": [tw, th],
        "fitScale": round(scale, 4),
        "collapsedCss": 130,
        "visualRatio": round(th / ch, 4),
    }
    meta["layers"] = [n for n, _, _ in fitted]
    with open(os.path.join(out_dir, "skin.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print(f"  皮肤导出 → {os.path.relpath(out_dir, ROOT)} 画布 {cw}x{ch} 内容 {tw}x{th} bbox {crop_box}")
    return meta


def write_ico(images, path):
    payload = []
    for size, im in images:
        buf = io.BytesIO()
        im.save(buf, "PNG")
        payload.append((size, buf.getvalue()))
    header = struct.pack("<HHH", 0, 1, len(payload))
    offset = 6 + 16 * len(payload)
    entries = b""
    data = b""
    for size, blob in payload:
        dim = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
        data += blob
    with open(path, "wb") as f:
        f.write(header + entries + data)


def load_font(size, bold=False):
    names = ["msyhbd.ttc", "msyh.ttc", "simhei.ttf", "simsun.ttc"] if bold else ["msyh.ttc", "simhei.ttf", "simsun.ttc"]
    for n in names:
        p = os.path.join("C:\\Windows\\Fonts", n)
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
    return ImageFont.load_default()


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default="tools/pet3d-frog.json")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    cfg = load_config(os.path.join(ROOT, args.config) if not os.path.isabs(args.config) else args.config)
    if args.out:
        cfg["out"] = args.out
    src = os.path.join(ROOT, cfg["source"])
    out_dir = os.path.join(ROOT, cfg["out"])
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(os.path.join(out_dir, "layers"), exist_ok=True)
    os.makedirs(os.path.join(out_dir, "_debug"), exist_ok=True)

    print(f"源图 {src}")
    digest = sha256(src)
    im = Image.open(src).convert("RGB")
    rgb = np.asarray(im).astype(np.float32) / 255
    h, w, _ = rgb.shape
    print(f"尺寸 {w}x{h}  sha256 {digest}")

    border = int(cfg["bg_sample_border"])
    if cfg["bg"] == "auto":
        bg = estimate_bg(rgb, border)
    else:
        bg = np.array([int(cfg["bg"][i : i + 2], 16) / 255 for i in (1, 3, 5)], np.float32)
    cfg["bg_value"] = bg.tolist()
    print("底色", "#%02X%02X%02X" % tuple(int(v * 255 + 0.5) for v in bg))

    if cfg.get("auto_threshold"):
        cfg["solid_threshold"] = auto_solid_threshold(rgb, bg, cfg)

    m = build_masks(rgb, cfg)

    # 主尺寸缩放
    M = int(cfg["master_size"])
    mh = int(round(h * M / w))
    unit = M / 120.0

    body_rgb, body_a = resize_rgba(m["body_rgb"], m["body_a"], M, mh)
    glow_rgb, glow_a = resize_rgba(m["glow_rgb"], m["glow_a"], M, mh)
    dots_rgb, dots_a = resize_rgba(m["dots_rgb"], m["dots_a"], M, mh)
    stroke_rgb, stroke_a = resize_rgba(m["stroke_rgb"], m["stroke_a"], M, mh)
    star_rgb, star_a = resize_rgba(m["star_rgb"], m["star_a"], M, mh)
    glint_rgb, glint_a = resize_rgba(m["glint_rgb"], m["glint_a"], M, mh)

    body_mask_m = ndi.binary_erosion(body_a > 0.35, iterations=1)
    shadow_a = build_shadow((mh, M), body_mask_m, unit)

    # 阴影颜色（描边处的中位色）作为体积阴影色
    lum = body_rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    dark = (lum < 0.34) & (body_a > 0.5) & (body_rgb[..., 1] >= body_rgb[..., 0])
    if not dark.any():
        dark = (lum < 0.34) & (body_a > 0.5)
    tint = np.median(body_rgb[dark], axis=0) if dark.any() else np.array([0.18, 0.3, 0.18], np.float32)
    tint = np.clip(tint * 0.8, 0, 1)
    print("体积阴影色", "#%02X%02X%02X" % tuple(int(v * 255 + 0.5) for v in tint))

    bg_hex = "#%02X%02X%02X" % tuple(int(v * 255 + 0.5) for v in bg)
    manifest = {
        "source": os.path.relpath(src, ROOT),
        "sha256": digest,
        "source_size": [w, h],
        "bg": bg_hex,
        "master": [M, mh],
        "strengths": {},
        "layers": ["shadow", "glow", "dots", "strokes", "stars", "extrude", "body", "glint"],
        "order": ["shadow", "glow", "dots", "strokes", "stars", "extrude", "body", "glint"],
        "params": {
            k: cfg[k]
            for k in (
                "solid_threshold",
                "decor_threshold",
                "glow_sigma",
                "dots_radius",
                "shrink_px",
                "feather_px",
            )
        },
        "animation": {
            "breath": {
                "scale": [1.0, 1.006],
                "translateY": [0, -0.5],
                "duration_ms": 3200,
                "easing": "ease-in-out",
                "origin": "50% 78%",
            },
            "parallax": {
                "glow": 0.35,
                "dots": 0.8,
                "strokes": 0.8,
                "stars": 1.0,
                "body": 0.45,
                "glint": 1.5,
                "max_px": 2.4,
                "smoothing_ms": 140,
            },
        },
    }

    sheet_items = [("flat", "原扁平贴纸")]
    ico_images = []
    app_export = None
    order = [k for k in cfg.get("strength_order", []) if k in cfg["strengths"]]
    order = order or list(cfg["strengths"])
    ico_key = "medium" if "medium" in order else order[0]
    slug = cfg.get("skin_id") or "frog"
    skin_export = None

    for key in order:
        sc = cfg["strengths"][key]
        label = sc.get("label", key)
        sdir = os.path.join(out_dir, "layers", key)
        os.makedirs(sdir, exist_ok=True)

        graded = grade(body_rgb, body_a, sc)
        ext_rgb, ext_a, shaded = shade_body(graded, body_a, sc, unit, tint)
        glint_rgb2 = grade(glint_rgb, glint_a, sc, protect_dark=False)
        star_rgb2 = grade(star_rgb, star_a, sc, protect_dark=False)
        glow_a2 = np.clip(glow_a * sc["glow_gain"], 0, 1)

        layers_master = [
            ("shadow", np.zeros_like(shaded), shadow_a * sc["contact"]),
            ("glow", glow_rgb, glow_a2),
            ("dots", dots_rgb, dots_a),
            ("strokes", stroke_rgb, stroke_a),
            ("stars", star_rgb2, star_a),
            ("extrude", ext_rgb, ext_a),
            ("body", shaded, body_a),
            ("glint", glint_rgb2, glint_a),
        ]
        for name, lr, la in layers_master:
            rgba_image(lr, la).save(os.path.join(sdir, f"{name}.png"))

        if cfg.get("app_out") and key == cfg.get("app_strength", key):
            app_dir = os.path.join(ROOT, cfg["app_out"])
            app_layers, app_h = export_app_layers(
                layers_master, app_dir, int(cfg["app_size"]), cfg, M, mh
            )
            app_export = {
                "dir": os.path.relpath(app_dir, ROOT),
                "width": int(cfg["app_size"]),
                "height": app_h,
                "strength": key,
                "layers": app_layers,
            }
            print(f"  应用资源 → {app_export['dir']} ({app_export['width']}x{app_h}, {key})")

        if cfg.get("fit_canvas") and key == cfg.get("app_strength", key):
            flat_master = over_all([
                (glow_rgb, glow_a2),
                (dots_rgb, dots_a),
                (stroke_rgb, stroke_a),
                (star_rgb2, star_a),
                (body_rgb, body_a),
                (glint_rgb2, glint_a),
            ])
            solid_body = shaded[body_a > 0.85]
            primary = np.median(solid_body, axis=0) if len(solid_body) else np.array([0.6, 0.8, 0.6], np.float32)
            skin_meta = {
                "id": cfg["skin_id"] or os.path.basename(out_dir),
                "name": cfg["skin_name"] or cfg["skin_id"] or os.path.basename(out_dir),
                "source": os.path.relpath(src, ROOT).replace("\\", "/"),
                "sha256": digest,
                "sourceSize": [w, h],
                "masterSize": [M, mh],
                "bg": bg_hex,
                "primary": "#%02X%02X%02X" % tuple(int(v * 255 + 0.5) for v in primary),
                "strength": key,
                "params": {
                    "bg": cfg["bg"],
                    "solid_threshold": round(float(cfg["solid_threshold"]), 3),
                    "decor_threshold": cfg["decor_threshold"],
                    "glow_sigma": cfg["glow_sigma"],
                    "dots_radius": cfg["dots_radius"],
                    "exclude_rects": cfg.get("exclude_rects", []),
                },
            }
            export_skin(layers_master, flat_master, out_dir, cfg, skin_meta)
            skin_export = os.path.relpath(out_dir, ROOT).replace("\\", "/")

        # 透明单张（不含投影）
        visual = [(glow_rgb, glow_a2), (dots_rgb, dots_a), (stroke_rgb, stroke_a),
                  (star_rgb2, star_a), (ext_rgb, ext_a), (shaded, body_a), (glint_rgb2, glint_a)]
        flat_rgb, flat_a = compose(visual, M, mh, body_index=4, cfg=cfg)
        rgba_image(flat_rgb, flat_a).save(os.path.join(sdir, "master-transparent.png"))

        # 多尺寸透明 PNG
        for s in cfg["sizes"]:
            sh = int(round(mh * s / M))
            cr, ca = compose(visual, s, sh, body_index=4, cfg=cfg)
            img = rgba_image(cr, ca)
            img.save(os.path.join(sdir, f"transparent-{s}.png"))
            if s <= 256 and key == ico_key:
                ico_images.append((s, pad_square(img)))

        # 120 / 240 透明样张 + 桌面合成图
        for s in (120, 240):
            sh = int(round(mh * s / M))
            cr, ca = compose(visual, s, sh, body_index=4, cfg=cfg)
            rgba_image(cr, ca).save(os.path.join(out_dir, f"{slug}-pseudo3d-{key}-{s}.png"))

            shr, sha = resize_rgba(np.zeros_like(shaded), shadow_a * sc["contact"], s, sh)
            desk_rgb = np.zeros((sh, s, 3), np.float32)
            desk_a = np.zeros((sh, s), np.float32)
            desk_rgb, desk_a = over(desk_rgb, desk_a, shr, sha)
            desk_rgb, desk_a = over(desk_rgb, desk_a, cr, ca)
            rgba_image(desk_rgb, desk_a).save(os.path.join(out_dir, f"desk-{key}-{s}.png"))

            if s == 120:
                sheet_items.append((key, label))

        manifest["strengths"][key] = {
            "label": label,
            "params": sc,
            "files": {
                "transparent_120": f"{slug}-pseudo3d-{key}-120.png",
                "transparent_240": f"{slug}-pseudo3d-{key}-240.png",
                "layers": f"layers/{key}/",
            },
        }

    if ico_images:
        write_ico(sorted(ico_images), os.path.join(out_dir, f"{slug}-pseudo3d.ico"))

    # 120 / 2x 样张对比图
    make_sheets(out_dir, sheet_items)

    # 抠像检查：深/浅分屏 2x
    med = next(iter(cfg["strengths"]))
    med_rgb = np.asarray(Image.open(os.path.join(out_dir, f"{slug}-pseudo3d-{med}-240.png")).convert("RGBA")).astype(np.float32) / 255
    chk = np.concatenate([
        np.tile(np.array([0.14, 0.16, 0.17], np.float32), (med_rgb.shape[0], med_rgb.shape[1] // 2, 1)),
        np.ones((med_rgb.shape[0], med_rgb.shape[1] - med_rgb.shape[1] // 2, 3), np.float32),
    ], axis=1)
    cr, ca = med_rgb[..., :3], med_rgb[..., 3]
    chk = chk * (1 - ca[..., None]) + cr * ca[..., None]
    Image.fromarray(to_u8(chk)).save(os.path.join(out_dir, f"cutout-check-{med}-240.png"))

    # 调试：本体蒙版 / 装饰拆分
    dbg = np.zeros((mh, M, 3), np.float32)
    dbg[...] = 0
    dbg[..., 0] = body_a
    Image.fromarray(to_u8(dbg)).save(os.path.join(out_dir, "_debug", "body-alpha.png"))
    deco = np.ones((mh, M, 3), np.float32) * np.array([0.49, 0.55, 0.52], np.float32)
    for lr, la in ((glow_rgb, glow_a), (dots_rgb, dots_a), (stroke_rgb, stroke_a), (star_rgb, star_a)):
        deco = deco * (1 - la[..., None]) + lr * la[..., None]
    Image.fromarray(to_u8(deco)).save(os.path.join(out_dir, "_debug", "decor-flat.png"))

    if app_export:
        manifest["app"] = app_export

    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    # 动画参数说明（给接入端直接用）
    with open(os.path.join(out_dir, "README.md"), "w", encoding="utf-8") as f:
        f.write(render_readme(cfg, manifest, bg_hex))

    print("完成 →", out_dir)


def pad_square(img):
    w, h = img.size
    if w == h:
        return img
    side = max(w, h)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - w) // 2, (side - h) // 2), img)
    return canvas


def make_sheets(out_dir, items):
    if not items:
        return
    pad = 16
    card_w, card_h = 168, 208
    n = len(items)
    sheet_w = pad * 2 + card_w * n + 10 * (n - 1)
    sheet_h = 70 + card_h + pad
    bg_rgb = (244, 247, 245)

    for scale in (1, 2):
        f_title = load_font(15 * scale, True)
        f_sub = load_font(11 * scale)
        f_label = load_font(13 * scale, True)
        canvas = Image.new("RGB", (sheet_w * scale, sheet_h * scale), bg_rgb)
        d = ImageDraw.Draw(canvas)
        d.text((pad * scale, 16 * scale), "桌宠 120px · 抠像 + 高饱和 + 伪 3D", font=f_title, fill=(38, 48, 44))
        d.text((pad * scale, 42 * scale), "同一背景、同一 120px 尺寸；左起为原扁平贴纸与轻 / 中 / 强", font=f_sub, fill=(112, 126, 120))

        flat = Image.open(os.path.join(ROOT, "apps/desktop/resources/brand/frog-256.png")).convert("RGBA")
        flat = flat.resize((120 * scale, 120 * scale), Image.LANCZOS)

        for idx, (key, label) in enumerate(items):
            x = pad * scale + idx * (card_w + 10) * scale
            card = Image.new("RGB", (card_w * scale, card_h * scale), (255, 255, 255))
            if idx == 0:
                pet = flat
            else:
                pet = Image.open(
                    os.path.join(out_dir, f"desk-{key}-{120 * scale}.png")
                ).convert("RGBA")
            px = (card_w * scale - pet.width) // 2
            py = 22 * scale
            card.paste(pet, (px, py), pet if pet.mode == "RGBA" else None)
            cd = ImageDraw.Draw(card)
            cd.text((card_w * scale // 2, (card_h - 30) * scale), label, font=f_label,
                    fill=(45, 58, 52), anchor="mm")
            canvas.paste(card, (x, 62 * scale))
            cd2 = ImageDraw.Draw(canvas)
            cd2.rounded_rectangle(
                [x, 62 * scale, x + card_w * scale - 1, 62 * scale + card_h * scale - 1],
                radius=12 * scale, outline=(226, 234, 229), width=max(1, scale),
            )
        name = "compare-120.png" if scale == 1 else "compare-120@2x.png"
        canvas.save(os.path.join(out_dir, name))
        print("样张 →", name)


def render_readme(cfg, manifest, bg_hex):
    an = manifest["animation"]
    app = manifest.get("app")
    app_section = (
        f"`{app['dir']}` 下是 {app['width']}×{app['height']} 的同画布分层 PNG（{app['strength']} 档），"
        f"按 order 逐层堆叠即可；`preview.png` 是合成预览，body 层已预做收缩羽化 "
        f"（{cfg['shrink_px']}px / {cfg['feather_px']}px 折算到导出尺寸）。"
        if app
        else "本次未配置 `app_out`，只输出样张与 layers/。"
    )
    return f"""# 伪 3D 桌宠资源说明

由 `tools/make-pet3d.py` 生成，源图 `{manifest['source']}`，SHA256 `{manifest['sha256']}`。
底色 `{bg_hex}`；抠像只做确定性解混（去色溢出 + 收缩 1px + 羽化），没有生成式补图。

## 图层（从后到前）

| 图层 | 内容 | 视差深度 | 用途 |
| --- | --- | --- | --- |
| shadow | 接触投影 | 0 | 压在桌面上的阴影，单独一层方便随窗口移动 |
| glow | 白色柔光 | {an['parallax']['glow']} | 低频，呼吸时轻微放大 |
| dots | 白色点阵 | {an['parallax']['dots']} | 可作为粒子层漂浮 |
| strokes | 薄荷绿弧线/短线 | {an['parallax']['strokes']} | 与点阵反向轻微漂移 |
| stars | 黄芯绿边星星 | {an['parallax']['stars']} | 独立漂浮/闪烁 |
| extrude | 本体底部厚度挤出 | 0.35 | 制造离开桌面的厚度，随本体轻微位移 |
| body | 本体（含内阴影、轮廓光、体积投影） | {an['parallax']['body']} | 主体 |
| glint | 眼镜红框上左高光 | {an['parallax']['glint']} | 微视差，制造镜片厚度 |

## 应用资源

{app_section}

## 动画参数

- 呼吸：`scale {an['breath']['scale'][0]} → {an['breath']['scale'][1]}`，`translateY {an['breath']['translateY'][1]}px`，
  `{an['breath']['duration_ms']}ms ease-in-out` 无限循环，`transform-origin: {an['breath']['origin']}`。
- 鼠标视差：以宠物中心为原点，归一化鼠标位移 `nx, ny ∈ [-1,1]`，
  `translate = -nx * 2.4px * depth`（背景层反向），本体与眼镜高光取正深度。
  上限 {an['parallax']['max_px']}px，平滑 {an['parallax']['smoothing_ms']}ms，避免抖动。
- `prefers-reduced-motion` 下关闭呼吸与视差。

## 换角色步骤

1. 把新图放到 `apps/desktop/resources/brand/`，复制 `tools/pet3d-frog.json` 改为新配置。
2. 必调参数：`source`、`bg`（`auto` 或显式 `#RRGGBB`）、`body_seed`（角色本体中心）、
   `solid_threshold`（前景/底色分离）、`body_min_area`（排除装饰大色块）、
   `decor_threshold`、`white_floor`（白噪底）、`glow_sigma` / `glow_blur2`（柔光尺度）、
   `dots_radius`（点阵结构元半径）。
3. 跑脚本，先看 `_debug/body-alpha.png` 与 `_debug/decor-flat.png`：
   - 本体蒙版有缺口 → 调小 `solid_threshold` 或移动 `body_seed`；
   - 装饰被吃进本体 → 调大 `body_min_area` / `solid_threshold`；
   - 点阵被当成柔光 → 调大 `dots_radius` 或 `white_min_alpha`。
4. 看 `cutout-check-*.png`（深/浅分屏）确认没有底色边；有边则调大 `shrink_px`。
5. 看 `compare-120*.png` 挑强度；五官/线条被调色影响时降低 `protect_dark` 权重
   （`grade()` 内 `smoothstep(lum, 0.10, 0.34)`）。
6. 人工确认：装饰是否齐全、眼镜/五官是否变形、缩到 32px 是否还认得出、透明底是否有白边。
"""


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"生成失败：{exc}", file=sys.stderr)
        raise
