# -*- coding: utf-8 -*-
"""把 4 张代表性图纸拼成一张预览图，便于人工一眼核对三档质量"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
TILES = [
    ("images/FLG-001_v1.png", "清晰 · PNG · FF 平面密封"),
    ("images/FLG-006_v3.png", "清晰 · PNG · RF 凸面密封（A-A 剖可见台阶）"),
    ("images/FLG-005_v2.jpg", "模糊扫描 · JPG"),
    ("images/FLG-009_v3.jpg", "手机拍照 · JPG"),
]
W = 900
font_path = "C:/Windows/Fonts/msyh.ttc"
font = ImageFont.truetype(font_path, 26)

tiles = []
for rel, cap in TILES:
    im = Image.open(ROOT / rel).convert("RGB")
    h = int(im.height * W / im.width)
    tiles.append((im.resize((W, h), Image.LANCZOS), cap))

pad, cap_h = 16, 40
total_h = sum(t[0].height + cap_h + pad for t in tiles) + pad
sheet = Image.new("RGB", (W + pad * 2, total_h), "white")
d = ImageDraw.Draw(sheet)
y = pad
for im, cap in tiles:
    sheet.paste(im, (pad, y))
    d.text((pad + 4, y + im.height + 6), cap, fill=(30, 30, 30), font=font)
    y += im.height + cap_h + pad

out = ROOT / "预览_四档样例.png"
sheet.save(out, quality=92)
print(out, sheet.size)
