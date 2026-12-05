#!/usr/bin/env node
/**
 * 字段级评分器（口径 v3）——单张图纸
 *
 * v3 相对 v2 只改「配对与归一」，公式与四态定义不变：
 *   A. 尺寸按归一后多重集合匹配，顺序无关；`n-φd` ≡ `φd×n`；φ/Ø/ϕ 统一；单位后缀剥离；
 *      仅差前导 Φ 的判「正确」但单独计数（记法差异）。
 *   B. 数量/批量按数值比。
 *   C. 真值推定字段（单位制式、图幅）单列，不进主指标分母。
 *   D. 系统多出的尺寸条目不丢弃，单列「多余」，计入精确率分母。
 * 文本类仍要求归一等值。
 *
 * 旧口径可用 --legacy 复现（论文里要交代口径变化时用）。
 *
 * 用法：
 *   node scripts/score-fields.mjs --truth 真值.csv --drawing <uuid> [--jsonout out.json] [--legacy]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreRows, rates, wilson, dimEq, canon, isPresume } from '../lib/eval/v3.mjs';

const NUM_TOL = 0.005;
const TOL_TOL = 0.001;

function parseArgs(argv) {
  const out = { truth: '', drawing: '', out: '', json: false, jsonout: '', legacy: false };
  for (let i = 2; i < argv.length; i += 1) {
    const raw = argv[i];
    const eq = raw.indexOf('=');
    const key = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : null;
    const val = () => (inline !== null ? inline : argv[++i]);
    if (key === '--json') out.json = true;
    else if (key === '--legacy') out.legacy = true;
    else if (key === '--truth') out.truth = val();
    else if (key === '--drawing') out.drawing = val();
    else if (key === '--out') out.out = val();
    else if (key === '--jsonout') out.jsonout = val();
  }
  return out;
}

function loadEnv(file) {
  const map = {};
  if (!fs.existsSync(file)) return map;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) map[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return map;
}

/** 简易 CSV 解析：支持双引号包裹与引号内逗号/换行 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; }
        else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const header = rows.shift().map((h) => h.trim());
  return rows
    .filter((r) => r.some((v) => v !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function norm(v) {
  if (v === null || v === undefined) return '';
  return canon(v);
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.+-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function parseDimText(text) {
  const s = String(text ?? '');
  const numMatch = s.match(/-?\d+(?:\.\d+)?/);
  const pm = s.match(/±\s*(\d+(?:\.\d+)?)/);
  const pair = s.match(/\+\s*(\d+(?:\.\d+)?)\s*\/\s*[-−]?\s*(\d+(?:\.\d+)?)/);
  return {
    num: numMatch ? Number(numMatch[0]) : null,
    up: pm ? Number(pm[1]) : pair ? Number(pair[1]) : null,
    low: pm ? -Number(pm[1]) : pair ? -Number(pair[2]) : null,
  };
}

/** v2 判定（--legacy） */
function verdictV2(truth, ai) {
  const tPresent = truth.truth_status === 'present';
  const tVal = truth.truth_value ?? '';
  const tNum = num(truth.truth_num);
  const tUp = num(truth.truth_tol_upper);
  const tLo = num(truth.truth_tol_lower);
  const aiVal = ai?.field_value ?? '';
  const reparsed = ai?.review_status === 'corrected' && tNum !== null;
  const parsed = reparsed ? parseDimText(aiVal) : null;
  const aiNum = parsed ? parsed.num : ai?.value_num ?? null;
  const aiUp = parsed ? parsed.up : ai?.tol_upper ?? null;
  const aiLo = parsed ? parsed.low : ai?.tol_lower ?? null;
  const aiText = (aiVal || '').trim();
  const aiEmpty = (aiText === '' || aiText === '(空)') && norm(aiNum) === '';
  if (!tPresent) return aiEmpty ? 'absent正确' : '幻觉(真值absent)';
  if (aiEmpty) return '漏识';
  const tUnit = norm(truth.truth_unit);
  const aiUnit = norm(ai?.unit);
  const unitOk = reparsed || tUnit === '' ? true : aiUnit === tUnit;
  if (tNum !== null) {
    const sameValue = aiNum !== null && Math.abs(aiNum - tNum) <= NUM_TOL;
    const sameUp = tUp === null ? aiUp === null : aiUp !== null && Math.abs(aiUp - tUp) <= TOL_TOL;
    const sameLo = tLo === null ? aiLo === null : aiLo !== null && Math.abs(aiLo - tLo) <= TOL_TOL;
    return sameValue && sameUp && sameLo && unitOk ? '正确' : '值错';
  }
  return norm(tVal) === norm(aiVal) ? '正确' : '值错';
}

