/**
 * 采集第 5 步（工序卡草稿生成智能体）的证据快照。
 * 只读 Supabase，不写业务表；输出 _work/evidence_step5.json。
 *
 * 证据范围：
 *  1. step5_result.json 里的 3 次端到端结果（卡片、工序、检索、规则、token、耗时、trace）
 *  2. ai_logs 中对应 trace_id 的调用记录（provider/model/task/token/latency/status）
 *  3. 数据库现状计数（3 张样图的卡片/工序/字段核对状态）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}` };

async function rest(pathname) {
  const res = await fetch(`${url}/rest/v1/${pathname}`, { headers: H });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const runs = JSON.parse(fs.readFileSync(path.join(root, '_work/step5_result.json'), 'utf8'));
const traceIds = runs.map((r) => r.traceId).filter(Boolean);

const logs = traceIds.length
  ? await rest(
      `ai_logs?select=trace_id,drawing_id,card_id,provider,model,task,prompt_tokens,completion_tokens,latency_ms,status,error_message,created_at&trace_id=in.(${traceIds
        .map((t) => `"${t}"`)
        .join(',')})&order=created_at`
    )
  : [];

const recentLogs = await rest(
  'ai_logs?select=trace_id,drawing_id,provider,model,task,prompt_tokens,completion_tokens,latency_ms,status,created_at&order=created_at.desc&limit=12'
);

// 当前 3 张样图的库内状态
const drawings = await rest(
  'drawings?select=id,drawing_no,part_name,status,uploaded_by&uploaded_by=neq.seed-history&order=created_at'
);
const drawingIds = drawings.map((d) => d.id);
const cards = drawingIds.length
  ? await rest(
      `process_cards?select=id,drawing_id,card_no,card_version,status,generated_by_ai,model_used,blocked_count,warn_count,created_at&drawing_id=in.(${drawingIds.join(
        ','
      )})&order=created_at`
    )
  : [];
const cardIds = cards.map((c) => c.id);
const steps = cardIds.length
  ? await rest(
      `process_steps?select=card_id,seq,step_no,step_name,basis_type,needs_confirm,spindle_rpm,feed_rate&card_id=in.(${cardIds.join(
        ','
      )})&order=seq`
    )
  : [];
const fields = drawingIds.length
  ? await rest(
      `drawing_fields?select=drawing_id,review_status&drawing_id=in.(${drawingIds.join(',')})`
    )
  : [];

const fieldStats = {};
for (const f of fields) {
  fieldStats[f.drawing_id] ??= {};
  fieldStats[f.drawing_id][f.review_status] = (fieldStats[f.drawing_id][f.review_status] ?? 0) + 1;
}
const stepStats = {};
for (const s of steps) {
  stepStats[s.card_id] ??= { total: 0, basis: { history: 0, field: 0, none: 0 }, needsConfirm: 0, withParams: 0 };
  const stat = stepStats[s.card_id];
  stat.total++;
  stat.basis[s.basis_type] = (stat.basis[s.basis_type] ?? 0) + 1;
  if (s.needs_confirm) stat.needsConfirm++;
  if (s.spindle_rpm !== null || s.feed_rate !== null) stat.withParams++;
}

const evidence = {
  generatedAt: new Date().toISOString(),
  step: 'step5_process_card_draft_generation',
  runs: runs.map((r) => ({
    drawing: r.drawing,
    traceId: r.traceId,
    cardNo: r.cardNo,
    cardVersion: r.cardVersion,
    stepCount: r.stepCount,
    needsConfirm: r.needsConfirm,
    basis: r.basis,
    equipment: r.equipment,
    rules: r.rules,
    retrieval: {
      method: r.retrieval?.method,
      count: r.retrieval?.count,
      cases: (r.retrieval?.cases ?? []).map((c) => ({
        cardNo: c.cardNo,
        similarity: c.similarity,
        quality: c.quality,
      })),
    },
    usage: r.usage,
    elapsedMs: r.elapsedMs,
  })),
  aiLogs: logs,
  recentAiLogs: recentLogs,
  notes: {
    traceCoverage:
      'generate 调用带 trace_id；embedding 成功调用当前未传 trace_id（findSimilarCards 只传了 drawingId），因此按 trace 只能取到 generate 行，embed 需按时间窗口核对。',
    latency:
      'ai_logs.latency_ms 是单次 HTTP 调用耗时；端到端耗时（含检索、校验、落库）见 runs[].elapsedMs。',
  },
  dbState: {
    drawings: drawings.map((d) => ({
      drawingNo: d.drawing_no,
      partName: d.part_name,
      status: d.status,
      fieldReview: fieldStats[d.id] ?? {},
      cards: cards
        .filter((c) => c.drawing_id === d.id)
        .map((c) => ({
          cardNo: c.card_no,
          status: c.status,
          generatedByAi: c.generated_by_ai,
          modelUsed: c.model_used,
          blocked: c.blocked_count,
          warned: c.warn_count,
          steps: stepStats[c.id] ?? { total: 0 },
        })),
    })),
  },
};

fs.writeFileSync(path.join(root, '_work/evidence_step5.json'), JSON.stringify(evidence, null, 2));
console.log(`证据已写入 _work/evidence_step5.json`);
console.log(`  运行 ${evidence.runs.length} 次，ai_logs ${logs.length} 条，卡片 ${cards.length} 张，工序 ${steps.length} 道`);
for (const l of logs) {
  console.log(`  ${l.created_at}｜${l.provider}/${l.task}｜${l.model}｜${l.status}｜${l.latency_ms}ms`);
}
