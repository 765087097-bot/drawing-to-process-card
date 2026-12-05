-- =====================================================================
-- 001_init.sql
-- AI 客户图纸识别与工序卡草稿生成 · 初始化建表
-- 目标库：Supabase Postgres 15+
-- 执行方式：Supabase SQL Editor 里整段粘贴运行，或 psql -f 001_init.sql
-- 说明：本文件只建结构，不插入业务数据（样例数据见 002_seed.sql）
-- =====================================================================

create extension if not exists "pgcrypto";   -- gen_random_uuid()
create extension if not exists "vector";     -- pgvector：历史工序卡相似检索

-- ---------------------------------------------------------------------
-- 枚举：用 check 约束而非 enum 类型，后续加状态值不必改类型
-- ---------------------------------------------------------------------
create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;


-- =====================================================================
-- 1. drawings —— 图纸主表：一份上传文件一行
-- 为什么单独一张主表：文件生命周期（上传→解析→核对→出卡→确认→导出）
-- 需要独立状态机，字段抽取结果是一对多，必须拆表。
-- =====================================================================
create table if not exists drawings (
  id                uuid primary key default gen_random_uuid(),

  -- 业务标识（解析后回填，上传时多为 null，允许为空）
  drawing_no        text,                          -- 图号/零件号，如 RJ-M36 Insert
  part_name         text,                          -- 零件名称
  drawing_version   text,                          -- 图纸版本 v1 / B / 2025-10
  customer_code     text,                          -- 客户代号（脱敏后）

  -- 文件信息
  file_name         text        not null,
  file_path         text        not null,          -- Supabase Storage 内路径，如 drawings/{uuid}/xxx.pdf
  mime_type         text        not null,          -- application/pdf / image/png ...
  size_bytes        bigint      not null check (size_bytes >= 0),
  page_count        int         not null default 1 check (page_count > 0),
  file_sha256       text,                          -- 去重 / 变更检测

  -- 处理状态：状态机见 02 文档 §协议
  status            text        not null default 'uploaded'
                    check (status in ('uploaded','parsing','parsed','reviewing',
                                      'reviewed','card_generated','confirmed','failed')),

  -- 解析元信息
  ocr_engine        text,                          -- paddleocr / pdf_text / vlm_fallback
  parse_started_at  timestamptz,
  parse_finished_at timestamptz,
  avg_confidence    numeric(4,3) check (avg_confidence between 0 and 1),  -- 该图纸所有字段置信度均值
  error_message     text,

  -- 归属
  uploaded_by       text        not null,          -- 上传人（工艺员工号或 email）
  uploaded_at       timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists idx_drawings_status      on drawings(status);
create index if not exists idx_drawings_uploaded_at on drawings(uploaded_at desc);
create index if not exists idx_drawings_no          on drawings(drawing_no);
-- 同一文件重复上传时能查出来（不做唯一约束，允许重复上传但可提示）
create index if not exists idx_drawings_sha         on drawings(file_sha256);

drop trigger if exists trg_drawings_updated on drawings;
create trigger trg_drawings_updated before update on drawings
  for each row execute function set_updated_at();


-- =====================================================================
-- 2. drawing_fields —— 字段抽取结果：一个字段一行
-- 为什么不是一张宽表：字段数量会随图纸类型变化（回转件有螺纹、板件有孔位），
-- 且每个字段都要独立的置信度、原文、坐标、复核状态。
-- 宽表会导致"字段一多就加列"，无法演进。
-- =====================================================================
create table if not exists drawing_fields (
  id              uuid primary key default gen_random_uuid(),
  drawing_id      uuid not null references drawings(id) on delete cascade,
  seq             int  not null default 1,          -- 同名字段多次出现时排序（如多个尺寸）

  field_key       text not null,                    -- 机器键：part_no/material/dimension/tolerance/
                                                    -- surface_treatment/heat_treatment/quantity/thread/...
  field_label     text,                             -- 中文标签：材料、表面处理
  field_value     text,                             -- 识别值（规范化后），缺失必须为 null，禁止填猜测值
  raw_text        text,                             -- 图纸原文，如 "SUS304L"
  value_type      text not null default 'text'
                  check (value_type in ('text','number','dimension','enum','date')),

  -- 尺寸类字段拆成三件套：公称值 / 上偏差 / 下偏差
  -- 为什么要拆：公差是工序与检验的唯一依据，"φ150 h7"存成字符串无法判断
  -- 该走精车还是磨削，也无法做设备精度匹配。拆开后规则引擎才可计算。
  -- 例：φ150 +0/-0.04 → value_num=150, tol_upper=0, tol_lower=-0.04, unit='mm'
  value_num       numeric(12,4),
  tol_upper       numeric(10,4),
  tol_lower       numeric(10,4),
  unit            text,                             -- mm / inch / ° / μm

  -- 关键字段：材料/公差/热处理/表面处理/螺纹等，永不允许自动放行（K1 策略）
  is_key_field    boolean not null default false,

  confidence      numeric(4,3) check (confidence is null or confidence between 0 and 1),
  -- 三档分流：auto(>=0.90) / yellow(0.70-0.90) / manual(<0.70 或 K1)
  route           text generated always as (
                    case
                      when field_value is null then 'manual'
                      when is_key_field then 'manual'
                      when confidence is null then 'manual'
                      when confidence >= 0.90 then 'auto'
                      when confidence >= 0.70 then 'yellow'
                      else 'manual'
                    end
                  ) stored,

  -- 人工复核状态：pending → confirmed / corrected / rejected
  review_status   text not null default 'pending'
                  check (review_status in ('pending','confirmed','corrected','rejected')),
  corrected_value text,                             -- 人工改后的值（保留原识别值便于算准确率）
  reviewed_by     text,
  reviewed_at     timestamptz,
  review_note     text,

  -- 证据：第几页、像素坐标（x0,y0,x1,y1），用于前端画框定位
  page_no         int,
  bbox            jsonb,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  unique (drawing_id, field_key, seq)
);

create index if not exists idx_fields_drawing on drawing_fields(drawing_id);
create index if not exists idx_fields_key     on drawing_fields(field_key);
create index if not exists idx_fields_review  on drawing_fields(drawing_id, review_status);
-- 统计"哪些字段最容易错"用
create index if not exists idx_fields_corrected on drawing_fields(field_key)
  where review_status = 'corrected';

drop trigger if exists trg_fields_updated on drawing_fields;
create trigger trg_fields_updated before update on drawing_fields
  for each row execute function set_updated_at();


-- =====================================================================
-- 3. process_rules —— 工艺规则（确定性校验的依据库）
-- 为什么把规则做成数据而不是写死在代码：规则会随工艺变更，
-- 且每条违规要能回指到具体规则编号（可解释性），代码里 if-else 无法追溯。
-- =====================================================================
create table if not exists process_rules (
  id            uuid primary key default gen_random_uuid(),
  rule_code     text not null unique,          -- R01 / R02 ... 与文档一致
  name          text not null,
  category      text not null
                check (category in ('required','range','sequence','material',
                                    'equipment','consistency','format')),

  -- 适用条件：为空表示无条件适用。示例：
  -- {"field":"material","op":"in","value":["304 不锈钢","316L"]}
  condition     jsonb not null default '{}'::jsonb,
  -- 断言：校验真正比的是什么。示例：
  -- {"expr":"heat_treatment is not null","message":"不锈钢件必须给出热处理状态"}
  assertion     jsonb not null default '{}'::jsonb,

  severity      text not null default 'block'
                check (severity in ('block','warn','info')),   -- block 阻断生成，warn 仅提示

  message       text not null,                 -- 面向工艺员的提示语
  hint          text,                          -- 修复建议
  source        text,                          -- 依据出处：企业标准编号 / 教材章节
  is_active     boolean not null default true,
  rule_version  text not null default '1.0',

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists idx_rules_active on process_rules(is_active) where is_active;
create index if not exists idx_rules_cat    on process_rules(category);

drop trigger if exists trg_rules_updated on process_rules;
create trigger trg_rules_updated before update on process_rules
  for each row execute function set_updated_at();


-- =====================================================================
-- 4. process_cards —— 工序卡主表
-- 一张图纸可以有多版工序卡（改版），所以不做 unique(drawing_id)
-- =====================================================================
create table if not exists process_cards (
  id             uuid primary key default gen_random_uuid(),
  drawing_id     uuid not null references drawings(id) on delete restrict,
  -- 依据 JB/T 9166-1998 / GB/T 24735-2009 的组成方式（企业自定码值）：
  --   card_no = 产品代号 - 工艺文件特征号 - 登记顺序号
  --   例：FW-DWG001-GK-001
  --   FW=企业代号，DWG001=零件/图号族，GK=工序卡类型代号，001=登记流水
  -- 版本不进 card_no：编号标识"这个零件的这类文件"，版本标识"第几版"，
  -- 两者混在一起会导致同一编号在历史上指向不同内容。
  card_no        text not null,
  card_version   int  not null default 1 check (card_version > 0),

  status         text not null default 'draft'
                 check (status in ('draft','generating','generated','editing',
                                   'pending_review','pending_approve','approved',
                                   'locked','exported','rejected')),
  -- 生成来源与可解释性
  generated_by_ai boolean not null default true,
  ai_log_id       uuid,                             -- 指向生成该卡的 AI 调用，见下方外键
  model_used      text,
  similar_cases   jsonb,                            -- 本次参考的历史卡 id 列表 + 相似度

  -- 规则校验结果快照：{"blocked":0,"warned":2,"items":[{"rule_code":"R03",...}]}
  rule_check      jsonb,
  blocked_count   int not null default 0,
  warn_count      int not null default 0,

  -- 相似检索向量（工序描述 + 材料 + 关键尺寸的摘要嵌入）
  embedding       vector(1024),

  -- 确认与锁定
  confirmed_by   text,
  confirmed_at   timestamptz,
  locked_at      timestamptz,
  lock_hash      text,                              -- 锁定后内容哈希，用于校验是否被篡改

  -- 改版：锁定后的卡不可修改，需要变更时新建一版并指向被替代的旧卡。
  -- 这样生产线永远能回答"当时那批货用的是哪一版"。
  supersedes_card_id uuid references process_cards(id) on delete set null,
  change_reason      text,                          -- 改版原因（必填，审计用）

  -- 导出
  export_path    text,
  exported_at    timestamptz,

  created_by     text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  unique (card_no, card_version)
);

create index if not exists idx_cards_drawing on process_cards(drawing_id);
create index if not exists idx_cards_status  on process_cards(status);
-- 向量检索：cosine 距离
create index if not exists idx_cards_embedding on process_cards
  using ivfflat (embedding vector_cosine_ops) with (lists = 100);

drop trigger if exists trg_cards_updated on process_cards;
create trigger trg_cards_updated before update on process_cards
  for each row execute function set_updated_at();


-- =====================================================================
-- 5. process_steps —— 工序明细（22 字段按列存，因为要参与规则计算）
-- basis / basis_type 是"防幻觉"的核心：
--   每道工序必须能说出依据（哪条规则、哪张历史卡、哪个字段推导），
--   说不出来就 needs_confirm=true，前端强制标"待工艺员确认"。
-- =====================================================================
create table if not exists process_steps (
  id             uuid primary key default gen_random_uuid(),
  card_id        uuid not null references process_cards(id) on delete cascade,
  seq            int  not null,                     -- 顺序号，从 1 开始
  step_no        text not null,                     -- 工序号 05/10/15（企业习惯十位制）

  step_name      text not null,                     -- 工序名称
  step_content   text,                              -- 工序内容（夹什么、车到多少）

  -- 装备
  equipment      text,
  fixture        text,
  tool           text,
  gauge          text,

  -- 参数
  spindle_rpm    numeric(8,1),
  feed_rate      numeric(8,3),                      -- mm/r
  cut_depth      numeric(8,3),                      -- mm
  cooling        text,

  -- 工时
  unit_time_min     numeric(8,2) check (unit_time_min is null or unit_time_min >= 0),
  setup_time_min    numeric(8,2) check (setup_time_min is null or setup_time_min >= 0),

  -- 质量
  inspection_item   text,
  inspection_method text,
  first_article     boolean,
  patrol_freq       text,

  operator       text,

  -- 依据（可解释性）
  basis_type     text not null default 'none'
                 check (basis_type in ('rule','history','field','manual','none')),
  basis          text,                              -- 人类可读依据，如 "R05：IT7 需精车，参考 PC-2026-0003 工序15"
  basis_ref      jsonb,                             -- 结构化引用：{"rule_code":"R05"} / {"card_id":"...","step_no":"15"}

  -- 无依据 → 必须人工确认（生成列，写入时自动算，避免前端漏判）
  needs_confirm  boolean generated always as (
                     basis is null
                     or btrim(basis) = ''
                     or basis_type = 'none'
                   ) stored,

  -- 人工对这道工序的确认
  step_status    text not null default 'draft'
                 check (step_status in ('draft','confirmed','modified')),
  modified_by    text,
  modified_at    timestamptz,

  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  unique (card_id, seq)
);

create index if not exists idx_steps_card on process_steps(card_id, seq);
create index if not exists idx_steps_need on process_steps(card_id) where needs_confirm;

drop trigger if exists trg_steps_updated on process_steps;
create trigger trg_steps_updated before update on process_steps
  for each row execute function set_updated_at();


-- =====================================================================
-- 6. card_signoffs —— 三级签审流水（工艺员 → 审核 → 主管）
-- 为什么单独一张表而不是在 cards 上加三个字段：
--   ① 每一次驳回也要留痕（谁在什么时候因为什么驳回）；
--   ② 同一角色可能有多个候选人，签字人必须是具体人；
--   ③ 审计要能独立查询"谁批过什么"，不该被后续更新覆盖。
-- =====================================================================
create table if not exists card_signoffs (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references process_cards(id) on delete cascade,

  role        text not null check (role in ('author','reviewer','approver')),
  actor       text not null,                 -- 具体人（工号/邮箱），不接受"角色"占位
  action      text not null check (action in ('submit','approve','reject','revoke')),
  comment     text,                          -- 驳回必须写理由（应用层校验）
  created_at  timestamptz not null default now()
);

create index if not exists idx_signoffs_card on card_signoffs(card_id, created_at);
-- 同一张卡、同一角色、同一动作不重复记（防止连点重复审批）
create unique index if not exists uq_signoffs_once
  on card_signoffs(card_id, role, action, actor)
  where action in ('approve','revoke');


-- =====================================================================
-- 7. ai_logs —— AI 调用审计（每次调用必写一行）
-- 为什么独立成表：① 成本核算 ② 复现问题 ③ 答"这条结论哪来的"
-- request/response 存原始报文，但入库前必须脱敏（密钥、客户名称）
-- =====================================================================
create table if not exists ai_logs (
  id            uuid primary key default gen_random_uuid(),
  trace_id      text,                               -- 同一次业务流程内串联多次调用

  drawing_id    uuid references drawings(id) on delete set null,
  card_id       uuid references process_cards(id) on delete set null,

  provider      text not null
                check (provider in ('deepseek','paddleocr','vlm','local_rule')),
  model         text,                               -- deepseek-chat / paddleocr-v4 ...
  task          text not null
                check (task in ('ocr','extract','judge','generate','validate','embed')),

  prompt_tokens     int check (prompt_tokens is null or prompt_tokens >= 0),
  completion_tokens int check (completion_tokens is null or completion_tokens >= 0),
  latency_ms    int check (latency_ms is null or latency_ms >= 0),
  cost_usd      numeric(10,6),                      -- 按单价折算，便于算单张成本

  request       jsonb,                              -- 已脱敏的请求体（含 prompt / 图片路径）
  response      jsonb,                              -- 原始响应体
  status        text not null default 'success'
                check (status in ('success','error','timeout','rate_limited')),
  error_message text,

  created_at    timestamptz not null default now()
);

create index if not exists idx_logs_drawing on ai_logs(drawing_id);
create index if not exists idx_logs_card    on ai_logs(card_id);
create index if not exists idx_logs_created on ai_logs(created_at desc);
create index if not exists idx_logs_task    on ai_logs(task, status);

-- process_cards.ai_log_id 在 ai_logs 建表后再加外键（避免循环依赖）
do $$
begin
  if not exists (
    select 1 from information_schema.table_constraints
    where constraint_name = 'fk_cards_ai_log'
  ) then
    alter table process_cards
      add constraint fk_cards_ai_log foreign key (ai_log_id)
      references ai_logs(id) on delete set null;
  end if;
end $$;


-- =====================================================================
-- 7. 相似历史工序卡检索（pgvector）
-- 输入：查询向量 + 排除的图纸 + 返回条数
-- 用途：生成新卡时取 2–3 张同材料、同结构的历史卡作为 few-shot 依据
-- =====================================================================
create or replace function match_similar_cards(
  query_embedding vector(1024),
  exclude_drawing uuid default null,
  match_count     int default 3,
  min_similarity  float default 0.75
)
returns table (
  card_id     uuid,
  drawing_id  uuid,
  drawing_no  text,
  card_no     text,
  similarity  float
)
language sql stable as $$
  select c.id,
         c.drawing_id,
         d.drawing_no,
         c.card_no,
         1 - (c.embedding <=> query_embedding) as similarity
  from process_cards c
  join drawings d on d.id = c.drawing_id
  where c.embedding is not null
    and c.status in ('confirmed','locked','exported')      -- 只用已被人工确认的卡做参考
    and (exclude_drawing is null or c.drawing_id <> exclude_drawing)
    and 1 - (c.embedding <=> query_embedding) >= min_similarity
  order by c.embedding <=> query_embedding
  limit match_count;
$$;


-- =====================================================================
-- 8. 视图：便于 dashboard / 准确率统计
-- =====================================================================
-- 字段级识别准确率（以人工复核结果为准）
create or replace view v_field_accuracy as
select
  field_key,
  count(*)                                                        as total,
  count(*) filter (where review_status in ('confirmed','corrected')) as reviewed,
  count(*) filter (where review_status = 'corrected')             as corrected,
  round(
    count(*) filter (where review_status = 'confirmed')::numeric
    / nullif(count(*) filter (where review_status in ('confirmed','corrected')), 0)
  , 4)                                                            as accuracy
from drawing_fields
group by field_key;

-- 图纸处理看板
create or replace view v_drawing_overview as
select
  d.id, d.drawing_no, d.part_name, d.status, d.uploaded_by, d.uploaded_at,
  count(f.id)                                                        as field_count,
  count(f.id) filter (where f.route = 'auto')                        as auto_count,
  count(f.id) filter (where f.route = 'yellow')                      as yellow_count,
  count(f.id) filter (where f.route = 'manual')                      as manual_count,
  count(f.id) filter (where f.field_value is null)                   as missing_count,
  max(c.status)                                                      as card_status
from drawings d
left join drawing_fields f on f.drawing_id = d.id
left join process_cards  c on c.drawing_id = d.id
group by d.id;


-- =====================================================================
-- 9. RLS（Supabase）
-- 默认开启，但本项目为单人/小组内部使用，先只允许服务端 service_role 访问。
-- 若后续接入 Supabase Auth，再按 uploaded_by / created_by 加策略。
-- 注意：开启 RLS 后，浏览器端用 anon key 直连将读不到数据——这是有意为之，
--       所有读写都走 Next.js API 路由（服务端持 service_role）。
-- =====================================================================
alter table drawings       enable row level security;
alter table drawing_fields enable row level security;
alter table process_rules  enable row level security;
alter table process_cards  enable row level security;
alter table process_steps  enable row level security;
alter table card_signoffs  enable row level security;
alter table ai_logs        enable row level security;

-- 只读规则库给登录用户（示例，按需启用）
-- create policy p_rules_read on process_rules for select to authenticated using (is_active);
