import fs from 'node:fs';

function readKey(p) {
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*DEEPSEEK_API_KEY\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#')) return m[1].trim();
  }
  return '';
}

const good = readKey('web/.env.example');
if (!good) throw new Error('.env.example 里没有 DEEPSEEK_API_KEY');

// 只替换 .env.local 的 DEEPSEEK_API_KEY 这一行，其它配置一律不动
let local = fs.readFileSync('web/.env.local', 'utf8');
local = local.replace(/^\s*DEEPSEEK_API_KEY\s*=.*$/m, `DEEPSEEK_API_KEY=${good}`);
fs.writeFileSync('web/.env.local', local);

// 模板文件回填占位符，避免真实 key 长期留在 .env.example
let example = fs.readFileSync('web/.env.example', 'utf8');
example = example.replace(/^\s*DEEPSEEK_API_KEY\s*=.*$/m, 'DEEPSEEK_API_KEY=sk-xxx');
fs.writeFileSync('web/.env.example', example);

console.log('only DEEPSEEK_API_KEY synced; example re-sanitized');
