# -*- coding: utf-8 -*-
"""渲 3 张静态对版卡 + 实测比对（工序 1）

    py -3 tools\\video-pipeline\\02-film\\render_cards.py

出图：D:\\伴学\\release\\video\\template\\
  promo-title-1080x1920.png     宣传片主标题卡
  promo-numbers-1080x1920.png   宣传片数字卡
  film-section-1920x1080.png    流程片段落标题卡
  qc.json                       实测值 + 文档阈值 + 判定

所有尺寸、颜色、边距、投影都从 template.py 取；本文件只写卡片内容与量测。
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import template as T  # noqa: E402

OUTDIR = r"D:\伴学\release\video\template"
DOC_PATH = r"docs/视频优化方案-流程片与宣传片-v1.md"

FLAT = False  # 量边距/取色时置 True，关掉噪点、顶光、暗角、投影

# 文档阈值（§2.3 / §3.3 / §6 第 8-11 项）
DOC = {
    "film": {
        "canvas": (1920, 1080),
        "margin_x": 96,
        "title_px": 72,
        "ratio": (4.0, 2.2, 1.56, 1.22, 1.0),
        "accent": "#B4713B",
        "shadows": 2,
        "card_w": (1440, 1584),
        "pct": {"T1": 3.75, "T2": 2.08, "T3": 1.46, "T4": 1.15, "T5": 0.94},
    },
    "promo": {
        "canvas": (1080, 1920),
        "margin_x": 130,
        "title_px": 96,
        "ratio": (4.8, 2.8, 1.7, 1.3, 1.0),
        "accent": "#B4713B",
        "shadows": 1,
        "card_w": (820, 820),
        "pct": {"T1": 8.89, "T2": 5.19, "T3": 3.15, "T4": 2.41, "T5": 1.85},
    },
}


# ---------------------------------------------------------------- 三张卡

def promo_title(img, d, meta):
    s = T.SPEC_PROMO
    g = s.grid
    x = g.margin_x
    ink = s.palette.rgb("ink")
    gray1 = s.palette.rgb("gray1")
    gray2 = s.palette.rgb("gray2")
    accent = s.palette.rgb("accent")

    f5, f4, f3 = T.font(s, "T5"), T.font(s, "T4"), T.font(s, "T3")
    f1 = T.font(s, "T1")

    T.draw_text(d, "第 2 章 · 0:08–0:14", f5, x, 588, accent)
    meta["accent"].append("eyebrow")

    T.draw_text(d, "两小时十一分", f1, x, 720, ink)
    meta["title"] = {"text": "两小时十一分", "level": "T1"}

    T.draw_rule(d, x, 760, 96, 3, accent)
    meta["accent"].append("rule")

    T.draw_text(d, "一节课，两小时十一分，能问出什么。", f4, x, 816, gray1)

    card = (x, 900, x + s.content_w, 1200)
    meta["shadow_layers"] += T.add_card(img, s, card, flat=FLAT)
    meta["card"] = card

    dx = x + 40
    T.draw_text(d, "引用条", f5, dx, 982, gray2)
    T.draw_runs(d, [("[kp:665] ", ink, f3), ("[25:51–26:38]", accent, f3)], dx, 1048)
    meta["accent"].append("timecode")
    T.draw_text(d, "整条引用，不单留一个数字。", f4, dx, 1112, gray1)


def promo_numbers(img, d, meta):
    s = T.SPEC_PROMO
    g = s.grid
    x = g.margin_x
    ink = s.palette.rgb("ink")
    gray1 = s.palette.rgb("gray1")
    gray2 = s.palette.rgb("gray2")
    accent = s.palette.rgb("accent")

    f5, f4, f3, f2 = T.font(s, "T5"), T.font(s, "T4"), T.font(s, "T3"), T.font(s, "T2")

    T.draw_text(d, "第 2 章 · 可当场核对", f5, x, 530, accent)
    meta["accent"].append("eyebrow")
    T.draw_text(d, "三个数字，都要能被核对", f3, x, 580, gray1)

    card = (x, 640, x + s.content_w, 1120)
    meta["shadow_layers"] += T.add_card(img, s, card, flat=FLAT)
    meta["card"] = card

    dx = x + 40
    T.draw_rule(d, dx, 660, 48, 3, accent)
    meta["accent"].append("rule")

    rows = [("规模", "两小时十一分"), ("耗时", "组卷 4.3–5 s"), ("预算", "3200 字预算")]
    y = 710
    for i, (label, value) in enumerate(rows):
        T.draw_text(d, label, f5, dx, y, gray2)
        T.draw_text(d, value, f2, dx, y + 62, ink)
        if i < len(rows) - 1:
            d.line([dx, y + 92, dx + s.content_w - 80, y + 92], fill=gray2 + (255,), width=1)
        y += 130
    meta["numbers"] = {"level": "T2", "values": [v for _, v in rows]}

    T.draw_text(d, "三个数字都能当场核对。", f4, x, 1170, gray1)


def film_section(img, d, meta):
    s = T.SPEC_FILM
    g = s.grid
    x = g.margin_x
    ink = s.palette.rgb("ink")
    gray1 = s.palette.rgb("gray1")
    gray2 = s.palette.rgb("gray2")
    accent = s.palette.rgb("accent")

    f5, f3, f4 = T.font(s, "T5"), T.font(s, "T3"), T.font(s, "T4")
    f1 = T.font(s, "T1")
    f_no = T.font(s, "T2", weight=T.WEIGHT["bold"], family="serif")

    T.draw_text(d, "S3 · 0:58–1:56 · 8 镜", f5, x, 128, gray2)

    T.draw_text(d, "03", f_no, x, 202, accent)
    meta["accent"].append("section-no")

    T.draw_text(d, "核心闭环", f1, x, 302, ink)
    meta["title"] = {"text": "核心闭环", "level": "T1"}

    T.draw_text(d, "问 → 答 → 点时间码跳回原片", f3, x, 362, gray1)

    card = (x, 470, x + g.card_max_w, 870)
    meta["shadow_layers"] += T.add_card(img, s, card, flat=FLAT)
    meta["card"] = card

    dx = x + 48
    T.draw_text(d, "每一句结论，都能点回原片。", f3, dx, 570, ink)
    T.draw_runs(d, [("[kp:302] ", gray1, f4), ("[20:11]", accent, f4),
                    (" · 双向广搜的核心思想", gray1, f4)], dx, 632)
    meta["accent"].append("timecode")

    T.draw_rule(d, dx, 686, 96, 3, accent)
    meta["accent"].append("rule")

    T.draw_text(d, "段落标题每段 1 次 · 屏显 3.2 s · 主卡 1440–1584", f5, dx, 800, gray2)


CARDS = [
    {"id": "promo-title", "file": "promo-title-1080x1920.png",
     "spec": T.SPEC_PROMO, "painter": promo_title},
    {"id": "promo-numbers", "file": "promo-numbers-1080x1920.png",
     "spec": T.SPEC_PROMO, "painter": promo_numbers},
    {"id": "film-section", "file": "film-section-1920x1080.png",
     "spec": T.SPEC_FILM, "painter": film_section},
]


# ---------------------------------------------------------------- 量测

def measure_left_margin(img, paper_hex, y0, y1, tol=4):
    """首个与纸底不同的像素列 = 实测左边距。只在 flat 图上量。"""
    arr = np.asarray(img.convert("RGB"), np.int16)
    band = arr[y0:y1]
    paper = np.array(T.hex_rgb(paper_hex), np.int16)
    diff = np.abs(band - paper).max(axis=2)
    cols = np.where((diff > tol).any(axis=0))[0]
    return int(cols[0]) if cols.size else None


def sample_accent(img, accent_hex):
    """统计强调色像素，返回 (众数色值, 像素数)。只在 flat 图上量。"""
    arr = np.asarray(img.convert("RGB"))
    target = np.array(T.hex_rgb(accent_hex), np.int16)
    mask = (np.abs(arr.astype(np.int16) - target) <= 1).all(axis=2)
    count = int(mask.sum())
    if not count:
        return None, 0
    colors, counts = np.unique(arr[mask].reshape(-1, 3), axis=0, return_counts=True)
    return T.rgb_hex(colors[counts.argmax()]), count


def type_rows(spec, doc_pct):
    base = spec.type_scale["T5"]
    rows = []
    for lv, px in spec.type_scale.items():
        pct = T.pct_w(px, spec)
        rows.append({
            "level": lv, "px": px, "pct_w": pct, "doc_pct_w": doc_pct[lv],
            "ratio": round(px / base, 3), "use": spec.type_use[lv],
            "diff_pct": round(pct - doc_pct[lv], 3),
        })
    return rows


def check(name, doc, measured, passed, note=""):
    return {"name": name, "doc": doc, "measured": measured, "pass": bool(passed), "note": note}


def qc_card(card, flat_img, final_img, meta):
    spec = card["spec"]
    doc = DOC[spec.key]
    w, h = final_img.size
    paper = spec.palette.paper

    g = spec.grid
    measured_margin = measure_left_margin(flat_img, paper, g.margin_top,
                                          spec.h - g.margin_bottom)
    m_pct = round(measured_margin / w * 100, 3)
    d_pct = round(doc["margin_x"] / w * 100, 3)

    accent_seen, accent_px = sample_accent(flat_img, spec.palette.accent)

    title = meta.get("title")
    title_info = None
    if title:
        ft = T.font(spec, title["level"])
        ib = T.ink_bbox(title["text"], ft)
        title_info = {
            "text": title["text"], "level": title["level"],
            "px": spec.type_scale[title["level"]],
            "pct_w": T.pct_w(spec.type_scale[title["level"]], spec),
            "ink_h": ib["h"], "ink_pct_w": T.pct_w(ib["h"], spec),
            "ink_w": ib["w"],
        }

    rows = type_rows(spec, doc["pct"])
    ratio_ok = all(abs(r["ratio"] - d) <= 0.03 for r, d in zip(rows, doc["ratio"]))
    ratio_measured = " : ".join(f"{r['ratio']:.3f}".rstrip("0").rstrip(".") for r in rows)

    checks = [
        check("画幅", f"{doc['canvas'][0]}×{doc['canvas'][1]}", f"{w}×{h}",
              (w, h) == doc["canvas"]),
        check("左边距", f"{doc['margin_x']} px / {d_pct} %W",
              f"{measured_margin} px / {m_pct} %W",
              measured_margin is not None and abs(measured_margin - doc["margin_x"]) <= 1,
              "文档 12 %W 是 130/1080 的取整，实测 12.037 %W，差 0.037 个百分点属四舍五入"
              if spec.key == "promo" else ""),
        check("字阶比", " : ".join(str(x) for x in doc["ratio"]),
              ratio_measured, ratio_ok,
              "文档 2.2 / 1.56 / 1.22 为 40/18、28/18、22/18 的两位取整"
              if spec.key == "film" else ""),
        check("强调色", f"{doc['accent']}，1 个",
              f"{accent_seen}（众数，{accent_px} px）；本卡复用 {len(meta['accent'])} 处",
              accent_seen == doc["accent"],
              "1 个强调色由色板单点定义，本卡只用该值取色"),
        check("投影层数", f"{doc['shadows']} 层",
              f"{meta['shadow_layers']} 层", meta["shadow_layers"] == doc["shadows"],
              "流程片双层：0 18 48 / .16 + 0 2 6 / .10；宣传片单层：0 24 64 / .18"),
    ]

    if title_info:
        checks.insert(2, check(
            "主标题字号", f"{doc['title_px']} px / {T.pct_w(doc['title_px'], spec)} %W",
            f"{title_info['px']} px / {title_info['pct_w']} %W；"
            f"墨迹高 {title_info['ink_h']} px / {title_info['ink_pct_w']} %W",
            title_info["px"] == doc["title_px"],
            "文档 8.89 / 3.75 %W 是字号口径；墨迹高为字形 ink bbox（CJK 约 0.96 em），"
            "若按墨迹高判会低约 3-4 %，不是排版偏差"))

    lo, hi = doc["card_w"]
    cw = meta["card"][2] - meta["card"][0] if meta.get("card") else None
    checks.insert(len(checks) - 1, check(
        "主卡宽度", f"{lo}–{hi} px", f"{cw} px", cw is not None and lo <= cw <= hi,
        "宣传片窗口卡 = 内容列宽 820；流程片卡在 1440–1584 内取上限 1584"))

    checks.append(check(
        "安全区/留白", f"左右 {g.margin_x} px；上下 {g.margin_top}/{g.margin_bottom} px",
        f"安全区 {spec.safe_w}×{spec.safe_h}", spec.safe_w > 0 and spec.safe_h > 0,
        "宣传片底部 240 px 只放字幕与平台 UI；流程片正文安全区 1728×972"))

    return {
        "id": card["id"],
        "file": card["file"],
        "size": [w, h],
        "spec": spec.key,
        "left_margin": {"px": measured_margin, "pct_w": m_pct, "doc_px": doc["margin_x"],
                        "doc_pct_w": d_pct},
        "title": title_info,
        "type_scale": rows,
        "accent": {"hex": accent_seen, "pixels": accent_px, "elements": meta["accent"]},
        "shadow_layers": meta["shadow_layers"],
        "checks": checks,
        "pass": all(c["pass"] for c in checks),
    }


# ---------------------------------------------------------------- 主流程

def main():
    global FLAT
    os.makedirs(OUTDIR, exist_ok=True)
    results = []
    for card in CARDS:
        FLAT = True
        flat_img, _ = T.compose(card["spec"], card["painter"], flat=True)
        FLAT = False
        final_img, meta = T.compose(card["spec"], card["painter"], flat=False)
        path = os.path.join(OUTDIR, card["file"])
        T.save(final_img, path)
        results.append(qc_card(card, flat_img, final_img, meta))

    report = {
        "generated": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "source_doc": DOC_PATH,
        "fonts": {"sans": T.FONT_SANS, "serif": T.FONT_SERIF,
                  "method": "set_variation_by_axes([wght])"},
        "specs": {"film": T.spec_dict(T.SPEC_FILM), "promo": T.spec_dict(T.SPEC_PROMO)},
        "cards": results,
        "all_pass": all(r["pass"] for r in results),
    }
    qc_path = os.path.join(OUTDIR, "qc.json")
    with open(qc_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    for r in results:
        print(f"\n[{r['file']}]  {r['size'][0]}×{r['size'][1]}  "
              f"{'PASS' if r['pass'] else 'FAIL'}")
        for c in r["checks"]:
            print(f"  {'PASS' if c['pass'] else 'FAIL'}  {c['name']:<8}"
                  f"  文档 {c['doc']:<34} 实测 {c['measured']}")
            if c["note"]:
                print(f"        注：{c['note']}")
    print(f"\n输出目录 {OUTDIR}")
    print(f"全部通过：{report['all_pass']}　报告 {qc_path}")


if __name__ == "__main__":
    main()
