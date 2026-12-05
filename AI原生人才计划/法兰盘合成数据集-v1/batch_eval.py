# -*- coding: utf-8 -*-
"""
批量评测器 v1 —— 法兰盘合成数据集（100 张）专用，口径对齐 docs/评测口径_v2_指标定义.md

一条命令跑完：图像 → 预测 → 逐字段四态判定 → 多维汇总 → HTML 报告

    python batch_eval.py --provider rule                 # 本地 OCR + 规则抽取（不需要任何 key）
    python batch_eval.py --provider csv --pred 预测.csv  # 评任何外部模型的输出（通用接口）
    python batch_eval.py --provider rule --limit 5       # 调试

设计要点
--------
1. **预测与评分分离**：预测统一落成"长表"（drawing_no, field_label, value, num, ...），
   评分器只认这张表。换模型只换预测来源，尺子不动。
2. **四态判定**：正确 / 值错 / 漏识 / 幻觉（真值 absent 时预测有值即幻觉）。
   分母只含 present；absent 单算负样本正确率。见口径 §4.2。
3. **数值 vs 文本**：真值给了 truth_num 就按数值比（|Δ|≤0.005），否则按归一化文本比。
   公差（tol_upper/lower）单独判，Δ≤0.001；预测没给公差就记"未评"，不硬判错。
4. **宏平均**：先算每张图的准确率，再对图取平均，避免字段多的图主导（口径 §5）。
5. **OCR 缓存**：图像内容的 sha1 做 key，重跑不再调 OCR（首次约 5 min，之后秒级）。
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import mimetypes
import re
import statistics
import sys
import time
import urllib.request
import uuid
from collections import Counter, defaultdict
from pathlib import Path

OCR_URL = "http://127.0.0.1:8001/ocr"

# 真值里的 23 个字段（顺序即报告顺序）
LABELS = [
    "零件名称", "图号", "图纸版本", "材料牌号", "单位制式", "比例", "图幅",
    "通用公差标准", "热处理", "表面处理", "表面粗糙度", "数量/批量", "螺纹/连接规格",
    "外径", "内孔", "厚度", "螺栓孔", "孔数", "孔位置度", "分布圆直径",
    "密封面", "端面跳动", "未注倒角",
]

# 长文本字段：严格/宽松两档报（口径 §4.3）
LONG_TEXT = {"热处理", "表面处理"}

VALUE_TOL = 0.005
TOL_TOL = 0.001


# ---------------------------------------------------------------- 真值

def load_truth(path: Path) -> dict[str, dict[str, dict]]:
    out: dict[str, dict[str, dict]] = defaultdict(dict)
    with open(path, encoding="utf-8-sig") as fh:
        for r in csv.DictReader(fh):
            out[r["drawing_no"]][r["field_label"]] = {
                "key": r["field_key"],
                "is_key": r["is_key"].strip().upper() == "Y",
                "status": r["truth_status"],
                "value": (r["truth_value"] or "").strip(),
                "num": to_float(r["truth_num"]),
                "up": to_float(r["truth_tol_upper"]),
                "lo": to_float(r["truth_tol_lower"]),
                "unit": (r["truth_unit"] or "").strip(),
                "basis": r.get("图中依据", ""),
            }
    return dict(out)


def to_float(s):
    if s is None:
        return None
    s = str(s).strip().replace("−", "-")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


# ---------------------------------------------------------------- 归一化

def norm_text(s: str) -> str:
    if not s:
        return ""
    s = str(s)
    s = s.replace("（", "(").replace("）", ")").replace("，", ",").replace("：", ":")
    s = s.replace("Φ", "φ").replace("Ø", "φ").replace("ø", "φ").replace("⌀", "φ")
    s = s.replace("μ", "u").replace("µ", "u")
    s = re.sub(r"\s+", "", s)
    return s.lower()


def same_text(a: str, b: str) -> bool:
    return norm_text(a) == norm_text(b)


# ---------------------------------------------------------------- OCR

def ocr(path: Path, token: str, cache_dir: Path, use_cache=True) -> str:
    digest = hashlib.sha1(path.read_bytes()).hexdigest()[:16]
    cache = cache_dir / f"{path.stem}_{digest}.txt"
    if use_cache and cache.exists():
        return cache.read_text(encoding="utf-8")

    boundary = "----" + uuid.uuid4().hex
    ctype = mimetypes.guess_type(path.name)[0] or "image/png"
    body = b""
    body += f"--{boundary}\r\n".encode()
    body += f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'.encode()
    body += f"Content-Type: {ctype}\r\n\r\n".encode()
    body += path.read_bytes() + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(OCR_URL, data=body, method="POST")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    if token:
        req.add_header("x-ocr-token", token)
    with urllib.request.urlopen(req, timeout=180) as r:
        j = json.loads(r.read().decode())
    blocks = [b["text"] for b in j["pages"][0]["blocks"]]
    text = "\n".join(blocks)
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache.write_text(text, encoding="utf-8")
    return text


# ---------------------------------------------------------------- 规则预测器

PHI = r"[φΦpP]"


def _clean_line(s: str) -> str:
    return s.strip().strip("；;。：:，,、 ")


def rule_predict(text: str, img_size=None) -> dict[str, dict]:
    """把 OCR 文本映射成 23 字段。抽不到就不放 key（→ 漏识），绝不猜。"""
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    t = " ".join(lines)
    # OCR 会把 φ 认成 p/P，还常多带一个前缀字母（"4-cp9" / "4-qp9"），先清干扰字符
    t = re.sub(r"[cq](?=[pPφΦ]\s*\d)", "", t)
    p: dict[str, dict] = {}

    def put(label, value, num=None, up=None, lo=None, unit=""):
        p[label] = {"value": value, "num": num, "up": up, "lo": lo, "unit": unit}

    # --- 标题栏 ---
    m = re.search(r"零件名称[:：]?\s*([\u4e00-\u9fa5]{2,4})(?=图号|版本|比例|$|\s)", t)
    if m:
        put("零件名称", m.group(1))
    m = re.search(r"FLG\s*[-–—]?\s*(\d{2,3})", t)
    if m:
        put("图号", f"FLG-{int(m.group(1)):03d}")
    m = re.search(r"版本[:：]?\s*[vV]\s*(\d)", t)
    if m:
        put("图纸版本", f"v{m.group(1)}")
    for mat in ["6061-T6", "45#", "40Cr", "304"]:
        if mat.replace(" ", "") in t.replace(" ", ""):
            put("材料牌号", {"6061-T6": "6061-T6 铝", "45#": "45#钢",
                             "40Cr": "40Cr", "304": "304 不锈钢"}[mat])
            break
    m = re.search(r"比例[:：]?\s*(\d+\s*[:：]\s*\d+)", t)
    if m:
        put("比例", re.sub(r"\s+", "", m.group(1)).replace("：", ":"))
    # 图幅：图上没有文字，只能按页面长宽比推断（A4 横版≈1.414）
    if img_size:
        w, h = img_size
        ratio = max(w, h) / min(w, h)
        if abs(ratio - 1.414) < 0.03:
            put("图幅", "A4")
    # 单位制：全图 mm、无 inch 标注
    if "inch" not in t.lower() and "英寸" not in t:
        put("单位制式", "metric")
    m = re.search(r"GB/T\s*1804\s*[-－]?\s*([a-zA-Z])", t)
    if m:
        put("通用公差标准", f"GB/T1804-{m.group(1)}")

    # --- 技术要求：按编号行取 ---
    tech = {}
    for l in lines:
        m = re.match(r"^(\d)[.、]\s*(.+)$", l)
        if m:
            tech[int(m.group(1))] = _clean_line(m.group(2))

    # 热处理：调质/淬火/固溶/时效
    for v in tech.values():
        if re.search(r"调质|淬火|固溶|时效|正火|退火", v):
            put("热处理", v)
            break
    # 表面处理：发黑/镀/钝化/氧化
    for v in tech.values():
        if re.search(r"发黑|镀|钝化|氧化|磷化", v):
            put("表面处理", v)
            break
    # 粗糙度：取"密封面 Ra1.6"，字段只存 Ra1.6
    m = re.search(r"密封面\s*(Ra\s*\d+\.?\d*)", t, re.I)
    if m:
        put("表面粗糙度", re.sub(r"\s+", "", m.group(1)))
    else:
        m = re.search(r"(Ra\s*\d+\.?\d*)", t, re.I)
        if m:
            put("表面粗糙度", re.sub(r"\s+", "", m.group(1)))
    # 批量：标题栏里"批量"和数量可能是分开的文字块，按"数字+件"抓更稳
    m = re.search(r"(\d{1,4})\s*件", t) or re.search(r"批量\s*(\d{1,4})", t)
    if m:
        put("数量/批量", m.group(1), num=float(m.group(1)), unit="件")
    # 螺纹/连接规格：法兰盘通常无螺纹，真值 absent → 不输出（absent 正确）

    # --- 尺寸 ---
    pairs = re.findall(PHI + r"\s*(\d{2,3})\s*([hHFf])\s*([678])", t)
    for num, letter, it in pairs:
        if letter == "h" and "外径" not in p:
            put("外径", f"φ{num}", num=float(num), unit="mm")
        elif letter == "H" and "内孔" not in p:
            put("内孔", f"φ{num}", num=float(num), unit="mm")
    # 退一步：去掉分布圆/螺栓孔/位置度后，剩下的直径里"比外径小的那个"就是内孔
    # （OCR 常把 H 读成 F/E/B，靠字母判会漏；法兰盘几何上恒有 外径>内孔）
    if "内孔" not in p or "外径" not in p:
        t_dia = re.sub(r"分布圆[^\n]{0,14}", " ", t)
        t_dia = re.sub(r"\d\s*[-－×x]\s*" + PHI + r"\s*\d{1,2}", " ", t_dia)
        t_dia = re.sub(r"位置度\s*" + PHI + r"\s*\d+(?:[.．]\d+)?", " ", t_dia)
        nums = [int(n) for n in re.findall(PHI + r"\s*(\d{2,3})(?!\d)", t_dia)]
        nums = [n for n in nums if n >= 30]
        if nums:
            if "外径" in p:
                alt = [n for n in nums if n != int(p["外径"]["num"])]
                if alt:
                    put("内孔", f"φ{alt[0]}", num=float(alt[0]), unit="mm")
            else:
                put("外径", f"φ{max(nums)}", num=float(max(nums)), unit="mm")
                if len(set(nums)) > 1:
                    put("内孔", f"φ{min(nums)}", num=float(min(nums)), unit="mm")

    # 厚度：排除"分布圆"后面的 ±0.1
    t_thick = re.sub(r"分布圆[^ ]{0,20}", " ", t)
    m = re.search(r"(\d{2})\s*[±]\s*0[.．]1", t_thick)
    if m:
        put("厚度", f"{m.group(1)}±0.1", num=float(m.group(1)), up=0.1, lo=-0.1, unit="mm")

    m = re.search(r"(\d)\s*[-－]\s*" + PHI + r"\s*(\d{1,2})(?!\d)", t)
    if m:
        n, hd = int(m.group(1)), int(m.group(2))
        put("螺栓孔", f"{n}-φ{hd}", num=float(hd), unit="mm")
        put("孔数", str(n), num=float(n), unit="个")

    m = re.search(r"位置度\s*" + PHI + r"\s*(0?\.\d+)", t)
    if not m:
        m = re.search(PHI + r"\s*(0?\.2)", t)
    if m:
        put("孔位置度", f"φ{m.group(1)}", num=float(m.group(1)), unit="mm")

    m = re.search(r"分布圆\s*" + PHI + r"\s*(\d{2,3})\s*[±]\s*0[.．]1", t)
    if m:
        put("分布圆直径", f"φ{m.group(1)}±0.1", num=float(m.group(1)), up=0.1, lo=-0.1, unit="mm")
    else:
        m = re.search(r"分布圆\s*" + PHI + r"\s*(\d{2,3})", t)
        if m:
            put("分布圆直径", f"φ{m.group(1)}", num=float(m.group(1)), unit="mm")

    # 密封面：RF 图上会写 "RF 2"（OCR 常连成 RF2）；FF 图上没有任何文字，只有几何差别
    m = re.search(r"RF\s*([\d.]*)", t, re.I)
    if m:
        h = m.group(1) if m.group(1) else "2"
        put("密封面", f"RF {h}", num=float(h), up=0.2, lo=-0.2, unit="mm")
    elif re.search(r"\bFF\b", t, re.I):
        put("密封面", "FF")

    # 端面跳动
    m = re.search(r"跳动\s*(?:↗)?\s*0[.．](\d{2})", t)
    if not m:
        m = re.search(r"↗\s*0[.．](\d{2})", t)
    if m:
        put("端面跳动", f"↗0.{m.group(1)}", num=float("0." + m.group(1)), unit="mm")

    # 未注倒角
    m = re.search(r"未注倒角\s*(C\s*\d+\.?\d*)", t, re.I)
    if m:
        put("未注倒角", re.sub(r"\s+", "", m.group(1)), unit="mm")

    return p


# ---------------------------------------------------------------- 判定

def parse_num_from_text(s: str):
    if not s:
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", str(s).replace("−", "-"))
    return float(m.group(0)) if m else None


def judge(truth: dict, pred: dict | None) -> tuple[str, str]:
    """返回 (四态判定, 公差判定)。公差判定 ∈ {True, False, '', '未评'}"""
    status = truth["status"]
    has_pred = pred is not None and str(pred.get("value") or "").strip() != ""

    if status == "absent":
        return ("幻觉" if has_pred else "absent 正确"), ""

    if not has_pred:
        return "漏识", ""

    tn, pn = truth["num"], pred.get("num")
    if tn is not None:
        if pn is None:
            pn = parse_num_from_text(pred.get("value"))
        if pn is None:
            return "值错", ""
        ok = abs(float(pn) - float(tn)) <= VALUE_TOL
        verdict = "正确" if ok else "值错"

        # 公差：只有预测给了公差才判
        tol_verdict = ""
        if truth["up"] is not None or truth["lo"] is not None:
            pu, pl = pred.get("up"), pred.get("lo")
            if pu is None and pl is None:
                tol_verdict = "未评"
            else:
                ok_up = truth["up"] is None or (pu is not None and abs(pu - truth["up"]) <= TOL_TOL)
                ok_lo = truth["lo"] is None or (pl is not None and abs(pl - truth["lo"]) <= TOL_TOL)
                tol_verdict = "正确" if (ok_up and ok_lo) else "值错"
        return verdict, tol_verdict

    # 文本字段
    if same_text(pred.get("value"), truth["value"]):
        return "正确", ""
    if truth["value"] and _loose(pred.get("value")) == _loose(truth["value"]):
        return "值错", ""          # 宽松相等 → 仍算值错，但报告里可单独统计
    return "值错", ""


def _loose(s):
    """宽松比较：去掉所有非字母数字与中文，μm/um 已统一"""
    if not s:
        return ""
    s = norm_text(s)
    return re.sub(r"[^0-9a-z\u4e00-\u9fa5.]", "", s)


# ---------------------------------------------------------------- 主流程

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=".", help="数据集目录（含 images/ gt/ 真值csv）")
    ap.add_argument("--provider", default="rule", choices=["rule", "csv"])
    ap.add_argument("--pred", default="", help="provider=csv 时的预测长表路径")
    ap.add_argument("--token", default="", help="OCR 服务 token")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--quality", default="")
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--out", default="评测结果")
    args = ap.parse_args()

    root = Path(args.dir).resolve()
    # 调试跑（--limit / --quality）单独放子目录，绝不覆盖正式全量结果
    out_dir = root / args.out
    if args.limit or args.quality:
        tag = f"前{args.limit}张" if args.limit else args.quality
        out_dir = out_dir / f"临时_{tag}"
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = root / "_cache" / "ocr"

    truth = load_truth(next(root.glob("真值_法兰盘*张.csv")))
    manifest = {r["图号"]: r for r in
                csv.DictReader(open(next(root.glob("图纸清单_法兰盘*张.csv")), encoding="utf-8-sig"))}

    imgs = sorted([p for p in (root / "images").iterdir() if p.suffix.lower() in (".png", ".jpg", ".jpeg")])
    if args.quality:
        imgs = [p for p in imgs if manifest[p.stem.split("_")[0]]["图纸清晰度"] == args.quality]
    if args.limit:
        imgs = imgs[:args.limit]

    # ---------- 1. 拿预测 ----------
    preds: dict[str, dict[str, dict]] = defaultdict(dict)
    if args.provider == "csv":
        if not args.pred:
            sys.exit("provider=csv 需要 --pred 指向预测长表")
        with open(args.pred, encoding="utf-8-sig") as fh:
            for r in csv.DictReader(fh):
                preds[r["drawing_no"]][r["field_label"]] = {
                    "value": r.get("value", ""), "num": to_float(r.get("num")),
                    "up": to_float(r.get("tol_upper")), "lo": to_float(r.get("tol_lower")),
                    "unit": r.get("unit", ""),
                }
        print(f"读入预测：{len(preds)} 张 / {sum(len(v) for v in preds.values())} 条")
    else:
        from PIL import Image
        t0 = time.time()
        for i, p in enumerate(imgs, 1):
            no = p.stem.split("_")[0]
            try:
                with Image.open(p) as im:
                    size = im.size
                text = ocr(p, args.token, cache_dir, use_cache=not args.no_cache)
            except Exception as e:
                print(f"[{i}/{len(imgs)}] {p.name} OCR 失败: {e}")
                continue
            preds[no] = rule_predict(text, size)
            print(f"[{i}/{len(imgs)}] {p.name:24s} 抽出 {len(preds[no]):2d} 个字段")
        print(f"预测耗时 {time.time()-t0:.0f}s（缓存目录 _cache/ocr）")

        # 落一份预测长表，便于复用/复核
        with open(out_dir / "预测_rule.csv", "w", encoding="utf-8-sig", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["drawing_no", "field_label", "value", "num", "tol_upper", "tol_lower", "unit"])
            for no in sorted(preds):
                for lab in LABELS:
                    if lab in preds[no]:
                        d = preds[no][lab]
                        w.writerow([no, lab, d["value"], d["num"], d["up"], d["lo"], d["unit"]])

    # ---------- 2. 逐字段判定 ----------
    rows = []
    for no in sorted(truth):
        if args.limit or args.quality:
            if no not in preds:
                continue
        for lab in LABELS:
            tv = truth[no].get(lab)
            if not tv:
                continue
            verdict, tol_v = judge(tv, preds.get(no, {}).get(lab))
            rows.append({
                "drawing_no": no,
                "quality": manifest[no]["图纸清晰度"],
                "material": manifest[no]["材料牌号"],
                "it": manifest[no]["最高公差等级"],
                "seal": truth[no].get("密封面", {}).get("value", ""),
                "layout": manifest[no].get("版式", ""),
                "field": lab,
                "is_key": tv["is_key"],
                "truth_status": tv["status"],
                "truth": tv["value"],
                "pred": (preds.get(no, {}).get(lab) or {}).get("value", ""),
                "verdict": verdict,
                "tol_verdict": tol_v,
            })

    # ---------- 3. 汇总 ----------
    def acc(rs, pred=lambda r: r["verdict"] == "正确"):
        return None if not rs else 100 * sum(1 for r in rs if pred(r)) / len(rs)

    def macro(rs, field_pred):
        """按图取宏平均"""
        by = defaultdict(list)
        for r in rs:
            by[r["drawing_no"]].append(r)
        vals = []
        for no, g in by.items():
            v = acc(g, field_pred)
            if v is not None:
                vals.append(v)
        return statistics.mean(vals) if vals else None

    present = [r for r in rows if r["truth_status"] == "present"]
    absent = [r for r in rows if r["truth_status"] == "absent"]
    key_rows = [r for r in present if r["is_key"]]

    tol_scored = [r for r in present if r["tol_verdict"] in ("正确", "值错")]
    tol_missing_n = sum(1 for r in present if r["tol_verdict"] == "未评")
    tol_expected = len(tol_scored) + tol_missing_n

    summary = {
        "样本图数": len({r["drawing_no"] for r in rows}),
        "字段判定条数": len(rows),
        "present 条数": len(present),
        "absent 条数": len(absent),
        "字段级准确率_宏平均": round(macro(present, lambda r: r["verdict"] == "正确") or 0, 1),
        "字段级准确率_微平均": round(acc(present) or 0, 1),
        "关键字段准确率": round(acc(key_rows) or 0, 1),
        "负样本正确率": round(acc(absent, lambda r: r["verdict"] == "absent 正确") or 0, 1),
        "漏识率": round(100 * sum(1 for r in present if r["verdict"] == "漏识") / max(1, len(present)), 1),
        "幻觉率": round(100 * sum(1 for r in absent if r["verdict"] == "幻觉") / max(1, len(absent)), 1),
        "值错率": round(100 * sum(1 for r in present if r["verdict"] == "值错") / max(1, len(present)), 1),
        "公差判定_评过": len(tol_scored),
        "公差判定_正确率": round(acc(tol_scored,
                                lambda r: r["tol_verdict"] == "正确") or 0, 1),
        # 公差"未评"（预测没给公差）不能悄悄从分母里消失，否则正确率虚高；单列一条口径
        "公差判定_未评条数": tol_missing_n,
        "公差判定_应评条数": tol_expected,
        "公差缺失率": round(100 * tol_missing_n / tol_expected, 1) if tol_expected else 0.0,
    }

    # 文档级：每张图全部字段正确
    doc_ok = 0
    by_draw = defaultdict(list)
    for r in rows:
        by_draw[r["drawing_no"]].append(r)
    for no, g in by_draw.items():
        if all(r["verdict"] in ("正确", "absent 正确") for r in g):
            doc_ok += 1
    summary["文档级全对率"] = round(100 * doc_ok / max(1, len(by_draw)), 1)

    def breakdown(key):
        d = {}
        for v in sorted({r[key] for r in rows}):
            rs = [r for r in present if r[key] == v]
            d[v] = {"n": len(rs), "acc": round(macro(rs, lambda r: r["verdict"] == "正确") or 0, 1)}
        return d

    summary["按质量档"] = breakdown("quality")
    summary["按材料"] = breakdown("material")
    summary["按公差等级"] = breakdown("it")
    summary["按密封面"] = breakdown("seal")
    if any(r["layout"] for r in rows):
        summary["按版式"] = breakdown("layout")

    per_field = {}
    for lab in LABELS:
        rs = [r for r in present if r["field"] == lab]
        if not rs:
            continue
        per_field[lab] = {
            "n": len(rs),
            "acc": round(acc(rs) or 0, 1),
            "漏识": sum(1 for r in rs if r["verdict"] == "漏识"),
            "值错": sum(1 for r in rs if r["verdict"] == "值错"),
            "关键": rs[0]["is_key"],
        }
    summary["按字段"] = per_field

    # ---------- 4. 落盘 ----------
    with open(out_dir / "明细.csv", "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    (out_dir / "汇总.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    (out_dir / "汇总.md").write_text(render_md(summary, args.provider), encoding="utf-8")
    (out_dir / "评测报告.html").write_text(render_html(summary, args.provider, per_field), encoding="utf-8")

    # ---------- 5. 控制台 ----------
    print("\n=== 批量评测 · provider=%s ===" % args.provider)
    for k in ["样本图数", "present 条数", "字段级准确率_宏平均", "字段级准确率_微平均",
              "关键字段准确率", "负样本正确率", "漏识率", "幻觉率", "值错率",
              "公差判定_正确率", "文档级全对率"]:
        print(f"  {k:14s} {summary[k]}")
    print("\n按质量档：" + "  ".join(f"{k} {v['acc']}%(n={v['n']})" for k, v in summary["按质量档"].items()))
    print("按材料：  " + "  ".join(f"{k} {v['acc']}%" for k, v in summary["按材料"].items()))
    worst = sorted(per_field.items(), key=lambda kv: kv[1]["acc"])[:5]
    print("\n最弱 5 个字段：" + "  ".join(f"{k} {v['acc']}%" for k, v in worst))
    print(f"\n输出目录：{out_dir}")
    print(f"REPORT={out_dir / '评测报告.html'}")


def render_md(s, provider) -> str:
    lines = [f"# 批量评测汇总（provider={provider}）", "",
             f"- 样本：{s['样本图数']} 张 / {s['present 条数']} 个 present 字段",
             f"- **字段级准确率（宏平均）：{s['字段级准确率_宏平均']}%**；微平均 {s['字段级准确率_微平均']}%",
             f"- 关键字段 {s['关键字段准确率']}%；负样本 {s['负样本正确率']}%",
             f"- 漏识 {s['漏识率']}%；值错 {s['值错率']}%；幻觉 {s['幻觉率']}%",
             f"- 公差判定正确率 {s['公差判定_正确率']}%（评过 {s['公差判定_评过']} 条）",
             f"- 文档级全对率 {s['文档级全对率']}%", "",
             "## 按质量档", "", "| 质量档 | 样本字段 | 准确率 |", "|---|---|---|"]
    for k, v in s["按质量档"].items():
        lines.append(f"| {k} | {v['n']} | {v['acc']}% |")
    lines += ["", "## 按字段", "", "| 字段 | 关键 | n | 准确率 | 漏识 | 值错 |", "|---|---|---|---|---|---|"]
    for k, v in s["按字段"].items():
        lines.append(f"| {k} | {'Y' if v['关键'] else ''} | {v['n']} | {v['acc']}% | {v['漏识']} | {v['值错']} |")
    return "\n".join(lines) + "\n"


def render_html(s, provider, per_field) -> str:
    def bar(pct, color="#2563eb"):
        return (f'<div class="bar"><span style="width:{pct}%;background:{color}"></span></div>')

    def color(pct):
        return "#16a34a" if pct >= 90 else "#d97706" if pct >= 70 else "#dc2626"

    rows = "".join(
        f"<tr><td>{html.escape(k)}</td><td class='c'>{'Y' if v['关键'] else ''}</td>"
        f"<td class='c'>{v['n']}</td><td class='c'>{v['acc']}%</td>"
        f"<td>{bar(v['acc'], color(v['acc']))}</td>"
        f"<td class='c'>{v['漏识']}</td><td class='c'>{v['值错']}</td></tr>"
        for k, v in per_field.items())

    q = "".join(
        f"<tr><td>{html.escape(k)}</td><td class='c'>{v['n']}</td><td class='c'>{v['acc']}%</td>"
        f"<td>{bar(v['acc'], color(v['acc']))}</td></tr>" for k, v in s["按质量档"].items())
    mt = "".join(
        f"<tr><td>{html.escape(k)}</td><td class='c'>{v['n']}</td><td class='c'>{v['acc']}%</td>"
        f"<td>{bar(v['acc'], color(v['acc']))}</td></tr>" for k, v in s["按材料"].items())

    kpi = f"""
    <div class="kpi"><div class="v">{s['字段级准确率_宏平均']}%</div><div class="l">字段级准确率（宏平均）</div></div>
    <div class="kpi"><div class="v">{s['关键字段准确率']}%</div><div class="l">关键字段</div></div>
    <div class="kpi"><div class="v">{s['漏识率']}%</div><div class="l">漏识率</div></div>
    <div class="kpi"><div class="v">{s['幻觉率']}%</div><div class="l">幻觉率</div></div>
    <div class="kpi"><div class="v">{s['文档级全对率']}%</div><div class="l">文档级全对率</div></div>
    """

    return f"""<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>批量评测报告 · 法兰盘 100 张</title>
