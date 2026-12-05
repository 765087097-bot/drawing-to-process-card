# -*- coding: utf-8 -*-
"""把 PDF / DOCX 转成可离线浏览的页面资源，供 prototype/viewer.html 使用。

PDF -> 逐页 JPG
DOCX -> 单文件 HTML（标题/段落/表格/图片）
产物写入 prototype/viewer/，并生成 manifest.json。
用法：python _work/viewer/build_viewer.py
"""
import html
import json
import os
import re
import shutil

import docx
import fitz

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
OUT = os.path.join(BASE, 'prototype', 'viewer')

DOCS = [
    ('overseas-drawing-analysis.pdf', '海外图纸元数据分析报告（外部参考，另一数据集）', 'pdf'),
    ('01_选题定义卡.docx', '01 选题定义卡', 'docx'),
    ('02_Goal与Gate.docx', '02 Goal 与 Gate', 'docx'),
    ('03_问题清单.docx', '03 问题清单', 'docx'),
    ('04_实验报告_数据集回放评测.docx', '04 实验报告（数据集回放评测）', 'docx'),
    (os.path.join('_work', 'ds2', '工序卡_打印版_DWG-001.docx'), '工序卡打印版 DWG-001（数据集样例）', 'docx'),
]


def slug(name):
    s = os.path.splitext(os.path.basename(name))[0]
    s = re.sub(r'[^0-9A-Za-z\u4e00-\u9fa5]+', '-', s).strip('-')
    return s


def conv_pdf(src, dest_dir):
    os.makedirs(dest_dir, exist_ok=True)
    d = fitz.open(src)
    pages = []
    for i, p in enumerate(d):
        fp = os.path.join(dest_dir, f'p{i + 1:02d}.jpg')
        p.get_pixmap(dpi=120).save(fp, jpg_quality=82)
        pages.append(os.path.relpath(fp, os.path.join(BASE, 'prototype')).replace('\\', '/'))
    return {'type': 'pdf', 'pages': pages, 'count': len(pages)}


def conv_docx(src, dest_dir):
    os.makedirs(dest_dir, exist_ok=True)
    d = docx.Document(src)
    body = d.element.body
    out = []
    img_i = [0]

    def rel_img(run):
        for blip in run._element.findall('.//{http://schemas.openxmlformats.org/drawingml/2006/main}blip'):
            rid = blip.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
            if not rid:
                continue
            part = d.part.related_parts.get(rid)
            if part is None:
                continue
            img_i[0] += 1
            ext = os.path.splitext(part.partname)[1]
            fp = os.path.join(dest_dir, f'img{img_i[0]:02d}{ext}')
            with open(fp, 'wb') as f:
                f.write(part.blob)
            return os.path.relpath(fp, os.path.join(BASE, 'prototype')).replace('\\', '/')
        return None

    def style_of(el):
        try:
            return el.style.name
        except Exception:
            return ''

    for child in body.iterchildren():
        tag = child.tag.split('}')[-1]
        if tag == 'p':
            p = docx.text.paragraph.Paragraph(child, d)
            txt = p.text.strip()
            img = None
            for r in p.runs:
                img = rel_img(r) or img
            st = style_of(p)
            if img:
                out.append(f'<figure><img src="{img}" alt=""></figure>')
            if not txt:
                continue
            if st.startswith('Heading') or st.startswith('标题') or st == 'Title':
                lvl = 1
                m = re.search(r'(\d)', st)
                if m:
                    lvl = min(int(m.group(1)), 4)
                cls = 'h1' if lvl == 1 else ('h2' if lvl == 2 else 'h3')
                out.append(f'<p class="{cls}">{html.escape(txt)}</p>')
            else:
                out.append(f'<p>{html.escape(txt)}</p>')
        elif tag == 'tbl':
            t = docx.table.Table(child, d)
            rows = []
            for r in t.rows:
                cells = ''.join(f'<td>{html.escape(c.text.strip())}</td>' for c in r.cells)
                rows.append(f'<tr>{cells}</tr>')
            out.append('<table>' + ''.join(rows) + '</table>')

    page = f'''<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<title>{html.escape(os.path.basename(src))}</title>
<style>
body{{margin:0;padding:28px 34px 60px;background:#f6f7f9;color:#1f2937;
font:14px/1.85 "Microsoft YaHei","PingFang SC",sans-serif}}
.wrap{{max-width:900px;margin:0 auto;background:#fff;padding:46px 52px;
box-shadow:0 1px 3px rgba(0,0,0,.08);border-radius:4px}}
p{{margin:8px 0}}
p.h1{{font-size:22px;font-weight:700;margin:22px 0 12px;padding-left:10px;border-left:4px solid #1d4ed8}}
p.h2{{font-size:17px;font-weight:700;margin:20px 0 10px;color:#1e3a8a}}
p.h3{{font-size:15px;font-weight:700;margin:16px 0 8px;color:#334155}}
table{{border-collapse:collapse;width:100%;margin:12px 0 18px;font-size:12.5px}}
td{{border:1px solid #d7dce3;padding:6px 8px;vertical-align:top}}
tr:first-child td{{background:#eef2f7;font-weight:600}}
figure{{margin:14px 0;text-align:center}}
img{{max-width:100%;height:auto;border:1px solid #e5e7eb}}
</style></head><body><div class="wrap">{''.join(out)}</div></body></html>'''
    fp = os.path.join(dest_dir, 'index.html')
    with open(fp, 'w', encoding='utf-8') as f:
        f.write(page)
    return {'type': 'html', 'url': os.path.relpath(fp, os.path.join(BASE, 'prototype')).replace('\\', '/')}


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT, exist_ok=True)
    items = []
    for name, title, kind in DOCS:
        src = os.path.join(BASE, name)
        if not os.path.exists(src):
            print('skip (missing):', name)
            continue
        s = slug(name)
        if kind == 'pdf':
            meta = conv_pdf(src, os.path.join(OUT, 'pdf', s))
        else:
            meta = conv_docx(src, os.path.join(OUT, 'docx', s))
        meta.update({'title': title, 'file': name, 'id': s})
        items.append(meta)
        print('ok:', name)
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump({'items': items}, f, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    main()
