-- =====================================================================
-- 005_patch_step_edits.sql
-- 目的：记录工艺员对工序的每一次人工修改（改前 → 改后），让“AI 是否越用越准”
--       有真实数据可算，而不是靠感觉。
-- 为什么单独建表：process_steps 只保存最终值，覆盖后原始值就丢了；
--       审计要回答“改了哪一项、从什么改成什么、谁在什么时候改的”。
-- 执行方式：Supabase SQL Editor 整段粘贴运行（可重复执行）。
-- =====================================================================

create table if not exists step_edits (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references process_cards(id) on delete cascade,
  step_id     uuid not null references process_steps(id) on delete cascade,
  field       text not null,                 -- 列名：equipment / spindle_rpm / inspection_item ...
  old_value   text,                          -- 改前（null 表示原来为空）
  new_value   text,                          -- 改后（null 表示被清空）
  actor       text not null,                 -- 具体人（工号/姓名）
  created_at  timestamptz not null default now()
);

create index if not exists idx_step_edits_card  on step_edits(card_id, created_at desc);
create index if not exists idx_step_edits_step  on step_edits(step_id, created_at desc);
create index if not exists idx_step_edits_field on step_edits(field, created_at desc);

-- 与其他业务表一致：开 RLS 且不给 anon 任何策略，只允许服务端 service_role 读写
alter table step_edits enable row level security;
