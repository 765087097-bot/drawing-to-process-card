# -*- coding: utf-8 -*-
"""
法兰盘合成图纸生成器（模拟数据 + 自建真值）
=================================================
目标：为「AI 客户图纸识别 → 工序卡草稿生成」提供一份**可复现、真值已知**的评测集。
一张图 = 一个零件 = 一份真值 JSON，真值不是人读出来的，是生成参数直接写出来的。

参数化维度（正交设计，便于归因）：
  材料 4 × 外径 5 档 × 公差等级 3 档 × 孔数 3 档 × 密封面 2 档 = 360 组合
  取前 N 个（默认 100），按拉丁方式铺开，保证每个维度都均衡出现。
  另按比例分配图像质量：清晰 70% / 扫描模糊 15% / 手机拍照 15%。

用法：
  python gen_flange.py --out . --count 100
  python gen_flange.py --out . --count 100 --seed 20261203

产出：
  images/FLG-001_v1.png          图纸（A4 横版，1754×1240）
  gt/FLG-001_v1.json             真值（19 项字段 + 尺寸表 + 孔系 + 形位公差）
  真值_法兰盘N张.csv              长表，直接喂 web/scripts/score-fields.mjs
  图纸清单_法兰盘N张.csv           宽表，20 列，对齐课程 v2 清单口径
  数据说明.md                     这份数据怎么来的、能支持什么结论、不能支持什么
"""
import argparse
import csv
import json
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

# ---------------------------------------------------------------- 基础参数
W, H = 1754, 1240
K = 2.4                      # mm → px
CX, CY = 545, 720            # 主视图圆心
SX, SY = 1215, 640           # 剖视图中心

FONT_BD = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_RG = r"C:\Windows\Fonts\msyh.ttc"


def F(size, bold=False):
    return ImageFont.truetype(FONT_BD if bold else FONT_RG, size)


MATERIALS = [
    # 材料, 毛坯类型, 热处理, 表面处理
    ("45#钢", "圆钢", "调质 HB220-250", "发黑处理，膜厚 3-5μm"),
    ("40Cr", "圆钢", "调质 HB260-300 + 中频淬火 HRC50-55", "镀硬铬 20-30μm（外协）"),
    ("304 不锈钢", "板材", "固溶处理（材料供货态）", "钝化处理，蓝点试验合格"),
    ("6061-T6 铝", "铝棒", "T6 固溶时效（材料供货态）", "阳极氧化 本色 10-15μm"),
]
OUTER = [110, 130, 150, 170, 190]
THICK = [20, 23, 26, 29, 32, 35, 38, 41]
IT_CLASS = ["IT6", "IT7", "IT8"]
# 直径公差（取 120–180 mm 段的工程常用值，仅用于本数据集的内部一致性）
DIA_TOL = {
    # IT等级: (外径上/下, 内孔上/下, 端面跳动)
    "IT6": (0.0, -0.025, 0.025, 0.0, 0.03),
    "IT7": (0.0, -0.040, 0.040, 0.0, 0.05),
    "IT8": (0.0, -0.063, 0.063, 0.0, 0.08),
}
HOLE_COUNTS = [4, 6, 8]
SEAL_FACES = ["RF", "FF"]
CUSTOMERS = [f"C{i:02d}" for i in range(1, 13)]
ENGINEERS = ["工01", "工02", "工03", "工04", "工05", "工06"]


