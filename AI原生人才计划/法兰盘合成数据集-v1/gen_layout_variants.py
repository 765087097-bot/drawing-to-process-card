# -*- coding: utf-8 -*-
"""
法兰盘版式变体生成器（版式泛化实验集，30 张）
=================================================
只改**版式与标注风格**，不改零件参数与真值口径：
  变体 B「通栏标题栏 + 视图重排」：标题栏横贯图底、技术要求移到左下、主视图上移、剖视图右下。
      标注记法不变（仍是 4-φ9），用来单独考察"版式位置"的影响。
  变体 C「竖标题栏 + 标注改记法」：标题栏竖排在右上、技术要求横排到图顶、主视图左下、剖视图上方。
      孔标注改成 4×φ9、尺寸文字换边并附公差数值，用来考察"版式 + 标注风格"的叠加影响。

同一把尺子（batch_eval.py）跑 A（100 张主数据集）/ B / C，差值就是**版式泛化损失**。

用法：
  python gen_layout_variants.py --out "..\法兰盘版式变体-30张" --per 15 --seed 20261205
"""
import argparse
import csv
import json
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

import gen_flange as G

W, H = G.W, G.H
F = G.F
K0 = 2.4

GEO = {
    "B": dict(cx=560, cy=440, k=2.05, sx=1310, sy=700),
    "C": dict(cx=520, cy=790, k=2.10, sx=1150, sy=345),
}


# ---------------------------------------------------------------- 基础画法
def vdim(d, y1, y2, x, text, size=22, side="left"):
    G.arrow(d, (x, y1), (x, (y1 + y2) / 2 - 4))
    G.arrow(d, (x, y2), (x, (y1 + y2) / 2 + 4))
    f = F(size)
    tw = d.textlength(text, font=f)
    ty = (y1 + y2) / 2 - size / 2
    d.text((x - tw - 10, ty) if side == "left" else (x + 10, ty), text, font=f, fill=0)


def bore_callout(d, cx, cy, ri, r, y_text, text, above=False, size=20):
    """内孔不写在孔里（小孔会压线、OCR 必错），改用引线标在视图外侧"""
    f = F(size)
    if above:
        p0 = (cx - ri * 0.72, cy - ri * 0.72)
        p1 = (cx - r + 34, y_text + size + 8)
        d.line([p0, p1], fill=0, width=2)
        d.line([p1, (p1[0] - 16, p1[1])], fill=0, width=2)
        d.text((cx - r, y_text), text, font=f, fill=0)
    else:
        p0 = (cx - ri * 0.7, cy + ri * 0.7)
        p1 = (cx - r * 0.55, y_text + 8)
        d.line([p0, p1], fill=0, width=2)
        d.line([p1, (p1[0] - 18, p1[1])], fill=0, width=2)
        d.text((cx - r, y_text), text, font=f, fill=0)


def vdim_below(d, y1, y2, x, text, size=22):
    """变体 C：尺寸文字压在尺寸线右侧下方，并与线留缺口"""
    f = F(size)
    d.line([x, y1, x, y2], fill=0, width=2)
    G.arrow(d, (x, (y1 + y2) / 2 - 30), (x, y1))
    G.arrow(d, (x, (y1 + y2) / 2 + 30), (x, y2))
    d.text((x + 12, y2 + 6), text, font=f, fill=0)


# ---------------------------------------------------------------- 变体 B
def title_b(d, s):
    """通栏标题栏：横贯图底，2 行 × 6 格"""
    x0, y0, x1, y1 = 62, 1078, 1700, 1198
    d.rectangle([x0, y0, x1, y1], outline=0, width=3)
    rows, cols = 2, 6
    rh, cw = (y1 - y0) / rows, (x1 - x0) / cols
    for r in range(1, rows):
        d.line([x0, y0 + r * rh, x1, y0 + r * rh], fill=0, width=2)
    for c in range(1, cols):
        d.line([x0 + c * cw, y0, x0 + c * cw, y1], fill=0, width=2)
    cells = [
        ("零件名称", "法兰盘"), ("图号", s["no"]), ("材料牌号", s["material"]),
        ("版本", s["version"]), ("批量", f"{s['batch']} 件"), ("比例", s["scale"]),
        ("客户编号", s["customer"]), ("工艺员", s["engineer"]), ("审核", s["reviewer"]),
        ("批准", s["approver"]), ("生效日期", s["date"]), ("毛坯", s["blank"]),
    ]
    for i, (label, val) in enumerate(cells):
        c, r = i % cols, i // cols
        lx, ly = x0 + c * cw, y0 + r * rh
        d.text((lx + 10, ly + 8), label, font=F(15), fill=95)
        d.text((lx + 10, ly + 32), val, font=F(19), fill=0)


