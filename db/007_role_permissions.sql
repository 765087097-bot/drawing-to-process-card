-- =====================================================================
-- 007_role_permissions.sql —— 角色与权限种子（依赖 006）
-- 目的：把"真人工艺员"的职责固化成权限码，避免与 AI 流程混淆。
-- 执行顺序：006 → 本文件。执行前请确认 006 已在目标库跑过。
-- =====================================================================

-- 1) 内置角色与权限码（最小集，按岗位职责而非菜单划分）
insert into roles (role_code, name, permissions, is_system) values
  ('sales', '销售', '[
     "drawing:upload", "drawing:read_own", "order:read_own", "order:read_commercial"
   ]'::jsonb, true),
  ('engineer', '机加工工艺工程师', '[
     "drawing:upload", "drawing:read", "field:extract", "field:review",
     "card:generate", "card:edit", "card:submit", "card:export"
   ]'::jsonb, true),
  ('reviewer', '工艺审核员', '[
     "drawing:read", "field:read", "card:review", "card:export", "audit:read_plant"
   ]'::jsonb, true),
  ('approver', '工艺主管', '[
     "drawing:read", "field:read", "card:approve", "card:export", "audit:read_plant", "metrics:read_plant"
   ]'::jsonb, true),
  ('std_admin', '工艺标准维护员', '[
     "rule:write", "field_dict:write", "threshold:write", "audit:read_org"
   ]'::jsonb, false),
  ('admin', '系统管理员', '[
     "user:manage", "role:manage", "audit:read_org", "metrics:read_org"
   ]'::jsonb, true)
on conflict (role_code) do update
  set name = excluded.name,
      permissions = excluded.permissions;

-- 2) 明确禁止的授予组合（应用层与 SQL 双重校验）
--    工艺员不得持有：card:approve / card:review / rule:write / order:read_commercial
--    审核员不得持有：card:edit / field:review（否则等于自编自审）
create or replace function assert_role_separation() returns trigger
language plpgsql as $$
declare
  p jsonb := new.permissions;
  forbidden text[];
begin
  case new.role_code
    when 'engineer' then
      forbidden := array['card:approve','card:review','rule:write','order:read_commercial'];
    when 'reviewer' then
      forbidden := array['card:edit','field:review','card:approve'];
    when 'approver' then
      forbidden := array['card:edit','field:review','card:review'];
    else
      forbidden := array[]::text[];
  end case;

  if exists (
    select 1 from unnest(forbidden) f
    where p ? f
  ) then
    raise exception '角色 % 含有越界权限，违反职责分离：%', new.role_code,
      (select string_agg(f, ',') from unnest(forbidden) f where p ? f);
  end if;
  return new;
end $$;

drop trigger if exists trg_roles_separation on roles;
create trigger trg_roles_separation before insert or update of permissions on roles
  for each row execute function assert_role_separation();

-- 3) 签审独立性：同一张卡，编制人不得出现在 reviewer/approver 的签字记录里
--    （本文件只提供查询视图，真正的拦截在 API 层做，便于返回中文错误）
create or replace view v_card_signoff_guard as
select
  c.id as card_id,
  c.card_no,
  c.created_by as author,
  s.role,
  s.actor,
  case when s.role in ('reviewer','approver') and s.actor = c.created_by
       then 'VIOLATION' else 'OK' end as check_result
from process_cards c
join card_signoffs s on s.card_id = c.id;

-- 4) 说明
--    · AI 不持有任何 role_code；ai_logs.actor 固定写 'ai'，不参与 roles 表。
--    · demo 账号建议 role_code 加前缀 demo_，并在 users.dept 标注 'demo'，
--      统计与审计时可整体排除，避免与真实工艺员数据混算。
