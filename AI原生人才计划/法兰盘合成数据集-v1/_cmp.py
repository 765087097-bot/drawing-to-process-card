# -*- coding: utf-8 -*-
"""对比两个评测结果的差异（临时工具）"""
import json
import sys
from pathlib import Path

pairs = [("主集 100", Path(sys.argv[1])), ("变体 30", Path(sys.argv[2]))]
for tag, p in pairs:
    s = json.load(open(p / "评测结果" / "汇总.json", encoding="utf-8"))
    print(f"{tag}: 总体 {s['字段级准确率_宏平均']}% | 关键 {s['关键字段准确率']}% | "
          f"漏识 {s['漏识率']}% | 文档级 {s['文档级全对率']}% | 版式 {s.get('按版式')}")
    bad = [(k, v["acc"], v["漏识"]) for k, v in s["按字段"].items() if v["acc"] < 100]
    print("   低于 100 的字段:", bad)
    print("   质量档:", {k: v["acc"] for k, v in s["按质量档"].items()})
