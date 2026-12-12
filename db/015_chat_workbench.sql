-- =============================================================================
--  015 · 问答工作台（对话历史 + 项目分组 + 模型/技能选择）
--
--  背景：/chat 从"一次性的只读问答"升级成工作台：
--    1. 对话要能保存、恢复、改名、删；否则问完就没了，等于没有账；
--    2. 对话要能挂在「项目」下（默认项目 + 自建），便于按课题分组；
--    3. 每次对话要记住用的是哪个模型、哪个技能，才能解释"同一问题两次答案不同"。
--
--  与 ai_logs 的分工：
--    · ai_logs 记"每次模型调用"（成本、token、trace）——审计口径，不可改；
--    · chat_messages 记"人看到的那条消息"（结论/证据/限制/工具轨迹）——产品口径，可删。
--  两者用 trace_id 关联。
--
--  幂等：可重复执行。
-- =============================================================================

create table if not exists chat_conversations (
  id            uuid primary key default gen_random_uuid(),
  title         text not null default '新对话',
  project       text not null default '默认项目',
  model         text not null default 'deepseek-chat',
  skill         text not null default 'general',
  context       jsonb not null default '{}'::jsonb,
  actor         text,
  role          text,
  message_count int not null default 0,
  last_message_at timestamptz,
  archived      boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists chat_conversations_project_idx
  on chat_conversations (project, archived, updated_at desc);

create table if not exists chat_messages (
  id              bigserial primary key,
  conversation_id uuid not null references chat_conversations(id) on delete cascade,
  seq             int not null,
  role            text not null check (role in ('user', 'assistant')),
  content         text not null,
  evidence        jsonb,
  limitations     jsonb,
  tool_calls      jsonb,
  model           text,
  provider        text,
  trace_id        uuid,
  prompt_tokens   int,
  completion_tokens int,
  cost_usd        numeric(12, 6),
  latency_ms      int,
  status          text not null default 'success',
  created_at      timestamptz not null default now(),
  unique (conversation_id, seq)
);

create index if not exists chat_messages_conv_idx
  on chat_messages (conversation_id, seq);

comment on table chat_conversations is '问答工作台的会话（项目分组 + 模型 + 技能）';
comment on table chat_messages is '问答工作台的消息（与 ai_logs 用 trace_id 关联）';

-- 与既有业务表一致：开 RLS，只允许服务端 service_role 访问
alter table chat_conversations enable row level security;
alter table chat_messages enable row level security;

-- 验收：两张表 + 一个会话应当为 0 行（新库）
select
  (select count(*) from chat_conversations) as conversations,
  (select count(*) from chat_messages) as messages,
  (select relrowsecurity from pg_class where relname = 'chat_conversations') as conv_rls,
  (select relrowsecurity from pg_class where relname = 'chat_messages') as msg_rls;
