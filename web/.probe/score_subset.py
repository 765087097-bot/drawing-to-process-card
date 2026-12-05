# -*- coding: utf-8 -*-
"""
豆包通道 vs 规则通道：同一子集、同一把尺子

为什么不能直接拿 batch_eval 的 汇总.json 比：
  豆包 prompt 只负责 13 个文本字段，几何类字段（外径/内孔/厚度/孔数/孔位置度/
  分布圆/密封面/端面跳动/未注倒角/螺栓孔）在生产链路里由 dimensions 数组再归位，
  评测长表里没有它们 → 在 batch_eval 里会全部判成"漏识"，把豆包分数压得毫无意义。

所以：只比两边都覆盖的 13 个文本字段，逐图逐字段重算四态，规则侧读同一份明细.csv。

用法：
  python score_subset.py --doubao "评测结果_豆包/明细.csv" --rule "评测结果/明细.csv"
"""
from __future__ import annotations

import argparse
import csv
from collections import defaultdict
from pathlib import Path

LABELS13 = [
    "零件名称", "图号", "图纸版本", "材料牌号", "单位制式", "比例", "图幅",
    "通用公差标准", "热处理", "表面处理", "表面粗糙度", "数量/批量", "螺纹/连接规格",
]


def load(path: Path, labels: list[str]):
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r.get("field") in labels]
    return rows


def stats(rows: list[dict]) -> dict:
    present = [r for r in rows if r["truth_status"] == "present"]
    absent = [r for r in rows if r["truth_status"] == "absent"]
    tp = sum(1 for r in present if r["verdict"] == "正确")
    sub = sum(1 for r in present if r["verdict"] == "值错")
    miss = sum(1 for r in present if r["verdict"] == "漏识")
    hallu = sum(1 for r in absent if r["verdict"] == "幻觉")
    produced = tp + sub + hallu
    return {
        "present": len(present),
        "absent": len(absent),
        "tp": tp, "值错": sub, "漏识": miss, "幻觉": hallu,
        "严格正确率": round(100 * tp / len(present), 1) if present else None,
        "检测率": round(100 * (tp + sub) / len(present), 1) if present else None,
        "精确率": round(100 * tp / produced, 1) if produced else None,
        "负样本正确率": round(100 * sum(1 for r in absent if r["verdict"] == "absent 正确") / len(absent), 1) if absent else None,
    }


def per_field(rows: list[dict], labels: list[str]) -> dict:
    out = {}
    by = defaultdict(list)
    for r in rows:
        by[r["field"]].append(r)
    for lab in labels:
        rs = by.get(lab)
        if not rs:
            continue
        out[lab] = stats(rs)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--doubao", required=True)
    ap.add_argument("--rule", required=True)
    a = ap.parse_args()

    d_rows = load(Path(a.doubao), LABELS13)
    r_rows = load(Path(a.rule), LABELS13)
    d, r = stats(d_rows), stats(r_rows)
    print(f"子集：{len(LABELS13)} 个文本字段")
    print(f"豆包：present {d['present']} / absent {d['absent']}｜严格正确率 {d['严格正确率']}%｜检测率 {d['检测率']}%｜精确率 {d['精确率']}%｜漏识 {d['漏识']}｜值错 {d['值错']}｜幻觉 {d['幻觉']}｜负样本 {d['负样本正确率']}%")
    print(f"规则：present {r['present']} / absent {r['absent']}｜严格正确率 {r['严格正确率']}%｜检测率 {r['检测率']}%｜精确率 {r['精确率']}%｜漏识 {r['漏识']}｜值错 {r['值错']}｜幻觉 {r['幻觉']}｜负样本 {r['负样本正确率']}%")
    if d["严格正确率"] is not None and r["严格正确率"] is not None:
        print(f"差值（豆包−规则）：{round(d['严格正确率'] - r['严格正确率'], 1)} pp")

    df, rf = per_field(d_rows, LABELS13), per_field(r_rows, LABELS13)
    print("\n| 字段 | 豆包 严格正确率 | 规则 严格正确率 | 差值 |")
    print("|---|---|---|---|")
    for lab in LABELS13:
        dv = df.get(lab, {}).get("严格正确率")
        rv = rf.get(lab, {}).get("严格正确率")
        diff = "—" if dv is None or rv is None else f"{dv - rv:+.1f}"
        print(f"| {lab} | {dv if dv is not None else '—'}% | {rv if rv is not None else '—'}% | {diff} |")

    # 豆包错在哪：把值错/漏识的样本打出来，方便判断是模型问题还是归一化问题
    print("\n豆包错误样本（最多 20 条）：")
    bad = [r for r in d_rows if r["verdict"] in ("值错", "漏识", "幻觉")]
    for r in bad[:20]:
        print(f"  {r['drawing_no']} {r['field']}: 真值={r['truth']!r} 预测={r['pred']!r} → {r['verdict']}")


if __name__ == "__main__":
    main()
