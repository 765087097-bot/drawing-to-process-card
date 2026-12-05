# -*- coding: utf-8 -*-
import csv

rows = list(csv.DictReader(open(r'_work/gt/BD-001558-B2.csv', encoding='utf-8-sig')))
for r in rows:
    if r['field_key'] != 'dimension':
        print('%-20s truth=%-60s presence=%s' % (r['field_key'], str(r['truth_value'])[:60], r['presence']))
print('\ndims:')
for r in rows:
    if r['field_key'] == 'dimension':
        print('  %-8s up=%-6s low=%-6s %-4s | %s' % (r['truth_num'], r['tol_upper'], r['tol_lower'], r['unit'], r['note'][:24]))
