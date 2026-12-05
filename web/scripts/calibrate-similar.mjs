/**
 * 相似度阈值校准：用你自己库里的历史卡算出该切在哪，而不是抄网上的 0.70。
 *
 * 原理（为什么"算得出来"）：
 *   process_cards.embedding 里已经存了每张确认卡的向量，两两余弦相似度是可以直接算的，
 *   不消耗任何模型调用。把"同零件族的卡对"当正样本、"跨族的卡对"当负样本，
 *   扫一遍阈值，就能看到每个阈值下"该命中的漏了多少、不该命中的混进来多少"。
 *   选使 (同族命中率 − 跨族误命中率) 最大的那档，就是这批数据上的最优切点。
 *
 * 用法：
 *   cd web
 *   node scripts/calibrate-similar.mjs
 *   node scripts/calibrate-similar.mjs --step 0.02
 *
 * 输出：控制台表 + data/similar_calibration.json + data/similar_calibration.md
 *
 * 注意：这是"弱标签"校准——用零件族当正负样本。族内未必都可参考（同族不同规格），
 * 族外偶尔也可参考。所以它给出的是**下界参考**，最终仍建议人工抽 20 对复核一遍。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();

/**
 * 环境文件解析顺序必须和 `next dev` 一致：.env.development.local 优先级最高。
 * 之前按 .env.local 读，结果脚本连的是**生产库**、页面连的是**开发库**，
 * 数据看着对不上、还可能往生产库写脏数据。所以这里既按 Next 的顺序合并，
 * 又把最终连的库打印出来——连错库这件事必须一眼可见。
 * 想强制指定：`set DOTENV_FILE=.env.local` 后再跑。
 */
const ENV_ORDER = process.env.DOTENV_FILE ? [process.env.DOTENV_FILE] : ['.env.development.local', '.env.local', '.env'];

function loadEnv(file) {
  try {
    const txt = readFileSync(path.join(root, file), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!process.env[m[1]]) process.env[m[1]] = v;
    }
  } catch {
    /* 文件不存在就跳过 */
  }
}

for (const f of ENV_ORDER) loadEnv(f);

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('缺少 NEXT_PUBLIC_SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY（读 web/.env*.local）');
  process.exit(1);
}
console.log(`目标库：${url}（读取顺序 ${ENV_ORDER.join(' > ')}）`);

const step = (() => {
  const i = process.argv.indexOf('--step');
  const v = i > -1 ? Number(process.argv[i + 1]) : 0.01;
  return Number.isFinite(v) && v > 0 && v < 0.5 ? v : 0.01;
})();

function parseVec(v) {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const body = s.startsWith('[') ? s.slice(1, -1) : s;
  if (!body) return null;
  const arr = body.split(',').map(Number);
  return arr.every(Number.isFinite) ? arr : null;
}

function norm(v) {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  return v.map((x) => x / n);
}

function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

/** 与 lib/process/similar.ts 的 sameFamily 保持一致 */
function family(s) {
  if (!s) return '';
  return s.replace(/[\s\-_（）()]/g, '').toLowerCase().slice(0, 3);
}

