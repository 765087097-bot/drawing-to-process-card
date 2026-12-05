# -*- coding: utf-8 -*-
"""Reusable docx styling helpers for the D2 deliverables."""
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

INK = RGBColor(0x11, 0x18, 0x27)
SUB = RGBColor(0x4B, 0x55, 0x63)
BLUE = RGBColor(0x1D, 0x4E, 0xD8)
GREEN = RGBColor(0x15, 0x80, 0x3D)
RED = RGBColor(0xB9, 0x1C, 0x1C)
ORANGE = RGBColor(0xB4, 0x53, 0x09)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)

BODY_FONT = '宋体'
HEAD_FONT = '微软雅黑'


def set_run_font(run, name=BODY_FONT, size=10.5, bold=False, color=INK, italic=False):
    run.font.name = name
    run.font.size = Pt(size)
    run.bold = bold
    run.italic = italic
    run.font.color.rgb = color
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts')
        rpr.append(rfonts)
    for attr in ('w:ascii', 'w:hAnsi', 'w:eastAsia', 'w:cs'):
        rfonts.set(qn(attr), name)


def shade(cell, hex_color):
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_color)
    tcpr.append(shd)


def cell_margins(table, top=0.05, bottom=0.05, left=0.10, right=0.10):
    tblpr = table._tbl.tblPr
    mar = OxmlElement('w:tblCellMar')
    for side, val in (('top', top), ('left', left), ('bottom', bottom), ('right', right)):
        el = OxmlElement(f'w:{side}')
        el.set(qn('w:w'), str(int(val * 567)))
        el.set(qn('w:type'), 'dxa')
        mar.append(el)
    tblpr.append(mar)


def table_borders(table, color='D1D5DB', size=4):
    tblpr = table._tbl.tblPr
    borders = OxmlElement('w:tblBorders')
    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        el = OxmlElement(f'w:{edge}')
        el.set(qn('w:val'), 'single')
        el.set(qn('w:sz'), str(size))
        el.set(qn('w:space'), '0')
        el.set(qn('w:color'), color)
        borders.append(el)
    tblpr.append(borders)


def set_col_widths(table, widths_cm, max_total=16.6):
    total = sum(widths_cm)
    if total > max_total:
        widths_cm = [w * max_total / total for w in widths_cm]
    table.autofit = False
    for row in table.rows:
        for idx, w in enumerate(widths_cm):
            if idx < len(row.cells):
                row.cells[idx].width = Cm(w)
    tblgrid = table._tbl.tblGrid
    for i, gridcol in enumerate(tblgrid.findall(qn('w:gridCol'))):
        if i < len(widths_cm):
            gridcol.set(qn('w:w'), str(int(widths_cm[i] * 567)))


def repeat_header(row):
    trpr = row._tr.get_or_add_trPr()
    el = OxmlElement('w:tblHeader')
    el.set(qn('w:val'), 'true')
    trpr.append(el)


def keep_row_together(row):
    trpr = row._tr.get_or_add_trPr()
    el = OxmlElement('w:cantSplit')
    el.set(qn('w:val'), 'true')
    trpr.append(el)


def para(doc, text='', size=10.5, color=INK, bold=False, align=None, space_before=0,
         space_after=6, line=1.45, indent_first=None, font=BODY_FONT):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing = line
    if indent_first:
        pf.first_line_indent = Cm(indent_first)
    if align:
        p.alignment = align
    if text:
        r = p.add_run(text)
        set_run_font(r, font, size, bold, color)
    return p


