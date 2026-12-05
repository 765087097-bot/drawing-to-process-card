-- =====================================================================
-- 006_multi_org_rbac.sql
-- 多厂组织 + 可配置角色 + 订单表 + 审计表
-- 目标库：Supabase Postgres 15+（测试库 system-3-2-test 先跑，生产库待验收后）
-- 生成日期：2026-11-27
--
-- 设计前提（2026-11-27 已拍板）：
--   1. 多厂：org -> plant -> dept 三级，业务数据带 org_id/plant_id
--   2. 角色可配置、允许一人多角色；签审互斥由代码动态校验，不在库里禁兼职
--   3. 销售登录系统，需要 orders 表
--   4. 鉴权改飞书 SSO；本文件只管数据结构，不涉及会话
--
-- 执行顺序（分两段，中间要人工核对，切勿一次跑完）：
--   阶段 A：建新表 + 加列（全部 nullable）+ 回填默认组织
--   阶段 B：收紧约束（set not null、换唯一键），必须在 A 的数据核对通过后执行
--
-- 回滚点：
--   阶段 A 全部是新增，回滚 = drop 新表 + drop 新增列（不影响原数据）
--   阶段 B 会 drop 旧唯一约束，回滚需先重建 uq(card_no, card_version)
--
-- 风险提示：
--   - 现有 drawings 中 RJ 两张图同图号同版本（00），**不能**直接加
--     (org_id, drawing_no, drawing_version) 唯一索引，否则建索引失败。
--     本文件只建普通索引 + 查重视图，唯一约束等数据清理后再单独加。
--   - process_cards 现有 unique(card_no, card_version) 是全局唯一，
--     多厂后会挡住不同工厂使用相同卡号，阶段 B 换成带 org_id 的唯一键。
-- =====================================================================


-- =====================================================================
-- 阶段 A：建表
-- =====================================================================