def tech_b(d, s):
    """技术要求：左下竖排，字号压小以适应窄栏"""
    x, y = 68, 758
    d.text((x, y), "技术要求", font=F(24, True), fill=0)
    d.line([x, y + 32, x + 300, y + 32], fill=0, width=2)
    notes = [
        f"1. 材料 {s['material']}，毛坯 {s['blank']}；",
        f"2. {s['heat']}；",
        f"3. {s['surface']}；",
        f"4. 密封面 Ra1.6，其余 Ra3.2，未注 Ra6.3；",
        f"5. 端面跳动 {s['runout']:.2f}，未注形位公差按 GB/T1184-H；",
        f"6. 未注公差按 GB/T1804-m，未注倒角 C0.5；",
        f"7. 关键尺寸 {s['key_count']} 项，首件必检。",
    ]
    f = F(17)
    for i, t in enumerate(notes):
        d.text((x, y + 44 + i * 26), t, font=f, fill=0)


def front_b(d, s):
    g = GEO["B"]
    cx, cy, k = g["cx"], g["cy"], g["k"]
    r, ri, rp, rh = s["D"] / 2 * k, s["d"] / 2 * k, s["pcd"] / 2 * k, s["hole_d"] / 2 * k
    d.line([cx - r - 42, cy, cx + r + 42, cy], fill=120, width=1)
    d.line([cx, cy - r - 42, cx, cy + r + 42], fill=120, width=1)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=0, width=4)
    d.ellipse([cx - ri, cy - ri, cx + ri, cy + ri], outline=0, width=4)
    for i in range(72):
        a0 = i * 5 * math.pi / 180
        d.arc([cx - rp, cy - rp, cx + rp, cy + rp], math.degrees(a0),
              math.degrees(a0 + 2.2 * math.pi / 180), fill=110, width=1)
    for i in range(s["n"]):
        a = 2 * math.pi * i / s["n"] - math.pi / 2
        hx, hy = cx + rp * math.cos(a), cy + rp * math.sin(a)
        d.ellipse([hx - rh, hy - rh, hx + rh, hy + rh], outline=0, width=3)
        d.line([hx - rh - 8, hy, hx + rh + 8, hy], fill=120, width=1)
        d.line([hx, hy - rh - 8, hx, hy + rh + 8], fill=120, width=1)
    # 尺寸：外径标在右侧（原版在左侧），内孔文字在下
    vdim(d, cy - r, cy + r, cx + r + 46, f"φ{s['D']} h{s['it'][-1]}", side="right")
    f = F(22)
    t = f"φ{s['d']} H{s['it'][-1]}"
    bore_callout(d, cx, cy, ri, r, cy + r + 66, t)
    # 孔标注：引线拉到上方
    ang = -math.pi / 2 - 0.6
    hx, hy = cx + rp * math.cos(ang), cy + rp * math.sin(ang)
    G.leader(d, (hx, hy), (cx + r + 40, cy - r - 30), f"{s['n']}-φ{s['hole_d']} 均布  位置度 φ0.2", 19, -8)
    G.leader(d, (cx + rp * 0.66, cy + rp * 0.75), (cx + r + 40, cy + r * 0.6),
             f"分布圆 φ{s['pcd']}±0.1", 19, -8)
    d.text((cx - r, cy - r - 46), "Ra1.6", font=F(20), fill=0)
    d.text((cx - r, cy + r + 34), "未注倒角 C0.5", font=F(19), fill=0)


