# -*- coding: utf-8 -*-
"""同砚视频模板 v1：唯一参数源（画幅 / 栅格 / 安全区 / 字阶 / 色板 / 边距 / 投影）

规格来源：docs/视频优化方案-流程片与宣传片-v1.md
  §2.2 §2.3  流程片 1920x1080
  §3.2 §3.3  宣传片 1080x1920

所有静态卡、后续逐帧渲染、字幕层只从这里取参数，不在单卡里改数值。
后续工序 import：

    import sys
    sys.path.insert(0, r"D:\\伴学\\tools\\video-pipeline\\02-film")
    import template as T
    img, meta = T.compose(T.SPEC_PROMO, my_painter)

字体：NotoSansSC-VF / NotoSerifSC-VF，字重只用 wght 轴（set_variation_by_axes），
不合成假粗体。
"""
from __future__ import annotations

import math
import os
from dataclasses import asdict, dataclass
from functools import lru_cache
from typing import Callable, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_SANS = r"C:/Windows/Fonts/NotoSansSC-VF.ttf"
FONT_SERIF = r"C:/Windows/Fonts/NotoSerifSC-VF.ttf"
FONT_FILES = {"sans": FONT_SANS, "serif": FONT_SERIF}

WEIGHT = {"regular": 400, "medium": 500, "semibold": 600, "bold": 700, "black": 900}


# ---------------------------------------------------------------- 基础类型

@dataclass(frozen=True)
class ShadowLayer:
    """一层投影：向下偏移 dy px、模糊 blur px、不透明度 alpha。"""
    dy: int
    blur: int
    alpha: float


@dataclass(frozen=True)
class Grid:
    columns: int
    gutter: int
    margin_x: int
    margin_top: int
    margin_bottom: int
    card_min_w: int
    card_max_w: int
    card_paper_gap: int
    text_max_w: int = 0


@dataclass(frozen=True)
class Palette:
    paper: str
    ink: str
    dark: str
    gray1: str
    gray2: str
    accent: str

    def rgb(self, role: str) -> tuple[int, int, int]:
        return hex_rgb(getattr(self, role))


@dataclass(frozen=True)
class Material:
    noise_sigma: float
    fiber: float
    light_center: float
    light_edge: float
    second_paper: str | None
    second_paper_alpha: float
    card_fill: str
    card_radius: int
    card_stroke_darken: float
    card_top_highlight: bool
    shadows: tuple[ShadowLayer, ...]
    vignette: float
    grain: float
    halftone: float


@dataclass(frozen=True)
class Spec:
    key: str
    label: str
    w: int
    h: int
    fps: int
    duration: float
    grid: Grid
    palette: Palette
    type_scale: dict
    type_use: dict
    display_family: str
    type_family: dict
    type_weight: dict
    material: Material
    accent_points: int
    title_level: str = "T1"

    @property
    def safe_w(self) -> int:
        return self.w - 2 * self.grid.margin_x

    @property
    def safe_h(self) -> int:
        return self.h - self.grid.margin_top - self.grid.margin_bottom

    @property
    def safe_box(self) -> tuple[int, int, int, int]:
        g = self.grid
        return (g.margin_x, g.margin_top, self.w - g.margin_x, self.h - g.margin_bottom)

    @property
    def content_w(self) -> int:
        return self.safe_w

    def px(self, level: str) -> int:
        return self.type_scale[level]


# ---------------------------------------------------------------- 两套规格