async function fetchCards() {
  const select = 'id,card_no,embedding,drawings(part_name,drawing_no)';
  const res = await fetch(
    `${url}/rest/v1/process_cards?select=${encodeURIComponent(select)}&status=in.(confirmed,locked,exported)&embedding=not.is.null&limit=500`,
    { headers: { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' } }
  );
  if (!res.ok) throw new Error(`读取 process_cards 失败：${res.status} ${await res.text()}`);
  return res.json();
}

const cards = (await fetchCards())
  .map((c) => ({
    cardNo: c.card_no,
    partName: c.drawings?.part_name ?? null,
    vec: parseVec(c.embedding),
  }))
  .filter((c) => Array.isArray(c.vec) && c.vec.length > 0)
  .map((c) => ({ ...c, vec: norm(c.vec), family: family(c.partName) }));

console.log(`可用卡（已确认/锁定/已导出且有向量）：${cards.length} 张`);

const same = [];
const cross = [];
for (let i = 0; i < cards.length; i += 1) {
  for (let j = i + 1; j < cards.length; j += 1) {
    const sim = cosine(cards[i].vec, cards[j].vec);
    const rec = { a: cards[i].cardNo, b: cards[j].cardNo, sim, aFamily: cards[i].family, bFamily: cards[j].family };
    if (cards[i].family && cards[i].family === cards[j].family) same.push(rec);
    else cross.push(rec);
  }
}

const stat = (arr) => {
  if (!arr.length) return null;
  const v = arr.map((x) => x.sim).sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.round((v.length - 1) * p)))];
  return { n: v.length, min: v[0], p05: q(0.05), p50: q(0.5), p95: q(0.95), max: v[v.length - 1] };
};

console.log('同族卡对：', stat(same));
console.log('跨族卡对：', stat(cross));

/**
 * 负样本缺失时 J 会退化成常数：cross=0 → FPR 恒为 0 → J 恒等于 TPR，
 * 排序第一名必然是最小阈值（0.30），看起来像"建议切 0.30"，其实是算不了。
 * 这种退化结果绝不能当成建议值输出。
 */
const insufficient = same.length < 10 || cross.length < 10;
const crossMissing = cross.length === 0;

if (insufficient) {
  console.warn(
    `\n样本不足（同族 ${same.length} 对 / 跨族 ${cross.length} 对，各需 ≥10）。` +
      '现在算出来的阈值不可用——不输出建议切点，沿用已定稿的 0.70 / 0.75 / 0.45。'
  );
  if (crossMissing) {
    console.warn(
      '跨族卡对为 0（口径收窄到只做法兰盘后，库里已无非目标件）：FPR 无法计算，J 退化为 TPR，' +
        '必须临时重建跨族样本才能重算，不要用本次数字改阈值。'
    );
  }
}

const rows = [];
for (let cut = 0.3; cut <= 0.9001; cut += step) {
  const c = Math.round(cut * 100) / 100;
  const tpr = same.length ? same.filter((x) => x.sim >= c).length / same.length : 0;
  const fpr = cross.length ? cross.filter((x) => x.sim >= c).length / cross.length : 0;
  rows.push({ cut: c, tpr, fpr, j: cross.length ? tpr - fpr : null });
}
rows.sort((a, b) => (b.j ?? -1) - (a.j ?? -1));
const best = insufficient ? null : rows[0];

const at = (c) => {
  const r = rows.find((x) => Math.abs(x.cut - c) < 1e-9);
  return r ? `cutoff ${c.toFixed(2)}：同族命中 ${(r.tpr * 100).toFixed(1)}% / 跨族误命中 ${(r.fpr * 100).toFixed(1)}%` : '';
};

const out = {
  generatedAt: new Date().toISOString(),
  cards: cards.length,
  pairs: { same: same.length, cross: cross.length },
  distribution: { same: stat(same), cross: stat(cross) },
  best,
  top5: rows.slice(0, 5),
  current: {
    mid: Number(process.env.SIMILAR_MID_SIMILARITY ?? 0.70),
    high: Number(process.env.SIMILAR_MIN_SIMILARITY ?? 0.75),
    recall: Number(process.env.SIMILAR_RECALL_MIN ?? 0.45),
  },
  checks: [0.45, 0.55, 0.65, 0.70, 0.75].map((c) => rows.find((x) => Math.abs(x.cut - c) < 1e-9)).filter(Boolean),
};

const dataDir = path.join(root, 'data');
mkdirSync(dataDir, { recursive: true });
writeFileSync(path.join(dataDir, 'similar_calibration.json'), JSON.stringify(out, null, 2), 'utf8');

