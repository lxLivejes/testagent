-- 评测集：替换原先硬编码的 suite 列表。
-- cases.suite 仍存评测集 id，因此不需要改 cases 表；新增的 P8 评测集也复用同一套用例表。
create table if not exists case_sets (
  id          text primary key,
  name        text not null,
  kind        text not null check (kind in ('promptfoo', 'p8')),
  description text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 现有内置 suite 作为一条评测集保留，历史 runs / cases / baselines 的 type 口径不变
insert into case_sets (id, name, kind, description)
values ('collection-agent', '催收话术评测', 'promptfoo', '内置种子用例')
on conflict (id) do nothing;

-- 运行执行器与 PI 操作人：历史运行按 type 回填 executor。
-- type 继续作为评测集 id（demo 保持特殊值），不再新增 run 与用例集之间的关联列。
alter table runs add column if not exists executor text;
alter table runs add column if not exists operator text;

update runs
set executor = case when type = 'demo' then 'demo' else 'promptfoo' end
where executor is null;

create index if not exists idx_runs_executor on runs (executor);
