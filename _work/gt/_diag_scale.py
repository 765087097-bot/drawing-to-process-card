# 临时诊断：比较不同分块/放大参数对 BD 漏识尺寸的召回与耗时。
import os
import sys
import time

import cv2
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'services', 'ocr'))
from main import _run_engine  # noqa: E402

ROOT = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
IMG = os.path.join(ROOT, 'AI原生人才计划', '飞沃-客户图纸图像数据集-脱敏版-v0.1',
                   '飞沃-客户图纸图像数据集-脱敏版-v0.1', '图纸图像', 'DWG-0001_p1.png')
img = cv2.imdecode(np.fromfile(IMG, dtype=np.uint8), cv2.IMREAD_COLOR)
h, w = img.shape[:2]


def run(step, overlap, scale, keys):
    t0 = time.time()
    hits = []
    n = 0
    for y0 in range(0, h, step):
        for x0 in range(0, w, step):
            tile = img[y0:min(h, y0 + step + overlap), x0:min(w, x0 + step + overlap)]
            if tile.size == 0:
                continue
            n += 1
            for b in _run_engine(tile, scale):
                t = b['text']
                if any(k in t for k in keys):
                    hits.append((x0, y0, t, b['conf']))
    print('step=%d scale=%.1f tiles=%d 耗时=%.1fs 命中=%d' % (step, scale, n, time.time() - t0, len(hits)))
    for f in hits:
        print('   tile', f[0], f[1], '[%.2f]' % f[3], f[2])


keys = ('58', '32', '2,0', '2.0', 'R7', 'R 7')
run(1500, 300, 2.0, keys)
run(1500, 300, 3.0, keys)