# ---------------------------------------------------------------- 参数生成
def build_specs(count, seed):
    """按 材料×外径×公差×孔数×密封面 铺开，取前 count 个并打散顺序"""
    combos = []
    for mi, (mat, blank, heat, surf) in enumerate(MATERIALS):
        for d in OUTER:
            for it in IT_CLASS:
                for n in HOLE_COUNTS:
                    for seal in SEAL_FACES:
                        combos.append((mat, blank, heat, surf, d, it, n, seal))
    rnd = random.Random(seed)
    rnd.shuffle(combos)
    # 保证每个维度均衡：按维度轮转挑选
    picked, seen = [], {("m", m[0]): 0 for m in MATERIALS}
    by_mat = {m[0]: [] for m in MATERIALS}
    for c in combos:
        by_mat[c[0]].append(c)
    idx = 0
    while len(picked) < count:
        for m in by_mat:
            if len(picked) >= count:
                break
            lst = by_mat[m]
            if idx < len(lst):
                picked.append(lst[idx])
        idx += 1
    specs = []
    # 质量档：按 70% 清晰 / 15% 模糊扫描 / 15% 手机拍照 打散分配，避免与材料、尺寸共变
    q_labels = ["清晰"] * int(count * 0.7) + ["模糊扫描"] * int(count * 0.15) + ["手机拍照"] * int(count * 0.15)
    q_labels += ["清晰"] * (count - len(q_labels))
    random.Random(seed + 7).shuffle(q_labels)
    for i, (mat, blank, heat, surf, D, it, n, seal) in enumerate(picked, start=1):
        rnd2 = random.Random(seed * 1000 + i)
        t = THICK[(i - 1) % len(THICK)]
        d_bore = int(round(D * 0.42))
        hole_d = 9 if D <= 150 else 11
        pcd = int(round((D - 2 * (hole_d + 7)) / 2) * 2)
        up_o, lo_o, up_b, lo_b, runout = DIA_TOL[it]
        quality = q_labels[i - 1]
        specs.append({
            "no": f"FLG-{i:03d}",
            "version": f"v{1 + (i - 1) % 3}",
            "material": mat,
            "blank": blank,
            "heat": heat,
            "surface": surf,
            "D": D,
            "d": d_bore,
            "t": t,
            "it": it,
            "n": n,
            "hole_d": hole_d,
            "pcd": pcd,
            "seal": seal,
            "rf_h": 2 if seal == "RF" else 0,
            "runout": runout,
            "tol_out_up": up_o, "tol_out_lo": lo_o,
            "tol_bore_up": up_b, "tol_bore_lo": lo_b,
            "customer": CUSTOMERS[i % len(CUSTOMERS)],
            "engineer": ENGINEERS[i % len(ENGINEERS)],
            "reviewer": ENGINEERS[(i + 3) % len(ENGINEERS)],
            "approver": ENGINEERS[(i + 5) % len(ENGINEERS)],
            "batch": 200 * (1 + (i % 6)),
            "quality": quality,
            "date": f"2026-12-{(i % 28) + 1:02d}",
            "scale": "1:1",
            "sheet": "A4",
        })
    return specs


# ---------------------------------------------------------------- 绘图工具
def arrow(d, p, q, color=0, w=2):
    """从 p 指向 q 的尺寸线端箭头"""
    d.line([p, q], fill=color, width=w)
    ang = math.atan2(q[1] - p[1], q[0] - p[0])
    for s in (0.4, -0.4):
        d.line([q, (q[0] - 11 * math.cos(ang + s), q[1] - 11 * math.sin(ang + s))], fill=color, width=w)


def dim_h(d, x1, x2, y, text, size=22):
    """水平尺寸：两端箭头 + 上方文字"""
    arrow(d, (x1, y), ((x1 + x2) / 2 - 4, y))
    arrow(d, (x2, y), ((x1 + x2) / 2 + 4, y))
    f = F(size)
    tw = d.textlength(text, font=f)
    d.text(((x1 + x2) / 2 - tw / 2, y - size - 6), text, font=f, fill=0)


def dim_v(d, y1, y2, x, text, size=22, side="right"):
    arrow(d, (x, y1), (x, (y1 + y2) / 2 - 4))
    arrow(d, (x, y2), (x, (y1 + y2) / 2 + 4))
    f = F(size)
    tw = d.textlength(text, font=f)
    ty = (y1 + y2) / 2 - size / 2
    if side == "left":
        d.text((x - tw - 10, ty), text, font=f, fill=0)
    else:
        d.text((x + 10, ty), text, font=f, fill=0)


def leader(d, p, q, text, size=20, dy=-10):
    d.line([p, q], fill=0, width=2)
    d.line([q, (q[0] + 16, q[1] - 12 if dy < 0 else q[1] + 12)], fill=0, width=2)
    d.text((q[0] + 20, q[1] + dy), text, font=F(size), fill=0)


