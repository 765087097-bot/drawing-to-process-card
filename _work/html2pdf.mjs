// 用本机 Edge 的 DevTools 协议把 HTML 打成 PDF（无需额外依赖）。
// 用法：node _work/html2pdf.mjs <url> <输出pdf路径> [--portrait]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [url, outArg, ...flags] = process.argv.slice(2);
if (!url || !outArg) {
  console.error('用法：node _work/html2pdf.mjs <url> <输出pdf路径> [--portrait]');
  process.exit(1);
}

const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));
if (!EDGE) {
  console.error('未找到 Edge');
  process.exit(1);
}

const out = path.resolve(outArg);
fs.mkdirSync(path.dirname(out), { recursive: true });

const port = 9333;
const profile = path.join(os.tmpdir(), `edge-cdp-${Date.now()}`);
const child = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    url,
  ],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDevtools(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(300);
  }
  throw new Error('DevTools 端口未就绪');
}

let ws;
try {
  const page = await waitForDevtools();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error(`WebSocket 失败：${e.message ?? 'unknown'}`));
  });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  await send('Page.enable');
  // 等页面稳定：轮询 document.readyState，再留一点时间给字体与布局
  for (let i = 0; i < 40; i++) {
    const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    if (r.result?.value === 'complete') break;
    await sleep(150);
  }
  await sleep(600);

  const portrait = flags.includes('--portrait');
  const pdf = await send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    landscape: !portrait,
    paperWidth: 11.69,
    paperHeight: 8.27,
    marginTop: 0.4,
    marginBottom: 0.4,
    marginLeft: 0.4,
    marginRight: 0.4,
  });
  fs.writeFileSync(out, Buffer.from(pdf.data, 'base64'));
  console.log(`已生成：${out}（${fs.statSync(out).size} bytes）`);
} catch (e) {
  console.error(`失败：${e.message}`);
  process.exitCode = 1;
} finally {
  try {
    if (ws) ws.close();
  } catch {
    /* ignore */
  }
  child.kill();
  await sleep(500);
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
