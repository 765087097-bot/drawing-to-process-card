-- =====================================================================
-- 004 补丁：允许驳回后重新提交时同一审核人再次签字
--
-- 原因：001 里的 uq_signoffs_once (card_id, role, action, actor)
-- 把“同一人、同一角色、同一动作”永久去重了。业务上这是错的：
-- 主管驳回 → 工艺员修改 → 重新提交，审核人还是同一个人，
-- 但这是新一轮签审，必须能再签一次，否则流程走不下去。
--
-- 处理：删除该唯一索引，防连点改由应用层按“本轮签审”校验
-- （见 web/lib/process/signoff.ts 的 cycleStart / findInCycle）。
-- =====================================================================

drop index if exists uq_signoffs_once;

-- 查询“某张卡某角色的签审历史”仍然需要索引
create index if not exists idx_signoffs_card_role
  on card_signoffs(card_id, role, created_at desc);