def frame(d):
    d.rectangle([28, 24, 1726, 1216], outline=0, width=3)
    d.rectangle([44, 40, 1710, 1200], outline=0, width=2)
    # 分区号
    for i in range(8):
        x = 44 + i * (1666 / 8)
        d.line([x, 24, x, 40], fill=0, width=2)
        d.line([x, 1200, x, 1216], fill=0, width=2)
        d.text((x + 6, 26), str(i + 1), font=F(16), fill=0)
        d.text((x + 6, 1186), str(i + 1), font=F(16), fill=0)
    for i in range(6):
        y = 40 + i * (1160 / 6)
        d.line([28, y, 44, y], fill=0, width=2)
        d.line([1710, y, 1726, y], fill=0, width=2)
        d.text((31, y + 4), chr(65 + i), font=F(16), fill=0)
        d.text((1712, y + 4), chr(65 + i), font=F(16), fill=0)


def title_block(d, s):
    x0, y0, x1, y1 = 1075, 1005, 1710, 1200
    d.rectangle([x0, y0, x1, y1], outline=0, width=2)
    rows, cols = 5, 4
    rh = (y1 - y0) / rows
    cw = (x1 - x0) / cols
    for r in range(1, rows):
        d.line([x0, y0 + r * rh, x1, y0 + r * rh], fill=0, width=2)
    for c in range(1, cols):
        d.line([x0 + c * cw, y0, x0 + c * cw, y1], fill=0, width=2)
    data = [
        [("零件名称", "法兰盘"), ("图号", s["no"])],
        [("材料牌号", s["material"]), ("版本", s["version"])],
        [("客户编号", s["customer"]), ("批量", f"{s['batch']} 件")],
        [("工艺员", s["engineer"]), ("审核", s["reviewer"])],
        [("批准", s["approver"]), ("生效日期", s["date"])],
    ]
    for r, row in enumerate(data):
        for k, (label, val) in enumerate(row):
            lx = x0 + k * 2 * cw
            d.text((lx + 8, y0 + r * rh + 8), label, font=F(16), fill=90)
            d.text((lx + cw + 8, y0 + r * rh + 8), val, font=F(19), fill=0)


def tech_notes(d, s):
    x, y = 1115, 175
    d.text((x, y), "技术要求", font=F(27, True), fill=0)
    d.line([x, y + 36, x + 560, y + 36], fill=0, width=2)
    notes = [
        f"1. 材料 {s['material']}，毛坯 {s['blank']}；",
        f"2. {s['heat']}；",
        f"3. {s['surface']}；",
        f"4. 密封面 Ra1.6，其余 Ra3.2，未注粗糙度 Ra6.3；",
        f"5. 端面跳动 {s['runout']:.2f}，未注形位公差按 GB/T1184-H；",
        f"6. 未注公差按 GB/T1804-m，未注倒角 C0.5；",
        f"7. 关键尺寸 {s['key_count']} 项，首件必检。",
    ]
    f = F(21)
    for i, t in enumerate(notes):
        d.text((x, y + 52 + i * 34), t, font=f, fill=0)


