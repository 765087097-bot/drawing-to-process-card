// 临时诊断：列出最近两次 extract（第一遍/第二遍）输出的尺寸，并检查漏检值是否出现在 OCR 文本里。
// 用法：node _work/gt/_diag_dims.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.cwd();
const webDir = path.join(root, 'web');
const require = createRequire(path.join(webDir, 'package.json'));
const { createClient } = require('@supabase/supabase-js');

const env = {};
for (const line of fs.readFileSync(path.join(webDir, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const { data, error } = await db
  .from('ai_logs')
  .select('created_at, drawing_id, prompt_tokens, completion_tokens, request, response')
  .eq('task', 'extract')
  .order('created_at', { ascending: false })
  .limit(12);
if (error) throw new Error(error.message);
const only = process.argv[3] ?? '';
const logs = only ? data.filter((d) => d.drawing_id === only).slice(0, 2) : data.slice(0, 2);

const rec = JSON.parse(fs.readFileSync(path.join(root, '_work', 'gt', 'dim_recall.json'), 'utf8'));
const prefix = process.argv[2] ?? 'BD';
const missed = rec.missedRows.filter((m) => m.drawing.startsWith(prefix));

for (const d of logs) {
  const pass = d.request?.pass ?? 'full';
  const content = d.response?.content ?? '';
  const dims = [];
  try {
    const obj = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    for (const x of obj.dimensions ?? []) dims.push(x);
  } catch {
    console.log('JSON 解析失败，原文前 200 字符：', content.slice(0, 200));
  }
  console.log(`\n=== ${new Date(d.created_at).toISOString()} pass=${pass} in=${d.prompt_tokens} out=${d.completion_tokens} dims=${dims.length}`);
  for (const x of dims) {
    console.log(`  ${x.nominal}  ${x.tol_upper ?? ''}/${x.tol_lower ?? ''}  raw=${x.raw ?? ''} page=${x.page ?? ''}`);
  }

  const prompt = d.request?.prompt ?? '';
  if (prompt) {
    const text = prompt.slice(prompt.indexOf('【OCR 文本开始】'));
    const norm = (s) => String(s).toLowerCase().replace(/[\u00b1±+]/g, ' ').replace(/[，,]/g, '.').replace(/\s+/g, '');
    const nt = norm(text);
    console.log('\n漏检值在 OCR 文本中的覆盖：');
    for (const m of missed) {
      const v = norm(m.value).replace(/^[øφr]/i, '').replace(/[^\d.]/g, '');
      console.log(`  ${m.value}  -> ${nt.includes(v) ? '有' : '无'}`);
    }
  }
}
