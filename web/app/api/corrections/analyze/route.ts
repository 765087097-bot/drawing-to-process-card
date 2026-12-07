import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { ROLE_LABEL } from '@/lib/auth/roles';
import { chatJSON, DeepSeekError } from '@/lib/ai/deepseek';
import { logAi, estimateCost } from '@/lib/ai/log';
import { TOOL_SCHEMA, runTool, type ToolResult } from '@/lib/process/ledger-tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 台账分析 harness（只读）。
 *
 * 和普通“一次 prompt 出结论”的区别：
 *   - 模型自己决定查什么，最多 4 轮工具调用；
 *   - 每次工具结果都进 ai_logs，事后能复现它看了什么；
 *   - 只挂只读工具（lib/process/ledger-tools.ts 里没有任何写操作），
 *     所以就算模型幻觉出“帮我改一条”，也没有可调用的写接口；
 *   - 结论必须带 evidence（哪次工具、什么数字），无证据的断言会被前端标红。
 */

const MAX_ROUNDS = 4;
const MAX_TOKENS = 2400;

interface Step {
  round: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  rows: number;
  note?: string;
}

const SYSTEM = `你是「工序卡台账」的分析器，只面对脱敏后的运行数据。

硬规则：
1. 你只能通过工具取数，不允许凭常识编造数字；没查到的就写“未取到”。
2. 工具是只读的。不要说“我已修改/我已确认”，也不要提议直接改库；只给建议。
3. 任何结论必须带样本量。样本 < 5 时，结论里必须出现“样本不足”，最多给“值得复查”的说法。
4. 图号是哈希、字段值只有变化方向，别猜具体数值或客户信息。
5. 建议要落到可执行动作上，且 target 只能是这五类之一：字段抽取提示 / 工序生成提示 / 规则 R## / 口径参数 / 数据库表（仅当工具报“表不存在”时）。不要建议改工具本身、也不要建议改这个分析器。
6. 只输出 JSON，不要加解释文字，不要用代码块包裹。
7. 篇幅上限：summary ≤ 3 句；evidence ≤ 4 条，claim ≤ 30 字、basis ≤ 45 字；suggestions ≤ 3 条；limits ≤ 3 条。超长会被截断导致整段作废。

输出必须是 JSON，二选一：
A) 继续查：{"action":"call","tool":"<工具名>","args":{...},"why":"为什么还要查这一项"}
B) 收口：{"action":"final","answer":{
     "summary":"三句话以内的结论",
     "evidence":[{"claim":"结论句","basis":"工具名 + 关键数字"}],
     "suggestions":[{"target":"改什么","change":"怎么改","reason":"依据"}],
     "limits":["这次数据不能回答什么"]
   }}

可用工具：
${TOOL_SCHEMA.map((t) => `- ${t.name}(${JSON.stringify(t.args)})：${t.desc}`).join('\n')}`;

/** 模型偶尔会用 ```json 包裹或前后带说明文字，这里只取最外层的 JSON 对象 */
function extractJson(text: string): string {
  const t = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  return start >= 0 && end > start ? t.slice(start, end + 1) : t;
}