SPEC_FILM = Spec(
    key="film",
    label="流程片《一张桌子，一条动线》",
    w=1920,
    h=1080,
    fps=60,
    duration=305.0,
    grid=Grid(columns=12, gutter=24, margin_x=96, margin_top=54, margin_bottom=54,
              card_min_w=1440, card_max_w=1584, card_paper_gap=48, text_max_w=1728),
    palette=Palette(paper="#F2EDE3", ink="#14161A", dark="#0E1A1C",
                    gray1="#6B6659", gray2="#9C9689", accent="#B4713B"),
    type_scale={"T1": 72, "T2": 40, "T3": 28, "T4": 22, "T5": 18},
    type_use={
        "T1": "段落标题（每段 1 次，3.2 s）",
        "T2": "镜头内说明",
        "T3": "卡内关键标注",
        "T4": "注释 / 时间码 / 数据",
        "T5": "章节标签 / 版权",
    },
    display_family="sans",
    type_family={"T1": "sans", "T2": "sans", "T3": "sans", "T4": "sans", "T5": "sans"},
    type_weight={"T1": 700, "T2": 600, "T3": 400, "T4": 400, "T5": 400},
    material=Material(
        noise_sigma=2.0, fiber=0.0, light_center=0.03, light_edge=-0.02,
        second_paper=None, second_paper_alpha=0.0,
        card_fill="#F8F4EC", card_radius=12, card_stroke_darken=0.06,
        card_top_highlight=False,
        shadows=(ShadowLayer(18, 48, 0.16), ShadowLayer(2, 6, 0.10)),
        vignette=0.08, grain=0.0, halftone=0.0,
    ),
    accent_points=16,
)

SPEC_PROMO = Spec(
    key="promo",
    label="宣传片《一条纸带》",
    w=1080,
    h=1920,
    fps=60,
    duration=58.0,
    grid=Grid(columns=6, gutter=16, margin_x=130, margin_top=72, margin_bottom=240,
              card_min_w=820, card_max_w=820, card_paper_gap=48, text_max_w=546),
    palette=Palette(paper="#F1ECE1", ink="#121418", dark="#0F1113",
                    gray1="#5E5A52", gray2="#8A8579", accent="#B4713B"),
    type_scale={"T1": 96, "T2": 56, "T3": 34, "T4": 26, "T5": 20},
    type_use={
        "T1": "主标题（全片 5 条）",
        "T2": "副标题 / 数字",
        "T3": "界面卡内关键行",
        "T4": "字幕条",
        "T5": "eyebrow / 版权",
    },
    display_family="serif",
    type_family={"T1": "serif", "T2": "serif", "T3": "sans", "T4": "sans", "T5": "sans"},
    type_weight={"T1": 700, "T2": 600, "T3": 400, "T4": 400, "T5": 500},
    material=Material(
        noise_sigma=0.0, fiber=0.03, light_center=0.0, light_edge=0.0,
        second_paper="#E8E1D2", second_paper_alpha=0.15,
        card_fill="#F7F2E8", card_radius=16, card_stroke_darken=0.08,
        card_top_highlight=True,
        shadows=(ShadowLayer(24, 64, 0.18),),
        vignette=0.12, grain=0.02, halftone=0.02,
    ),
    accent_points=12,
)

SPECS = {"film": SPEC_FILM, "promo": SPEC_PROMO}


# ---------------------------------------------------------------- 颜色

def hex_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def rgb_hex(rgb: Sequence[int]) -> str:
    return "#%02X%02X%02X" % (int(rgb[0]), int(rgb[1]), int(rgb[2]))


def mix(a: str, b: str, t: float) -> str:
    ca, cb = hex_rgb(a), hex_rgb(b)
    return rgb_hex([ca[i] + (cb[i] - ca[i]) * t for i in range(3)])


def darken(c: str, t: float) -> str:
    return mix(c, "#000000", t)


def lighten(c: str, t: float) -> str:
    return mix(c, "#FFFFFF", t)


# ---------------------------------------------------------------- 字体

@lru_cache(maxsize=256)
def _font_file(path: str, px: int, weight: int) -> ImageFont.FreeTypeFont:
    if not os.path.exists(path):
        raise FileNotFoundError(f"字体缺失：{path}")
    f = ImageFont.truetype(path, int(px))
    f.set_variation_by_axes([int(weight)])  # 可变字体 wght 轴，不是假粗体
    return f


