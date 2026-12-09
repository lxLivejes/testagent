-- P0：Promptfoo 评测链路。为 runs 增加执行相关字段与索引，供 Promptfoo 执行器使用。
-- 本迁移为 additive，已应用的迁移禁止修改（见 CLAUDE.md §10）。

alter table runs add column exit_code integer;
alter table runs add column case_ids jsonb not null default '[]'::jsonb;
alter table runs add column engine text; -- promptfoo

-- 高频过滤 + 排序：按类型/状态查询与按创建时间倒序展示
create index idx_runs_type_created_at on runs (type, created_at desc);
create index idx_runs_status_created_at on runs (status, created_at desc);