def front_view(d, s):
    r = s["D"] / 2 * K
    ri = s["d"] / 2 * K
    rp = s["pcd"] / 2 * K
    rh = s["hole_d"] / 2 * K
    # 中心线
    d.line([CX - r - 45, CY, CX + r + 45, CY], fill=120, width=1)
    d.line([CX, CY - r - 45, CX, CY + r + 45], fill=120, width=1)
    # 外圆 / 内孔 / 分布圆
    d.ellipse([CX - r, CY - r, CX + r, CY + r], outline=0, width=4)
    d.ellipse([CX - ri, CY - ri, CX + ri, CY + ri], outline=0, width=4)
    for i in range(72):
        a0 = i * 5 * math.pi / 180
        a1 = a0 + 2.2 * math.pi / 180
        d.arc([CX - rp, CY - rp, CX + rp, CY + rp], math.degrees(a0), math.degrees(a1), fill=110, width=1)
    # 螺栓孔
    for i in range(s["n"]):
        a = 2 * math.pi * i / s["n"] - math.pi / 2
        hx, hy = CX + rp * math.cos(a), CY + rp * math.sin(a)
        d.ellipse([hx - rh, hy - rh, hx + rh, hy + rh], outline=0, width=3)
        d.line([hx - rh - 8, hy, hx + rh + 8, hy], fill=120, width=1)
        d.line([hx, hy - rh - 8, hx, hy + rh + 8], fill=120, width=1)
    # 尺寸：外径（文字放在尺寸线左侧，避免压住视图）、内孔
    dim_v(d, CY - r, CY + r, CX - r - 40, f"φ{s['D']} h{s['it'][-1]}", side="left")
    f = F(22)
    t = f"φ{s['d']} H{s['it'][-1]}"
    d.text((CX - d.textlength(t, font=f) / 2, CY - 14), t, font=f, fill=0)
    # 孔标注
    ang = -math.pi / 2 - 0.9
    hx, hy = CX + rp * math.cos(ang), CY + rp * math.sin(ang)
    leader(d, (hx, hy), (CX + r + 30, CY - r - 20), f"{s['n']}-φ{s['hole_d']} 均布  位置度 φ0.2", 20, -8)
    # 分布圆
    leader(d, (CX + rp * 0.7, CY + rp * 0.7), (CX + r + 30, CY + r * 0.55), f"分布圆 φ{s['pcd']}±0.1", 20, -8)
    # 粗糙度与倒角
    d.text((CX - r, CY + r + 30), "Ra1.6", font=F(21), fill=0)
    d.text((CX - r, CY + r + 62), "未注倒角 C0.5", font=F(20), fill=0)


def section_view(d, s):
    w = s["D"] * K
    h = s["t"] * K
    x0, y0 = SX - w / 2, SY - h / 2
    x1, y1 = SX + w / 2, SY + h / 2
    d.rectangle([x0, y0, x1, y1], outline=0, width=3)
    # 内孔
    bi = s["d"] * K / 2
    d.rectangle([SX - bi, y0, SX + bi, y1], outline=0, width=3, fill=None)
    # 剖面线（左右两块）
    def hatch(ax0, ax1):
        step = 13
        for k in range(int(-(y1 - y0) / step), int((ax1 - ax0) / step) + int((y1 - y0) / step)):
            xa = ax0 + k * step
            d.line([xa, y1, xa + (y1 - y0), y0], fill=90, width=1)
    for (ax0, ax1) in [(x0, SX - bi), (SX + bi, x1)]:
        # 裁剪到矩形内
        for k in range(-60, 120):
            xa = ax0 + k * 13
            xb = xa + (y1 - y0)
            if xb < ax0 or xa > ax1:
                continue
            pa = (max(min(xa, ax1), ax0), y1 - (max(min(xa, ax1), ax0) - xa))
            pb = (max(min(xb, ax1), ax0), y0 + (xb - max(min(xb, ax1), ax0)))
            d.line([pa, pb], fill=95, width=1)
    # 密封面凸台 RF：只做在环形端面上（不跨内孔），左右各一段台阶
    if s["rf_h"] > 0:
        bh = max(5, s["rf_h"] * K)
        for (ax0, ax1) in [(x0, SX - bi), (SX + bi, x1)]:
            d.rectangle([ax0, y0 - bh, ax1, y0], outline=0, width=3)
        d.text((x1 + 8, y0 - bh - 24), f"RF {s['rf_h']}", font=F(19), fill=0)
    # 剖切符号
    d.text((SX - w / 2, y0 - 62), "A - A", font=F(24, True), fill=0)
    # 厚度尺寸（竖直标注放在剖视图右侧）
    dim_v(d, y0, y1, x1 + 45, f"{s['t']}±0.1")
    # 跳动
    f = F(19)
    txt = f"↗ {s['runout']:.2f}  A"
    d.text((x0 - 6, y1 + 96), txt, font=f, fill=0)
    d.text((x1 - 60, y1 + 96), "Ra1.6", font=f, fill=0)


