from PIL import Image

src = r"AI原生人才计划\飞沃-客户图纸图像数据集-脱敏版-v0.1\飞沃-客户图纸图像数据集-脱敏版-v0.1\图纸图像\DWG-0001_p1.png"
im = Image.open(src)
c2 = im.crop((0, 300, 700, 800))
c2 = c2.resize((int(c2.width * 2.0), int(c2.height * 2.0)), Image.LANCZOS)
c2.save(r"_work\t_topleft.png")
print(c2.size)
