#!/usr/bin/env node
/**
 * 豆包接入自检：一条命令回答"key 通不通、模型开没开、视觉能不能看图"。
 *
 * 用法：
 *   node scripts/check_doubao.mjs                      # 只测文本（最便宜）
 *   node scripts/check_doubao.mjs --image ..\样图.png   # 加测视觉（推荐用 法兰盘 images 里任意一张）
 *
 * 退出码：0 全通；1 失败（信息里会写清是 key / 模型 / 网络 / 余额 哪一类）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const envPath = path.join(root, '.env.local');

function readEnv(p) {
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

const env = readEnv(envPath);
const pick = (...keys) => keys.map((k) => env[k]).find((v) => v && v.trim()) ?? '';

const key = pick('ARK_API_KEY', 'DOUBAO_API_KEY');
const base = (pick('ARK_BASE_URL', 'DOUBAO_BASE_URL') || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
const model = pick('ARK_VISION_MODEL', 'DOUBAO_VISION_MODEL') || 'doubao-seed-1-6-vision-250815';
const textModel = pick('ARK_TEXT_MODEL', 'DOUBAO_TEXT_MODEL') || model;

const args = process.argv.slice(2);
const imgIdx = args.indexOf('--image');
const imagePath = imgIdx >= 0 ? args[imgIdx + 1] : null;

function die(msg, hint) {
  console.error(`\n✗ ${msg}`);
  if (hint) console.error(`  → ${hint}`);
  process.exit(1);
}

if (!key) {
  die('没读到 ARK_API_KEY（' + envPath + '）', '去方舟控制台创建 API Key，写进 web/.env.local 后重跑');
}
if (!fs.existsSync(envPath)) {
  die('找不到 web/.env.local', '先 cp .env.example .env.local，再填 key');
}

console.log(`配置：base=${base}`);
console.log(`      视觉模型=${model}`);
console.log(`      key=${key.slice(0, 4)}****${key.slice(-4)}`);

async function call(content, useModel) {
  const started = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: useModel,
      messages: [
        { role: 'system', content: '你是自检助手。' },
        { role: 'user', content },
      ],
      temperature: 0,
      max_tokens: 64,
      stream: false,
    }),
  });
  const text = await res.text();
  return { res, text, ms: Date.now() - started };
}

console.log('\n[1/2] 文本连通性…');
try {
  const { res, text, ms } = await call('只回复四个字：接入成功', textModel);
  if (!res.ok) {
    const hint =
      res.status === 401
        ? 'key 无效或未开通该模型（方舟 → 开通管理）'
        : res.status === 404
          ? '模型 ID 不存在：把 ARK_VISION_MODEL 换成控制台里的模型名或 ep-xxxx'
          : res.status === 429
            ? '限流或余额不足'
            : '看返回体里的 error.message';
    die(`HTTP ${res.status}：${text.slice(0, 300)}`, hint);
  }
  const j = JSON.parse(text);
  const reply = j.choices?.[0]?.message?.content ?? '';
  console.log(`✓ 文本 OK（${ms} ms，模型 ${j.model ?? textModel}）：${reply.slice(0, 40)}`);
} catch (e) {
  die(`连不上 ${base}：${e.message}`, '检查网络/代理；方舟域名是否写对');
}

if (imagePath) {
  console.log('\n[2/2] 视觉连通性…');
  const abs = path.resolve(root, imagePath);
  if (!fs.existsSync(abs)) die('图片不存在：' + abs);
  const buf = fs.readFileSync(abs);
  const mime = abs.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
  console.log(`      图：${path.basename(abs)}（${(buf.length / 1024).toFixed(0)} KB）`);
  try {
    const { res, text, ms } = await call(
      [
        { type: 'text', text: '用一句话说这张图画的是什么零件，并读出图号。不要解释。' },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
      model
    );
    if (!res.ok) die(`HTTP ${res.status}：${text.slice(0, 300)}`, '视觉模型未开通或该模型不支持图片输入');
    const j = JSON.parse(text);
    const reply = j.choices?.[0]?.message?.content ?? '';
    console.log(`✓ 视觉 OK（${ms} ms，模型 ${j.model ?? model}）：${reply.slice(0, 80)}`);
  } catch (e) {
    die(`视觉调用失败：${e.message}`);
  }
} else {
  console.log('\n[2/2] 视觉：跳过（加 --image <图片路径> 可测）');
}

console.log('\n✓ 豆包自检通过。下一步：npm run dev → 打开 /desk → 选一张图 → 「用豆包视觉重抽」。');
