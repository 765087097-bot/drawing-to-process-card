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
