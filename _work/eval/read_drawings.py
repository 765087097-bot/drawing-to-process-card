# -*- coding: utf-8 -*-
"""图纸 -> 文本表示：让纯文本 harness（DeepSeek 等）能够"读"图纸。

输出（data/drawings_public/drawing_text/）：
  pages/<来源>__<页名>.json   每页一个结构化 JSON：尺寸、文本块（含 bbox、置信度、来源）
  pages/<来源>__<页名>.txt    同内容的阅读顺序纯文本，便于直接塞进上下文
  drawings.jsonl             全部页的汇总，一行一页（harness 直接逐行读）
  index.md                   人可读清单：来源、许可、页数、字符数、识别方式

用法：
  python _work/eval/read_drawings.py              # 全部
  python _work/eval/read_drawings.py --limit 3    # 只跑前 3 页试跑
  python _work/eval/read_drawings.py --no-ocr     # 只处理有文本层的 PDF
"""
import argparse
import csv
import json
import os
import sys

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
OUT = os.path.join(BASE, 'data', 'drawings_public', 'drawing_text')
PAGES = os.path.join(OUT, 'pages')
PDF_DIR = os.path.join(BASE, 'data', 'drawings_public', 'innerscene')
FW_DIR = os.path.join(BASE, 'AI原生人才计划', '飞沃-客户图纸图像数据集-脱敏版-v0.1',
                      '飞沃-客户图纸图像数据集-脱敏版-v0.1', '图纸图像')
FW_MAN = os.path.join(os.path.dirname(FW_DIR), '图纸清单.csv')

os.makedirs(PAGES, exist_ok=True)

_ocr = None


def ocr_engine():
    """惰性初始化 RapidOCR（本地 onnx 推理，不联网、不上传）。"""
    global _ocr
    if _ocr is None:
        from rapidocr_onnxruntime import RapidOCR
        _ocr = RapidOCR()
    return _ocr


