/**
 * 盲标 CSV 校验工具（GT「真盲标」工具链 · 校验与抽样部分）。
 *
 * 只做结构与填写规范校验，不读取、不推断任何真值内容；不读取 .env 或密钥。
 *
 * 用法：
 *   node _work/gt/blind/check_blind.mjs                      # 全量模式：扫描 blind 目录下全部 *_blind.csv
 *   node _work/gt/blind/check_blind.mjs --stage=annotate     # 标注阶段：允许 reviewer 为空，其余规则不变
 *   node _work/gt/blind/check_blind.mjs 文件1.csv 文件2.csv  # 指定一个或多个盲标 CSV
 *
 * 退出码：全部通过 0；存在任一错误 1。
 */
import fs from 'node:fs';
import path from 'node:path';

// 17 列固定口径（顺序、名称必须完全一致）
const HEADER = [
  'drawing_id', 'drawing_no', 'file_name', 'field_key', 'seq', 'field_label', 'is_key',
  'presence', 'truth_value', 'truth_num', 'tol_upper', 'tol_lower', 'unit', 'note',
  'annotator', 'reviewer', 'reviewed_at',
];

// 列下标
const COL = {
  drawing_id: 0, drawing_no: 1, file_name: 2, field_key: 3, seq: 4, field_label: 5,
  is_key: 6, presence: 7, truth_value: 8, truth_num: 9, tol_upper: 10, tol_lower: 11,
  unit: 12, note: 13, annotator: 14, reviewer: 15, reviewed_at: 16,
};

const VALID_PRESENCE = new Set(['present', 'absent', 'illegible']);

// ---- 命令行参数解析 ----
const args = process.argv.slice(2);
const stageAnnotate = args.includes('--stage=annotate');
const fileArgs = args.filter((a) => !a.startsWith('--'));

const blindDir = import.meta.dirname;
const gtDir = path.join(blindDir, '..');

/** 最小 CSV 解析：支持引号、转义双引号、BOM、CRLF；返回二维数组（含表头行） */
function parseCsv(text) {
  const t = text.replace(/^\uFEFF/, '');
  const rows = [];
  let cur = '', row = [], q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') {
        if (t[i + 1] === '"') { cur += '"'; i++; } else { q = false; }
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c === '\r') { /* 跳过 */ }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const trim = (v) => String(v ?? '').trim();
const isEmpty = (v) => trim(v) === '';

/** 数字校验：返回 null=留空（合法），false=非法数字，number=有限数字 */
function checkNumber(v) {
  const s = trim(v);
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : false;
}

/** 日期校验：接受 YYYY-MM-DD 或 ISO8601（含时分秒、时区） */
function isValidDate(s) {
  const t = trim(s);
  if (!t) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return !Number.isNaN(Date.parse(t));
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(t)) {
    return !Number.isNaN(Date.parse(t));
  }
  return false;
}

/** 是否含 AI 字样（忽略大小写，覆盖「AI预填」「AI复核」等写法） */
function containsAi(v) {
  return /ai/i.test(trim(v));
}

/** 读取结构基线（只读 0-6 列用于核对行数与字段键） */
function loadBaseline(blindName) {
  const baseName = blindName.replace(/_blind\.csv$/i, '.csv');
  const basePath = path.join(gtDir, baseName);
  if (!fs.existsSync(basePath)) {
    return { basePath, missing: true, rows: [] };
  }
  const rows = parseCsv(fs.readFileSync(basePath, 'utf8'))
    .slice(1)
    .filter((r) => r.length > 3 && !isEmpty(r[COL.field_key]));
  return { basePath, missing: false, rows };
}

