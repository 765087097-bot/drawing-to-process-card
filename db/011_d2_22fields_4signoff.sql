-- =============================================================================
--  011 · D2 口径对齐：22 字段工序卡 + 四级签审
--
--  背景：D2《选题定义卡》《Goal与Gate》定的交付物是「22 字段工序卡 + 四级签审
--        （文控 / 工艺 / 质量 / 主管）」，而 001–010 是「21 字段 + 三级签审」。
--        本补丁把代码对齐到 D2 口径，不改变已有数据语义。
--
--  幂等：可重复执行。全部改动走 DO 块 + if not exists。
--  回滚：见文件末尾 §6。
-- =============================================================================
-- -----------------------------------------------------------------------------
-- 1. 22 字段补齐：process_steps 只缺「生效日期」
--    对照 D2 模板（工序卡-22字段模板.csv）逐项核过：
--      卡片级 3 项（图号/零件名称/版本）→ process_cards + drawings
--      工序级 18 项 → 已有列
--      缺 1 项：生效日期 → 本补丁新增 effective_date
-- -----------------------------------------------------------------------------
alter table process_steps
  add column if not exists effective_date date;
comment on column process_steps.effective_date is
  '生效日期（D2 22 字段第 22 项）：人工确认定稿后填写，不接受 AI 生成';
-- 22 字段口径：用注释把「哪一列对应模板哪一项」钉死，防止后续改列名时悄悄跑偏
comment on column process_steps.step_no is          '工序号（D2 4/22）';
comment on column process_steps.step_name is        '工序名称（D2 5/22）';
comment on column process_steps.step_content is     '工序内容（D2 6/22）';
comment on column process_steps.equipment is        '设备型号（D2 7/22）';
comment on column process_steps.fixture is          '夹具（D2 8/22）';
comment on column process_steps.tool is             '刀具（D2 9/22）';
comment on column process_steps.gauge is            '量具（D2 10/22）';
comment on column process_steps.spindle_rpm is      '转速_rpm（D2 11/22）';
comment on column process_steps.feed_rate is        '进给_mm_r（D2 12/22）';
comment on column process_steps.cut_depth is        '切深_mm（D2 13/22）';
comment on column process_steps.cooling is          '冷却方式（D2 14/22）';
comment on column process_steps.unit_time_min is    '单件工时_min（D2 15/22）';
comment on column process_steps.setup_time_min is   '准备工时_min（D2 16/22）';
comment on column process_steps.inspection_item is  '检验项目（D2 17/22）';
comment on column process_steps.inspection_method is '检验方式（D2 18/22）';
comment on column process_steps.first_article is    '首件检验（D2 19/22）';
comment on column process_steps.patrol_freq is      '巡检频次（D2 20/22）';
comment on column process_steps.operator is         '操作者（D2 21/22）';
-- -----------------------------------------------------------------------------
-- 2. 四级签审：card_signoffs.role 从 3 值扩到 4 值
--    author=工艺员（提交）· doc_control=文控 · quality=质量工程师 · approver=主管
--    注意：'reviewer' 保留，语义等于「工艺复核」这一关（历史数据仍可用）
-- -----------------------------------------------------------------------------
do $$
begin
  -- 先删旧约束（内联 check 的默认名），再建新约束
  alter table card_signoffs drop constraint if exists card_signoffs_role_check;
  alter table card_signoffs
    add constraint card_signoffs_role_check
    check (role in ('author', 'doc_control', 'reviewer', 'quality', 'approver'));
end $$;
comment on column card_signoffs.role is
  '签审角色：author=工艺员提交 · doc_control=文控(版本有效性) · reviewer=工艺(技术可行性) · quality=质量(关键特性与检验) · approver=主管(发布)';
-- -----------------------------------------------------------------------------
-- 3. 状态机：加两个中间态
--    draft/generated/editing/rejected
--      --工艺员提交--> pending_doc      文控确认图纸版本
--      --文控通过----> pending_review   工艺确认技术可行性
--      --工艺通过----> pending_quality  质量确认关键特性与检验
--      --质量通过----> pending_approve  主管批准发布
--      --主管批准----> locked
--    任一关驳回 --> rejected
-- -----------------------------------------------------------------------------
do $$
begin
  alter table process_cards drop constraint if exists process_cards_status_check;
  alter table process_cards
    add constraint process_cards_status_check
    check (status in (
      'draft', 'generating', 'generated', 'editing',
      'pending_doc',        -- 待文控
      'pending_review',     -- 待工艺复核
      'pending_quality',    -- 待质量确认
      'pending_approve',    -- 待主管批准
      'approved',
      'locked', 'exported', 'rejected'
    ));
end $$;
comment on column process_cards.status is
  '状态机：draft→pending_doc(文控)→pending_review(工艺)→pending_quality(质量)→pending_approve(主管)→locked；任一关 rejected';
