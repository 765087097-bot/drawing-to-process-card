-- =====================================================================
-- 008_review_timing.sql —— 核对耗时落库（供看板统计"平均核对耗时"）
-- 背景：核对页自带计时器，完成核对时把用时随请求提交；
--       没有这一列就只能靠人回忆填表，净节省工时无法自动算。
-- 执行：Supabase 控制台 → SQL Editor → 全选执行（幂等，可重复跑）。
-- =====================================================================

alter table drawings
  add column if not exists review_duration_sec int
  check (review_duration_sec is null or review_duration_sec >= 0);

comment on column drawings.review_duration_sec is
  '工艺员在本页从打开到点"完成核对"的秒数；由前端计时器上报，只统计真人操作';

-- 看板用：按天汇总核对耗时（只算真完成过核对的图纸）
create or replace view v_review_timing as
select
  date_trunc('day', d.updated_at)::date as day,
  count(*)                                as reviewed_drawings,
  round(avg(d.review_duration_sec))::int  as avg_sec,
  percentile_cont(0.5) within group (order by d.review_duration_sec)::int as median_sec,
  sum(d.review_duration_sec)              as total_sec,
  round(avg(d.avg_confidence)::numeric, 3) as avg_conf
from drawings d
where d.status in ('reviewed','parsed','reviewing')
  and d.review_duration_sec is not null
group by 1
order by 1 desc;

-- 说明
-- · 只记录"完成核对"那一次；中途刷新会重新计时，属于已知偏差，
--   统计时以中位数为主、平均值参考。
-- · 若同一张图被反复核对（返工），看板应看 total_sec 而不是 avg_sec。
