# -*- coding: utf-8 -*-
"""
GT 三方对比与人工复核工作表构建脚本（只读源数据，不修改任何已有文件）。

输入（只读）：
  _work/gt/<图号>.csv            顶层主模板（AI 预填/AI 复核回流版）
  _work/gt/k1/<图号>.csv         k1-reviewer 独立复核版
  _work/gt/prefill/<图号>.csv    gt-prefill 中间预填版

输出（仅写入本目录 adjudication/）：
  diff_three_way.csv / diff_three_way.json   逐字段三方分歧清单
  adjudication_sheet.csv / adjudication_sheet.xlsx  人工复核工作表

纪律：本脚本不产生任何新的 truth_value；不确定项一律标注 needs_human=1，
      真值留空，由人工对照图纸裁决。
"""
import csv
import json
import os
import re
import unicodedata
from collections import OrderedDict

import openpyxl
from openpyxl.styles import Font, Alignment
from openpyxl.utils import get_column_letter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
GT_DIR = os.path.join(ROOT, "_work", "gt")
K1_DIR = os.path.join(GT_DIR, "k1")
PREFILL_DIR = os.path.join(GT_DIR, "prefill")

DRAWINGS = [
    {
        "key": "BD-001558-B2",
        "csv": "BD-001558-B2.csv",
        "file_name": "DWG-0001_p1.png",
    },
    {
        "key": "RJ-M36-Insert",
        "csv": "RJ-M36-Insert.csv",
        "file_name": "DWG-0002_p1.png",
    },
    {
        "key": "RJ-M36-Insert-2",
        "csv": "RJ-M36-Insert-2.csv",
        "file_name": "DWG-0003_p1.png",
    },
]

IMG_DIR = os.path.join(
    ROOT, "AI原生人才计划", "飞沃-客户图纸图像数据集-脱敏版-v0.1",
    "飞沃-客户图纸图像数据集-脱敏版-v0.1", "图纸图像",
)
OCR_DIR = os.path.join(ROOT, "data", "drawings_public", "drawing_text", "pages")

FIELDS = ["presence", "truth_value", "truth_num", "tol_upper", "tol_lower", "unit"]


# ---------- 解析 ----------

def read_csv(path):
    if not os.path.exists(path):
        return []
    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    out = []
    for r in rows:
        if not any((v or "").strip() for v in r.values()):
            continue
        out.append({k: (v or "").strip() for k, v in r.items()})
    return out


# ---------- 归一化（与 compare_k1.mjs 口径对齐） ----------

def norm_text(v):
    s = unicodedata.normalize("NFKC", str(v or ""))
    s = re.sub(r"(\d),(\d)", r"\1.\2", s)   # 欧洲小数逗号 -> 点
    s = re.sub(r"[×xX]", "x", s)
    s = re.sub(r"\s+", "", s)
    return s.lower()


def to_num(v):
    s = str(v or "").strip().replace(",", "")
    if s == "":
        return None
    try:
        n = float(s)
        return n if n == n and n not in (float("inf"), float("-inf")) else None
    except ValueError:
        return None


def num_eq(a, b):
    if a is None and b is None:
        return True
    if a is None or b is None:
        return False
    return abs(a - b) < 1e-6


def tol_eq(a, b):
    """公差：空与 0 视为同一含义（未注公差 = 0 偏差），与 compare_k1.mjs 一致。"""
    na, nb = to_num(a), to_num(b)
    na = 0.0 if na is None else na
    nb = 0.0 if nb is None else nb
    return abs(na - nb) < 1e-6


def norm_presence(v):
    s = norm_text(v)
    return {"unreadable": "illegible"}.get(s, s)


def row_equal(a, b):
    if a is None or b is None:
        return False
    if norm_presence(a["presence"]) != norm_presence(b["presence"]):
        return False
    if norm_text(a["truth_value"]) != norm_text(b["truth_value"]):
        return False
    if not num_eq(to_num(a["truth_num"]), to_num(b["truth_num"])):
        return False
    if not tol_eq(a["tol_upper"], b["tol_upper"]):
        return False
    if not tol_eq(a["tol_lower"], b["tol_lower"]):
        return False
    if norm_text(a["unit"]) != norm_text(b["unit"]):
        return False
    return True


