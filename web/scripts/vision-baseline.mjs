#!/usr/bin/env node
/**
 * 视觉直读链的识别基线（DeepSeek 多模态）
 *
 * 为什么要有这个脚本：项目里有两条识别链——OCR+规则、视觉直读。
 * 规则链在 D1 的 100 张上有 95.7% 的基线，视觉链此前只有单图探针，
 * 对外只能说"工程验证过"，不能说准确率。这个脚本把视觉链跑成可报的数。
 *
 * 流程：临时建图纸行 → 上传原图 → 调 /extract → 用 score-fields.mjs 打分 → 删除临时行
 * 判定口径完全复用 score-fields.mjs（四态：正确/值错/漏识/幻觉），不另写一套。
 *
 * 用法：
 *   node scripts/vision-baseline.mjs --drawings=FLG-001,FLG-005 --out data/视觉链基线_20张.json
 *   node scripts/vision-baseline.mjs --limit=20 --keep          # 保留临时行便于排查
 *   node scripts/vision-baseline.mjs --base=http://127.0.0.1:3314
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projRoot = path.resolve(webRoot, '..');
const DATA_DIR = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1');
const TMP_DIR = path.join(webRoot, 'data', '_vision_tmp');

function parseArgs(argv) {
  const out = { drawings: '', limit: 0, base: 'http://127.0.0.1:3314', out: 'data/视觉链基线.json', keep: false };
  for (let i = 2; i < argv.length; i += 1) {
    const raw = argv[i];
    const eq = raw.indexOf('=');
    const key = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : null;
    const val = () => (inline !== null ? inline : argv[++i]);
    if (key === '--drawings') out.drawings = val();
    else if (key === '--limit') out.limit = Number(val());
    else if (key === '--base') out.base = val();
    else if (key === '--out') out.out = val();
    else if (key === '--keep') out.keep = true;
  }
  return out;
}

function loadEnv(file) {
  const map = {};
  if (!fs.existsSync(file)) return map;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) map[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return map;
}

const args = parseArgs(process.argv);
const env = { ...loadEnv(path.join(webRoot, '.env.development.local')), ...process.env };
const U = env.NEXT_PUBLIC_SUPABASE_URL;
const K = env.SUPABASE_SERVICE_ROLE_KEY;
if (!U || !K) throw new Error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');

const H = { apikey: K, Authorization: `Bearer ${K}`, 'User-Agent': 'curl/8.5.0' };
const IMG_DIR = path.join(DATA_DIR, 'images');
const MARK = 'vision-baseline';

/** 图号 → 实际文件名（版本号在文件名里，清单里不全） */
function pickImage(no) {
  const re = new RegExp(`^${no}_v\\d+\\.(png|jpg|jpeg)$`, 'i');
  const hit = fs.readdirSync(IMG_DIR).find((f) => re.test(f));
  if (!hit) throw new Error(`找不到原图：${no}`);
  return hit;
}

/** 抽样：按图纸清单的质量档分层（清晰 70 / 模糊 15 / 拍照 15） */
function defaultSample(n) {
  const csv = fs.readFileSync(path.join(DATA_DIR, '图纸清单_法兰盘100张.csv'), 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  const lines = csv.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(',');
  const iNo = header.indexOf('图号');
  const iQ = header.indexOf('图纸清晰度');
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    rows.push({ no: cells[iNo], quality: cells[iQ] });
  }
  const byQ = (k) => rows.filter((r) => r.quality?.includes(k));
  const clear = byQ('清晰');
  const blur = byQ('模糊');
  const photo = byQ('拍照');
  const take = (list, k) => list.slice(0, k).map((r) => r.no);
  const nClear = Math.round(n * 0.7);
  const nBlur = Math.min(blur.length, Math.round(n * 0.15));
  const nPhoto = Math.min(photo.length, n - nClear - nBlur);
  return [...take(clear, nClear), ...take(blur, nBlur), ...take(photo, nPhoto)];
}

async function createDrawing(no) {
  const file = pickImage(no);
  const bytes = fs.readFileSync(path.join(IMG_DIR, file));
  const mime = file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const ver = file.match(/_v(\d+)\./i)?.[1] ?? '1';
  const objPath = `_vision_baseline/${file}`;
  const up = await fetch(`${U}/storage/v1/object/drawings/${objPath}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${K}`, 'Content-Type': mime, 'x-upsert': 'true', 'User-Agent': 'curl/8.5.0' },
    body: bytes,
  });
  if (!up.ok) throw new Error(`上传失败 ${no}: ${up.status} ${await up.text()}`);
  const res = await fetch(`${U}/rest/v1/drawings`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_no: no,
      part_name: '法兰盘',
      drawing_version: `v${ver}`,
      file_name: file,
      file_path: objPath,
      mime_type: mime,
      size_bytes: bytes.length,
      page_count: 1,
      status: 'uploaded',
      uploaded_by: MARK,
    }),
  });
  if (!res.ok) throw new Error(`建图纸失败 ${no}: ${res.status} ${await res.text()}`);
  return { id: (await res.json())[0].id, objPath };
}

