import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { supabaseAdmin } from '@/lib/supabase/server';
import { computeLockHash } from '@/lib/process/signoff';
import { embedCardById } from '@/lib/process/card-embed';
import { renderCardPdf } from '@/lib/pdf/render';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cell(v: unknown): string {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

function row(...cells: unknown[]): string {
  return cells.map(cell).join(',');
}

const ROLE_LABEL: Record<string, string> = {
  author: '工艺员',
  reviewer: '审核',
  approver: '主管',
};
const ACTION_LABEL: Record<string, string> = {
  submit: '提交',
  approve: '同意',
  reject: '驳回',
  revoke: '撤回',
};

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) {
    return NextResponse.json({ ok: false, message: '工序卡 id 不合法' }, { status: 400 });
  }
  const format = req.nextUrl.searchParams.get('format') ?? 'csv';
  if (!['csv', 'xlsx', 'pdf'].includes(format)) {
    return NextResponse.json(
      { ok: false, message: '只支持 format=csv、format=xlsx 或 format=pdf' },
      { status: 400 }
    );
  }

  const db = supabaseAdmin();
  const { data: card, error: cErr } = await db
    .from('process_cards')
    .select('*')
    .eq('id', params.id)
    .maybeSingle();
  if (cErr) return NextResponse.json({ ok: false, message: cErr.message }, { status: 500 });
  if (!card) return NextResponse.json({ ok: false, message: '工序卡不存在' }, { status: 404 });
  if (!['locked', 'exported'].includes(card.status)) {
    if (format === 'pdf') {
      return NextResponse.json(
        {
          ok: false,
          message: `卡片状态「${card.status}」不能导出 PDF，必须先完成四级签审并锁定`,
          hint: '请先完成工艺员提交、文控、工艺审核、质量审核、主管批准，卡片锁定后再导出',
        },
        { status: 403 }
      );
    }
    return NextResponse.json(
      { ok: false, message: `卡片状态「${card.status}」不能导出，必须先完成四级签审并锁定` },
      { status: 409 }
    );
  }

  const [{ data: drawing }, { data: fields }, { data: steps, error: sErr }, { data: signoffs }] =
    await Promise.all([
      db
        .from('drawings')
        .select('drawing_no, part_name, drawing_version')
        .eq('id', card.drawing_id)
        .maybeSingle(),
      db
        .from('drawing_fields')
        .select('field_key, field_value, corrected_value, review_status')
        .eq('drawing_id', card.drawing_id)
        .order('seq'),
      db.from('process_steps').select('*').eq('card_id', card.id).order('seq'),
      db
        .from('card_signoffs')
        .select('role, actor, action, comment, created_at')
        .eq('card_id', card.id)
        .order('created_at', { ascending: false }),
    ]);
  if (sErr) return NextResponse.json({ ok: false, message: sErr.message }, { status: 500 });

  const stepRows = (steps ?? []) as Record<string, unknown>[];
  if (!card.lock_hash) {
    return NextResponse.json(
      { ok: false, message: '这张卡没有锁定哈希，不能作为可执行文件导出' },
      { status: 409 }
    );
  }
  const actual = computeLockHash(
    card as unknown as Parameters<typeof computeLockHash>[0],
    stepRows
  );
  if (actual !== card.lock_hash) {
    return NextResponse.json(
      {
        ok: false,
        message: '内容与锁定哈希不一致，已拒绝导出',
        hint: '卡片或工序在锁定后被改动过，请核查数据库变更记录',
      },
      { status: 409 }
    );
  }

  const fieldMap = new Map<string, string>();
  for (const f of fields ?? []) {
    if (!['confirmed', 'corrected'].includes(f.review_status)) continue;
    const v = f.corrected_value ?? f.field_value;
    if (v !== null && v !== '') fieldMap.set(f.field_key, String(v));
  }

  const latest = (role: string, action: string) =>
    (signoffs ?? []).find((s) => s.role === role && s.action === action);

  const submit = latest('author', 'submit');
  const docChecked = latest('doc_control', 'approve');
  const reviewed = latest('reviewer', 'approve');
  const qualityChecked = latest('quality', 'approve');
  const approved = latest('approver', 'approve');

  const meta: [string, unknown][] = [
    ['工序卡号', card.card_no],
    ['版本', `v${card.card_version}`],
    ['图纸号', drawing?.drawing_no ?? ''],
    ['零件名称', drawing?.part_name ?? ''],
    ['图纸版本', drawing?.drawing_version ?? ''],
    ['材料', fieldMap.get('material') ?? ''],
    ['数量', fieldMap.get('quantity') ?? ''],
    ['表面处理', fieldMap.get('surface_treatment') ?? ''],
    ['热处理', fieldMap.get('heat_treatment') ?? ''],
    ['规则校验', `阻断 ${card.blocked_count} / 提醒 ${card.warn_count}`],
    ['工艺员', submit ? `${submit.actor}（${submit.created_at}）` : ''],
    ['文控', docChecked ? `${docChecked.actor}（${docChecked.created_at}）` : ''],
    ['工艺审核', reviewed ? `${reviewed.actor}（${reviewed.created_at}）` : ''],
    ['质量审核', qualityChecked ? `${qualityChecked.actor}（${qualityChecked.created_at}）` : ''],
    ['主管批准', approved ? `${approved.actor}（${approved.created_at}）` : ''],
    ['锁定时间', card.locked_at ?? ''],
    ['内容哈希', card.lock_hash],
  ];

  const stepHeader = [
    '工序号',
    '工序名称',
    '工序内容',
    '设备',
    '夹具',
    '刀具',
    '量具',
    '转速rpm',
    '进给mm/r',
    '切深mm',
    '冷却',
    '单件工时min',
    '准备工时min',
    '检验项',
    '检验方法',
    '首件检验',
    '巡检频次',
    '依据类型',
    '依据',
  ];

  const stepAoa = stepRows.map((s) => [
    s.step_no,
    s.step_name,
    s.step_content,
    s.equipment,
    s.fixture,
    s.tool,
    s.gauge,
    s.spindle_rpm,
    s.feed_rate,
    s.cut_depth,
    s.cooling,
    s.unit_time_min,
    s.setup_time_min,
    s.inspection_item,
    s.inspection_method,
    s.first_article === null ? '' : s.first_article ? '是' : '否',
    s.patrol_freq,
    s.basis_type,
    s.basis,
  ]);

  const note = '本文件由系统导出。AI 只生成草稿，内容经工艺员确认、文控/工艺/质量/主管四级签审后锁定。';

  let body: Blob | string;
  let contentType: string;
  let filename: string;

  if (format === 'pdf') {
    const pdfInput = {
      card: card as Record<string, unknown>,
      drawing: (drawing ?? null) as Record<string, unknown> | null,
      fields: (fields ?? []) as Record<string, unknown>[],
      steps: stepRows,
      signoffs: (signoffs ?? []) as Record<string, unknown>[],
    };
    let pdfBytes: Uint8Array;
    try {
      pdfBytes = await renderCardPdf(pdfInput);
    } catch (e) {
      const err = (e ?? {}) as Partial<Error> & { hint?: string };
      return NextResponse.json(
        {
          ok: false,
          message: err.message || 'PDF 生成失败，请稍后重试',
          hint: err.hint,
        },
        { status: 500 }
      );
    }
    body = new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' });
    contentType = 'application/pdf';
    filename = `${card.card_no}-v${card.card_version}.pdf`;
  } else if (format === 'xlsx') {
    const wb = XLSX.utils.book_new();

    const cardAoa: unknown[][] = [
      ...meta.map(([k, v]) => [k, v]),
      [],
      stepHeader,
      ...stepAoa,
      [],
      ['说明', note],
    ];
    const ws = XLSX.utils.aoa_to_sheet(cardAoa);
    ws['!cols'] = [
      { wch: 14 },
      { wch: 18 },
      { wch: 38 },
      { wch: 18 },
      { wch: 14 },
      { wch: 14 },
      { wch: 14 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 12 },
      { wch: 12 },
      { wch: 20 },
      { wch: 16 },
      { wch: 10 },
      { wch: 10 },
      { wch: 12 },
      { wch: 40 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, '工序卡');

    const ruleItems = Array.isArray((card.rule_check as { items?: unknown })?.items)
      ? ((card.rule_check as { items: Record<string, unknown>[] }).items ?? [])
      : [];
    const ruleAoa: unknown[][] = [['规则编号', '名称', '状态', '说明', '建议']];
    for (const it of ruleItems) {
      ruleAoa.push([
        it.ruleCode ?? it.code ?? '',
        it.name ?? '',
        it.status ?? '',
        it.detail ?? it.message ?? '',
        it.hint ?? '',
      ]);
    }
    const ruleWs = XLSX.utils.aoa_to_sheet(ruleAoa);
    ruleWs['!cols'] = [{ wch: 10 }, { wch: 28 }, { wch: 10 }, { wch: 70 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(wb, ruleWs, '规则校验');

    const signoffAoa: unknown[][] = [['角色', '签字人', '动作', '意见', '时间']];
    for (const s of signoffs ?? []) {
      signoffAoa.push([
        ROLE_LABEL[s.role] ?? s.role,
        s.actor,
        ACTION_LABEL[s.action] ?? s.action,
        s.comment ?? '',
        s.created_at,
      ]);
    }
    const signoffWs = XLSX.utils.aoa_to_sheet(signoffAoa);
    signoffWs['!cols'] = [{ wch: 10 }, { wch: 16 }, { wch: 10 }, { wch: 40 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(wb, signoffWs, '签审记录');

    const fieldAoa: unknown[][] = [['字段键', '字段值', '复核状态']];
    for (const f of fields ?? []) {
      if (f.review_status === 'pending') continue;
      fieldAoa.push([f.field_key, f.corrected_value ?? f.field_value ?? '', f.review_status]);
    }
    const fieldWs = XLSX.utils.aoa_to_sheet(fieldAoa);
    fieldWs['!cols'] = [{ wch: 22 }, { wch: 36 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, fieldWs, '图纸字段');

    contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    filename = `${card.card_no}-v${card.card_version}.xlsx`;
    body = new Blob([new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))], {
      type: contentType,
    });
  } else {
    const lines: string[] = [];
    for (const [k, v] of meta) lines.push(row(k, v));
    lines.push('');
    lines.push(row(...stepHeader));
    for (const r of stepAoa) lines.push(row(...r));
    lines.push('');
    lines.push(row('说明', note));
    body = '\ufeff' + lines.join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
    filename = `${card.card_no}-v${card.card_version}.csv`;
  }

  if (card.status === 'locked') {
    await db
      .from('process_cards')
      .update({ status: 'exported', exported_at: new Date().toISOString() })
      .eq('id', card.id)
      .eq('status', 'locked');
  }

  // 导出即入池：把这张定稿卡的摘要写成向量，供以后的相似检索召回。
  // 只降级不阻断——向量写不进去不能影响工艺员拿到文件，但失败原因要留在日志里。
  if (!card.embedding) {
    const r = await embedCardById(db, card.id);
    if (r.status === 'failed') console.warn(`[card-embed] ${card.card_no} 入池失败：${r.reason}`);
  }

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    },
  });
}
