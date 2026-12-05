# -*- coding: utf-8 -*-
"""极简 Markdown -> DOCX（够用即止：标题/段落/表格/列表/引用/代码/加粗）
用法: python md2docx.py <in.md> <out.docx>
"""
import re
import sys
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor, Cm

INLINE = re.compile(r'(\*\*[^*]+\*\*|`[^`]+`)')


def set_cn_font(run, name='微软雅黑', size=None, bold=None, color=None, mono=False):
    f = run.font
    f.name = 'Consolas' if mono else name
    run._element.rPr.rFonts.set(qn('w:eastAsia'), name)
    if size:
        f.size = Pt(size)
    if bold is not None:
        f.bold = bold
    if color:
        f.color.rgb = RGBColor(*color)


def add_inline(par, text, size=10.5, base_bold=False, color=None):
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith('**') and part.endswith('**'):
            r = par.add_run(part[2:-2])
            set_cn_font(r, size=size, bold=True, color=color)
        elif part.startswith('`') and part.endswith('`'):
            r = par.add_run(part[1:-1])
            set_cn_font(r, size=size - 0.5, bold=base_bold, color=(0x8B, 0x2E, 0x2E), mono=True)
        else:
            r = par.add_run(part)
            set_cn_font(r, size=size, bold=base_bold, color=color)


def split_row(line):
    line = line.strip()
    if line.startswith('|'):
        line = line[1:]
    if line.endswith('|'):
        line = line[:-1]
    return [c.strip() for c in line.split('|')]


def is_sep(line):
    return bool(re.match(r'^\|?[\s:|-]+\|[\s:|-]*$', line.strip())) and '-' in line


def main(src, dst):
    lines = open(src, encoding='utf-8').read().split('\n')
    doc = Document()
    sec = doc.sections[0]
    sec.left_margin = sec.right_margin = Cm(2.2)
    sec.top_margin = sec.bottom_margin = Cm(2.0)
    normal = doc.styles['Normal']
    normal.font.name = '微软雅黑'
    normal.element.rPr.rFonts.set(qn('w:eastAsia'), '微软雅黑')
    normal.font.size = Pt(10.5)
    normal.paragraph_format.line_spacing = 1.35
    normal.paragraph_format.space_after = Pt(4)

    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        s = line.strip()

        if not s:
            i += 1
            continue

        # 代码块
        if s.startswith('```'):
            i += 1
            buf = []
            while i < n and not lines[i].strip().startswith('```'):
                buf.append(lines[i])
                i += 1
            i += 1
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.4)
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.line_spacing = 1.15
            r = p.add_run('\n'.join(buf))
            set_cn_font(r, size=8.5, mono=True, color=(0x33, 0x33, 0x33))
            continue

        # 表格
        if s.startswith('|') and i + 1 < n and is_sep(lines[i + 1]):
            header = split_row(s)
            i += 2
            body = []
            while i < n and lines[i].strip().startswith('|'):
                body.append(split_row(lines[i]))
                i += 1
            cols = len(header)
            t = doc.add_table(rows=1, cols=cols)
            t.style = 'Table Grid'
            t.alignment = WD_TABLE_ALIGNMENT.CENTER
            t.autofit = True
            for ci, h in enumerate(header):
                cell = t.rows[0].cells[ci]
                cell.text = ''
                p = cell.paragraphs[0]
                p.paragraph_format.space_after = Pt(1)
                add_inline(p, h, size=9, base_bold=True)
            for row in body:
                cells = t.add_row().cells
                for ci in range(cols):
                    val = row[ci] if ci < len(row) else ''
                    cells[ci].text = ''
                    p = cells[ci].paragraphs[0]
                    p.paragraph_format.space_after = Pt(1)
                    p.paragraph_format.line_spacing = 1.1
                    add_inline(p, val, size=9)
            sp = doc.add_paragraph()
            sp.paragraph_format.space_after = Pt(2)
            continue

        # 标题
        m = re.match(r'^(#{1,6})\s+(.*)$', s)
        if m:
            lvl = len(m.group(1))
            text = m.group(2).strip()
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(14 if lvl <= 2 else 10)
            p.paragraph_format.space_after = Pt(6)
            size = {1: 18, 2: 14, 3: 12, 4: 11}.get(lvl, 10.5)
            r = p.add_run(text)
            set_cn_font(r, size=size, bold=True, color=(0x1F, 0x2A, 0x44))
            i += 1
            continue

        # 引用
        if s.startswith('>'):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6)
            add_inline(p, s.lstrip('> ').strip(), size=9.5, color=(0x55, 0x55, 0x55))
            i += 1
            continue

        # 列表
        m = re.match(r'^(\s*)([-*]|\d+\.)\s+(.*)$', line)
        if m:
            indent = len(m.group(1))
            ordered = m.group(2)[0].isdigit()
            style = 'List Number' if ordered else 'List Bullet'
            try:
                p = doc.add_paragraph(style=style)
            except KeyError:
                p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6 + indent * 0.4)
            p.paragraph_format.space_after = Pt(2)
            add_inline(p, m.group(3), size=10.5)
            i += 1
            continue

        # 分隔线
        if re.match(r'^-{3,}$', s):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(6)
            r = p.add_run('─' * 40)
            set_cn_font(r, size=8, color=(0xBB, 0xBB, 0xBB))
            i += 1
            continue

        # 普通段落
        p = doc.add_paragraph()
        add_inline(p, s, size=10.5)
        i += 1

    doc.save(dst)
    print('已生成:', dst)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
