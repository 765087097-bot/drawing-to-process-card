#!/usr/bin/env node
/**
 * 字段结构体检器（不需要真值，不能替代准确率）
 *
 * 作用：在人工核对之前，把所有图纸里"结构上就不对"的字段扫出来——
 *   量级离群、文本与数值不一致、公差丢失、K1 空值、重复抽取。
 * 这些错误类型是实测中真正流到工序卡里的那一类（Φ31.5 被读成 Φ315）。
 *
 * 用法：
 *   node scripts/audit-fields.mjs                 # 全部图纸
 *   node scripts/audit-fields.mjs --drawing DWG-0010
 *   node scripts/audit-fields.mjs --csv ../_work/eval/结构体检.csv
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const K1_REQUIRED = ['material', 'drawing_version', 'unit_system'];
const DIA_MAX = 120;   // 回转体紧固件外径上限（mm）；Φ 尺寸超过即视为位数错
const ABS_MAX = 600;   // 非直径尺寸的绝对上限，只拦"明显不可能"的量级
const MIN_VAL = 0.3;

function parseArgs(argv) {
  const out = { drawing: '', csv: '' };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--drawing') out.drawing = argv[++i];
    else if (argv[i] === '--csv') out.csv = argv[++i];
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

async function rest(env, pathAndQuery) {
  const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'User-Agent': 'curl/8.5.0',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

function parseDim(text) {
  const s = String(text ?? '');
  const numMatch = s.match(/-?\d+(?:\.\d+)?/);
  const pm = s.match(/±\s*(\d+(?:\.\d+)?)/);
  const pair = s.match(/\+\s*(\d+(?:\.\d+)?)\s*\/\s*[-−]?\s*(\d+(?:\.\d+)?)/);
  return {
    num: numMatch ? Number(numMatch[0]) : null,
    hasTol: Boolean(pm || pair),
    up: pm ? Number(pm[1]) : pair ? Number(pair[1]) : null,
    low: pm ? -Number(pm[1]) : pair ? -Number(pair[2]) : null,
  };
}

/** 公称值：只在"这段文本只有一个数"时才敢比对，否则宁可放过也不误报 */
function nominal(text) {
  let s = String(text ?? '');
  s = s.replace(/(\d),(\d)/g, '$1.$2');           // 欧洲小数逗号 45,9 → 45.9
  s = s.replace(/±\s*\d+(?:\.\d+)?/g, ' ');        // 去掉 ±0.1
  s = s.replace(/\+\s*\d+(?:\.\d+)?\s*\/\s*-?\s*\d+(?:\.\d+)?/g, ' '); // 去掉 +0.2/-0.1
  if (/[x×X]\s*\d/.test(s) || /°/.test(s)) return null;   // 倒角/角度复合写法，公称不唯一
  if (/\d\s*\d/.test(s.trim())) return null;              // 空格分隔的多数值（如 "7 40"）
  const tokens = s.match(/-?\d+(?:\.\d+)?/g) ?? [];
  if (tokens.length !== 1) return null;
  const v = Number(tokens[0]);
  return Number.isFinite(v) ? v : null;
}

function auditOne(drawing, fields) {
  const issues = [];
  const push = (type, f, msg) => issues.push({ type, seq: f.seq, key: f.field_key, value: f.field_value ?? f.value_num ?? '', msg });

  for (const k of K1_REQUIRED) {
    const rows = fields.filter((f) => f.field_key === k);
    const filled = rows.some((f) => (f.field_value ?? '') !== '' || f.value_num !== null);
    if (!filled) push('K1空值', rows[0] ?? { seq: '-', field_key: k, field_value: '' }, `必填字段 ${k} 为空`);
  }

  for (const f of fields) {
    if (f.review_status === 'rejected') continue;
    const text = String(f.field_value ?? '');
    const isDia = /[ΦØφϕ]/i.test(text);
    const isAngle = /°/.test(text) || /度/.test(text);
    const isRough = f.field_key === 'surface_roughness';

    // 文本 vs 数值：只在 AI 未被人工改写、且公称值唯一时判
    if (f.review_status !== 'corrected' && f.field_key === 'dimension' && f.value_num !== null && text) {
      const nm = nominal(text);
      if (nm !== null && Math.abs(nm - Number(f.value_num)) > 0.005) {
        push('文本数值不一致', f, `原文「${text}」公称 ${nm}，但 value_num=${f.value_num}`);
      }
    }

    // 公差丢失：文本里有 ± 或 +x/-y，但列里没存
    if (f.field_key === 'dimension' && f.review_status !== 'corrected' && text) {
      const p = parseDim(text);
      if (p.hasTol && (f.tol_upper === null || f.tol_lower === null)) {
        push('公差丢失', f, `原文「${text}」带公差，但 tol_upper/tol_lower 有空值`);
      }
    }

    // 量级离群：Φ 类按外径上限判，其余只拦"明显不可能"的量级
    if (f.field_key === 'dimension' && f.value_num !== null) {
      const v = Number(f.value_num);
      const limit = isDia ? DIA_MAX : ABS_MAX;
      if (v > limit) push('量级离群', f, `${v} 超出${isDia ? '外径' : '长度'}上限 ${limit} mm（疑似小数点/位数错）`);
      if (Math.abs(v) < MIN_VAL && v !== 0) push('量级过小', f, `${v} 小于 ${MIN_VAL}，疑似多余字符`);
    }

    // 单位异常
    if (isAngle && (f.unit ?? '') === 'mm') push('单位异常', f, `角度值写成 mm`);
    if (isRough && (f.unit ?? '') !== '') push('单位异常', f, `粗糙度带了单位 ${f.unit}`);

    // 数值型字段却没有数值
    if (f.field_key === 'dimension' && f.value_num === null && text && !isRough) {
      push('数值缺失', f, `尺寸「${text}」没有解析出 value_num`);
    }
  }

  // 重复：同一图纸内数值相同的尺寸行（倒角/角度/圆角复合写法会合法重复，跳过）
  const seen = new Map();
  for (const f of fields.filter(
    (x) => x.field_key === 'dimension' && x.value_num !== null && !/[x×X]|°|R\s*\d/i.test(String(x.field_value ?? ''))
  )) {
    const key = Number(f.value_num).toFixed(3);
    if (seen.has(key)) {
      push('重复抽取', f, `与 seq=${seen.get(key)} 数值相同（${f.value_num}），可能重复抽取`);
    } else seen.set(key, f.seq);
  }

  return { drawing, issues };
}

