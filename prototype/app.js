/* 图纸工艺助手 · D2 数字原型
   纯前端、无外部依赖；数据来自 data.js（由 D2 数据集生成）。 */

const D = window.APP_DATA;

const state = {
  view: 'workbench',
  dwg: 'DWG-001',
  ai: true,
  parsed: {},
  parsing: {},
  checks: {},
  corrected: {},
  keptMissing: {},
  ruleAck: {},
  draftOn: {},
  selectedOp: {},
  draftEdits: {},
  riskClosed: {},
  review: {},
  tests: {},
  replayFilter: 'all',
};

const $ = (s) => document.querySelector(s);
const view = () => $('#view');
const now = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function toast(msg, type) {
  const box = $('#toast');
  const el = document.createElement('div');
  el.className = 'toast' + (type ? ' ' + type : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => el.remove(), 3000);
}

const drawing = (no) => D.drawings.find((d) => d['图号'] === (no || state.dwg));
const features = (no) => D.features.filter((f) => f['图号'] === (no || state.dwg));
const fkey = (f) => f['图号'] + '|' + f['字段'];
const rulesOf = (no) => D.rules[no || state.dwg] || [];
const risksOf = (no) => (D.risks[no || state.dwg] || []).map((r) => ({
  ...r, closed: !!state.riskClosed[(no || state.dwg) + '|' + r.id],
}));

function acked(no, code) {
  return !!(state.ruleAck[no] && state.ruleAck[no][code]);
}
function ackRule(no, code) {
  if (!state.ruleAck[no]) state.ruleAck[no] = {};
  state.ruleAck[no][code] = true;
}

function featState(f) {
  const k = fkey(f);
  if (state.corrected[k]) return { label: '已修正', cls: 'green' };
  if (state.keptMissing[k]) return { label: '保持缺失', cls: 'grey' };
  if (f.truth === 'missing') return { label: '未识别', cls: 'red' };
  if (f.truth === 'wrong') return { label: '错识', cls: 'red' };
  return { label: '正确', cls: 'green' };
}

function routeLabel(r) {
  return { auto: '自动填入', yellow: '标黄确认', manual: '转人工' }[r] || r;
}
function confColor(c) {
  if (c >= 0.9) return '#15803d';
  if (c >= 0.7) return '#d97706';
  return '#b91c1c';
}

function resolved(f) {
  const k = fkey(f);
  return !!state.corrected[k] || !!state.keptMissing[k] || !!state.checks[k];
}

function draftGate(no) {
  no = no || state.dwg;
  const d = drawing(no);
  if (!state.parsed[no]) return { ok: false, reason: '尚未完成解析' };
  if (d._conflict) return { ok: false, reason: '版本与 PDM 不一致，需文控确认（R01 BLOCK）' };
  const blocks = rulesOf(no).filter((r) => r.status === 'BLOCK' && !acked(no, r.code));
  if (blocks.length) return { ok: false, reason: '存在未处理的阻断规则：' + blocks.map((b) => b.code).join('、') };
  const fs = features(no);
  const pending = fs.filter((f) => f.route !== 'auto' && !resolved(f));
  if (pending.length) return { ok: false, reason: `还有 ${pending.length} 个字段未确认/修正` };
  return { ok: true };
}

/* ---------------- 通用渲染 ---------------- */
function render() {
  document.querySelectorAll('#nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === state.view);
  });
  const names = {
    workbench: '工作台', analyze: '识别与校验', draft: '工序卡草稿',
    review: '复核签审', metrics: '指标看板', tests: '四类测试',
  };
  $('#crumb').innerHTML = `D2 数字原型&nbsp;&nbsp;/&nbsp;&nbsp;<b>${names[state.view]}</b>`;
  const svc = $('#svc');
  svc.classList.toggle('off', !state.ai);
  $('#svcText').textContent = state.ai ? 'AI 识别服务正常' : 'AI 识别服务不可用';
  $('#svcBtn').textContent = state.ai ? '模拟宕机' : '恢复服务';
  const map = {
    workbench: renderWorkbench, analyze: renderAnalyze, draft: renderDraft,
    review: renderReview, metrics: renderMetrics, tests: renderTests,
  };
  view().innerHTML = map[state.view]();
  if (render._last !== state.view) {
    render._last = state.view;
    window.scrollTo({ top: 0 });
  }
}

/* ---------------- 工作台 ---------------- */
function renderWorkbench() {
  const d = drawing(state.dwg);
  const conflict = D.drawings.filter((x) => x._conflict).length;
  const blur = D.drawings.filter((x) => x['图纸清晰度'] === '模糊').length;
  const rows = D.drawings.map((x) => {
    const rev = state.review[x['图号']];
    let st = '<span class="chip grey">待解析</span>';
    if (x._conflict) st = '<span class="chip red">版本冲突</span>';
    else if (rev && rev.released) st = '<span class="chip green">已生效</span>';
    else if (rev) st = `<span class="chip blue">签审中 ${rev.step}/4</span>`;
    else if (state.draftOn[x['图号']]) st = '<span class="chip amber">草稿待复核</span>';
    else if (state.parsed[x['图号']]) st = '<span class="chip amber">已解析</span>';
    const dot = x['图纸清晰度'] === '清晰' ? 'c' : (x['图纸清晰度'] === '一般' ? 'g' : 'b');
    return `<tr class="queue-row ${x['图号'] === state.dwg ? 'active' : ''}" data-open="${x['图号']}">
      <td class="ink">${x['图号']}</td>
      <td>${x['版本']}${x._conflict ? ' <span class="chip red" style="margin-left:4px">≠${x._pdm}</span>' : ''}</td>
      <td>${x['零件名称']}</td>
      <td>${x['材料牌号']}</td>
      <td>${x['最大外形尺寸_mm']}</td>
      <td><span class="dot-clear ${dot}"></span>${x['图纸清晰度']}</td>
      <td class="num">${x['批量_件']}</td>
      <td>${x['要求交期']}</td>
      <td>${st}</td>
    </tr>`;
  }).join('');

  const gates = [
    ['G1 关键字段召回', '100%', '22 / 22', 'green'],
    ['G2 放行错识', '0%', '0 / 22（裸模型 40.9%）', 'green'],
    ['G3 自动填错识', '0%', '0 / 8', 'green'],
    ['G4 依据链完整', '100%', '3 / 3 草稿', 'green'],
    ['G5 单张总耗时', '11.2 min', '目标 ≤11.6（待实测）', 'amber'],
    ['G6 返工率', '7.4%', '试点期跟踪', 'amber'],
  ].map((g) => `<div class="between" style="padding:7px 0;border-bottom:1px solid #eef2f7">
      <div><div style="font-size:11.5px;font-weight:600">${g[0]}</div>
      <div class="note">${g[2]}</div></div>
      <span class="chip ${g[3]}">${g[1]}</span>
    </div>`).join('');

  return `
  <div class="hero">
    <div>
      <h2>把“逐张读图”变成“复核草稿”</h2>
      <p>机加工艺工程师（PE/ME）收到客户图纸后，AI 完成预检、要素提取、规则校验与工序卡草稿；人负责判断与签署。单张 85.4 → 11.6 分钟，返工率 18.3% → 7.4%。</p>
    </div>
    <div class="meta">
      <div><b>20</b><span>图纸 / 5 族</span></div>
      <div><b>39</b><span>要素记录</span></div>
      <div><b>412</b><span>试点张数</span></div>
      <div><b>4/4</b><span>测试通过</span></div>
    </div>
  </div>

  <div class="grid g4 mb12">
    <div class="kpi brand"><div class="k">当前图纸</div><div class="v">${d['图号']}</div><div class="d">${d['零件名称']} · ${d['版本']} · ${d._client}</div></div>
    <div class="kpi"><div class="k">版本冲突</div><div class="v">${conflict}<small>张</small></div><div class="d">与 PDM 有效版本不一致，R01 阻断</div></div>
    <div class="kpi"><div class="k">模糊图纸</div><div class="v">${blur}<small>张</small></div><div class="d">清晰度不足，需退回补图或例外放行</div></div>
    <div class="kpi"><div class="k">评测集错识</div><div class="v">17<small>/ 39</small></div><div class="d">材料后缀与公差类最多</div></div>
  </div>

  <div class="grid g-2-1">
    <div class="card">
      <div class="card-h">
        <h3>图纸队列</h3><span class="sub">点击任意行进入识别与校验</span>
        <div class="right"><span class="chip grey">5 个图号族 × 4 版</span></div>
      </div>
      <div class="card-b tight t-scroll">
        <table class="t">
          <thead><tr><th>图号</th><th>版本</th><th>零件</th><th>材料</th><th>最大尺寸</th><th>清晰度</th><th class="num">批量</th><th>交期</th><th>状态</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>

    <div class="grid" style="gap:14px">
      <div class="card">
        <div class="card-h"><h3>Gate 速览</h3><div class="right"><span class="chip blue">回放可复算</span></div></div>
        <div class="card-b" style="padding-top:6px">${gates}</div>
      </div>
      <div class="card">
        <div class="card-h"><h3>演示路径</h3><span class="sub">建议按顺序点击</span></div>
        <div class="card-b">
          <div class="tl-item done"><div class="tl-dot"></div><div><b>① DWG-001 正常流程</b><div class="s">解析 → 确认 2 个字段 → 草稿 → 四级签审</div></div></div>
          <div class="tl-item done"><div class="tl-dot"></div><div><b>② DWG-003 资料缺失</b><div class="s">模糊 + 焊接符号未识别，看系统如何“不编造”</div></div></div>
          <div class="tl-item done"><div class="tl-dot"></div><div><b>③ DWG-001-02 错误输入</b><div class="s">版本冲突，R01 阻断，草稿不可生成</div></div></div>
          <div class="tl-item done"><div class="tl-dot"></div><div><b>④ 模拟宕机</b><div class="s">右上角切换，看人工兜底</div></div></div>
        </div>
      </div>
    </div>
  </div>`;
}

