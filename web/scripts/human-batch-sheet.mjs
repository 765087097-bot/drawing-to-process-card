#!/usr/bin/env node
/**
 * 生成「陪跑第一批」操作页：把真人签审批次按每 10 张一组切开，逐卡列出卡号、工序数、缺工时工序、
 * 待确认的 SKIP 规则和直达链接，供工艺员/审核员/主管照着点。
 *
 * 用法：node scripts/human-batch-sheet.mjs
 * 输出：docs/陪跑第一批.html
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');

const SITE = 'https://drawing-to-process-card.vercel.app';
const PER_GROUP = 10;

function loadEnv(files) {
  const out = {};
  for (const f of files) {
    const p = path.join(webRoot, f);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const env = loadEnv(['.env.local']);
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const RH = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0' };
const get = async (p) => (await fetch(`${SB}/rest/v1${p}`, { headers: RH })).json();

// 直接按 customer_code 从库里取，避免依赖某一次跑批的 JSON（分批跑会互相覆盖）
const drawings = await get(
  `/drawings?customer_code=eq.${encodeURIComponent('真人签审批次')}&select=id,drawing_no&order=drawing_no&limit=100`
);

const rows = [];
for (const d of drawings) {
  const cs = await get(`/process_cards?drawing_id=eq.${d.id}&select=id,card_no,status&order=created_at.desc&limit=1`);
  const c = cs[0];
  if (!c) continue;
  const steps = await get(`/process_steps?card_id=eq.${c.id}&select=seq,step_no,step_name,unit_time_min,step_status&order=seq`);
  const missing = steps.filter((s) => s.unit_time_min === null).map((s) => s.step_name);
  const report = await fetch(`${env.APP_BASE_URL_LOCAL ?? 'http://127.0.0.1:3313'}/api/cards/${c.id}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
    .then((r) => r.json())
    .catch(() => null);
  const skips = (report?.items ?? []).filter((i) => i.status === 'SKIP').map((i) => i.ruleCode);
  rows.push({
    no: d.drawing_no,
    cardNo: c.card_no,
    status: c.status,
    drawingId: d.id,
    cardId: c.id,
    stepCount: steps.length,
    missing,
    skips,
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

const groups = [];
for (let i = 0; i < rows.length; i += PER_GROUP) groups.push(rows.slice(i, i + PER_GROUP));

const groupHtml = groups
  .map((g, gi) => {
    const totalMin = g.reduce((s, r) => s + Math.max(4, r.missing.length * 1.5 + r.skips.length * 1.2), 0);
    const body = g
      .map((r, i) => {
        const mins = Math.max(4, Math.round(r.missing.length * 1.5 + r.skips.length * 1.2));
        return `<tr>
  <td class="num">${gi * PER_GROUP + i + 1}</td>
  <td><b>${esc(r.no)}</b><div class="sub">${esc(r.cardNo)}</div></td>
  <td class="num">${r.stepCount}</td>
  <td>${r.missing.length ? esc(r.missing.join('、')) : '<span class="ok">已齐</span>'}</td>
  <td>${r.skips.length ? esc(r.skips.join(' ')) : '<span class="ok">无</span>'}</td>
  <td class="num">${mins}′</td>
  <td><a href="${SITE}/drawings/${r.drawingId}/card" target="_blank">打开卡 →</a></td>
</tr>`;
      })
      .join('\n');
    return `<h2>第 ${gi + 1} 批（${g.length} 张）<span class="hint">预计 ${Math.round(totalMin)} 分钟</span></h2>
<table>
<thead><tr><th>#</th><th>图号 / 卡号</th><th>工序</th><th>待补工时</th><th>待确认 SKIP</th><th>预估</th><th>入口</th></tr></thead>
<tbody>
${body}
</tbody></table>`;
  })
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>陪跑第一批 · 真人签审 30 张</title>
<style>
  body{font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#1c1f23;max-width:1080px;margin:0 auto;padding:32px 24px 64px;background:#fff}
  h1{font-size:24px;margin:0 0 6px}
  h2{font-size:17px;margin:34px 0 10px;padding-bottom:6px;border-bottom:2px solid #e6e8eb}
  .hint{font-weight:400;color:#8a9099;font-size:13px;margin-left:8px}
  .lead{color:#4a5058;margin:0 0 18px}
  .box{background:#f7f8fa;border-left:3px solid #2f6f4f;padding:12px 16px;margin:16px 0;border-radius:0 6px 6px 0}
  .box ol{margin:6px 0 0;padding-left:20px}
  table{width:100%;border-collapse:collapse;font-size:14px}
  th{text-align:left;font-weight:600;color:#5b626b;font-size:12.5px;border-bottom:1px solid #dcdfe3;padding:8px 6px;text-transform:none}
  td{border-bottom:1px solid #eef0f2;padding:9px 6px;vertical-align:top}
  .num{text-align:right;color:#6b7280;font-variant-numeric:tabular-nums;white-space:nowrap}
  .sub{color:#9aa0a8;font-size:12px}
  .ok{color:#2f6f4f}
  a{color:#1a56c4;text-decoration:none}
  a:hover{text-decoration:underline}
  code{background:#f1f3f5;padding:1px 5px;border-radius:3px;font-size:13px}
  .foot{margin-top:36px;color:#8a9099;font-size:13px;border-top:1px solid #eef0f2;padding-top:14px}
</style>
</head>
<body>
<h1>陪跑第一批 · 真人签审 30 张</h1>
<p class="lead">批次：D1 合成集 FLG-001…030，customer_code「真人签审批次」。卡里的工序、工时、SKIP 理由、三级签审全部空着，等真人做。共 ${rows.length} 张，分 ${groups.length} 批。</p>

<div class="box">
<b>开工前（每批只做一次）</b>
<ol>
<li>打开 <a href="${SITE}/login" target="_blank">${SITE}/login</a>，用工艺员账号 <code>engineer / Eng-26-Pcs-82</code> 登录。</li>
<li>点表里的「打开卡」，从上到下逐张处理；一张做不完可以关掉，进度不会丢。</li>
<li>每张卡要做三件事：补空着的单件工时 → 把工序状态从 draft 改成 confirmed → 点校验，把弹出的 SKIP 规则逐条写理由确认。</li>
<li>三件事做完点「提交审核」，这张就从你手上出去了；下一张。</li>
</ol>
</div>

<div class="box">
<b>三批分别由谁签</b>
<ol>
<li>第 1 批做完后换审核员账号 <code>reviewer / Rev-26-Pcs-45</code>，把工程师提交的卡逐张审；<b>看到问题就驳回并写清原因</b>，不要为了凑通过而放行。</li>
<li>审核通过的卡换主管账号 <code>approver / App-26-Pcs-19</code> 批准锁定，锁完这张才算签完。</li>
<li>被驳回的卡退回工艺员改，改完再走一遍——这一次驳回会真实计入「驳回率」，是这批数据里最值钱的部分。</li>
</ol>
</div>

${groupHtml}

<p class="foot">数据来源：生产库 process_cards / process_steps，批次清单 <code>web/data/真人批次_prod.json</code>。缺工时一栏列出的是 <code>unit_time_min</code> 为空的工序名，SKIP 是系统校验判为「无法自动判定、须人工确认」的规则号（R01 版本有效性 / R02 图纸质量 / R04 投影视角 / R07 GD&T / R09 孔数与均布）。预估时间是按每道缺工时 1.5 分钟、每条 SKIP 1.2 分钟估的，实际以你手感为准。</p>
</body>
</html>`;

const out = path.join(projRoot, 'docs', '陪跑第一批.html');
fs.writeFileSync(out, html, 'utf8');
console.log(`已生成：${out}`);
console.log(`卡片 ${rows.length} 张｜分 ${groups.length} 批｜缺工时合计 ${rows.reduce((s, r) => s + r.missing.length, 0)} 道｜SKIP 待确认 ${rows.reduce((s, r) => s + r.skips.length, 0)} 条`);
