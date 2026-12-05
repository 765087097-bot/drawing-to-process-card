# -*- coding: utf-8 -*-
"""把 docs 下的 Markdown 转成可打印 HTML（配合 _work/html2pdf.mjs 出 PDF）。
用法：python _work/md2pdf.py <输入.md> <输出.html>
"""
import pathlib
import sys

import markdown

src_path = pathlib.Path(sys.argv[1])
out_path = pathlib.Path(sys.argv[2])
text = src_path.read_text(encoding='utf-8')
body = markdown.markdown(text, extensions=['tables', 'fenced_code', 'sane_lists'])

CSS = """
:root{--ink:#1f2937;--muted:#6b7280;--line:#d7dee8;--blue:#1d4ed8;--soft:#f5f8fc}
*{box-sizing:border-box}
body{margin:0;font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;
     color:var(--ink);font-size:10.5pt;line-height:1.65}
.page{max-width:190mm;margin:0 auto}
h1{font-size:19pt;line-height:1.3;margin:0 0 6px;color:#0f172a}
h2{font-size:14pt;margin:20px 0 8px;padding-bottom:4px;border-bottom:2px solid var(--blue);
   color:#0f172a;break-after:avoid}
h3{font-size:11.5pt;margin:14px 0 6px;color:#111827;break-after:avoid}
p{margin:6px 0}
blockquote{margin:10px 0;padding:8px 12px;background:var(--soft);border-left:3px solid var(--blue);
           color:#334155;font-size:9.6pt}
blockquote p{margin:3px 0}
table{width:100%;border-collapse:collapse;margin:8px 0 12px;font-size:8.9pt;line-height:1.45}
th,td{border:1px solid var(--line);padding:4px 6px;vertical-align:top;text-align:left}
th{background:#eef4fd;font-weight:600;color:#0f172a}
thead{display:table-header-group}
tr{break-inside:avoid}
tbody tr:nth-child(even){background:#fafcff}
code{font-family:Consolas,"Courier New",monospace;font-size:8.6pt;background:#f1f5f9;
     padding:1px 4px;border-radius:3px}
pre{background:#0f172a;color:#e2e8f0;padding:9px 11px;border-radius:6px;font-size:8.2pt;
    line-height:1.5;overflow:visible;white-space:pre-wrap;word-break:break-word;break-inside:avoid}
pre code{background:none;color:inherit;padding:0;font-size:inherit}
ul,ol{margin:6px 0 10px;padding-left:20px}
li{margin:3px 0}
hr{border:none;border-top:1px solid var(--line);margin:16px 0}
strong{color:#0f172a}
@page{size:A4 portrait;margin:15mm 14mm 14mm}
"""

html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>{src_path.stem}</title><style>{CSS}</style></head>
<body><div class="page">
{body}
</div></body></html>"""

out_path.write_text(html, encoding='utf-8')
print(f'已生成 {out_path}（{len(html)} chars）')
