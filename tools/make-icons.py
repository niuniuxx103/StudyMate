"""
从唯一原图生成全项目图标：等比缩放 + 四角圆角裁切，不重绘、不抠图。

用法：
  python tools/make-icons.py

产物：
  apps/desktop/resources/brand/frog-{16,24,32,48,64,128,256}.png
  apps/desktop/resources/brand/frog.ico（含 7 个尺寸，PNG-compressed）
  apps/extension/icons/（manifest 用）
  apps/desktop/src/renderer/public/brand/frog-32.png（favicon）

依赖：Pillow。脚本会先校验源图 SHA256，不一致直接失败。
"""
import hashlib
import io
import os
import struct
import sys

from PIL import Image, ImageChops, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAND = os.path.join(ROOT, "apps", "desktop", "resources", "brand")
SRC = os.path.join(BRAND, "frog-source.jpg")
EXT_ICONS = os.path.join(ROOT, "apps", "extension", "icons")
FAVICON = os.path.join(ROOT, "apps", "desktop", "src", "renderer", "public", "brand")

EXPECTED_SHA256 = "edcc05dce144add0bd56f12f041b59ca204ff28dc08fbc1b7848eeb6d1a3a113"
SIZES = [16, 24, 32, 48, 64, 128, 256]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fit_square(base, size):
    """等比缩放到 size 内，居中放在透明方画布上，再四角圆角裁切。"""
    im = base.copy()
    im.thumbnail((size, size), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(im, ((size - im.width) // 2, (size - im.height) // 2))

    radius = max(2, round(size * 0.18))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=radius, fill=255
    )
    canvas.putalpha(ImageChops.multiply(canvas.getchannel("A"), mask))
    return canvas


def write_ico(images, path):
    """PNG-compressed ICO，条目直接用各尺寸 PNG，避免二次重采样。"""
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
        entries += struct.pack(
            "<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset
        )
        offset += len(blob)
        data += blob
    with open(path, "wb") as f:
        f.write(header + entries + data)


def main():
    if not os.path.exists(SRC):
        raise SystemExit(f"找不到原图：{SRC}")
    actual = sha256(SRC)
    if actual != EXPECTED_SHA256:
        raise SystemExit(
            "源图 SHA256 不一致，拒绝生成：\n"
            f"  期望 {EXPECTED_SHA256}\n  实际 {actual}"
        )

    os.makedirs(BRAND, exist_ok=True)
    os.makedirs(EXT_ICONS, exist_ok=True)
    os.makedirs(FAVICON, exist_ok=True)

    base = Image.open(SRC).convert("RGBA")
    images = []
    for size in SIZES:
        icon = fit_square(base, size)
        icon.save(os.path.join(BRAND, f"frog-{size}.png"))
        icon.save(os.path.join(EXT_ICONS, f"icon-{size}.png"))
        images.append((size, icon))

    write_ico(images, os.path.join(BRAND, "frog.ico"))
    base32 = dict(images)[32]
    base32.save(os.path.join(FAVICON, "frog-32.png"))

    for size in SIZES:
        path = os.path.join(BRAND, f"frog-{size}.png")
        print(f"frog-{size}.png  {os.path.getsize(path)} bytes")
    print(f"frog.ico         {os.path.getsize(os.path.join(BRAND, 'frog.ico'))} bytes")
    print(f"sha256(源图)     {actual}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"生成失败：{exc}", file=sys.stderr)
        raise
