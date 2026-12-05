# -*- coding: utf-8 -*-
"""看变体集的错例明细（临时工具）"""
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

p = Path(sys.argv[1])
s = json.load(open(p / "评测结果" / "汇总.json", encoding="utf-8"))
print("总体", s["字段级准确率_宏平均"], "按版式", s.get("按版式"))

rows = list(csv.DictReader(open(p / "评测结果" / "明细.csv", encoding="utf-8-sig")))
bad = [r for r in rows if r["verdict"] not in ("正确", "absent 正确")]
cnt = Counter((r["layout"], r["field"], r["verdict"]) for r in bad)
for k, v in sorted(cnt.items()):
    print(f"  {k[0]} {k[1]:8s} {k[2]:4s} {v}")

print("\n密封面错例:")
for r in [x for x in rows if x["field"] == "密封面" and x["verdict"] != "正确"]:
    print(f"  {r['drawing_no']} {r['layout']} {r['quality']} truth={r['truth']} pred={r['pred']}")

print("\n分布圆错例:")
for r in [x for x in rows if x["field"] == "分布圆直径" and x["verdict"] != "正确"]:
    print(f"  {r['drawing_no']} {r['layout']} {r['quality']} truth={r['truth']} pred={r['pred']}")
