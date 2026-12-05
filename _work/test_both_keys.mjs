import fs from 'node:fs';

function parse(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].trim();
  }
  return out;
}

const files = ['web/.env.local', 'web/.env.example'];
for (const f of files) {
  const key = parse(f).DEEPSEEK_API_KEY;
  if (!key) {
    console.log(f, 'no key');
    continue;
  }
  const masked = `${key.slice(0, 8)}…${key.slice(-4)} (len ${key.length})`;
  try {
    const r = await fetch('https://api.deepseek.com/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20000),
    });
    console.log(f, masked, 'HTTP', r.status, r.ok ? 'VALID' : 'INVALID');
  } catch (e) {
    console.log(f, masked, 'ERROR', e.message);
  }
}
