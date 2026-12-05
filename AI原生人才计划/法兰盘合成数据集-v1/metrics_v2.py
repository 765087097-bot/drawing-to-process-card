# -*- coding: utf-8 -*-
"""
指标 v2：在「四态」之上补齐检测率 / 精确率 / 召回率 / F1，并把分母写死。

为什么要有这个脚本：
  以前汇总里只有一个「字段级准确率」= 正确 / present 条数。
  它其实等于「严格召回」，既没算精确率，也把「抽到了但值错」和「根本没抽到」
  混在一个数里。对外报数时会被追问：多抽出来的东西算不算错？
  本脚本把每个口径显式算一遍，一个数都不靠猜。

输入：batch_eval.py 产出的 明细.csv（列：drawing_no, field, is_key, truth_status,
      truth, pred, verdict, tol_verdict ...）
输出：同目录 指标_v2.json + 指标_v2.md

用法：
  python metrics_v2.py --detail "评测结果/明细.csv"
  python metrics_v2.py --detail "评测结果/明细.csv" --merge      # 同时并入同目录 汇总.json（官方产物）
  python metrics_v2.py --detail "..\\法兰盘版式变体-30张\\评测结果\\明细.csv" --by layout

为什么要有 --merge：
  以前 v2 指标只写到 指标_v2.json/md 这两个旁支文件，正式产物 汇总.json 里还是旧口径
  （只有"字段级准确率"，没有精确率/召回率/F1，也没有公差缺失率）。
  对外引用时到底该看哪一个，说不清。--merge 把 v2 指标与口径声明写进 汇总.json 本身，
  旧字段一律保留（页面/脚本可能还在读），新增键都是纯增量。
"""
from __future__ import annotations

import argparse
import csv
import json
import statistics
from collections import defaultdict
from pathlib import Path

CORRECT = "正确"
ABSENT_OK = "absent 正确"
WRONG = "值错"
MISS = "漏识"
HALLU = "幻觉"

# 口径声明：写进 汇总.json，避免"每个数各说一套分母"
KOUJING = {
    "口径来源": "docs/评测口径_v2_指标定义.md",
    "判定四态": "正确 / 值错(替换) / 漏识(删除) / 幻觉(插入)；absent 行只可能是 absent 正确 或 幻觉",
    "分母": "检测率、严格正确率、召回率的分母是 present 条数；精确率的分母是系统产出字段数(tp+值错+幻觉)；幻觉率的分母是 absent 条数",
    "召回率与严格正确率同值": "本集 值错=0，所以 召回率=严格正确率；对外只报一个，不把同一个数说两遍",
    "公差": "只对「真值有公差且系统给了公差」的样本评正确率；系统未给公差的计入公差缺失率，不进正确率分母",
    "文档级全对": "一张图所有字段都判对（含 absent 正确）才算全对；字段级高、文档级低是本任务的固有形态",
    "评分器": "provider=rule 是本地 OCR + 正则，不调大模型，代表版式下限分，不是模型效果",
}

MARK_BEGIN = "<!-- metrics_v2:begin（以下由 metrics_v2.py --merge 维护） -->"
MARK_END = "<!-- metrics_v2:end -->"


def pct(x: float | None) -> float | None:
    return None if x is None else round(x, 1)


def ratio(a: float, b: float) -> float | None:
    return None if b == 0 else 100.0 * a / b


def f1(p: float | None, r: float | None) -> float | None:
    if p is None or r is None or (p + r) == 0:
        return None
    return 2 * p * r / (p + r)


