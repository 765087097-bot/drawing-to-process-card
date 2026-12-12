-- =============================================================================
--  012 · 四级签审收口：自签规则 + 历史卡兼容 + field_set_hash
--
--  依据你的两个决策（2026-12-12）：
--    ① 工艺关（第 2 关）允许提交人自签
--    ② field_set_hash 补实现
--
--  幂等：可重复执行。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 签审方案标记：老卡继续按三级走，新卡走四级
--    为什么必须区分：33 张 locked + 3 张 exported 是三级签完的，
--    3 张 pending_review 是三级流程进到一半的。直接按四级重算 = 篡改历史证据。
-- -----------------------------------------------------------------------------
alter table process_cards
  add column if not exists signoff_scheme text not null default 'four_level';

do $$
begin
  alter table process_cards drop constraint if exists process_cards_signoff_scheme_check;
  alter table process_cards
    add constraint process_cards_signoff_scheme_check
    check (signoff_scheme in ('three_level', 'four_level'));
end $$;

comment on column process_cards.signoff_scheme is
  '签审方案：three_level=历史三级（author→reviewer→approver，用于 011 之前已签/在途的卡）；four_level=现行四级（author→doc_control→reviewer→quality→approver）';

-- 回填：011 之前就存在的卡一律标 three_level（它们的签审记录是三级口径）
-- 判断依据是「签审记录里有没有文控/质量两关」，而不是只看状态：
--   只看状态会把今天已经按四级签完并导出的卡（status=exported）误标成三级。
-- 语句本身幂等，可重复执行。
do $$
declare
  n int;
begin
  update process_cards c
     set signoff_scheme = 'three_level'
   where c.signoff_scheme = 'four_level'
     and c.status in ('locked', 'exported', 'approved', 'pending_review', 'pending_approve')
     and not exists (
       select 1 from card_signoffs s
        where s.card_id = c.id
          and s.role in ('doc_control', 'quality')
     );
  get diagnostics n = row_count;
  raise notice '标记为 three_level 的历史卡：% 张', n;
end $$;

-- -----------------------------------------------------------------------------
-- 2. 状态机：区分方案
--    三级：draft → pending_review → pending_approve → locked
--    四级：draft → pending_doc → pending_review → pending_quality → pending_approve → locked
-- -----------------------------------------------------------------------------
drop function if exists signoff_stage(text);
drop function if exists signoff_stage(text, text);

-- 注意：这里**不能**给 p_scheme 默认值。否则 signoff_stage('x') 会在
-- 「1 参数版」与「2 参数带默认值版」之间产生歧义，Postgres 报 function is not unique。
-- 因此：2 参数版无默认值；另建 1 参数版显式转发（见下）。
create or replace function signoff_stage(p_status text, p_scheme text)
returns table (
  stage_no    int,
  stage_role  text,
  stage_name  text,
  next_status text
)
language sql
immutable
as $$
  select t.n, t.r, t.d, t.ns
    from (values
      -- 方案无关（未进入签审 / 已结束）
      ('four_level',  'draft',            0, null::text,    null::text,     null::text),
      ('four_level',  'generated',        0, null,          null,           null),
      ('four_level',  'editing',          0, null,          null,           null),
      ('four_level',  'rejected',         0, null,          null,           null),
      ('four_level',  'generating',       0, null,          null,           null),
      ('four_level',  'locked',           9, null,          '已锁定',       null),
      ('four_level',  'exported',         9, null,          '已导出',       null),
      ('four_level',  'approved',         9, null,          '已批准',       null),
      -- 四级
      ('four_level',  'pending_doc',      1, 'doc_control', '文控·图纸版本有效性',   'pending_review'),
      ('four_level',  'pending_review',   2, 'reviewer',    '工艺·技术可行性',       'pending_quality'),
      ('four_level',  'pending_quality',  3, 'quality',     '质量·关键特性与检验',   'pending_approve'),
      ('four_level',  'pending_approve',  4, 'approver',    '主管·发布签审',         'locked'),
      -- 三级（历史卡）
      ('three_level', 'pending_review',   2, 'reviewer',    '工艺·技术可行性',       'pending_approve'),
      ('three_level', 'pending_approve',  4, 'approver',    '主管·发布签审',         'locked'),
      ('three_level', 'draft',            0, null,          null,                   null),
      ('three_level', 'generated',        0, null,          null,                   null),
      ('three_level', 'editing',          0, null,          null,                   null),
      ('three_level', 'rejected',         0, null,          null,                   null),
      ('three_level', 'locked',           9, null,          '已锁定',               null),
      ('three_level', 'exported',         9, null,          '已导出',               null),
      ('three_level', 'approved',         9, null,          '已批准',               null)
    ) as t(scheme, s, n, r, d, ns)
   where t.s = p_status and t.scheme = p_scheme;
