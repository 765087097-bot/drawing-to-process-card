#!/usr/bin/env node
/**
 * R20「工序重复与编号唯一性」判定自检。
 *
 * 判定核心是 lib/process/duplicate-steps.ts（纯 TS、无依赖），本脚本负责：
 *   A. 用 tsc 把它单文件编译到临时目录（Next 用的人也是同一份源码，不是复述）
 *   B. 五组固定用例：标准法兰盘 / 40Cr 同热处理两次 / 同工序号 / 同名同内容 / 带括号
 *   C. 可选：连生产库，统计 65 张卡里会被 R20 拦下或警告的张数
 *
 * 用法：
 *   node web/scripts/verify-duplicate-steps.mjs            # 只跑 A+B
 *   node web/scripts/verify-duplicate-steps.mjs --prod     # 追加 C（读 web/.env.local）
 *
 * 退出码：0 全部通过；1 有用例不符合预期
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, '..');
const SRC = path.join(WEB, 'lib', 'process', 'duplicate-steps.ts');
const OUT = path.join(WEB, '.verify-tmp');

// ---------- A. 编译 ----------
fs.rmSync(OUT, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [
    path.join(WEB, 'node_modules', 'typescript', 'bin', 'tsc'),
    SRC,
    '--outDir',
    OUT,
    '--module',
    'esnext',
    '--target',
    'es2022',
    '--moduleResolution',
    'bundler',
    '--skipLibCheck',
  ],
  { stdio: 'inherit' }
);
const { analyzeDuplicateSteps } = await import(pathToFileURL(path.join(OUT, 'duplicate-steps.js')).href);

// ---------- B. 固定用例 ----------
const STD = [
  ['05', '下料', '带锯切断'],
  ['10', '热处理（外协）', '调质 HB220-250'],
  ['15', '粗车外圆', ''],
  ['20', '精车外圆', ''],
  ['25', '车端面', ''],
  ['30', '镗内孔', ''],
  ['35', '钻孔', ''],
  ['40', '去毛刺', ''],
  ['45', '表面处理', '发黑'],
  ['50', '终检', ''],
].map(([step_no, step_name, step_content]) => ({ step_no, step_name, step_content }));

const cases = [
  {
    name: '标准 10 道法兰盘',
    steps: STD,
    want: { blocks: 0, warns: 0 },
  },
  {
    name: '40Cr：热处理两次、内容不同（应 WARN）',
    steps: [
      ...STD.slice(0, 6),
      { step_no: '35', step_name: '车台阶/槽', step_content: '' },
      { step_no: '40', step_name: '钻孔', step_content: '' },
      { step_no: '45', step_name: '去毛刺', step_content: '' },
      { step_no: '50', step_name: '热处理（外协）', step_content: '去应力 560℃×2h' },
      { step_no: '55', step_name: '表面处理', step_content: '发黑' },
      { step_no: '60', step_name: '终检', step_content: '' },
    ],
    want: { blocks: 0, warns: 1 },
  },
  {
    name: '工序号重复（应 BLOCK）',
    steps: [...STD, { step_no: '20', step_name: '磨端面', step_content: '' }],
    want: { blocks: 1, warns: 0 },
  },
  {
    name: '同名同内容重排（应 BLOCK）',
    steps: [...STD, { step_no: '55', step_name: '终检', step_content: '' }],
    want: { blocks: 1, warns: 0 },
  },
  {
    name: '带括号与空格也不该被当成两个名字（应 BLOCK）',
    steps: [
      { step_no: '10', step_name: '热处理', step_content: '' },
      { step_no: '20', step_name: '热处理 （外协）', step_content: '' },
    ],
    want: { blocks: 1, warns: 0 },
  },
  {
    name: '空卡（应 SKIP 级，不报错）',
    steps: [],
    want: { blocks: 0, warns: 0 },
  },
];

let bad = 0;
for (const c of cases) {
  const got = analyzeDuplicateSteps(c.steps);
  const pass = got.blocks.length === c.want.blocks && got.warns.length === c.want.warns;
  if (!pass) bad++;
  console.log(`${pass ? 'OK  ' : '偏差'} ${c.name} → block ${got.blocks.length} / warn ${got.warns.length}`);
  if (!pass) console.log(`      实际：${JSON.stringify(got)}`);
}

// ---------- C. 生产库现状（可选） ----------
if (process.argv.includes('--prod')) {
  const envFile = path.join(WEB, '.env.local');
  const env = {};
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const get = async (p) => {
    const res = await fetch(`${url}/rest/v1/${p}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' },
    });
    if (!res.ok) throw new Error(`${p} → ${res.status}`);
    return res.json();
  };

  const cards = await get('process_cards?select=id,card_no&limit=1000');
  const steps = await get('process_steps?select=card_id,step_no,step_name,step_content&limit=2000');
  const byCard = new Map();
  for (const s of steps) byCard.set(s.card_id, [...(byCard.get(s.card_id) ?? []), s]);

  let blocked = 0;
  let warned = 0;
  const blockedList = [];
  const warnedList = [];
  for (const c of cards) {
    const rep = analyzeDuplicateSteps(byCard.get(c.id) ?? []);
    if (rep.blocks.length) {
      blocked++;
      blockedList.push(c.card_no);
    } else if (rep.warns.length) {
      warned++;
      warnedList.push(c.card_no);
    }
  }
  console.log(`\n生产库 ${cards.length} 张卡：R20 会 BLOCK ${blocked} 张、WARN ${warned} 张`);
  if (blockedList.length) console.log(`  BLOCK：${blockedList.join(',')}`);
  if (warnedList.length) console.log(`  WARN ：${warnedList.join(',')}`);
  console.log('  注：R20 在生成/复核时生效，已存在的 rule_check 不会自动重算。');
}

if (bad > 0) {
  console.error(`\n失败：${bad} 组用例不符合预期。`);
  process.exit(1);
}
console.log('\n全部通过：R20 能拦同号重排与同名同内容，只对同名不同内容给警告。');