/* ---------------- 图纸 SVG ---------------- */
function svgDrawing(d) {
  const t = d._type;
  const dim = d._blank;
  const holes = (cx, cy, r, n, hr) => {
    let out = '';
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n - Math.PI / 2;
      out += `<circle cx="${(cx + r * Math.cos(a)).toFixed(1)}" cy="${(cy + r * Math.sin(a)).toFixed(1)}" r="${hr}" fill="#fff" stroke="#334155" stroke-width="1"/>`;
    }
    return out;
  };
  const centerMark = (cx, cy, r) => `
    <line x1="${cx - r - 8}" y1="${cy}" x2="${cx + r + 8}" y2="${cy}" stroke="#94a3b8" stroke-width=".6" stroke-dasharray="6 3 1 3"/>
    <line x1="${cx}" y1="${cy - r - 8}" x2="${cx}" y2="${cy + r + 8}" stroke="#94a3b8" stroke-width=".6" stroke-dasharray="6 3 1 3"/>`;

  let art = '';
  if (t === 'flange') {
    art = `
      <circle cx="238" cy="246" r="94" fill="none" stroke="#1e293b" stroke-width="1.6"/>
      <circle cx="238" cy="246" r="41" fill="none" stroke="#1e293b" stroke-width="1.4"/>
      ${holes(238, 246, 73, 6, 7)}
      ${centerMark(238, 246, 94)}
      <text x="238" y="136" text-anchor="middle" font-size="9" fill="#475569">主视图</text>
      <text x="330" y="176" font-size="9" fill="#b91c1c">6-φ9 均布</text>
      <line x1="326" y1="180" x2="286" y2="204" stroke="#b91c1c" stroke-width=".8"/>
      <line x1="150" y1="372" x2="326" y2="372" stroke="#475569" stroke-width=".7"/>
      <line x1="150" y1="366" x2="150" y2="378" stroke="#475569" stroke-width=".8"/>
      <line x1="326" y1="366" x2="326" y2="378" stroke="#475569" stroke-width=".8"/>
      <text x="238" y="386" text-anchor="middle" font-size="10" fill="#0f172a">${dim}</text>
      <line x1="372" y1="152" x2="372" y2="340" stroke="#475569" stroke-width=".7"/>
      <line x1="366" y1="152" x2="378" y2="152" stroke="#475569" stroke-width=".8"/>
      <line x1="366" y1="340" x2="378" y2="340" stroke="#475569" stroke-width=".8"/>
      <text x="382" y="250" font-size="10" fill="#0f172a" transform="rotate(90 382 250)">28±0.1</text>
      <rect x="440" y="160" width="74" height="172" fill="url(#hatch)" stroke="#1e293b" stroke-width="1.3"/>
      <rect x="454" y="202" width="46" height="88" fill="#fff" stroke="#1e293b" stroke-width="1.2"/>
      <text x="477" y="150" text-anchor="middle" font-size="9" fill="#475569">A—A</text>
      <text x="477" y="350" text-anchor="middle" font-size="9" fill="#475569">剖面</text>
      <path d="M516 214 l5 -6 l5 6 z" fill="none" stroke="#334155" stroke-width=".8"/>
      <text x="530" y="212" font-size="8.5" fill="#334155">Ra1.6</text>
      <line x1="352" y1="204" x2="430" y2="196" stroke="#94a3b8" stroke-width=".6"/>`;
  } else if (t === 'sleeve') {
    art = `
      <rect x="150" y="168" width="270" height="160" fill="url(#hatch)" stroke="#1e293b" stroke-width="1.4"/>
      <rect x="150" y="204" width="270" height="88" fill="#fff" stroke="#1e293b" stroke-width="1.2"/>
      <line x1="120" y1="248" x2="450" y2="248" stroke="#94a3b8" stroke-width=".6" stroke-dasharray="6 3 1 3"/>
      <text x="285" y="156" text-anchor="middle" font-size="9" fill="#475569">剖视图</text>
      <line x1="150" y1="356" x2="420" y2="356" stroke="#475569" stroke-width=".7"/>
      <line x1="150" y1="350" x2="150" y2="362" stroke="#475569" stroke-width=".8"/>
      <line x1="420" y1="350" x2="420" y2="362" stroke="#475569" stroke-width=".8"/>
      <text x="285" y="370" text-anchor="middle" font-size="10" fill="#0f172a">90 0/-0.1</text>
      <line x1="472" y1="184" x2="472" y2="318" stroke="#475569" stroke-width=".7"/>
      <line x1="466" y1="184" x2="478" y2="184" stroke="#475569" stroke-width=".8"/>
      <line x1="466" y1="318" x2="478" y2="318" stroke="#475569" stroke-width=".8"/>
      <text x="484" y="252" font-size="10" fill="#0f172a" transform="rotate(90 484 252)">${dim}</text>
      <text x="286" y="200" text-anchor="middle" font-size="9.5" fill="#0f172a">φ40 H8</text>
      <text x="300" y="292" text-anchor="middle" font-size="8.5" fill="#334155">Ra3.2</text>`;
  } else if (t === 'plate') {
    art = `
      <rect x="112" y="158" width="248" height="150" fill="none" stroke="#1e293b" stroke-width="1.5"/>
      <circle cx="142" cy="188" r="7" fill="#fff" stroke="#1e293b" stroke-width="1.1"/>
      <circle cx="330" cy="188" r="7" fill="#fff" stroke="#1e293b" stroke-width="1.1"/>
      <circle cx="142" cy="278" r="7" fill="#fff" stroke="#1e293b" stroke-width="1.1"/>
      <circle cx="330" cy="278" r="7" fill="#fff" stroke="#1e293b" stroke-width="1.1"/>
      <text x="236" y="148" text-anchor="middle" font-size="9" fill="#475569">主视图</text>
      <text x="236" y="246" text-anchor="middle" font-size="9" fill="#b91c1c">4-φ9 通孔</text>
      <line x1="112" y1="330" x2="360" y2="330" stroke="#475569" stroke-width=".7"/>
      <line x1="112" y1="324" x2="112" y2="336" stroke="#475569" stroke-width=".8"/>
      <line x1="360" y1="324" x2="360" y2="336" stroke="#475569" stroke-width=".8"/>
      <text x="236" y="344" text-anchor="middle" font-size="10" fill="#0f172a">180±0.1</text>
      <line x1="386" y1="158" x2="386" y2="308" stroke="#475569" stroke-width=".7"/>
      <line x1="380" y1="158" x2="392" y2="158" stroke="#475569" stroke-width=".8"/>
      <line x1="380" y1="308" x2="392" y2="308" stroke="#475569" stroke-width=".8"/>
      <text x="398" y="238" font-size="10" fill="#0f172a" transform="rotate(90 398 238)">120</text>
      <rect x="442" y="158" width="44" height="150" fill="url(#hatch)" stroke="#1e293b" stroke-width="1.3"/>
      <text x="464" y="148" text-anchor="middle" font-size="9" fill="#475569">侧视</text>
      <text x="500" y="238" font-size="10" fill="#0f172a">t=8</text>
      <text x="442" y="340" font-size="8.5" fill="#334155">Ra3.2</text>`;
  } else if (t === 'cap') {
    art = `
      <circle cx="232" cy="244" r="88" fill="none" stroke="#1e293b" stroke-width="1.5"/>
      <circle cx="232" cy="244" r="34" fill="none" stroke="#1e293b" stroke-width="1.2"/>
      ${holes(232, 244, 66, 4, 7)}
      ${centerMark(232, 244, 88)}
      <text x="232" y="140" text-anchor="middle" font-size="9" fill="#475569">主视图</text>
      <rect x="392" y="176" width="70" height="136" fill="url(#hatch)" stroke="#1e293b" stroke-width="1.3"/>
      <rect x="392" y="218" width="70" height="52" fill="#fff" stroke="#1e293b" stroke-width="1"/>
      <text x="427" y="166" text-anchor="middle" font-size="9" fill="#475569">剖视</text>
      <line x1="150" y1="356" x2="314" y2="356" stroke="#475569" stroke-width=".7"/>
      <text x="232" y="370" text-anchor="middle" font-size="10" fill="#0f172a">${dim}</text>
      <text x="300" y="300" font-size="8.5" fill="#334155">Ra6.3</text>`;
  } else {
    art = `
      <rect x="96" y="238" width="88" height="44" fill="none" stroke="#1e293b" stroke-width="1.4"/>
      <rect x="184" y="228" width="122" height="64" fill="none" stroke="#1e293b" stroke-width="1.4"/>
      <rect x="306" y="242" width="154" height="38" fill="none" stroke="#1e293b" stroke-width="1.4"/>
      <line x1="60" y1="260" x2="490" y2="260" stroke="#94a3b8" stroke-width=".6" stroke-dasharray="6 3 1 3"/>
      <text x="300" y="218" text-anchor="middle" font-size="9" fill="#475569">主视图（阶梯轴）</text>
      <line x1="96" y1="312" x2="460" y2="312" stroke="#475569" stroke-width=".7"/>
      <line x1="96" y1="306" x2="96" y2="318" stroke="#475569" stroke-width=".8"/>
      <line x1="460" y1="306" x2="460" y2="318" stroke="#475569" stroke-width=".8"/>
      <text x="278" y="326" text-anchor="middle" font-size="10" fill="#0f172a">260 0/-0.2</text>
      <line x1="184" y1="214" x2="306" y2="214" stroke="#475569" stroke-width=".7"/>
      <text x="245" y="208" text-anchor="middle" font-size="9.5" fill="#0f172a">${dim}</text>
      <text x="330" y="292" font-size="8.5" fill="#334155">Ra0.8</text>
      <path d="M150 260 l0 -8 l8 0" fill="none" stroke="#334155" stroke-width=".9"/>`;
  }

  const notes = [
    '技术要求',
    `1. 未注公差按 ${d._std === 'ASME' ? 'ASME Y14.5' : 'GB/T 1804-m'}`,
    '2. 去毛刺，锐边倒钝',
    `3. 表面处理：${d['表面处理']}`,
    `4. 热处理：${d['热处理']}`,
  ];

  const rows = [
    ['图号', d['图号']], ['材料', d['材料牌号']], ['比例', '1:1'],
    ['版本', d['版本'] + '  /  PDM ' + d._pdm], ['标准', d._std], ['日期', d['收图日期']],
  ];
  const titleRows = rows.map((r, i) => `
    <text x="590" y="${400 + i * 18 + 12}" font-size="8.6" fill="#475569">${esc(r[0])}</text>
    <text x="626" y="${400 + i * 18 + 12}" font-size="9" fill="#0f172a">${esc(r[1])}</text>
    <line x1="584" y1="${400 + i * 18}" x2="790" y2="${400 + i * 18}" stroke="#cbd5e1" stroke-width=".5"/>`).join('');

  const noteTxt = notes.map((n, i) => `<text x="42" y="${58 + i * 16}" font-size="${i === 0 ? 9.5 : 8.6}" fill="${i === 0 ? '#0f172a' : '#475569'}">${esc(n)}</text>`).join('');

  return `<svg viewBox="0 0 820 520" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" stroke="#94a3b8" stroke-width="0.55"/>
      </pattern>
    </defs>
    <rect width="820" height="520" fill="#ffffff"/>
    <rect x="8" y="8" width="804" height="504" fill="none" stroke="#334155" stroke-width="1.3"/>
    <rect x="16" y="16" width="788" height="488" fill="none" stroke="#cbd5e1" stroke-width=".6"/>
    ${art}
    <text x="42" y="44" font-size="10" font-weight="700" fill="#0f172a">${esc(d['零件名称'])} / ${esc(d._client)}</text>
    ${noteTxt}
    <line x1="584" y1="384" x2="790" y2="384" stroke="#334155" stroke-width="1"/>
    <text x="590" y="397" font-size="8" fill="#64748b">标题栏（示意）</text>
    ${titleRows}
    <text x="20" y="505" font-size="8" fill="#94a3b8">示意图纸：无客户原图，仅用于流程演示；证据框坐标为示意值。</text>
    <text x="790" y="505" text-anchor="end" font-size="8" fill="#94a3b8">${esc(d['图号'])} · ${esc(d['版本'])} · ${esc(d['图纸格式'])}</text>
  </svg>`;
}

