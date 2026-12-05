/**
 * 从评测报告（eval-batch --dump 产出）生成"盲标表"CSV。
 * 盲标要求：表里只有字段名和图上位置，绝不含 AI 抽到的值，避免被自己的答案带跑。
 *
 * 用法：node scripts/make-blind-sheet.mjs _work/eval/eval-2026-11-27-18-42-43.json
 */
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src) {
  console.error('用法：node scripts/make-blind-sheet.mjs <eval.json>');
  process.exit(1);
}

const LABELS = {
  drawing_no: '图号',
  part_name: '零件名称',
  material: '材料牌号',
  material_std: '材料标准',
  customer: '客户名称',
  project_no: '项目/机型',
  revision: '版本',
  scale: '比例',
  sheet: '张次',
  surface_treatment: '表面处理',
  heat_treatment: '热处理',
  hardness: '硬度要求',
  coating: '涂镀层',
  inspection: '检验要求',
  tolerance_class: '公差等级',
  weight: '重量',
  blank_size: '毛坯尺寸',
  standard: '执行标准',
  drawing_date: '日期',
  designer: '设计/制图',
  quantity: '数量',
  drawing_version: '版本/版次',
  surface_roughness: '表面粗糙度',
  thread: '螺纹规格',
  unit_system: '单位制',
  process: '工艺要求',
  note: '技术要求',
};

const rows = [];
for (const rec of JSON.parse(fs.readFileSync(src, 'utf8')).rows ?? []) {
  const fs0 = rec.fieldsDetail ?? [];
  const keys = fs0.filter((f) => f.key !== 'dimension');
  const dims = fs0.filter((f) => f.key === 'dimension');
  // 关键字段优先取"有人工负担且重要"的：先 K1，再按置信度从低到高（越不确定越值得核对）
  const pickKeys = keys
    .slice()
    .sort((a, b) => Number(b.keyField) - Number(a.keyField) || (a.conf ?? 0) - (b.conf ?? 0))
    .slice(0, 12);
  const pickDims = dims.slice(0, 8);
  [...pickKeys, ...pickDims].forEach((f, i) => {
    // bbox 可能是 {x,y,w,h}，也可能是 [x0,y0,x1,y1]，统一算出中心与大小
    const b = f.bbox;
    const box = Array.isArray(b)
      ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] }
      : b && typeof b === 'object'
        ? { x: b.x, y: b.y, w: b.w ?? b.width, h: b.h ?? b.height }
        : null;
    const valid = box && Number.isFinite(box.x) && Number.isFinite(box.y);
    const whole = !valid || box.w >= 0.9 || box.h >= 0.9;
    const cx = valid ? Math.round((box.x + box.w / 2) * 100) : '';
    const cy = valid ? Math.round((box.y + box.h / 2) * 100) : '';
    rows.push({
      图纸: rec.file,
      序号: i + 1,
      类别: f.key === 'dimension' ? '尺寸' : '字段',
      字段名: f.key === 'dimension' ? '尺寸（图上标"Ø/长/厚"）' : LABELS[f.key] ?? f.key,
      图上位置: whole ? '整页（模型未定位到具体位置）' : `x≈${cx}% y≈${cy}%`,
      你的答案: '',
      备注: '',
    });
  });
}

const head = ['图纸', '序号', '类别', '字段名', '图上位置', '你的答案', '备注'];
const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csv = [head.map(esc).join(','), ...rows.map((r) => head.map((h) => esc(r[h])).join(','))].join('\n');
const out = path.join(path.dirname(src), `盲标表-${path.basename(src, '.json').replace('eval-', '')}.csv`);
fs.writeFileSync(out, `\ufeff${csv}`, 'utf8');
console.log(`已生成 ${out}（${rows.length} 行，${new Set(rows.map((r) => r.图纸)).size} 张图）`);