def font_px(px: int, weight: int = 400, family: str = "sans") -> ImageFont.FreeTypeFont:
    return _font_file(FONT_FILES[family], int(px), int(weight))


def font(spec: Spec, level: str, weight: int | None = None,
         family: str | None = None) -> ImageFont.FreeTypeFont:
    return font_px(
        spec.type_scale[level],
        spec.type_weight[level] if weight is None else weight,
        spec.type_family[level] if family is None else family,
    )


def ink_bbox(text: str, ft: ImageFont.FreeTypeFont) -> dict:
    """字形墨迹 bbox，相对基线原点。h 即实测字面高。"""
    x0, y0, x1, y1 = ft.getbbox(text, anchor="ls")
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "w": x1 - x0, "h": y1 - y0}


# ---------------------------------------------------------------- 绘制原语

def draw_text(draw: ImageDraw.ImageDraw, text: str, ft: ImageFont.FreeTypeFont,
              x: float, baseline: float, fill) -> None:
    draw.text((x, baseline), text, font=ft, fill=fill, anchor="ls")


def draw_runs(draw: ImageDraw.ImageDraw, runs: Sequence[tuple[str, object, ImageFont.FreeTypeFont]],
              x: float, baseline: float) -> float:
    """多段不同颜色的同一行，按墨迹宽度推进。"""
    for text, fill, ft in runs:
        draw.text((x, baseline), text, font=ft, fill=fill, anchor="ls")
        x += ft.getlength(text)
    return x


def draw_rule(draw: ImageDraw.ImageDraw, x: float, y: float, w: float, h: float, fill) -> None:
    draw.rectangle([x, y, x + w, y + h], fill=fill)


# ---------------------------------------------------------------- 纸底 / 光影

def _radial(spec: Spec) -> np.ndarray:
    w, h = spec.w, spec.h
    yy, xx = np.mgrid[0:h, 0:w]
    r = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2) / math.sqrt(2)
    return np.clip(r, 0.0, 1.0)