def dim_keys(r):
    keys = []
    n = to_num(r["truth_num"])
    if n is not None:
        up = to_num(r["tol_upper"]) or 0.0
        lo = to_num(r["tol_lower"]) or 0.0
        keys.append("d:%.3f|%.3f|%.3f" % (n, up, lo))
        keys.append("n:%.3f" % n)
    t = norm_text(r["truth_value"])
    if t:
        keys.append("v:" + t)
    return keys


def field_diffs(a, b):
    """返回两侧不一致的字段名列表（归一化后比较）。"""
    if a is None or b is None:
        return ["<row-missing>"]
    diffs = []
    if norm_presence(a["presence"]) != norm_presence(b["presence"]):
        diffs.append("presence")
    if norm_text(a["truth_value"]) != norm_text(b["truth_value"]):
        diffs.append("truth_value")
    if not num_eq(to_num(a["truth_num"]), to_num(b["truth_num"])):
        diffs.append("truth_num")
    if not tol_eq(a["tol_upper"], b["tol_upper"]):
        diffs.append("tol_upper")
    if not tol_eq(a["tol_lower"], b["tol_lower"]):
        diffs.append("tol_lower")
    if norm_text(a["unit"]) != norm_text(b["unit"]):
        diffs.append("unit")
    return diffs


def match_dims(a_rows, b_rows):
    """按值对齐尺寸行；返回 {a_idx: b_idx}，未匹配的 a/b 索引集合。"""
    pairs = {}
    b_used = set()
    for i, a in enumerate(a_rows):
        ak = dim_keys(a)
        for k in ak:
            hit = None
            for j, b in enumerate(b_rows):
                if j in b_used:
                    continue
                if k in dim_keys(b):
                    hit = j
                    break
            if hit is not None:
                pairs[i] = hit
                b_used.add(hit)
                break
    a_left = {i for i in range(len(a_rows)) if i not in pairs}
    b_left = {j for j in range(len(b_rows)) if j not in b_used}
    return pairs, a_left, b_left


def split_rows(rows):
    fixed, dims = OrderedDict(), []
    for r in rows:
        if r["field_key"] == "dimension":
            dims.append(r)
        elif r["field_key"] not in fixed:
            fixed[r["field_key"]] = r
    return fixed, dims


# ---------- 主流程 ----------

TEXT_ONLY = {"truth_value"}
STRUCT = {"presence", "truth_num", "tol_upper", "tol_lower", "unit"}


