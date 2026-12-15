# -*- coding: utf-8 -*-
"""Probe: crop candidates from the G4 recording to size the portrait compositions."""
from pathlib import Path
from PIL import Image, ImageDraw

D = Path(r"D:\伴学\release\video\out\promo7\_probe")
g4 = Image.open(D / "g4.png").convert("RGB")
print("g4", g4.size)

crops = {
    "row063_full": (270, 148, 2000, 252),
    "row063_title": (296, 158, 1040, 234),
    "btns": (1418, 162, 1902, 228),
    "sidebar": (0, 120, 250, 420),
}
parts = []
for name, box in crops.items():
    c = g4.crop(box)
    print(name, box, c.size)
    parts.append((name, c))

sheet = Image.new("RGB", (1060, 60 + sum(min(300, p[1].height * 2) + 46 for p in parts)), (24, 24, 24))
d = ImageDraw.Draw(sheet)
y = 20
for name, c in parts:
    d.text((24, y), name, fill=(240, 240, 240))
    y += 22
    if c.width > 1020:
        c = c.resize((1020, round(c.height * 1020 / c.width)), Image.Resampling.LANCZOS)
    else:
        s = min(2.0, 1020 / c.width)
        c = c.resize((round(c.width * s), round(c.height * s)), Image.Resampling.LANCZOS)
    sheet.paste(c, (24, y))
    y += c.height + 24
sheet.save(D / "crop_probe.png")
print("probe", sheet.size)