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
