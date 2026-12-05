# -*- coding: utf-8 -*-
"""筛查公版 DXF：是否含标题栏关键词、标注数量，筛出可用图并渲染 PNG。"""
import csv
import glob
import os
import re

import ezdxf

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
SRC = os.path.join(BASE, 'data', 'drawings_public', 'innerscene_dxf')
KEY = re.compile(r'\b(SCALE|DATE|DRAWN|CHECKED|SHEET|REV|TITLE|PROJECT|DETAIL|PLAN|ELEVATION|SECTION|'
                 r'MATERIAL|TOLERANCE|DIMENSIONS|NOTES|APPROVED|CLIENT|DRAWING NO)\b', re.I)
MECH = re.compile(r'\b(FLANGE|SHAFT|BUSH|BEARING|BOLT|NUT|WASHER|GEAR|BRACKET|PLATE|PIN|SPACER|PULLEY)\b', re.I)


def scan(path):
    doc = ezdxf.readfile(path)
    msp = doc.modelspace()
    texts, dims, lines = [], 0, 0
    for e in msp:
        t = e.dxftype()
        if t == 'TEXT':
            texts.append(e.dxf.text)
        elif t == 'MTEXT':
            texts.append(e.text)
        elif t == 'ATTRIB':
            texts.append(e.dxf.text)
        elif t == 'DIMENSION':
            dims += 1
        elif t == 'LINE':
            lines += 1
    joined = ' | '.join(texts)
    hits = len(set(m.group(0).upper() for m in KEY.finditer(joined)))
    mech = len(MECH.findall(joined))
    return len(texts), dims, lines, hits, mech, joined[:200].replace('\n', ' ')


rows = []
for p in sorted(glob.glob(os.path.join(SRC, '*.dxf'))):
    name = os.path.splitext(os.path.basename(p))[0]
    try:
        n, d, l, h, m, sample = scan(p)
        rows.append({'文件': name, 'TEXT': n, 'DIMENSION': d, 'LINE': l,
                     '标题栏关键词': h, '机械词': m, '样本': sample, '状态': 'ok'})
    except Exception as e:
        rows.append({'文件': name, 'TEXT': '', 'DIMENSION': '', 'LINE': '',
                     '标题栏关键词': '', '机械词': '', '样本': '', '状态': 'err'})

out = os.path.join(SRC, 'quality.csv')
with open(out, 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)

ok = [r for r in rows if r['状态'] == 'ok']
tb = [r for r in ok if r['标题栏关键词'] >= 3]
mech = [r for r in ok if r['机械词'] >= 1]
print('DXF 总数 %d，可解析 %d' % (len(rows), len(ok)))
print('疑似含标题栏（>=3 个关键词）%d' % len(tb))
print('含机械零件词 %d' % len(mech))
for r in sorted(ok, key=lambda x: -(x['标题栏关键词'] + x['机械词']))[:5]:
    print('  关键词%-2s 机械%-2s DIM%-4s %s' % (r['标题栏关键词'], r['机械词'], r['DIMENSION'], r['文件'][:48]))
print('质量表', out)