def compute(rows: list[dict]) -> dict:
    present = [r for r in rows if r["truth_status"] == "present"]
    absent = [r for r in rows if r["truth_status"] == "absent"]

    tp = sum(1 for r in present if r["verdict"] == CORRECT)
    sub = sum(1 for r in present if r["verdict"] == WRONG)      # substitution：抽到了但值错
    miss = sum(1 for r in present if r["verdict"] == MISS)       # deletion：真值有、没抽到
    hallu = sum(1 for r in absent if r["verdict"] == HALLU)      # insertion：真值没有、抽出来了
    tn = sum(1 for r in absent if r["verdict"] == ABSENT_OK)

    n_present = len(present)
    n_absent = len(absent)
    produced = tp + sub + hallu                                  # 系统实际产出的「有值字段」

    detected = tp + sub                                          # 抽到了（不论值对不对）

    # 四个基础率
    detect_rate = ratio(detected, n_present)                     # 检测率 = 1 - 漏识率
    strict_acc = ratio(tp, n_present)                            # 严格正确率（既有的「字段级准确率」）
    precision = ratio(tp, produced)                              # 精确率：产出的里面多少是对的
    recall = strict_acc                                          # 召回率：分母是 present，与严格正确率同值
    f1v = f1(precision, recall)

    # 错误分解（三种错误互斥，各自分母写清楚）
    miss_rate = ratio(miss, n_present)
    wrong_rate = ratio(sub, n_present)
    hallu_rate = ratio(hallu, n_absent)
    neg_acc = ratio(tn, n_absent)
    err_rate = None if strict_acc is None else round(100 - strict_acc, 1)

    # 公差：只对「真值有公差且预测给了公差」的样本评分
    tol_scored = [r for r in present if r.get("tol_verdict") in ("正确", "值错")]
    tol_ok = sum(1 for r in tol_scored if r["tol_verdict"] == "正确")
    tol_missing = sum(1 for r in present if r.get("tol_verdict") == "未评")
    tol_expected = len(tol_scored) + tol_missing

    # 文档级全对
    by_doc = defaultdict(list)
    for r in rows:
        by_doc[r["drawing_no"]].append(r)
    doc_ok = sum(1 for rs in by_doc.values() if all(r["verdict"] in (CORRECT, ABSENT_OK) for r in rs))

    return {
        "条数": {
            "present": n_present, "absent": n_absent,
            "正确TP": tp, "值错FP": sub, "漏识FN": miss, "幻觉FP": hallu, "负样本正确TN": tn,
            "系统产出字段": produced, "抽到(不论对错)": detected,
        },
        "主指标": {
            "检测率": pct(detect_rate),
            "严格正确率": pct(strict_acc),
            "精确率": pct(precision),
            "召回率": pct(recall),
            "F1": pct(f1v),
            "错误率": err_rate,
        },
        "错误分解": {
            "漏识率": pct(miss_rate),
            "值错率": pct(wrong_rate),
            "幻觉率": pct(hallu_rate),
            "负样本正确率": pct(neg_acc),
        },
        "公差": {
            "应评条数": tol_expected,
            "评过条数": len(tol_scored),
            "正确率": pct(ratio(tol_ok, len(tol_scored))),
            "缺失率": pct(ratio(tol_missing, tol_expected)),
            "因未给公差未评": tol_missing,
        },
        "文档级": {"图纸数": len(by_doc), "全对图纸数": doc_ok, "全对率": pct(ratio(doc_ok, len(by_doc)))},
    }


def macro_of(rows: list[dict], key: str) -> float | None:
    """按图取宏平均：先算每张图，再平均，避免大图主导"""
    by_doc = defaultdict(list)
    for r in rows:
        by_doc[r["drawing_no"]].append(r)
    vals = []
    for rs in by_doc.values():
        s = compute(rs)["主指标"].get(key)
        if s is not None:
            vals.append(s)
    return round(statistics.mean(vals), 1) if vals else None


def group_report(rows: list[dict], key: str) -> dict:
    groups = defaultdict(list)
    for r in rows:
        groups[r.get(key) or "未标注"].append(r)
    out = {}
    for g, rs in sorted(groups.items()):
        s = compute(rs)["主指标"]
        out[g] = {"n": len({r["drawing_no"] for r in rs}), "检测率": s["检测率"], "严格正确率": s["严格正确率"],
                  "精确率": s["精确率"], "F1": s["F1"]}
    return out