def section_b(d, s):
    g = GEO["B"]
    sx, sy, k = g["sx"], g["sy"], g["k"]
    w, h = s["D"] * k, s["t"] * k
    x0, y0, x1, y1 = sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2
    d.rectangle([x0, y0, x1, y1], outline=0, width=3)
    bi = s["d"] * k / 2
    d.rectangle([sx - bi, y0, sx + bi, y1], outline=0, width=3)
    for (ax0, ax1) in [(x0, sx - bi), (sx + bi, x1)]:
        for kk in range(-60, 140):
            xa = ax0 + kk * 13
            xb = xa + (y1 - y0)
            if xb < ax0 or xa > ax1:
                continue
            pa = (max(min(xa, ax1), ax0), y1 - (max(min(xa, ax1), ax0) - xa))
            pb = (max(min(xb, ax1), ax0), y0 + (xb - max(min(xb, ax1), ax0)))
            d.line([pa, pb], fill=95, width=1)
    if s["rf_h"] > 0:
        bh = max(5, s["rf_h"] * k)
        for (ax0, ax1) in [(x0, sx - bi), (sx + bi, x1)]:
            d.rectangle([ax0, y0 - bh, ax1, y0], outline=0, width=3)
        d.text((x1 + 6, y0 - bh - 26), f"RF {s['rf_h']}", font=F(19), fill=0)
    d.text((x0, y0 - 58), "A - A", font=F(23, True), fill=0)
    # 厚度尺寸放左侧（原版在右侧）
    vdim(d, y0, y1, x0 - 44, f"{s['t']}±0.1", side="left")
    d.text((x0 - 4, y1 + 92), f"↗ {s['runout']:.2f}  A", font=F(19), fill=0)
    d.text((x1 - 56, y1 + 92), "Ra1.6", font=F(19), fill=0)


# ---------------------------------------------------------------- 变体 C
def title_c(d, s):
    """竖标题栏：右上角纵向堆叠，老式图框风格"""
    x0, y0, x1, y1 = 1488, 58, 1698, 700
    d.rectangle([x0, y0, x1, y1], outline=0, width=3)
    cells = [
        ("零件名称", "法兰盘"), ("图号", s["no"]), ("材料牌号", s["material"]),
        ("毛坯", s["blank"]), ("版本", s["version"]), ("比例", s["scale"]),
        ("批量", f"{s['batch']} 件"), ("客户编号", s["customer"]),
        ("工艺员", s["engineer"]), ("审核", s["reviewer"]), ("批准", s["approver"]),
        ("生效日期", s["date"]),
    ]
    rh = (y1 - y0) / len(cells)
    cw = (x1 - x0) * 0.46
    for r in range(1, len(cells)):
        d.line([x0, y0 + r * rh, x1, y0 + r * rh], fill=0, width=2)
    d.line([x0 + cw, y0, x0 + cw, y1], fill=0, width=2)
    for i, (label, val) in enumerate(cells):
        ly = y0 + i * rh
        d.text((x0 + 8, ly + rh / 2 - 12), label, font=F(14), fill=95)
        d.text((x0 + cw + 8, ly + rh / 2 - 13), val, font=F(16), fill=0)


def tech_c(d, s):
    """技术要求：图顶横排两栏"""
    x, y = 70, 128
    d.text((x, y), "技术要求", font=F(25, True), fill=0)
    d.line([x, y + 34, x + 210, y + 34], fill=0, width=2)
    notes = [
        f"1. 材料 {s['material']}，毛坯 {s['blank']}；",
        f"2. {s['heat']}；",
        f"3. {s['surface']}；",
        f"4. 密封面 Ra1.6，其余 Ra3.2，未注粗糙度 Ra6.3；",
        f"5. 端面跳动 {s['runout']:.2f}，未注形位公差按 GB/T1184-H；",
        f"6. 未注公差按 GB/T1804-m，未注倒角 C0.5；",
        f"7. 关键尺寸 {s['key_count']} 项，首件必检。",
    ]
    f = F(17)
    for i, t in enumerate(notes):
        col, row = (0, i) if i < 4 else (1, i - 4)
        d.text((x + col * 720, y + 46 + row * 26), t, font=f, fill=0)


