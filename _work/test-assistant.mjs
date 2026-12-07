// 指令通道 HTTP 冒烟：登录工艺员 → 调 /api/assistant/engineer → 打印回执
// 用法：node test-assistant.mjs "<指令文本>" [baseUrl]
const base = process.argv[3] || 'http://localhost:3000';
const text = process.argv[2] || '把 FLG-028 跑到待提交';
const pw = process.env.PCS_PW;

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ id: 'engineer', password: pw, next: '/' }),
  redirect: 'manual',
});
const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
console.log('login', login.status, 'cookie', cookie ? 'ok' : 'none');

const res = await fetch(`${base}/api/assistant/engineer`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ text }),
});
console.log('status', res.status);
console.log(JSON.stringify(await res.json(), null, 2));