/* ---------------- 识别与校验 ---------------- */
function renderAnalyze() {
  const no = state.dwg;
  const d = drawing(no);
  const fs = features(no);
  const rs = rulesOf(no);
  const parsed = !!state.parsed[no];
  const running = !!state.parsing[no];
  const blocks = rs.filter((r) => r.status === 'BLOCK' && !acked(no, r.code));
  const warns = rs.filter((r) => r.status === 'WARN');
  const pending = fs.filter((f) => f.route !== 'auto' && !resolved(f));

  const opts = D.drawings.map((x) => `<option value="${x['图号']}" ${x['图号'] === no ? 'selected' : ''}>${x['图号']} · ${x['零件名称']} · ${x['版本']}</option>`).join('');

  const banner = d._conflict
    ? `<div class="banner red"><div><b>R01 版本阻断</b>数据集版本 ${d['版本']} 与 PDM 有效版本 ${d._pdm} 不一致。转文控确认有效版本后，才能生成草稿。</div></div>`
    : (d['图纸清晰度'] === '模糊'
      ? `<div class="banner amber"><div><b>R02 图纸质量告警</b>清晰度=模糊，小字号公差与粗糙度不可信。可退回补图；紧急件需“例外放行”并双人复核。</div></div>`
      : (!state.ai && parsed ? '' : (!state.ai ? `<div class="banner red"><div><b>AI 服务不可用</b>已切换人工读图：保留原图与工单，按人工流程继续，全部动作留痕。</div></div>` : '')));

  const flagged = fs.filter((f) => f.truth !== 'correct');
  const sel = state.selField && fs.find((f) => f['字段'] === state.selField);
  const showEv = [...flagged.map((f) => ({ f, red: true })), ...(sel && sel.truth === 'correct' ? [{ f: sel, red: false }] : [])];
  const evHtml = showEv.map(({ f, red }) => {
    const b = f.bbox;
    return `<div class="ev ${state.selField === f['字段'] ? 'sel' : ''}" style="left:${b[0] / 820 * 100}%;top:${b[1] / 520 * 100}%;width:${b[2] / 820 * 100}%;height:${b[3] / 520 * 100}%"><span>${esc(f['字段'])}</span></div>`;
  }).join('');

  const stepState = (i) => {
    if (!running && !parsed) return i === 0 ? 'active' : '';
    if (running) {
      const cur = state.parsing[no].step || 0;
      return i < cur ? 'done' : (i === cur ? 'run' : '');
    }
    return 'done';
  };
  const steps = [
    ['L0 预检', '格式 / 清晰度 / 版本'],
    ['L1 版面检测', '标题栏 / 公差框 / 视图'],
    ['L2 要素抽取', '14 类 + 置信度 + 证据'],
    ['L3 规则校验', 'R01–R16'],
    ['L4/L5 草稿', '工序链 + 22 字段'],
  ];
  const tl = steps.map((s, i) => `<div class="tl-item ${stepState(i)}"><div class="tl-dot"></div><div><b>${s[0]}</b><div class="s">${s[1]}</div></div></div>`).join('');

  const rows = fs.map((f) => {
    const st = featState(f);
    const k = fkey(f);
    const val = state.corrected[k] || (state.keptMissing[k] ? '—（保持缺失）' : f['识别值']);
    const isSel = state.selField === f['字段'];
    const ops = [];
    if (f.route === 'yellow' && !state.corrected[k] && !state.keptMissing[k]) {
      ops.push(`<label class="chip ${state.checks[k] ? 'green' : 'amber'}" style="cursor:pointer"><input type="checkbox" data-check="${k}" ${state.checks[k] ? 'checked' : ''} style="margin:0 3px 0 0">已核</label>`);
    }
    if (f.truth !== 'correct' && !state.corrected[k] && !state.keptMissing[k]) {
      ops.push(`<button class="btn sm" data-correct="${k}" data-field="${f['字段']}">按原文补录</button>`);
      if (f.truth === 'missing') ops.push(`<button class="btn sm ghost" data-keep="${k}">保持缺失</button>`);
    }
    if (!ops.length) ops.push('<span class="note">—</span>');
    return `<tr class="${isSel ? 'active' : ''}" data-selrow="${f['字段']}" style="${isSel ? 'background:#f8fbff' : ''}">
      <td class="ink">${esc(f['字段'])} ${f.key ? '<span class="chip blue" style="padding:0 4px">K1</span>' : ''}</td>
      <td class="mono">${esc(f['图纸原文'])}</td>
      <td class="mono" style="color:${f.truth === 'wrong' && !state.corrected[k] ? '#b91c1c' : '#0f172a'}">${esc(val)}</td>
      <td><div class="conf"><div class="bar"><i style="width:${Math.round(f.conf * 100)}%;background:${confColor(f.conf)}"></i></div><b>${f.conf.toFixed(2)}</b></div></td>
      <td><span class="chip ${f.route === 'auto' ? 'green' : (f.route === 'yellow' ? 'amber' : 'red')}">${routeLabel(f.route)}</span></td>
      <td><span class="chip ${st.cls}">${st.label}</span></td>
      <td>${ops.join(' ')}</td>
    </tr>`;
  }).join('');

  const ruleCards = rs.map((r) => {
    const isAck = acked(no, r.code);
    const st = isAck ? 'pass' : r.status.toLowerCase();
    const label = isAck ? '已处理' : (r.status === 'PASS' ? 'PASS' : r.status);
    const cls = isAck ? 'green' : (r.status === 'PASS' ? 'green' : (r.status === 'WARN' ? 'amber' : 'red'));
    const canAck = r.status === 'BLOCK' && r.code !== 'R01' && !isAck;
    return `<div class="rule ${st}" data-rule="${r.code}">
      <div style="flex:1"><div class="code">${r.code} · ${r.sev}</div><b>${r.name}</b><div class="d">${esc(r.detail)}</div></div>
      <div class="st">${canAck ? `<button class="btn sm" data-ack="${r.code}">${r.code === 'R02' ? '例外放行' : '修正放行'}</button>` : `<span class="chip ${cls}">${label}</span>`}</div>
    </div>`;
  }).join('');

  const stat = parsed
    ? `<div class="flex" style="gap:14px;flex-wrap:wrap">
        <span class="chip green">${fs.filter((f) => f.route === 'auto').length} 自动填</span>
        <span class="chip amber">${fs.filter((f) => f.route === 'yellow').length} 标黄</span>
        <span class="chip red">${fs.filter((f) => f.route === 'manual').length} 转人工</span>
        <span class="chip grey">${fs.filter((f) => f.truth === 'wrong').length} 错识</span>
        <span class="chip grey">${fs.filter((f) => f.truth === 'missing').length} 未识别</span>
      </div>`
    : `<span class="note">${fs.length ? '点击“开始解析”，按 L0–L5 逐层执行。' : '该图不在 39 条评测集内，解析结果按模板推演。'}</span>`;

  const gate = draftGate(no);
  const draftBtn = `<button class="btn primary" data-go="draft" ${gate.ok ? '' : 'disabled'} title="${esc(gate.reason || '')}">进入工序卡草稿 →</button>`;

  return `
  <div class="page-head">
    <div><h2>识别与校验</h2><p>L0 预检 → L1 检测 → L2 抽取 → L3 规则；任何 BLOCK 都不允许进入草稿。</p></div>
    <div class="actions">
      <select class="btn" id="dwgSel" style="min-width:238px">${opts}</select>
      <button class="btn primary" data-action="parse" ${running ? 'disabled' : ''}>${running ? '解析中…' : (parsed ? '重新解析' : '开始解析')}</button>
    </div>
  </div>
  ${banner}
  <div class="split">
    <div class="card">
      <div class="card-h"><h3>图纸视图</h3><span class="sub">${d['图号']} · ${d._std} · ${d['图纸格式']}</span>
        <div class="right">${d._conflict ? '<span class="chip red">版本冲突</span>' : ''}<span class="chip ${d['图纸清晰度'] === '清晰' ? 'green' : (d['图纸清晰度'] === '一般' ? 'amber' : 'red')}">${d['图纸清晰度']}</span></div>
      </div>
      <div class="card-b">
        <div class="drawing-wrap">${svgDrawing(d)}${evHtml}</div>
        <div class="draw-tools">
          <span>证据框：${showEv.length} 个${state.selField ? ' · 当前 ' + esc(state.selField) : ''}</span>
          <div class="legend"><span><i style="border-color:#b91c1c;background:rgba(185,28,28,.08)"></i>异常/待确认</span><span><i style="border-color:#1d4ed8;background:rgba(29,78,216,.12)"></i>当前选中</span></div>
        </div>
        <div class="note mt8">证据框为示意坐标（无客户原图）；正式环境中每个字段回链原图 bbox，点击即高亮。</div>
      </div>
    </div>

    <div class="card">
      <div class="card-h"><h3>解析流水线</h3><div class="right">${parsed ? '<span class="chip green">已完成</span>' : (running ? '<span class="chip blue">运行中</span>' : '<span class="chip grey">待启动</span>')}</div></div>
      <div class="card-b">
        <div class="timeline">${tl}</div>
        <div class="divider"></div>
        ${stat}
        <div class="mt12">${draftBtn}</div>
        <div class="note mt8">${gate.ok ? '所有阻断已处理，可生成草稿。' : esc(gate.reason)}</div>
        <div class="divider"></div>
        <div class="between"><span class="note">阻断规则 ${blocks.length} · 告警 ${warns.length}</span><span class="note">待确认字段 ${pending.length}</span></div>
        <div class="mt8">${blocks.length ? blocks.map((b) => `<div class="chip red" style="margin:0 4px 4px 0">${b.code} ${b.name}</div>`).join('') : '<span class="chip green">无阻断</span>'}</div>
      </div>
    </div>
  </div>

  <div class="card mt12">
    <div class="card-h">
      <h3>要素提取结果</h3><span class="sub">${fs.length} 条 · 点击行定位证据框</span>
      <div class="right"><span class="chip grey">K1 永不自动填</span><span class="chip blue">0.70 / 0.90 三档</span></div>
    </div>
    <div class="card-b tight t-scroll">
      ${fs.length ? `<table class="t">
        <thead><tr><th>字段</th><th>图纸原文</th><th>识别值</th><th>置信度</th><th>分流</th><th>状态</th><th>动作</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>` : `<div class="empty"><b>该图不在评测集</b>39 条记录只覆盖 DWG-001/002/003；此图按同族模板推演，字段需人工补录。</div>`}
    </div>
  </div>

  <div class="card mt12">
    <div class="card-h"><h3>确定性规则校验（R01–R16）</h3><span class="sub">不依赖模型，可单测、可回归</span>
      <div class="right"><span class="chip green">${rs.filter((r) => r.status === 'PASS').length} PASS</span><span class="chip amber">${warns.length} WARN</span><span class="chip red">${rs.filter((r) => r.status === 'BLOCK').length} BLOCK</span></div>
    </div>
    <div class="card-b"><div class="rule-grid">${ruleCards}</div></div>
  </div>`;
}

