// 临时工具：改图纸状态，用于重新解析验证（只动 status 字段）。
// 用法：node _work/_set_status.mjs <drawingId> <status>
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

const [id, status] = process.argv.slice(2);
if (!id || !status) {
  console.error('用法：node _work/_set_status.mjs <drawingId> <status>');
  process.exit(1);
}

const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const { error } = await db.from('drawings').update({ status }).eq('id', id);
console.log(error ? `失败：${error.message}` : `${id} → ${status}`);
