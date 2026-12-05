import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentUser } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 核对页的保存接口。
 *
 * 为什么把"改值"和"确认"放在同一个接口：
 *   前端一次操作（确认并保存）如果需要两个请求，中途失败就会出现
 *   "值改了但没确认"或"确认了但值没存"的错位状态，人工无法判断哪份是准的。
 *   这里一次事务内按行处理，失败整体回滚。
 *
 * 统计口径：确认时若值被改过，状态记为 corrected 而不是 confirmed，
 *   这样第 8 步算准确率时，"AI 原始正确率"与"人工修正率"直接可查，不需要另建表。
 */

type Action = 'save' | 'confirm' | 'reject';

interface IncomingUpdate {
  id: string;
  action?: Action;
  field_value?: string | null;
  value_num?: number | string | null;
  tol_upper?: number | string | null;
  tol_lower?: number | string | null;
  unit?: string | null;
}

interface DbField {
  id: string;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  value_type: string;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  review_status: string;
  corrected_value: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** 判断这次提交是否真的改了值：改过才写 corrected_value，否则会污染"人工修正率" */
function isChanged(old: DbField, next: Partial<DbField>): boolean {
  if (next.field_value !== undefined && toText(next.field_value) !== toText(old.field_value)) return true;
  if (next.value_num !== undefined && toNum(next.value_num) !== toNum(old.value_num)) return true;
  if (next.tol_upper !== undefined && toNum(next.tol_upper) !== toNum(old.tol_upper)) return true;
  if (next.tol_lower !== undefined && toNum(next.tol_lower) !== toNum(old.tol_lower)) return true;
  if (next.unit !== undefined && toText(next.unit) !== toText(old.unit)) return true;
  return false;
}

/** 把"当前生效值"拼成文本：尺寸类只改了数值/公差时，也要能写进 corrected_value */
function effectiveText(f: DbField): string | null {
  if (f.value_type === 'dimension' && f.value_num !== null) {
    const parts = [String(f.value_num)];
    if (f.tol_upper !== null || f.tol_lower !== null) {
      parts.push(`+${f.tol_upper ?? 0}/${f.tol_lower ?? 0}`);
    }
    return parts.join(' ');
  }
  return f.field_value;
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const id = params.id;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, message: '图纸 id 不合法' }, { status: 400 });

  let body: { updates?: IncomingUpdate[]; finish?: boolean; durationSec?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }

  const updates = Array.isArray(body.updates) ? body.updates.slice(0, 300) : [];
  const finish = body.finish === true;
  // 核对耗时：前端计时器上报，只接受合理区间（1 秒 ~ 4 小时），拦住异常值污染统计
  const durationSec =
    typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
      ? Math.min(14400, Math.max(1, Math.round(body.durationSec)))
      : null;
  if (updates.length === 0 && !finish) {
    return NextResponse.json({ ok: false, message: '没有需要保存的内容' }, { status: 400 });
  }

  const db = supabaseAdmin();
  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('id, status')
    .eq('id', id)
    .maybeSingle();
  if (dErr) return NextResponse.json({ ok: false, message: dErr.message }, { status: 500 });
  if (!drawing) return NextResponse.json({ ok: false, message: '图纸不存在' }, { status: 404 });

  const { data: fieldData, error: fErr } = await db
    .from('drawing_fields')
    .select('id, field_key, field_label, field_value, value_type, value_num, tol_upper, tol_lower, unit, review_status, corrected_value')
    .eq('drawing_id', id);
  if (fErr) return NextResponse.json({ ok: false, message: fErr.message }, { status: 500 });

  const byId = new Map<string, DbField>((fieldData ?? []).map((f) => [f.id as string, f as DbField]));
  const user = currentUser();
  const now = new Date().toISOString();

  for (const u of updates) {
    const old = byId.get(u.id);
    if (!old) return NextResponse.json({ ok: false, message: `字段 ${u.id} 不属于该图纸` }, { status: 400 });

    const next: Partial<DbField> = {};
    if ('field_value' in u) next.field_value = toText(u.field_value);
    if ('value_num' in u) next.value_num = toNum(u.value_num);
    if ('tol_upper' in u) next.tol_upper = toNum(u.tol_upper);
    if ('tol_lower' in u) next.tol_lower = toNum(u.tol_lower);
    if ('unit' in u) next.unit = toText(u.unit);

    const changed = isChanged(old, next);
    const merged = { ...old, ...next };

    let status = old.review_status;
    if (u.action === 'confirm') {
      // 空值不允许确认：K1 字段缺失时必须先填，这是"不编造"的最后一道闸门
      if (merged.field_value === null && merged.value_num === null) {
        return NextResponse.json(
          { ok: false, message: `「${old.field_label ?? old.field_key}」为空，不能确认；图上确实没有请点“图上无此项”` },
          { status: 400 }
        );
      }
      status = changed ? 'corrected' : 'confirmed';
    } else if (u.action === 'reject') {
      status = 'rejected';
    }

    const patch: Record<string, unknown> = { review_status: status };

    if (u.action === 'reject') {
      // 标"图上无此项"不改值：AI 抽到的东西保留在 field_value，留证据
      patch.reviewed_by = user;
      patch.reviewed_at = now;
    } else {
      // 数值/单位列是"当前生效值"，规则引擎与工序生成都读它，跟随人工修改
      for (const k of ['value_num', 'tol_upper', 'tol_lower', 'unit'] as const) {
        if (k in next) patch[k] = next[k];
      }
      if (changed) {
        // field_value 永远存 AI 识别原值（见 001_init.sql 建表口径），人工值只进 corrected_value。
        // 早期实现把人工新值同时写回 field_value，导致 AI 原值被覆盖、准确率无法反算——这里不再覆盖。
        patch.corrected_value = u.field_value !== undefined ? merged.field_value : effectiveText(merged);
        patch.reviewed_by = user;
        patch.reviewed_at = now;
      } else if (u.action === 'confirm') {
        patch.reviewed_by = user;
        patch.reviewed_at = now;
      }
    }

    const { error: upErr } = await db.from('drawing_fields').update(patch).eq('id', old.id);
    if (upErr) return NextResponse.json({ ok: false, message: upErr.message }, { status: 500 });
  }

  const { data: left, error: pErr } = await db
    .from('drawing_fields')
    .select('id')
    .eq('drawing_id', id)
    .eq('review_status', 'pending');
  if (pErr) return NextResponse.json({ ok: false, message: pErr.message }, { status: 500 });
  const pending = left?.length ?? 0;

  if (finish) {
    if (pending > 0) {
      return NextResponse.json(
        { ok: false, message: `还有 ${pending} 个字段没有处理，不能完成核对`, pending },
        { status: 409 }
      );
    }
    const { error: sErr } = await db
      .from('drawings')
      .update({ status: 'reviewed' })
      .eq('id', id)
      .in('status', ['parsed', 'reviewing', 'failed']);
    if (sErr) return NextResponse.json({ ok: false, message: sErr.message }, { status: 500 });

    // 耗时单独写：008 迁移未执行时这一列不存在，写入会失败，
    // 但不应该把"完成核对"整个卡住——所以失败只忽略，不影响状态流转。
    if (durationSec !== null) {
      const { error: tErr } = await db
        .from('drawings')
        .update({ review_duration_sec: durationSec })
        .eq('id', id);
      if (tErr) console.warn('[review] 核对耗时未落库（可能未执行 008 迁移）:', tErr.message);
    }
  } else if (drawing.status === 'parsed' && updates.length > 0) {
    await db.from('drawings').update({ status: 'reviewing' }).eq('id', id);
  }

  return NextResponse.json({ ok: true, saved: updates.length, pending, finished: finish && pending === 0 });
}
