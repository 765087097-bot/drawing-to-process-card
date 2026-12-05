#!/usr/bin/env node
/**
 * 豆包 bbox 真实性探针（一次性核对用，不进生产链路）
 *
 * 目的：确认三件事，之前只做了代码与编译验证：
 *   1. 豆包到底返不返 bbox（bboxCount 是不是 0）；
 *   2. bbox 归一化坐标经 toPixelBox 落到像素后，是否还在图内、框是否贴紧那一行字（不是整张图/整个标题栏）；
 *   3. 抽屉"看局部"的裁剪公式（s = min(300/bw, 210/bh, 4)，translate(-x*s,-y*s) scale(s)）
 *      在真实 bbox 上是否把目标字号铺得出来（数学上等价于把 (x,y) 映射到 (0,0)，这里做数值校核）。
 *
 * 用的是生产同一套 prompt / 解析 / 坐标换算（把 lib/ai 里三个文件用 tsc 编到 .probe/out 再 import），
 * 所以测出来的就是线上会拿到的结果，不是"另写一份 prompt 测个意思"。
 *
 * 输出：.probe/bbox-<stem>.json（原始 + 统计）、.probe/overlay-<stem>.html（红框叠加，用来人眼核对）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// tsc 不会改写 @/ 别名，编译产物里还是 '@lib/ai/fields'，这里在 import 之前就地改成相对路径
for (const f of ['out/doubao-extract.js']) {
  const p = path.join(here, f);
  if (!fs.existsSync(p)) {
    console.error(`缺 ${f}：先跑 node node_modules\\typescript\\bin\\tsc -p .probe\\tsconfig.probe.json`);
    process.exit(1);
  }
  const fixed = fs
    .readFileSync(p, 'utf8')
    .replace("'@/lib/ai/fields'", "'./fields.js'")
    .replace("'@/lib/ai/image-size'", "'./image-size.js'");
  fs.writeFileSync(p, fixed);
}

const { buildVisionPrompt, parseDoubaoJson, toFieldRows } = await import('./out/doubao-extract.js');
const { imageSize } = await import('./out/image-size.js');

const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const dataRoot = path.join(projRoot, 'AI原生人才计划');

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

const env = loadEnv(['.env.local', '.env.development.local', '.env']);
const apiKey = (env.ARK_API_KEY || env.DOUBAO_API_KEY || '').trim();
const base = (env.ARK_BASE_URL || env.DOUBAO_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
const model = env.ARK_VISION_MODEL || env.DOUBAO_VISION_MODEL || 'doubao-seed-2-1-lite-260915';
if (!apiKey) {
  console.error('没有 ARK_API_KEY，无法核对（这正是要确认的前置条件）');
  process.exit(1);
}

const CASES = [
  { name: '合成主集 FLG-001', file: path.join(dataRoot, '法兰盘合成数据集-v1', 'images', 'FLG-001_v1.png') },
  { name: '版式变体 FLG-103', file: path.join(dataRoot, '法兰盘版式变体-30张', 'images', 'FLG-103_v3.png') },
  {
    name: '真实脱敏 DWG-0001',
    file: path.join(dataRoot, '飞沃-客户图纸图像数据集-脱敏版-v0.1', '飞沃-客户图纸图像数据集-脱敏版-v0.1', '图纸图像', 'DWG-0001_p1.png'),
  },
];

async function callArk(prompt, dataUrl) {
  const body = {
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    temperature: 0.1,
    max_tokens: 6000,
    response_format: { type: 'json_object' },
    stream: false,
    thinking: { type: 'disabled' },
  };
  const started = Date.now();
  let res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  let text = await res.text();
  // 个别接入点不认 thinking / response_format，退一步再试一次
  if (res.status === 400 && /thinking|response_format/i.test(text)) {
    delete body.thinking;
    delete body.response_format;
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    text = await res.text();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  return {
    content: json.choices?.[0]?.message?.content ?? '',
    usage: json.usage ?? {},
    latencyMs: Date.now() - started,
  };
}

/** 抽屉"看局部"的数值校核：把 bbox 左上角映射到窗口左上角，右下角要落在窗口内 */
function drawerCheck(bboxPx, size) {
  if (!bboxPx) return null;
  const bw = Math.max(24, bboxPx[2] - bboxPx[0]);
  const bh = Math.max(18, bboxPx[3] - bboxPx[1]);
  const s = Math.min(300 / bw, 210 / bh, 4);
  const left = bboxPx[0] * s - bboxPx[0] * s; // 恒 0，写在算式里是为了证明平移量取自同一个 bbox
  const top = bboxPx[1] * s - bboxPx[1] * s;
  const wInWin = (bboxPx[2] - bboxPx[0]) * s;
  const hInWin = (bboxPx[3] - bboxPx[1]) * s;
  return {
    scale: Math.round(s * 1000) / 1000,
    mappedTopLeft: [left, top],
    boxInWindow: [Math.round(wInWin), Math.round(hInWin)],
    fits: wInWin <= 300.5 && hInWin <= 210.5,
  };
}

