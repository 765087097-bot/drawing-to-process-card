-- =====================================================================
-- 002_patch_tolerance_signoff.sql
-- 用途：如果你已经执行过旧版 001_init.sql（没有公差三件套 / 三级签审），
--       执行本文件补齐，不丢数据。
--       若是全新数据库，直接跑 001_init.sql 即可，本文件可跳过。
-- 特性：全部 IF NOT EXISTS，重复执行无副作用。
-- =====================================================================

-- 1) 公差拆成 公称值 + 上偏差 + 下偏差 + 单位
alter table drawing_fields add column if not exists value_num  numeric(12,4);
alter table drawing_fields add column if not exists tol_upper  numeric(10,4);
alter table drawing_fields add column if not exists tol_lower  numeric(10,4);
alter table drawing_fields add column if not exists unit       text;

comment on column drawing_fields.value_num is '公称值，φ150 → 150';
comment on column drawing_fields.tol_upper is '上偏差，+0 → 0；未标注为 null';
comment on column drawing_fields.tol_lower is '下偏差，-0.04 → -0.04；未标注为 null';

-- 2) 工序卡状态机扩展到三级签审
alter table process_cards drop constraint if exists process_cards_status_check;
alter table process_cards add constraint process_cards_status_check
  check (status in ('draft','generating','generated','editing',
                    'pending_review','pending_approve','approved',
                    'locked','exported','rejected'));

-- 3) 改版链
alter table process_cards add column if not exists supersedes_card_id uuid
  references process_cards(id) on delete set null;
alter table process_cards add column if not exists change_reason text;

-- 4) 三级签审流水
create table if not exists card_signoffs (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references process_cards(id) on delete cascade,
  role        text not null check (role in ('author','reviewer','approver')),
  actor       text not null,
  action      text not null check (action in ('submit','approve','reject','revoke')),
  comment     text,
  created_at  timestamptz not null default now()
);
create index if not exists idx_signoffs_card on card_signoffs(card_id, created_at);
create unique index if not exists uq_signoffs_once
  on card_signoffs(card_id, role, action, actor)
  where action in ('approve','revoke');

alter table card_signoffs enable row level security;
