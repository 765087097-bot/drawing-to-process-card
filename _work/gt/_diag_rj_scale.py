# 临时诊断：RJ 图纸整图 OCR 在不同放大倍数下对漏识尺寸的表现。
import os
import sys
import time

import cv2
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'services', 'ocr'))
from main import _run_engine  # noqa: E402

ROOT = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
IMG = os.path.join(ROOT, 'AI原生人才计划', '飞沃-客户图纸图像数据集-脱敏版-v0.1',
                   '飞沃-客户图纸图像数据集-脱敏版-v0.1', '图纸图像', 'DWG-0002_p1.png')
img = cv2.imdecode(np.fromfile(IMG, dtype=np.uint8), cv2.IMREAD_COLOR)
print('image', img.shape[1], 'x', img.shape[0])

keys = ('34', '64', 'R6', 'R 6', '10', '15', '27', '5°', '5 0')
h, w = img.shape[:2]
for step, scale in ((1200, 3.0), (1000, 3.0)):
    t0 = time.time()
    hits = []
    n = 0
    for y0 in range(0, h, step):
        for x0 in range(0, w, step):
            tile = img[y0:min(h, y0 + step + 300), x0:min(w, x0 + step + 300)]
            if tile.size == 0:
                continue
            n += 1
            for b in _run_engine(tile, scale):
                if any(k in b['text'] for k in keys):
                    hits.append(b)
    print('\nstep=%d scale=%.1f tiles=%d 耗时=%.1fs 命中=%d' % (step, scale, n, time.time() - t0, len(hits)))
    for b in hits:
        print('  [%.2f] %s' % (b['conf'], b['text']))