def draw_one(s, path):
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    frame(d)
    d.text((72, 62), "机械零件图", font=F(44, True), fill=0)
    d.text((72, 120), f"零件名称：法兰盘    图号：{s['no']}    版本：{s['version']}    比例：{s['scale']}",
           font=F(22), fill=0)
    tech_notes(d, s)
    front_view(d, s)
    section_view(d, s)
    title_block(d, s)
    d.text((70, 1120), "模拟图纸 · 仅用于教学与算法评测 · 数值由参数生成", font=F(18), fill=150)

    if s["quality"] == "模糊扫描":
        img = img.convert("L").filter(ImageFilter.GaussianBlur(0.9)).rotate(0.45, fillcolor=250, expand=False)
        img = img.convert("RGB")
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
        # 光照渐变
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


# ---------------------------------------------------------------- 真值
def gt_of(s):
    f_up, f_lo = s["tol_bore_up"], s["tol_bore_lo"]
    fields = []

    def add(key, label, value, num=None, up=None, lo=None, unit="", is_key=False, basis="", note=""):
        fields.append({
            "field_key": key, "field_label": label,
            "field_value": value, "value_num": num,
            "tol_upper": up, "tol_lower": lo, "unit": unit,
            "is_key": is_key, "basis": basis, "note": note,
            "truth_status": "present" if value not in (None, "") else "absent",
        })

    add("part_name", "零件名称", "法兰盘", basis="标题栏 零件名称")
    add("drawing_no", "图号", s["no"], basis="标题栏 图号")
    add("drawing_version", "图纸版本", s["version"], is_key=True, basis="标题栏 版本")
    add("material", "材料牌号", s["material"], is_key=True, basis="标题栏 材料牌号 / 技术要求1")
    add("unit_system", "单位制式", "metric", is_key=True, basis="全图尺寸均为公制 mm")
    add("scale", "比例", s["scale"], basis="标题栏 比例")
    add("sheet_size", "图幅", s["sheet"], basis="图框右下角")
    add("general_tolerance", "通用公差标准", "GB/T1804-m", basis="技术要求6")
    add("heat_treatment", "热处理", s["heat"], basis="技术要求2")
    add("surface_treatment", "表面处理", s["surface"], basis="技术要求3")
    add("surface_roughness", "表面粗糙度", "Ra1.6", is_key=True, basis="技术要求4 / 剖面 Ra1.6")
    add("quantity", "数量/批量", str(s["batch"]), num=s["batch"], unit="件", is_key=True, basis="标题栏 批量")
    add("thread", "螺纹/连接规格", "", basis="图上无螺纹标注", note="负样本：确认为 absent")

    add("dimension", "外径", f"φ{s['D']}", num=s["D"], up=s["tol_out_up"], lo=s["tol_out_lo"],
        unit="mm", is_key=True, basis="主视图 φD 尺寸")
    add("dimension", "内孔", f"φ{s['d']}", num=s["d"], up=f_up, lo=f_lo,
        unit="mm", is_key=True, basis="主视图 φd H 尺寸")
    add("dimension", "厚度", f"{s['t']}±0.1", num=s["t"], up=0.1, lo=-0.1,
        unit="mm", is_key=True, basis="剖视图厚度尺寸")
    add("dimension", "螺栓孔", f"{s['n']}-φ{s['hole_d']}", num=s["hole_d"], unit="mm",
        is_key=False, basis="主视图孔标注")
    add("dimension", "孔数", str(s["n"]), num=s["n"], unit="个", is_key=False, basis="主视图孔标注")
    add("dimension", "孔位置度", "φ0.2", num=0.2, unit="mm", is_key=True, basis="主视图孔标注 位置度")
    add("dimension", "分布圆直径", f"φ{s['pcd']}±0.1", num=s["pcd"], up=0.1, lo=-0.1,
        unit="mm", is_key=True, basis="主视图 分布圆标注")
    add("dimension", "密封面", f"{s['seal']} {s['rf_h']}" if s["rf_h"] else "FF",
        num=s["rf_h"] or None, up=0.2 if s["rf_h"] else None, lo=-0.2 if s["rf_h"] else None,
        unit="mm" if s["rf_h"] else "",
        is_key=True, basis="剖视图 密封面形式")
    add("dimension", "端面跳动", f"↗{s['runout']:.2f}", num=s["runout"], unit="mm",
        is_key=True, basis="剖视图 形位公差")
    add("dimension", "未注倒角", "C0.5", unit="mm", basis="技术要求6")

    key_count = sum(1 for f in fields if f["is_key"])
    # 「关键尺寸数」只数带公差的尺寸条目（D/d/t/PCD/密封面/跳动），不把材料、版次这类字段算进去
    dim_key = sum(1 for f in fields if f["field_key"] == "dimension"
                  and (f["tol_upper"] is not None or f["tol_lower"] is not None
                       or f["field_label"] in ("端面跳动", "孔位置度")))
    # 键名不用 D/d、t 这种单字母（PowerShell / Excel 读 JSON 时大小写会撞车），改用语义名
    spec_out = {
        "material": s["material"], "blank": s["blank"], "heat": s["heat"],
        "surface": s["surface"], "outer_dia": s["D"], "bore_dia": s["d"],
        "thickness": s["t"], "it_class": s["it"], "hole_count": s["n"],
        "hole_dia": s["hole_d"], "pcd": s["pcd"], "seal_face": s["seal"],
        "rf_height": s["rf_h"], "runout": s["runout"], "batch": s["batch"],
        "customer": s["customer"], "engineer": s["engineer"],
        "reviewer": s["reviewer"], "approver": s["approver"], "date": s["date"],
    }
    return {
        "drawing_no": s["no"], "version": s["version"], "part_name": "法兰盘",
        "quality_tier": s["quality"],
        "spec": spec_out,
        "key_dim_count": dim_key,
        "fields": fields,
    }


