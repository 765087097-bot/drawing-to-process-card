# -*- coding: utf-8 -*-
import csv
import io
import re
import zipfile
from collections import Counter

Z = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\685e37f0-8aee-4120-b77f-e909b093077a.zip'


def tab(name):
    with zipfile.ZipFile(Z) as z:
        return list(csv.DictReader(io.StringIO(z.read(name).decode('utf-8-sig'))))


dw = tab('图纸清单.csv')
fam = Counter(re.match(r'(DWG-\d+)', r['图号']).group(1) for r in dw)
print('图纸清单行数:', len(dw), '| 图号族:', len(fam), dict(fam))
print('版本分布:', Counter(re.search(r'-(\d+)$', r['图号']).group(1) if re.search(r'-(\d+)$', r['图号']) else 'v1' for r in dw))
print('不同最大外形尺寸:', len({r['最大外形尺寸_mm'] for r in dw}), sorted({r['最大外形尺寸_mm'] for r in dw}))
print('不同材料:', len({r['材料牌号'] for r in dw}))

for name in ('工序卡.csv', '工艺路线.csv'):
    rows = tab(name)
    fam2 = Counter(re.match(r'(DWG-\d+)', r['图号']).group(1) for r in rows)
    print(name, '行数:', len(rows), '| 覆盖图号:', dict(fam2))

eq = tab('设备能力.csv')
print('设备能力行数:', len(eq), '| 设备编号:', [r['设备编号'] for r in eq])
