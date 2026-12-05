# 临时脚本：把作业交付 Markdown 转成带中文排版的 HTML，供 Edge 打印 PDF。
import os
import re

import markdown

ROOT = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
src = os.path.join(ROOT, 'docs', '作业交付_识别段.md')
out = os.path.join(ROOT, '_work', '作业交付_识别段.html')

text = open(src, encoding='utf-8').read()
body = markdown.markdown(text, extensions=['tables', 'fenced_code', 'sane_lists'])

# 表格里长 id 允许换行
body = body.replace('<table>', '<table class="t">')

html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>作业交付：识别段</title>
<style>
  @page {{ size: A4; margin: 18mm 16mm; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: "Microsoft YaHei", "Segoe UI", sans-serif; font-size: 10.5pt; line-height: 1.65; color: #1f2328; margin: 0; }}
  h1 {{ font-size: 19pt; color: #0b3d6b; border-bottom: 3px solid #0b3d6b; padding-bottom: 6px; margin: 0 0 12px; }}
  h2 {{ font-size: 14pt; color: #0b3d6b; margin: 22px 0 8px; border-left: 5px solid #2f7dc0; padding-left: 8px; }}
  h3 {{ font-size: 11.5pt; color: #24476b; margin: 16px 0 6px; }}
  p {{ margin: 6px 0; }}
  blockquote {{ margin: 10px 0; padding: 8px 12px; background: #f2f7fc; border-left: 4px solid #7aaed6; color: #33475b; }}
  table {{ width: 100%; border-collapse: collapse; margin: 8px 0 12px; font-size: 9.5pt; page-break-inside: auto; }}
  th, td {{ border: 1px solid #c9d4de; padding: 5px 7px; vertical-align: top; text-align: left; word-break: break-all; }}
  th {{ background: #eaf2f9; font-weight: 600; }}
  tr {{ page-break-inside: avoid; }}
  code {{ font-family: Consolas, "Courier New", monospace; background: #f3f4f6; padding: 1px 4px; border-radius: 3px; font-size: 9pt; }}
  pre {{ background: #f6f8fa; border: 1px solid #e1e4e8; border-radius: 4px; padding: 9px 12px; font-size: 8.8pt; line-height: 1.45; page-break-inside: avoid; overflow: hidden; }}
  pre code {{ background: none; padding: 0; font-size: 8.8pt; }}
  ul, ol {{ padding-left: 22px; margin: 6px 0; }}
  li {{ margin: 3px 0; }}
  hr {{ border: none; border-top: 1px solid #d0d7de; margin: 18px 0; }}
  a {{ color: #2f7dc0; text-decoration: none; }}
</style></head><body>
{body}
</body></html>"""

open(out, 'w', encoding='utf-8').write(html)
print(out)
