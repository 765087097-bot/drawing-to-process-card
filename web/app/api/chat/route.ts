import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { can, ROLE_LABEL } from '@/lib/auth/roles';
import { DeepSeekError } from '@/lib/ai/deepseek';
import { chatWithModel, costOf, parseJsonLoose } from '@/lib/ai/llm';
import { getModel, listModels } from '@/lib/ai/models';
import { getSkill, SKILLS } from '@/lib/ai/skills';
import { logAi } from '@/lib/ai/log';
import { runTool, toolSpecFor } from '@/lib/ai/chat-tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * 对话接口（只读 + 可换模型 + 可挂技能 + 落历史）
 *
 * 为什么不是"把问题直接丢给模型"：
 *   1. 模型不知道库里有什么，直接问就会开始编卡号和工时的"常见值"；
 *   2. 企业要的回答必须能指回"哪张表哪一行"——所以先让它说要查什么，再由工具给真数据；
 *   3. 写操作一律不在本页提供，改卡请到对应的核对/工序卡页面，签审记录才留得住。
 *
 * 输出契约（固定三块）：answer / evidence / limitations。
 * 追不到证据的结论，模型必须写进 limitations 而不是硬答。
 */

const MAX_ROUNDS = 4;

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface FinalPayload {
  answer: string;
  evidence: string[];
  limitations: string[];
}

function buildSystem(modelLabel: string, skillId: string): string {
  const skill = getSkill(skillId);
  return `
你是「图纸→工序卡」系统的只读问答助手，服务对象是机加工艺相关的岗位。
当前技能：${skill.name}（${skill.desc}）
当前模型：${modelLabel}

铁律：
1. 你只能通过给定工具取数，不许凭常识编造图号、尺寸、工时、规则编号。
2. 工具没返回的数据，就在 limitations 里写"没有查到"，不要补一个"看起来合理"的值。
3. 你没有任何写权限：不能改字段、不能改工序、不能签审。用户要求修改时，告诉他去哪个页面做。
4. 每个结论都要能指回证据（表名 + 行数 + 关键字段），写进 evidence。
5. 回答用中文，简短、直接、分点；不要复述工具原始 JSON。
6. ${skill.prompt}

${toolSpecFor(skill.tools)}

每次回复只能是一个 JSON，二选一：
A) 还需要查数据：{"tool":"工具名","args":{...},"why":"为什么查这个"}
B) 可以回答了：{"final":{"answer":"...","evidence":["..."],"limitations":["..."]}}
`.trim();
}

function normalizeFinal(v: unknown): FinalPayload | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const answer = typeof o.answer === 'string' ? o.answer.trim() : '';
  if (!answer) return null;
  const arr = (x: unknown): string[] =>
    Array.isArray(x) ? x.filter((i) => typeof i === 'string').map((i) => String(i)) : [];
  return { answer, evidence: arr(o.evidence), limitations: arr(o.limitations) };
}

