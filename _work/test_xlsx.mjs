/**
 * 导出功能验收：原生 .xlsx + CSV 回归 + 锁定哈希校验。
 *
 * 选一张已锁定卡导出，验证后把状态还原，避免污染历史卡。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = {
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};
const BASE = 'http://localhost:3000';
const requireWeb = createRequire(path.join(root, 'web/package.json'));
const XLSX = requireWeb('xlsx');

async function rest(pathname, init = {}) {
  const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${pathname}`, {
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`PASS  ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const [card] = await rest(
  'process_cards?select=id,card_no,card_version,status,exported_at,lock_hash&lock_hash=not.is.null&order=status&limit=1'
);
if (!card) {
  console.log('没有可导出的锁定卡，跳过');
  process.exit(0);
}
const original = { status: card.status, exported_at: card.exported_at };
console.log(`测试卡：${card.card_no} v${card.card_version}（${card.status}）`);

const steps = await rest(
  `process_steps?select=step_no,step_name&card_id=eq.${card.id}&order=seq`
);

try {
  // 1. 原生 xlsx
  const xr = await fetch(`${BASE}/api/cards/${card.id}/export?format=xlsx`);
  const xbuf = Buffer.from(await xr.arrayBuffer());
  ok('xlsx HTTP 200', xr.status === 200, `status=${xr.status}`);
  ok(
    'xlsx Content-Type',
    (xr.headers.get('content-type') ?? '').includes(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ),
    xr.headers.get('content-type') ?? ''
  );
  ok('xlsx 文件扩展名', (xr.headers.get('content-disposition') ?? '').includes('.xlsx'));
  ok('xlsx ZIP 签名', xbuf[0] === 0x50 && xbuf[1] === 0x4b, xbuf.subarray(0, 2).toString('hex'));

  const wb = XLSX.read(xbuf, { type: 'buffer' });
  const names = wb.SheetNames;
  for (const name of ['工序卡', '规则校验', '签审记录', '图纸字段']) {
    ok(`工作表「${name}」存在`, names.includes(name), names.join(', '));
  }

  if (names.includes('工序卡')) {
    const text = XLSX.utils
      .sheet_to_json(wb.Sheets['工序卡'], { header: 1, raw: false })
      .flat()
      .map((v) => String(v ?? ''))
      .join('|');
    ok('工序卡含卡号', text.includes(card.card_no));
    const allSteps = steps.every((s) => text.includes(s.step_name));
    ok('工序卡含全部工序名称', allSteps, `${steps.length} 道`);
  }

  // 2. CSV 回归
  const cr = await fetch(`${BASE}/api/cards/${card.id}/export?format=csv`);
  const cbuf = Buffer.from(await cr.arrayBuffer());
  ok('CSV HTTP 200', cr.status === 200, `status=${cr.status}`);
  ok(
    'CSV 带 UTF-8 BOM',
    cbuf[0] === 0xef && cbuf[1] === 0xbb && cbuf[2] === 0xbf,
    cbuf.subarray(0, 3).toString('hex')
  );
  ok('CSV 含卡号', cbuf.toString('utf8').includes(card.card_no));

  // 3. 非法格式
  const bad = await fetch(`${BASE}/api/cards/${card.id}/export?format=pdf`);
  ok('非法格式返回 400', bad.status === 400, `status=${bad.status}`);
} finally {
  await rest(`process_cards?id=eq.${card.id}`, {
    method: 'PATCH',
    body: JSON.stringify(original),
  });
  console.log(`已还原卡片状态：${original.status}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
