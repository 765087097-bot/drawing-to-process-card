# -*- coding: utf-8 -*-
"""从 Wikimedia Commons 抓取公有领域（PD/CC0/No restrictions）工程图纸，生成 manifest。"""
import csv
import hashlib
import json
import os
import time
import urllib.parse
import urllib.request

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
OUT = os.path.join(BASE, 'data', 'drawings_public', 'wikimedia')
os.makedirs(OUT, exist_ok=True)

API = 'https://commons.wikimedia.org/w/api.php'
UA = 'StudentResearchBot/1.0 (coursework; contact: student@example.edu)'
QUERIES = [
    'engineering drawing mechanical part',
    'technical drawing dimensioned',
    'orthographic projection drawing machine',
    'blueprint engineering drawing',
    'technical drawing title block',
    'assembly drawing mechanical',
    'machined part drawing',
    'workshop drawing lathe',
]
MAX_PER_QUERY = 40
MAX_TOTAL = 80
OK_LIC = ('public domain', 'cc0', 'no restrictions', 'pd-', 'pd ')
EXT_OK = ('.jpg', '.jpeg', '.png', '.tif', '.tiff', '.gif')


def api(params):
    params = dict(params)
    params['format'] = 'json'
    url = API + '?' + urllib.parse.urlencode(params, doseq=True)
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode('utf-8'))


rows, seen = [], set()
for q in QUERIES:
    if len(rows) >= MAX_TOTAL:
        break
    # 一次请求同时拿搜索结果与 imageinfo，避免 titles 拼接超长导致 414
    try:
        d = api({'action': 'query', 'generator': 'search', 'gsrsearch': q, 'gsrnamespace': 6,
                 'gsrlimit': MAX_PER_QUERY, 'prop': 'imageinfo',
                 'iiprop': 'url|size|extmetadata', 'iiurlwidth': 2000})
    except Exception as e:
        print('search fail', q, type(e).__name__, flush=True)
        continue
    print('[debug]', q, 'pages=', len((d.get('query') or {}).get('pages', {})), flush=True)

    for p in (d.get('query') or {}).get('pages', {}).values():
        if len(rows) >= MAX_TOTAL:
            break
        ii = (p.get('imageinfo') or [{}])[0]
        if not ii:
            continue
        meta = ii.get('extmetadata') or {}
        lic = ((meta.get('LicenseShortName') or {}).get('value') or '').strip()
        low = lic.lower()
        if not (any(k in low for k in OK_LIC) or low.startswith('pd')):
            continue
        title = p['title']
        if title in seen:
            continue
        ext = os.path.splitext(ii.get('url', '').split('?')[0])[1].lower()
        if ext not in EXT_OK:
            continue
        url = ii.get('thumburl') or ii.get('url')
        if not url:
            continue
        name = hashlib.md5(title.encode()).hexdigest()[:12] + ext
        path = os.path.join(OUT, name)
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                blob = r.read()
            with open(path, 'wb') as f:
                f.write(blob)
        except Exception as e:
            print('dl fail', title[:40], type(e).__name__, flush=True)
            continue
        seen.add(title)
        rows.append({'文件名': name, '标题': title.replace('File:', ''),
                     '页面URL': 'https://commons.wikimedia.org/wiki/' + urllib.parse.quote(title),
                     '下载URL': url, '许可': lic,
                     '作者': (meta.get('Artist') or {}).get('value', '')[:100],
                     '宽': ii.get('width'), '高': ii.get('height'), '字节': len(blob),
                     'sha256': hashlib.sha256(blob).hexdigest(), '查询': q, '状态': 'ok'})
        print('ok %-52s %-16s %sx%s' % (title[:52], lic[:16], ii.get('width'), ii.get('height')), flush=True)
        time.sleep(0.6)

man = os.path.join(OUT, 'manifest.csv')
fields = ['文件名', '标题', '页面URL', '下载URL', '许可', '作者', '宽', '高', '字节', 'sha256', '查询', '状态']
with open(man, 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.DictWriter(f, fieldnames=fields)
    w.writeheader()
    w.writerows(rows)
print('\n完成 %d 张，合计 %.1f MB' % (len(rows), sum(r['字节'] for r in rows) / 1048576))