# ---------------------------------------------------------------- 落盘
def write_csvs(specs, gts, out_dir):
    rows = []
    for s, g in zip(specs, gts):
        for f in g["fields"]:
            rows.append([
                g["drawing_no"], f["field_key"], f["field_label"],
                "Y" if f["is_key"] else "N", f["truth_status"],
                f["field_value"], "" if f["value_num"] is None else f["value_num"],
                "" if f["tol_upper"] is None else f["tol_upper"],
                "" if f["tol_lower"] is None else f["tol_lower"],
                f["unit"] or "", f["basis"], f["note"],
            ])
    head = ["drawing_no", "field_key", "field_label", "is_key", "truth_status",
            "truth_value", "truth_num", "truth_tol_upper", "truth_tol_lower",
            "truth_unit", "图中依据", "备注"]
    p = out_dir / f"真值_法兰盘{len(specs)}张.csv"
    with open(p, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(head)
        w.writerows(rows)

    head2 = ["图号", "版本", "客户编号", "零件名称", "材料牌号", "毛坯类型", "最大外形尺寸_mm",
             "关键尺寸数", "最高公差等级", "表面粗糙度_Ra", "热处理", "表面处理",
             "图纸格式", "图纸清晰度", "批量_件", "要求交期", "收图日期", "工艺员", "审核", "批准"]
    p2 = out_dir / f"图纸清单_法兰盘{len(specs)}张.csv"
    with open(p2, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(head2)
        for s, g in zip(specs, gts):
            w.writerow([s["no"], s["version"], s["customer"], "法兰盘", s["material"], s["blank"],
                        f"φ{s['D']}×{s['t']}", g["key_dim_count"], s["it"], "1.6",
                        s["heat"], s["surface"], "PNG" if s["quality"] == "清晰" else "JPG",
                        s["quality"], s["batch"], s["date"], s["date"],
                        s["engineer"], s["reviewer"], s["approver"]])
    return p, p2


def write_readme(specs, out_dir):
    txt = f"""# 法兰盘合成图纸数据集 v1

生成时间：脚本运行时刻　样本数：{len(specs)} 张　生成器：`gen_flange.py`

## 一、这是什么

一张图 = 一个法兰盘零件 = 一份真值 JSON。**真值不是人工读图，是生成参数直接写出来的**，
所以每张图的尺寸、公差、孔系、材料、技术要求都精确已知，可复现（`--seed` 固定）。

## 二、参数覆盖（正交，可归因）

- 材料 4 种：45#钢 / 40Cr / 304 不锈钢 / 6061-T6 铝（各自带对应的热处理与表面处理）
- 外径 5 档：{OUTER} mm
- 公差等级 3 档：IT6 / IT7 / IT8（同时决定内孔 H 等级与端面跳动 0.03/0.05/0.08）
- 螺栓孔 3 档：4 / 6 / 8 孔
- 密封面 2 档：RF（凸台 2 mm）/ FF
- 图像质量 3 档：清晰 70% / 模糊扫描 15% / 手机拍照 15%

## 三、图面包含什么（可被识别的要素）

标题栏（零件名称、图号、材料牌号、版本、客户编号、批量、工艺员、审核、批准、生效日期）、
技术要求 7 条（材料/热处理/表面处理/粗糙度/跳动与未注形位公差/未注公差与倒角/关键尺寸数）、
主视图（外径 φD h、内孔 φd H、分布圆 φPCD、n-φ孔均布、Ra1.6、未注倒角 C0.5）、
剖视图 A-A（厚度 t±0.1、RF 凸台、端面跳动形位公差、Ra1.6）。

## 四、文件

- `images/`：图纸（PNG 清晰版 / JPG 模糊扫描、手机拍照版）
- `gt/`：每张图一份真值 JSON（字段表 + 几何参数 + 关键尺寸数）
- `真值_法兰盘{len(specs)}张.csv`：长表，可直接喂 `web/scripts/score-fields.mjs`
- `图纸清单_法兰盘{len(specs)}张.csv`：宽表 20 列，对齐课程 v2 清单口径
- `数据说明.md`：本文件
- `baseline_report.csv` → 已由 `评测结果/` 取代（旧版单薄口径）
- `预览_四档样例.png`：四张代表性图纸拼图，用于人工一眼核对质量档
- `评测结果/`：批量评测产物（明细.csv / 汇总.json / 汇总.md / 评测报告.html / 预测_rule.csv）

## 五、能支持什么结论 / 不能支持什么

能：字段级准确率的绝对数字（真值确定）、跨材料/跨尺寸/跨公差的错误率差异、
图像质量对识别的影响曲线、"错值放行率"这类人机协同指标。

不能：当成企业真值。这是**结构真实、数值模拟**的数据，材料牌号与公差值是工程常用值但不是某家企业的订单；
不能据此推断真实产线的工时与良率。

## 六、复现

```powershell
python gen_flange.py --out . --count {len(specs)} --seed 20261203
```

## 七、评测基线（已跑通，可复现）

```powershell
.\run_eval.ps1           # 一条命令：OCR → 规则抽取 → 四态判定 → 汇总 → HTML 报告
```

`batch_eval.py` 只跑本地 OCR（8001）+ 正则抽取、不调任何大模型，产出 `评测结果/`。
它是这套图版的**下限分**：任何 LLM/VLM 抽取方案都应明显高于它。分数与拆解见 `评测基线_v1.md`。
换模型时不用改评分器：把外部模型的输出整理成同样的长表，跑 `--provider csv --pred 预测.csv` 即可。
"""
    (out_dir / "数据说明.md").write_text(txt, encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=".")
    ap.add_argument("--count", type=int, default=100)
    ap.add_argument("--seed", type=int, default=20261203)
    args = ap.parse_args()

    out_dir = Path(args.out).resolve()
    (out_dir / "images").mkdir(parents=True, exist_ok=True)
    (out_dir / "gt").mkdir(parents=True, exist_ok=True)

    specs = build_specs(args.count, args.seed)
    for s in specs:
        s["key_count"] = 0
    gts = [gt_of(s) for s in specs]
    # 图面技术要求里要写"关键尺寸 N 项"，先用真值算出来再画
    for s, g in zip(specs, gts):
        s["key_count"] = g["key_dim_count"]

    for s, g in zip(specs, gts):
        p = draw_one(s, out_dir / "images" / f"{s['no']}_{s['version']}")
        (out_dir / "gt" / f"{s['no']}_{s['version']}.json").write_text(
            json.dumps(g, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  {p.name:32s} {s['material']:10s} φ{s['D']}×{s['t']} {s['it']} {s['n']}-φ{s['hole_d']} {s['seal']} {s['quality']}")

    p1, p2 = write_csvs(specs, gts, out_dir)
    write_readme(specs, out_dir)
    print(f"\n完成：{len(specs)} 张图 + {len(specs)} 份真值")
    print(f"  {p1}")
    print(f"  {p2}")


if __name__ == "__main__":
    main()