async function extract(id, no) {
  const t0 = Date.now();
  const res = await fetch(`${args.base}/api/drawings/${id}/extract`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok && body.ok !== false, wallMs: Date.now() - t0, body, status: res.status };
}

async function cleanup(items) {
  for (const it of items) {
    await fetch(`${U}/rest/v1/drawing_fields?drawing_id=eq.${it.id}`, { method: 'DELETE', headers: H });
    await fetch(`${U}/rest/v1/drawings?id=eq.${it.id}`, { method: 'DELETE', headers: H });
    if (it.objPath) {
      await fetch(`${U}/storage/v1/object/drawings/${it.objPath}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${K}`, 'User-Agent': 'curl/8.5.0' },
      });
    }
  }
}

function truthRows(no) {
  const text = fs.readFileSync(path.join(DATA_DIR, '真值_法兰盘100张.csv'), 'utf8');
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0];
  const out = [header];
  for (const line of lines.slice(1)) {
    if (line.startsWith(no + ',')) out.push(line);
  }
  return out.join('\n');
}

const wilson = (k, n) => {
  if (!n) return null;
  const z = 1.96;
  const p = k / n;
  const den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den;
  const h = (z / den) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, c - h), Math.min(1, c + h)];
};

async function main() {
  const list = args.drawings ? args.drawings.split(',').map((s) => s.trim()).filter(Boolean) : defaultSample(args.limit || 20);
  fs.mkdirSync(TMP_DIR, { recursive: true });
  console.log(`样本 ${list.length} 张：${list.join(', ')}`);
  console.log(`目标库 ${U} ｜ 识别服务 ${args.base}`);

  const created = [];
  const perDrawing = [];
  const failures = [];

  for (const no of list) {
    let rec = { no };
    try {
      const { id, objPath } = await createDrawing(no);
      created.push({ id, objPath, no });
      rec.id = id;
      const ex = await extract(id, no);
      rec.extract = { ok: ex.ok, status: ex.status, wallMs: ex.wallMs, latencyMs: ex.body.latencyMs ?? null, fields: ex.body.fieldCount ?? null };
      if (!ex.ok) throw new Error(`extract 失败：${ex.body.message ?? ex.status}`);

      const truthFile = path.join(TMP_DIR, `truth_${no}.csv`);
      fs.writeFileSync(truthFile, truthRows(no), 'utf8');
      const scoreFile = path.join(TMP_DIR, `score_${no}.json`);
      execFileSync(process.execPath, [
        path.join(webRoot, 'scripts', 'score-fields.mjs'),
        '--truth', truthFile,
        '--drawing', id,
        '--jsonout', scoreFile,
      ], { cwd: webRoot, stdio: 'ignore' });
      const scored = JSON.parse(fs.readFileSync(scoreFile, 'utf8'));
      rec.summary = scored.summary;
      rec.rows = scored.rows;
      perDrawing.push(rec);
      console.log(`  ${no} ok 字段 ${rec.extract.fields} 墙钟 ${(ex.wallMs / 1000).toFixed(1)}s 可评分 ${scored.summary.样本数_真值present} 严格正确 ${scored.summary.严格正确率}`);
    } catch (e) {
      rec.error = e.message;
      failures.push(rec);
      console.log(`  ${no} ✗ ${e.message}`);
    }
  }

  // 汇总（微平均）；直接累加每张图的 v3 汇总，避免行级重算与集合匹配不一致
  const acc = { present: 0, correct: 0, wrong: 0, missing: 0, absent: 0, halluc: 0, absentOk: 0, docAllRight: 0, phiOnly: 0, extra: 0, presumed: 0 };
  for (const d of perDrawing) {
    const s = d.summary ?? {};
    acc.present += s.样本数_真值present ?? 0;
    acc.correct += s.正确数 ?? 0;
    acc.wrong += s.值错数 ?? 0;
    acc.missing += s.漏识数 ?? 0;
    acc.halluc += s.幻觉数 ?? 0;
    acc.absentOk += s.负样本正确数 ?? 0;
    acc.absent += (s.幻觉数 ?? 0) + (s.负样本正确数 ?? 0);
    acc.phiOnly += s.仅差Φ记法 ?? 0;
    acc.extra += s.多余尺寸条目 ?? 0;
    acc.presumed += s.推定字段条数 ?? 0;
    if (s.文档级_全对) acc.docAllRight += 1;
  }
  const produced = acc.correct + acc.wrong + acc.halluc;
  const rate = (a, b) => (b ? a / b : null);
  const summary = {
    样本图数: perDrawing.length,
    失败数: failures.length,
    真值present条数: acc.present,
    真值absent条数: acc.absent,
    系统产出条数: produced,
    正确: acc.correct,
    值错: acc.wrong,
    漏识: acc.missing,
    幻觉: acc.halluc,
    检测率: rate(acc.correct + acc.wrong, acc.present),
    严格正确率: rate(acc.correct, acc.present),
    精确率: rate(acc.correct, produced),
    召回率: rate(acc.correct, acc.present),
    漏识率: rate(acc.missing, acc.present),
    值错率: rate(acc.wrong, acc.present),
    幻觉率: rate(acc.halluc, acc.absent),
    负样本正确率: rate(acc.absentOk, acc.absent),
    文档级全对率: rate(acc.docAllRight, perDrawing.length),
    F1: null,
    严格正确率_95CI: wilson(acc.correct, acc.present),
    文档级全对率_95CI: wilson(acc.docAllRight, perDrawing.length),
    平均墙钟秒: perDrawing.length ? perDrawing.reduce((s, d) => s + (d.extract?.wallMs ?? 0), 0) / perDrawing.length / 1000 : null,
    多余尺寸条目: acc.extra,
    仅差Φ记法: acc.phiOnly,
    推定字段条数: acc.presumed,
    口径: 'v3',
    模型耗时中位数ms: (() => {
      const xs = perDrawing.map((d) => d.extract?.latencyMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
      return xs.length ? xs[Math.floor(xs.length / 2)] : null;
    })(),
  };
  const P = summary.精确率;
  const R = summary.召回率;
  summary.F1 = P !== null && R !== null && P + R > 0 ? (2 * P * R) / (P + R) : null;

  const result = {
    generatedAt: new Date().toISOString(),
    provider: 'deepseek (vision)',
    base: args.base,
    sample: list,
    summary,
    perDrawing: perDrawing.map((d) => ({ no: d.no, drawingId: d.id, extract: d.extract, summary: d.summary })),
    failures: failures.map((f) => ({ no: f.no, error: f.error })),
  };
  const outPath = path.resolve(webRoot, args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');

  console.log('\n=== 视觉链基线 ===');
  console.log(`样本 ${summary.样本图数} 张 / present ${summary.真值present条数} 条 / 产出 ${summary.系统产出条数} 条`);
  console.log(`严格正确率 ${(summary.严格正确率 * 100).toFixed(1)}%（95%CI ${(summary.严格正确率_95CI[0] * 100).toFixed(1)}–${(summary.严格正确率_95CI[1] * 100).toFixed(1)}）`);
  console.log(`检测率 ${(summary.检测率 * 100).toFixed(1)}% ｜ 精确率 ${(summary.精确率 * 100).toFixed(1)}% ｜ F1 ${(summary.F1 * 100).toFixed(1)}%`);
  console.log(`漏识 ${(summary.漏识率 * 100).toFixed(1)}% ｜ 值错 ${(summary.值错率 * 100).toFixed(1)}% ｜ 幻觉 ${(summary.幻觉率 * 100).toFixed(1)}%`);
  console.log(`文档级全对 ${(summary.文档级全对率 * 100).toFixed(1)}%（95%CI ${(summary.文档级全对率_95CI[0] * 100).toFixed(1)}–${(summary.文档级全对率_95CI[1] * 100).toFixed(1)}）`);
  console.log(`平均墙钟 ${summary.平均墙钟秒?.toFixed(1)} s ｜ 模型耗时中位 ${summary.模型耗时中位数ms} ms`);
  console.log(`\n结果：${outPath}`);

  if (!args.keep) {
    await cleanup(created);
    console.log(`已清理 ${created.length} 张临时图纸与对象（--keep 可保留）`);
  } else {
    console.log(`保留 ${created.length} 张临时图纸（uploaded_by=${MARK}）`);
  }
}

main().catch((e) => {
  console.error('基线运行失败：', e.message);
  process.exit(1);
});
