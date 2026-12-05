# -*- coding: utf-8 -*-
"""抓取 Innerscene 公版图纸库中的 NIST 公版 PDF（美国政府作品），并生成 manifest。"""
import csv
import hashlib
import os
import time
import urllib.request

OUT = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\data\drawings_public\innerscene'
API = 'https://www.innerscene.com/api/library/{slug}/download'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36'

ITEMS = [
    ('nist-ftc-06-drawing-8d22ab39', 'NIST FTC 06 drawing', 'NIST MBE PMI'),
    ('nist-ftc-assembly-drawing-81bcb622', 'NIST FTC assembly drawing', 'NIST MBE PMI'),
    ('nist-ctc-01-drawing-ea9e2041', 'NIST CTC 01 drawing', 'NIST MBE PMI'),
    ('machined-part-drawing-nist-ftc-11-gd-t-af03e6f2', 'Machined part drawing NIST FTC-11 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ftc-10-gd-t-74fddcc6', 'Machined part drawing NIST FTC-10 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ftc-09-gd-t-9d34ef93', 'Machined part drawing NIST FTC-09 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ftc-08-gd-t-08f54df8', 'Machined part drawing NIST FTC-08 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ftc-07-gd-t-6424b1ee', 'Machined part drawing NIST FTC-07 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ftc-06-gd-t-1d1b2ae1', 'Machined part drawing NIST FTC-06 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ctc-05-gd-t-f2a95d84', 'Machined part drawing NIST CTC-05 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ctc-02-gd-t-0bd859c1', 'Machined part drawing NIST CTC-02 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ctc-04-gd-t-051d000c', 'Machined part drawing NIST CTC-04 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ctc-03-gd-t-e0e5d85d', 'Machined part drawing NIST CTC-03 (GD&T)', 'NIST'),
    ('machined-part-drawing-nist-ctc-01-gd-t-32ec53be', 'Machined part drawing NIST CTC-01 (GD&T)', 'NIST'),
]

os.makedirs(OUT, exist_ok=True)
rows = []

for slug, title, src in ITEMS:
    url = API.format(slug=slug)
    path = os.path.join(OUT, slug + '.pdf')
    status = ''
    try:
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/pdf,*/*'})
        with urllib.request.urlopen(req, timeout=60) as r:
            ctype = r.headers.get('Content-Type', '')
            data = r.read()
        if b'%PDF' not in data[:1024]:
            raise ValueError('not a PDF: ' + ctype)
        with open(path, 'wb') as f:
            f.write(data)
        status = 'ok'
    except Exception as e:
        status = 'fail: %s: %s' % (type(e).__name__, e)
        data = b''

    pages = ''
    text_chars = ''
    if status == 'ok':
        try:
            import fitz
            d = fitz.open(path)
            pages = d.page_count
            text_chars = sum(len(p.get_text('text').strip()) for p in d)
            d.close()
        except Exception as e:
            pages = 'err'

    rows.append({
        '文件名': os.path.basename(path),
        '标题': title,
        '来源': src,
        '许可': 'US government work (public domain)',
        '页面URL': 'https://www.innerscene.com/tools/library/drawings/' + slug,
        '下载URL': url,
        '字节': len(data),
        '页数': pages,
        '文本字符数': text_chars,
        'sha256': hashlib.sha256(data).hexdigest() if data else '',
        '状态': status,
    })
    print('%-8s %8d B  %s 页  文本%s  %s' % (status[:6], len(data), pages, text_chars, title))
    time.sleep(1.0)

man = os.path.join(OUT, 'manifest.csv')
with open(man, 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)

ok = [r for r in rows if r['状态'] == 'ok']
print('\n成功 %d / %d，合计 %.1f MB' % (len(ok), len(rows), sum(r['字节'] for r in ok) / 1048576))
print('manifest:', man)