async function fetchFields(env, drawingId) {
  const base = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const url = `${base}/rest/v1/drawing_fields?select=id,seq,field_key,field_label,field_value,corrected_value,raw_text,value_num,tol_upper,tol_lower,unit,is_key_field,confidence,review_status&drawing_id=eq.${drawingId}&order=seq`;
  const res = await fetch(url, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' },
  });
  if (!res.ok) throw new Error(`读取字段失败 HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

/** 真值行与 AI 行配对：优先 field_id，其次 field_key + 同键序号（尺寸的多重集合匹配在 v3 里做） */
function pairRows(truthRows, aiRows) {
  const byId = new Map(aiRows.map((a) => [a.id, a]));
  const byKey = new Map();
  for (const a of aiRows) {
    byKey.set(a.field_key, [...(byKey.get(a.field_key) ?? []), a]);
  }
  const used = new Set();
  const counter = new Map();
  const pairs = [];
  for (const t of truthRows) {
    if (t.field_id && byId.has(t.field_id)) {
      const a = byId.get(t.field_id);
      used.add(a.id);
      pairs.push({ truth: t, ai: a });
      continue;
    }
    const list = byKey.get(t.field_key) ?? [];
    const idx = counter.get(t.field_key) ?? 0;
    counter.set(t.field_key, idx + 1);
    const a = list[idx];
    if (a) used.add(a.id);
    pairs.push({ truth: t, ai: a ?? null });
  }
  const extra = aiRows.filter((a) => !used.has(a.id));
  return { pairs, extra };
}

const pad = (s, n) => {
  const w = [...String(s ?? '')].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  return String(s ?? '') + ' '.repeat(Math.max(0, n - w));
};

async function main() {
  const args = parseArgs(process.argv);
  if (!args.truth || !args.drawing) {
    console.error('用法: node scripts/score-fields.mjs --truth <真值.csv> --drawing <drawing_id> [--jsonout 结果.json] [--legacy]');
    process.exit(2);
  }
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let env = { ...process.env, ...loadEnv(path.join(webRoot, '.env.development.local')) };
  if (!env.NEXT_PUBLIC_SUPABASE_URL) env = { ...process.env, ...loadEnv(path.join(webRoot, '.env.local')) };
  const truthRows = parseCsv(fs.readFileSync(args.truth, 'utf8'));
  const aiRows = await fetchFields(env, args.drawing);
  const { pairs, extra } = pairRows(truthRows, aiRows);

  if (args.legacy) {
    const rows = pairs.map(({ truth, ai }) => ({
      field_key: truth.field_key,
      field_label: truth.field_label || ai?.field_label || '',
      is_key: String(truth.is_key || (ai?.is_key_field ? 'Y' : 'N')).toUpperCase() === 'Y',
      truth_status: truth.truth_status,
      truth: (truth.truth_status === 'present' ? (truth.truth_value || truth.truth_num) : '(图上无)') + (truth.truth_unit ? ' ' + truth.truth_unit : ''),
      ai: ai ? ((ai.field_value || ai.value_num || '') + (ai.unit ? ' ' + ai.unit : '')) : '(缺行)',
      verdict: verdictV2(truth, ai),
    }));
    const present = rows.filter((r) => r.truth_status === 'present');
    const cnt = (v) => rows.filter((r) => r.verdict === v).length;
    const rate = (a, b) => (b === 0 ? null : Math.round((a / b) * 1000) / 10);
    const sum = {
      样本数_真值present: present.length,
      字段级_正确率_可评分: rate(cnt('正确'), present.length),
      文档级_全对: present.length > 0 && cnt('正确') === present.length,
      漏识数: cnt('漏识'),
      值错数: cnt('值错'),
      幻觉数: cnt('幻觉(真值absent)'),
      未配对的AI多出字段: extra.length,
      口径: 'v2(legacy)',
    };
    console.log('\n—— 汇总（v2 legacy）——');
    for (const [k, v] of Object.entries(sum)) console.log(`${pad(k, 22)}${v === null ? '—' : v}`);
    if (args.out) {
      const header = ['field_key', 'field_label', 'is_key', 'truth_status', 'truth', 'ai', 'verdict'];
      const csv = [header.join(',')].concat(rows.map((r) => header.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(',')));
      fs.writeFileSync(args.out, '\ufeff' + csv.join('\n'), 'utf8');
    }
    if (args.jsonout) {
      const p = path.resolve(args.jsonout);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify({ truth: args.truth, summary: sum, rows }, null, 2), 'utf8');
    }
    return;
  }

  // ---------- v3 ----------
  const vrows = pairs.map(({ truth, ai }) => {
    const pred = ai ? String(ai.field_value ?? ai.value_num ?? '').trim() : '';
    return {
      drawingNo: args.drawing,
      label: truth.field_label || ai?.field_label || truth.field_key,
      isDim: truth.field_key === 'dimension',
      truthStatus: truth.truth_status,
      truth: truth.truth_status === 'present'
        ? `${truth.truth_value || truth.truth_num || ''}${truth.truth_unit ? ' ' + truth.truth_unit : ''}`.trim()
        : '',
      pred: pred + (ai?.unit && pred && !pred.includes(String(ai.unit)) ? ' ' + ai.unit : ''),
      aiLabel: ai?.field_label ?? '',
      review: ai?.review_status ?? '',
    };
  });

  const s = scoreRows(vrows);
  const r = rates(s);
  const pct = (v) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
  const summary = {
    口径: 'v3',
    样本数_真值present: s.present,
    推定字段条数: s.presumed,
    严格正确率: pct(r.严格正确率),
    严格正确率_95CI: wilson(s.correct, s.present),
    检测率: pct(r.检测率),
    精确率: pct(r.精确率),
    漏识率: pct(r.漏识率),
    值错率: pct(r.值错率),
    幻觉率: pct(r.幻觉率),
    文档级_全对: s.present > 0 && s.correct === s.present,
    多余尺寸条目: s.extra,
    仅差Φ记法: s.phiOnly,
    正确数: s.correct,
    值错数: s.wrong,
    漏识数: s.missing,
    幻觉数: s.halluc,
    负样本正确数: s.absentOk,
    产出条数: s.produced,
  };

  // 逐行明细：尺寸用 scoreRows 的集合匹配结果标注，保证与汇总同一口径
  let dimCursor = 0;
  const rows = vrows.filter((v) => v.truthStatus === 'present').map((v) => {
    if (v.isDim) {
      const d = s.dimDetail[dimCursor] ?? null;
      dimCursor += 1;
      return {
        field_key: 'dimension',
        field_label: v.label,
        truth_status: v.truthStatus,
        presume: false,
        truth: v.truth,
        ai: d?.pred ?? (v.pred || '(缺行)'),
        verdict: d?.matched ? (d.phiOnly ? '正确(仅Φ记法)' : '正确') : '漏识',
      };
    }
    const empty = !v.pred;
    const good = !empty && (['数量', '数量/批量', 'quantity'].includes(v.label)
      ? dimEq(v.truth, v.pred).eq
      : canon(v.truth) === canon(v.pred));
    return {
      field_key: v.label,
      field_label: v.label,
      truth_status: v.truthStatus,
      presume: isPresume(v.label),
      truth: v.truth,
      ai: v.pred || '(缺行)',
      verdict: good ? '正确' : empty ? '漏识' : '值错',
    };
  });
  for (const v of vrows.filter((x) => x.truthStatus !== 'present')) {
    rows.push({
      field_key: v.label,
      field_label: v.label,
      truth_status: v.truthStatus,
      presume: isPresume(v.label),
      truth: '(图上无)',
      ai: v.pred || '(空)',
      verdict: v.pred ? '幻觉(真值absent)' : 'absent正确',
    });
  }
  if (extra.length) {
    console.log(`\nAI 多出（真值表未覆盖）：${extra.length} 条`);
  }

  console.log(`\n真值表: ${args.truth}`);
  console.log(`图纸:   ${args.drawing}`);
  console.log(`\n${pad('字段', 14)}${pad('判定', 18)}${pad('真值', 24)}AI`);
  for (const r2 of rows) {
    console.log(`${pad(r2.field_key, 14)}${pad(r2.verdict, 18)}${pad(r2.truth, 24)}${r2.ai}`);
  }
  console.log('\n—— 汇总（v3）——');
  for (const [k, v] of Object.entries(summary)) {
    if (k === '严格正确率_95CI') continue;
    console.log(`${pad(k, 22)}${v === null ? '—' : v}`);
  }

  if (args.out) {
    const header = ['field_key', 'field_label', 'truth_status', 'presume', 'truth', 'ai', 'verdict'];
    const csv = [header.join(',')].concat(rows.map((r2) => header.map((h) => `"${String(r2[h] ?? '').replace(/"/g, '""')}"`).join(',')));
    fs.writeFileSync(args.out, '\ufeff' + csv.join('\n'), 'utf8');
    console.log(`\n已写出: ${args.out}`);
  }
  if (args.jsonout) {
    const p = path.resolve(args.jsonout);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ truth: args.truth, summary, rows }, null, 2), 'utf8');
  }
  if (args.json) console.log('\n' + JSON.stringify({ summary, rows }, null, 2));
}

main().catch((e) => {
  console.error('评分失败:', e.message);
  process.exit(1);
});
