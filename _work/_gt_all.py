# -*- coding: utf-8 -*-
import csv
import glob

for path in ['_work/gt/BD-001558-B2.csv', '_work/gt/RJ-M36-Insert.csv', '_work/gt/RJ-M36-Insert-2.csv']:
    rows = list(csv.DictReader(open(path, encoding='utf-8-sig')))
    print('\n===', path, 'rows', len(rows))
    for r in rows:
        if r['field_key'] != 'dimension':
            print('  %-18s %-20s presence=%s' % (r['field_key'], str(r['truth_value'])[:60], r['presence']))
    print('  dims:')
    for r in rows:
        if r['field_key'] == 'dimension':
            print('    %-6s %-6s %-6s %-4s %s' % (r['truth_num'], r['tol_upper'], r['tol_lower'], r['unit'], r['note'][:24]))