def pdf_page(doc, i):
    """有文本层直接用 PyMuPDF 取词；无文本层返回 None。"""
    pg = doc[i]
    words = pg.get_text('words')
    if not words:
        return None
    blocks = []
    for x0, y0, x1, y1, text, bno, lno, wno in words:
        if not text.strip():
            continue
        blocks.append({'text': text, 'bbox': [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
                       'conf': None, 'block': bno, 'line': lno, 'src': 'pdf_text'})
    # 按行聚合成可读文本
    lines, cur_key, cur = [], None, []
    for b in blocks:
        key = (b['block'], b['line'])
        if key != cur_key:
            if cur:
                lines.append(' '.join(x['text'] for x in cur))
            cur_key, cur = key, []
        cur.append(b)
    if cur:
        lines.append(' '.join(x['text'] for x in cur))
    return blocks, lines, [pg.rect.width, pg.rect.height]


def ocr_image(path):
    """PNG -> 文本块。返回 (blocks, lines, [w, h])。"""
    import cv2
    import numpy as np
    # 用 imdecode 读，避免 cv2.imread 在中文路径下失败
    buf = np.fromfile(path, dtype=np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None:
        raise RuntimeError('读图失败')
    h, w = img.shape[:2]
    # 150 dpi 图纸的小字直接 OCR 会大面积误识，先放大再识别
    mx = max(w, h)
    scale = 2.0 if mx < 3000 else (1.5 if mx < 4500 else 1.0)
    if scale != 1.0:
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    res, _ = ocr_engine()(img)
    blocks = []
    for item in (res or []):
        box, text, conf = item[0], item[1], item[2]
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        if not str(text).strip():
            continue
        blocks.append({'text': str(text),
                       'bbox': [round(min(xs) / scale, 1), round(min(ys) / scale, 1),
                                round(max(xs) / scale, 1), round(max(ys) / scale, 1)],
                       'conf': round(float(conf), 4), 'src': 'ocr'})
    # 阅读顺序：先按 y 分行（阈值 = 文字高度中位数），行内按 x
    if blocks:
        hs = sorted(b['bbox'][3] - b['bbox'][1] for b in blocks)
        tol = max(8.0, hs[len(hs) // 2] * 0.6)
        blocks.sort(key=lambda b: (b['bbox'][1], b['bbox'][0]))
        rows, cur = [], [blocks[0]]
        for b in blocks[1:]:
            if abs(b['bbox'][1] - cur[-1]['bbox'][1]) <= tol:
                cur.append(b)
            else:
                rows.append(cur)
                cur = [b]
        rows.append(cur)
        lines = [' '.join(x['text'] for x in sorted(r, key=lambda z: z['bbox'][0])) for r in rows]
    else:
        lines = []
    return blocks, lines, [w, h]


def guess_fields(lines):
    """从文本行里粗提关键字段，作为 harness 的"摘要头"。仅做候选，不做判定。"""
    import re
    joined = '\n'.join(lines)
    pats = {
        '材料': r'(?:材料|MATERIAL|MAT\.?|材质)\s*[:：]?\s*([^\n|]{2,40})',
        '材料标准': r'(ISO\s*\d{3,5}|DIN\s*\d+[-\d]*|ASTM\s*[A-Z]\d+|GB/?T?\s*\d+)',
        '螺纹': r'(M\d{1,3}\s*[×x]\s*\d+(?:\.\d+)?|M\d{1,3}\s*\d?[Hh]\d?)',
        '表面处理': r'(发黑|阳极氧化|钝化|镀锌|镀铬|喷砂|喷塑|磷化|BLACKEN|ANODIZ\w*|PASSIVAT\w*|ZINC|CHROM\w*)',
        '热处理': r'(调质|淬火|回火|正火|退火|渗碳|固溶|T6|T651|HB\s?\d{2,3}|HRC\s?\d{1,2})',
        '比例': r'(SCALE|比例)\s*[:：]?\s*(\d+\s*:\s*\d+)',
        '图幅': r'\b(A0|A1|A2|A3|A4)\b',
        '重量': r'(\d+(?:\.\d+)?\s*kg)',
        '通用公差': r'(ISO\s*2768[-\w]*|GB/?T\s*1804[-\w]*|ASME\s*Y14\.5[-\w]*)',
    }
    found = {}
    for k, p in pats.items():
        m = re.search(p, joined, re.I)
        if m:
            found[k] = (m.group(m.lastindex) if m.lastindex else m.group(0)).strip()
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--no-ocr', action='store_true')
    a = ap.parse_args()

    tasks = []  # (来源, 页名, 类型, 路径, 许可证, 原始URL)
    import fitz
    if os.path.isdir(PDF_DIR):
        for f in sorted(os.listdir(PDF_DIR)):
            if f.lower().endswith('.pdf'):
                d = fitz.open(os.path.join(PDF_DIR, f))
                for i in range(d.page_count):
                    tasks.append(('nist', '%s_p%d' % (f[:-4], i + 1), 'pdf',
                                  (os.path.join(PDF_DIR, f), i),
                                  'US government work (public domain)',
                                  'https://www.innerscene.com/tools/library/drawings'))
                d.close()

    fw_lic = {}
    if os.path.exists(FW_MAN):
        for r in csv.DictReader(open(FW_MAN, encoding='utf-8-sig')):
            fw_lic[r.get('file', '')] = r
    if os.path.isdir(FW_DIR):
        for f in sorted(os.listdir(FW_DIR)):
            if f.lower().endswith(('.png', '.jpg', '.jpeg')):
                tasks.append(('feiwu', f[:-4], 'img', os.path.join(FW_DIR, f),
                              '内部授权脱敏数据（仅课题内使用，不得外传）', ''))

    if a.limit:
        tasks = tasks[:a.limit]

    summary, skipped = [], 0
    for n, (src, name, kind, payload, lic, url) in enumerate(tasks, 1):
        rec = {'来源': src, '页': name, '许可': lic, '来源URL': url,
               '识别方式': '', '文本块': 0, '字符数': 0, '字段候选': {}, '状态': ''}
        try:
            if kind == 'pdf':
                doc = fitz.open(payload[0])
                got = pdf_page(doc, payload[1])
                if got is None:
                    if a.no_ocr:
                        doc.close()
                        skipped += 1
                        continue
                    pix = doc[payload[1]].get_pixmap(dpi=300)
                    tmp = os.path.join(PAGES, '_tmp.png')
                    pix.save(tmp)
                    blocks, lines, size = ocr_image(tmp)
                    os.remove(tmp)
                    rec['识别方式'] = 'ocr(300dpi)'
                else:
                    blocks, lines, size = got
                    rec['识别方式'] = 'pdf_text'
                doc.close()
            else:
                if a.no_ocr:
                    skipped += 1
                    continue
                blocks, lines, size = ocr_image(payload)
                rec['识别方式'] = 'ocr'

            page = {'来源': src, '页': name, '许可': lic, '来源URL': url,
                    '识别方式': rec['识别方式'], '尺寸': size,
                    '字段候选': guess_fields(lines), '行数': len(lines),
                    'blocks': blocks, 'lines': lines}
            with open(os.path.join(PAGES, '%s__%s.json' % (src, name)), 'w', encoding='utf-8') as f:
                json.dump(page, f, ensure_ascii=False, indent=1)
            with open(os.path.join(PAGES, '%s__%s.txt' % (src, name)), 'w', encoding='utf-8') as f:
                f.write('【%s / %s】%s\n' % (src, name, lic))
                for k, v in page['字段候选'].items():
                    f.write('[%s] %s\n' % (k, v))
                f.write('-' * 40 + '\n')
                f.write('\n'.join(lines))

            rec.update({'文本块': len(blocks), '字符数': sum(len(x['text']) for x in blocks),
                        '字段候选': page['字段候选'], '状态': 'ok'})
            summary.append(rec)
            print('%3d/%d %-10s %-28s %-10s 块%-4d 字%-5d %s'
                  % (n, len(tasks), rec['识别方式'], name[:28], src, len(blocks),
                     rec['字符数'], ' '.join(page['字段候选'].keys())), flush=True)
        except Exception as e:
            rec['状态'] = 'err:%s:%s' % (type(e).__name__, str(e)[:60])
            summary.append(rec)
            print('%3d/%d ERR %-28s %s' % (n, len(tasks), name[:28], rec['状态']), flush=True)

    with open(os.path.join(OUT, 'drawings.jsonl'), 'w', encoding='utf-8') as f:
        for r in summary:
            if r['状态'] != 'ok':
                continue
            p = os.path.join(PAGES, '%s__%s.json' % (r['来源'], r['页']))
            page = json.load(open(p, encoding='utf-8'))
            f.write(json.dumps({'id': '%s/%s' % (r['来源'], r['页']), '许可': r['许可'],
                                '识别方式': r['识别方式'], '尺寸': page['尺寸'],
                                '字段候选': page['字段候选'],
                                '文本': '\n'.join(page['lines'])}, ensure_ascii=False) + '\n')

    ok = [r for r in summary if r['状态'] == 'ok']
    with open(os.path.join(OUT, 'index.md'), 'w', encoding='utf-8') as f:
        f.write('# 图纸文本化索引\n\n')
        f.write('共 %d 页可读，跳过 %d 页（无文本层或禁用 OCR）。\n\n' % (len(ok), skipped))
        f.write('> 用途：把图纸转换为纯文本，供 DeepSeek 等纯文本 harness 读取。\n')
        f.write('> 注意：文本只含"图上写了什么"，不含几何推理结论。\n\n')
        f.write('| 来源 | 页 | 方式 | 块 | 字符 | 字段候选 |\n|---|---|---|---|---|---|\n')
        for r in ok:
            f.write('| %s | `%s` | %s | %d | %d | %s |\n'
                    % (r['来源'], r['页'], r['识别方式'], r['文本块'], r['字符数'],
                       '、'.join(r['字段候选'].keys()) or '—'))
        bad = [r for r in summary if r['状态'] != 'ok']
        if bad:
            f.write('\n## 失败\n\n')
            for r in bad:
                f.write('- `%s/%s` %s\n' % (r['来源'], r['页'], r['状态']))

    print('\n完成：可读 %d 页，跳过 %d 页' % (len(ok), skipped))
    print('输出目录：%s' % OUT)
    print('harness 入口：drawings.jsonl（一行一页）')


if __name__ == '__main__':
    main()