def rich(doc, segments, size=10.5, space_after=6, line=1.45, indent_first=0.74, align=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(0)
    pf.space_after = Pt(space_after)
    pf.line_spacing = line
    if indent_first:
        pf.first_line_indent = Cm(indent_first)
    if align:
        p.alignment = align
    for text, bold, color in segments:
        r = p.add_run(text)
        set_run_font(r, BODY_FONT, size, bold, color)
    return p


def h1(doc, num, text):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(18)
    pf.space_after = Pt(7)
    pf.keep_with_next = True
    r = p.add_run(f'{num}  {text}' if num else text)
    set_run_font(r, HEAD_FONT, 15, True, INK)
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single')
    bottom.set(qn('w:sz'), '8')
    bottom.set(qn('w:space'), '3')
    bottom.set(qn('w:color'), '1D4ED8')
    pbdr.append(bottom)
    ppr.append(pbdr)
    return p


def h2(doc, text, color=BLUE):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(11)
    pf.space_after = Pt(4)
    pf.keep_with_next = True
    r = p.add_run(text)
    set_run_font(r, HEAD_FONT, 11.5, True, color)
    return p


def h3(doc, text, color=INK):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(8)
    pf.space_after = Pt(3)
    pf.keep_with_next = True
    r = p.add_run(text)
    set_run_font(r, HEAD_FONT, 10.5, True, color)
    return p


def bullets(doc, items, size=10.5, indent=0.55, symbol='•', space_after=3):
    for it in items:
        p = doc.add_paragraph()
        pf = p.paragraph_format
        pf.left_indent = Cm(indent)
        pf.first_line_indent = Cm(-0.45)
        pf.space_after = Pt(space_after)
        pf.line_spacing = 1.4
        if isinstance(it, tuple):
            head, rest = it
            r = p.add_run(f'{symbol} ')
            set_run_font(r, BODY_FONT, size, False, BLUE)
            r = p.add_run(head)
            set_run_font(r, BODY_FONT, size, True, INK)
            r = p.add_run(rest)
            set_run_font(r, BODY_FONT, size, False, INK)
        else:
            r = p.add_run(f'{symbol} {it}')
            set_run_font(r, BODY_FONT, size, False, INK)


def add_table(doc, headers, rows, widths, font=8.6, header_bg='1F2937', zebra='F3F4F6',
              first_col_bold=False, align_center_cols=(), caption=None, note=None):
    if caption:
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(3)
        r = p.add_run(caption)
        set_run_font(r, HEAD_FONT, 8.8, True, SUB)
    t = doc.add_table(rows=1, cols=len(headers))
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    table_borders(t)
    cell_margins(t)
    hdr = t.rows[0]
    repeat_header(hdr)
    for i, h in enumerate(headers):
        c = hdr.cells[i]
        c.text = ''
        p = c.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.space_before = Pt(0)
        r = p.add_run(h)
        set_run_font(r, HEAD_FONT, font, True, WHITE)
        shade(c, header_bg)
    for ridx, row in enumerate(rows):
        cells = t.add_row().cells
        keep_row_together(t.rows[-1])
        for i, val in enumerate(row):
            c = cells[i]
            c.text = ''
            p = c.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.line_spacing = 1.12
            if i in align_center_cols:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            r = p.add_run(str(val))
            set_run_font(r, BODY_FONT, font, first_col_bold and i == 0,
                         INK if (first_col_bold and i == 0) else SUB)
            if zebra and ridx % 2 == 1:
                shade(c, zebra)
    set_col_widths(t, widths)
    if note:
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(8)
        r = p.add_run(note)
        set_run_font(r, BODY_FONT, 8, False, SUB)
    else:
        doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t


def callout(doc, title, lines, bg='EFF6FF', border='1D4ED8', title_color=BLUE, size=9.6):
    t = doc.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = t.rows[0].cells[0]
    shade(cell, bg)
    tcpr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement('w:tcBorders')
    left = OxmlElement('w:left')
    left.set(qn('w:val'), 'single'); left.set(qn('w:sz'), '18')
    left.set(qn('w:space'), '0'); left.set(qn('w:color'), border)
    borders.append(left)
    tcpr.append(borders)
    cell_margins(t, top=0.12, bottom=0.12, left=0.22, right=0.18)
    p = cell.paragraphs[0]
    p.paragraph_format.space_after = Pt(3)
    r = p.add_run(title)
    set_run_font(r, HEAD_FONT, size + 0.4, True, title_color)
    for ln in lines:
        p = cell.add_paragraph()
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.line_spacing = 1.35
        if isinstance(ln, tuple):
            head, rest = ln
            r = p.add_run(head)
            set_run_font(r, BODY_FONT, size, True, INK)
            r = p.add_run(rest)
            set_run_font(r, BODY_FONT, size, False, SUB)
        else:
            r = p.add_run(ln)
            set_run_font(r, BODY_FONT, size, False, SUB)
    set_col_widths(t, [17.4])
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def add_figure(doc, path, width_cm, caption):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(2)
    p.add_run().add_picture(path, width=Cm(width_cm))
    cp = doc.add_paragraph()
    cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cp.paragraph_format.space_after = Pt(8)
    r = cp.add_run(caption)
    set_run_font(r, BODY_FONT, 8.4, False, SUB)


def add_page_number_footer(section, left_text):
    footer = section.footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(left_text + '    第 ')
    set_run_font(r, BODY_FONT, 8.5, False, SUB)
    run = p.add_run()
    fld1 = OxmlElement('w:fldChar'); fld1.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText'); instr.set(qn('xml:space'), 'preserve'); instr.text = ' PAGE '
    fld2 = OxmlElement('w:fldChar'); fld2.set(qn('w:fldCharType'), 'end')
    run._r.append(fld1); run._r.append(instr); run._r.append(fld2)
    set_run_font(run, BODY_FONT, 8.5, False, SUB)
    r2 = p.add_run(' 页')
    set_run_font(r2, BODY_FONT, 8.5, False, SUB)


def new_doc(title_left):
    doc = Document()
    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(2.1)
    sec.bottom_margin = Cm(2.0)
    sec.left_margin = Cm(2.2)
    sec.right_margin = Cm(2.2)
    st = doc.styles['Normal']
    st.font.name = BODY_FONT
    st.font.size = Pt(10.5)
    st.element.rPr.rFonts.set(qn('w:eastAsia'), BODY_FONT)
    add_page_number_footer(sec, title_left)
    hp = sec.header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = hp.add_run('D2 材料 · 口径 v1.0 · 2026-10-24')
    set_run_font(r, BODY_FONT, 8, False, RGBColor(0x9C, 0xA3, 0xAF))
    return doc


def cover(doc, kicker, title, subtitle, meta):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(64)
    p.paragraph_format.space_after = Pt(4)
    r = p.add_run(kicker)
    set_run_font(r, HEAD_FONT, 10, True, BLUE)
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(6)
    r = p.add_run(title)
    set_run_font(r, HEAD_FONT, 26, True, INK)
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(20)
    r = p.add_run(subtitle)
    set_run_font(r, HEAD_FONT, 12, False, SUB)
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(14)
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single'); bottom.set(qn('w:sz'), '10')
    bottom.set(qn('w:space'), '1'); bottom.set(qn('w:color'), '1D4ED8')
    pbdr.append(bottom); ppr.append(pbdr)
    t = doc.add_table(rows=0, cols=2)
    table_borders(t, color='E5E7EB')
    cell_margins(t, top=0.10, bottom=0.10)
    for k, v in meta:
        cells = t.add_row().cells
        p = cells[0].paragraphs[0]; p.paragraph_format.space_after = Pt(0)
        r = p.add_run(k); set_run_font(r, BODY_FONT, 9.3, True, SUB)
        p = cells[1].paragraphs[0]; p.paragraph_format.space_after = Pt(0)
        r = p.add_run(v); set_run_font(r, BODY_FONT, 9.3, False, INK)
        shade(cells[0], 'F9FAFB')
    set_col_widths(t, [3.4, 13.8])
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(20)
    r = p.add_run('说明：本文件与配套交付共用同一套口径；凡数字均可在数据包或原型中回放。')
    set_run_font(r, BODY_FONT, 8.6, False, SUB)


def page_break(doc):
    doc.add_page_break()