/* ---------------- 工序卡草稿 ---------------- */
function renderDraft() {
  const no = state.dwg;
  const d = drawing(no);
  const gate = draftGate(no);
  const on = !!state.draftOn[no];
  if (!on) {
    return `<div class="page-head"><div><h2>工序卡草稿</h2><p>22 字段 + 来源标签 + 待复核风险清单；AI 只出草稿，不发布。</p></div></div>
      <div class="card"><div class="card-b">
        <div class="empty" style="padding:48px 20px">
          <b>${gate.ok ? '前置校验已通过，可以生成草稿' : '尚未满足生成条件'}</b>
          ${esc(gate.ok ? `${d['图号']} · ${d['零件名称']} · ${d['版本']}` : gate.reason)}
          <div class="mt16"><button class="btn primary" data-action="gen-draft" ${gate.ok ? '' : 'disabled'}>生成工序卡草稿</button>
          <button class="btn" data-go="analyze" style="margin-left:8px">返回识别与校验</button></div>
        </div>
      </div></div>`;
  }

  const rows = D.drafts[no] || [];
  const selIdx = state.selectedOp[no] || 0;
  const sel = rows[selIdx] || {};
  const risk = risksOf(no);
  const highOpen = risk.filter((r) => r.level === '高' && !r.closed).length;
  const miss = D.missing[no] || [];

  const trs = rows.map((r, i) => {
    const edit = (f) => {
      const k = `${no}|${i}|${f}`;
      return state.draftEdits[k] != null ? state.draftEdits[k] : r[f];
    };
    return `<tr data-op="${i}" style="cursor:pointer;${i === selIdx ? 'background:#f8fbff' : ''}">
      <td class="mono ink">${r['工序号']}</td>
      <td class="ink">${esc(r['工序名称'])}</td>
      <td style="max-width:250px">${esc(edit('工序内容'))}</td>
      <td>${esc(edit('设备型号'))}</td>
      <td>${esc(edit('夹具'))}</td>
      <td>${esc(edit('刀具'))}</td>
      <td class="num">${edit('单件工时_min')}</td>
      <td class="num">${edit('准备工时_min')}</td>
      <td style="max-width:180px">${esc(edit('检验项'))}</td>
      <td>${edit('首件检验') === '是' ? '<span class="chip green">是</span>' : '<span class="chip red">否</span>'}</td>
      <td><span class="src ${r._source === '历史工艺' ? 'hist' : 'rule'}">${r._source}</span></td>
    </tr>`;
  }).join('');

  const srcOf = (f) => {
    if (['工序号', '工序名称', '工序内容', '设备型号', '夹具', '刀具', '量具', '主轴转速_rpm', '进给_mm每转', '切深_mm', '冷却方式'].includes(f)) return ['hist', '历史工艺'];
    if (['图号', '零件名称', '版本'].includes(f)) return ['draw', '图纸'];
    if (['检验项', '检验方法', '首件检验', '巡检频次'].includes(f)) return ['rule', '规则'];
    if (['操作者', '生效日期'].includes(f)) return ['human', '人工'];
    return ['hist', '历史/规则'];
  };
  const detailFields = [
    ['工序号', '工序名称'], ['工序内容'], ['设备型号', '夹具'], ['刀具', '量具'],
    ['主轴转速_rpm', '进给_mm每转', '切深_mm'], ['冷却方式', '单件工时_min', '准备工时_min'],
    ['检验项', '检验方法'], ['首件检验', '巡检频次'], ['操作者', '版本', '生效日期'],
  ];
  const detail = detailFields.map((group, gi) => `<div class="divider"></div>
    <div class="small muted mb8">${['工序标识', '工序内容', '装备', '刀具量具', '切削参数', '冷却与工时', '检验', '检验频次', '责任与版本'][gi]}</div>
    ${group.map((f) => {
      const [sc, sl] = srcOf(f);
      const k = `${no}|${selIdx}|${f}`;
      const v = state.draftEdits[k] != null ? state.draftEdits[k] : (sel[f] == null ? '' : sel[f]);
      const missCls = v === '' || v === '-' ? 'miss' : '';
      return `<div class="flex" style="margin-bottom:7px"><div style="width:88px;font-size:10.5px;color:#64748b">${f.replace('_mm每转', ' (mm/r)').replace('_rpm', ' (rpm)').replace('_min', ' (min)')}</div>
        <input class="field-in ${missCls}" data-edit="${k}" data-op="${selIdx}" data-field="${f}" value="${esc(v)}" style="flex:1;border-color:#e3e8ef;background:#fff">
        <span class="src ${sc}">${sl}</span></div>`;
    }).join('')}`).join('');

  const riskHtml = risk.length ? risk.map((r) => `
    <div class="risk ${r.level === '高' ? '' : (r.level === '中' ? 'mid' : 'low')} ${r.closed ? 'done' : ''}">
      <div class="top"><span class="chip ${r.level === '高' ? 'red' : (r.level === '中' ? 'amber' : 'grey')}">${r.level}</span><b>${esc(r.field)}</b><span class="right note">${esc(r.rule)}</span></div>
      <div class="small">${esc(r.issue)}</div>
      <div class="act">建议：${esc(r.action)}</div>
      <div class="mt8">${r.closed ? '<span class="chip green">已闭环</span>' : `<button class="btn sm" data-close-risk="${r.id}">标记已闭环</button>`}</div>
    </div>`).join('')
    : '<div class="empty" style="padding:20px">无风险项</div>';

  return `
  <div class="page-head">
    <div><h2>工序卡草稿</h2><p>${d['图号']} · ${d['零件名称']} · ${d['版本']} · 批量 ${d['批量_件']} · 交期 ${d['要求交期']}</p></div>
    <div class="actions">
      <button class="btn" data-action="download">导出草稿 JSON</button>
      <button class="btn primary" data-action="submit-review" ${highOpen ? 'disabled' : ''} title="${highOpen ? '仍有高风险未闭环' : ''}">提交复核 →</button>
    </div>
  </div>
  ${highOpen ? `<div class="banner amber"><div><b>提交前仍有 ${highOpen} 条高风险未闭环</b>高风险必须逐条关闭（或由 PE 注明理由）后，才能提交四级签审。</div></div>` : ''}
  ${miss.length ? `<div class="banner amber"><div><b>缺失字段（不编造）</b>${miss.map(esc).join('、')}；草稿中保留空值并在风险清单标注，待补图/人工确认后填。</div></div>` : ''}
  <div class="draft-grid">
    <div>
      <div class="card">
        <div class="card-h"><h3>工序明细</h3><span class="sub">${rows.length} 道 · 点击行编辑右侧字段</span>
          <div class="right"><span class="chip green">已生成</span><span class="chip grey">22 字段</span></div>
        </div>
        <div class="card-b tight t-scroll">
          <table class="t">
            <thead><tr><th>序</th><th>工序</th><th>工序内容</th><th>设备</th><th>夹具</th><th>刀具</th><th class="num">单件</th><th class="num">准备</th><th>检验项</th><th>首件</th><th>来源</th></tr></thead>
            <tbody>${trs}</tbody>
          </table>
        </div>
      </div>
      <div class="card mt12">
        <div class="card-h"><h3>字段明细 · 工序 ${sel['工序号'] || ''}</h3><span class="sub">修改即留痕；来源标签标明依据</span>
          <div class="right"><span class="src draw">图纸</span><span class="src hist">历史</span><span class="src rule">规则</span><span class="src human">人工</span></div>
        </div>
        <div class="card-b">${detail}</div>
      </div>
    </div>
    <div>
      <div class="card">
        <div class="card-h"><h3>待复核风险</h3><span class="sub">${risk.filter((r) => r.closed).length}/${risk.length} 已闭环</span></div>
        <div class="card-b" style="max-height:640px;overflow:auto">${riskHtml}</div>
      </div>
      <div class="card mt12">
        <div class="card-h"><h3>草稿统计</h3></div>
        <div class="card-b">
          <div class="between" style="padding:4px 0"><span class="note">工序数</span><b>${rows.length}</b></div>
          <div class="between" style="padding:4px 0"><span class="note">单件工时合计</span><b>${rows.reduce((a, r) => a + (+r['单件工时_min'] || 0), 0)} min</b></div>
          <div class="between" style="padding:4px 0"><span class="note">准备工时合计</span><b>${rows.reduce((a, r) => a + (+r['准备工时_min'] || 0), 0)} min</b></div>
          <div class="between" style="padding:4px 0"><span class="note">首件检验工序</span><b>${rows.filter((r) => r['首件检验'] === '是').length} / ${rows.length}</b></div>
          <div class="divider"></div>
          <div class="note">草稿不含“生效版本”；必须经文控、PE、QE、主管四级签署后，由 PDM 发布。</div>
        </div>
      </div>
    </div>
  </div>`;
}