def merge_into_summary(detail_path: Path, s: dict) -> Path | None:
    """把 v2 指标与口径声明并入同目录 汇总.json（旧键全保留，只做增量）"""
    target = detail_path.parent / "汇总.json"
    if not target.exists():
        return None
    old = json.loads(target.read_text(encoding="utf-8-sig"))
    m = s["主指标"]
    old["指标版本"] = "v2"
    old["口径声明"] = KOUJING
    old["主指标v2"] = {
        "检测率": m["检测率"],
        "严格正确率": m["严格正确率"],
        "精确率": m["精确率"],
        "召回率": m["召回率"],
        "F1": m["F1"],
        "错误率": m["错误率"],
        "宏平均": s["主指标_宏平均"],
        "分母": {
            "present": s["条数"]["present"],
            "absent": s["条数"]["absent"],
            "系统产出字段": s["条数"]["系统产出字段"],
        },
    }
    old["公差判定_应评"] = s["公差"]["应评条数"]
    old["公差判定_缺失率"] = s["公差"]["缺失率"]
    old["公差判定_因未给公差未评"] = s["公差"]["因未给公差未评"]
    old["指标明细文件"] = "指标_v2.json"
    old["明细来源"] = str(detail_path.name)
    target.write_text(json.dumps(old, ensure_ascii=False, indent=2), encoding="utf-8")

    # 人读的那份（汇总.md）也要同步，否则同目录两份说法不一致
    md = target.with_suffix(".md")
    if md.exists():
        m2 = s["主指标"]
        mm = s["主指标_宏平均"]
        block = "\n".join(
            [
                MARK_BEGIN,
                "## 指标 v2 补充（脚本自动生成，勿手改）",
                "",
                f"- 精确率 **{m2['精确率']}%**（分母 系统产出 {s['条数']['系统产出字段']}）｜召回率 {m2['召回率']}%｜F1 **{m2['F1']}%**",
                f"- 微平均：检测率 {m2['检测率']}%｜严格正确率 {m2['严格正确率']}%；宏平均：严格正确率 {mm['严格正确率']}%｜F1 {mm['F1']}%",
                f"- 公差缺失率 **{s['公差']['缺失率']}%**（应评 {s['公差']['应评条数']} 条，系统未给公差 {s['公差']['因未给公差未评']} 条，不进正确率分母）",
                f"- 文档级全对率 {s['文档级']['全对率']}%（{s['文档级']['全对图纸数']}/{s['文档级']['图纸数']}）",
                "- 口径声明见 汇总.json 的 `口径声明` 字段；逐项分解见 指标_v2.md",
                MARK_END,
            ]
        )
        txt = md.read_text(encoding="utf-8")
        if MARK_BEGIN in txt and MARK_END in txt:
            head, rest = txt.split(MARK_BEGIN, 1)
            tail = rest.split(MARK_END, 1)[1]
            txt = head.rstrip("\n") + "\n" + block + tail
        else:
            txt = txt.rstrip("\n") + "\n" + block + "\n"
        md.write_text(txt, encoding="utf-8")
    return target


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--detail", required=True)
    ap.add_argument("--merge", action="store_true", help="把 v2 指标与口径声明并入同目录 汇总.json")
    a = ap.parse_args()

    path = Path(a.detail)
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit("明细.csv 是空的")

    s = compute(rows)
    s["主指标_宏平均"] = {k: macro_of(rows, k) for k in ("检测率", "严格正确率", "精确率", "F1")}
    if "layout" in rows[0] and any(r.get("layout") for r in rows):
        s["按版式"] = group_report(rows, "layout")
    if "quality" in rows[0]:
        s["按清晰度"] = group_report(rows, "quality")
    if "is_key" in rows[0]:
        key_rows = [r for r in rows if str(r.get("is_key")).lower() == "true"]
        s["关键字段"] = compute(key_rows)["主指标"] if key_rows else None

    out_json = path.parent / "指标_v2.json"
    out_json.write_text(json.dumps(s, ensure_ascii=False, indent=2), encoding="utf-8")

    m = s["主指标"]
    mm = s["主指标_宏平均"]
    lines = [
        f"# 指标 v2：{path.parent.parent.name}",
        "",
        "口径见 docs/评测口径_v2_指标定义.md。四态：正确 / 值错(替换) / 漏识(删除) / 幻觉(插入)。",
        "",
        "## 主指标（微平均，按字段条数）",
        "",
        "| 指标 | 值 | 分母 |",
        "|---|---|---|",
        f"| 检测率 | {m['检测率']}% | present {s['条数']['present']} |",
        f"| 严格正确率 | {m['严格正确率']}% | present {s['条数']['present']} |",
        f"| 精确率 | {m['精确率']}% | 系统产出 {s['条数']['系统产出字段']} |",
        f"| 召回率 | {m['召回率']}% | present {s['条数']['present']} |",
        f"| F1 | {m['F1']}% | 由 P/R 合成 |",
        f"| 错误率 | {m['错误率']}% | 1 − 严格正确率 |",
        "",
        "## 主指标（宏平均，先按图再平均）",
        "",
        f"- 检测率 {mm['检测率']}% ｜ 严格正确率 {mm['严格正确率']}% ｜ 精确率 {mm['精确率']}% ｜ F1 {mm['F1']}%",
        "",
        "## 错误分解",
        "",
        "| 错误 | 率 | 分母 | 含义 |",
        "|---|---|---|---|",
        f"| 漏识率 | {s['错误分解']['漏识率']}% | present | 图上写了、没抽到 |",
        f"| 值错率 | {s['错误分解']['值错率']}% | present | 抽到了、值不对 |",
        f"| 幻觉率 | {s['错误分解']['幻觉率']}% | absent {s['条数']['absent']} | 图上没有、却填了 |",
        f"| 负样本正确率 | {s['错误分解']['负样本正确率']}% | absent | 该空的地方留空 |",
        "",
        "## 公差与文档级",
        "",
        f"- 公差判定：应评 {s['公差']['应评条数']} 条，评过 {s['公差']['评过条数']} 条，正确率 {s['公差']['正确率']}%（分母只含评过的），未评 {s['公差']['因未给公差未评']} 条，**公差缺失率 {s['公差']['缺失率']}%**",
        f"- 文档级全对率：{s['文档级']['全对率']}%（{s['文档级']['全对图纸数']}/{s['文档级']['图纸数']}）",
    ]
    if "按版式" in s:
        lines += ["", "## 按版式", "", "| 版式 | 图数 | 检测率 | 严格正确率 | 精确率 | F1 |", "|---|---|---|---|---|---|"]
        for g, v in s["按版式"].items():
            lines.append(f"| {g} | {v['n']} | {v['检测率']}% | {v['严格正确率']}% | {v['精确率']}% | {v['F1']}% |")
    (path.parent / "指标_v2.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))

    if a.merge:
        merged = merge_into_summary(path, s)
        if merged is None:
            print("\n[merge] 同目录没有 汇总.json，跳过")
        else:
            print(
                "\n[merge] 已写入 %s：新增 指标版本 / 口径声明 / 主指标v2 / 公差判定_缺失率(%.1f%%)，旧字段未改动"
                % (merged.name, s["公差"]["缺失率"] or 0)
            )


if __name__ == "__main__":
    main()