$$;

comment on function signoff_stage(text, text) is
  '签审状态机唯一来源（含两套方案）：给定卡状态与签审方案，返回第几关/该谁签/通过后状态';

-- 兼容旧调用（只传状态时按四级解释）
create or replace function signoff_stage(p_status text)
returns table (stage_no int, stage_role text, stage_name text, next_status text)
language sql
immutable
as $$
  select * from signoff_stage(p_status, 'four_level');
$$;

-- -----------------------------------------------------------------------------
-- 3. 不相容矩阵（四眼原则 + 一处例外）
--
--    你的决策①：工艺关允许提交人自签。所以矩阵不是"四级全不同"，而是：
--
--      关卡          不得等于
--      ────────────────────────────────────────────────────────────
--      文控 doc      提交人 · 质量 · 主管
--      工艺 reviewer 文控 · 质量          ← 可以等于提交人（自签）
--      质量 quality  提交人 · 文控 · 工艺 · 主管
--      主管 approver 提交人 · 文控 · 工艺 · 质量   ← 必须本轮全新的人
--
--    为什么主管最严：他是最终发布人，签完就锁定下车间。
--    允许 he 与前面任何一关重合，等于把"最后一道闸门"变成形式。
-- -----------------------------------------------------------------------------
create or replace function assert_distinct_signoffs()
returns trigger
language plpgsql
as $$
declare
  v_author text;
  dup      record;
begin
  if new.action <> 'approve' then
    return new;
  end if;

  select s.actor into v_author
    from card_signoffs s
   where s.card_id = new.card_id
     and s.role = 'author'
     and s.action = 'submit'
   order by s.created_at desc
   limit 1;

  -- 主管：本轮所有已签的人都不能重复
  if new.role = 'approver' then
    if v_author is not null and new.actor = v_author then
      raise exception '主管关不能由提交人（%）本人签署', v_author;
    end if;
    select s.role into dup
      from card_signoffs s
     where s.card_id = new.card_id
       and s.action = 'approve'
       and s.actor = new.actor
       and s.role in ('doc_control', 'reviewer', 'quality')
     limit 1;
    if found then
      raise exception '主管必须由本轮未签过字的人签署：% 已在「%」关签署', new.actor, dup.role;
    end if;
  end if;

  -- 文控：不能等于提交人 / 质量 / 主管
  if new.role = 'doc_control' then
    if v_author is not null and new.actor = v_author then
      raise exception '文控关不能由提交人（%）本人签署', v_author;
    end if;
    select s.role into dup
      from card_signoffs s
     where s.card_id = new.card_id
       and s.action = 'approve'
       and s.actor = new.actor
       and s.role in ('quality', 'approver')
     limit 1;
    if found then
      raise exception '文控不能与「%」关同一人签署', dup.role;
    end if;
  end if;

  -- 质量：不能等于提交人 / 文控 / 工艺 / 主管
  if new.role = 'quality' then
    if v_author is not null and new.actor = v_author then
      raise exception '质量关不能由提交人（%）本人签署', v_author;
    end if;
    select s.role into dup
      from card_signoffs s
     where s.card_id = new.card_id
       and s.action = 'approve'
       and s.actor = new.actor
       and s.role in ('doc_control', 'reviewer', 'approver')
     limit 1;
    if found then
      raise exception '质量不能与「%」关同一人签署', dup.role;
    end if;
  end if;

  -- 工艺：可以等于提交人（决策①），但不能等于文控 / 质量
  if new.role = 'reviewer' then
    select s.role into dup
      from card_signoffs s
     where s.card_id = new.card_id
       and s.action = 'approve'
       and s.actor = new.actor
       and s.role in ('doc_control', 'quality')
     limit 1;
    if found then
      raise exception '工艺关不能与「%」关同一人签署（允许与提交人相同）', dup.role;
    end if;
  end if;

  return new;
end $$;

comment on function assert_distinct_signoffs() is
  '四眼原则矩阵：工艺可自签（决策 2026-12-12）；文控/质量/主管不得等于提交人；主管必须本轮全新';

