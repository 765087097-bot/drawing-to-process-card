-- ===== 002 =====
alter table drawing_fields add column if not exists value_num  numeric(12,4);
alter table drawing_fields add column if not exists tol_upper  numeric(10,4);
alter table drawing_fields add column if not exists tol_lower  numeric(10,4);
alter table drawing_fields add column if not exists unit       text;

comment on column drawing_fields.value_num is '公称值，φ150 → 150';
comment on column drawing_fields.tol_upper is '上偏差，+0 → 0；未标注为 null';
comment on column drawing_fields.tol_lower is '下偏差，-0.04 → -0.04；未标注为 null';

alter table process_cards drop constraint if exists process_cards_status_check;
alter table process_cards add constraint process_cards_status_check
  check (status in ('draft','generating','generated','editing',
                    'pending_review','pending_approve','approved',
                    'locked','exported','rejected'));

alter table process_cards add column if not exists supersedes_card_id uuid
  references process_cards(id) on delete set null;
alter table process_cards add column if not exists change_reason text;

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

-- ===== 003 =====
alter table ai_logs drop constraint if exists ai_logs_provider_check;
alter table ai_logs
  add constraint ai_logs_provider_check
  check (provider in ('deepseek','paddleocr','vlm','local_rule','bailian'));

-- ===== 004 =====
drop index if exists uq_signoffs_once;
create index if not exists idx_signoffs_card_role
  on card_signoffs(card_id, role, created_at desc);

-- ===== 005 =====
create table if not exists step_edits (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references process_cards(id) on delete cascade,
  step_id     uuid not null references process_steps(id) on delete cascade,
  field       text not null,
  old_value   text,
  new_value   text,
  actor       text not null,
  created_at  timestamptz not null default now()
);
create index if not exists idx_step_edits_card  on step_edits(card_id, created_at desc);
create index if not exists idx_step_edits_step  on step_edits(step_id, created_at desc);
create index if not exists idx_step_edits_field on step_edits(field, created_at desc);
alter table step_edits enable row level security;

-- ===== GRANT: service_role 表/序列/函数权限 =====
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;
alter default privileges in schema public
  grant all on tables to service_role;
alter default privileges in schema public
  grant all on sequences to service_role;