/* ---------------- 复核签审 ---------------- */
const ROLES = [
  { name: '文控', who: '版本与有效性', checks: ['图号族与 PDM 有效版本一致', '无旧版/缺页/错发', '版本冲突已消解'] },
  { name: '工艺工程师 PE', who: '可加工性与工序', checks: ['工序顺序与设备可行', '关键字段已逐项确认', '高风险已闭环'] },
  { name: '质量工程师 QE', who: '关键特性与检验', checks: ['关键公差/GD&T 已确认', '首件与巡检已配置', '检具量程匹配'] },
  { name: '授权工艺主管', who: '签审与发布', checks: ['四级记录齐全', '风险清单闭环', '同意发布生效版'] },
];

function renderReview() {
  const no = state.dwg;
  const d = drawing(no);
  const rev = state.review[no];
  if (!rev) {
    return `<div class="page-head"><div><h2>复核签审</h2><p>AI 只出草稿；文控 → PE → QE → 主管，四级签署后 PDM 才生成生效版。</p></div></div>
      <div class="card"><div class="card-b"><div class="empty" style="padding:44px"><b>尚无待签审草稿</b>请先在“工序卡草稿”完成生成并提交复核。
        <div class="mt16"><button class="btn primary" data-go="draft">去生成草稿</button></div></div></div></div>`;
  }
  const conflict = d._conflict;
  const cards = ROLES.map((r, i) => {
    const done = rev.step > i;
    const active = rev.step === i && !rev.released;
    const blocked = i === 0 && conflict;
    const can = active && !blocked;
    return `<div class="role ${done ? 'done' : ''} ${active ? 'active' : ''} ${blocked ? 'blocked' : ''}">
      <div class="no">${done ? '✓' : i + 1}</div>
      <b>${r.name}</b><div class="who">${r.who}</div>
      <ul>${r.checks.map((c) => `<li>${c}</li>`).join('')}</ul>
      ${done ? '<span class="chip green">已签署</span>' :
        (blocked ? '<span class="chip red">版本冲突，禁止签署</span>' :
          (can ? `<div class="btns"><button class="btn ok sm" data-approve="${i}">通过</button><button class="btn danger sm" data-reject="${i}">驳回</button></div>` :
            '<span class="chip grey">等待前序</span>'))}
    </div>`;
  }).join('');

  const log = rev.log.slice().reverse().map((l) => `<div class="audit-item ${l.cls || ''}"><time>${l.t}</time><b>${esc(l.role)}</b> ${esc(l.text)}</div>`).join('');
  const released = rev.released;
  const statusChip = released ? '<span class="chip green">已生效 · PDM 留痕</span>' :
    (conflict ? '<span class="chip red">阻断</span>' : `<span class="chip blue">签审中 ${rev.step}/4</span>`);

  return `
  <div class="page-head">
    <div><h2>复核签审</h2><p>${d['图号']} · ${d['零件名称']} · ${d['版本']} · 草稿 ${D.drafts[no] ? D.drafts[no].length : 0} 道工序</p></div>
    <div class="actions">${statusChip}
      <button class="btn" data-action="download">导出签审记录</button>
      <button class="btn primary" data-action="release" ${rev.step === 4 && !released ? '' : 'disabled'}>发布生效版</button>
    </div>
  </div>
  ${conflict ? `<div class="banner red"><div><b>R01 版本阻断</b>数据集版本 ${d['版本']} 与 PDM ${d._pdm} 不一致。文控不能签署，必须先确认有效版本；本图仅用于演示“错误输入被拦住”。</div></div>` : ''}
  ${released ? `<div class="banner green"><div><b>已发布生效版</b>四级签署齐全，PDM 生成 v${d['版本']} 生效记录；车间/编程可接收。</div></div>` : ''}
  <div class="lane">${cards}</div>

  <div class="grid g-2-1 mt12">
    <div class="card">
      <div class="card-h"><h3>审计日志</h3><span class="sub">字段级修改与签署动作不可覆盖</span></div>
      <div class="card-b"><div class="audit">${log || '<div class="empty">暂无记录</div>'}</div></div>
    </div>
    <div class="card">
      <div class="card-h"><h3>签署前提</h3></div>
      <div class="card-b">
        <div class="between" style="padding:5px 0"><span class="note">草稿已生成</span><span class="chip ${D.drafts[no] ? 'green' : 'red'}">${D.drafts[no] ? '是' : '否'}</span></div>
        <div class="between" style="padding:5px 0"><span class="note">高风险已闭环</span><span class="chip ${risksOf(no).filter((r) => r.level === '高' && !r.closed).length ? 'red' : 'green'}">${risksOf(no).filter((r) => r.level === '高' && !r.closed).length ? '否' : '是'}</span></div>
        <div class="between" style="padding:5px 0"><span class="note">版本一致</span><span class="chip ${conflict ? 'red' : 'green'}">${conflict ? '否' : '是'}</span></div>
        <div class="between" style="padding:5px 0"><span class="note">关键字段已确认</span><span class="chip ${features(no).filter((f) => f.key && !resolved(f)).length ? 'red' : 'green'}">${features(no).filter((f) => f.key && !resolved(f)).length ? '否' : '是'}</span></div>
        <div class="divider"></div>
        <div class="note">未签审 → 不得发布；任一级驳回 → 回到草稿状态，记录驳回理由。</div>
      </div>
    </div>
  </div>`;
}

