// 清理演示数据（DEMO-1001 / DEMO-2001），不影响真实三张图。
// 用法：node _work/demo/cleanup_demo.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.cwd();
const webDir = path.join(root, 'web');
const require = createRequire(path.join(webDir, 'package.json'));
const { createClient } = require('@supabase/supabase-js');

function loadEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = loadEnv(path.join(webDir, '.env.local'));
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const { data: rows, error } = await db.from('drawings').select('id, drawing_no').like('drawing_no', 'DEMO-%');
if (error) {
  console.error(`查询失败：${error.message}`);
  process.exit(1);
}
if (!rows?.length) {
  console.log('没有演示数据');
  process.exit(0);
}

const ids = rows.map((r) => r.id);
const { error: cErr } = await db.from('process_cards').delete().in('drawing_id', ids);
if (cErr) {
  console.error(`删卡失败：${cErr.message}`);
  process.exit(1);
}
const { error: dErr } = await db.from('drawings').delete().in('id', ids);
if (dErr) {
  console.error(`删图失败：${dErr.message}`);
  process.exit(1);
}
console.log(`已清理 ${ids.length} 张演示图纸及其工序卡：${rows.map((r) => r.drawing_no).join(', ')}`);
