-- 列表/趋势筛选索引：
-- - 运行按用例编号精确筛选走 case_ids GIN；
-- - 运行用例名称 / 用例名称检索用 pg_trgm 支持 ilike 包含匹配；
-- - 用例维度趋势按 analysis->>'suite' 过滤；
-- - 删除被复合索引覆盖的单列索引，减少写入开销。
-- 本迁移为 additive（含冗余索引清理）；已应用的迁移禁止修改（见 CLAUDE.md §10）。

create index if not exists idx_runs_case_ids on runs using gin (case_ids);

create extension if not exists pg_trgm;
create index if not exists idx_runs_case_names_trgm
  on runs using gin ((case_names::text) gin_trgm_ops);
create index if not exists idx_cases_record_name_trgm
  on cases using gin ((record ->> 'name') gin_trgm_ops);
create index if not exists idx_cases_record_title_trgm
  on cases using gin ((record ->> 'title') gin_trgm_ops);
create index if not exists idx_cases_record_query_trgm
  on cases using gin ((record ->> 'query') gin_trgm_ops);

create index if not exists idx_runs_analysis_suite
  on runs ((analysis ->> 'suite'), created_at desc)
  where analysis is not null;

-- idx_runs_type_created_at / idx_runs_status_created_at 已覆盖单列前缀
drop index if exists idx_runs_type;
drop index if exists idx_runs_status;
