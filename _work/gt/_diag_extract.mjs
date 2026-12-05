// 临时诊断：最近 extract 调用的 token 与输出长度，判断是否被 maxTokens 截断。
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
  .select('created_at, model, prompt_tokens, completion_tokens, status, response')
  .eq('task', 'extract')
  .order('created_at', { ascending: false })
  .limit(6);
if (error) {
  console.log(error.message);
} else {
  for (const d of data) {
    const content = d.response?.content ?? '';
    const dims = (content.match(/"nominal"/g) ?? []).length;
    console.log(
      new Date(d.created_at).toISOString(),
      d.model,
      `in=${d.prompt_tokens}`,
      `out=${d.completion_tokens}`,
      `chars=${content.length}`,
      `dims=${dims}`,
      d.status
    );
  }
}
