# -*- coding: utf-8 -*-
"""按 robots.txt 的 Crawl-delay=3 抓取 Innerscene 公版图纸（DXF），并生成 manifest。"""
import csv
import hashlib
import os
import random
import time
import urllib.request

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
OUT = os.path.join(BASE, 'data', 'drawings_public', 'innerscene_dxf')
URLS = os.path.join(BASE, '_work', 'eval', 'library_urls.txt')
LIMIT = 110
DELAY = 3.0
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36'

os.makedirs(OUT, exist_ok=True)
lines = [l.strip() for l in open(URLS, encoding='utf-8') if l.strip()]
parts = [u for u in lines if '/tag/' not in u and '/format/' not in u]
parts = sorted(set(parts))
random.Random(777).shuffle(parts)
parts = parts[:LIMIT]
print('候选图纸页', len(parts))

man_path = os.path.join(OUT, 'manifest.csv')
fields = ['文件名', '标题', 'slug', '下载URL', '来源', '许可', '字节', 'sha256', '状态']
new = not os.path.exists(man_path)
f = open(man_path, 'a', newline='', encoding='utf-8-sig')
w = csv.DictWriter(f, fieldnames=fields)
if new:
    w.writeheader()

ok = skip = fail = 0
for i, u in enumerate(parts, 1):
    slug = u.rstrip('/').split('/')[-1]
    url = 'https://www.innerscene.com/api/library/%s/download' % slug
    row = {'文件名': slug + '.dxf', '标题': slug, 'slug': slug, '下载URL': url,
           '来源': 'Innerscene Free Drawing Library', '许可': 'public domain',
           '字节': 0, 'sha256': '', '状态': ''}
    try:
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        head = data[:8].lstrip()
        if head.startswith(b'0') and b'SECTION' in data[:80]:
            path = os.path.join(OUT, slug + '.dxf')
            with open(path, 'wb') as fh:
                fh.write(data)
            row.update({'字节': len(data), 'sha256': hashlib.sha256(data).hexdigest(), '状态': 'ok'})
            ok += 1
        else:
            fmt = 'DWG' if data[:6].startswith(b'AC10') else ('PDF' if data[:4] == b'%PDF' else 'other')
            row['状态'] = 'skip:' + fmt
            skip += 1
    except Exception as e:
        row['状态'] = 'fail:%s' % type(e).__name__
        fail += 1
    w.writerow(row)
    f.flush()
    if i % 10 == 0:
        print('进度 %d/%d  ok=%d skip=%d fail=%d' % (i, len(parts), ok, skip, fail), flush=True)
    time.sleep(DELAY)

f.close()
print('完成 ok=%d skip=%d fail=%d' % (ok, skip, fail))