def classify(d_tk, d_tp, d_kp, t_present, k_present, p_present):
    """返回 (状态码, needs_human, 理由)。d_* 为两侧差异字段列表。"""
    present = [n for n, ok in (("顶层", t_present), ("k1", k_present), ("预填", p_present)) if ok]

    def struct(diffs):
        return [x for x in diffs if x in STRUCT]

    if len(present) == 3:
        if not d_tk and not d_tp and not d_kp:
            return "AGREE_ALL", 0, "三方在 presence/数值/公差/单位/文本上一致，可直接采信。"
        if not struct(d_tk) and not struct(d_tp) and not struct(d_kp):
            return "TEXT_VARIANT", 0, "数值/公差/单位/presence 一致，仅 truth_value 写法或详略不同；仲裁时统一图上原文写法即可，不构成数值分歧。"
        eq_tk, eq_tp, eq_kp = not d_tk, not d_tp, not d_kp
        if eq_tp and not eq_tk and not eq_kp:
            return "MAJORITY_TWO", 1, "顶层与预填一致，k1 复核存疑；两方一致不等于真值，须人工对照图纸仲裁。"
        if eq_tk and not eq_tp and not eq_kp:
            return "MAJORITY_TWO", 1, "顶层与 k1 一致，预填存疑；须人工对照图纸仲裁。"
        if eq_kp and not eq_tk and not eq_tp:
            return "MAJORITY_TWO", 1, "k1 与预填一致，顶层存疑；须人工对照图纸仲裁。"
        return "DISAGREE_ALL", 1, "三方在结构字段（数值/公差/单位/presence）上互异，必须人工仲裁。"

    if len(present) == 2:
        others = {"顶层", "k1", "预填"} - set(present)
        miss = list(others)[0]
        diff = d_tk if t_present and k_present else (d_tp if t_present and p_present else d_kp)
        if set(present) == {"顶层", "预填"}:
            if not struct(diff):
                return "NOT_REVIEWED_K1", 0, "k1 复核范围外（非 K1 字段或抽检未覆盖），顶层与预填结构一致%s；未经独立人工复核，采信度受限。" % ("，仅写法不同" if diff else "")
            return "TOP_PREFILL_DIFF", 1, "k1 未覆盖，且顶层与预填结构不一致；须人工核查主模板相对预填的改动是否成立。"
        if not diff:
            return "MAJORITY_TWO", 1, "仅 %s 有记录且一致，%s 缺行；两方一致不等于真值，须人工确认缺行性质后仲裁。" % ("+".join(present), miss)
        if not struct(diff):
            return "TEXT_VARIANT", 0, "仅 %s 有记录，结构字段一致、仅 truth_value 写法不同；%s 缺行，仲裁时确认写法并补覆盖范围。" % ("+".join(present), miss)
        return "TWO_WAY_DIFF", 1, "%s 两方记录结构不一致，且 %s 缺行无法佐证；须人工对照图纸仲裁。" % ("+".join(present), miss)

    if len(present) == 1:
        only = present[0]
        if only == "顶层":
            return "TOP_ONLY", 1, "仅顶层主模板有此行，预填与 k1 均无；须人工确认是补录行还是误增行。"
        if only == "k1":
            return "K1_ONLY", 1, "仅 k1 复核有此行（候选漏字段）；须人工对照图纸确认顶层是否漏标。"
        return "PREFILL_ONLY", 1, "仅预填有此行，主模板未收录；须人工确认是模板漏行还是预填误增。"
    return "UNMATCHABLE", 1, "尺寸行无法按公称值/文本稳定对齐，键不稳定，须人工按图纸位置逐行核对。"


