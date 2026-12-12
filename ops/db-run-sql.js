/**
 * 数据库 DDL/DML 执行器（直连 Supabase，不依赖 psql）。
 *
 * 为什么需要：这台机器没有 psql，.env 里只有新式 sb_secret_ 短 key，没有数据库密码，
 * 所以 DDL 以前只能去 Dashboard 的 SQL Editor 里手粘。开发库的密码是有的
 * （web/.env.development.local → DB_PASSWORD），可以直接连；生产库密码需要另给。
 *
 * 用法：
 *   node ops/db-run-sql.js --db dev  --file db/012_selfcraft_fieldhash.sql
 *   node ops/db-run-sql.js --db prod --file db/012_selfcraft_fieldhash.sql --password <生产库密码>
 *   node ops/db-run-sql.js --db dev  --sql "select count(*) from process_cards"
 *
 * 前置：npm --prefix ops install   （装 pg）
 */
const fs = require('node:fs');
const path = require('node:path');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function readEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0) env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return env;
}

let Client;
try {
  ({ Client } = require('pg'));
} catch {
  console.error('没装 pg。先跑：npm --prefix ops install');
  process.exit(1);
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const which = arg('db', 'dev');
  const file = arg('file');
  const inline = arg('sql');
  const password = arg('password') || process.env.DB_PASSWORD;

  if (!file && !inline) {
    console.error('要么 --file <sql 路径>，要么 --sql "<语句>"');
    process.exit(1);
  }

  // dev  → .env.test.local（kkjc… 带 DB_PASSWORD）优先，其次 .env.development.local
  // prod → .env.local（ijx…，无 DB 密码，需 --password）
  const candidates = which === 'prod'
    ? ['web/.env.local']
    : ['web/.env.test.local', 'web/.env.development.local'];
  const env = {};
  for (const f of candidates) Object.assign(env, readEnv(path.join(root, f)));
  const ref = String(env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/^https:\/\//, '').split('.')[0];
  const pass = password || env.DB_PASSWORD;
  if (!ref) throw new Error(`${candidates.join(' / ')} 里没有 NEXT_PUBLIC_SUPABASE_URL`);
  if (!pass) throw new Error('没有数据库密码：用 --password 传，或在对应 env 文件里写 DB_PASSWORD');

  const sql = inline ?? fs.readFileSync(path.resolve(root, file), 'utf8');
  const c = new Client({
    host: `db.${ref}.supabase.co`,
    port: 5432,
    user: 'postgres',
    password: pass,
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });
  c.on('notice', (n) => console.log('[NOTICE]', n.message));

  console.log(`[db] ${which} = ${ref}`);
  await c.connect();
  try {
    const res = await c.query(sql);
    const list = Array.isArray(res) ? res : [res];
    list.forEach((r, i) => {
      if (r.rows && r.rows.length) console.log(`[RESULT#${i}]`, JSON.stringify(r.rows));
      if (r.command) console.log(`[CMD#${i}]`, r.command, r.rowCount ?? '');
    });
    console.log('DONE');
  } catch (e) {
    console.error('[ERROR]', e.message);
    if (e.position) {
      const pos = Number(e.position);
      console.error('[CONTEXT]', String(sql).slice(Math.max(0, pos - 160), pos + 160).replace(/\n/g, ' '));
    }
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
