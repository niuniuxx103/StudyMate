# -*- coding: utf-8 -*-
"""成片自检：等间隔抽帧拼网格，带时间码。

用法:  python qc_grid.py <视频> <输出jpg> [帧数=12] [单帧宽=380]
输出:  一张 jpg，每格左上角写时间码，用来一眼扫全片有没有黑场/重复帧/杂物。
"""
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

VID = sys.argv[1]
OUTJ = sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 12
CELL = int(sys.argv[4]) if len(sys.argv) > 4 else 380
FONT = r"C:/Windows/Fonts/consola.ttf"


def duration(path):
    p = subprocess.run(["ffmpeg", "-hide_banner", "-i", path], capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    for line in p.stderr.splitlines():
        if "Duration:" in line:
            t = line.split("Duration:")[1].split(",")[0].strip()
            h, m, s = t.split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
    raise SystemExit("读不到时长: " + path)


def main():
    total = duration(VID)
    tmp = os.path.join(os.path.dirname(os.path.abspath(OUTJ)), "_qf")
    os.makedirs(tmp, exist_ok=True)
    ims, tags = [], []
    for i in range(N):
        t = total * (i + 0.5) / N
        f = os.path.join(tmp, "f%02d.png" % i)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", "%.2f" % t,
                        "-i", VID, "-frames:v", "1", "-vf", "scale=%d:-1" % CELL, f], check=True)
        ims.append(Image.open(f).convert("RGB"))
        tags.append("%d:%05.2f" % (int(t // 60), t % 60))
    w, h = ims[0].size
    cols = min(4, N)
    rows = (N + cols - 1) // cols
    g = Image.new("RGB", (w * cols, h * rows), (10, 10, 10))
    d = ImageDraw.Draw(g)
    font = ImageFont.truetype(FONT, 18)
    for i, im in enumerate(ims):
        x, y = (i % cols) * w, (i // cols) * h
        g.paste(im, (x, y))
        d.rectangle([x, y, x + 78, y + 24], fill=(0, 0, 0))
        d.text((x + 6, y + 3), tags[i], font=font, fill=(120, 255, 170))
    g.save(OUTJ, quality=88)
    print("%s  %dx%d  %.2fs / %d 帧" % (OUTJ, *g.size, total, N))


if __name__ == "__main__":
    main()