def build():
    records = []
    stats = {}

    for d in DRAWINGS:
        top = read_csv(os.path.join(GT_DIR, d["csv"]))
        k1 = read_csv(os.path.join(K1_DIR, d["csv"]))
        pre = read_csv(os.path.join(PREFILL_DIR, d["csv"]))

        t_fix, t_dim = split_rows(top)
        k_fix, k_dim = split_rows(k1)
        p_fix, p_dim = split_rows(pre)

        # 固定字段按 field_key 对齐
        k_fix_pairs = {k: k_fix[k] for k in t_fix if k in k_fix}
        p_fix_pairs = {k: p_fix[k] for k in t_fix if k in p_fix}

        # 尺寸按值对齐：k1 <-> top 与 top <-> prefill 各自独立匹配，避免顺序贪心连锁漏配
        k2t, k_left, _ = match_dims(k_dim, t_dim)
        t2p, _, p_left = match_dims(t_dim, p_dim)
        p_left_orig = set(p_left)

        file_path = os.path.join(IMG_DIR, d["file_name"])
        ocr_path = os.path.join(OCR_DIR, "feiwu__" + d["file_name"].replace(".png", ".txt"))
        img_exists = os.path.exists(file_path)
        ocr_exists = os.path.exists(ocr_path)

        def evidence(r):
            if not r:
                return ""
            return r.get("note", "")

        def page_region(r_top, r_k1, r_pre):
            for r in (r_top, r_k1, r_pre):
                if r and r.get("note"):
                    return r["note"]
            return ""

        def emit(t_row, k_row, p_row, anchor):
            d_tk = field_diffs(t_row, k_row) if (t_row and k_row) else (["<row-missing>"] if (t_row or k_row) else [])
            d_tp = field_diffs(t_row, p_row) if (t_row and p_row) else (["<row-missing>"] if (t_row or p_row) else [])
            d_kp = field_diffs(k_row, p_row) if (k_row and p_row) else (["<row-missing>"] if (k_row or p_row) else [])
            status, needs_human, reason = classify(
                d_tk, d_tp, d_kp,
                t_row is not None, k_row is not None, p_row is not None,
            )
            t = t_row or {}
            k = k_row or {}
            p = p_row or {}
            rec = OrderedDict()
            rec["drawing_id"] = t.get("drawing_id") or k.get("drawing_id") or p.get("drawing_id")
            rec["drawing_no"] = t.get("drawing_no") or k.get("drawing_no") or p.get("drawing_no")
            rec["file_name"] = d["file_name"]
            rec["image_path"] = file_path if img_exists else ""
            rec["image_found"] = "yes" if img_exists else "no"
            rec["ocr_text_path"] = ocr_path if ocr_exists else ""
            rec["anchor"] = anchor
            rec["field_key"] = t.get("field_key") or k.get("field_key") or p.get("field_key")
            rec["field_label"] = t.get("field_label") or k.get("field_label") or p.get("field_label")
            rec["is_key"] = t.get("is_key") or k.get("is_key") or p.get("is_key")
            rec["seq_top"] = t.get("seq", "")
            rec["seq_k1"] = k.get("seq", "")
            rec["seq_prefill"] = p.get("seq", "")
            for f in FIELDS:
                rec[f + "_top"] = t.get(f, "")
                rec[f + "_k1"] = k.get(f, "")
                rec[f + "_prefill"] = p.get(f, "")
            rec["note_top"] = evidence(t_row)
            rec["note_k1"] = evidence(k_row)
            rec["note_prefill"] = evidence(p_row)
            rec["page_region"] = page_region(t_row, k_row, p_row)
            rec["diff_fields_top_k1"] = ";".join(d_tk)
            rec["diff_fields_top_prefill"] = ";".join(d_tp)
            rec["diff_fields_k1_prefill"] = ";".join(d_kp)
            rec["status"] = status
            rec["needs_human"] = needs_human
            rec["reason"] = reason
            records.append(rec)

        # 1) 顶层固定字段
        for key, t_row in t_fix.items():
            emit(t_row, k_fix.get(key), p_fix.get(key), "fixed")
        # 2) 顶层尺寸行
        k_row_by_t = {t: k_dim[k] for k, t in k2t.items()}
        p_row_by_t = {t: p_dim[j] for t, j in t2p.items()}
        for i, t_row in enumerate(t_dim):
            emit(t_row, k_row_by_t.get(i), p_row_by_t.get(i), "dimension")
        # 3) k1 独有固定字段
        for key, k_row in k_fix.items():
            if key not in t_fix:
                emit(None, k_row, p_fix.get(key), "fixed")
        # 4) k1 独有尺寸（尝试挂到剩余 prefill 行作附注）
        for i in k_left:
            k_row = k_dim[i]
            p_row = None
            for j in list(p_left_orig):
                if set(dim_keys(k_row)) & set(dim_keys(p_dim[j])):
                    p_row = p_dim[j]
                    p_left_orig.discard(j)
                    break
            emit(None, k_row, p_row, "dimension")
        # 5) prefill 独有（固定 + 尺寸）
        for key, p_row in p_fix.items():
            if key not in t_fix:
                emit(None, k_fix.get(key), p_row, "fixed")
        for j in p_left_orig:
            emit(None, None, p_dim[j], "dimension")

        stats[d["key"]] = {
            "top_rows": len(top), "k1_rows": len(k1), "prefill_rows": len(pre),
            "image_found": img_exists, "ocr_found": ocr_exists,
            "image_path": file_path,
        }

    # 状态计数
    by_status = {}
    by_file = {}
    for r in records:
        s = r["status"]
        by_status[s] = by_status.get(s, 0) + 1
        by_file.setdefault(r["file_name"], {})
        by_file[r["file_name"]][s] = by_file[r["file_name"]].get(s, 0) + 1
    stats["_summary"] = {"by_status": by_status, "by_file": by_file,
                         "total_rows": len(records)}

    # ---------- 写 CSV ----------
    csv_path = os.path.join(HERE, "diff_three_way.csv")
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)

    # ---------- 写 JSON ----------
    json_path = os.path.join(HERE, "diff_three_way.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump({"stats": stats, "records": records}, f, ensure_ascii=False, indent=2)

    # ---------- 工作表 CSV ----------
    sheet_cols = [
        "drawing_no", "file_name", "image_path", "page_region", "field_key",
        "field_label", "is_key", "seq_top", "seq_k1", "seq_prefill",
        "presence_top", "presence_k1", "presence_prefill",
        "truth_value_top", "truth_value_k1", "truth_value_prefill",
        "truth_num_top", "truth_num_k1", "truth_num_prefill",
        "tol_upper_top", "tol_upper_k1", "tol_upper_prefill",
        "tol_lower_top", "tol_lower_k1", "tol_lower_prefill",
        "unit_top", "unit_k1", "unit_prefill",
        "note_top", "note_k1", "note_prefill",
        "diff_fields_top_k1", "diff_fields_top_prefill", "diff_fields_k1_prefill",
        "status", "needs_human", "reason",
    ]
    sheet_csv = os.path.join(HERE, "adjudication_sheet.csv")
    with open(sheet_csv, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=sheet_cols, extrasaction="ignore")
        w.writeheader()
        for r in records:
            w.writerow({c: r.get(c, "") for c in sheet_cols})

    # ---------- 工作表 XLSX ----------
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "adjudication"

    cn_font = Font(name="Microsoft YaHei", size=10)
    en_font = Font(name="Times New Roman", size=11)
    header_font = Font(name="Microsoft YaHei", size=10, bold=True)
    cn_re = re.compile(r"[一-鿿]")

    ws.append(sheet_cols)
    for c in range(1, len(sheet_cols) + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = header_font
        cell.alignment = Alignment(vertical="center", wrap_text=True)

    num_cols = {"truth_num_top", "truth_num_k1", "truth_num_prefill",
                "tol_upper_top", "tol_upper_k1", "tol_upper_prefill",
                "tol_lower_top", "tol_lower_k1", "tol_lower_prefill"}

    for r in records:
        row_vals = []
        for c in sheet_cols:
            v = r.get(c, "")
            if c in num_cols:
                n = to_num(v)
                v = "" if n is None else round(n, 3)
            row_vals.append(v)
        ws.append(row_vals)
        ri = ws.max_row
        for ci, c in enumerate(sheet_cols, start=1):
            cell = ws.cell(row=ri, column=ci)
            cell.font = cn_font if cn_re.search(str(cell.value or "")) else en_font
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            if c in num_cols and cell.value != "":
                cell.number_format = "0.000"

    widths = {
        "drawing_no": 16, "file_name": 16, "image_path": 40, "page_region": 42,
        "field_key": 16, "field_label": 12, "is_key": 6,
        "status": 16, "needs_human": 9, "reason": 36,
    }
    for ci, c in enumerate(sheet_cols, start=1):
        ws.column_dimensions[get_column_letter(ci)].width = widths.get(c, 14)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions

    xlsx_path = os.path.join(HERE, "adjudication_sheet.xlsx")
    wb.save(xlsx_path)

    # 控制台摘要
    print("总记录数：%d" % len(records))
    for s, n in sorted(by_status.items()):
        print("  %-18s %d" % (s, n))
    for fn, c in sorted(by_file.items()):
        print("  %s: %s" % (fn, dict(c)))
    for d in DRAWINGS:
        s = stats[d["key"]]
        print("  %s: top=%d k1=%d prefill=%d image=%s" %
              (d["key"], s["top_rows"], s["k1_rows"], s["prefill_rows"],
               "yes" if s["image_found"] else "NO"))
    print("输出：")
    for p in (csv_path, json_path, sheet_csv, xlsx_path):
        print("  " + p)


if __name__ == "__main__":
    build()