-- 只在三级方案下放宽为旧规则（author≠reviewer≠approver）
-- 说明：三级历史卡不会新增签审（都已 locked/exported），此处不需额外分支；
--       若将来要复活三级流程，再按 scheme 分支处理。

-- -----------------------------------------------------------------------------
-- 4. field_set_hash：字段指纹（**不新增第二套算法**）
--
--    现状核实（2026-12-12）：指纹**已经实现**，在代码里：
--      · 算法   web/lib/process/field-set.ts  fieldSetHash()   → sha256 前 16 位
--      · 写入   api/drawings/[id]/generate/route.ts:212        → rule_check.field_set_hash
--      · 校验   lib/process/signoff.ts:163                     → 提交时重算比对
--      · 展示   drawings/[id]/card/page.tsx:214                → 判 stale
--
--    所以这里**不再写 SQL 版哈希**——两套实现必然漂移（JS 跳过 pending/rejected、
--    16 位；SQL 若按全量算会是 64 位，同一个字段集会得出两个不同值）。
--    本补丁只做两件事：
--      ① 加一列 field_set_hash，把已有卡的基线从 rule_check 里"提"出来（可查、可索引）；
--      ② 提供 compare_field_set_hash()，由应用传入当前哈希，数据库只做比对。
--    算法唯一来源仍然是 field-set.ts。
-- -----------------------------------------------------------------------------
alter table process_cards
  add column if not exists field_set_hash text;

comment on column process_cards.field_set_hash is
  '生成该卡时的图纸字段指纹（算法见 web/lib/process/field-set.ts，sha256 前 16 位）。与 rule_check.field_set_hash 同值，仅做可查询化；提交前由应用重算并比对';

-- 回填：从既有 rule_check.field_set_hash 提取（不重算，保证与历史一致）
do $$
declare
  n int;
begin
  update process_cards
     set field_set_hash = nullif(rule_check ->> 'field_set_hash', '')
   where field_set_hash is null
     and rule_check ? 'field_set_hash';
  get diagnostics n = row_count;
  raise notice '从 rule_check 提取 field_set_hash 的卡：% 张', n;
end $$;

-- 触发器：新卡插入时，若应用已写 rule_check.field_set_hash，则同步到列上
-- （不重算、不猜，只做镜像；应用没写就留 null，交给应用负责）
create or replace function mirror_field_hash()
returns trigger
language plpgsql
as $$
begin
  if new.field_set_hash is null and new.rule_check is not null then
    new.field_set_hash := nullif(new.rule_check ->> 'field_set_hash', '');
  end if;
  return new;
end $$;

drop trigger if exists trg_cards_mirror_hash on process_cards;
create trigger trg_cards_mirror_hash
  before insert or update of rule_check on process_cards
  for each row execute function mirror_field_hash();

-- 提交门禁：由应用传当前哈希进来比对（数据库不做哈希，只判等）
create or replace function compare_field_set_hash(p_card_id uuid, p_current_hash text)
returns text
language plpgsql
stable
as $$
declare
  v_stored text;
begin
  select coalesce(field_set_hash, nullif(rule_check ->> 'field_set_hash', ''))
    into v_stored
    from process_cards
   where id = p_card_id;

  if not found then
    return '工序卡不存在';
  end if;

  if v_stored is null then
    return null;   -- 无基线（历史卡），不拦
  end if;

  if v_stored <> p_current_hash then
    return format(
      '图纸字段已变更（生成时 %s，当前 %s），请回到核对页重新生成工序卡',
      left(v_stored, 8), left(p_current_hash, 8)
    );
  end if;

  return null;
end $$;

comment on function compare_field_set_hash(uuid, text) is
  '提交门禁第 1 条：比对字段指纹。哈希由应用计算（field-set.ts），数据库只判等，避免双实现漂移';

-- -----------------------------------------------------------------------------
-- 6. 验收查询
-- -----------------------------------------------------------------------------
do $$
declare
  r record;
begin
  raise notice '--- 签审方案分布 ---';
  for r in select signoff_scheme, status, count(*) as n
             from process_cards group by 1,2 order by 1,2 loop
    raise notice '  % / % : % 张', r.signoff_scheme, r.status, r.n;
  end loop;
end $$;

-- 供外部直接查（Supabase SQL Editor 里跑这一段看结果）
select
  signoff_scheme,
  status,
  count(*)                                        as card_count,
  count(field_set_hash)                           as hash_filled
from process_cards
group by 1, 2
order by 1, 2;