async function main() {
  const args = parseArgs(process.argv);
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let env = { ...process.env, ...loadEnv(path.join(webRoot, '.env.development.local')) };
  if (!env.NEXT_PUBLIC_SUPABASE_URL) env = { ...process.env, ...loadEnv(path.join(webRoot, '.env.local')) };

  let drawings = await rest(
    env,
    'drawings?select=id,drawing_no,part_name,status,avg_confidence,created_at&status=in.(parsed,reviewing,reviewed,card_generated,exported)&order=created_at.desc'
  );
  if (args.drawing) drawings = drawings.filter((d) => d.drawing_no === args.drawing || d.id === args.drawing);
  if (!drawings.length) {
    console.log('没有可体检的图纸');
    return;
  }

  const ids = drawings.map((d) => d.id).join(',');
  const fields = await rest(
    env,
    `drawing_fields?select=drawing_id,seq,field_key,field_label,field_value,value_num,tol_upper,tol_lower,unit,review_status,confidence&drawing_id=in.(${ids})&order=seq`
  );
  const byDrawing = new Map();
  for (const f of fields) {
    byDrawing.set(f.drawing_id, [...(byDrawing.get(f.drawing_id) ?? []), f]);
  }

  const results = [];
  const typeCount = new Map();
  for (const d of drawings) {
    const fs_ = byDrawing.get(d.id) ?? [];
    if (!fs_.length) continue;
    const r = auditOne(d, fs_);
    results.push(r);
    for (const it of r.issues) typeCount.set(it.type, (typeCount.get(it.type) ?? 0) + 1);
  }

  console.log('\n=== 结构体检（非准确率：只看结构上一定不对的字段）===\n');
  for (const r of results) {
    const d = r.drawing;
    console.log(`${d.drawing_no ?? '(无图号)'} | ${d.part_name ?? ''} | ${d.status} | 字段 ${(byDrawing.get(d.id) ?? []).length} | 问题 ${r.issues.length}`);
    for (const it of r.issues.slice(0, 12)) {
      console.log(`   [${it.type}] ${it.key}#${it.seq} 「${String(it.value).slice(0, 40)}」 ${it.msg}`);
    }
    if (r.issues.length > 12) console.log(`   … 其余 ${r.issues.length - 12} 条见 CSV`);
  }
  console.log('\n—— 问题类型分布 ——');
  for (const [k, v] of [...typeCount.entries()].sort((a, b) => b[1] - a[1])) console.log(`${k.padEnd(14)}${v}`);

  if (args.csv) {
    const head = ['drawing_no', 'part_name', 'status', 'type', 'seq', 'field_key', 'value', 'msg'];
    const lines = [head.join(',')];
    for (const r of results) {
      for (const it of r.issues) {
        lines.push(
          [r.drawing.drawing_no ?? '', r.drawing.part_name ?? '', r.drawing.status, it.type, it.seq, it.key, it.value, it.msg]
            .map((x) => `"${String(x).replace(/"/g, '""')}"`)
            .join(',')
        );
      }
    }
    fs.writeFileSync(args.csv, '\ufeff' + lines.join('\n'), 'utf8');
    console.log(`\n已写出: ${args.csv}`);
  }
}

main().catch((e) => {
  console.error('体检失败:', e.message);
  process.exit(1);
});