/** 校验单个盲标文件，返回错误字符串数组（含可读原因与物理行号） */
function checkFile(filePath) {
  const errors = [];
  const name = path.basename(filePath);

  if (!fs.existsSync(filePath)) {
    errors.push(`文件不存在：${filePath}`);
    return errors;
  }

  const parsed = parseCsv(fs.readFileSync(filePath, 'utf8'));
  if (!parsed.length) {
    errors.push('文件为空，缺少表头');
    return errors;
  }

  // 1) 表头严格等于 17 列
  const header = parsed[0].map((h) => trim(h));
  if (header.length !== HEADER.length || HEADER.some((h, i) => header[i] !== h)) {
    errors.push(`表头不一致：期望 [${HEADER.join(', ')}]，实际 [${header.join(', ')}]`);
    return errors; // 表头都错，后续逐行校验无意义
  }

  const body = parsed.slice(1).filter((r) => r.some((c) => !isEmpty(c)));

  // 2) 行数完整性：与结构基线比对
  const { basePath, missing, rows: baseRows } = loadBaseline(name);
  if (missing) {
    errors.push(`结构基线缺失：${path.basename(basePath)}（无法核对行数与字段键）`);
  } else {
    if (body.length !== baseRows.length) {
      errors.push(`行数不完整：盲标 ${body.length} 行，基线 ${baseRows.length} 行（${path.basename(basePath)}）`);
    }
    const keyOf = (r) => `${trim(r[COL.drawing_id])}|${trim(r[COL.field_key])}|${trim(r[COL.seq])}`;
    const baseKeys = new Set(baseRows.map(keyOf));
    const blindKeys = [];
    const blindKeySet = new Set();
    const dupKeys = [];
    body.forEach((r, i) => {
      const k = keyOf(r);
      const lineNo = i + 2;
      if (blindKeySet.has(k)) dupKeys.push(`第 ${lineNo} 行（${trim(r[COL.field_key])}#${trim(r[COL.seq])}）`);
      blindKeySet.add(k);
      blindKeys.push(k);
    });
    if (dupKeys.length) {
      errors.push(`存在重复键：${dupKeys.join('；')}`);
    }
    const missingInBlind = [...baseKeys].filter((k) => !blindKeySet.has(k));
    const extraInBlind = blindKeys.filter((k) => !baseKeys.has(k));
    if (missingInBlind.length) {
      errors.push(`缺少基线字段行：${missingInBlind.map((k) => k.split('|')[1] + '#' + k.split('|')[2]).join('、')}`);
    }
    if (extraInBlind.length) {
      errors.push(`多出基线以外的字段行：${extraInBlind.map((k) => k.split('|')[1] + '#' + k.split('|')[2]).join('、')}`);
    }
  }

  // 3) 逐行校验填写规范
  const unannotated = [];
  body.forEach((r, i) => {
    const lineNo = i + 2; // 物理行号：表头计 1
    const ctx = `${trim(r[COL.field_key])}#${trim(r[COL.seq])}`;

    // 单元格数必须恰好 17
    if (r.length !== HEADER.length) {
      errors.push(`第 ${lineNo} 行（${ctx}）单元格数为 ${r.length}，应为 17`);
      return;
    }

    const presence = trim(r[COL.presence]).toLowerCase();
    const truthValue = r[COL.truth_value];
    const truthNum = r[COL.truth_num];
    const tolUpper = r[COL.tol_upper];
    const tolLower = r[COL.tol_lower];
    const unit = r[COL.unit];
    const annotator = r[COL.annotator];
    const reviewer = r[COL.reviewer];
    const reviewedAt = r[COL.reviewed_at];

    // presence 取值校验；空值计入未标注
    if (presence === '') {
      unannotated.push(lineNo);
      return; // 未标注行不再继续校验取值
    }
    if (!VALID_PRESENCE.has(presence)) {
      errors.push(`第 ${lineNo} 行（${ctx}）presence 非法：「${trim(r[COL.presence])}」，只允许 present / absent / illegible`);
      return;
    }

    // present：truth_value 非空；dimension 必须带有限 truth_num；公差若填必须为数字
    if (presence === 'present') {
      if (isEmpty(truthValue)) {
        errors.push(`第 ${lineNo} 行（${ctx}）presence=present 但 truth_value 为空，请填写标注值`);
      }
      if (trim(r[COL.field_key]) === 'dimension') {
        const num = checkNumber(truthNum);
        if (num === null) {
          errors.push(`第 ${lineNo} 行（${ctx}）尺寸行 presence=present 但 truth_num 为空，请填写有限数字`);
        } else if (num === false) {
          errors.push(`第 ${lineNo} 行（${ctx}）尺寸行 truth_num 非法：「${trim(truthNum)}」，应为有限数字`);
        }
      }
      for (const [colName, colVal] of [['tol_upper', tolUpper], ['tol_lower', tolLower]]) {
        const num = checkNumber(colVal);
        if (num === false) {
          errors.push(`第 ${lineNo} 行（${ctx}）${colName} 非法：「${trim(colVal)}」，留空或填数字`);
        }
      }
    }

    // absent：truth_value / truth_num / tol_upper / tol_lower / unit 必须全空（note 可写）
    if (presence === 'absent') {
      const leaked = [];
      if (!isEmpty(truthValue)) leaked.push('truth_value');
      if (!isEmpty(truthNum)) leaked.push('truth_num');
      if (!isEmpty(tolUpper)) leaked.push('tol_upper');
      if (!isEmpty(tolLower)) leaked.push('tol_lower');
      if (!isEmpty(unit)) leaked.push('unit');
      if (leaked.length) {
        errors.push(`第 ${lineNo} 行（${ctx}）presence=absent 却填写了：${leaked.join('、')}，这些列必须留空`);
      }
    }

    // illegible：truth_value / truth_num / tol_upper / tol_lower 必须为空
    if (presence === 'illegible') {
      const leaked = [];
      if (!isEmpty(truthValue)) leaked.push('truth_value');
      if (!isEmpty(truthNum)) leaked.push('truth_num');
      if (!isEmpty(tolUpper)) leaked.push('tol_upper');
      if (!isEmpty(tolLower)) leaked.push('tol_lower');
      if (leaked.length) {
        errors.push(`第 ${lineNo} 行（${ctx}）presence=illegible 却填写了：${leaked.join('、')}，不得借 illegible 塞值`);
      }
    }

    // annotator 必须非空且不含 AI
    if (isEmpty(annotator)) {
      errors.push(`第 ${lineNo} 行（${ctx}）annotator 为空，请填写标注人`);
    } else if (containsAi(annotator)) {
      errors.push(`第 ${lineNo} 行（${ctx}）annotator 含 AI 字样：「${trim(annotator)}」，盲标不得由 AI 预填署名`);
    }

    // reviewer / reviewed_at
    if (isEmpty(reviewer)) {
      if (!stageAnnotate) {
        errors.push(`第 ${lineNo} 行（${ctx}）reviewer 为空，请填写复核人（标注阶段可加 --stage=annotate 暂免）`);
      }
    } else {
      if (containsAi(reviewer)) {
        errors.push(`第 ${lineNo} 行（${ctx}）reviewer 含 AI 字样：「${trim(reviewer)}」，复核人不得为 AI`);
      }
      if (isEmpty(reviewedAt)) {
        errors.push(`第 ${lineNo} 行（${ctx}）reviewer 已填但 reviewed_at 为空，请填写复核日期（YYYY-MM-DD 或 ISO8601）`);
      } else if (!isValidDate(reviewedAt)) {
        errors.push(`第 ${lineNo} 行（${ctx}）reviewed_at 非法：「${trim(reviewedAt)}」，应为 YYYY-MM-DD 或 ISO8601 日期`);
      }
    }
  });

  // 未标注行汇总（文件级可读原因）
  if (unannotated.length) {
    errors.push(`存在未标注行（${unannotated.length} 行）：物理行号 ${unannotated.join('、')}，presence 必须填 present / absent / illegible`);
  }

  return errors;
}