-- -----------------------------------------------------------------------------
-- 4. 四级签审的"单一事实来源"函数
--    应用层（signoff.ts / middleware / 页面）一律调这个函数取"当前该谁签"，
--    避免 4 处各写一份状态映射、改一处漏三处。
-- -----------------------------------------------------------------------------
create or replace function signoff_stage(p_status text)
returns table (
  stage_no   int,          -- 0=尚未进入签审；1..4=第几关
  stage_role text,         -- 该关的签审角色
  stage_name text,         -- 中文名（页面直接用）
  next_status text         -- 该关通过后进入的状态
)
language sql
immutable
as $$
  -- 注意：必须显式列出 4 列，不能用 select *（VALUES 有 5 列，包含用于过滤的 s）
  select t.n, t.r, t.d, t.ns
    from (values
      ('draft',            0, null::text,    null::text,  null::text),
      ('generated',        0, null,          null,        null),
      ('editing',          0, null,          null,        null),
      ('rejected',         0, null,          null,        null),
      ('pending_doc',      1, 'doc_control', '文控·图纸版本有效性', 'pending_review'),
      ('pending_review',   2, 'reviewer',    '工艺·技术可行性',     'pending_quality'),
      ('pending_quality',  3, 'quality',     '质量·关键特性与检验', 'pending_approve'),
      ('pending_approve',  4, 'approver',    '主管·发布签审',       'locked'),
      ('locked',           5, null,          '已锁定',              null),
      ('exported',         5, null,          '已导出',              null),
      ('approved',         5, null,          '已批准',              null),
      ('generating',       0, null,          null,                null)
    ) as t(s, n, r, d, ns)
   where t.s = p_status;
$$;
comment on function signoff_stage(text) is
  '四级签审状态机唯一来源：给定卡状态，返回第几关、该谁签、通过后进哪个状态';
-- -----------------------------------------------------------------------------
-- 5. 约束：四级签审的人必须互不相同（防止一个人连签四关）
--    老师 L5「看/改/签核分开」与 基线定义「提交人≠审核人≠批准人」的延伸
-- -----------------------------------------------------------------------------
create or replace function assert_distinct_signoffs()
returns trigger
language plpgsql
as $$
declare
  dup record;
begin
  -- 只对"通过/批准"类动作校验；驳回（reject）不参与
  if new.action not in ('approve') then
    return new;
  end if;
  select s.role, s.actor into dup
    from card_signoffs s
   where s.card_id = new.card_id
     and s.action = 'approve'
     and s.actor = new.actor
     and s.role <> new.role
   limit 1;
  if found then
    raise exception
      '四级签审必须由不同的人签署：% 已在「%」关签过，不能在「%」关重复签署',
      new.actor, dup.role, new.role;
  end if;
  return new;
end $$;
drop trigger if exists trg_signoffs_distinct on card_signoffs;
create trigger trg_signoffs_distinct
  before insert on card_signoffs
  for each row execute function assert_distinct_signoffs();
comment on function assert_distinct_signoffs() is
  '同一张卡的四级签审不得同一人跨关签署（提交人可作为 author，但不能同时是 doc_control/quality/approver）';
-- -----------------------------------------------------------------------------
-- 6. 视图：22 字段口径（供校验、导出、页面共用一份定义）
--    卡片级 3 项 + 工序级 19 项 = 22
-- -----------------------------------------------------------------------------
create or replace view v_step_22_fields as
select
  s.id                as step_id,
  s.card_id,
  d.drawing_no        as f01_图号,
  d.part_name         as f02_零件名称,
  d.drawing_version   as f03_版本,
  s.step_no           as f04_工序号,
  s.step_name         as f05_工序名称,
  s.step_content      as f06_工序内容,
  s.equipment         as f07_设备型号,
  s.fixture           as f08_夹具,
  s.tool              as f09_刀具,
  s.gauge             as f10_量具,
  s.spindle_rpm       as f11_转速_rpm,
  s.feed_rate         as f12_进给_mm_r,
  s.cut_depth         as f13_切深_mm,
  s.cooling           as f14_冷却方式,
  s.unit_time_min     as f15_单件工时_min,
  s.setup_time_min    as f16_准备工时_min,
  s.inspection_item   as f17_检验项目,
  s.inspection_method as f18_检验方式,
  s.first_article     as f19_首件检验,
  s.patrol_freq       as f20_巡检频次,
  s.operator          as f21_操作者,
  s.effective_date    as f22_生效日期
from process_steps s
join process_cards c on c.id = s.card_id
join drawings d      on d.id = c.drawing_id;
comment on view v_step_22_fields is
  'D2 22 字段工序卡的唯一口径视图；导出 xlsx 与页面列顺序都按这里的 f01..f22';
-- -----------------------------------------------------------------------------
-- 7. 数据校验：已存在的卡是否符合四级签审口径（只报告，不改数据）
--    跑完看有没有 stopped 在中途的卡需要人工处理
-- -----------------------------------------------------------------------------
do $$
declare
  n_mid int;
begin
  select count(*) into n_mid
    from process_cards
   where status in ('pending_doc','pending_review','pending_quality','pending_approve');
  raise notice '当前处于签审中途的卡：% 张（升级后请确认它们落在正确的关卡）', n_mid;
end $$;
-- =============================================================================
--  回滚（如需）：
--    alter table process_steps drop column if exists effective_date;
--    drop trigger if exists trg_signoffs_distinct on card_signoffs;
--    drop function if exists assert_distinct_signoffs();
--    drop view if exists v_step_22_fields;
--    drop function if exists signoff_stage(text);
--    约束恢复为 001 的 3 值 / 3 级版本
-- =============================================================================