def paper_base(spec: Spec, seed: int = 42, flat: bool = False) -> Image.Image:
    """纸底：纯色 + 噪点 / 纤维 + 顶光渐变。flat=True 时只留纯色，供量边距。"""
    m = spec.material
    w, h = spec.w, spec.h
    arr = np.empty((h, w, 3), np.float32)
    arr[:] = hex_rgb(spec.palette.paper)
    if not flat:
        rng = np.random.default_rng(seed)
        if m.noise_sigma:
            arr += rng.normal(0, m.noise_sigma, (h, w, 1)).astype(np.float32)
        if m.fiber:
            coarse = rng.normal(0, 1, (h, max(2, w // 32))).astype(np.float32)
            band = np.clip((coarse * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)
            fib = np.asarray(Image.fromarray(band).resize((w, h), Image.BICUBIC), np.float32)
            fib = (fib - fib.mean()) / (fib.std() + 1e-6)
            arr += (fib[..., None] * (m.fiber * 255))
        if m.light_center or m.light_edge:
            r = _radial(spec)
            delta = m.light_center + (m.light_edge - m.light_center) * r
            arr *= (1 + delta)[..., None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def _paper_sheet(img: Image.Image, spec: Spec, box: tuple, radius: int) -> None:
    """宣传片第 2 层纸：半透明纸片 + 1 px 毛边，垫在窗口卡后面。"""
    m = spec.material
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    pad = 24
    layer = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle([pad, pad, pad + w, pad + h], radius=radius,
                        fill=hex_rgb(m.second_paper) + (int(255 * m.second_paper_alpha),),
                        outline=hex_rgb(darken(m.second_paper, 0.06)) + (70,), width=1)
    layer = layer.rotate(1.0, expand=True, resample=Image.BICUBIC)
    img.alpha_composite(layer, ((x0 + x1) // 2 - layer.width // 2,
                                (y0 + y1) // 2 - layer.height // 2))


def _shadow(img: Image.Image, box: tuple, radius: int, layer: ShadowLayer) -> None:
    w, h = img.size
    x0, y0, x1, y1 = box
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [x0, y0 + layer.dy, x1, y1 + layer.dy], radius=radius, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(layer.blur))
    a = np.asarray(mask, np.float32) / 255.0 * layer.alpha
    arr = np.asarray(img, np.float32).copy()
    arr[..., :3] *= (1.0 - a[..., None])
    img.paste(Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA"))


def add_card(img: Image.Image, spec: Spec, box: tuple, *, fill: str | None = None,
             radius: int | None = None, shadow: bool = True, flat: bool = False,
             sheet: bool = True) -> int:
    """圆角卡 + 内描边 + 投影。返回本卡实际叠加的投影层数。"""
    m = spec.material
    x0, y0, x1, y1 = box
    radius = m.card_radius if radius is None else radius
    fill = fill or m.card_fill
    layers = 0
    if not flat:
        if sheet and m.second_paper:
            _paper_sheet(img, spec, box, radius)
        if shadow:
            for sl in m.shadows:
                _shadow(img, box, radius, sl)
                layers += 1
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(box, radius=radius, fill=hex_rgb(fill) + (255,))
    d.rounded_rectangle([x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5],
                        radius=max(0, radius - 0.5),
                        outline=hex_rgb(darken(fill, m.card_stroke_darken)) + (255,), width=1)
    if m.card_top_highlight:
        d.line([x0 + radius, y0 + 1, x1 - radius, y0 + 1],
               fill=hex_rgb(lighten(fill, 0.18)) + (255,), width=1)
    return layers


def finish(img: Image.Image, spec: Spec, flat: bool = False, seed: int = 42) -> Image.Image:
    """暗角 + 颗粒。flat=True 时跳过，保证边距可量。"""
    if flat:
        return img
    m = spec.material
    w, h = img.size
    arr = None
    if m.vignette:
        v = 1 - m.vignette * _radial(spec) ** 1.6
        arr = np.asarray(img, np.float32).copy()
        arr[..., :3] *= v[..., None]
    if m.grain:
        rng = np.random.default_rng(seed + 11)
        if arr is None:
            arr = np.asarray(img, np.float32).copy()
        arr[..., :3] += rng.normal(0, m.grain * 255, (h, w, 1))
    if arr is not None:
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")
    return img


# ---------------------------------------------------------------- 合成入口

Painter = Callable[[Image.Image, ImageDraw.ImageDraw, dict], None]


def compose(spec: Spec, painter: Painter, *, flat: bool = False, seed: int = 42):
    """纸底 → painter 画内容 → 暗角/颗粒。返回 (RGBA 图, 记录 meta)。"""
    img = paper_base(spec, seed=seed, flat=flat)
    meta = {"accent": [], "shadow_layers": 0, "card": None}
    painter(img, ImageDraw.Draw(img), meta)
    img = finish(img, spec, flat=flat, seed=seed)
    return img, meta


def save(img: Image.Image, path: str) -> str:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.convert("RGB").save(path)
    return path


# ---------------------------------------------------------------- 报告辅助

def scale_ratios(spec: Spec) -> dict:
    base = spec.type_scale["T5"]
    return {k: round(v / base, 3) for k, v in spec.type_scale.items()}


def pct_w(px: float, spec: Spec) -> float:
    return round(px / spec.w * 100, 3)


def spec_dict(spec: Spec) -> dict:
    d = asdict(spec)
    d["safe"] = {"w": spec.safe_w, "h": spec.safe_h, "box": list(spec.safe_box)}
    d["ratios"] = scale_ratios(spec)
    d["shadow_layers"] = len(spec.material.shadows)
    return d
