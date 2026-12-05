# -*- coding: utf-8 -*-
"""把公版 DXF 渲染成 150 dpi PNG，并统计 TEXT/MTEXT/DIMENSION，输出质量表。"""
import argparse
import csv
import glob
import os

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt
import ezdxf
from ezdxf.addons.drawing import RenderContext, Frontend
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend

BASE = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
SRC = os.path.join(BASE, 'data', 'drawings_public', 'innerscene_dxf')
PNG = os.path.join(SRC, 'png')
os.makedirs(PNG, exist_ok=True)


def render(path, out_png, dpi=150, max_px=4000):
    doc = ezdxf.readfile(path)
    msp = doc.modelspace()
    ext = doc.header.get('$EXTMAX'), doc.header.get('$EXTMIN')
    texts, dims, lines = 0, 0, 0
    for e in msp:
        t = e.dxftype()
        if t in ('TEXT', 'MTEXT', 'ATTRIB'):
            texts += 1
        elif t == 'DIMENSION':
            dims += 1
        elif t == 'LINE':
            lines += 1

    w, h = 12, 9
    if all(isinstance(v, tuple) for v in ext):
        dx = abs(ext[0][0] - ext[1][0]) or 1
        dy = abs(ext[0][1] - ext[1][1]) or 1
        ratio = dy / dx
        w = 12
        h = max(3, min(24, w * ratio))
    fig = plt.figure(figsize=(w, h))
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_facecolor('white')
    ctx = RenderContext(doc)
    out = MatplotlibBackend(ax)
    Frontend(ctx, out).draw_layout(msp, finalize=True)
    fig.savefig(out_png, dpi=dpi, facecolor='white')
    plt.close(fig)
    return texts, dims, lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    a = ap.parse_args()
    files = sorted(glob.glob(os.path.join(SRC, '*.dxf')))
    if a.limit:
        files = files[:a.limit]
    rows = []
    for i, p in enumerate(files, 1):
        name = os.path.splitext(os.path.basename(p))[0]
        png = os.path.join(PNG, name + '.png')
        rec = {'文件': name, 'TEXT': '', 'DIMENSION': '', 'LINE': '', '状态': ''}
        try:
            t, d, l = render(p, png)
            rec.update({'TEXT': t, 'DIMENSION': d, 'LINE': l, '状态': 'ok'})
            print('%3d/%d ok  TEXT=%-3d DIM=%-3d %s' % (i, len(files), t, d, name[:48]), flush=True)
        except Exception as e:
            rec['状态'] = 'err:%s' % type(e).__name__
            print('%3d/%d ERR %s %s' % (i, len(files), type(e).__name__, name[:40]), flush=True)
        rows.append(rec)

    table = os.path.join(SRC, 'quality.csv')
    with open(table, 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    ok = [r for r in rows if r['状态'] == 'ok']
    withdim = [r for r in ok if int(r['DIMENSION'] or 0) > 0 and int(r['TEXT'] or 0) >= 3]
    print('\n渲染成功 %d / %d；含标注(TEXT>=3 且 DIM>=1) %d 张' % (len(ok), len(rows), len(withdim)))
    print('质量表:', table)


if __name__ == '__main__':
    main()
