// 台账 harness 冒烟：登录后提问，打印每轮工具与最终结论
const base = process.argv[2] || 'http://localhost:3000';
const question = process.argv[3] || '这份台账现在最该改什么？依据是什么？';
const pw = process.env.PCS_PW;

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ id: 'engineer', password: pw, next: '/corrections' }),
  redirect: 'manual',
});
const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');

const t0 = Date.now();
const res = await fetch(`${base}/api/corrections/analyze`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ question }),
});
const data = await res.json();
console.log('status', res.status, '耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
console.log('ok', data.ok, 'readonly', data.readonly);
console.log('工具调用：');
for (const s of data.steps ?? []) console.log(`  第${s.round}轮 ${s.tool}(${JSON.stringify(s.args)}) ok=${s.ok} rows=${s.rows}`);
console.log('结论：', JSON.stringify(data.answer, null, 2).slice(0, 2600));
if (!data.ok) console.log('message', data.message);
