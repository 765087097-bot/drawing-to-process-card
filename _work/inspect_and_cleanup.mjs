import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const id = process.argv[2];

const d = await fetch(`${url}/rest/v1/drawings?select=status,error_message,drawing_no,page_count&id=eq.${id}`, { headers: H }).then((r) => r.json());
console.log('drawing:', JSON.stringify(d));

const logs = await fetch(`${url}/rest/v1/ai_logs?select=provider,task,status,model,latency_ms,prompt_tokens,completion_tokens,cost_usd,error_message&drawing_id=eq.${id}&order=created_at`, { headers: H }).then((r) => r.json());
console.log('ai_logs:', JSON.stringify(logs, null, 1));

const delLogs = await fetch(`${url}/rest/v1/ai_logs?drawing_id=eq.${id}`, { method: 'DELETE', headers: H });
console.log('del logs:', delLogs.status);
const delRow = await fetch(`${url}/rest/v1/drawings?id=eq.${id}`, { method: 'DELETE', headers: H });
console.log('del drawing:', delRow.status);
const objPath = `${id}/DWG-0001_p1.png`;
const delObj = await fetch(`${url}/storage/v1/object/${env.SUPABASE_BUCKET_DRAWINGS}/${encodeURI(objPath)}`, { method: 'DELETE', headers: H });
console.log('del storage object:', delObj.status);