export async function POST(req: NextRequest) {
  const role = currentRole();
  if (!['engineer', 'reviewer', 'approver'].includes(role)) {
    return NextResponse.json(
      { ok: false, message: `当前角色「${ROLE_LABEL[role]}」不能使用台账分析` },
      { status: 403 }
    );
  }

  let body: { question?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }
  const question = String(body.question ?? '').trim() || '这份台账现在最该改什么？依据是什么？';
  if (question.length > 500) {
    return NextResponse.json({ ok: false, message: '问题太长，控制在 500 字内' }, { status: 400 });
  }

  const db = supabaseAdmin();
  const actor = currentUser();
  const steps: Step[] = [];
  const transcript: string[] = [];
  let finalAnswer: unknown = null;
  let lastError: string | null = null;

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const user = [
      `提问者：${actor}（${ROLE_LABEL[role]}）`,
      `问题：${question}`,
      transcript.length ? `已取到的数据：\n${transcript.join('\n')}` : '还没有取任何数据。第一轮必须先调一个工具。',
      round === MAX_ROUNDS ? '这是最后一轮，必须给出 final，不能再调工具。' : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    let content = '';
    let usage = { prompt_tokens: 0, completion_tokens: 0 };
    let latencyMs = 0;
    let model = '';
    let finishReason: string | null = null;
    try {
      const r = await chatJSON({ system: SYSTEM, user, temperature: 0.1, maxTokens: MAX_TOKENS });
      content = r.content;
      usage = r.usage;
      latencyMs = r.latencyMs;
      model = r.model;
      finishReason = r.finishReason ?? null;
    } catch (e) {
      const msg = e instanceof DeepSeekError ? e.message : e instanceof Error ? e.message : String(e);
      lastError = msg;
      await logAi({
        provider: 'deepseek',
        model,
        task: 'judge',
        status: 'error',
        errorMessage: msg,
        request: { question, round },
      });
      break;
    }

    await logAi({
      provider: 'deepseek',
      model,
      task: 'judge',
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      latencyMs,
      costUsd: estimateCost(usage.prompt_tokens, usage.completion_tokens),
      request: { question, round, transcript: transcript.slice(-3), finishReason },
      response: content.slice(0, 4000),
      status: 'success',
    });

    let parsed: { action?: string; tool?: string; args?: Record<string, unknown>; answer?: unknown } | null = null;
    try {
      parsed = JSON.parse(extractJson(content));
    } catch {
      // 截断或夹了说明文字时，不再整段作废：拿它自己的输出要求重写一次严格 JSON。
      const repairUser = [
        '你上一次的输出不是合法 JSON（可能被 max_tokens 截断，或混入了说明文字）。',
        `上一次输出（截断展示）：${content.slice(0, 1200)}`,
        '现在只输出一个 JSON 对象，不要任何其他字符。',
        '如果上面已经有结论，就用更短的篇幅输出 final：summary ≤ 2 句、evidence ≤ 3 条（每条 ≤ 45 字）、suggestions ≤ 2 条、limits ≤ 2 条。',
        '如果还不能下结论，就输出 {"action":"call","tool":"<工具名>","args":{}}。',
      ].join('\n');
      try {
        const r2 = await chatJSON({ system: SYSTEM, user: repairUser, temperature: 0, maxTokens: MAX_TOKENS });
        await logAi({
          provider: 'deepseek',
          model: r2.model,
          task: 'judge',
          promptTokens: r2.usage.prompt_tokens,
          completionTokens: r2.usage.completion_tokens,
          latencyMs: r2.latencyMs,
          costUsd: estimateCost(r2.usage.prompt_tokens, r2.usage.completion_tokens),
          request: { question, round, repair: true },
          response: r2.content.slice(0, 4000),
          status: 'success',
        });
        parsed = JSON.parse(extractJson(r2.content));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        lastError = `模型两次都没有返回可解析的 JSON（${why}），已保留它查过的步骤，结论未生成`;
        break;
      }
    }

    if (!parsed) {
      lastError = '模型没有给出可用的 JSON，已保留它查过的步骤，结论未生成';
      break;
    }
    if (parsed.action === 'final' || parsed.answer) {
      finalAnswer = parsed.answer ?? parsed;
      break;
    }

    const tool = String(parsed.tool ?? '');
    if (!TOOL_SCHEMA.some((t) => t.name === tool)) {
      transcript.push(`[第 ${round} 轮] 工具「${tool || '空'}」不存在，未执行`);
      continue;
    }

    const res: ToolResult = await runTool(db, tool, parsed.args ?? {});
    steps.push({ round, tool, args: parsed.args ?? {}, ok: res.ok, rows: res.rows, note: res.note });
    transcript.push(
      `[第 ${round} 轮] ${tool}(${JSON.stringify(parsed.args ?? {})}) -> ok=${res.ok} rows=${res.rows}\n${JSON.stringify(res.data).slice(0, 2000)}`
    );
  }

  if (!finalAnswer && !lastError) lastError = `跑满 ${MAX_ROUNDS} 轮仍未收口，请把问题问窄一点（比如指定 field_key）`;

  return NextResponse.json({
    ok: Boolean(finalAnswer),
    actor,
    question,
    steps,
    answer: finalAnswer,
    message: finalAnswer ? null : lastError,
    readonly: true,
  });
}
