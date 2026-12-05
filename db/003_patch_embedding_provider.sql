-- =====================================================================
-- 003_patch_embedding_provider.sql
-- 目的：向量化调用来自阿里百炼，需要在 ai_logs.provider 的枚举里登记。
-- 为什么单独一个值而不是塞进 deepseek：成本核算与故障定位要区分供应商，
-- 混在一起会让"哪家超时/涨价"查不出来。
-- 执行方式：Supabase SQL Editor 整段粘贴运行（可重复执行）。
-- =====================================================================

alter table ai_logs drop constraint if exists ai_logs_provider_check;

alter table ai_logs
  add constraint ai_logs_provider_check
  check (provider in ('deepseek','paddleocr','vlm','local_rule','bailian'));