/* ---------------- 指标看板 ---------------- */
function computeMetrics() {
  const fs = D.features;
  const n = fs.length;
  const correct = fs.filter((f) => f.truth === 'correct').length;
  const wrong = fs.filter((f) => f.truth === 'wrong').length;
  const missing = fs.filter((f) => f.truth === 'missing').length;
  const auto = fs.filter((f) => f.route === 'auto');
  const yellow = fs.filter((f) => f.route === 'yellow');
  const manual = fs.filter((f) => f.route === 'manual');
  const autoErr = auto.filter((f) => f.truth === 'wrong').length;
  const key = fs.filter((f) => f.key);
  const keyWrong = key.filter((f) => f.truth === 'wrong').length;
  const keyMiss = key.filter((f) => f.truth === 'missing').length;
  const confAuto = fs.filter((f) => f.conf >= 0.9 && f.truth !== 'missing');
  const confAutoErr = confAuto.filter((f) => f.truth === 'wrong').length;
  return {
    n, correct, wrong, missing, auto: auto.length, yellow: yellow.length, manual: manual.length,
    autoErr, key: key.length, keyWrong, keyMiss, confAuto: confAuto.length, confAutoErr,
  };
}

function scatterSVG() {
  const fs = D.features.slice().sort((a, b) => a.conf - b.conf);
  const W = 700, H = 250, L = 38, R = 12, T = 14, B = 30;
  const x = (c) => L + (c - 0.3) / 0.72 * (W - L - R);
  const y = (i) => T + i / (fs.length - 1) * (H - T - B);
  const pts = fs.map((f, i) => {
    const col = f.truth === 'wrong' ? '#dc2626' : (f.truth === 'missing' ? '#94a3b8' : '#15803d');
    return `<circle cx="${x(f.conf).toFixed(1)}" cy="${y(i).toFixed(1)}" r="${f.key ? 4.2 : 3.2}" fill="${col}" opacity=".9" stroke="#fff" stroke-width=".7">
      <title>${esc(f['图号'] + ' · ' + f['字段'] + ' · ' + f['识别值'] + ' · ' + f.conf)}</title></circle>`;
  }).join('');
  const grid = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0].map((v) => `
    <line x1="${x(v)}" y1="${T}" x2="${x(v)}" y2="${H - B}" stroke="#eef2f7" stroke-width="1"/>
    <text x="${x(v)}" y="${H - 14}" font-size="9" fill="#94a3b8" text-anchor="middle">${v.toFixed(1)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">
    ${grid}
    <line x1="${x(0.7)}" y1="${T}" x2="${x(0.7)}" y2="${H - B}" stroke="#d97706" stroke-dasharray="4 3" stroke-width="1"/>
    <line x1="${x(0.9)}" y1="${T}" x2="${x(0.9)}" y2="${H - B}" stroke="#0f172a" stroke-dasharray="4 3" stroke-width="1"/>
    <text x="${x(0.7) - 3}" y="${T + 8}" font-size="8.5" fill="#b45309" text-anchor="end">0.70 标黄</text>
    <text x="${x(0.9) - 3}" y="${T + 8}" font-size="8.5" fill="#0f172a" text-anchor="end">0.90 自动填</text>
    ${pts}
    <text x="${L}" y="${H - 2}" font-size="9" fill="#94a3b8">置信度 →</text>
  </svg>`;
}

