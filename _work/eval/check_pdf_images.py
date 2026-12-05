# -*- coding: utf-8 -*-
import fitz

PDF = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\overseas-drawing-analysis.pdf'

d = fitz.open(PDF)
print('页数:', d.page_count)
print('PDF 附件:', d.embfile_names() or '无')
total = 0
for i, p in enumerate(d):
    imgs = p.get_images(full=True)
    total += len(imgs)
    print('第 %2d 页 | 图像 %d 个 | 绘图指令 %d 条 | 文本字符 %d' %
          (i + 1, len(imgs), len(p.get_drawings()), len(p.get_text('text').strip())))
    for im in imgs:
        xref = im[0]
        info = d.extract_image(xref)
        print('        xref=%s %dx%d %s %d bytes' %
              (xref, info['width'], info['height'], info['ext'], len(info['image'])))
print('图像总数:', total)