<style>
 body{{font-family:"Microsoft YaHei",system-ui,sans-serif;margin:0;padding:32px;background:#f6f7f9;color:#111}}
 .wrap{{max-width:1000px;margin:0 auto}}
 h1{{font-size:24px;margin:0 0 4px}} .sub{{color:#666;font-size:13px;margin-bottom:24px}}
 .kpis{{display:flex;gap:12px;margin-bottom:28px;flex-wrap:wrap}}
 .kpi{{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 18px;min-width:150px}}
 .kpi .v{{font-size:26px;font-weight:700;color:#111}} .kpi .l{{font-size:12px;color:#666;margin-top:2px}}
 .card{{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:18px 20px;margin-bottom:20px}}
 .card h2{{font-size:15px;margin:0 0 12px;font-weight:600}}
 table{{width:100%;border-collapse:collapse;font-size:13px}}
 th{{text-align:left;color:#666;font-weight:500;border-bottom:1px solid #e5e7eb;padding:6px 8px}}
 td{{padding:6px 8px;border-bottom:1px solid #f3f4f6}}
 td.c{{text-align:center}} .bar{{background:#f1f5f9;height:8px;border-radius:4px;overflow:hidden}}
 .bar span{{display:block;height:8px}} .note{{font-size:12px;color:#666;line-height:1.7}}
</style></head><body><div class="wrap">
<h1>法兰盘合成数据集 v1 · 批量评测报告</h1>
<div class="sub">provider = {html.escape(provider)}　样本 {s['样本图数']} 张 / {s['present 条数']} 个 present 字段　口径：docs/评测口径_v2_指标定义.md</div>
<div class="kpis">{kpi}</div>
<div class="card"><h2>按图像质量</h2><table><tr><th>质量档</th><th>字段数</th><th>准确率</th><th>对比</th></tr>{q}</table></div>
<div class="card"><h2>按材料</h2><table><tr><th>材料</th><th>字段数</th><th>准确率</th><th>对比</th></tr>{mt}</table></div>
<div class="card"><h2>按字段</h2><table><tr><th>字段</th><th>关键</th><th>n</th><th>准确率</th><th>对比</th><th>漏识</th><th>值错</th></tr>{rows}</table></div>
<div class="card"><h2>怎么读这个数</h2><div class="note">
四态判定：正确 / 值错 / 漏识 / 幻觉；分母只含真值 present 的字段，真值 absent 单算负样本。<br>
数值类按 |Δ|≤0.005 判等，公差另算（Δ≤0.001），预测没给公差记"未评"不硬判错。<br>
宏平均 = 先算每张图准确率再对图平均，避免字段多的图主导。<br>
{"" if provider != "rule" else "本报告 provider=rule：本地 OCR + 正则，<b>不调任何大模型</b>，是这套图版的下限分，不是模型效果。"}<br>
<b>已知盲区</b>：密封面 FF 在图上没有文字（只有"没有凸台"这个几何差别），纯文本链路必然漏识——这不是 bug，正是视觉模型该赢的地方。
</div></div>
</div></body></html>"""


if __name__ == "__main__":
    main()