def front_c(d, s):
    g = GEO["C"]
    cx, cy, k = g["cx"], g["cy"], g["k"]
    r, ri, rp, rh = s["D"] / 2 * k, s["d"] / 2 * k, s["pcd"] / 2 * k, s["hole_d"] / 2 * k
    d.line([cx - r - 40, cy, cx + r + 40, cy], fill=120, width=1)
    d.line([cx, cy - r - 40, cx, cy + r + 40], fill=120, width=1)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=0, width=4)
    d.ellipse([cx - ri, cy - ri, cx + ri, cy + ri], outline=0, width=4)
    for i in range(72):
        a0 = i * 5 * math.pi / 180
        d.arc([cx - rp, cy - rp, cx + rp, cy + rp], math.degrees(a0),
              math.degrees(a0 + 2.2 * math.pi / 180), fill=110, width=1)
    for i in range(s["n"]):
        a = 2 * math.pi * i / s["n"] - math.pi / 2
        hx, hy = cx + rp * math.cos(a), cy + rp * math.sin(a)
        d.ellipse([hx - rh, hy - rh, hx + rh, hy + rh], outline=0, width=3)
        d.line([hx - rh - 8, hy, hx + rh + 8, hy], fill=120, width=1)
        d.line([hx, hy - rh - 8, hx, hy + rh + 8], fill=120, width=1)
    # 尺寸：文字压到尺寸线下方右侧，并附公差数值（老式写法）
    tol = abs(s["tol_out_lo"])
    vdim_below(d, cy - r, cy + r, cx - r - 34, f"φ{s['D']} h{s['it'][-1]}(0/-{tol:.3f})")
    f = F(21)
    t = f"φ{s['d']} H{s['it'][-1]}"
    bore_callout(d, cx, cy, ri, r, cy - r - 56, t, above=True)
    # 孔标注：× 记法
    ang = -math.pi / 2 - 1.15
    hx, hy = cx + rp * math.cos(ang), cy + rp * math.sin(ang)
    G.leader(d, (hx, hy), (cx + r + 24, cy - r - 26), f"{s['n']}×φ{s['hole_d']} 周向均布 EQS  位置度 φ0.2", 18, -8)
    G.leader(d, (cx + rp * 0.7, cy + rp * 0.7), (cx + r + 24, cy + r * 0.5),
             f"分布圆 φ{s['pcd']}±0.1", 18, -8)
    d.text((cx - r, cy + r + 62), "Ra1.6", font=F(20), fill=0)
    d.text((cx - r, cy + r + 92), "未注倒角 C0.5", font=F(19), fill=0)


def section_c(d, s):
    g = GEO["C"]
    sx, sy, k = g["sx"], g["sy"], g["k"]
    w, h = s["D"] * k, s["t"] * k
    x0, y0, x1, y1 = sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2
    d.rectangle([x0, y0, x1, y1], outline=0, width=3)
    bi = s["d"] * k / 2
    d.rectangle([sx - bi, y0, sx + bi, y1], outline=0, width=3)
    for (ax0, ax1) in [(x0, sx - bi), (sx + bi, x1)]:
        for kk in range(-60, 140):
            xa = ax0 + kk * 13
            xb = xa + (y1 - y0)
            if xb < ax0 or xa > ax1:
                continue
            pa = (max(min(xa, ax1), ax0), y1 - (max(min(xa, ax1), ax0) - xa))
            pb = (max(min(xb, ax1), ax0), y0 + (xb - max(min(xb, ax1), ax0)))
            d.line([pa, pb], fill=95, width=1)
    if s["rf_h"] > 0:
        bh = max(5, s["rf_h"] * k)
        for (ax0, ax1) in [(x0, sx - bi), (sx + bi, x1)]:
            d.rectangle([ax0, y0 - bh, ax1, y0], outline=0, width=3)
        d.text((x1 + 8, y0 - bh - 24), f"RF {s['rf_h']}", font=F(19), fill=0)
    d.text((x0, y0 - 56), "A - A", font=F(23, True), fill=0)
    vdim_below(d, y0, y1, x1 + 26, f"{s['t']}±0.1")
    d.text((x0 - 4, y1 + 90), f"↗ {s['runout']:.2f}  A", font=F(19), fill=0)
    d.text((x1 - 56, y1 + 90), "Ra1.6", font=F(19), fill=0)


