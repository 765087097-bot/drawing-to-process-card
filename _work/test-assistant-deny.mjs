// 越权冒烟：用审核员/主管身份调工艺员指令接口，应 403
const base = process.argv[4] || 'http://localhost:3000';
const id = process.argv[2];
const pw = process.env.PCS_PW;

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ id, password: pw, next: '/' }),
  redirect: 'manual',
});
const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');

const res = await fetch(`${base}/api/assistant/engineer`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ text: process.argv[3] || '把 FLG-022 跑到待提交' }),
});
console.log(id, '→', res.status, JSON.stringify(await res.json()));