// ---- 收集待校验文件 ----
let targets = [];
if (fileArgs.length) {
  // 支持传入目录：展开为目录内全部 *_blind.csv
  for (const f of fileArgs) {
    const abs = path.isAbsolute(f) ? f : path.join(process.cwd(), f);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      targets.push(
        ...fs.readdirSync(abs)
          .filter((x) => /_blind\.csv$/i.test(x))
          .sort()
          .map((x) => path.join(abs, x))
      );
    } else {
      targets.push(abs);
    }
  }
} else {
  targets = fs.readdirSync(blindDir)
    .filter((f) => /_blind\.csv$/i.test(f))
    .sort()
    .map((f) => path.join(blindDir, f));
}

if (!targets.length) {
  console.log('未找到任何 *_blind.csv 文件。');
  process.exit(1);
}

let totalErrors = 0;
let totalUnannotated = 0;

for (const filePath of targets) {
  const name = path.basename(filePath);
  console.log(`\n===== ${name}${stageAnnotate ? '（标注阶段）' : '（全量复核）'} =====`);
  const errors = checkFile(filePath);
  if (!errors.length) {
    console.log('通过：结构与填写规范全部合规。');
  } else {
    for (const e of errors) console.log(`ERROR  ${e}`);
    totalErrors += errors.length;
    const un = errors.find((x) => x.startsWith('存在未标注行'));
    if (un) totalUnannotated += Number((un.match(/（(\d+) 行）/) || [])[1] || 0);
  }
}

console.log('\n===== 汇总 =====');
console.log(`校验文件 ${targets.length} 个；错误 ${totalErrors} 项；未标注 ${totalUnannotated} 行。`);
if (totalErrors) {
  console.log('校验未通过：请按上述行号与原因修改对应单元格后重新运行。');
  process.exit(1);
}
console.log('校验通过。');
process.exit(0);