# ---------------------------------------------------------------- 装配
def draw_one(s, path):
    layout = s["layout"]
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    G.frame(d)
    d.text((72, 58 if layout == "B" else 32), "机械零件图",
           font=F(44, True) if layout == "B" else F(38, True), fill=0)
    if layout == "B":
        d.text((72, 120), f"零件名称：法兰盘    图号：{s['no']}    版本：{s['version']}    比例：{s['scale']}",
               font=F(22), fill=0)
        tech_b(d, s)
        front_b(d, s)
        section_b(d, s)
        title_b(d, s)
        d.text((70, 992), "模拟图纸 · 仅用于教学与算法评测 · 数值由参数生成（版式 B）", font=F(16), fill=150)
    else:
        d.text((72, 84), f"图号 {s['no']}　版本 {s['version']}　比例 {s['scale']}　零件名称 法兰盘",
               font=F(20), fill=0)
        tech_c(d, s)
        front_c(d, s)
        section_c(d, s)
        title_c(d, s)
        d.text((70, 1150), "模拟图纸 · 仅用于教学与算法评测 · 数值由参数生成（版式 C）", font=F(16), fill=150)

    if s["quality"] == "模糊扫描":
        img = img.convert("L").filter(ImageFilter.GaussianBlur(0.9)).rotate(0.45, fillcolor=250, expand=False).convert("RGB")
        px = img.load()
        rnd = random.Random(hash(s["no"]) & 0xFFFF)
        for _ in range(9000):
            x, y = rnd.randrange(W), rnd.randrange(H)
            r, g, b = px[x, y]
            v = max(0, min(255, r + rnd.randint(-26, 18)))
            px[x, y] = (v, v, v)
        path = path.with_suffix(".jpg")
        img.save(path, "JPEG", quality=72)
        return path
    if s["quality"] == "手机拍照":
        img = img.convert("RGB").rotate(-1.1, fillcolor=248, expand=False)
        img = img.filter(ImageFilter.GaussianBlur(1.15))
        overlay = Image.new("L", (W, H), 0)
        od = ImageDraw.Draw(overlay)
        for i in range(0, W, 4):
            od.rectangle([i, 0, i + 4, H], fill=int(26 * (1 - i / W)))
        white = Image.new("RGB", (W, H), (255, 250, 240))
        img = Image.composite(white, img, overlay.point(lambda v: v * 3))
        path = path.with_suffix(".jpg")
        img.save(path, "JPEG", quality=62)
        return path
    p = path.with_suffix(".png")
    img.save(p, "PNG")
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=".")
    ap.add_argument("--per", type=int, default=15, help="每个变体多少张")
    ap.add_argument("--seed", type=int, default=20261205)
    args = ap.parse_args()

    out = Path(args.out).resolve()
    (out / "images").mkdir(parents=True, exist_ok=True)
    (out / "gt").mkdir(parents=True, exist_ok=True)

    total = args.per * 2
    specs = G.build_specs(total, args.seed)
    for i, s in enumerate(specs):
        s["layout"] = "B" if i < args.per else "C"
        s["no"] = f"FLG-{101 + i:03d}"
        s["key_count"] = 0
    gts = [G.gt_of(s) for s in specs]
    for s, g in zip(specs, gts):
        s["key_count"] = g["key_dim_count"]

    made = []
    for s, g in zip(specs, gts):
        p = draw_one(s, out / "images" / f"{s['no']}_{s['version']}")
        (out / "gt" / f"{s['no']}_{s['version']}.json").write_text(
            json.dumps(g, ensure_ascii=False, indent=2), encoding="utf-8")
        made.append((s, g, p))
        print(f"{s['no']} 版式{s['layout']} {s['quality']} {s['material']} φ{s['D']}×{s['t']}")

    # 真值长表
    with open(out / f"真值_法兰盘{total}张.csv", "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["drawing_no", "field_key", "field_label", "is_key", "truth_status",
                    "truth_value", "truth_num", "truth_tol_upper", "truth_tol_lower",
                    "truth_unit", "图中依据", "备注"])
        for s, g, _ in made:
            for f in g["fields"]:
                w.writerow([g["drawing_no"], f["field_key"], f["field_label"],
                            "Y" if f["is_key"] else "N", f["truth_status"],
                            f["field_value"], "" if f["value_num"] is None else f["value_num"],
                            "" if f["tol_upper"] is None else f["tol_upper"],
                            "" if f["tol_lower"] is None else f["tol_lower"],
                            f["unit"] or "", f["basis"], f["note"]])

    # 清单（多一列"版式"）
    with open(out / f"图纸清单_法兰盘{total}张.csv", "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["图号", "版本", "客户编号", "零件名称", "材料牌号", "毛坯类型", "最大外形尺寸_mm",
                    "关键尺寸数", "最高公差等级", "表面粗糙度_Ra", "热处理", "表面处理",
                    "图纸格式", "图纸清晰度", "批量_件", "要求交期", "收图日期",
                    "工艺员", "审核", "批准", "版式"])
        for s, g, p in made:
            w.writerow([s["no"], s["version"], s["customer"], "法兰盘", s["material"], s["blank"],
                        f"φ{s['D']}×{s['t']}", g["key_dim_count"], s["it"], "1.6",
                        s["heat"], s["surface"], p.suffix.lstrip(".").upper(),
                        s["quality"], s["batch"], s["date"], s["date"],
                        s["engineer"], s["reviewer"], s["approver"], s["layout"]])

    print(f"\n完成：{total} 张（B {args.per} / C {args.per}）→ {out}")


if __name__ == "__main__":
    main()
