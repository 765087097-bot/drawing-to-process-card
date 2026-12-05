import fs from "node:fs";
const m = await import("./out/doubao-extract.js");
let bad = 0;
for (const n of ["FLG-001_v1","FLG-103_v3","DWG-0001_p1"]) {
  const j = JSON.parse(fs.readFileSync(`.probe/bbox-${n}.json`,"utf8"));
  const p = m.parseDoubaoJson(j.raw);
  const topDims = Array.isArray(JSON.parse(j.raw).dimensions) ? JSON.parse(j.raw).dimensions.length : -1;
  console.log(`${n}: 顶层 dimensions=${topDims} → 解析后 dims=${p.dimensions.length} fields=${Object.keys(p.fields).length}`);
  if (p.dimensions.length === 0) bad++;
}
console.log(bad === 0 ? "PASS 三张都能解出尺寸" : `FAIL ${bad} 张仍为 0 尺寸`);
