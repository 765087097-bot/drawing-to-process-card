const ids = process.argv.slice(2);
for (const id of ids) {
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:3000/api/drawings/${id}/parse`, { method: 'POST' });
  const text = await r.text();
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    console.log(id, r.status, text.slice(0, 300));
    continue;
  }
  console.log(`\n${id}  HTTP ${r.status}  ${Date.now() - t0} ms`);
  if (!j.ok) {
    console.log('  失败：', j.message);
    continue;
  }
  console.log(
    `  字段 ${j.fieldCount} 条 | auto ${j.byRoute.auto} / yellow ${j.byRoute.yellow} / manual ${j.byRoute.manual}` +
      ` | 平均置信度 ${j.avgConfidence} | ${j.engine} | ${j.pageCount} 页${j.truncated ? '（截断）' : ''}`
  );
  if (j.missingKeyFields?.length) console.log('  缺失关键字段：', j.missingKeyFields.join('、'));
  for (const x of j.lowConfidence ?? []) console.log(`  低置信：${x.label} = ${x.value} (${x.confidence})`);
  if (j.issues?.length) console.log('  规则拦截：', j.issues.join(' | '));
  if (j.unknownKeys?.length) console.log('  未知键：', j.unknownKeys.join('、'));
}