const md = [
  '# 相似度阈值校准结果',
  '',
  `- 样本：${cards.length} 张卡，同族对 ${same.length}、跨族对 ${cross.length}`,
  same.length ? `- 同族相似度：中位 ${stat(same).p50.toFixed(3)}，95 分位 ${stat(same).p95.toFixed(3)}` : '',
  cross.length ? `- 跨族相似度：中位 ${stat(cross).p50.toFixed(3)}，95 分位 ${stat(cross).p95.toFixed(3)}` : '',
  '',
  same.length >= 10 && cross.length >= 10
    ? `**建议切点：${best.cut.toFixed(2)}**（同族命中 ${(best.tpr * 100).toFixed(1)}%，跨族误命中 ${(best.fpr * 100).toFixed(1)}%）`
    : `**本次不出结论**（同族 ${same.length} 对 / 跨族 ${cross.length} 对，各需 ≥10）。` +
      `当前生效值仍为已定稿的 高 ${Number(process.env.SIMILAR_MIN_SIMILARITY ?? 0.75).toFixed(2)} / ` +
      `中 ${Number(process.env.SIMILAR_MID_SIMILARITY ?? 0.70).toFixed(2)} / ` +
      `召回 ${Number(process.env.SIMILAR_RECALL_MIN ?? 0.45).toFixed(2)}。` +
      (crossMissing ? ' 跨族对为 0，FPR 与 J 均无法计算，本次数字不可用于改阈值。' : ''),
  '',
  '| 阈值 | 同族命中率 | 跨族误命中率 | 差值 J |',
  '|---|---|---|---|',
  ...rows
    .slice()
    .sort((a, b) => a.cut - b.cut)
    .filter((r) => [0.45, 0.55, 0.65, 0.70, 0.75].includes(Number(r.cut.toFixed(2))))
    .map((r) => `| ${r.cut.toFixed(2)} | ${(r.tpr * 100).toFixed(1)}% | ${cross.length ? (r.fpr * 100).toFixed(1) + '%' : '—'} | ${r.j === null ? '—' : r.j.toFixed(3)} |`),
  '',
  '## 怎么把结果写回系统（两条线，职责不同）',
  '',
  '- **高相似线 `SIMILAR_MIN_SIMILARITY`（参数可继承）**：取"跨族误命中率 = 0"的最小阈值。',
  '  参数被错抄的代价远高于少召回一张卡，所以这一档宁可严。',
  cross.length
    ? `  本次：跨族最高 ${stat(cross).max.toFixed(3)}，故 ≥${(Math.ceil(stat(cross).max * 100) / 100).toFixed(2)} 即 0 误入。`
    : '  本次：无跨族样本，无法复核；沿用定稿值 0.75（12-03 实测跨族最大 0.748）。',
  '- **中相似线 `SIMILAR_MID_SIMILARITY`（进 prompt 参考区，但参数不继承）**：取 J 最大点。',
  '  这一档允许少量跨族误入，因为规则已经禁止照抄参数，只借工序顺序与设备类型。',
  best
    ? `  本次：${best.cut.toFixed(2)}（同族覆盖 ${(best.tpr * 100).toFixed(1)}%，跨族误入 ${(best.fpr * 100).toFixed(1)}%）。`
    : '  本次：跨族样本不足，J 无意义；沿用定稿值 0.70（12-03 实测 J 最大点，TPR 99.6% / FPR 7.3%）。',
  '- **召回线 `SIMILAR_RECALL_MIN`**：低于它不进候选，只影响召回量，不影响结论。',
  '',
  '> 注意：同族/跨族是弱标签。同族不同规格未必真该照抄参数，跨族偶尔也可能可参考。',
  '> 所以高相似线定严一点是安全的；真要放宽，得有人工标过的"可参考/不可参考"对，而不是靠族名推。',
].filter(Boolean);

writeFileSync(path.join(dataDir, 'similar_calibration.md'), md.join('\n') + '\n', 'utf8');
console.log('\n' + md.join('\n'));
console.log(`\n已写：data/similar_calibration.json、data/similar_calibration.md`);
