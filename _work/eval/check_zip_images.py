# -*- coding: utf-8 -*-
import io
import os
import zipfile

ZIPS = [
    r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\345ce2b2-c96e-451f-b01c-9a47bf1353ae.zip',
    r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\685e37f0-8aee-4120-b77f-e909b093077a.zip',
]
IMG = ('.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp', '.gif', '.webp',
       '.pdf', '.dwg', '.dxf', '.svg', '.emf', '.wmf')

total = 0
image_hits = []
for z in ZIPS:
    print('===', os.path.basename(z))
    with zipfile.ZipFile(z) as f:
        for i in f.infolist():
            total += 1
            ext = os.path.splitext(i.filename)[1].lower() or '(none)'
            flag = '  <-- 图片/图纸' if ext in IMG else ''
            if ext in IMG:
                image_hits.append(i.filename)
            print('%8d  %-9s  %s%s' % (i.file_size, ext, i.filename, flag))
        for i in f.infolist():
            if i.filename.lower().endswith('.docx'):
                with zipfile.ZipFile(io.BytesIO(f.read(i))) as d:
                    media = [m for m in d.namelist() if m.startswith('word/media/')]
                    print('   >> %s 内嵌媒体：%s' % (i.filename, media if media else '无'))
print('总条目', total, '| 图片/图纸类条目', len(image_hits))
