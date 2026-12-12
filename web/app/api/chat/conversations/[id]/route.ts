import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole } from '@/lib/env';
import { can } from '@/lib/auth/roles';
import { getModel } from '@/lib/ai/models';
import { getSkill } from '@/lib/ai/skills';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function guard() {
  if (!can(currentRole(), 'viewCardDetail')) {
    return NextResponse.json({ ok: false, message: '当前角色不能使用问答' }, { status: 403 });
  }
  return null;
}

/** 读一条会话的全部消息（用于历史恢复） */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const denied = guard();
  if (denied) return denied;

  const db = supabaseAdmin();
  const { data: conv, error } = await db
    .from('chat_conversations')
    .select('id, title, project, model, skill, context, message_count, last_message_at, archived, actor, role, created_at')
    .eq('id', params.id)
    .maybeSingle();
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
  if (!conv) return NextResponse.json({ ok: false, message: '会话不存在' }, { status: 404 });

  const { data: msgs, error: e2 } = await db
    .from('chat_messages')
    .select('seq, role, content, evidence, limitations, tool_calls, model, provider, trace_id, prompt_tokens, completion_tokens, cost_usd, latency_ms, status, created_at')
    .eq('conversation_id', params.id)
    .order('seq', { ascending: true });
  if (e2) return NextResponse.json({ ok: false, message: e2.message }, { status: 500 });

  return NextResponse.json({ ok: true, conversation: conv, messages: msgs ?? [] });
}

/** 改名 / 换项目 / 换模型 / 换技能 / 归档 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const denied = guard();
  if (denied) return denied;

  let body: { title?: string; project?: string; model?: string; skill?: string; archived?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim().slice(0, 60);
  if (typeof body.project === 'string' && body.project.trim()) patch.project = body.project.trim().slice(0, 40);
  if (typeof body.model === 'string') patch.model = getModel(body.model).id;
  if (typeof body.skill === 'string') patch.skill = getSkill(body.skill).id;
  if (typeof body.archived === 'boolean') patch.archived = body.archived;

  const db = supabaseAdmin();
  const { data, error } = await db
    .from('chat_conversations')
    .update(patch)
    .eq('id', params.id)
    .select('id, title, project, model, skill, archived, updated_at')
    .maybeSingle();
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ ok: false, message: '会话不存在' }, { status: 404 });
  return NextResponse.json({ ok: true, conversation: data });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const denied = guard();
  if (denied) return denied;

  const db = supabaseAdmin();
  const { error } = await db.from('chat_conversations').delete().eq('id', params.id);
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