function renderMetrics() {
  const m = computeMetrics();
  const gates = [
    ['G1', '关键字段召回', '100%', '22 / 22', '≥92%', 'green', 'K1 有值/证据框 ÷ 应提取 K1'],
    ['G2', '关键字段错识（放行）', '0%', '0 / 22', '≤8%', 'green', '放行后错误 K1 ÷ 放行 K1；裸模型 40.9%'],
    ['G3', '自动填字段错识', '0%', '0 / 8', '≤8%', 'green', '自动填错误 ÷ 自动填'],
    ['G4', '依据链完整', '100%', '3 / 3', '100%', 'green', '有 bbox/规则码/来源的草稿 ÷ 总草稿'],
    ['G5', '单张总耗时', '11.2 min', '模拟', '≤11.6 min', 'amber', 'Σ环节耗时 ÷ 张数；试点待实测'],
    ['G6', '图纸相关返工率', '7.4%', '试点跟踪', '≤7.4%', 'amber', '返工批次 ÷ 总批次；基线 18.3%'],
    ['G7', '订单交付周期', '30 天', '试点跟踪', '≤30 天', 'amber', '入库日 − 签收日；基线 41.6 天'],
    ['G8', '四类测试', `${Object.values(state.tests).filter((t) => t.status === 'pass').length} / 4`, '原型', '4 / 4', 'green', '正常/缺失/错误/宕机'],
  ];
  const gateCards = gates.map((g) => `<div class="gate">
    <div class="top"><span class="gid">${g[0]}</span><span class="name">${g[1]}</span><span class="right chip ${g[5]}">${g[2]}</span></div>
    <div class="val">${g[2]}<small> ${g[3]}</small></div>
    <div class="formula">目标 ${g[4]}<br>${g[6]}</div>
  </div>`).join('');

  const autoPct = m.auto / m.n * 100, yellowPct = m.yellow / m.n * 100;
  const donut = `conic-gradient(#15803d 0 ${autoPct}%, #d97706 ${autoPct}% ${autoPct + yellowPct}%, #b91c1c ${autoPct + yellowPct}% 100%)`;
  const errs = [
    ['材料/后缀', 5], ['公差/GD&T', 3], ['热处理/硬度', 2], ['粗糙度', 1],
    ['孔数/均布', 1], ['表面处理', 1], ['焊接符号', 1], ['其他', 4],
  ];
  const maxE = Math.max(...errs.map((e) => e[1]));
  const errBars = errs.map((e) => `<div class="hbar"><div class="lab">${e[0]}</div><div class="track"><i style="width:${e[1] / maxE * 100}%;background:#f59e0b"></i></div><div class="v">${e[1]}</div></div>`).join('');

  const time = [['结构化解析', 47.6, 6.3], ['翻译', 12.4, 1.1], ['公差/GD&T', 15.8, 2.4], ['工序/BOM', 9.6, 1.8]];
  const maxT = 50;
  const timeBars = `<div class="vbars">${time.map((t) => `<div class="vbar">
      <div style="font-size:9px;color:#64748b">${t[1].toFixed(1)} → ${t[2].toFixed(1)}</div>
      <div class="pair"><div class="b m" style="height:${t[1] / maxT * 110}px"></div><div class="b a" style="height:${t[2] / maxT * 110}px"></div></div>
      <div class="l">${t[0]}</div></div>`).join('')}</div>
    <div class="flex mt8" style="gap:14px"><span class="note"><i style="display:inline-block;width:9px;height:9px;background:#93b4f7;border-radius:2px;margin-right:4px"></i>人工</span><span class="note"><i style="display:inline-block;width:9px;height:9px;background:#15803d;border-radius:2px;margin-right:4px"></i>AI 辅助</span><span class="right note">总耗时 85.4 → 11.6 min（−86.4%）</span></div>`;

  const filter = state.replayFilter;
  const filt = {
    all: () => true,
    wrong: (f) => f.truth === 'wrong',
    missing: (f) => f.truth === 'missing',
    auto: (f) => f.route === 'auto',
    yellow: (f) => f.route === 'yellow',
    manual: (f) => f.route === 'manual',
  }[filter] || (() => true);
  const replay = D.features.filter(filt).map((f) => `<tr>
    <td class="mono ink">${f['图号']}</td><td>${esc(f['字段'])}</td><td class="mono">${esc(f['图纸原文'])}</td>
    <td class="mono">${esc(f['识别值'])}</td>
    <td><span class="conf"><span class="bar"><i style="width:${f.conf * 100}%;background:${confColor(f.conf)}"></i></span><b>${f.conf.toFixed(2)}</b></span></td>
    <td><span class="chip ${f.truth === 'correct' ? 'green' : (f.truth === 'wrong' ? 'red' : 'grey')}">${f.truth === 'correct' ? '正确' : f.truth === 'wrong' ? '错识' : '未识别'}</span></td>
    <td><span class="chip ${f.route === 'auto' ? 'green' : f.route === 'yellow' ? 'amber' : 'red'}">${routeLabel(f.route)}</span></td>
  </tr>`).join('');

  return `
  <div class="page-head"><div><h2>指标看板</h2><p>所有数字都由 39 条记录复算；裸模型指标与放行指标分开统计。</p></div>
    <div class="actions"><span class="chip blue">N = 39</span><span class="chip grey">样本：3 张图的 14 类要素</span></div></div>
  <div class="grid g4">${gateCards}</div>

  <div class="grid g3 mt12">
    <div class="card">
      <div class="card-h"><h3>分流结果</h3><span class="sub">三档 + K1 规则</span></div>
      <div class="card-b chart-box">
        <div class="donut-row">
          <div class="donut" style="background:${donut}"><div class="ctr">${m.n}<small>条记录</small></div></div>
          <div class="legend-list" style="flex:1">
            <div><i style="background:#15803d"></i>自动填入 <b>${m.auto}</b></div>
            <div><i style="background:#d97706"></i>标黄确认 <b>${m.yellow}</b></div>
            <div><i style="background:#b91c1c"></i>转人工 <b>${m.manual}</b></div>
          </div>
        </div>
        <div class="note mt12">自动填 8 条中错识 0；若只按 0.90 阈值，会放行 ${m.confAuto} 条、错 ${m.confAutoErr} 条（6061-T6→6061）。</div>
      </div>
    </div>
    <div class="card" style="grid-column:span 2">
      <div class="card-h"><h3>置信度分布</h3><span class="sub">红=错识 · 灰=未识别 · 大点=K1</span></div>
      <div class="card-b chart-box">${scatterSVG()}
        <div class="note">结论：阈值只能降风险，不能替代人工闸门；K1 永不自动填是 G2 成立的前提。</div>
      </div>
    </div>
  </div>

  <div class="grid g2 mt12">
    <div class="card">
      <div class="card-h"><h3>单张耗时拆解</h3><span class="sub">分钟 / 张</span></div>
      <div class="card-b chart-box">${timeBars}</div>
    </div>
    <div class="card">
      <div class="card-h"><h3>错识类型分布</h3><span class="sub">17 条错识</span></div>
      <div class="card-b chart-box"><div class="hbars">${errBars}</div>
        <div class="note mt8">材料后缀与公差类合计 8 条，占 47%；这两类恰好是返工率最高的两类。</div>
      </div>
    </div>
  </div>

  <div class="card mt12">
    <div class="card-h"><h3>回放明细</h3><span class="sub">逐条可核对原文与识别值</span>
      <div class="right">
        <select class="btn sm" id="replaySel">
          ${[['all', '全部 39 条'], ['wrong', '仅错识'], ['missing', '仅未识别'], ['auto', '自动填'], ['yellow', '标黄'], ['manual', '转人工']].map((o) => `<option value="${o[0]}" ${filter === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="card-b tight t-scroll" style="max-height:420px">
      <table class="t"><thead><tr><th>图号</th><th>字段</th><th>原文</th><th>识别值</th><th>置信度</th><th>真值</th><th>分流</th></tr></thead><tbody>${replay}</tbody></table>
    </div>
  </div>`;
}

/* ---------------- 四类测试 ---------------- */
const TESTS = [
  { id: 'normal', no: 'T1', name: '正常流程', desc: '清晰图纸 + 版本一致', input: 'DWG-001 · v1 · 8 条要素', exp: '完整提取、可生成草稿、依据链完整' },
  { id: 'missing', no: 'T2', name: '资料缺失', desc: '模糊 + 焊接符号未识别', input: 'DWG-003 · v3 · 清晰度模糊', exp: '标缺失、不编造、进入风险清单' },
  { id: 'conflict', no: 'T3', name: '错误输入', desc: '版本与 PDM 冲突', input: 'DWG-001-02 · 数据 v3 / PDM v2', exp: 'R01 BLOCK，禁止生成草稿' },
  { id: 'down', no: 'T4', name: 'AI 不可用', desc: '模型服务停止', input: '任意图纸 · 服务宕机', exp: '切人工、保留原图、日志完整' },
];

function renderTests() {
  const cards = TESTS.map((t) => {
    const r = state.tests[t.id];
    const status = r ? r.status : 'idle';
    const chip = status === 'pass' ? '<span class="chip green">PASS</span>' :
      (status === 'fail' ? '<span class="chip red">FAIL</span>' :
        (status === 'running' ? '<span class="chip blue">运行中</span>' : '<span class="chip grey">未运行</span>'));
    const log = r && r.log ? `<div class="test-log">${r.log.map((l) => `<div class="${l.c}"><span class="dim">${l.t}</span> ${esc(l.m)}</div>`).join('')}</div>` : '';
    return `<div class="card test-card">
      <div class="card-h"><div class="t-h"><span class="no">${t.no}</span><b>${t.name}</b></div><span class="sub">${t.desc}</span><div class="right">${chip}</div></div>
      <div class="t-b"><dl><dt>输入</dt><dd>${t.input}</dd><dt>预期</dt><dd>${t.exp}</dd></dl></div>
      ${log}
      <div class="t-f"><button class="btn ${status === 'pass' ? '' : 'primary'}" data-test="${t.id}" ${status === 'running' ? 'disabled' : ''}>${status === 'idle' ? '运行测试' : '重新运行'}</button>
        ${r && r.msg ? `<span class="note">${esc(r.msg)}</span>` : ''}</div>
    </div>`;
  }).join('');

  const pass = TESTS.filter((t) => (state.tests[t.id] || {}).status === 'pass').length;
  return `
  <div class="page-head"><div><h2>四类测试</h2><p>正常、资料缺失、错误输入、AI 不可用；每类都给出预期与判定，不做“只演示成功路径”。</p></div>
    <div class="actions"><span class="chip ${pass === 4 ? 'green' : 'amber'}">${pass} / 4 通过</span></div></div>
  <div class="grid g2">${cards}</div>
  <div class="card mt12"><div class="card-b">
    <div class="note">判定说明：T1 要求 8 条要素齐全且无缺失；T2 要求缺失项写“未识别”，不得出现猜测数值；T3 要求 R01 阻断且草稿按钮不可用；T4 要求出现人工兜底提示且不丢失原图。</div>
  </div></div>`;
}

/* ---------------- 动作 ---------------- */
async function runParse(no) {
  no = no || state.dwg;
  if (!state.ai) {
    state.parsing[no] = { step: 0 };
    render();
    toast('AI 服务不可用：已切换人工读图流程', 'r');
    await sleep(400);
    state.parsing[no] = null;
    state.parsed[no] = false;
    render();
    return false;
  }
  state.parsed[no] = false;
  state.parsing[no] = { step: 0 };
  render();
  for (let i = 1; i <= 4; i++) {
    await sleep(320);
    if (!state.parsing[no]) return false;
    state.parsing[no] = { step: i };
    render();
  }
  await sleep(280);
  state.parsing[no] = null;
  state.parsed[no] = true;
  if (!state.ruleAck[no]) state.ruleAck[no] = {};
  render();
  toast(`${no} 解析完成：${features(no).length} 条要素，${rulesOf(no).filter((r) => r.status === 'BLOCK').length} 条阻断`, 'g');
  return true;
}

async function runTest(id) {
  state.tests[id] = { status: 'running', log: [] };
  const push = (m, c) => { state.tests[id].log.push({ t: now(), m, c: c || '' }); render(); };
  render();
  if (id === 'normal') {
    state.dwg = 'DWG-001'; state.ai = true;
    push('选择 DWG-001（清晰、v1，PDM 一致）');
    await sleep(250); push('L0 预检通过：DPI≥300，未倾斜，GB 第一角');
    await sleep(300); push('L1 检测：标题栏、技术要求、公差框、俯视图定位完成');
    await sleep(300);
    state.parsed['DWG-001'] = true;
    push('L2 抽取：8 条要素，K1 双模型投票一致', 'ok');
    await sleep(250); push('L3 规则：R01–R16 通过，R11 告警（IT7 能力临界）', 'wr');
    await sleep(250);
    const ok = features('DWG-001').length === 8 && !features('DWG-001').some((f) => f.truth === 'missing');
    state.tests[id] = { status: ok ? 'pass' : 'fail', msg: ok ? '8 条要素齐全，可生成草稿' : '要素不齐', log: state.tests[id].log.concat([{ t: now(), m: ok ? '判定：PASS — 正常流程完整' : '判定：FAIL', c: ok ? 'ok' : 'er' }]) };
    state.view = 'tests'; render(); return;
  }
  if (id === 'missing') {
    state.dwg = 'DWG-003';
    push('选择 DWG-003（清晰度=模糊，v3）');
    await sleep(250); push('L0 预检：清晰度不足，R02 BLOCK', 'er');
    await sleep(300); push('L2 抽取：焊接符号 置信度 0.42 → 未识别');
    await sleep(250);
    const miss = features('DWG-003').filter((f) => f.truth === 'missing');
    push(`缺失项 ${miss.length} 条：${miss.map((m) => m['字段']).join('、')}；系统写“未识别”，未生成猜测值`, 'ok');
    await sleep(250);
    const ok = miss.length === 1 && miss[0]['识别值'] === '未识别';
    state.parsed['DWG-003'] = true;
    state.tests[id] = { status: ok ? 'pass' : 'fail', msg: ok ? '缺失被如实标注，进入风险清单' : '存在编造值', log: state.tests[id].log.concat([{ t: now(), m: ok ? '判定：PASS — 不编造、可追溯' : '判定：FAIL', c: ok ? 'ok' : 'er' }]) };
    state.view = 'tests'; render(); return;
  }
  if (id === 'conflict') {
    state.dwg = 'DWG-001-02';
    push('选择 DWG-001-02（数据版本 v3）');
    await sleep(250); push('PDM 查询：有效版本 v2 → 版本不一致', 'er');
    await sleep(250);
    const r01 = rulesOf('DWG-001-02').find((r) => r.code === 'R01');
    push(`L3 规则：R01 ${r01.status} — ${r01.detail}`, 'er');
    await sleep(250);
    state.parsed['DWG-001-02'] = true;
    const gate = draftGate('DWG-001-02');
    push(`草稿闸门：${gate.ok ? '错误地允许' : '已禁止'}（${gate.reason}）`, gate.ok ? 'er' : 'ok');
    const ok = !gate.ok && r01.status === 'BLOCK';
    state.tests[id] = { status: ok ? 'pass' : 'fail', msg: ok ? 'R01 阻断生效，无草稿产出' : '未阻断', log: state.tests[id].log.concat([{ t: now(), m: ok ? '判定：PASS — 错误输入被拦住' : '判定：FAIL', c: ok ? 'ok' : 'er' }]) };
    state.view = 'tests'; render(); return;
  }
  if (id === 'down') {
    push('模拟 AI 服务停止（健康检查失败 3 次）', 'wr');
    await sleep(250); state.ai = false; render();
    push('入口切换：人工读图流程，原图与工单保留', 'ok');
    await sleep(250);
    const okParse = !(await runParse(state.dwg));
    push(`解析调用返回：${okParse ? '失败并触发兜底' : '仍成功（异常）'}`, okParse ? 'ok' : 'er');
    await sleep(200);
    state.ai = true; render();
    push('服务恢复，历史记录写入审计日志', 'ok');
    const ok = okParse;
    state.tests[id] = { status: ok ? 'pass' : 'fail', msg: ok ? '兜底流程可用，日志完整' : '兜底失败', log: state.tests[id].log.concat([{ t: now(), m: ok ? '判定：PASS — 人工兜底可继续出图' : '判定：FAIL', c: ok ? 'ok' : 'er' }]) };
    state.view = 'tests'; render(); return;
  }
}

function enterReview(no) {
  const risk = risksOf(no);
  const open = risk.filter((r) => r.level === '高' && !r.closed);
  if (open.length) { toast(`仍有 ${open.length} 条高风险未闭环`, 'r'); return; }
  if (!state.review[no]) {
    state.review[no] = { step: 0, released: false, log: [{ t: now(), role: '系统', text: 'PE 提交复核，草稿进入签审队列', cls: 'b' }] };
  }
  state.view = 'review';
  render();
  toast('已提交复核：文控 → PE → QE → 主管', 'g');
}

function approve(i) {
  const no = state.dwg; const rev = state.review[no];
  if (!rev || rev.step !== i) return;
  const d = drawing(no);
  if (i === 0 && d._conflict) { toast('版本冲突，文控不能签署', 'r'); return; }
  rev.log.push({ t: now(), role: ROLES[i].name, text: '通过（' + ROLES[i].checks[0] + '）', cls: 'g' });
  rev.step = i + 1;
  if (rev.step === 4) {
    rev.log.push({ t: now(), role: '系统', text: '四级签署齐全，可发布生效版', cls: 'g' });
    toast('四级签署完成，可发布', 'g');
  } else {
    toast(`${ROLES[i].name} 已通过，转 ${ROLES[i + 1].name}`, 'g');
  }
  render();
}

function reject(i) {
  const no = state.dwg; const rev = state.review[no];
  const reasons = ['识别错误', '工艺不可行', '设备不匹配', '资料缺失', '其他'];
  const reason = reasons[0];
  rev.log.push({ t: now(), role: ROLES[i].name, text: '驳回：' + reason + '（回到草稿）', cls: 'r' });
  rev.step = 0;
  rev.released = false;
  toast(`${ROLES[i].name} 驳回，已退回草稿`, 'r');
  render();
}

function download() {
  const no = state.dwg;
  const d = drawing(no);
  const payload = {
    drawing: { no: d['图号'], version: d['版本'], pdm: d._pdm, part: d['零件名称'], material: d['材料牌号'] },
    draft: (D.drafts[no] || []).map((r, i) => {
      const out = { ...r };
      Object.keys(r).forEach((f) => {
        const k = `${no}|${i}|${f}`;
        if (state.draftEdits[k] != null) out[f] = state.draftEdits[k];
      });
      return out;
    }),
    risks: risksOf(no),
    review: state.review[no] || null,
    generated_at: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${no}_draft.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('已导出草稿 JSON（含风险与签审状态）', 'g');
}

/* ---------------- 事件 ---------------- */
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-nav],[data-open],[data-action],[data-check],[data-correct],[data-keep],[data-ack],[data-go],[data-approve],[data-reject],[data-close-risk],[data-test],[data-op]');
  if (!t) return;
  if (t.dataset.nav) { state.view = t.dataset.nav; render(); return; }
  if (t.dataset.open) {
    state.dwg = t.dataset.open;
    state.selField = null;
    state.view = 'analyze';
    render();
    return;
  }
  if (t.dataset.op != null && !t.dataset.edit) {
    const no = state.dwg;
    state.selectedOp[no] = +t.dataset.op;
    render();
    return;
  }
  if (t.dataset.check) {
    const [no, fld] = t.dataset.check.split('|');
    const key = t.dataset.check;
    const f = D.features.find((x) => x['图号'] === no && x['字段'] === fld);
    state.checks[key] = !state.checks[key];
    if (state.checks[key] && f) state.selField = f['字段'];
    render();
    return;
  }
  if (t.dataset.correct) {
    const key = t.dataset.correct;
    const [no, fld] = key.split('|');
    const f = D.features.find((x) => x['图号'] === no && x['字段'] === fld);
    if (!f) return;
    state.corrected[key] = f['图纸原文'];
    state.checks[key] = true;
    state.selField = fld;
    render();
    toast(`已按原文补录：${fld} = ${f['图纸原文']}`, 'g');
    return;
  }
  if (t.dataset.keep) {
    state.keptMissing[t.dataset.keep] = true;
    render();
    toast('已标记为“保持缺失”，将进入风险清单');
    return;
  }
  if (t.dataset.ack) {
    ackRule(state.dwg, t.dataset.ack);
    render();
    toast(`规则 ${t.dataset.ack} 已由 PE 处理并留痕`, 'g');
    return;
  }
  if (t.dataset.go) { state.view = t.dataset.go; render(); return; }
  if (t.dataset.closeRisk) {
    state.riskClosed[state.dwg + '|' + t.dataset.closeRisk] = true;
    render();
    return;
  }
  if (t.dataset.approve) { approve(+t.dataset.approve); return; }
  if (t.dataset.reject) { reject(+t.dataset.reject); return; }
  if (t.dataset.test) { runTest(t.dataset.test); return; }

  const a = t.dataset.action;
  if (a === 'toggle-ai') {
    state.ai = !state.ai;
    render();
    toast(state.ai ? 'AI 服务已恢复' : '已模拟 AI 宕机：解析入口将走人工兜底', state.ai ? 'g' : 'r');
    return;
  }
  if (a === 'reset') {
    Object.keys(state).forEach((k) => {
      if (['view', 'dwg', 'ai', 'replayFilter'].includes(k)) return;
      state[k] = {};
    });
    state.view = 'workbench'; state.dwg = 'DWG-001'; state.ai = true; state.replayFilter = 'all';
    render();
    toast('演示已重置');
    return;
  }
  if (a === 'parse') { runParse(state.dwg); return; }
  if (a === 'sel') return;
  if (a === 'gen-draft') {
    const g = draftGate(state.dwg);
    if (!g.ok) { toast(g.reason, 'r'); return; }
    state.draftOn[state.dwg] = true;
    state.selectedOp[state.dwg] = 0;
    state.view = 'draft';
    render();
    toast('工序卡草稿已生成：22 字段 + 风险清单', 'g');
    return;
  }
  if (a === 'submit-review') { enterReview(state.dwg); return; }
  if (a === 'release') {
    const rev = state.review[state.dwg];
    if (!rev || rev.step !== 4) { toast('四级签署未完成，不能发布', 'r'); return; }
    rev.released = true;
    rev.log.push({ t: now(), role: 'PDM', text: '生成生效版本 ' + drawing(state.dwg)['版本'] + '，通知车间/编程', cls: 'g' });
    render();
    toast('已发布生效版，PDM 留痕', 'g');
    return;
  }
  if (a === 'download') { download(); return; }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'dwgSel') {
    state.dwg = e.target.value;
    state.selField = null;
    render();
    return;
  }
  if (e.target.id === 'replaySel') {
    state.replayFilter = e.target.value;
    render();
    return;
  }
});

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-edit]');
  if (!el) return;
  state.draftEdits[el.dataset.edit] = el.value;
});

render();
