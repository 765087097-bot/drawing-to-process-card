/**
 * 执行待办 SQL 补丁（009 + 010）到指定库。
 *
 * 为什么要单独有脚本：SQL Editor 只能人工粘贴，两台库要跑两遍还容易漏；
 * 而 service_role key 只能操作数据、不能跑 DDL。这里用数据库连接串直连，
 * 事务包住整个文件，出错整体回滚。
 *
 * 用法（连接串不写进命令行历史，优先读文件）：
 *   node scripts/apply-sql.mjs --file ..\db\apply_009_010.sql --url-file .db-url.txt
 *   node scripts/apply-sql.mjs --file ..\db\apply_009_010.sql --url "postgresql://..."
 *
 * 连接串从哪来：Supabase 控制台 → 项目 → 右上 Connect → 选 "Session pooler" 或
 * "Direct connection"，复制 URI（里面带数据库密码）。
 */

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : null;
};

const sqlFile = getArg('--file') ?? path.join('..', 'db', 'apply_009_010.sql');
const urlFile = getArg('--url-file') ?? '.db-url.txt';
let url = getArg('--url');

if (!url && existsSync(urlFile)) url = readFileSync(urlFile, 'utf8').trim();
if (!url) {
  console.error(`没有连接串：用 --url 传入，或写在 ${urlFile} 里`);
  process.exit(1);
}

const sqlPath = path.isAbsolute(sqlFile) ? sqlFile : path.resolve(process.cwd(), sqlFile);
if (!existsSync(sqlPath)) {
  console.error(`找不到 SQL 文件：${sqlPath}`);
  process.exit(1);
}
const sql = readFileSync(sqlPath, 'utf8');

// 只打印主机与库名，不打印密码
let label = '(无法解析)';
try {
  const u = new URL(url);
  label = `${u.hostname}:${u.port || 5432}${u.pathname}`;
} catch {
  /* keep */
}
console.log(`目标：${label}`);
console.log(`脚本：${sqlPath}（${sql.length} 字符）`);

const client = new pg.Client({
  connectionString: url,
  ssl: url.includes('supabase') ? { rejectUnauthorized: false } : undefined,
  connectionTimeoutMillis: 20000,
  statement_timeout: 60000,
});

try {
  await client.connect();
  const r = await client.query(sql);
  const last = Array.isArray(r) ? r[r.length - 1] : r;
  console.log('OK：执行完成', last?.command ? `(${last.command}, rowCount=${last.rowCount})` : '');

  // 自检：表在不在、函数在不在、service_role 有没有执行权
  const chk = await client.query(`
    select
      to_regclass('public.param_requests') is not null as has_table,
      exists(
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'replace_drawing_fields'
      ) as has_fn
  `);
  console.log('自检：', chk.rows[0]);

  const grant = await client.query(`
    select has_function_privilege('service_role', 'public.replace_drawing_fields(uuid, jsonb)', 'execute') as svc_can_exec
  `);
  console.log('service_role 可执行：', grant.rows[0].svc_can_exec);
} catch (e) {
  console.error('FAILED：', e.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
