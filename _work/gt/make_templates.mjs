/**
 * 生成 3 张样图的盲标模板。
 *
 * 只预填“字段字典”（这是全站 schema，不是 AI 抽取结果），
 * 不填任何识别值、置信度、原文，避免标注人被模型结果锚定。
 *
 * 用法：node _work/gt/make_templates.mjs [--force]
 *   --force  覆盖已有 CSV（会丢掉已填标注，慎用）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const gtDir = path.join(root, '_work/gt');
const force = process.argv.includes('--force');

const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}

// 与 web/lib/ai/fields.ts 保持一致；改字段时两处都要改
const SPECS = [
  ['drawing_no', '图号/零件号', false],
  ['part_name', '零件名称', false],
  ['drawing_version', '图纸版本', true],
  ['material', '材料牌号', true],
  ['material_standard', '材料标准', false],
  ['heat_treatment', '热处理', false],
  ['surface_treatment', '表面处理', false],
  ['surface_roughness', '表面粗糙度', true],
  ['thread', '螺纹/连接规格', true],
  ['quantity', '数量/批量', true],
  ['unit_system', '单位制式', true],
  ['general_tolerance', '通用公差标准', false],
  ['hardness', '硬度要求', false],
  ['weight', '重量', false],
  ['scale', '比例', false],
  ['sheet_size', '图幅', false],
  ['notes', '技术要求', false],
];

const HEADER = [
  'drawing_id',
  'drawing_no',
  'file_name',
  'field_key',
  'seq',
  'field_label',
  'is_key',
  'presence',
  'truth_value',
  'truth_num',
  'tol_upper',
  'tol_lower',
  'unit',
  'note',
  'annotator',
  'reviewer',
  'reviewed_at',
];

const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const line = (cells) => cells.map(q).join(',');

const res = await fetch(
  `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/drawings?select=id,drawing_no,file_name&uploaded_by=neq.seed-history&order=uploaded_at`,
  {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  }
);
if (!res.ok) throw new Error(`读取图纸失败：${res.status} ${await res.text()}`);
const drawings = await res.json();

const used = new Map();
for (const d of drawings) {
  const base = String(d.drawing_no || d.file_name).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-');
  const n = (used.get(base) ?? 0) + 1;
  used.set(base, n);
  const name = n === 1 ? `${base}.csv` : `${base}-${n}.csv`;
  const file = path.join(gtDir, name);
  if (fs.existsSync(file) && !force) {
    console.log(`跳过（已存在，保留标注）：${name}`);
    continue;
  }

  const rows = [line(HEADER)];
  for (const [key, label, isKey] of SPECS) {
    rows.push(line([d.id, d.drawing_no, d.file_name, key, 1, label, isKey ? 'Y' : 'N', '', '', '', '', '', '', '', '', '', '']));
  }
  for (let i = 1; i <= 15; i++) {
    rows.push(line([d.id, d.drawing_no, d.file_name, 'dimension', i, '尺寸与公差', 'Y', '', '', '', '', '', '', '', '', '', '']));
  }
  fs.writeFileSync(file, '\uFEFF' + rows.join('\r\n') + '\r\n', 'utf8');
  console.log(`已生成：${name}（固定字段 ${SPECS.length} + 尺寸模板 15 行）`);
}

console.log('\n提醒：多出来的尺寸行请删除；presence 必须是 present / absent / illegible，不留空。');
