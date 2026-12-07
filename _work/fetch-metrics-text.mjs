// 抓 /metrics 渲染后的正文，核对页面文字（不是源码）里的数字
const base = process.argv[2] || 'http://localhost:3000';
const pw = process.env.PCS_PW;
const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ id: 'engineer', password: pw, next: '/metrics' }),
  redirect: 'manual',
});
const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
const res = await fetch(`${base}/metrics`, { headers: { cookie } });
const html = await res.text();
const text = html
  .replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, '\n')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .split('\n').map((s) => s.trim()).filter(Boolean).join('\n');
console.log('status', res.status, 'length', html.length);
console.log(text.slice(0, 4200));