-- ---------------------------------------------------------------------
-- A1. orgs —— 集团 / 事业部
-- ---------------------------------------------------------------------
create table if not exists orgs (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,              -- 短码，如 'FW'、'default'
  name        text not null,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- A2. plants —— 工厂
-- ---------------------------------------------------------------------
create table if not exists plants (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete restrict,
  code        text not null,                     -- 工厂短码，如 'SH'、'TJ'
  name        text not null,
  timezone    text not null default 'Asia/Shanghai',
  created_at  timestamptz not null default now(),
  unique (org_id, code)
);

create index if not exists idx_plants_org on plants(org_id);

-- ---------------------------------------------------------------------
-- A3. users —— 登录主体
-- 说明：
--   - 身份来自飞书（union_id 为跨应用稳定标识），open_id 随应用变，只作辅助
--   - active=false 立即失效（离职/转岗），比会话过期更快生效
--   - 首次 SSO 登录自动建记录但 active=false，必须 admin 激活并分角色
-- ---------------------------------------------------------------------
create table if not exists users (
  id          uuid primary key default gen_random_uuid(),
  union_id    text unique,
  open_id     text,
  name        text not null,
  mobile      text,
  email       text,
  plant_id    uuid references plants(id) on delete set null,
  dept        text,
  active      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists idx_users_plant  on users(plant_id);
create index if not exists idx_users_active on users(active);

drop trigger if exists trg_users_updated on users;
create trigger trg_users_updated before update on users
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- A4. roles —— 可配置角色
-- permissions 示例：
--   ["drawing:upload","field:review","card:generate","card:edit",
--    "card:submit","card:approve","card:export","rule:write","order:read_own"]
-- is_system=true 的内置角色（sales/engineer/reviewer/approver/qa/admin/guest）
-- 不可删除，只能改 permissions；自定义角色可随时增删。
-- ---------------------------------------------------------------------
create table if not exists roles (
  role_code    text primary key,
  name         text not null,
  permissions  jsonb not null default '[]'::jsonb,
  is_system    boolean not null default false,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- A5. user_roles —— 一人多角色，带 scope 与生效期
-- scope_type:
--   org   —— 全组织可见（含所有 plant）
--   plant —— 仅本厂
--   dept  —— 仅本部门（scope_id 存部门名，便于飞书组织架构对齐）
-- valid_to 为空表示长期有效；临时授权填到期日。
-- ---------------------------------------------------------------------
create table if not exists user_roles (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  role_code   text not null references roles(role_code) on delete restrict,
  scope_type  text not null default 'plant'
              check (scope_type in ('org','plant','dept')),
  scope_id    text,
  valid_from  timestamptz not null default now(),
  valid_to    timestamptz,
  created_at  timestamptz not null default now(),
  check (valid_to is null or valid_to > valid_from)
);

create index if not exists idx_user_roles_user on user_roles(user_id, role_code);
create index if not exists idx_user_roles_scope on user_roles(scope_type, scope_id);

-- ---------------------------------------------------------------------
-- A6. orders —— 销售订单（销售登录后的主工作对象）
-- drawing_id 可空：允许"先建单、后收图"；收图后再回填。
-- ---------------------------------------------------------------------
create table if not exists orders (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete restrict,
  plant_id       uuid not null references plants(id) on delete restrict,
  order_no       text not null,
  customer_code  text,
  customer_name  text,
  drawing_id     uuid references drawings(id) on delete set null,
  qty            numeric(14,3) check (qty is null or qty > 0),
  unit           text default 'pcs',
  due_date       date,
  status         text not null default 'received'
                 check (status in ('received','clarifying','in_process',
                                   'delivered','closed','cancelled')),
  sales_id       uuid references users(id) on delete set null,
  note           text,                            -- 商务备注，工艺角色不可见
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (org_id, order_no)
);

create index if not exists idx_orders_plant  on orders(plant_id, status);
create index if not exists idx_orders_sales  on orders(sales_id);
create index if not exists idx_orders_drawing on orders(drawing_id);

drop trigger if exists trg_orders_updated on orders;
create trigger trg_orders_updated before update on orders
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------
-- A7. audit_log —— 追加式审计
-- 只追加不修改：用 before_hash/after_hash 记录对象内容摘要，
-- 明细放 detail jsonb（不要存密码、token、完整图纸内容）。
-- ---------------------------------------------------------------------
create table if not exists audit_log (
  id           bigserial primary key,
  org_id       uuid references orgs(id) on delete set null,
  actor_id     uuid references users(id) on delete set null,
  actor_role   text,                              -- 本次动作使用的角色（兼职时记具体角色）
  action       text not null,                     -- e.g. card.approve / drawing.cross_plant_view
  object_type  text not null,                     -- drawing / card / order / rule / user
  object_id    text,
  before_hash  text,
  after_hash   text,
  detail       jsonb,
  created_at   timestamptz not null default now()
);

create index if not exists idx_audit_created on audit_log(created_at desc);
create index if not exists idx_audit_object  on audit_log(object_type, object_id);
create index if not exists idx_audit_actor   on audit_log(actor_id, created_at desc);


-- =====================================================================
-- 阶段 A：存量表加列（全部 nullable，先不约束）
-- =====================================================================

alter table drawings
  add column if not exists org_id        uuid references orgs(id) on delete restrict,
  add column if not exists plant_id      uuid references plants(id) on delete restrict,
  add column if not exists customer_name text,
  add column if not exists order_id      uuid references orders(id) on delete set null;
-- 注意：drawings.customer_code 已存在（001 第 35 行），不重复添加

alter table process_cards
  add column if not exists org_id   uuid references orgs(id) on delete restrict,
  add column if not exists plant_id uuid references plants(id) on delete restrict,
  add column if not exists owner_id uuid references users(id) on delete set null;
-- owner 与现有 created_by(text) 并存：created_by 保留历史，owner_id 用于权限判定

alter table process_rules
  add column if not exists org_id   uuid references orgs(id) on delete restrict,
  add column if not exists plant_id uuid references plants(id) on delete restrict;
-- 两者为空 = 集团通用规则；有值 = 该厂/该组织补充规则

create index if not exists idx_drawings_org_plant on drawings(org_id, plant_id, status);
create index if not exists idx_cards_org_plant    on process_cards(org_id, plant_id, status);
create index if not exists idx_rules_org_plant    on process_rules(org_id, plant_id);


-- =====================================================================
-- 阶段 A：回填默认组织
-- 现有数据都是单厂演示数据，统一挂到 default 组织 / default 工厂。
-- =====================================================================

insert into orgs (code, name)
values ('default', '默认组织')
on conflict (code) do nothing;

insert into plants (org_id, code, name)
select o.id, 'default', '默认工厂'
from orgs o
where o.code = 'default'
on conflict (org_id, code) do nothing;

update drawings d
set org_id = (select id from orgs where code = 'default'),
    plant_id = (select p.id from plants p
                join orgs o on o.id = p.org_id
                where o.code = 'default' and p.code = 'default')
where d.org_id is null;

update process_cards c
set org_id = (select id from orgs where code = 'default'),
    plant_id = (select p.id from plants p
                join orgs o on o.id = p.org_id
                where o.code = 'default' and p.code = 'default')
where c.org_id is null;

update process_rules r
set org_id = (select id from orgs where code = 'default')
where r.org_id is null;

-- 内置 7 角色（permissions 与《角色权限与可见性规范》§3 一致）
insert into roles (role_code, name, permissions, is_system) values
 ('sales','销售/客户经理','["order:read_own","order:create","drawing:upload","clarify:send"]',true),
 ('engineer','工艺员','["field:review","card:generate","card:edit","card:submit","rule:read"]',true),
 ('reviewer','工艺审核','["card:review","rule:read","log:read"]',true),
 ('approver','工艺主管','["card:approve","card:revise","rule:read","audit:read"]',true),
 ('qa','质量/文控','["card:export","card:print","audit:read"]',true),
 ('admin','系统管理员','["rule:write","user:write","audit:read","order:read"]',true),
 ('guest','演示访客','["card:read_demo"]',true)
on conflict (role_code) do nothing;


-- =====================================================================
-- 阶段 A：查重视图（代替唯一索引）
-- 原因：现有 RJ 两张图同图号同版本，直接加唯一索引会失败。
-- 先用视图暴露重复，清理后再加唯一约束。
-- =====================================================================
create or replace view v_drawing_duplicates as
select org_id, drawing_no, drawing_version, count(*) as cnt,
       array_agg(id order by created_at) as drawing_ids
from drawings
where drawing_no is not null
group by org_id, drawing_no, drawing_version
having count(*) > 1;


-- =====================================================================
-- 阶段 B：收紧约束（阶段 A 数据核对通过后再执行，逐条确认）
-- =====================================================================
-- B1. 主键归属列置为 NOT NULL（此时已全部回填）
-- alter table drawings       alter column org_id set not null;
-- alter table drawings       alter column plant_id set not null;
-- alter table process_cards  alter column org_id set not null;
-- alter table process_cards  alter column plant_id set not null;

-- B2. 卡号唯一性从全局改为“同组织内唯一”
-- alter table process_cards drop constraint if exists process_cards_card_no_card_version_key;
-- alter table process_cards add constraint uq_cards_org_no_version
--   unique (org_id, card_no, card_version);

-- B3. 图纸唯一性（必须先清理 v_drawing_duplicates 里的重复记录）
-- create unique index if not exists uq_drawings_org_no_version
--   on drawings(org_id, drawing_no, drawing_version)
--   where drawing_no is not null and status <> 'failed';


-- =====================================================================
-- 权限与 RLS
-- 沿用 001/005 的既有口径：开 RLS、不给 anon 任何策略，只允许 service_role。
-- 真正的按角色/按组织过滤在应用层（web/lib/auth/）完成；
-- 未来若要下推数据库层，可按 org_id 建 policy，本文件先不启用。
-- =====================================================================
alter table orgs        enable row level security;
alter table plants      enable row level security;
alter table users       enable row level security;
alter table roles       enable row level security;
alter table user_roles  enable row level security;
alter table orders      enable row level security;
alter table audit_log   enable row level security;

grant select, insert, update, delete on orgs, plants, users, roles, user_roles, orders, audit_log
  to service_role;
grant usage, select on sequence audit_log_id_seq to service_role;

-- 说明：service_role 绕过 RLS（Supabase 默认），上述 grant 只是显式声明；
-- anon / authenticated 不给策略，直连查询会被拒，避免前端绕过应用层鉴权。

-- =====================================================================
-- 执行后自检（人工在 SQL Editor 跑，确认结果）
-- =====================================================================
-- select count(*) from orgs;            -- 期望 1
-- select count(*) from plants;          -- 期望 1
-- select count(*) from roles;           -- 期望 7
-- select count(*) from drawings where org_id is null;       -- 期望 0
-- select count(*) from process_cards where org_id is null;  -- 期望 0
-- select * from v_drawing_duplicates;   -- 期望看到 RJ 两张重复（待业务决定保留哪张）
