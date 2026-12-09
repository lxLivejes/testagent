-- 趋势图：运行完成时保存分析摘要（runs.analysis），避免趋势查询逐次重算 result.json。
-- additive；已应用的迁移禁止修改（见 CLAUDE.md §10）。

alter table runs add column analysis jsonb;

-- 趋势按时间窗查询已完成运行的分析摘要
create index idx_runs_analysis_created_at on runs (created_at) where analysis is not null;
