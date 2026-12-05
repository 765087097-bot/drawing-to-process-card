# -*- coding: utf-8 -*-
"""把 B / C 两个版式各一张拼成预览图"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
TILES = [
    ("images/FLG-101_v1.png", "版式 B：通栏标题栏 + 技术要求左下 + 主视图上移 + 剖视右下"),
    ("images/FLG-116_v1.png", "版式 C：竖标题栏右上 + 技术要求图顶两栏 + 主视图左下 + 剖视上方 + 4×φ9 记法"),
]
W = 980
font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 24)

tiles = []
for rel, cap in TILES:
    im = Image.open(ROOT / rel).convert("RGB")
    h = int(im.height * W / im.width)
    tiles.append((im.resize((W, h), Image.LANCZOS), cap))

pad, cap_h = 16, 76
total = sum(t[0].height + cap_h + pad for t in tiles) + pad
sheet = Image.new("RGB", (W + pad * 2, total), "white")
d = ImageDraw.Draw(sheet)
y = pad
for im, cap in tiles:
    sheet.paste(im, (pad, y))
    # 说明文字过长时折两行
    if d.textlength(cap, font=font) > W:
        mid = cap.find("+", 12)
        d.text((pad + 4, y + im.height + 8), cap[:mid + 1], fill=(30, 30, 30), font=font)
        d.text((pad + 4, y + im.height + 40), cap[mid + 1:].strip(), fill=(30, 30, 30), font=font)
    else:
        d.text((pad + 4, y + im.height + 16), cap, fill=(30, 30, 30), font=font)
    y += im.height + cap_h + pad

out = ROOT / "预览_版式BC.png"
sheet.save(out, quality=92)
print(out, sheet.size)