export async function POST(req: NextRequest) {
  const role = currentRole();
  // 与"看卡详情"同权：销售/访客看不到工艺内容，也就不该问得到
  if (!can(role, 'viewCardDetail')) {
    return NextResponse.json(
      { ok: false, message: `当前角色「${ROLE_LABEL[role]}」不能使用问答（需要能查看工序卡详情）` },
      { status: 403 }
    );
  }

  let body: {
    conversationId?: string;
    messages?: unknown;
    model?: string;
    skill?: string;
    context?: { drawingId?: string; cardId?: string };
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const messages: ChatTurn[] = rawMessages
    .filter((m): m is ChatTurn => {
      const o = m as Record<string, unknown>;
      return (o?.role === 'user' || o?.role === 'assistant') && typeof o.content === 'string';
    })
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    return NextResponse.json({ ok: false, message: '最后一条必须是用户提问' }, { status: 400 });
  }

  const db = supabaseAdmin();
  const traceId = randomUUID();
  const actor = currentUser();
  const started = Date.now();

  const firstQ = messages[messages.length - 1].content;
  const skill = getSkill(body.skill ?? '');
  const modelSpec = getModel(body.model ?? 'deepseek-chat');

  // 会话：没有就建一个，标题取第一句问题（超过 24 字截断）
  let conversationId = body.conversationId ?? '';
  let convSeq = 0;
  if (conversationId) {
    const { data: conv } = await db
      .from('chat_conversations')
      .select('id, message_count')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv) return NextResponse.json({ ok: false, message: '会话不存在或已删除' }, { status: 404 });
    convSeq = (conv as { message_count: number }).message_count ?? 0;
  } else {
    const { data: created, error } = await db
      .from('chat_conversations')
      .insert({
        title: firstQ.replace(/\s+/g, ' ').slice(0, 24) || '新对话',
        model: modelSpec.id,
        skill: skill.id,
        context: body.context ?? {},
        actor,
        role,
      })
      .select('id')
      .single();
    if (error || !created) {
      return NextResponse.json({ ok: false, message: `建会话失败：${error?.message}` }, { status: 500 });
    }
    conversationId = created.id as string;
  }

  // 先落用户这条，再跑模型：即使模型挂了，问题也留得住
  await db.from('chat_messages').insert({
    conversation_id: conversationId,
    seq: convSeq + 1,
    role: 'user',
    content: firstQ.slice(0, 4000),
  });

  // 上下文注入：页面上带着某张图/某张卡进来时，先把它的 id 给模型，省一轮 find
  const ctxLines: string[] = [];
  if (body.context?.drawingId) ctxLines.push(`当前图纸 id：${body.context.drawingId}`);
  if (body.context?.cardId) ctxLines.push(`当前工序卡 id：${body.context.cardId}`);
  if (ctxLines.length) ctxLines.push('用户说的"这张图/这张卡"指上面这个。');

  const conversation: string[] = [];
  if (ctxLines.length) conversation.push(`【上下文】\n${ctxLines.join('\n')}`);
  for (const m of messages) {
    conversation.push(`${m.role === 'user' ? '用户' : '助手'}：${m.content}`);
  }

  let final: FinalPayload | null = null;
  const toolCalls: { name: string; args: Record<string, unknown>; evidence: string }[] = [];
  const limitations: string[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let lastModel = modelSpec.label;
  let error: string | null = null;

  try {
    for (let round = 1; round <= MAX_ROUNDS; round += 1) {
      const userMsg = `${conversation.join('\n\n')}\n\n这是第 ${round} 轮。请按契约返回一个 JSON。`;
      const res = await chatWithModel({
        modelId: modelSpec.id,
        system: buildSystem(modelSpec.label, skill.id),
        user: userMsg,
        temperature: 0,
      });
      lastModel = modelSpec.label;
      promptTokens += res.usage.prompt_tokens ?? 0;
      completionTokens += res.usage.completion_tokens ?? 0;

      const parsed = parseJsonLoose(res.content);
      if (!parsed) {
        limitations.push('模型返回的不是合法 JSON，本轮中止');
        break;
      }

      if (parsed.final) {
        final = normalizeFinal(parsed.final);
        if (!final) limitations.push('模型给了 final 但缺少 answer 字段');
        break;
      }

      const toolName = typeof parsed.tool === 'string' ? parsed.tool : '';
      if (!toolName) {
        limitations.push('模型既没有给工具也没有给答案，本轮中止');
        break;
      }
      if (!(skill.tools as readonly string[]).includes(toolName)) {
        limitations.push(`技能「${skill.name}」不允许调用工具 ${toolName}`);
        break;
      }

      const args = (parsed.args && typeof parsed.args === 'object' ? parsed.args : {}) as Record<string, unknown>;
      const result = await runTool(db, toolName, args);
      toolCalls.push({ name: toolName, args, evidence: result.evidence });
      if (result.limitations?.length) limitations.push(...result.limitations);

      const toolMsg =
        `【第 ${round} 轮工具结果】${toolName}\n` +
        `证据：${result.evidence}\n` +
        `数据：${JSON.stringify(result.data).slice(0, 4000)}` +
        (result.limitations?.length ? `\n缺口：${result.limitations.join('；')}` : '');
      conversation.push(`助手要查：${toolName}(${JSON.stringify(args)})`);
      conversation.push(toolMsg);

      if (round === MAX_ROUNDS) {
        limitations.push(`已达到 ${MAX_ROUNDS} 轮上限，可能还有没查完的部分`);
      }
    }
  } catch (e) {
    error = e instanceof DeepSeekError ? e.message : (e as Error).message;
  }

  const latencyMs = Date.now() - started;
  const costUsd = costOf(modelSpec, promptTokens, completionTokens);
  const mergedLimitations = Array.from(new Set([...(final?.limitations ?? []), ...limitations]));

  // 审计口径：每次模型调用都留一行
  await logAi({
    traceId,
    drawingId: body.context?.drawingId ?? null,
    cardId: body.context?.cardId ?? null,
    provider: modelSpec.provider === 'ark' ? 'ark' : 'deepseek',
    model: lastModel || modelSpec.label,
    task: 'chat',
    promptTokens,
    completionTokens,
    latencyMs,
    costUsd,
    request: {
      role,
      actor,
      conversationId,
      modelId: modelSpec.id,
      skillId: skill.id,
      messages: messages.slice(-4).map((m) => ({ role: m.role, content: m.content.slice(0, 300) })),
      context: body.context ?? null,
    },
    response: {
      answer: final?.answer?.slice(0, 1000) ?? null,
      evidence: final?.evidence ?? [],
      limitations: mergedLimitations,
      tools: toolCalls,
      rounds: toolCalls.length,
    },
    status: error ? 'error' : 'success',
    errorMessage: error ?? undefined,
  });

  // 产品口径：把这条消息也存起来（结论/证据/限制），并推进会话计数
  await db.from('chat_messages').insert({
    conversation_id: conversationId,
    seq: convSeq + 2,
    role: 'assistant',
    content: final?.answer ?? `（本次失败）${error ?? '未能组织出可核验的回答'}`,
    evidence: final?.evidence ?? [],
    limitations: mergedLimitations,
    tool_calls: toolCalls,
    model: modelSpec.label,
    provider: modelSpec.provider,
    trace_id: traceId,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cost_usd: costUsd,
    latency_ms: latencyMs,
    status: error ? 'error' : 'success',
  });

  await db
    .from('chat_conversations')
    .update({
      message_count: convSeq + 2,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      model: modelSpec.id,
      skill: skill.id,
    })
    .eq('id', conversationId);

  if (error) {
    return NextResponse.json(
      { ok: false, message: `问答失败：${error}`, traceId, conversationId },
      { status: 502 }
    );
  }
  if (!final) {
    return NextResponse.json(
      {
        ok: false,
        message: '这次没能组织出可核验的回答（可能数据不足或模型输出异常）',
        limitations: mergedLimitations,
        toolCalls,
        traceId,
        conversationId,
      },
      { status: 200 }
    );
  }

  return NextResponse.json({
    ok: true,
    ...final,
    limitations: mergedLimitations,
    toolCalls,
    traceId,
    latencyMs,
    usage: { promptTokens, completionTokens, costUsd },
    conversationId,
    model: modelSpec.id,
    skill: skill.id,
  });
}

/** 给前端一次性拿"有哪些模型、哪些技能" */
export async function GET() {
  return NextResponse.json({
    ok: true,
    models: listModels().map(({ resolveModel, ...rest }) => rest),
    skills: SKILLS.map((s) => ({ id: s.id, name: s.name, icon: s.icon, desc: s.desc, examples: s.examples })),
  });
}
