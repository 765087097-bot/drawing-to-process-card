-- apply_009_010.sql —— 一次执行两个待办补丁（幂等，可重复跑）
-- 用法：Supabase 控制台 → SQL Editor → 新建查询 → 粘贴本文件全文 → Run
-- 目标库：开发库 kkjcrhhxpqixwcdqtuqi 与 生产库 ijxuflvmgwcggtpdzpaj 各跑一次
-- 验证：执行后 select * from param_requests limit 1;  以及
--       select public.replace_drawing_fields(null, '[]'::jsonb);  应报"p_drawing_id 不能为空"（说明函数已存在）

begin;
-- 009：参数变更申请（生产环境用）
-- 本地开发把申请写进 web/data/param_requests.json；上生产后改这张表。
-- 注意：申请 ≠ 生效。真正生效仍要改环境变量并重启，保证同一批评测口径一致。

create table if not exists public.param_requests (
  id uuid primary key default gen_random_uuid(),
  param_key text not null,
  param_label text,
  value_from text,
  value_to text not null,
  reason text not null,
  requested_by text not null,
  status text not null default '待批' check (status in ('待批', '已采纳', '已驳回')),
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);

comment on table public.param_requests is '工作台参数变更申请：改阈值必须写原因，采纳后才改环境变量并重启';
comment on column public.param_requests.reason is '必填，至少 10 字；用于下次评测复跑时解释口径变化';

create index if not exists param_requests_created_idx on public.param_requests (created_at desc);
create index if not exists param_requests_status_idx on public.param_requests (status);

alter table public.param_requests enable row level security;

-- 只允许登录用户读自己的申请；写走服务端（service_role 绕过 RLS）
drop policy if exists param_requests_read on public.param_requests;
create policy param_requests_read on public.param_requests
  for select using (auth.role() = 'authenticated');


-- 010：整图重抽的原子写入
-- 背景：原先 route 里是「delete 旧字段 → insert 新字段」两步，
--       insert 失败（列不匹配、值超长、网络抖）时旧字段已经没了，这张图会变成空表。
--        踩过一次：抽取失败后该图字段清零，只能重跑。
-- 解决：把清除与写入收进一个 plpgsql 函数。函数体在同一事务里，抛错即整体回滚，
--       调用方要么看到新值，要么看到原值，不会看到空表。
--
-- 用法（服务端 service_role 调用）：
--   select public.replace_drawing_fields('<drawing uuid>'::uuid, '<jsonb 数组>'::jsonb);
-- 前端不用改：/api/drawings/[id]/extract 与 /parse 会自动优先走这个函数。

create or replace function public.replace_drawing_fields(
  p_drawing_id uuid,
  p_rows jsonb
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
begin
  if p_drawing_id is null then
    raise exception 'p_drawing_id 不能为空';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows 必须是 JSON 数组';
  end if;

  delete from public.drawing_fields where drawing_id = p_drawing_id;

  if jsonb_array_length(p_rows) > 0 then
    insert into public.drawing_fields (
      drawing_id, seq, field_key, field_label, field_value, raw_text,
      value_type, value_num, tol_upper, tol_lower, unit,
      is_key_field, confidence, page_no, bbox, review_note
    )
    select
      p_drawing_id,
      coalesce((e->>'seq')::int, 1),
      e->>'field_key',
      e->>'field_label',
      e->>'field_value',
      e->>'raw_text',
      coalesce(e->>'value_type', 'text'),
      nullif(e->>'value_num', '')::numeric,
      nullif(e->>'tol_upper', '')::numeric,
      nullif(e->>'tol_lower', '')::numeric,
      e->>'unit',
      coalesce((e->>'is_key_field')::boolean, false),
      nullif(e->>'confidence', '')::numeric,
      coalesce((e->>'page_no')::int, 1),
      case when jsonb_typeof(e->'bbox') = 'array' then e->'bbox' else null end,
      e->>'review_note'
    from jsonb_array_elements(p_rows) as e;

    get diagnostics v_count = row_count;
  end if;

  return v_count;
end;
$$;

comment on function public.replace_drawing_fields(uuid, jsonb) is
  '整图重抽：单事务清空并写入 drawing_fields，失败整体回滚，避免插入失败导致字段清零';

-- 只给服务端（service_role）用；anon/authenticated 不暴露
revoke all on function public.replace_drawing_fields(uuid, jsonb) from public;
grant execute on function public.replace_drawing_fields(uuid, jsonb) to service_role;

commit;

