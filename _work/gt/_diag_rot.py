# 临时诊断：检查 DETAIL Y 局部区域在旋转 0/90/270 度后的 OCR 结果，判断漏识尺寸是否因文字竖排导致。
import io
import os

import cv2
import numpy as np
import requests

ROOT = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
IMG = os.path.join(ROOT, 'AI原生人才计划', '飞沃-客户图纸图像数据集-脱敏版-v0.1',
                   '飞沃-客户图纸图像数据集-脱敏版-v0.1', '图纸图像', 'DWG-0001_p1.png')
URL = 'http://127.0.0.1:8001/ocr'

img = cv2.imdecode(np.fromfile(IMG, dtype=np.uint8), cv2.IMREAD_COLOR)
h, w = img.shape[:2]
print('image', w, 'x', h)


def ocr(crop, tag):
    crop = cv2.resize(crop, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
    ok, buf = cv2.imencode('.png', crop)
    r = requests.post(URL, files={'file': (tag + '.png', io.BytesIO(buf.tobytes()), 'image/png')},
                      data={'max_pages': '1'}, timeout=180)
    j = r.json()
    blocks = [b for p in j.get('pages', []) for b in p.get('blocks', [])]
    print('\n==', tag, 'blocks=', len(blocks))
    for b in blocks:
        t = b['text']
        if any(c.isdigit() for c in t):
            print('  [%.2f] %s' % (b.get('conf') or 0, t))


# DETAIL Y 标注在 (1595,2341)，局部视图应在它附近
x0, y0, x1, y1 = 900, 1900, 3200, 3600
region = img[y0:y1, x0:x1]
ocr(region, 'region-0')
ocr(cv2.rotate(region, cv2.ROTATE_90_CLOCKWISE), 'region-90')
ocr(cv2.rotate(region, cv2.ROTATE_90_COUNTERCLOCKWISE), 'region-270')
