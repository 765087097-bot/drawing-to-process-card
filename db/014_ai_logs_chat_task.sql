-- =============================================================================
--  014 · ai_logs 支持对话任务
--
--  背景：新增只读问答页（/chat），每次对话都要写 ai_logs（含工具轨迹），
--        但 001 里 task 的取值只有 ocr/extract/judge/generate/validate/embed。
--
--  幂等：可重复执行。
-- =============================================================================

do $$
begin
  alter table ai_logs drop constraint if exists ai_logs_task_check;
  alter table ai_logs
    add constraint ai_logs_task_check
    check (task in ('ocr', 'extract', 'judge', 'generate', 'validate', 'embed', 'chat'));
end $$;

comment on column ai_logs.task is
  '调用类型：ocr 识别 / extract 抽取 / judge 判定 / generate 出卡 / validate 校验 / embed 向量 / chat 只读问答';

-- 验收：应返回 1 行，def 里能看到 chat
select conname, pg_get_constraintdef(oid) as def
  from pg_constraint
 where conname = 'ai_logs_task_check';
