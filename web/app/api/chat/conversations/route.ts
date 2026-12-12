import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { can } from '@/lib/auth/roles';
import { getModel } from '@/lib/ai/models';
import { getSkill } from '@/lib/ai/skills';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 会话列表 / 新建会话
 *
 * 为什么不按 actor 过滤：这套系统是车间共用的工位终端（同一台机器上不同角色登录），
 * 会话属于"这台设备的账"，谁都能接着看——但要能看到"谁问的"（actor 字段）。
 * 若将来要按人隔离，只需在这里加 .eq('actor', currentUser())，前端不用改。
 */

function guard() {
  if (!can(currentRole(), 'viewCardDetail')) {
    return NextResponse.json({ ok: false, message: '当前角色不能使用问答' }, { status: 403 });
  }
  return null;
}

export async function GET(req: NextRequest) {
  const denied = guard();
  if (denied) return denied;

  const db = supabaseAdmin();
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim();
  const project = (req.nextUrl.searchParams.get('project') ?? '').trim();
  const includeArchived = req.nextUrl.searchParams.get('archived') === '1';

  let query = db
    .from('chat_conversations')
    .select('id, title, project, model, skill, message_count, last_message_at, updated_at, archived, actor, role')
    .order('updated_at', { ascending: false })
    .limit(100);
  if (!includeArchived) query = query.eq('archived', false);
  if (project) query = query.eq('project', project);
  if (q) query = query.ilike('title', `%${q}%`);

  const { data, error } = await query;
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });

  // 项目清单：从全部会话里取（不受当前过滤影响），保证侧栏项目灯不灭
  const { data: all } = await db
    .from('chat_conversations')
    .select('project')
    .eq('archived', false)
    .limit(500);
  const projects = Array.from(new Set((all ?? []).map((r) => (r as { project: string }).project)));

  return NextResponse.json({ ok: true, conversations: data ?? [], projects });
}

export async function POST(req: NextRequest) {
  const denied = guard();
  if (denied) return denied;

  let body: { title?: string; project?: string; model?: string; skill?: string; context?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    /* 允许空 body */
  }

  const db = supabaseAdmin();
  const { data, error } = await db
    .from('chat_conversations')
    .insert({
      title: (body.title ?? '新对话').slice(0, 60),
      project: (body.project ?? '默认项目').slice(0, 40),
      model: getModel(body.model ?? 'deepseek-chat').id,
      skill: getSkill(body.skill ?? '').id,
      context: body.context ?? {},
      actor: currentUser(),
      role: currentRole(),
    })
    .select('id, title, project, model, skill, message_count, updated_at')
    .single();

  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, conversation: data });
}
