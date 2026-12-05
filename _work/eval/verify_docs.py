# -*- coding: utf-8 -*-
import os
import docx

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
FILES = ['01_选题定义卡.docx', '02_Goal与Gate.docx', '03_问题清单.docx']
BAD = ['17 条错识', '1 条未识别', '40.9%', '22/22', '97.4%', '自动填 8 条',
       '提效', '86.4', '20 张图纸', '53.8%', '0/22']
NEED1 = ['5 个零件', '20 条图纸版本记录', '3 个零件', '12 台设备', '16 条']


def all_text(d):
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for r in t.rows:
            for c in r.cells:
                parts.append(c.text)
    return '\n'.join(parts)


for f in FILES:
    path = os.path.join(BASE, f)
    d = docx.Document(path)
    txt = all_text(d)
    print('===', f, '| 段落', len(d.paragraphs), '| 表格', len(d.tables),
          '| 图片', len(d.inline_shapes), '| 大小', os.path.getsize(path))
    hits = [b for b in BAD if b in txt]
    print('   旧串残留:', hits if hits else '无')
    if f.startswith('01'):
        print('   必含项缺失:', [n for n in NEED1 if n not in txt] or '无')

d3 = docx.Document(os.path.join(BASE, '03_问题清单.docx'))
# 找替代方案列
for t in d3.tables:
    hdr = [c.text.strip() for c in t.rows[0].cells]
    if any('替代' in h for h in hdr):
        idx = [i for i, h in enumerate(hdr) if '替代' in h][0]
        vals = [r.cells[idx].text.strip() for r in t.rows[1:]]
        ok = all(v.startswith('公开数据') or v.startswith('模拟数据') for v in vals)
        print('替代方案表: 行数', len(vals), '| 全部合规:', ok)
        print('样例:', vals[:3])
