-- 全局配置（键值对，jsonb）
-- 当前用于可在页面调整的 LLM judge 提示词；后续新增配置项复用该表，不频繁加表。
create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