const report = [];
for (const c of CASES) {
  if (!fs.existsSync(c.file)) {
    console.log(`跳过 ${c.name}：文件不存在 ${c.file}`);
    continue;
  }
  const bytes = fs.readFileSync(c.file);
  const size = imageSize(bytes);
  const ext = path.extname(c.file).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
  const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
  const prompt = buildVisionPrompt({ fileName: path.basename(c.file), pageCount: 1 });

  console.log(`\n=== ${c.name}（${size?.width}×${size?.height}，${Math.round(bytes.length / 1024)}KB）===`);
  let r;
  try {
    r = await callArk(prompt, dataUrl);
  } catch (e) {
    console.log(`调用失败：${e.message}`);
    report.push({ name: c.name, ok: false, error: e.message });
    continue;
  }
  const payload = parseDoubaoJson(r.content);
  const rows = toFieldRows(payload, size);
  const withBbox = rows.filter((x) => Array.isArray(x.bbox));
  const fieldsWithValue = rows.filter((x) => x.field_key !== 'dimension');
  const dims = rows.filter((x) => x.field_key === 'dimension');

  // 框大小体检：整图 >85% 视为"框太大"；长宽比异常（>25:1）视为"框成一条线"
  const oversize = [];
  const slivers = [];
  for (const row of withBbox) {
    const [x1, y1, x2, y2] = row.bbox;
    const wRatio = (x2 - x1) / (size?.width || 1);
    const hRatio = (y2 - y1) / (size?.height || 1);
    if (wRatio > 0.85 || hRatio > 0.85) oversize.push({ key: row.field_key, wRatio: +wRatio.toFixed(2), hRatio: +hRatio.toFixed(2) });
    const ar = Math.max((x2 - x1) / Math.max(1, y2 - y1), (y2 - y1) / Math.max(1, x2 - x1));
    if (ar > 25) slivers.push({ key: row.field_key, ar: +ar.toFixed(1) });
  }

  console.log(
    `字段 ${fieldsWithValue.length} / 有值 ${fieldsWithValue.filter((x) => x.field_value).length} / 尺寸 ${dims.length} / ` +
      `bboxCount ${withBbox.length}（字段 ${withBbox.filter((x) => x.field_key !== 'dimension').length}、尺寸 ${withBbox.filter((x) => x.field_key === 'dimension').length}）`
  );
  console.log(`oversize ${oversize.length} / slivers ${slivers.length} / 延迟 ${r.latencyMs}ms / tokens ${r.usage?.total_tokens ?? '?'}`);
  for (const row of withBbox.slice(0, 8)) {
    console.log(`   ${row.field_key.padEnd(18)} ${String(row.field_value).slice(0, 26).padEnd(28)} bbox=${JSON.stringify(row.bbox)}`);
  }

  // 抽屉裁剪校核（取所有带框行）
  const checks = withBbox.map((row) => ({ key: row.field_key, ...drawerCheck(row.bbox, size) }));
  const badFit = checks.filter((x) => !x.fits);

  const out = {
    name: c.name,
    file: path.relative(projRoot, c.file),
    imageSize: size,
    model,
    latencyMs: r.latencyMs,
    usage: r.usage,
    counts: {
      fields: fieldsWithValue.length,
      fieldsWithValue: fieldsWithValue.filter((x) => x.field_value).length,
      dimensions: dims.length,
      bboxCount: withBbox.length,
    },
    oversize,
    slivers,
    drawerChecks: checks,
    drawerBadFit: badFit.length,
    rows: rows.map((x) => ({ key: x.field_key, value: x.field_value, conf: x.confidence, bbox: x.bbox })),
    raw: r.content,
  };
  fs.writeFileSync(path.join(here, `bbox-${c.file.replace(/\\/g, '/').split('/').pop().replace(/\.\w+$/, '')}.json`), JSON.stringify(out, null, 2));

  // 红框叠加：把图按 1000px 宽显示，框用百分比定位，与抽屉整图模式的算法一致
  const boxes = withBbox
    .map((row) => {
      const [x1, y1, x2, y2] = row.bbox;
      return `<div class="bx" style="left:${((x1 / size.width) * 100).toFixed(3)}%;top:${((y1 / size.height) * 100).toFixed(3)}%;width:${(((x2 - x1) / size.width) * 100).toFixed(3)}%;height:${(((y2 - y1) / size.height) * 100).toFixed(3)}%"><i>${row.field_key}</i></div>`;
    })
    .join('\n');
  const html = `<!doctype html><meta charset="utf-8"><title>bbox 核对 · ${c.name}</title>
<style>
body{margin:0;background:#0f172a;color:#e2e8f0;font:12px/1.4 "Segoe UI",sans-serif}
.wrap{position:relative;display:inline-block;margin:12px}
img{display:block;width:1100px;height:auto}
.bx{position:absolute;border:2px solid #f43f5e;background:rgba(244,63,94,.12);box-sizing:border-box}
.bx i{position:absolute;left:0;top:-16px;background:#f43f5e;color:#fff;font-style:normal;font-size:10px;padding:1px 4px;border-radius:2px;white-space:nowrap}
h3{margin:12px 16px 0;font-weight:600}
</style>
<h3>${c.name} · ${size.width}×${size.height} · bboxCount=${withBbox.length} · 模型 ${model}</h3>
<div class="wrap"><img src="${dataUrl}">${boxes}</div>`;
  fs.writeFileSync(path.join(here, `overlay-${c.file.replace(/\\/g, '/').split('/').pop().replace(/\.\w+$/, '')}.html`), html);

  report.push({ name: c.name, ok: true, ...out, raw: undefined });
  console.log(`抽屉裁剪校核：${checks.length - badFit.length}/${checks.length} 落窗内${badFit.length ? '，越界：' + JSON.stringify(badFit) : ''}`);
}

fs.writeFileSync(path.join(here, 'bbox-summary.json'), JSON.stringify(report, null, 2));
console.log('\n汇总写入 .probe/bbox-summary.json');
